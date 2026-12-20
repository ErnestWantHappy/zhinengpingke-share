import {
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { HttpException } from "@nestjs/common";
import { z } from "zod";
import type { Row, State, Table } from "./store.js";

export const now = () => new Date().toISOString();
export const id = () => randomUUID();
export const digest = (b: string | Buffer) =>
  createHash("sha256").update(b).digest("hex");
export const row = (owner: string, data: Record<string, any>): Row => ({
  id: id(),
  owner,
  created: now(),
  ...data,
});
export const fail = (status: number, message: string): never => {
  throw new HttpException(message, status);
};
export const text = z.string().trim().min(1).max(200);
export const password = z
  .string()
  .refine(
    (v) => /[a-zA-Z]/.test(v) && /\d/.test(v) && /[\p{P}\p{S}]/u.test(v),
    "密码须包含字母、数字和符号",
  );
export const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input);
  if (!result.success)
    fail(
      422,
      result.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("；"),
    );
  return result.data!;
};
export function hashPassword(p: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(p, salt, 64).toString("hex")}`;
}
export function verifyPassword(p: string, h: string) {
  const [salt, key] = h.split(":");
  const b = Buffer.from(key, "hex");
  return timingSafeEqual(scryptSync(p, salt, b.length), b);
}
export function own(s: State, t: Table, rid: string, u: Row) {
  const resource =
    s[t].find((r) => r.id === rid && r.owner === u.id) ??
    fail(404, "资源不存在或无权访问");
  const lessonId = t === "lessons" ? resource.id : resource.lessonId;
  if (lessonId && s.lessons.some((l) => l.id === lessonId && l.deletedAt))
    fail(404, "课堂已在回收站，请先恢复");
  return resource;
}
export function admin(u: Row) {
  if (u.role !== "admin") fail(403, "仅管理员可操作");
}
export function audit(
  s: State,
  u: Row,
  action: string,
  target: string,
  details: Record<string, unknown> = {},
) {
  s.audits.push(row(u.id, { action, target, details }));
}
export const subdimensionSchema = z.object({
  key: text,
  label: text,
  weight: z.number().positive().max(100),
});
export const dimensionsSchema = z
  .array(
    z.object({
      key: text,
      label: text,
      weight: z.number().positive().max(100),
      core: z.boolean(),
      // 老模板没有小维度；保存后显式存为空数组，读取端无需再判空。
      subdimensions: z.array(subdimensionSchema).max(10).default([]),
    }),
  )
  .min(3)
  .max(12)
  .refine(
    (ds) => Math.abs(ds.reduce((s, d) => s + d.weight, 0) - 100) < 0.001,
    "权重总和必须为100",
  )
  .refine(
    (ds) => new Set(ds.map((d) => d.key)).size === ds.length,
    "维度编码不能重复",
  )
  .refine(
    (ds) =>
      ["goal", "learning", "assessment"].every((k) =>
        ds.some((d) => d.key === k && d.core),
      ),
    "保留目标达成、学习参与、评价设计三项核心维度",
  )
  .refine(
    (ds) =>
      ds.every(
        (d) =>
          new Set(d.subdimensions.map((s) => s.key)).size ===
          d.subdimensions.length,
      ),
    "同一维度内小维度编码不能重复",
  );
// 分值合计单独校验，便于把具体维度和差额告诉保存者，而不是只抛一句通用校验错误。
export function validateSubdimensionWeights(
  ds: {
    label: string;
    weight: number;
    subdimensions?: { weight: number }[];
  }[],
) {
  for (const d of ds) {
    if (!d.subdimensions?.length) continue;
    const sum = d.subdimensions.reduce((n, s) => n + s.weight, 0);
    if (Math.abs(sum - d.weight) >= 0.01)
      fail(
        422,
        `维度「${d.label}」小维度分值合计 ${Number(sum.toFixed(2))}，与维度分值 ${d.weight} 不一致`,
      );
  }
}
export const templateSchema = z
  .object({
    name: text,
    subject: text,
    visibility: z.enum(["private", "shared"]),
    dimensions: dimensionsSchema,
    standard: z.string().trim().min(10).max(12000),
  })
  .strict();
export const lessonSchema = z
  .object({
    teacher: text,
    subject: text,
    title: text,
    date: z.iso.date(),
    school: z.string().trim().max(100).default(""),
    grade: z.string().trim().max(40).default(""),
    stage: z.string().trim().max(40).default(""),
    edition: z.string().trim().max(100).default(""),
    className: z.string().trim().max(40).default(""),
    teachingType: z.string().trim().max(40).default(""),
    sourceType: z.enum(["live", "audio", "transcript"]).optional(),
    teacherId: z.uuid().optional(),
  })
  .strict();
export const transcriptSchema = z
  .object({
    version: z.number().int().nonnegative(),
    text: z.string().max(200000),
    segments: z
      .array(
        z
          .object({
            start: z.number().nonnegative(),
            end: z.number().nonnegative(),
            text: z.string().min(1).max(5000),
          })
          .refine((s) => s.end >= s.start),
      )
      .max(5000)
      .default([]),
    timingSource: z.enum(["none", "manual", "asr"]).default("none"),
    audioFileId: z.uuid().nullable().default(null),
    // 清空整篇逐字稿属于不可逆操作，必须由前端二次确认后显式传入。
    confirmEmpty: z.boolean().optional(),
  })
  .strict();
const evidenceSchema = z.object({
  quote: z.string().min(2).max(500),
  segment: z.number().int().nonnegative().nullable(),
});
const findingText = z.string().trim().min(1).max(1000);
const findingSchema = z.union([
  findingText,
  z.object({
    text: z.string().trim().min(5).max(1000),
    dimensionKey: text,
    evidence: z.array(evidenceSchema).max(1).default([]),
  }),
]);
const subresultSchema = z.object({
  key: text,
  score: z.number().min(0).max(5),
  reason: z.string().min(5).max(2000),
  evidence: z.array(evidenceSchema).max(1),
});
export const resultSchema = z
  .object({
    summary: z.string().min(10).max(4000),
    oralReview: z.string().min(20).max(4000).optional(),
    dimensions: z
      .array(
        z.object({
          key: text,
          score: z.number().min(0).max(5),
          reason: z.string().min(5).max(2000),
          evidence: z.array(evidenceSchema).max(5),
          subdimensions: z.array(subresultSchema).max(10).optional().default([]),
        }),
      )
      .min(3)
      .max(12),
    highlights: z.array(findingSchema).max(10),
    issues: z.array(findingSchema).max(10),
    suggestions: z.array(text).min(1).max(10),
  })
  .strict();
const normalizeQuote = (value: string) =>
  value.normalize("NFKC").replace(/[\s\p{P}]/gu, "");
function verifyEvidence(
  evidence: { quote: string; segment: number | null }[],
  lesson: Row,
  lenient: boolean,
  warnings: string[],
  where: string,
) {
  const transcript = normalizeQuote(lesson.transcript || "");
  const segments = Array.isArray(lesson.segments) ? lesson.segments : [];
  const kept: any[] = [];
  for (const e of evidence) {
    const quote = normalizeQuote(e.quote);
    if (!quote || !transcript.includes(quote)) {
      if (lenient) {
        warnings.push(
          `${where}有一条引用未在逐字稿中找到，已丢弃并标记证据不足。`,
        );
        continue;
      }
      fail(422, "模型证据不在逐字稿中，拒绝归档");
    }
    // 原文可信而模型索引错误时，唯一匹配才重新定位；跨段或重复引用不猜时间。
    if (
      e.segment === null ||
      !segments[e.segment] ||
      !normalizeQuote(segments[e.segment].text).includes(quote)
    ) {
      const matches = segments.flatMap((segment: any, index: number) =>
        normalizeQuote(segment.text).includes(quote) ? [index] : [],
      );
      e.segment = matches.length === 1 ? matches[0] : null;
    }
    kept.push({
      ...e,
      matchSimilarity: 1,
      matchMethod: "normalized-substring",
    });
  }
  return kept;
}
export function validateEvaluation(
  result: unknown,
  lesson: Row,
  template: Row,
  options?: { lenientEvidence?: boolean },
) {
  const r = parse(resultSchema, result);
  const keys = template.dimensions.map((d: any) => d.key);
  if (
    r.dimensions.length !== keys.length ||
    new Set(r.dimensions.map((d) => d.key)).size !== keys.length ||
    r.dimensions.some((d) => !keys.includes(d.key))
  )
    fail(422, "模型返回的维度与模板不符");
  const templateByKey = new Map(
    template.dimensions.map((d: any) => [d.key, d]),
  );
  const lenient = !!options?.lenientEvidence;
  const warnings: string[] = [];
  const normalizeFinding = (item: any, where: string) => {
    if (typeof item === "string") return item;
    // 单条亮点/问题挂错维度不影响其余结果，丢弃并提示即可，不值得整份重试。
    if (!keys.includes(item.dimensionKey)) {
      warnings.push(`${where}有一条内容所属维度不在模板中，已丢弃。`);
      return null;
    }
    const evidence = verifyEvidence(
      item.evidence,
      lesson,
      lenient,
      warnings,
      where,
    );
    return {
      ...item,
      evidence,
      evidenceStatus: evidence.length ? "verified" : "insufficient",
    };
  };
  const dimensions = r.dimensions.map((d) => {
    const t: any = templateByKey.get(d.key)!;
    const evidence = verifyEvidence(
      d.evidence,
      lesson,
      lenient,
      warnings,
      `维度「${t.label}」`,
    );
    const expected: any[] = Array.isArray(t.subdimensions)
      ? t.subdimensions
      : [];
    if (!expected.length && d.subdimensions.length)
      fail(422, `维度「${t.label}」模板没有小维度，模型却返回了小维度`);
    if (expected.length) {
      const actualKeys = d.subdimensions.map((s) => s.key);
      if (
        d.subdimensions.length !== expected.length ||
        new Set(actualKeys).size !== expected.length ||
        expected.some((s) => !actualKeys.includes(s.key))
      )
        fail(422, `维度「${t.label}」的小维度与模板不符`);
      const subdimensions = d.subdimensions.map((sub) => {
        const st = expected.find((s) => s.key === sub.key)!;
        const subEvidence = verifyEvidence(
          sub.evidence,
          lesson,
          lenient,
          warnings,
          `小项「${sub.key} ${st.label}」`,
        );
        return {
          ...sub,
          weightedScore: Number(((sub.score / 5) * st.weight).toFixed(2)),
          evidence: subEvidence,
          evidenceStatus: subEvidence.length ? "verified" : "insufficient",
        };
      });
      const weightedScore = Number(
        subdimensions
          .reduce((sum, sub) => sum + sub.weightedScore, 0)
          .toFixed(2),
      );
      return {
        ...d,
        // 大维度分完全由小项折算分反算，避免模型自报的大维度分与小项互相矛盾。
        score: Number(((weightedScore / t.weight) * 5).toFixed(2)),
        evidence,
        evidenceStatus: evidence.length ? "verified" : "insufficient",
        subdimensions,
        weightedScore,
      };
    }
    return {
      ...d,
      evidence,
      evidenceStatus: evidence.length ? "verified" : "insufficient",
      subdimensions: [],
      weightedScore: Number(((d.score / 5) * t.weight).toFixed(2)),
    };
  });
  const total = Number(
    dimensions.reduce((sum, d) => sum + d.weightedScore, 0).toFixed(2),
  );
  return {
    ...r,
    dimensions,
    highlights: r.highlights
      .map((h) => normalizeFinding(h, "亮点"))
      .filter(Boolean),
    issues: r.issues.map((h) => normalizeFinding(h, "问题")).filter(Boolean),
    ...(warnings.length ? { evidenceWarnings: warnings } : {}),
    total,
    unit: "/100",
    disclaimer: "AI自动生成，供教研参考；不等同人事考核结论",
    timingAvailable:
      lesson.timingSource !== "none" &&
      Array.isArray(lesson.segments) &&
      lesson.segments.length > 0 &&
      !!lesson.audioFileId,
  };
}
