import { test } from "node:test";
import assert from "node:assert/strict";
import { validateEvaluation } from "../dist/domain.js";
import { reportMarkdown } from "../dist/report-markdown.js";

const template: any = {
  name: "小维度测试模板",
  version: 2,
  dimensions: [
    {
      key: "goal",
      label: "问题设计",
      weight: 50,
      core: true,
      subdimensions: [
        { key: "A1", label: "核心问题", weight: 30 },
        { key: "A2", label: "问题链", weight: 20 },
      ],
    },
    { key: "learning", label: "学习参与", weight: 30, core: true },
    { key: "assessment", label: "评价设计", weight: 20, core: true },
  ],
};
const lesson: any = {
  transcript: "请解释编码。比较两种方案。",
  segments: [
    { start: 0, end: 5, text: "请解释编码。" },
    { start: 5, end: 10, text: "比较两种方案。" },
  ],
  timingSource: "asr",
  audioFileId: "audio-1",
};
const result = () => ({
  summary: "这是一段用于验证小维度折算的合成评语，覆盖课堂中的两次提问。",
  oralReview:
    "合成交流稿：本课让学生解释编码，再比较两种方案，下一步可以追问两种方案各自的适用条件。",
  dimensions: [
    {
      key: "goal",
      score: 3,
      reason: "维度理由：课堂围绕编码展开，学生有解释和比较。",
      evidence: [],
      subdimensions: [
        {
          key: "A1",
          score: 4,
          reason: "学生被要求解释编码，说明核心问题明确；但追问还可以更开放。",
          evidence: [{ quote: "请解释编码", segment: 0 }],
        },
        {
          key: "A2",
          score: 3,
          reason: "课堂安排了两种方案比较，问题链基本成立，但缺少迁移环节。",
          evidence: [{ quote: "比较两种方案", segment: 1 }],
        },
      ],
    },
    {
      key: "learning",
      score: 4,
      reason: "学生有表达机会，参与方式以回答为主。",
      evidence: [{ quote: "请解释编码", segment: 0 }],
    },
    {
      key: "assessment",
      score: 5,
      reason: "课堂用比较任务检验理解，评价指向明确。",
      evidence: [{ quote: "比较两种方案", segment: 1 }],
    },
  ],
  highlights: [
    {
      text: "核心问题明确，学生需要解释编码。",
      dimensionKey: "goal",
      evidence: [{ quote: "请解释编码", segment: 0 }],
    },
  ],
  issues: ["问题链的迁移环节还可以补一个真实情境任务。"],
  suggestions: ["下次可以追问两种方案分别适合什么情况。"],
});

test("小项分数按分值折算，大维度分由小项反算，总分仍为100分制", () => {
  const evaluation: any = validateEvaluation(result(), lesson, template);
  const goal = evaluation.dimensions.find((d: any) => d.key === "goal");
  assert.equal(goal.subdimensions[0].weightedScore, 24);
  assert.equal(goal.subdimensions[1].weightedScore, 12);
  assert.equal(goal.weightedScore, 36);
  assert.equal(goal.score, 3.6);
  assert.equal(evaluation.dimensions[1].weightedScore, 24);
  assert.equal(evaluation.dimensions[2].weightedScore, 20);
  assert.equal(evaluation.total, 80);
  assert.equal(evaluation.unit, "/100");
  assert.equal(goal.subdimensions[0].evidenceStatus, "verified");
  assert.equal(evaluation.highlights[0].evidenceStatus, "verified");
});

test("缺少小项或小项key不符时拒绝归档", () => {
  const missing = result();
  missing.dimensions[0].subdimensions.pop();
  assert.throws(
    () => validateEvaluation(missing, lesson, template),
    (error: any) =>
      error.getStatus?.() === 422 && /小维度与模板不符/.test(error.message),
  );
  const extra = result();
  extra.dimensions[0].subdimensions[0].key = "A9";
  assert.throws(
    () => validateEvaluation(extra, lesson, template),
    (error: any) =>
      error.getStatus?.() === 422 && /小维度与模板不符/.test(error.message),
  );
});

test("严格模式拒绝虚构引用，宽松模式丢弃引用并标记证据不足", () => {
  const unreliable = result();
  unreliable.dimensions[0].subdimensions[0].evidence = [
    { quote: "这句原文不存在", segment: null },
  ];
  assert.throws(
    () => validateEvaluation(unreliable, lesson, template),
    (error: any) =>
      error.getStatus?.() === 422 && /证据不在逐字稿中/.test(error.message),
  );

  const lenient: any = validateEvaluation(unreliable, lesson, template, {
    lenientEvidence: true,
  });
  const goal = lenient.dimensions.find((d: any) => d.key === "goal");
  assert.equal(goal.subdimensions[0].evidence.length, 0);
  assert.equal(goal.subdimensions[0].evidenceStatus, "insufficient");
  assert.ok(lenient.evidenceWarnings.length > 0);
  // 引用被丢弃不影响小项分数和总分。
  assert.equal(goal.subdimensions[0].weightedScore, 24);
  assert.equal(lenient.total, 80);
});

test("亮点或问题挂错维度时只丢弃该条并记录警告", () => {
  const wrong = result();
  (wrong.highlights as any[]).push({
    text: "这条亮点引用了模板中不存在的维度。",
    dimensionKey: "unknown",
    evidence: [{ quote: "请解释编码", segment: 0 }],
  });
  const evaluation: any = validateEvaluation(wrong, lesson, template);
  assert.equal(evaluation.highlights.length, 1);
  assert.ok(
    evaluation.evidenceWarnings.some((w: string) =>
      /所属维度不在模板中/.test(w),
    ),
  );
  assert.equal(evaluation.total, 80);
});

test("Markdown 导出包含小项名称、折算分和结构化亮点引用", () => {
  const evaluation: any = validateEvaluation(result(), lesson, template);
  const markdown = reportMarkdown({
    title: "合成课堂",
    version: 1,
    subject: "信息科技",
    date: "2026-11-03",
    template,
    evaluation,
    sourceSnapshot: { stage: "初中" },
  } as any);
  assert.match(markdown, /### A1 核心问题 24\/30分/);
  assert.match(markdown, /### A2 问题链 12\/20分/);
  assert.match(markdown, /> 请解释编码/);
  assert.match(markdown, /课堂优点|核心问题明确/);
});
