import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { row, validateEvaluation } from "../dist/domain.js";
import { reportMarkdown } from "../dist/report-markdown.js";
import { LlmProvider } from "../dist/providers.js";

const dimensions = [
  { key: "goal", label: "目标", weight: 50, core: true },
  { key: "learning", label: "学习", weight: 30, core: true },
  { key: "assessment", label: "评价", weight: 20, core: true },
];
const result = () => ({
  summary: "合成评语：本课通过比较两种编码讨论信息表达。",
  oralReview:
    "合成交流稿：这节课值得保留的是让学生解释编码的环节，下次可以追问两种方案分别适合什么情况。",
  dimensions: dimensions.map((d, i) => ({
    key: d.key,
    score: [4, 3, 5][i],
    reason: "引用合成课堂原文讨论。",
    evidence: [{ quote: "请解释编码", segment: 99 }],
  })),
  highlights: ["合成课堂亮点"],
  issues: ["合成课堂问题"],
  suggestions: ["合成课堂建议"],
});

test("模型请求不重复发送分段正文，保留完整课堂与口语评课契约", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnabled = process.env.EXTERNAL_CALLS_ENABLED;
  process.env.EXTERNAL_CALLS_ENABLED = "true";
  let request: any;
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(String(options?.body));
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(result()) } }],
      }),
      { status: 200 },
    );
  };
  try {
    const provider = new LlmProvider({
      baseUrl: "https://fixture.invalid/v1",
      model: "synthetic-test",
      apiKey: "synthetic-only",
    });
    const lesson: any = {
      title: "编码",
      transcript: "请解释编码。这是完整合成课堂原文。",
      segments: [{ start: 0, end: 5, text: "请解释编码" }],
    };
    const response: any = await provider.evaluate(
      lesson,
      { dimensions } as any,
      [],
    );
    const payload = JSON.parse(request.messages[1].content);
    assert.equal(payload.transcript, lesson.transcript);
    assert.equal("segments" in payload, false);
    assert.match(request.messages[0].content, /oralReview/);
    assert.match(response.oralReview, /合成交流稿/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnabled === undefined)
      delete process.env.EXTERNAL_CALLS_ENABLED;
    else process.env.EXTERNAL_CALLS_ENABLED = originalEnabled;
  }
});

test("百分制按比例折算；错索引唯一定位，跨段和重复不猜时间，假引用拒绝", () => {
  const lesson: any = {
    transcript: "请解释编码。比较两种方案。",
    segments: [{ text: "请解释编码。" }, { text: "比较两种方案。" }],
    timingSource: "asr",
    audioFileId: randomUUID(),
  };
  const template: any = { dimensions };
  const evaluated = validateEvaluation(result(), lesson, template);
  assert.equal(evaluated.total, 78);
  assert.equal(evaluated.unit, "/100");
  assert.deepEqual(
    evaluated.dimensions.map((d) => d.weightedScore),
    [40, 18, 20],
  );
  assert.equal(evaluated.dimensions[0].evidence[0].segment, 0);
  const duplicate = validateEvaluation(
    result(),
    { ...lesson, segments: [{ text: "请解释编码" }, { text: "请解释编码" }] },
    template,
  );
  assert.equal(duplicate.dimensions[0].evidence[0].segment, null);
  const untimed = validateEvaluation(
    result(),
    { ...lesson, segments: [], timingSource: "none", audioFileId: null },
    template,
  );
  assert.equal(untimed.dimensions[0].evidence[0].segment, null);
  assert.equal(untimed.timingAvailable, false);
  const cross = result();
  cross.dimensions[0].evidence[0].quote = "编码。比较";
  assert.equal(
    validateEvaluation(cross, lesson, template).dimensions[0].evidence[0]
      .segment,
    null,
  );
  const fake = result();
  fake.dimensions[0].evidence[0].quote = "课堂没有说过的句子";
  assert.throws(
    () => validateEvaluation(fake, lesson, template),
    /证据不在逐字稿/,
  );
});

test("数百份资源择优参考、模板转私有隐藏旧公共版本、任务阶段和导出持久化", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-improvements-"));
  const fake = { available: () => true, evaluate: async () => result() };
  const svc = new ReviewService(new Store(directory), fake);
  await svc.init();
  try {
    const user = {
      ...svc.store.state.users[0],
      id: randomUUID(),
      role: "researcher",
      subjects: ["信息科技"],
      used: 0,
      quota: 20,
      budget: 20,
    };
    const other = { ...user, id: randomUUID() };
    await svc.store.write((s) => {
      s.users.push(user, other);
    });
    const template = await svc.template(user, {
      name: "我的评价标准",
      subject: "信息科技",
      visibility: "shared",
      standard: "依据真实课堂文本进行评价，不臆测现场情况。",
      dimensions,
    });
    assert.ok(
      !svc.bootstrap(other).templates.some((t) => t.id === template.id),
    );
    const privateTemplate = await svc.template(
      user,
      {
        name: template.name,
        subject: template.subject,
        visibility: "private",
        standard: template.standard,
        dimensions,
      },
      template.id,
    );
    assert.ok(
      !svc.bootstrap(other).templates.some((t) => t.family === template.family),
    );
    const lesson = await svc.createLesson(user, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "编码",
      date: "2026-10-20",
      sourceType: "transcript",
    });
    await svc.upload(
      user,
      lesson.id,
      "transcript",
      "合成实录.txt",
      "text/plain",
      Buffer.from("请解释编码。这是合成测试课堂。"),
    );
    const matched = row(user.id, {
      kind: "design",
      category: "excellent",
      subject: "信息科技",
      title: "编码教学设计",
      name: "编码设计.txt",
      extracted: "比较编码方式并解释信息。",
      visibility: "shared",
    });
    const ownDesign = row(user.id, {
      ...matched,
      id: randomUUID(),
      lessonId: lesson.id,
      name: "本课教案.txt",
    });
    await svc.store.write((s) => {
      s.files.push(
        matched,
        ownDesign,
        ...Array.from({ length: 300 }, (_, i) =>
          row(user.id, {
            kind: "design",
            category: "excellent",
            subject: "信息科技",
            title: `网络安全${i}`,
            name: `网络安全${i}.txt`,
            extracted: "防止泄露密码",
            visibility: "shared",
          }),
        ),
      );
    });
    const selection = svc.preparation(user, lesson.id).materialIds;
    assert.equal(selection.length, 2);
    assert.equal(selection[0], ownDesign.id);
    assert.ok(selection.includes(matched.id));
    await svc.externalConsent(user, { allowed: true });
    const task = await svc.task(user, {
      lessonId: lesson.id,
      kind: "evaluation",
      templateId: privateTemplate.id,
      key: randomUUID(),
      externalConfirmed: true,
    });
    await svc.waitIdle();
    const saved = svc.store.state.tasks.find((t) => t.id === task.id)!;
    assert.equal(saved.status, "succeeded");
    assert.ok(
      saved.stageHistory.some((stage: any) => stage.stage.includes("等待结果")),
    );
    assert.ok(
      saved.stageHistory.some((stage: any) => stage.stage.includes("核验证据")),
    );
    assert.ok(!("snapshot" in svc.taskStatuses(user, [task.id]).tasks[0]));
    const report = svc.store.state.reports.find((r) => r.taskId === task.id)!;
    assert.equal(report.evaluation.total, 78);
    assert.equal(report.materialSources.length, 2);
    assert.match(reportMarkdown(report), /总分：78\/100/);
    assert.match(reportMarkdown(report), /教研交流评课/);
    const otherLesson = await svc.createLesson(other, {
      teacher: "另一教师",
      subject: "信息科技",
      title: "编码",
      date: "2026-10-20",
      sourceType: "transcript",
    });
    await svc.upload(
      other,
      otherLesson.id,
      "transcript",
      "实录.txt",
      "text/plain",
      Buffer.from("请解释编码。"),
    );
    await svc.externalConsent(other, { allowed: true });
    const otherTask = await svc.task(other, {
      lessonId: otherLesson.id,
      kind: "evaluation",
      templateId: template.id,
      key: randomUUID(),
      materialIds: [],
      externalConfirmed: true,
    });
    assert.notEqual(otherTask.templateId, template.id);
    assert.equal(otherTask.templateId, svc.bootstrap(other).templates[0].id);
    const reopened = new Store(directory);
    await reopened.init();
    assert.equal(
      reopened.state.tasks.find((t) => t.id === task.id)!.stage,
      "报告已保存，可查看与导出",
    );
    await reopened.close();
  } finally {
    await svc.waitIdle();
    await svc.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
