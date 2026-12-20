import { materialContext, materialRelevance } from "./material-context.js";
import { mergeAudioFiles } from "./audio-segments.js";
import { SUBJECTS, STAGES } from "./subjects.js";
import { reportMarkdown } from "./report-markdown.js";
import { OfficialIma } from "./ima-official.js";
import { PersonalServices } from "./personal-services.js";
import { readFile, writeFile, mkdir, unlink, rm, open } from "node:fs/promises";
import { prepareAudio, audioDuration } from "./audio-segments.js";
import { resolve, extname } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { AsrSubmissionUnknown } from "./tencent.js";
import { z } from "zod";
import {
  DocumentOcr,
  ocrPending,
  ocrIncomplete,
  publicDocument,
  type PdfOcrEngine,
} from "./document-ocr.js";
import {
  cleanPdfText,
  meaningfulText,
  type DocumentPage,
} from "./document-text.js";
import { extractPdfPages, extractDocument } from "./parse-document.js";
import {
  DEFAULT_DIMENSIONS,
  DEFAULT_STANDARD,
  LEGACY_STANDARD,
} from "./template-defaults.js";
import { Store, type Row, type State } from "./store.js";
import {
  admin,
  audit,
  digest,
  fail,
  hashPassword,
  id,
  lessonSchema,
  now,
  own,
  parse,
  password,
  row,
  templateSchema,
  text,
  transcriptSchema,
  validateEvaluation,
  validateSubdimensionWeights,
  verifyPassword,
  resultSchema,
} from "./domain.js";
import { parseSubdimensions } from "./template-subdimensions.js";
import {
  LlmProvider,
  TencentAsr,
  type EvaluationProvider,
  type ImaAdapter,
} from "./providers.js";

const saveUsage = (s: State, usage: Row) => {
  const previous = s.usage.find((r) => r.taskId === usage.taskId);
  if (previous)
    Object.assign(previous, usage, {
      id: previous.id,
      estimate: Math.max(previous.estimate, usage.estimate),
    });
  else s.usage.push(usage);
};
// 新文件入库与去重命中都必须恢复课堂主来源关联，否则来源替换后重传会留下空关联。
// 只在该课堂已选定来源类型且关联为空时补写，避免抢占用户当前音轨。
const linkSourceRow = (
  s: State,
  u: Row,
  lid: string | null,
  kind: string,
  fid: string,
) => {
  if (!lid || !["audio", "transcript"].includes(kind)) return;
  const l = own(s, "lessons", lid, u);
  if (!l.sourceType) return;
  if (!l.sourceFileId) l.sourceFileId = fid;
  if (kind === "audio" && !l.audioFileId) l.audioFileId = fid;
};
// 教师合并用 mergedInto 指向最新档案；归档/展示都要沿链条解析到最终有效的那一个。
const resolveTeacher = (s: State, tid?: string | null) => {
  let current = tid || "";
  for (let i = 0; i < 10; i++) {
    const t = s.teachers.find((x) => x.id === current);
    if (!t || !t.mergedInto) return current;
    current = t.mergedInto;
  }
  return current;
};
const safeUser = (u: Row) => ({
  id: u.id,
  name: u.name,
  username: u.username,
  role: u.role,
  subjects: u.subjects,
  stage: u.stage || "",
  quota: u.quota,
  budget: u.budget,
  active: u.active,
  mustChange: u.mustChange,
  used: u.used,
  externalAllowed: u.externalAllowed === true,
});
// 旧数据可能有多个模板族；只取最近保存的个人标准，不让其他账号的共享模板介入。
const currentTemplate = (s: State, u: Row): Row | undefined => {
  const latest = (items: Row[]) =>
    items
      .reverse()
      .sort(
        (a, b) => b.created.localeCompare(a.created) || b.version - a.version,
      )[0];
  const active = s.templates.filter((t) => !t.deletedAt && !t.retiredAt);
  const personal = latest(active.filter((t) => t.owner === u.id));
  const initial = latest(active.filter((t) => t.owner === "system"));
  return (
    personal || (initial ? { ...initial, name: "初始评价模板" } : undefined)
  );
};
export class ReviewService {
  private running = false;
  private queueRetry = 1000;
  private syncing = new Set<string>();
  readonly asr = new TencentAsr();
  readonly documents: DocumentOcr;
  readonly personalServices: PersonalServices;
  constructor(
    readonly store: Store,
    readonly llm: EvaluationProvider = new LlmProvider(),
    readonly ima: ImaAdapter = new OfficialIma(store),
    ocrEngine?: PdfOcrEngine,
  ) {
    this.personalServices = new PersonalServices(store);
    this.documents = new DocumentOcr(store, ocrEngine, async (file) => {
      const user = this.store.state.users.find(
        (u) => u.id === file.owner && u.active,
      );
      if (user && file.lessonId) {
        const lesson = this.store.state.lessons.find(
          (l) => l.id === file.lessonId && !l.deletedAt,
        );
        if (
          lesson &&
          file.kind === "transcript" &&
          lesson.sourceFileId === file.id &&
          !cleanPdfText(lesson.transcript || "")
        )
          await this.applyTranscriptFile(
            user,
            lesson.id,
            file.id,
            lesson.version,
            true,
          );
        else if (lesson)
          await this.prepareSourceFile(user, file.lessonId, file);
      }
    });
  }
  asrFor(u: Row) {
    return this.personalServices.source(u, "asr") === "personal"
      ? this.personalServices.asr(u)
      : this.asr;
  }
  llmFor(u: Row) {
    return this.personalServices.source(u, "llm") === "personal"
      ? this.personalServices.llm(u)
      : this.llm;
  }
  async init() {
    await this.store.init();
    await this.store.write((s) => {
      if (!s.users.length) {
        // 未配置初始密码时随机生成：只存哈希，因此必须在这里一次性输出，
        // 否则新安装拿不到管理员口令，README 承诺的“终端输出”也不成立。
        const generated = !process.env.BOOTSTRAP_PASSWORD;
        const initial =
          process.env.BOOTSTRAP_PASSWORD ||
          `Review${randomBytes(12).toString("hex")}1!`;
        parse(password, initial);
        s.users.push(
          row("system", {
            username: process.env.BOOTSTRAP_USER || "admin",
            name: "教研管理员",
            role: "admin",
            subjects: ["信息科技", "语文", "数学", "科学", "英语"],
            passwordHash: hashPassword(initial),
            // 随机口令与显式初始口令都属于临时凭证，首次登录必须改密。
            mustChange: true,
            passwordPolicy: generated
              ? "generated-strong"
              : "bootstrap-temporary",
            active: true,
            quota: 20,
            budget: 20,
            used: 0,
          }),
        );
        console.log(
          generated
            ? `已初始化管理员 ${s.users[0].username}，一次性初始口令：${initial}\n该口令只显示这一次，请立即登录并修改密码；重启不会重新生成。`
            : `已初始化管理员 ${s.users[0].username}（使用 BOOTSTRAP_PASSWORD），首次登录须改密。`,
        );
      }
      if (!s.templates.length)
        s.templates.push(
          row("system", {
            name: "信息科技 · 教学评一致性标准",
            subject: "通用",
            visibility: "shared",
            version: 1,
            family: id(),
            unit: "/5",
            standard: DEFAULT_STANDARD,
            dimensions: DEFAULT_DIMENSIONS,
          }),
        );
      // 早期库里的默认模板只有三个维度和一句标准，直接改会动摇历史报告口径；
      // 这里补发同族新版本，旧版本保留可追溯，已有更高版本则视为人工改过而跳过。
      for (const t of s.templates.filter(
        (x) =>
          x.owner === "system" &&
          x.visibility === "shared" &&
          x.version === 1 &&
          x.standard === LEGACY_STANDARD,
      )) {
        if (s.templates.some((x) => x.family === t.family && x.version > 1))
          continue;
        s.templates.push(
          row("system", {
            name: "信息科技 · 教学评一致性标准",
            subject: t.subject,
            visibility: "shared",
            version: 2,
            family: t.family,
            unit: "/5",
            standard: DEFAULT_STANDARD,
            dimensions: DEFAULT_DIMENSIONS,
          }),
        );
      }
      // 外部请求可能已经计费，重启不自动重发；由用户选择新幂等键重试。
      for (const task of s.tasks.filter((t) => t.status === "running")) {
        task.status =
          task.kind === "asr" && task.pendingSubmission
            ? "submission_unknown"
            : "failed";
        task.error = "服务中断，外部结果未知；请检查用量后手动重试";
        if (!s.usage.some((x) => x.taskId === task.id))
          saveUsage(
            s,
            row(task.owner, {
              taskId: task.id,
              estimate: task.estimate,
              label: "服务中断请求估算费用，账单待核验",
              success: false,
            }),
          );
      }
      s.sessions = s.sessions.filter((t) => t.expires > Date.now());
      // V1.0 课堂没有主来源字段，但可能已有录音或逐字稿。只做保守映射并写审计：
      // 多份录音无法判断哪份是主来源，保持为空交由用户在小范围操作里确认，绝不猜。
      for (const l of s.lessons) {
        if (l.sourceType || l.liveSession) continue;
        const usable = s.files.filter(
          (f) =>
            !f.deleted &&
            f.lessonId === l.id &&
            ["audio", "transcript"].includes(f.kind),
        );
        const audios = usable.filter((f) => f.kind === "audio");
        const audio =
          audios.find((f) => f.id === l.audioFileId) ??
          (audios.length === 1 ? audios[0] : undefined);
        if (audio) {
          l.sourceType = "audio";
          l.audioFileId = audio.id;
          if (!l.sourceFileId) l.sourceFileId = audio.id;
        } else if (
          l.transcript?.trim() ||
          usable.some((f) => f.kind === "transcript")
        ) {
          l.sourceType = "transcript";
          if (!l.sourceFileId)
            l.sourceFileId =
              usable.find((f) => f.kind === "transcript")?.id ?? null;
        } else continue;
        // 标记来源为历史映射：后续账号级授权不得据此自动发起批量转写，避免历史课堂突然产生费用。
        l.sourceMigrated = "v1.1-conservative";
        audit(s, { id: l.owner } as Row, "lesson.source.migrate", l.id, {
          sourceType: l.sourceType,
          sourceFileId: l.sourceFileId,
        });
      }
      // 历史姓名不足以证明同一人，逐课建立待确认实体；已有映射完全保留。
      for (const l of s.lessons) {
        if (l.teacherId && s.teachers.some((t) => t.id === l.teacherId))
          continue;
        const teacher = row(l.owner, {
          name: l.teacher,
          school: l.school || "",
          subject: l.subject,
          aliases: [],
          needsReview: true,
          migration: "v1.1-conservative",
        });
        s.teachers.push(teacher);
        l.teacherId = teacher.id;
        audit(s, { id: l.owner } as Row, "teacher.migrate", l.id, {
          teacherId: teacher.id,
        });
      }
      for (const r of s.reports) {
        if (!r.teacherId)
          r.teacherId = s.lessons.find((l) => l.id === r.lessonId)?.teacherId;
      }
      for (const sync of s.syncs.filter((x) =>
        ["pending", "syncing"].includes(x.status),
      )) {
        sync.status = "failed";
        sync.error = "服务中断，请手动确认重试；优先查远端摘要，不自动重传";
      }
      // 旧 JSON 上传从未成功时，关联已回读验证的 Markdown 记录，保留历史而不重复报错。
      for (const old of s.syncs.filter(
        (x) =>
          x.kind === "report" &&
          x.status === "failed" &&
          x.name.endsWith(".json") &&
          !x.remoteId &&
          !x.officialMediaId,
      )) {
        const replacement = s.syncs.find(
          (x) =>
            x.kind === "report" &&
            x.owner === old.owner &&
            x.libraryId === old.libraryId &&
            x.fileId === old.fileId &&
            x.status === "succeeded" &&
            x.name.endsWith(".md") &&
            x.remoteHash === x.hash,
        );
        if (replacement)
          Object.assign(old, {
            status: "superseded",
            progress: 100,
            supersededBy: replacement.id,
            error: "",
          });
      }
    });
    await this.documents.resume();
    this.kick();
  }
  user(token?: string) {
    const session = this.store.state.sessions.find(
      (s) => s.id === digest(token || "") && s.expires > Date.now(),
    );
    const u =
      session &&
      this.store.state.users.find((u) => u.id === session.owner && u.active);
    return u ?? fail(401, "请登录");
  }
  async login(input: unknown) {
    const b = parse(
      z.object({ username: text, password: z.string().min(1) }).strict(),
      input,
    );
    const u = this.store.state.users.find(
      (u) => u.username === b.username && u.active,
    );
    const fallback = "00000000000000000000000000000000:" + "00".repeat(64);
    const valid = verifyPassword(b.password, u?.passwordHash || fallback);
    if (!u || !valid) return fail(401, "账号或密码错误");
    const token = randomBytes(32).toString("hex");
    await this.store.write((s) => {
      s.sessions.push({
        id: digest(token),
        owner: u.id,
        created: now(),
        expires: Date.now() + 8 * 3600000,
      });
      audit(s, u, "login", u.id);
    });
    return { token, user: safeUser(u) };
  }
  async logout(token: string) {
    await this.store.write((s) => {
      s.sessions = s.sessions.filter((t) => t.id !== digest(token));
    });
  }
  async changePassword(u: Row, input: unknown) {
    const b = parse(z.object({ old: z.string(), password }).strict(), input);
    if (!verifyPassword(b.old, u.passwordHash)) fail(403, "原密码不正确");
    if (b.old === b.password) fail(422, "新旧密码不能相同");
    await this.store.write((s) => {
      const x = s.users.find((x) => x.id === u.id)!;
      x.passwordHash = hashPassword(b.password);
      x.mustChange = false;
      s.sessions = s.sessions.filter((t) => t.owner !== u.id);
      audit(s, u, "password.change", u.id);
    });
    return { message: "密码已更新，请重新登录" };
  }
  private availableSubjects(): string[] {
    const s = this.store.state;
    // 从已保存的账号及使用记录汇总；审计保留添加历史，账号改科后学科仍可复用。
    return [...new Set([
      ...SUBJECTS,
      ...s.users.flatMap((u) => u.subjects || []),
      ...[...s.lessons, ...s.files, ...s.templates].map((r) => r.subject),
      ...s.audits.filter((a) => ["user.create", "user.update"].includes(a.action))
        .flatMap((a) => a.details?.subjects || []),
    ].filter((name): name is string => typeof name === "string" && !!name && name !== "通用"))];
  }
  bootstrap(u: Row) {
    const s = this.store.state;
    const visible = (r: Row) =>
      !s.lessons.some((l) => l.id === (r.lessonId || r.id) && l.deletedAt);
    return {
      user: safeUser(u),
      subjects: this.availableSubjects(),
      mode: this.store.mode,
      lessons: s.lessons.filter((r) => r.owner === u.id && !r.deletedAt),
      recycledLessons: s.lessons
        .filter((r) => r.owner === u.id && r.deletedAt)
        .map((r) => ({
          id: r.id,
          title: r.title,
          teacher: r.teacher,
          deletedAt: r.deletedAt,
          restoreUntil: r.restoreUntil,
        })),
      teachers: s.teachers.filter((r) => r.owner === u.id),
      files: s.files
        .filter(
          (r) =>
            !r.deleted &&
            visible(r) &&
            (r.owner === u.id || this.sharedVisible(u, r)),
        )
        .map(publicDocument),
      templates: [currentTemplate(s, u)].filter((t): t is Row => !!t),
      tasks: s.tasks
        .filter((r) => r.owner === u.id && visible(r))
        .map(({ snapshot: _snapshot, ...t }) => t),
      reports: s.reports.filter((r) => r.owner === u.id && visible(r)),
      syncs: s.syncs.filter((r) => r.owner === u.id && visible(r)),
      usage: s.usage.filter((r) => r.owner === u.id),
      capabilities: {
        llm: this.llmFor(u).available(),
        asr: this.asrFor(u).available(),
        realtime:
          this.asrFor(u).available() &&
          !!(
            this.personalServices.asrConfig(u)?.appId ||
            process.env.TENCENT_APP_ID
          ),
        ima: this.ima.available(u.id),
      },
      ima: {
        defaultLibraryId: u.imaDefaultLibraryId || "",
        autoSyncError: u.imaAutoSyncError || "",
        status: this.ima.available(u.id) ? "connected" : "blocked",
        message: this.ima.available(u.id)
          ? "已获得官方适配器授权"
          : "第三方微信授权待腾讯官方准入，当前未绑定、未同步",
      },
      retentionDays: 90,
    };
  }
  async createLesson(u: Row, input: unknown) {
    const b = parse(lessonSchema, input);
    if (!this.availableSubjects().includes(b.subject)) fail(422, "请选择已有学科，或联系管理员添加");
    b.stage ||= u.stage || "";
    return this.store.write((s) => {
      const key = [b.teacher, b.school, b.subject]
        .map((v) => v.trim().normalize("NFKC").toLowerCase())
        .join("|");
      let teacher = b.teacherId
        ? own(s, "teachers", b.teacherId, u)
        : undefined;
      if (teacher && (teacher.subject !== b.subject || teacher.mergedInto))
        fail(422, "教师身份学科不一致或已合并");
      if (!teacher) {
        teacher = row(u.id, {
          name: b.teacher,
          school: b.school,
          subject: b.subject,
          key,
          aliases: [],
          needsReview: !b.school,
        });
        s.teachers.push(teacher);
      }
      const lesson = row(u.id, {
        ...b,
        teacherId: teacher.id,
        transcript: "",
        segments: [],
        timingSource: "none",
        audioFileId: null,
        version: 0,
        consent: false,
        // 账号已确认允许外部处理时，新课堂直接继承，录音即可用实时转写。
        externalConsent: (u as any).externalAllowed === true,
        suggestions: {},
      });
      s.lessons.push(lesson);
      audit(s, u, "lesson.create", lesson.id);
      return lesson;
    });
  }
  async recycleLesson(u: Row, lid: string, input: unknown) {
    parse(z.object({ confirmed: z.literal(true) }).strict(), input);
    return this.store.write((s) => {
      const lesson = own(s, "lessons", lid, u);
      if (
        s.tasks.some(
          (t) =>
            t.lessonId === lid &&
            ["queued", "running", "submission_unknown"].includes(t.status),
        ) ||
        s.syncs.some(
          (t) =>
            t.lessonId === lid && ["pending", "syncing"].includes(t.status),
        ) ||
        s.files.some(
          (f) =>
            f.lessonId === lid &&
            f.kind === "chunk" &&
            Date.now() - Date.parse(f.created) < 120000,
        )
      )
        fail(409, "课堂正在录音、上传或处理，请结束后再删除");
      lesson.deletedAt = now();
      lesson.restoreUntil = new Date(Date.now() + 30 * 86400000).toISOString();
      audit(s, u, "lesson.recycle", lid, { restoreUntil: lesson.restoreUntil });
      return { ok: true };
    });
  }
  async restoreLesson(u: Row, lid: string, input: unknown) {
    parse(z.object({ confirmed: z.literal(true) }).strict(), input);
    return this.store.write((s) => {
      const lesson =
        s.lessons.find(
          (l) => l.id === lid && l.owner === u.id && l.deletedAt,
        ) ?? fail(404, "回收站中没有该课堂");
      if (Date.parse(lesson.restoreUntil) < Date.now())
        fail(409, "已超过30天恢复期，请联系管理员处理保留档案");
      delete lesson.deletedAt;
      delete lesson.restoreUntil;
      audit(s, u, "lesson.restore", lid);
      return { ok: true };
    });
  }
  async mergeRecordings(u: Row, lid: string, input: unknown) {
    const b = parse(
      z
        .object({
          fileIds: z.array(z.uuid()).min(2).max(10),
          confirmed: z.literal(true),
        })
        .strict(),
      input,
    );
    const lesson = own(this.store.state, "lessons", lid, u);
    if (!lesson.externalConsent) fail(422, "请先开启外部转写授权");
    if (new Set(b.fileIds).size !== b.fileIds.length)
      fail(422, "不能重复选择同一录音");
    if (
      this.store.state.tasks.some(
        (t) =>
          t.lessonId === lid &&
          ["queued", "running", "submission_unknown"].includes(t.status),
      )
    )
      fail(409, "请等待当前任务结束");
    const files = b.fileIds.map((fid) => this.file(u, fid));
    if (files.some((f) => f.lessonId !== lid || f.kind !== "audio"))
      fail(422, "只能合并本课堂录音");
    const directory = resolve(this.store.dir, "merge", id());
    try {
      const bytes = await mergeAudioFiles(
        files.map((f) => resolve(this.store.dir, f.storage)),
        directory,
      );
      const file = await this.upload(
        u,
        lid,
        "audio",
        "合并课堂录音.wav",
        "audio/wav",
        bytes,
        { mergedFrom: b.fileIds },
        false,
      );
      return await this.task(u, {
        lessonId: lid,
        kind: "asr",
        fileId: file.id,
        key: id(),
        externalConfirmed: true,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  async consent(u: Row, lid: string, input: unknown) {
    const b = parse(
      z
        .object({
          approved: z.literal(true),
          // 授权依据只是补充凭证，真正的许可由 approved 记录；强制填写会把实际可用的人挡在门外。
          unitAuthorization: z.string().trim().max(200).optional().default(""),
          external: z.boolean(),
        })
        .strict(),
      input,
    );
    return this.store.write((s) => {
      const l = own(s, "lessons", lid, u);
      l.consent = true;
      l.externalConsent = b.external;
      l.unitAuthorization = b.unitAuthorization;
      l.consentAt = now();
      // 外部处理许可是账号级的一次性确认：同意后新课堂自动继承，
      // 否则每节课都要重复勾选，实时转写也就没法默认开启。
      // 写请求期捕获的 u 只在内存快照未被回滚时有效；一律写回状态里的同一行。
      if (b.external)
        s.users.find((x) => x.id === u.id)!.externalAllowed = true;
      audit(s, u, "lesson.consent", lid, { external: b.external });
      return { ok: true };
    });
  }
  async externalConsent(u: Row, input: unknown) {
    const b = parse(z.object({ allowed: z.boolean() }).strict(), input);
    await this.store.write((s) => {
      const user = s.users.find((x) => x.id === u.id)!;
      user.externalAllowed = b.allowed;
      user.externalConsentAt = now();
      for (const l of s.lessons.filter((x) => x.owner === u.id))
        l.externalConsent = b.allowed;
      audit(s, u, "account.externalConsent", u.id, b);
    });
    // 同意后继续已保存而尚未提交的主来源，不重复创建已存在的识别任务。
    // 历史映射仅补状态，不在此自动发起转写：用户需要在课堂页明确点击后才会产生费用。
    if (b.allowed)
      for (const l of this.store.state.lessons.filter(
        (x) =>
          x.owner === u.id &&
          !x.deletedAt &&
          x.sourceFileId &&
          !x.transcript.trim() &&
          !x.sourceMigrated,
      )) {
        const f = this.store.state.files.find(
          (x) => x.id === l.sourceFileId && !x.deleted,
        );
        if (f) await this.prepareSourceFile(u, l.id, f);
      }
    return { allowed: b.allowed };
  }
  async replaceSource(u: Row, lid: string, input: unknown) {
    const b = parse(
      z
        .object({
          sourceType: z.enum(["live", "audio", "transcript"]),
          version: z.number().int().nonnegative(),
          confirmed: z.literal(true),
        })
        .strict(),
      input,
    );
    return this.store.write((s) => {
      const l = own(s, "lessons", lid, u);
      if (l.version !== b.version) fail(409, "课堂内容已变化，请刷新后再替换");
      if (s.reports.some((r) => r.lessonId === lid))
        fail(409, "已有正式报告，请新建课堂保留原有证据");
      if (
        s.tasks.some(
          (t) =>
            t.lessonId === lid &&
            ["queued", "running", "submission_unknown"].includes(t.status),
        )
      )
        fail(409, "请等待当前任务完成后替换来源");
      s.revisions.push(
        row(u.id, {
          kind: "source",
          target: lid,
          before: structuredClone(l),
          after: { sourceType: b.sourceType },
          editor: u.id,
        }),
      );
      Object.assign(l, {
        sourceType: b.sourceType,
        sourceFileId: null,
        audioFileId: null,
        transcript: "",
        segments: [],
        timingSource: "none",
        version: l.version + 1,
        preparationError: "",
      });
      delete l.liveSession;
      audit(s, u, "lesson.source.replace", lid, { sourceType: b.sourceType });
      return l;
    });
  }
  preparation(u: Row, lid: string) {
    const l = own(this.store.state, "lessons", lid, u);
    const templates = this.bootstrap(u).templates.filter(
      (t) => t.subject === l.subject || t.subject === "通用",
    );
    const published = (t: Row) =>
      t.visibility === "shared" &&
      (t.owner === "system" ||
        this.store.state.users.some(
          (u) => u.id === t.owner && u.role === "admin",
        ));
    templates.sort(
      (a, b) =>
        Number(published(b)) - Number(published(a)) ||
        Number(b.subject === l.subject) - Number(a.subject === l.subject) ||
        b.version - a.version,
    );
    const candidates = this.store.state.files.filter(
      (f) =>
        !f.deleted &&
        !ocrIncomplete(f) &&
        ["design", "reference"].includes(f.kind) &&
        ((f.owner === u.id && f.lessonId === lid) ||
          (!f.lessonId &&
            f.category &&
            f.subject === l.subject &&
            (!f.stage || !l.stage || f.stage === l.stage) &&
            (!f.grade || !l.grade || f.grade === l.grade) &&
            (f.category !== "textbook" ||
              !f.edition ||
              !l.edition ||
              f.edition === l.edition) &&
            (f.owner === u.id || f.visibility === "shared"))),
    );
    const selected = candidates
      .map((file) => ({ file, score: materialRelevance(file, l) }))
      .filter(({ score }) => score > 0)
      .sort(
        (a, b) =>
          b.score - a.score || b.file.created.localeCompare(a.file.created),
      )
      .slice(0, 5)
      .map(({ file }) => file);
    const limitations = [];
    if (
      this.store.state.files.some(
        (f) => f.lessonId === lid && !f.deleted && ocrIncomplete(f),
      )
    )
      limitations.push("本课有PDF尚未完成文字识别，请在资料处查看进度或重试");
    if (!selected.some((f) => f.lessonId === lid && f.kind === "design"))
      limitations.push("未提供本课教学设计，将仅基于课堂证据分析");
    if (!selected.some((f) => f.category === "standard"))
      limitations.push("没有适配的课程标准资料，不引用未提供的课标原文");
    return {
      templateId: templates[0]?.id || null,
      materialIds: selected.map((f) => f.id),
      limitations,
    };
  }
  taskStatuses(
    u: Row,
    ids: string[],
    lessonId = "",
    syncIds: string[] = [],
    documentIds: string[] = [],
  ) {
    if (ids.length > 50 || syncIds.length > 50 || documentIds.length > 50)
      fail(422, "单次最多查询50个任务");
    if (lessonId) own(this.store.state, "lessons", lessonId, u);
    const visible = (r: Row) =>
      !this.store.state.lessons.some(
        (l) => l.id === (r.lessonId || r.id) && l.deletedAt,
      );
    const tasks = this.store.state.tasks.filter(
      (t) =>
        t.owner === u.id &&
        visible(t) &&
        (ids.includes(t.id) ||
          (lessonId && t.lessonId === lessonId) ||
          ["queued", "running", "submission_unknown"].includes(t.status)),
    );
    const documents = this.store.state.files.filter(
      (f) =>
        !f.deleted &&
        visible(f) &&
        f.ocrStatus &&
        (ocrPending(f) ||
          documentIds.includes(f.id) ||
          (lessonId && f.lessonId === lessonId)) &&
        (f.owner === u.id || this.sharedVisible(u, f)),
    );
    const lids = new Set([
      ...tasks.map((t) => t.lessonId),
      ...documents.map((f) => f.lessonId),
      lessonId,
    ]);
    return {
      tasks: tasks.map((t) => this.publicTask(t)),
      files: documents.map(publicDocument),
      lessons: this.store.state.lessons.filter(
        (l) => l.owner === u.id && !l.deletedAt && lids.has(l.id),
      ),
      reports: this.store.state.reports.filter(
        (r) => r.owner === u.id && visible(r) && lids.has(r.lessonId),
      ),
      syncs: this.store.state.syncs.filter(
        (r) =>
          r.owner === u.id &&
          visible(r) &&
          (syncIds.includes(r.id) || ["pending", "syncing"].includes(r.status)),
      ),
    };
  }
  async prepareSource(u: Row, lid: string) {
    const l = own(this.store.state, "lessons", lid, u);
    const f = this.store.state.files.find(
      (f) => f.id === l.sourceFileId && !f.deleted,
    );
    if (!f) fail(422, "请先保存课堂主来源文件");
    await this.prepareSourceFile(u, lid, f!);
    return own(this.store.state, "lessons", lid, u);
  }
  private async prepareSourceFile(u: Row, lid: string, f: Row) {
    const l = own(this.store.state, "lessons", lid, u);
    if (ocrIncomplete(f)) return;
    if (!l.sourceType || !["audio", "transcript"].includes(f.kind)) return;
    if (this.store.state.reports.some((r) => r.lessonId === lid)) return;
    try {
      if (f.kind === "transcript") {
        if (l.transcript.trim()) return;
        await this.applyTranscriptFile(u, lid, f.id, l.version);
      } else if (f.kind === "audio") {
        if (l.audioFileId && l.audioFileId !== f.id) return;
        const live = this.store.state.tasks.filter(
          (t) =>
            t.lessonId === lid &&
            t.kind === "realtime" &&
            t.session === f.session,
        );
        if (live.some((t) => ["queued", "running"].includes(t.status))) return;
        // 已有人工作为评课正文时，补充录音不自动覆盖或发起计费。
        // 但实时识别中断只留下半段文字时不能当完整正文：保留原文，
        // 明确提示并提供补全，避免用局部实录生成整课报告。
        const interrupted = live.some(
          (t) =>
            t.complete !== true && ["failed", "succeeded"].includes(t.status),
        );
        if (l.transcript.trim()) {
          if (interrupted && l.timingSource === "asr" && !l.preparationError) {
            await this.store.write((s) => {
              own(s, "lessons", lid, u).preparationError =
                "实时识别未完整结束，当前逐字稿可能缺少结尾。可直接转写完整录音补全后再评课";
            });
          }
          if (
            interrupted &&
            l.timingSource === "asr" &&
            !this.store.state.tasks.some(
              (t) =>
                t.lessonId === lid &&
                t.kind === "asr" &&
                ["queued", "running", "succeeded"].includes(t.status),
            ) &&
            l.externalConsent
          ) {
            await this.task(u, {
              lessonId: lid,
              kind: "asr",
              fileId: f.id,
              key: id(),
            });
            return;
          }
          return;
        }
        // 同一录音只发起一次转写；已有任务时不再静默返回，否则历史课堂点“继续转写”会毫无反应。
        const previous = this.store.state.tasks
          .filter(
            (t) => t.lessonId === lid && t.fileId === f.id && t.kind === "asr",
          )
          .sort((a, b) => (a.created < b.created ? 1 : -1))[0];
        if (previous) {
          if (previous.status === "submission_unknown")
            // 不能再静默返回：界面会以为“继续转写”成功，实际课堂一直被锁住。
            fail(
              409,
              "上次提交结果未知（可能已在腾讯计费）。请在任务记录里填写腾讯任务编号补查，或核对后重新提交",
            );
          if (["queued", "running"].includes(previous.status)) return;
          if (previous.status === "succeeded") {
            fail(
              409,
              "这份录音已转写过。请在下方任务记录里查看结果，或先替换主来源再重新转写",
            );
          }
          fail(
            409,
            "这份录音此前转写失败。请在下方任务记录点“重试”，或先替换主来源",
          );
        }
        if (!l.externalConsent)
          fail(422, "录音已保存，请先同意账号级外部服务处理告知");
        await this.task(u, {
          lessonId: lid,
          kind: "asr",
          fileId: f.id,
          key: id(),
        });
      }
      await this.store.write((s) => {
        own(s, "lessons", lid, u).preparationError = "";
      });
    } catch (e) {
      await this.store.write((s) => {
        own(s, "lessons", lid, u).preparationError =
          e instanceof Error ? e.message : "内容准备失败，可重试";
      });
    }
  }
  async transcript(u: Row, lid: string, input: unknown) {
    const b = parse(transcriptSchema, input);
    if (b.timingSource === "asr") {
      const original = own(this.store.state, "lessons", lid, u);
      if (
        original.timingSource !== "asr" ||
        original.audioFileId !== b.audioFileId ||
        JSON.stringify(original.segments) !== JSON.stringify(b.segments)
      )
        fail(422, "ASR时间码只能保留原始识别结果，修改时间码请标记人工来源");
    }
    if (b.timingSource === "none" && b.segments.length)
      fail(422, "请明确标记人工时间码来源");
    // 语音识别分段在声学上允许毫秒级重叠；只要重叠不大就到齐边界，
    // 否则教研员改一个错别字都会因自己无法编辑的时间码被永久拒绝保存。
    // 真正逆序（后段早于前段结束超过 0.5 秒）仍视为数据错误。
    const segments = b.segments.map((x, i) => {
      const prev = b.segments[i - 1];
      if (!prev) return x;
      const overlap = prev.end - x.start;
      if (overlap > 0.5)
        fail(
          422,
          "时间码顺序有误：后段开始早于前段结束，请重新识别或标记人工来源",
        );
      return overlap > 0 && x.end >= prev.end ? { ...x, start: prev.end } : x;
    });
    if (segments.some((x) => x.start < 0 || x.end < x.start))
      fail(422, "时间码顺序有误");
    // 时间码内容校验基于对齐后的文本，引用片段本身不变。
    if (b.segments.some((x) => !b.text.includes(x.text)))
      fail(422, "时间码内容必须存在于逐字稿");
    return this.store.write((s) => {
      const l = own(s, "lessons", lid, u);
      if (l.version !== b.version)
        fail(409, "逐字稿已在别处修改，请刷新后重试");
      // 清空正文会连带清空全部时间码与音频关联，必须显式确认，避免误触不可恢复。
      if (!b.text.trim() && l.transcript.trim() && !b.confirmEmpty)
        fail(409, "保存空内容会清空本课堂逐字稿与全部时间码，请确认后再保存");
      if (b.audioFileId) {
        const f = this.file(u, b.audioFileId);
        if (f.kind !== "audio" || f.lessonId !== lid)
          fail(422, "时间码必须关联本课堂音频");
      }
      s.revisions.push(
        row(u.id, {
          kind: "transcript",
          target: lid,
          before: { text: l.transcript, segments: l.segments },
          after: { ...b, segments },
          editor: u.id,
        }),
      );
      Object.assign(l, {
        transcript: b.text,
        segments,
        timingSource: b.timingSource,
        audioFileId: b.audioFileId,
        version: l.version + 1,
      });
      audit(s, u, "transcript.edit", lid);
      return l;
    });
  }
  previewSubdimensions(_u: Row, input: unknown) {
    const b = parse(
      z
        .object({
          standard: z.string().trim().min(10).max(12000),
          dimensions: z
            .array(
              z.object({
                key: text,
                label: text,
                weight: z.number().positive().max(100),
                core: z.boolean().optional(),
                subdimensions: z
                  .array(
                    z.object({
                      key: text,
                      label: text,
                      weight: z.number().positive().max(100),
                    }),
                  )
                  .optional(),
              }),
            )
            .min(1)
            .max(12),
        })
        .strict(),
      input,
    );
    return parseSubdimensions(b.standard, b.dimensions);
  }
  async template(u: Row, input: unknown, previous?: string) {
    const b = parse(templateSchema, input);
    validateSubdimensionWeights(b.dimensions);
    return this.store.write((s) => {
      const old = previous ? own(s, "templates", previous, u) : undefined;
      // 以过期版本为基线再发布会生成同号版本，列表只保留先出现的那个，
      // 后保存的修改会被静默隐藏；这里直接拒绝，让编辑者重新读取最新标准。
      if (
        old &&
        (old.deletedAt ||
          old.retiredAt ||
          s.templates.some(
            (t) => t.family === old.family && t.version > old.version,
          ))
      )
        fail(409, "该模板已有更新的版本，请刷新后基于最新版本修改");
      if (
        u.role !== "admin" &&
        b.subject !== "通用" &&
        !u.subjects.includes(b.subject)
      )
        fail(403, "只能保存本人负责学科或通用的评价模板");
      // 保留旧记录用于追溯；替换只影响本账号后续评课。
      for (const t of s.templates.filter(
        (t) => t.owner === u.id && !t.deletedAt && !t.retiredAt,
      ))
        t.retiredAt = now();
      const t = row(u.id, {
        ...b,
        version: old ? old.version + 1 : 1,
        family: old?.family || id(),
        unit: "/100",
      });
      s.templates.push(t);
      audit(s, u, "template.version", t.id);
      return t;
    });
  }
  async deleteTemplate(u: Row, tid: string, input: unknown) {
    parse(z.object({ confirmed: z.literal(true) }).strict(), input);
    return this.store.write((s) => {
      const t = own(s, "templates", tid, u);
      if (t.deletedAt || t.retiredAt || currentTemplate(s, u)?.id !== tid)
        fail(409, "模板已变更，请刷新后重试");
      // 同时隐藏所有个人历史版本，防止删除后旧模板重新成为当前标准。
      for (const item of s.templates.filter((item) => item.owner === u.id))
        item.deletedAt = now();
      audit(s, u, "template.delete", tid);
      return { deleted: true };
    });
  }
  private checkFile(name: string, mime: string, bytes: Buffer, kind: string) {
    const ext = extname(name).toLowerCase();
    const max = kind === "audio" ? 100 * 1024 * 1024 : 20 * 1024 * 1024;
    if (!bytes.length || bytes.length > max)
      fail(422, `文件为空或超出${kind === "audio" ? 100 : 20}MB限制`);
    if (kind === "audio") {
      const signature =
        ([".webm"].includes(ext) &&
          bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) ||
        ([".mp4", ".m4a"].includes(ext) &&
          bytes.subarray(4, 8).toString() === "ftyp") ||
        (ext === ".wav" &&
          bytes.subarray(0, 4).toString() === "RIFF" &&
          bytes.subarray(8, 12).toString() === "WAVE") ||
        (ext === ".ogg" && bytes.subarray(0, 4).toString() === "OggS") ||
        (ext === ".mp3" &&
          (bytes.subarray(0, 3).toString() === "ID3" ||
            (bytes[0] === 255 && (bytes[1] & 224) === 224)));
      if (
        !signature ||
        (!mime.startsWith("audio/") &&
          mime !== "video/mp4" &&
          mime !== "video/webm" &&
          mime !== "application/octet-stream")
      )
        fail(422, "音频格式/MIME/文件头不匹配");
    } else if (![".txt", ".md", ".docx", ".pdf"].includes(ext))
      fail(422, "文档仅支持txt/md/docx/pdf");
    else if ([".txt", ".md"].includes(ext)) {
      if (
        ![
          "text/plain",
          "text/markdown",
          "application/octet-stream",
          "",
        ].includes(mime) ||
        bytes.includes(0)
      )
        fail(422, "文本文档格式不匹配");
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        fail(422, "请上传UTF-8文本文档");
      }
    } else if (
      ext === ".pdf" &&
      (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) ||
        mime !== "application/pdf")
    )
      fail(422, "PDF格式不匹配");
    else if (
      ext === ".docx" &&
      (bytes.subarray(0, 2).toString() !== "PK" ||
        ![
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "application/octet-stream",
        ].includes(mime))
    )
      fail(422, "DOCX格式不匹配");
    return ext;
  }
  async upload(
    u: Row,
    lid: string | null,
    kind: string,
    name: string,
    mime: string,
    bytes: Buffer,
    metadata: Record<string, unknown> = {},
    prepare = true,
  ) {
    parse(z.enum(["audio", "transcript", "design", "reference"]), kind);
    if (lid) own(this.store.state, "lessons", lid, u);
    const clean = Array.from(name)
      .map((c) => (c.charCodeAt(0) < 32 || c === "/" || c === "\\" ? "_" : c))
      .join("")
      .slice(0, 180);
    const ext = this.checkFile(clean, mime, bytes, kind);
    let extracted = "";
    let documentPages: DocumentPage[] | undefined;
    if (kind !== "audio") {
      try {
        if (ext === ".pdf") {
          documentPages = (await extractPdfPages(bytes)).map((page) => ({
            ...page,
            status: meaningfulText(page.text) ? "ready" : "queued",
          }));
          extracted = documentPages
            .map((p) => p.text)
            .filter(Boolean)
            .join("\n\n");
        } else if (ext === ".docx")
          extracted = await extractDocument(ext, bytes);
        else extracted = bytes.toString("utf8");
      } catch {
        fail(422, "文档解析失败，文件可能损坏或加密，请检查原文件");
      }
      if (
        (!extracted.trim() && !documentPages?.length) ||
        extracted.length > 200000
      )
        fail(422, "文档无可解析文字或超过20万字符");
    }
    const sha = digest(bytes);
    const existing = this.store.state.files.find(
      (f) =>
        f.owner === u.id &&
        f.lessonId === lid &&
        f.hash === sha &&
        f.kind === kind &&
        !f.deleted &&
        (lid !== null ||
          (f.category === metadata.category &&
            f.subject === metadata.subject &&
            f.edition === metadata.edition)),
    );
    if (existing) {
      // 来源替换会清空 sourceFileId/audioFileId；重新上传同一份录音时去重命中，
      // 必须同样恢复关联，否则“准备来源”会永远提示请先保存主来源文件。
      if (lid && ["audio", "transcript"].includes(kind))
        await this.linkSource(u, lid, kind, existing.id);
      if (ocrIncomplete(existing) && !ocrPending(existing))
        await this.documents.queue(u, existing.id);
      if (ocrPending(existing)) this.documents.kick();
      if (lid && prepare) await this.prepareSourceFile(u, lid, existing);
      return existing;
    }
    const file = row(u.id, {
      lessonId: lid,
      kind,
      name: clean,
      mime,
      size: bytes.length,
      hash: sha,
      extracted,
      storage: `files/${id()}${ext}`,
      backupVerified: false,
      ...(documentPages
        ? documentPages.some((p) => p.status === "queued")
          ? {
              ocrStatus: "queued",
              ocrPages: documentPages,
              ocrTotalPages: documentPages.length,
              ocrCompletedPages: documentPages.filter(
                (p) => p.status === "ready",
              ).length,
            }
          : { ocrStatus: "not_needed" }
        : {}),
      visibility: !lid && metadata.category ? "shared" : "private",
      ...metadata,
    });
    await mkdir(resolve(this.store.dir, "files"), { recursive: true });
    await writeFile(resolve(this.store.dir, file.storage), bytes, {
      flag: "wx",
    });
    try {
      const saved = await this.store.write((s) => {
        if (
          s.files
            .filter((f) => f.owner === u.id && !f.deleted)
            .reduce((n, f) => n + f.size, 0) +
            bytes.length >
          2 * 1024 ** 3
        )
          fail(429, "本地试用存储额度2GB已满");
        const duplicate = s.files.find(
          (f) =>
            f.owner === u.id &&
            f.lessonId === lid &&
            f.hash === sha &&
            f.kind === kind &&
            !f.deleted &&
            (lid !== null ||
              (f.category === metadata.category &&
                f.subject === metadata.subject &&
                f.edition === metadata.edition)),
        );
        if (duplicate) {
          linkSourceRow(s, u, lid, kind, duplicate.id);
          return duplicate;
        }
        s.files.push(file);
        linkSourceRow(s, u, lid, kind, file.id);
        audit(s, u, "file.upload", file.id, { kind, size: bytes.length });
        return file;
      });
      if (saved.id !== file.id)
        await unlink(resolve(this.store.dir, file.storage));
      if (ocrPending(saved)) this.documents.kick();
      if (lid && prepare) await this.prepareSourceFile(u, lid, saved);
      return saved;
    } catch (e) {
      await unlink(resolve(this.store.dir, file.storage));
      throw e;
    }
  }
  private async linkSource(u: Row, lid: string, kind: string, fid: string) {
    const l = own(this.store.state, "lessons", lid, u);
    if (!l.sourceType) return;
    if (l.sourceFileId && (kind !== "audio" || l.audioFileId)) return;
    await this.store.write((s) => {
      linkSourceRow(s, u, lid, kind, fid);
    });
  }
  async chunk(u: Row, lid: string, input: any, bytes: Buffer) {
    const b = parse(
      z
        .object({
          session: z.uuid(),
          seq: z.coerce.number().int().min(0).max(50000),
          mime: z.enum(["audio/webm", "audio/mp4", "audio/ogg"]),
          hash: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
      input,
    );
    own(this.store.state, "lessons", lid, u);
    if (
      !bytes.length ||
      bytes.length > 5 * 1024 * 1024 ||
      digest(bytes) !== b.hash
    )
      fail(422, "分片大小或摘要校验失败");
    const key = `${lid}:${b.session}:${b.seq}`;
    const path = `chunks/${u.id}/${b.session}/${b.seq}`;
    await mkdir(resolve(this.store.dir, "chunks", u.id, b.session), {
      recursive: true,
    });
    return this.store.write(async (s) => {
      const old = s.files.find((f) => f.id === key);
      if (old) {
        if (old.hash !== b.hash) fail(409, "同序号分片内容冲突");
        return { hash: old.hash, saved: true };
      }
      if (
        s.files
          .filter((f) => f.owner === u.id && !f.deleted)
          .reduce((n, f) => n + f.size, 0) +
          bytes.length >
        2 * 1024 ** 3
      )
        fail(429, "本地试用存储额度2GB已满");
      await writeFile(resolve(this.store.dir, path), bytes);
      s.files.push({
        id: key,
        owner: u.id,
        created: now(),
        lessonId: lid,
        kind: "chunk",
        session: b.session,
        seq: b.seq,
        mime: b.mime,
        hash: b.hash,
        size: bytes.length,
        storage: path,
      });
      return { hash: b.hash, saved: true };
    });
  }
  async finalize(u: Row, lid: string, input: unknown) {
    const b = parse(
      z
        .object({
          session: z.uuid(),
          count: z.number().int().min(1).max(50000),
        })
        .strict(),
      input,
    );
    own(this.store.state, "lessons", lid, u);
    const finished = this.store.state.files.find(
      (f) =>
        f.owner === u.id &&
        f.lessonId === lid &&
        f.session === b.session &&
        f.kind === "audio",
    );
    if (finished) return finished;

    const chunks = this.store.state.files
      .filter(
        (f) =>
          f.owner === u.id &&
          f.lessonId === lid &&
          f.session === b.session &&
          f.kind === "chunk",
      )
      .sort((a, b) => a.seq - b.seq);
    if (chunks.length !== b.count || chunks.some((f, i) => f.seq !== i))
      fail(409, "分片尚未上传完整，请恢复上传");
    if (chunks.reduce((n, f) => n + f.size, 0) > 100 * 1024 ** 2)
      fail(422, "单次录音超过100MB，请分课堂保存");
    const mime = chunks[0].mime;
    const ext =
      mime === "audio/mp4" ? "m4a" : mime === "audio/ogg" ? "ogg" : "webm";
    const file = row(u.id, {
      lessonId: lid,
      kind: "audio",
      name: `课堂录音-${b.session}.${ext}`,
      mime,
      size: chunks.reduce((n, f) => n + f.size, 0),
      storage: `files/${id()}.${ext}`,
      extracted: "",
      backupVerified: false,
      session: b.session,
      chunkCount: b.count,
    });
    await mkdir(resolve(this.store.dir, "files"), { recursive: true });
    const path = resolve(this.store.dir, file.storage);
    const handle = await open(path, "wx");
    try {
      const hash = createHash("sha256");
      // 每次仅保留一个上传分片，避免40分钟录音整段占用内存。
      for (const [index, chunk] of chunks.entries()) {
        const bytes = await readFile(resolve(this.store.dir, chunk.storage));
        if (
          chunk.mime !== mime ||
          bytes.length !== chunk.size ||
          digest(bytes) !== chunk.hash
        )
          fail(409, "服务器分片校验失败，请重新上传");
        if (index === 0) this.checkFile(file.name, mime, bytes, "audio");
        hash.update(bytes);
        await handle.writeFile(bytes);
      }
      file.hash = hash.digest("hex");
    } catch (error) {
      await handle.close();
      await unlink(path);
      throw error;
    }
    await handle.close();
    // 落库成功之后的收尾（清分片、准备转写）失败时，绝不能删掉已归档的整段录音：
    // 那会让数据库记录指向不存在的文件，而分片已被清理，原始录音将无法恢复。
    let committed = false;
    try {
      const result = await this.store.write((s) => {
        const lesson = own(s, "lessons", lid, u);

        const existing = s.files.find(
          (f) =>
            f.owner === u.id &&
            f.lessonId === lid &&
            f.session === b.session &&
            f.kind === "audio",
        );
        if (existing) return existing;
        if (
          s.files
            .filter((f) => f.owner === u.id && !f.deleted)
            .reduce((n, f) => n + f.size, 0) +
            file.size >
          2 * 1024 ** 3
        )
          fail(429, "本地试用存储额度2GB已满");
        s.files.push(file);
        // 新录音在没有人工时间码时应成为课堂当前音频；
        // 已有手工时间码时保持原关联，避免把人工校准绑到另一条音轨。
        if (!lesson.audioFileId || lesson.liveSession === b.session)
          lesson.audioFileId = file.id;
        audit(s, u, "recording.finalize", file.id, {
          count: b.count,
          size: file.size,
        });
        return file;
      });
      committed = result.id === file.id;
      // 合并成功后分片不再需要，立即删除记录与文件，避免按录音体积双倍占用配额。
      await this.purgeChunks(u, lid, b.session);
      if (result.id !== file.id) {
        await this.purgeChunks(u, lid, b.session);
        await unlink(path);
      }
      await this.store.write((s) => {
        const l = own(s, "lessons", lid, u);
        if (!l.sourceFileId) l.sourceFileId = result.id;
      });
      await this.prepareSourceFile(u, lid, result);
      return result;
    } catch (error) {
      // 只有“未入库”的那一次失败才清理文件；已入库的记录保留，交由用户重试转写。
      // 去重分支可能已在上面删过同一路径，这里忽略不存在错误。
      if (!committed) await unlink(path).catch(() => {});
      throw error;
    }
  }
  private async purgeChunks(u: Row, lid: string, session: string) {
    const removed = this.store.state.files.filter(
      (f) =>
        f.owner === u.id &&
        f.lessonId === lid &&
        f.session === session &&
        f.kind === "chunk",
    );
    if (!removed.length) return;
    await this.store.write((s) => {
      s.files = s.files.filter(
        (f) =>
          !(
            f.owner === u.id &&
            f.lessonId === lid &&
            f.session === session &&
            f.kind === "chunk"
          ),
      );
    });
    for (const chunk of removed)
      await unlink(resolve(this.store.dir, chunk.storage)).catch(() => {});
  }
  // 界面与文档承诺“同学科共享”，列表与下载必须用同一口径过滤，
  // 否则其他学科账号能读到含班级、学生信息的教案，实际披露范围超出用户授权。
  private sharedVisible(u: Row, f: Row) {
    const shareable =
      f.visibility === "shared" &&
      !f.lessonId &&
      ["design", "reference"].includes(f.kind);
    if (!shareable) return false;
    // 管理员需要清理全站共享资料，不受学科限制。
    if (u.role === "admin") return true;
    return (
      !f.subject ||
      (Array.isArray(u.subjects) && u.subjects.includes(f.subject))
    );
  }
  file(u: Row, fid: string) {
    const f =
      this.store.state.files.find(
        (f) => f.id === fid && (f.owner === u.id || this.sharedVisible(u, f)),
      ) ?? fail(404, "文件不存在或无权访问");
    if (
      f.deleted ||
      f.kind === "chunk" ||
      (f.lessonId &&
        this.store.state.lessons.some(
          (l) => l.id === f.lessonId && l.deletedAt,
        ))
    )
      fail(404, "文件不可访问");
    return f;
  }
  // 管理员全区档案只读下载：只放宽挂在在库课堂上的文件，
  // 未挂课堂的私有资料仍按原共享规则，写接口继续使用 file()。
  fileForRead(u: Row, fid: string) {
    if (u.role !== "admin") return this.file(u, fid);
    const f =
      this.store.state.files.find((r) => r.id === fid) ??
      fail(404, "文件不存在或无权访问");
    if (!f.lessonId) return this.file(u, fid);
    if (f.deleted || f.kind === "chunk") fail(404, "文件不可访问");
    const lesson = this.store.state.lessons.find((l) => l.id === f.lessonId);
    if (!lesson || lesson.deletedAt)
      fail(404, "课堂已在回收站，文件不可访问");
    return f;
  }
  async requestShare(u: Row, fid: string, input: unknown) {
    const b = parse(
      z
        .object({
          action: z.enum(["request", "revoke"]),
          confirmed: z.literal(true),
        })
        .strict(),
      input,
    );
    return this.store.write((s) => {
      const f = own(s, "files", fid, u);
      if (
        !f.category ||
        f.lessonId ||
        f.deleted ||
        !["design", "reference"].includes(f.kind)
      )
        fail(
          422,
          "仅允许独立参考资源库资料共享，本课教案、录音和逐字稿保持私有",
        );
      if (f.lessonId) fail(422, "课堂资料不能直接公开，请上传到参考资源库");
      f.visibility = b.action === "request" ? "shared" : "private";
      f.shareRequestedAt = now();
      audit(s, u, `resource.${b.action}`, fid);
      return { status: f.visibility };
    });
  }
  async approveShare(u: Row, fid: string, input: unknown) {
    admin(u);
    const b = parse(
      z.object({ approved: z.boolean(), confirmed: z.literal(true) }).strict(),
      input,
    );
    return this.store.write((s) => {
      const f =
        s.files.find(
          (f) =>
            f.id === fid &&
            (f.visibility === "pending" ||
              (!b.approved && f.visibility === "shared")),
        ) ?? fail(404, "共享申请不存在");
      f.visibility = b.approved ? "shared" : "private";
      f.approvedBy = u.id;
      f.approvedAt = now();
      audit(s, u, b.approved ? "resource.approve" : "resource.reject", fid);
      return { status: f.visibility };
    });
  }
  private resourceMetadata(u: Row, input: unknown) {
    const b = parse(
      z
        .object({
          category: z.enum([
            "excellent",
            "excellent-transcript",
            "reflection",
            "standard",
            "textbook",
          ]),
          subject: text,
          grade: z.string().trim().max(80).default(""),
          stage: z.string().trim().max(80).default(""),
          title: z.string().trim().max(200).default(""),
          source: z.string().trim().min(1).max(500),
          edition: z.string().trim().max(100).default(""),
          unit: z.string().trim().max(100).default(""),
          chapter: z.string().trim().max(200).default(""),
          scope: z.string().trim().min(1).max(200),
          honor: z.string().trim().max(100).default(""),
        })
        .strict(),
      input,
    );
    if (!this.availableSubjects().includes(b.subject)) fail(422, "请选择已有学科，或联系管理员添加");
    if (b.category === "standard" && u.role !== "admin")
      fail(403, "课程标准由管理员统一维护");
    if (b.category === "standard" && (!b.stage || !b.edition))
      fail(422, "课程标准必须注明适用学段及版本");
    if (b.category === "textbook" && (!b.stage || !b.grade || !b.edition))
      fail(422, "教材必须填写学段、年级及教材版本或出版社");
    return b;
  }
  async uploadResource(
    u: Row,
    input: unknown,
    name: string,
    mime: string,
    bytes: Buffer,
  ) {
    const metadata = this.resourceMetadata(u, input);
    const f = await this.upload(
      u,
      null,
      metadata.category === "excellent" ? "design" : "reference",
      name,
      mime,
      bytes,
      metadata,
    );
    return publicDocument(f);
  }
  async publishDesign(u: Row, fid: string, input: unknown) {
    parse(z.object({ confirmed: z.literal(true) }).strict(), input);
    const f = own(this.store.state, "files", fid, u);
    if (!f.lessonId || f.kind !== "design" || f.deleted)
      fail(422, "请选择本课教学设计");
    const l = own(this.store.state, "lessons", f.lessonId, u);
    return this.uploadResource(
      u,
      {
        category: "excellent",
        subject: l.subject,
        title: l.title,
        grade: l.grade || "",
        source: "教研员从本课教学设计发布",
        scope: "同学科教研共享",
      },
      f.name,
      f.mime,
      await readFile(resolve(this.store.dir, f.storage)),
    );
  }
  async classifyResource(u: Row, fid: string, input: unknown) {
    const b = this.resourceMetadata(u, input);
    return this.store.write((s) => {
      const f = own(s, "files", fid, u);
      if (f.lessonId || !f.category || f.deleted)
        fail(422, "本课文件不能改为公共参考库资料");
      if (
        s.reports.some((r) => r.materialSources?.some((m: any) => m.id === fid))
      )
        fail(409, "资料已被正式报告引用，请上传新版本");
      Object.assign(f, b, {
        kind: b.category === "excellent" ? "design" : "reference",
      });
      audit(s, u, "resource.classify", fid, b);
      return { ok: true };
    });
  }
  async deleteFile(u: Row, fid: string, input: unknown) {
    parse(z.object({ confirmed: z.literal(true) }).strict(), input);
    return this.store.write((s) => {
      const f = own(s, "files", fid, u);
      if (
        s.reports.some(
          (r) =>
            r.sourceSnapshot?.audioFileId === fid ||
            r.sourceSnapshot?.sourceFileId === fid ||
            r.materialSources?.some((m: any) => m.id === fid),
        ) ||
        s.tasks.some(
          (t) =>
            ["queued", "running", "submission_unknown"].includes(t.status) &&
            (t.fileId === fid || t.materialIds?.includes(fid)),
        ) ||
        s.lessons.some((l) => l.audioFileId === fid || l.sourceFileId === fid)
      )
        fail(
          409,
          "文件已关联课堂、任务或正式报告，请先安全替换主来源；报告证据不可删除",
        );
      f.deleted = true;
      f.deletedAt = now();
      f.visibility = "private";
      audit(s, u, "file.delete", fid, { physicalFilePreserved: true });
      return { ok: true };
    });
  }
  teachers(u: Row) {
    return {
      teachers: this.store.state.teachers.filter((t) => t.owner === u.id),
      merges: this.store.state.revisions.filter(
        (r) => r.owner === u.id && r.kind === "teacher-merge",
      ),
      canMerge: true,
    };
  }
  async mergeTeachers(u: Row, input: unknown) {
    const b = parse(
      z
        .object({
          sourceId: z.uuid(),
          targetId: z.uuid(),
          confirmed: z.literal(true),
        })
        .strict(),
      input,
    );
    return this.store.write((s) => {
      const source = own(s, "teachers", b.sourceId, u),
        target = own(s, "teachers", b.targetId, u);
      if (source.id === target.id || source.mergedInto || target.mergedInto)
        fail(409, "教师合并关系无效");
      if (source.subject && target.subject && source.subject !== target.subject)
        fail(422, "跨学科教师不可合并");
      const lessonIds = s.lessons
        .filter((l) => l.owner === u.id && l.teacherId === source.id)
        .map((l) => l.id);
      const reportIds = s.reports
        .filter((r) => r.owner === u.id && r.teacherId === source.id)
        .map((r) => r.id);
      const revision = row(u.id, {
        kind: "teacher-merge",
        sourceId: source.id,
        targetId: target.id,
        target: source.id,
        lessonIds,
        reportIds,
        previousAliases: structuredClone(target.aliases || []),
      });
      s.revisions.push(revision);
      for (const l of s.lessons.filter((l) => lessonIds.includes(l.id)))
        l.teacherId = target.id;
      for (const r of s.reports.filter((r) => reportIds.includes(r.id)))
        r.teacherId = target.id;
      source.mergedInto = target.id;
      target.aliases = [...new Set([...(target.aliases || []), source.name])];
      audit(s, u, "teacher.merge", source.id, {
        revisionId: revision.id,
        targetId: target.id,
      });
      return { revisionId: revision.id };
    });
  }
  async revertTeacherMerge(u: Row, rid: string, input: unknown) {
    parse(z.object({ confirmed: z.literal(true) }).strict(), input);
    return this.store.write((s) => {
      const r = own(s, "revisions", rid, u);
      if (r.kind !== "teacher-merge" || r.revertedAt)
        fail(409, "合并记录不可回退");
      const source = own(s, "teachers", r.sourceId, u),
        target = own(s, "teachers", r.targetId, u);
      if (
        target.mergedInto ||
        s.revisions.some(
          (x) =>
            x.kind === "teacher-merge" &&
            x.owner === u.id &&
            !x.revertedAt &&
            x.created > r.created &&
            (x.sourceId === target.id || x.targetId === target.id),
        )
      )
        fail(409, "请先回退后续合并");
      for (const l of s.lessons.filter((l) => r.lessonIds.includes(l.id))) {
        if (l.teacherId !== target.id) fail(409, "教师关系已变化，不能覆盖");
        l.teacherId = source.id;
      }
      // 合并后为这些课堂新生成的报告不在 r.reportIds 里，回退时必须一并迁回，
      // 否则课堂回到原教师、报告却留在目标教师名下。
      for (const report of s.reports.filter(
        (x) =>
          r.reportIds.includes(x.id) ||
          (r.lessonIds.includes(x.lessonId) && x.teacherId === target.id),
      )) {
        if (report.teacherId !== target.id) fail(409, "报告关系已变化");
        report.teacherId = source.id;
      }
      delete source.mergedInto;
      target.aliases = r.previousAliases;
      r.revertedAt = now();
      audit(s, u, "teacher.merge.revert", source.id, { revisionId: rid });
      return { ok: true };
    });
  }
  // 实时识别在 WebSocket 握手中创建任务，浏览器拿不到握手失败的响应体；
  // 先走一次普通请求返回可读原因，保证界面能告诉教师为什么启动不了。
  liveCheck(u: Row, lid: string) {
    const l = own(this.store.state, "lessons", lid, u);
    if (!l.externalConsent)
      return { ok: false, reason: "本课堂尚未允许外部处理，请先开启该开关" };
    if (
      !this.asrFor(u).available() ||
      !(this.personalServices.asrConfig(u)?.appId || process.env.TENCENT_APP_ID)
    )
      return {
        ok: false,
        reason: "实时识别缺少密钥或外传开关，录音仍可本地保存",
      };
    if (
      this.store.state.tasks.some(
        (t) =>
          t.owner === u.id &&
          t.lessonId === lid &&
          ["queued", "running"].includes(t.status),
      )
    )
      return {
        ok: false,
        reason: "本课堂已有任务在处理，请等待完成后再启动实时识别",
      };
    if (l.transcript.trim())
      return {
        ok: false,
        reason:
          "本课堂已有逐字稿。继续追加实时文字会与现有校对内容混在一起，请先清空或导出后再开始新录音的实时识别",
      };
    return { ok: true, reason: "" };
  }
  async applyTranscriptFile(
    u: Row,
    lid: string,
    fid: string,
    version: number,
    overwrite = false,
  ) {
    const f = this.file(u, fid);
    if (f.lessonId !== lid || f.kind !== "transcript")
      fail(422, "请选择本课堂逐字稿文件");
    const l = own(this.store.state, "lessons", lid, u);
    // 内容完全相同时直接返回，避免一次误点把已校对的时间码与音频关联清空。
    // finishing 阶段已拥有完整正文，允许后台完成最后的课堂回填。
    if (ocrIncomplete(f) && f.ocrStatus !== "finishing")
      fail(422, "这份PDF尚未完成文字识别，请先等待完成或重试");
    if (f.extracted.trim() === l.transcript.trim())
      return { unchanged: true, version: l.version };
    if (l.transcript.trim() && !overwrite)
      fail(
        409,
        "本课堂已有逐字稿，导入会替换正文并清除全部时间码与音频关联，请确认后重试",
      );
    const result = await this.transcript(u, lid, {
      text: f.extracted,
      version,
      segments: [],
      timingSource: "none",
    });
    await this.store.write((s) => {
      const lesson = own(s, "lessons", lid, u);
      lesson.sourceFileId = f.id;
      lesson.preparationError = "";
    });
    return result;
  }
  async task(u: Row, input: unknown) {
    if (
      input &&
      typeof input === "object" &&
      (input as any).kind === "evaluation"
    ) {
      const prepared = this.preparation(u, (input as any).lessonId);
      input = {
        ...input,
        templateId: prepared.templateId,
        materialIds: (input as any).materialIds ?? prepared.materialIds,
      };
    }
    const b = parse(
      z
        .object({
          lessonId: z.uuid(),
          kind: z.enum(["evaluation", "asr"]),
          templateId: z.uuid().optional(),
          fileId: z.uuid().optional(),
          materialIds: z.array(z.uuid()).max(5).default([]),
          key: z.uuid(),
          externalConfirmed: z.literal(true).optional(),
        })
        .strict(),
      input,
    );
    const task = await this.store.write((s) => {
      const previous = s.tasks.find((t) => t.owner === u.id && t.key === b.key);
      if (previous) {
        if (
          previous.lessonId !== b.lessonId ||
          previous.kind !== b.kind ||
          previous.templateId !== b.templateId ||
          previous.fileId !== b.fileId
        )
          fail(409, "幂等键已用于不同请求");
        return previous;
      }
      if (
        s.tasks.filter(
          (t) =>
            t.kind === b.kind &&
            t.owner === u.id &&
            !t.circuitCleared &&
            t.status === "failed" &&
            Date.now() - Date.parse(t.finished || t.created) < 10 * 60000,
        ).length >= 3
      )
        fail(
          503,
          "该外部服务近10分钟连续失败，已临时熔断；请检查配置后等待窗口恢复",
        );
      const l = own(s, "lessons", b.lessonId, u);
      if (!l.externalConsent) fail(422, "课堂尚未获得外部服务处理授权");
      if (
        s.tasks.some(
          (t) =>
            t.owner === u.id &&
            t.lessonId === l.id &&
            ["queued", "running", "submission_unknown"].includes(t.status),
        )
      )
        fail(409, "本课堂已有任务处理中");
      const current = s.users.find((x) => x.id === u.id)!;
      const estimate = Number(
        (b.kind === "asr"
          ? process.env.ASR_MAX_ESTIMATE_CNY
          : process.env.LLM_MAX_ESTIMATE_CNY) || 1,
      );
      if (!Number.isFinite(estimate) || estimate <= 0)
        fail(503, "模型预算配置无效");
      const reserved = s.tasks.filter(
        (t) => t.owner === u.id && ["queued", "running"].includes(t.status),
      );
      const spent = s.usage
        .filter((t) => t.owner === u.id)
        .reduce((n, t) => n + t.estimate, 0);
      if (
        current.used + reserved.length >= current.quota ||
        spent + reserved.reduce((n, t) => n + t.estimate, 0) + estimate >
          current.budget
      )
        fail(429, "次数或预算额度不足，历史记录仍可查看");
      let template: Row | undefined;
      let file: Row | undefined;
      if (b.kind === "evaluation") {
        if (
          s.files.some(
            (f) => !f.deleted && f.lessonId === l.id && ocrIncomplete(f),
          )
        )
          fail(422, "本课PDF尚未完成文字识别，请先查看进度或重试后再评课");
        if (!cleanPdfText(l.transcript).trim())
          fail(422, "课堂内容尚未准备完成，请等待识别或上传逐字稿");
        if (l.transcript.length > 60000)
          fail(422, "当前单次分析支持6万字以内，请先整理逐字稿");
        // 服务端统一选择当前标准，旧页面携带的模板 ID 不能绕过替换或删除。
        template = currentTemplate(s, u) ?? fail(404, "暂无可用评价模板");
        if (template.subject !== "通用" && template.subject !== l.subject)
          fail(422, "模板学科与课堂不一致");
      } else {
        file = this.file(u, b.fileId || "");
        if (file.kind !== "audio" || file.lessonId !== l.id)
          fail(422, "请选择本课堂音频");
      }
      const materials = b.materialIds.map((fid) => this.file(u, fid));
      if (materials.some(ocrIncomplete))
        fail(422, "所选参考资料尚未完成文字识别，请等待完成或重试");
      if (materials.some((f) => !["design", "reference"].includes(f.kind)))
        fail(422, "参考资料类型错误");
      if (
        materials.some((f) =>
          f.lessonId ? f.lessonId !== l.id : f.subject !== l.subject,
        )
      )
        fail(422, "请选择本课堂材料或对应学科的参考资源");
      const available =
        b.kind === "evaluation"
          ? this.llmFor(u).available()
          : this.asrFor(u).available() &&
            (/\.wav$/i.test(file!.name) ||
              !!process.env.FFMPEG_PATH ||
              (file!.size <= 5 * 1024 ** 2 &&
                /\.(mp3|m4a|mp4|ogg)$/i.test(file!.name)));
      const t = row(u.id, {
        ...b,
        status: available ? "queued" : "blocked",
        progress: 0,
        stage: available ? "排队等待处理" : "等待服务配置",
        stageHistory: [
          { stage: available ? "排队等待处理" : "等待服务配置", at: now() },
        ],
        error: available
          ? ""
          : b.kind === "evaluation"
            ? "缺少模型配置或单位外传开关，未调用外部服务"
            : "腾讯ASR真实转码/长音频及密钥尚未验收，音频保持保存",
        estimate,
        serviceSource: this.personalServices.source(
          u,
          b.kind === "asr" ? "asr" : "llm",
        ),
        snapshot: {
          modelMetadata:
            b.kind === "evaluation" && available
              ? this.llmFor(u).metadata?.()
              : undefined,
          lesson: structuredClone(l),
          template: structuredClone(template),
          file: structuredClone(file),
          materials: structuredClone(materials),
        },
      });
      s.tasks.push(t);
      audit(s, u, "task.create", t.id, { kind: t.kind, status: t.status });
      return t;
    });
    this.kick();
    return this.publicTask(task);
  }
  private publicTask({ snapshot: _snapshot, ...t }: Row) {
    return t;
  }
  async retryTask(u: Row, tid: string, input: unknown) {
    const b = parse(
      z
        .object({
          confirmed: z.literal(true),
          key: z.uuid(),
          remoteTaskId: z.number().int().positive().safe().optional(),
        })
        .strict(),
      input,
    );
    const previous = own(this.store.state, "tasks", tid, u);
    if (!["failed", "blocked", "submission_unknown"].includes(previous.status))
      fail(409, "该任务不在可重试状态");
    if (previous.kind === "realtime") fail(422, "实时连接须从录音页重新启动");
    if (
      previous.kind === "asr" &&
      (previous.pendingSubmission ||
        previous.remoteId ||
        previous.remoteParts) &&
      Date.now() - Date.parse(previous.started || previous.created) >=
        24 * 3600000
    )
      fail(422, "腾讯远端任务已超过24小时，请先核对供应商结果与费用");
    if (previous.status === "submission_unknown") {
      if (
        !this.asrFor(u).available() ||
        !own(this.store.state, "lessons", previous.lessonId, u).externalConsent
      )
        fail(403, "ASR不可用或课堂外传许可已撤销");
      if (!b.remoteTaskId || !previous.pendingSubmission)
        fail(409, "提交结果未知，请先核对腾讯任务编号后补查；禁止自动重提");
      await this.store.write((s) => {
        const t = own(s, "tasks", tid, u);
        const part =
          t.pendingSubmission?.part ?? fail(409, "任务恢复状态已变化，请刷新");
        if (part === "direct") t.remoteId = b.remoteTaskId;
        else t.remoteParts = { ...t.remoteParts, [part]: b.remoteTaskId };
        delete t.pendingSubmission;
        audit(s, u, "asr.attachRemote", tid, {
          remoteTaskId: b.remoteTaskId,
          part,
        });
      });
    }
    if (
      previous.kind === "asr" &&
      (previous.remoteId || previous.remoteParts)
    ) {
      if (
        Date.now() - Date.parse(previous.started || previous.created) >=
        24 * 3600000
      )
        fail(422, "腾讯远端任务已超过24小时，需明确重新提交文件识别请求");
      if (!this.asrFor(u).available()) fail(503, "ASR凭证或外传开关未配置");
      if (
        !own(this.store.state, "lessons", previous.lessonId, u).externalConsent
      )
        fail(403, "外传许可已撤销");
      await this.store.write((s) => {
        const t = own(s, "tasks", tid, u);
        if (["queued", "running", "succeeded"].includes(t.status))
          fail(409, "任务已恢复，请勿重复操作");
        t.status = "queued";
        t.error = "";
        audit(s, u, "asr.resumePoll", tid, { remoteId: t.remoteId });
      });
      this.kick();
      return this.publicTask(previous);
    }
    return this.task(u, {
      lessonId: previous.lessonId,
      kind: previous.kind,
      templateId: previous.templateId,
      fileId: previous.fileId,
      materialIds: previous.materialIds || [],
      key: b.key,
      externalConfirmed: true,
    });
  }
  // 转写结果已付费生成但因版本变化未落库时，允许用户核对当前正文后显式采用。
  // 版本号由前端传当前显示的版本，服务端再校验一次，避免覆盖别人刚保存的内容。
  async applyAsr(u: Row, tid: string, input: unknown) {
    const b = parse(
      z
        .object({
          version: z.number().int().nonnegative(),
          confirmed: z.literal(true),
        })
        .strict(),
      input,
    );
    return this.store.write((s) => {
      const t = own(s, "tasks", tid, u);
      if (t.kind !== "asr" || !t.asrResult || !t.needsMerge)
        fail(409, "该任务没有待合并的转写结果");
      const l = own(s, "lessons", t.lessonId, u);
      if (l.version !== b.version)
        fail(409, "逐字稿已再次变化，请退回校对页查看最新内容后再决定");
      const result = t.asrResult as {
        text: string;
        segments: { start: number; end: number; text: string }[];
      };
      s.revisions.push(
        row(u.id, {
          kind: "transcript",
          target: l.id,
          before: { text: l.transcript, segments: l.segments },
          after: result,
          editor: "asr",
        }),
      );
      Object.assign(l, {
        transcript: result.text,
        sourceFileId: t.fileId || l.sourceFileId,
        preparationError: "",
        segments: result.segments,
        timingSource: result.segments.length ? "asr" : "none",
        audioFileId: t.fileId || l.audioFileId,
        version: l.version + 1,
      });
      t.needsMerge = false;
      t.error = "";
      audit(s, u, "asr.applyResult", l.id, { taskId: tid });
      return { ok: true, version: l.version };
    });
  }
  private kick() {
    if (!this.running) {
      this.running = true;
      setTimeout(() => {
        // 领取任务这一步本身也要写库；磁盘满、库被锁时会抛错。
        // 没有 catch 的拒绝在 Node 24 会直接结束进程，必须降级为记录后重排。
        void Promise.all([this.work(), this.work()])
          .catch((e) => {
            console.error(
              "后台任务队列异常，5秒后重试：",
              e instanceof Error ? e.message : e,
            );
            this.queueRetry = Math.min(30000, this.queueRetry * 2);
            return new Promise((r) => setTimeout(r, this.queueRetry));
          })
          .finally(() => {
            this.running = false;
            if (this.store.state.tasks.some((t) => t.status === "queued"))
              this.kick();
            else this.queueRetry = 1000;
          });
      }, 0);
    }
  }
  async clearCircuit(u: Row, input: unknown) {
    admin(u);
    const b = parse(
      z
        .object({ owner: z.uuid(), kind: z.enum(["asr", "evaluation"]) })
        .strict(),
      input,
    );
    return this.store.write((s) => {
      for (const task of s.tasks.filter(
        (t) =>
          t.owner === b.owner && t.kind === b.kind && t.status === "failed",
      ))
        task.circuitCleared = true;
      audit(s, u, "circuit.clear", b.owner, { kind: b.kind });
      return { ok: true };
    });
  }
  async waitIdle() {
    while (this.running || this.syncing.size || this.documents.running)
      await new Promise((r) => setTimeout(r, 10));
  }
  private async work() {
    for (;;) {
      const next = await this.store.write((s) => {
        const t = s.tasks.find((t) => t.status === "queued");
        if (t) {
          t.status = "running";
          t.progress = 25;
          t.started ||= now();
          return structuredClone(t);
        }
        return undefined;
      });
      if (!next) return;
      const tid = next.id;
      let result: any;
      let externalStarted = false;
      try {
        const u = this.store.state.users.find(
          (u) => u.id === next.owner && u.active,
        );
        if (!u) fail(403, "账号已停用，任务未调用");
        if (
          !own(this.store.state, "lessons", next.lessonId, u!).externalConsent
        )
          fail(403, "课堂外部处理许可已撤销，未发送资料");
        for (const material of next.snapshot.materials)
          this.file(u!, material.id);
        if (next.kind === "evaluation") {
          const stage = async (label: string) => {
            await this.store.write((s) => {
              const task = s.tasks.find((t) => t.id === tid)!;
              task.stage = label;
              (task.stageHistory ||= []).push({ stage: label, at: now() });
            });
          };
          await stage(
            `已整理课堂与${next.snapshot.materials.length}份参考资料`,
          );
          externalStarted = true;
          for (let attempt = 0; attempt < 2; attempt++) {
            await this.store.write((s) => {
              const t = s.tasks.find((t) => t.id === tid)!;
              if (attempt) {
                const spent = s.usage
                  .filter((x) => x.owner === t.owner && x.taskId !== tid)
                  .reduce((n, x) => n + x.estimate, 0);
                const reserved = s.tasks
                  .filter(
                    (x) =>
                      x.id !== tid &&
                      x.owner === t.owner &&
                      ["queued", "running"].includes(x.status),
                  )
                  .reduce((n, x) => n + x.estimate, 0);
                if (
                  spent + reserved + t.estimate * 2 >
                  s.users.find((x) => x.id === t.owner)!.budget
                )
                  fail(429, "模型结果校验失败，剩余预算不足以重试");
                t.estimate *= 2;
              }
              t.externalAttempts = attempt + 1;
            });
            try {
              await stage(
                attempt
                  ? "结果结构未通过核验，重新请求模型"
                  : "模型正在分析课堂，等待结果",
              );
              const response = await this.llmFor(u!).evaluate(
                next.snapshot.lesson,
                next.snapshot.template,
                next.snapshot.materials,
                async (metadata) => {
                  await this.store.write((s) => {
                    s.tasks.find((t) => t.id === tid)!.modelMetadata = metadata;
                  });
                },
              );
              await stage("已收到模型结果，正在核验证据与折算总分");
              // 模型润色或拼接引用很常见，单条对不上不代表整份结果不可用：
              // 首次即丢弃未匹配引用并标注证据不足，只有维度/小项结构不符才重试。
              result = validateEvaluation(
                response,
                next.snapshot.lesson,
                next.snapshot.template,
                { lenientEvidence: true },
              );
              const dropped = Array.isArray((result as any)?.evidenceWarnings)
                ? (result as any).evidenceWarnings.length
                : 0;
              await stage(
                dropped
                  ? `证据核验完成，${dropped} 条引用未能定位已标记证据不足，正在保存报告`
                  : "证据核验完成，正在保存报告",
              );
              break;
            } catch (error) {
              if (attempt || (error as any)?.getStatus?.() !== 422) throw error;
            }
          }
        } else {
          const file = next.snapshot.file;
          this.file(u!, file.id);
          result = await this.transcribeAudio(next, file, () => {
            externalStarted = true;
          });
          await this.store.write((s) => {
            const t = s.tasks.find((t) => t.id === tid)!;
            const l = own(s, "lessons", t.lessonId, u!);
            // 识别已在云端成功并产生费用，无论如何都要保留结果。
            // 版本不一致时不再整单判失败（那会让结果困在任务里、重试反复收费），
            // 改为标记待合并，由用户核对当前正文后决定是否采用。
            t.asrResult = result;
            t.status = "succeeded";
            t.progress = 100;
            t.finished = now();
            t.needsMerge =
              l.version !== t.snapshot.lesson.version ||
              !!t.snapshot.lesson.transcript?.trim();
            t.error = t.needsMerge
              ? "识别已完成，当前课堂已有逐字稿；结果已保存，请核对后确认采用"
              : "";
            s.users.find((x) => x.id === t.owner)!.used++;
            saveUsage(
              s,
              row(t.owner, {
                taskId: tid,
                estimate: t.estimate,
                label: "ASR估算费用，非真实账单",
                success: true,
              }),
            );
            if (!t.needsMerge) {
              s.revisions.push(
                row(t.owner, {
                  kind: "transcript",
                  target: l.id,
                  before: { text: l.transcript, segments: l.segments },
                  after: result,
                  editor: "asr",
                }),
              );
              Object.assign(l, {
                transcript: result.text,
                sourceFileId: file.id,
                preparationError: "",
                segments: result.segments,
                timingSource: result.segments.length ? "asr" : "none",
                audioFileId: file.id,
                version: l.version + 1,
              });
            }
            audit(s, u!, "asr.complete", l.id, {
              taskId: tid,
              needsMerge: t.needsMerge,
            });
          });
          continue;
        }
        await this.store.write((s) => {
          const t = s.tasks.find((x) => x.id === tid)!;
          const report = row(t.owner, {
            lessonId: t.lessonId,
            taskId: t.id,
            title: t.snapshot.lesson.title,
            // 任务排队期间教师档案可能已被合并；归档时沿合并链解析到当前有效教师，
            // 否则报告会挂到成长页已隐藏的旧档案下，两边都看不到。
            teacherId: resolveTeacher(s, t.snapshot.lesson.teacherId),
            subject: t.snapshot.lesson.subject,
            lessonStage: t.snapshot.lesson.stage || "",
            date: t.snapshot.lesson.date,
            template: structuredClone(t.snapshot.template),
            transcriptVersion: t.snapshot.lesson.version,
            sourceSnapshot: structuredClone(t.snapshot.lesson),
            materialSources: t.snapshot.materials.map((f: Row) => ({
              id: f.id,
              name: f.name,
              hash: f.hash,
              source: f.source || { provider: "local" },
              category: f.category,
              ocrEngine: f.ocrEngine || null,
              edition: f.edition,
              chapter: f.chapter,
              unit: f.unit,
              context: materialContext(f, t.snapshot.lesson),
            })),
            evaluation: result,
            originalAi: structuredClone(result),
            version: 1,
            automatic: true,
            ...(t.modelMetadata ||
              t.snapshot.modelMetadata || {
                model: "unknown",
                provider: "custom",
                promptVersion: "unknown",
              }),
          });
          s.reports.push(report);
          Object.assign(t, {
            status: "succeeded",
            progress: 100,
            reportId: report.id,
            stage: "报告已保存，可查看与导出",
            stageHistory: [
              ...(t.stageHistory || []),
              { stage: "报告已保存，可查看与导出", at: now() },
            ],
            finished: now(),
          });
          const user = s.users.find((x) => x.id === t.owner)!;
          user.used++;
          saveUsage(
            s,
            row(t.owner, {
              taskId: tid,
              estimate: t.estimate,
              label: "估算费用，非真实账单",
              success: true,
            }),
          );
          audit(s, user, "report.autoArchive", report.id);
        });
        await this.autoSyncReport(
          this.store.state.reports.find((r) => r.taskId === tid)!,
        );
      } catch (e) {
        await this.store.write((s) => {
          const t = s.tasks.find((x) => x.id === tid)!;
          t.status =
            e instanceof AsrSubmissionUnknown ||
            (next.kind === "asr" &&
              t.pendingSubmission &&
              !(e as any)?.getStatus)
              ? "submission_unknown"
              : "failed";
          t.error = e instanceof Error ? e.message : "任务失败";
          if (next.kind === "evaluation") {
            t.stage = "分析未完成，可重试";
            (t.stageHistory ||= []).push({ stage: t.stage, at: now() });
          }
          t.finished = now();
          saveUsage(
            s,
            row(t.owner, {
              taskId: tid,
              estimate: externalStarted ? t.estimate : 0,
              label: externalStarted
                ? "失败请求估算费用，实际账单待核验"
                : "本地预检查失败，未调用外部服务",
              success: false,
            }),
          );
        });
      }
    }
  }
  async editReport(u: Row, rid: string, input: unknown) {
    const b = parse(
      z
        .object({
          version: z.number().int().positive(),
          summary: z.string().min(10).max(4000),
          reason: text,
          dimensions: resultSchema.shape.dimensions.optional(),
          highlights: resultSchema.shape.highlights.optional(),
          issues: resultSchema.shape.issues.optional(),
          suggestions: resultSchema.shape.suggestions.optional(),
        })
        .strict(),
      input,
    );
    const saved = await this.store.write((s) => {
      const r = own(s, "reports", rid, u);
      if (r.version !== b.version) fail(409, "报告已被修改，请刷新");
      const updated = validateEvaluation(
        {
          summary: b.summary,
          oralReview: r.evaluation.oralReview,
          dimensions: b.dimensions || r.evaluation.dimensions,
          highlights: b.highlights ?? r.evaluation.highlights,
          issues: b.issues ?? r.evaluation.issues,
          suggestions: b.suggestions ?? r.evaluation.suggestions,
        },
        r.sourceSnapshot,
        r.template,
      );
      updated.disclaimer = r.originalAi.disclaimer;
      const lesson = own(s, "lessons", r.lessonId, u);
      const resetSuggestions =
        b.suggestions &&
        JSON.stringify(b.suggestions) !==
          JSON.stringify(r.evaluation.suggestions);
      const suggestionTrackingBefore = resetSuggestions
        ? structuredClone(lesson.suggestions)
        : undefined;
      if (resetSuggestions)
        for (const key of Object.keys(lesson.suggestions))
          if (key.startsWith(`${r.id}:`)) delete lesson.suggestions[key];
      s.revisions.push(
        row(u.id, {
          kind: "report",
          target: rid,
          before: structuredClone(r.evaluation),
          after: updated,
          reason: b.reason,
          suggestionTrackingBefore,
          editor: u.id,
        }),
      );
      r.evaluation = updated;
      r.version++;
      r.editedAt = now();
      audit(s, u, "report.edit", rid, { reason: b.reason });
      return r;
    });
    await this.autoSyncReport(saved);
    return saved;
  }
  private async transcribeAudio(task: Row, file: Row, external: () => void) {
    const asr = this.asrFor(
      this.store.state.users.find((u) => u.id === task.owner)!,
    );
    const pending = async (part: string, remoteId?: number) => {
      if (remoteId) return;
      await this.store.write((s) => {
        s.tasks.find((t) => t.id === task.id)!.pendingSubmission = {
          part,
          started: now(),
        };
      });
    };
    const source = resolve(this.store.dir, file.storage);
    if (file.size <= 5 * 1024 ** 2 && !/\.(wav|webm)$/i.test(file.name)) {
      external();
      await pending("direct", task.remoteId);
      const direct = await asr.transcribe(
        file,
        await readFile(source),
        async (remoteId) => {
          await this.store.write((s) => {
            s.tasks.find((t) => t.id === task.id)!.remoteId = remoteId;
            delete s.tasks.find((t) => t.id === task.id)!.pendingSubmission;
          });
        },
        task.remoteId,
      );
      if (!direct.segments.length && !direct.text.trim())
        fail(
          422,
          "整段录音没有识别到可转写的语音，未生成逐字稿；请确认录音未静音后重试",
        );
      return direct;
    }
    const directory = resolve(this.store.dir, "asr", task.id);
    const allowed = resolve(this.store.dir, "asr");
    if (
      !directory.startsWith(allowed + "/") &&
      !directory.startsWith(allowed + "\\")
    )
      fail(422, "任务临时路径无效");
    try {
      await this.store.write((s) => {
        s.tasks.find((t) => t.id === task.id)!.stage = "音频预处理";
      });
      const parts = await prepareAudio(source, file.name, directory);
      await this.store.write((s) => {
        const t = s.tasks.find((t) => t.id === task.id)!;
        t.totalParts = parts.length;
        t.completedParts = 0;
        t.stage = "识别中";
      });
      const results = [];
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i],
          bytes = await readFile(p.path),
          hash = `${i}:${digest(bytes)}`;
        const current = this.store.state.tasks.find((t) => t.id === task.id)!;
        let result = current.partialAsr?.[hash];
        if (!result) {
          external();
          await pending(hash, current.remoteParts?.[hash]);
          result = await asr.transcribe(
            {
              ...file,
              name: p.name,
              size: bytes.length,
              sampleRate: p.sampleRate,
            },
            bytes,
            async (remoteId) => {
              await this.store.write((s) => {
                const t = s.tasks.find((t) => t.id === task.id)!;
                t.remoteParts = { ...t.remoteParts, [hash]: remoteId };
                delete t.pendingSubmission;
              });
            },
            current.remoteParts?.[hash],
          );
          if (
            result.segments.some(
              (s: any) =>
                s.start < 0 || s.end < s.start || s.end > p.duration + 1,
            )
          )
            fail(502, "ASR时间码超出分段范围，拒绝合并");
        }
        // 命中缓存的分片同样计入进度，否则重试时界面会停在 0/20 看似没在跑。
        await this.store.write((s) => {
          const t = s.tasks.find((t) => t.id === task.id)!;
          t.partialAsr = { ...t.partialAsr, [hash]: result };
          t.completedParts = i + 1;
          t.stage = i + 1 === parts.length ? "整理逐字稿" : "识别中";
          t.progress = 25 + Math.floor(((i + 1) / parts.length) * 65);
        });
        results.push({
          text: result.text,
          segments: result.segments.map((s: any) => ({
            ...s,
            start: s.start + p.start,
            end: s.end + p.start,
          })),
        });
      }
      // 静音段按空结果缓存并跳过，只有整份录音都没识别出文字时才判失败。
      const text = results
        .map((r) => r.text)
        .filter((t) => t.trim())
        .join("\n");
      const segments = results.flatMap((r) => r.segments);
      if (!segments.length && !text.trim())
        fail(
          422,
          `录音中没有识别到可转写的语音（共${parts.length}段均无文字），未生成逐字稿；请确认录音未静音后重试`,
        );
      return { text, segments };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  async suggestion(u: Row, lid: string, input: unknown) {
    const b = parse(
      z
        .object({
          key: text,
          status: z.enum(["pending", "doing", "done"]),
          note: z.string().max(2000),
        })
        .strict(),
      input,
    );
    return this.store.write((s) => {
      const l = own(s, "lessons", lid, u);
      // 建议键由前端生成；__proto__ 之类的键会改写原型，序列化后跟踪状态静默丢失。
      if (["__proto__", "prototype", "constructor"].includes(b.key))
        fail(422, "建议标识无效");
      l.suggestions[b.key] = { ...b, updated: now() };
      audit(s, u, "suggestion.track", lid, { key: b.key, status: b.status });
      return l;
    });
  }
  revisions(u: Row, target: string) {
    if (this.store.state.lessons.some((l) => l.id === target))
      own(this.store.state, "lessons", target, u);
    if (this.store.state.reports.some((r) => r.id === target))
      own(this.store.state, "reports", target, u);
    return this.store.state.revisions.filter(
      (r) => r.owner === u.id && r.target === target,
    );
  }
  adminData(u: Row) {
    admin(u);
    const s = this.store.state;
    const liveLessons = s.lessons.filter((l) => !l.deletedAt);
    const liveLessonIds = new Set(liveLessons.map((l) => l.id));
    const liveReports = s.reports.filter((r) => liveLessonIds.has(r.lessonId));
    const reportsByLesson = new Map<string, Row[]>();
    for (const report of liveReports) {
      const group = reportsByLesson.get(report.lessonId) || [];
      group.push(report);
      reportsByLesson.set(report.lessonId, group);
    }
    const users = new Map(s.users.map((user) => [user.id, user]));
    const ownerName = (owner: string) => users.get(owner)?.name || "已删除账号";
    const lessonRows = liveLessons.map((lesson) => {
      const reports = (reportsByLesson.get(lesson.id) || [])
        .slice()
        .sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
      const latest = reports[0];
      const owner = users.get(lesson.owner);
      return {
        id: lesson.id,
        owner: lesson.owner,
        ownerName: ownerName(lesson.owner),
        ownerRole: owner?.role || "",
        ownerSubjects: owner?.subjects || [],
        teacher: lesson.teacher,
        subject: lesson.subject,
        title: lesson.title,
        date: lesson.date,
        school: lesson.school || "",
        grade: lesson.grade || "",
        reportCount: reports.length,
        latestReportId: latest?.id || "",
        latestReportAt: latest?.created || "",
        latestScore: latest
          ? Number(
              (
                Number(latest.evaluation?.total || 0) *
                (latest.evaluation?.unit === "/100" ? 1 : 20)
              ).toFixed(2),
            )
          : null,
        created: lesson.created,
        updated: latest?.created || lesson.created,
      };
    });
    const subjectRows = [...new Set(liveLessons.map((l) => l.subject))]
      .map((subject) => {
        const lessons = liveLessons.filter((l) => l.subject === subject);
        const ids = new Set(lessons.map((l) => l.id));
        return {
          subject,
          count: lessons.length,
          lessons: lessons.length,
          reports: liveReports.filter((r) => ids.has(r.lessonId)).length,
          analyzed: lessons.filter((l) => reportsByLesson.has(l.id)).length,
        };
      })
      .sort((a, b) => b.lessons - a.lessons || b.reports - a.reports);
    const workload = s.users
      .map((user) => {
        const lessons = liveLessons.filter((l) => l.owner === user.id);
        const ids = new Set(lessons.map((l) => l.id));
        return {
          id: user.id,
          name: user.name,
          role: user.role,
          subjects: user.subjects,
          active: user.active,
          lessons: lessons.length,
          reports: liveReports.filter((r) => ids.has(r.lessonId)).length,
          analyzed: lessons.filter((l) => reportsByLesson.has(l.id)).length,
        };
      })
      .sort(
        (a, b) =>
          b.reports - a.reports ||
          b.lessons - a.lessons ||
          a.name.localeCompare(b.name, "zh"),
      );
    return {
      users: s.users.map(safeUser),
      sharedResources: s.files
        .filter((f) => f.visibility === "shared" && !f.deleted)
        .map(({ storage: _storage, ...f }) => f),
      shareRequests: s.files
        .filter((f) => f.visibility === "pending" && !f.deleted)
        .map((f) => ({
          id: f.id,
          name: f.name,
          subject: f.subject,
          owner: f.owner,
          created: f.shareRequestedAt,
        })),
      lessonRows,
      stats: {
        lessons: liveLessons.length,
        reports: liveReports.length,
        analyzedLessons: lessonRows.filter((l) => l.reportCount > 0).length,
        participants: new Set(liveLessons.map((l) => l.owner)).size,
        users: s.users.filter((u) => u.active).length,
        estimate: s.usage.reduce((n, t) => n + t.estimate, 0),
        bytes: s.files
          .filter((f) => !f.deleted)
          .reduce((n, f) => n + f.size, 0),
        subjects: subjectRows,
        workload,
        trend: Array.from({ length: 7 }, (_, i) => {
          const date = new Date(Date.now() - (6 - i) * 86400000)
            .toISOString()
            .slice(0, 10);
          return {
            date,
            lessons: liveLessons.filter((l) => l.created.startsWith(date))
              .length,
            reports: liveReports.filter((r) => r.created.startsWith(date))
              .length,
          };
        }),
      },
      tasks: s.tasks
        .filter((t) =>
          ["failed", "blocked", "submission_unknown"].includes(t.status),
        )
        .map((t) => ({
          id: t.id,
          owner: t.owner,
          kind: t.kind,
          status: t.status,
          error: t.error,
          created: t.created,
        })),
      audits: s.audits.slice(-200).reverse(),
      retention: s.files
        .filter(
          (f) =>
            f.kind === "audio" &&
            !f.deleted &&
            Date.now() - Date.parse(f.created) >= 90 * 86400000,
        )
        .map(({ storage: _storage, extracted: _extracted, ...f }) => f),
    };
  }
  async adminLesson(u: Row, lid: string) {
    admin(u);
    const s = this.store.state;
    const lesson =
      s.lessons.find((l) => l.id === lid && !l.deletedAt) ??
      fail(404, "课堂不存在或已在回收站");
    const owner = s.users.find((x) => x.id === lesson.owner);
    const files = s.files
      .filter(
        (f) => !f.deleted && f.lessonId === lesson.id && f.kind !== "chunk",
      )
      .map(publicDocument);
    const reports = s.reports.filter((r) => r.lessonId === lesson.id);
    const tasks = s.tasks
      .filter((t) => t.lessonId === lesson.id)
      .map(({ snapshot: _snapshot, ...t }) => t);
    if (lesson.owner !== u.id)
      await this.store.write((state) => {
        audit(state, u, "admin.view.lesson", lesson.id, {
          owner: lesson.owner,
        });
      });
    return {
      lesson,
      owner: owner ? safeUser(owner) : null,
      files,
      reports,
      tasks,
    };
  }
  adminReport(u: Row, rid: string) {
    admin(u);
    const s = this.store.state;
    const report =
      s.reports.find((r) => r.id === rid) ?? fail(404, "报告不存在");
    const lesson =
      s.lessons.find((l) => l.id === report.lessonId && !l.deletedAt) ??
      fail(404, "课堂已在回收站，无法查看报告");
    const owner = s.users.find((x) => x.id === report.owner);
    return {
      report,
      owner: owner ? safeUser(owner) : null,
      lesson: {
        id: lesson.id,
        title: lesson.title,
        teacher: lesson.teacher,
        subject: lesson.subject,
        date: lesson.date,
        school: lesson.school || "",
      },
    };
  }
  async manageUser(u: Row, input: unknown, uid?: string) {
    admin(u);
    const b = parse(
      z
        .object({
          username: z.string().regex(/^[a-zA-Z0-9_.-]{3,40}$/),
          name: text,
          role: z.enum(["admin", "researcher"]),
          subjects: z.array(text).min(1).max(20),
          stage: z.enum(["", ...STAGES]).optional(),
          quota: z.number().int().min(0).max(10000),
          budget: z.number().min(0).max(100000),
          active: z.boolean(),
          password: password.optional(),
          mustChange: z.boolean().optional(),
        })
        .strict(),
      input,
    );
    return this.store.write((s) => {
      let target = uid ? s.users.find((x) => x.id === uid) : undefined;
      if (uid && !target) fail(404, "账号不存在");
      if (s.users.some((x) => x.username === b.username && x.id !== uid))
        fail(409, "账号已存在");
      if (uid === u.id && (!b.active || b.role !== "admin"))
        fail(422, "不能停用或降级当前管理员");
      if (
        target?.role === "admin" &&
        (!b.active || b.role !== "admin") &&
        s.users.filter((x) => x.role === "admin" && x.active).length <= 1
      )
        fail(422, "至少保留一个有效管理员");
      if (!target) {
        if (!b.password) fail(422, "新账号必须设置初始密码");
        target = row("system", { used: 0 });
        s.users.push(target);
      }
      const { password: p, mustChange, ...fields } = b;
      fields.subjects = [...new Set(fields.subjects)];
      Object.assign(target, fields);
      if (!p && mustChange === true) target.mustChange = true;
      if (p) {
        target.passwordHash = hashPassword(p);
        target.mustChange = mustChange === true || p.length < 12;
        target.passwordPolicy = target.mustChange
          ? "temporary-or-risk"
          : "admin-strong";
        s.sessions = s.sessions.filter((t) => t.owner !== target.id);
      }
      if (!b.active)
        s.sessions = s.sessions.filter((t) => t.owner !== target.id);
      audit(s, u, uid ? "user.update" : "user.create", target.id, {
        passwordReset: !!p,
        active: b.active,
        subjects: fields.subjects,
        stage: target.stage || "",
      });
      return safeUser(target);
    });
  }
  async retention(u: Row, fid: string, input: unknown) {
    admin(u);
    const b = parse(
      z
        .object({
          action: z.enum(["verifyBackup", "delete"]),
          backupReference: text,
          confirmed: z.literal(true),
        })
        .strict(),
      input,
    );
    return this.store.write(async (s) => {
      const f =
        s.files.find((x) => x.id === fid && x.kind === "audio" && !x.deleted) ??
        fail(404, "录音不存在");
      if (b.action === "verifyBackup") {
        f.backupVerified = true;
        f.backupReference = b.backupReference;
        f.backupVerifiedAt = now();
        audit(s, u, "retention.verifyBackup", fid);
        return { ok: true };
      }
      if (Date.now() - Date.parse(f.created) < 90 * 86400000)
        fail(422, "未满90天，不进入清理");
      if (!f.backupVerified || f.backupReference !== b.backupReference)
        fail(422, "请先核验非唯一副本及备份位置");
      f.deleted = true;
      f.deletedAt = now();
      audit(s, u, "retention.delete", fid, {
        backupReference: b.backupReference,
      });
      return {
        ok: true,
        message:
          "文件已撤销访问；物理删除由离线维护作业在备份核验后执行，避免事务失败丢文件",
      };
    });
  }
  async sync(u: Row, input: unknown) {
    const b = parse(
      z
        .object({
          lessonId: z.uuid(),
          libraryId: text,
          fileIds: z.array(z.uuid()).min(1).max(20),
          confirmed: z.literal(true),
          key: z.uuid(),
        })
        .strict(),
      input,
    );
    if (!this.ima.available(u.id)) return this.ima.authorize(u.id, id());
    const l = own(this.store.state, "lessons", b.lessonId, u);
    if (!l.externalConsent) fail(422, "本课堂未获得外传授权");
    const libraries = await this.ima.listLibraries(u.id);
    if (!libraries.some((x) => x.id === b.libraryId))
      fail(403, "目标知识库不在本人授权范围");
    const sources = b.fileIds.map((fid) => {
      const report = this.store.state.reports.find(
        (r) => r.id === fid && r.owner === u.id && r.lessonId === l.id,
      );
      if (report)
        return {
          id: report.id,
          name: `${report.title}-评课报告-v${report.version}.md`,
          reportVersion: report.version,
          reportBody: reportMarkdown(report),
          kind: "report",
          hash: digest(reportMarkdown(report)),
          size: Buffer.byteLength(reportMarkdown(report)),
        };
      const f = own(this.store.state, "files", fid, u);
      if (
        f.lessonId !== l.id ||
        f.deleted ||
        !["audio", "transcript", "design"].includes(f.kind)
      )
        fail(422, "仅选择本课堂可同步的原始文件与报告");
      return {
        id: f.id,
        name: f.name,
        kind: f.kind,
        hash: f.hash,
        size: f.size,
        duration: f.duration,
      };
    });
    const items = await this.store.write((s) => {
      const items = [];
      for (const source of sources) {
        const previous = s.syncs.find(
          (x) =>
            x.owner === u.id &&
            x.lessonId === l.id &&
            x.libraryId === b.libraryId &&
            x.hash === source.hash &&
            x.kind === source.kind,
        );
        if (previous) {
          items.push(previous);
          continue;
        }
        const sync = row(u.id, {
          lessonId: l.id,
          libraryId: b.libraryId,
          fileId: source.id,
          kind: source.kind,
          name: source.name,
          hash: source.hash,
          size: source.size,
          duration: "duration" in source ? source.duration : undefined,
          reportVersion:
            "reportVersion" in source ? source.reportVersion : undefined,
          reportBody: "reportBody" in source ? source.reportBody : undefined,
          key: b.key,
          status: "pending",
          progress: 0,
          confirmedAt: now(),
        });
        s.syncs.push(sync);
        items.push(sync);
        audit(s, u, "ima.manualConfirm", sync.id, {
          fileId: source.id,
          libraryId: b.libraryId,
        });
      }
      return items;
    });
    for (const item of items)
      if (item.status === "pending") this.startSync(item.id);
    return items;
  }
  async prepareSync(u: Row, lid: string, input: unknown) {
    const b = parse(z.object({ reportId: z.uuid() }).strict(), input);
    own(this.store.state, "lessons", lid, u);
    const report = own(this.store.state, "reports", b.reportId, u);
    if (report.lessonId !== lid) fail(422, "报告与课堂不匹配");
    const transcript = String(report.sourceSnapshot.transcript || "");
    if (transcript.trim())
      await this.upload(
        u,
        lid,
        "transcript",
        `${report.title}-校对逐字稿-v${report.transcriptVersion}.txt`,
        "text/plain",
        Buffer.from(transcript),
      );
    return { message: "本地同步清单已准备，未向IMA发送任何资料" };
  }
  private startSync(sid: string) {
    if (this.syncing.has(sid)) return;
    this.syncing.add(sid);
    setTimeout(() => {
      // runSync 内部的收尾写入失败也会拒绝；这里兜住，避免整个进程退出。
      void this.runSync(sid)
        .catch((e) =>
          console.error("同步任务异常：", e instanceof Error ? e.message : e),
        )
        .finally(() => this.syncing.delete(sid));
    }, 0);
  }
  private async runSync(sid: string) {
    const sync = this.store.state.syncs.find((x) => x.id === sid)!;
    try {
      const u =
        this.store.state.users.find((x) => x.id === sync.owner && x.active) ??
        fail(403, "账号已停用");
      if (!this.ima.available(u.id)) fail(503, "IMA授权不可用，请重新授权");
      const libraries = await this.ima.listLibraries(u.id);
      if (!libraries.some((x) => x.id === sync.libraryId))
        fail(403, "IMA目标知识库授权已撤销");
      // 授权可能在排队期间被撤销：发送前必须重新读取课堂外传许可，
      // 否则“已撤销”的课堂内容仍会被上传到外部知识库。
      if (!own(this.store.state, "lessons", sync.lessonId, u).externalConsent)
        fail(403, "课堂外传许可已撤销，未发送资料");
      let bytes: Buffer;
      if (sync.kind === "report")
        bytes = Buffer.from(
          sync.reportBody ||
            reportMarkdown(own(this.store.state, "reports", sync.fileId, u)),
        );
      else {
        const file = own(this.store.state, "files", sync.fileId, u);
        if (file.deleted) fail(404, "源文件已清理");
        bytes = await readFile(resolve(this.store.dir, file.storage));
      }
      if (digest(bytes) !== sync.hash)
        fail(409, "资料在确认后发生修改，请重新确认新版本");
      if (sync.kind === "audio" && !Number.isFinite(sync.duration)) {
        const file = own(this.store.state, "files", sync.fileId, u);
        const duration = await audioDuration(
          resolve(this.store.dir, file.storage),
        );
        await this.store.write((s) => {
          s.syncs.find((x) => x.id === sid)!.duration = duration;
          own(s, "files", file.id, u).duration = duration;
        });
      }
      await this.store.write((s) => {
        const r = s.syncs.find((x) => x.id === sid)!;
        r.status = "syncing";
        r.progress = 20;
        r.error = "";
      });
      // 先查远端摘要再上传；官方适配器须保证同一幂等键不创建重复文件。
      const existing = await this.ima.findByHash(
        u.id,
        sync.libraryId,
        sync.hash,
      );
      const result =
        existing ||
        (await this.ima.upload(u.id, sync.libraryId, sync, bytes, sync.hash));
      await this.store.write((s) => {
        const r = s.syncs.find((x) => x.id === sid)!;
        r.remoteId = result.remoteId;
        r.progress = 80;
      });
      const back = await this.ima.readBack(u.id, result.remoteId);
      if (digest(back) !== sync.hash)
        fail(502, "IMA上传后回读摘要不匹配，不能认定同步成功");
      await this.store.write((s) => {
        const r = s.syncs.find((x) => x.id === sid)!;
        Object.assign(r, {
          status: "succeeded",
          progress: 100,
          finished: now(),
          remoteHash: digest(back),
        });
        if (r.kind === "report")
          for (const old of s.syncs) {
            if (
              old.id !== r.id &&
              old.owner === r.owner &&
              old.libraryId === r.libraryId &&
              old.fileId === r.fileId &&
              old.status === "failed" &&
              old.name.endsWith(".json") &&
              !old.remoteId &&
              !old.officialMediaId
            ) {
              Object.assign(old, {
                status: "superseded",
                progress: 100,
                supersededBy: r.id,
                error: "",
              });
            }
          }
        audit(s, u, "ima.verified", sid, { remoteId: result.remoteId });
      });
    } catch (e) {
      await this.store.write((s) => {
        const r = s.syncs.find((x) => x.id === sid)!;
        r.status = "failed";
        r.error = e instanceof Error ? e.message : "同步失败";
      });
    }
  }
  async retrySync(u: Row, sid: string, input: unknown) {
    parse(z.object({ confirmed: z.literal(true) }).strict(), input);
    const sync = own(this.store.state, "syncs", sid, u);
    if (sync.status === "succeeded") return sync;
    if (this.syncing.has(sid)) return sync;
    if (!this.ima.available(u.id)) fail(503, "请重新取得IMA授权");
    await this.store.write((s) => {
      const r = own(s, "syncs", sid, u);
      if (
        r.kind === "report" &&
        r.name.endsWith(".json") &&
        !r.remoteId &&
        !r.officialMediaId
      ) {
        const report = own(s, "reports", r.fileId, u);
        const body = reportMarkdown(report);
        Object.assign(r, {
          name: `${report.title}-评课报告-v${report.version}.md`,
          reportBody: body,
          reportVersion: report.version,
          hash: digest(body),
          size: Buffer.byteLength(body),
        });
      }
      r.status = "pending";
      r.retryAt = now();
      audit(s, u, "ima.retryConfirmed", sid);
    });
    this.startSync(sid);
    return sync;
  }
  async setImaDefault(u: Row, input: unknown) {
    const b = parse(z.object({ libraryId: text }).strict(), input);
    if (!(await this.ima.listLibraries(u.id)).some((l) => l.id === b.libraryId))
      fail(403, "目标知识库不可用");
    await this.store.write((s) => {
      const user = s.users.find((x) => x.id === u.id)!;
      user.imaDefaultLibraryId = b.libraryId;
      user.imaAutoSyncError = "";
      audit(s, u, "ima.defaultLibrary", b.libraryId);
    });
    // 首次指定知识库后，将已有正式报告一并排入同步，摘要去重避免重复上传。
    for (const report of this.store.state.reports.filter(
      (r) =>
        r.owner === u.id &&
        !this.store.state.lessons.some(
          (l) => l.id === r.lessonId && l.deletedAt,
        ),
    ))
      await this.autoSyncReport(report);
    return { ok: true };
  }
  private async autoSyncReport(report: Row) {
    const u = this.store.state.users.find((x) => x.id === report.owner);
    if (!u?.imaDefaultLibraryId) return;
    try {
      if (!this.ima.available(u.id))
        fail(503, "IMA 连接不可用，请重新连接后重试报告同步");
      const items = await this.sync(u, {
        lessonId: report.lessonId,
        libraryId: u.imaDefaultLibraryId,
        fileIds: [report.id],
        confirmed: true,
        key: id(),
      });
      if (Array.isArray(items))
        for (const item of items)
          if (item.status === "failed")
            await this.retrySync(u, item.id, { confirmed: true });
      await this.store.write((s) => {
        s.users.find((x) => x.id === u.id)!.imaAutoSyncError = "";
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : "报告自动同步失败";
      // 知识库已不在本人授权范围时不能继续用旧编号重试，否则每次同步都失败且提示永久挂着。
      const invalidLibrary = message.includes("目标知识库不在本人授权范围");
      await this.store.write((s) => {
        const user = s.users.find((x) => x.id === u.id)!;
        if (invalidLibrary) delete user.imaDefaultLibraryId;
        user.imaAutoSyncError = invalidLibrary
          ? "原默认知识库已不在当前 IMA 凭证的授权范围，已清除，请重新选择报告同步目标并保存"
          : message;
      });
    }
  }
  // 主动复核：凭证有效但默认知识库可能已失效，给用户一个自我修复入口，不必等下一次同步失败。
  async recheckIma(u: Row) {
    if (!this.ima.available(u.id)) fail(503, "请先使用本人官方 IMA 凭证连接");
    const libraries = await this.ima.listLibraries(u.id);
    const stored = String(u.imaDefaultLibraryId || "");
    if (!stored || !libraries.some((l) => l.id === stored)) {
      const cleared = !!stored;
      await this.store.write((s) => {
        const user = s.users.find((x) => x.id === u.id)!;
        if (cleared) delete user.imaDefaultLibraryId;
        user.imaAutoSyncError = cleared
          ? "原默认知识库不在当前凭证的授权范围，请重新选择报告同步目标并保存"
          : "";
        if (cleared) audit(s, u, "ima.defaultLibraryInvalid", stored);
      });
      return {
        ok: false,
        cleared,
        message: cleared
          ? "原默认知识库不在本人 IMA 授权范围，已清除该设置，请重新选择后保存"
          : "尚未设置报告默认知识库，请选择一个知识库后保存",
      };
    }
    await this.store.write((s) => {
      s.users.find((x) => x.id === u.id)!.imaAutoSyncError = "";
    });
    for (const report of this.store.state.reports.filter(
      (r) =>
        r.owner === u.id &&
        !this.store.state.lessons.some(
          (l) => l.id === r.lessonId && l.deletedAt,
        ),
    ))
      await this.autoSyncReport(report);
    return {
      ok: true,
      cleared: false,
      message: "默认知识库仍在本人授权范围，正式报告已重新排入同步",
    };
  }
  async importIma(u: Row, input: unknown) {
    const common = {
      libraryId: text,
      remoteId: text,
      folderId: z.string().max(1024).optional(),
      confirmed: z.literal(true),
    };
    const b = parse(
      z.union([
        z
          .object({
            ...common,
            lessonId: z.uuid(),
            purpose: z.enum(["classroom", "reference"]).optional(),
          })
          .strict(),
        z
          .object({
            ...common,
            target: z.literal("resources"),
            metadata: z.unknown(),
          })
          .strict(),
      ]),
      input,
    );
    const metadata =
      "target" in b ? this.resourceMetadata(u, b.metadata) : null;
    const lessonId = "lessonId" in b ? b.lessonId : null;
    const purpose = "purpose" in b ? b.purpose : undefined;
    if (lessonId) own(this.store.state, "lessons", lessonId, u);
    if (!this.ima.available(u.id)) fail(503, "请先取得IMA官方授权");
    const libraries = await this.ima.listLibraries(u.id);
    if (!libraries.some((l) => l.id === b.libraryId))
      fail(403, "知识库不在授权范围");
    const list = (
      b.folderId !== undefined && this.ima.listFolder
        ? await this.ima.listFolder(u.id, b.libraryId, b.folderId)
        : await this.ima.listFiles(u.id, b.libraryId)
    ) as Row[];
    const remote =
      list.find((f) => f.id === b.remoteId && f.nodeType !== "folder") ??
      fail(404, "IMA资料不在本人授权列表，请刷新知识库后重试");
    const downloaded = this.ima.downloadForImport
      ? await this.ima.downloadForImport(u.id, remote)
      : {
          kind: remote.kind,
          name: remote.name,
          mime: remote.mime,
          bytes: await this.ima.readBack(u.id, remote.id),
        };
    if (
      !["audio", "transcript", "design", "reference"].includes(downloaded.kind)
    )
      fail(422, "该IMA资料类型暂不支持导入");
    if (metadata && downloaded.kind === "audio")
      fail(422, "教研参考资源仅支持文档，录音请导入课堂实录");
    if (purpose === "reference" && downloaded.kind === "audio")
      fail(422, "录音应保存为课堂实录，请调整用途后重试");
    const f = await this.upload(
      u,
      lessonId,
      metadata
        ? metadata.category === "excellent"
          ? "design"
          : "reference"
        : purpose === "reference"
          ? "reference"
          : downloaded.kind === "audio"
            ? "audio"
            : purpose === "classroom"
              ? "transcript"
              : downloaded.kind,
      downloaded.name,
      downloaded.mime,
      downloaded.bytes,
      metadata
        ? {
            ...metadata,
            title:
              metadata.title ||
              downloaded.name.replace(/\.[^.]+$/, "").slice(0, 200),
            // 个人知识库授权不等于共享授权；确认共享仍使用资源库已有入口。
            visibility: "private",
            scope: "本人授权的教研参考资料",
            source: "IMA个人知识库",
          }
        : {},
    );
    await this.store.write((s) => {
      const saved = s.files.find((x) => x.id === f.id)!;
      const source = {
        provider: "ima",
        libraryId: b.libraryId,
        remoteId: remote.id,
        importedAt: now(),
      };
      if (metadata) saved.imaSource = source;
      else saved.source = source;
      audit(s, u, "ima.import", f.id, {
        libraryId: b.libraryId,
        remoteId: remote.id,
      });
    });
    return { id: f.id, name: f.name, visibility: f.visibility };
  }
}
