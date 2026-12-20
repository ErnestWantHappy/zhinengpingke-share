import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { row } from "../dist/domain.js";

// 本轮审查修复的隔离回归，全部使用合成数据与合成适配器，不调用任何外部服务。
const lessonInput = (title: string, sourceType = "transcript") => ({
  teacher: "合成教师",
  school: "合成学校",
  subject: "信息科技",
  title,
  date: "2026-10-20",
  sourceType,
});
const templateFixture = (template: any) => ({
  summary: "这是用于回归验证的合成课堂评价，不包含真实模型输出。",
  dimensions: (template?.dimensions || []).map((d: any) => ({
    key: d.key,
    score: 4,
    reason: "依据合成课堂中的文本片段验证归档链路。",
    evidence: [{ quote: "请解释编码", segment: null }],
  })),
  highlights: ["合成亮点"],
  issues: ["合成问题"],
  suggestions: ["合成建议"],
});

test("审查回归：合并期间归档跟随教师、回退迁回报告、录音收尾失败不删文件、去重恢复来源", async () => {
  const dir = await mkdtemp(join(tmpdir(), "review-audit2-"));
  let release!: () => void;
  let blocked!: () => void;
  const gatePromise = new Promise<void>((r) => (release = r));
  // 评课已进入模型调用的信号，避免测试在任务还没启动时就去合并教师。
  const started = new Promise<void>((r) => (blocked = r));
  let hold = false;
  const fake = {
    available: () => true,
    evaluate: async (_l: any, t: any) => {
      if (hold) {
        hold = false;
        blocked();
        await gatePromise;
      }
      return templateFixture(t);
    },
  };
  const svc = new ReviewService(new Store(dir), fake as any);
  await svc.init();
  try {
    const u = svc.store.state.users[0];
    u.mustChange = false;
    const source = await svc.createLesson(u, lessonInput("回归课堂一"));
    const target = await svc.createLesson(u, lessonInput("回归课堂二"));
    await svc.consent(u, source.id, {
      approved: true,
      unitAuthorization: "",
      external: true,
    });
    await svc.upload(
      u,
      source.id,
      "transcript",
      "课堂.txt",
      "text/plain",
      Buffer.from("请解释编码。这是用于回归验证的合成课堂逐字稿。"),
    );

    // 1) 评课进行中合并教师：新报告必须落到合并后的有效教师。
    hold = true;
    const pending = svc.task(u, {
      lessonId: source.id,
      kind: "evaluation",
      key: randomUUID(),
      externalConfirmed: true,
    });
    await started;
    await svc.mergeTeachers(u, {
      sourceId: source.teacherId,
      targetId: target.teacherId,
      confirmed: true,
    });
    release();
    const task = await pending;
    await svc.waitIdle();
    // 队列收尾可能晚于 waitIdle，这里等到任务落定再断言。
    for (let i = 0; i < 100; i++) {
      const t = svc.store.state.tasks.find((x) => x.id === task.id);
      if (t && ["succeeded", "failed"].includes(t.status)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const report = svc.store.state.reports.find(
      (r) => r.taskId === task.id,
    ) as any;
    assert.ok(report, "报告应已归档");
    assert.equal(
      report.teacherId,
      target.teacherId,
      "报告必须挂在合并后的教师档案下",
    );

    // 2) 回退合并：课堂与合并后生成的报告一起回到原教师。
    const merge = svc.store.state.revisions.find(
      (r) => r.kind === "teacher-merge",
    ) as any;
    await svc.revertTeacherMerge(u, merge.id, { confirmed: true });
    assert.equal(
      svc.store.state.lessons.find((l) => l.id === source.id)!.teacherId,
      source.teacherId,
    );
    assert.equal(
      svc.store.state.reports.find((r) => r.id === report.id)!.teacherId,
      source.teacherId,
      "合并后生成的新报告也必须随课堂迁回",
    );

    // 3) 收尾阶段（准备转写）失败时，已归档的整段录音不能被删除。
    const second = await svc.createLesson(u, lessonInput("回归课堂三", "audio"));
    const session = randomUUID();
    const webm = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      Buffer.alloc(2048, 7),
    ]);
    const { digest } = await import("../dist/domain.js");
    await svc.chunk(
      u,
      second.id,
      {
        session,
        seq: 0,
        mime: "audio/webm",
        hash: digest(webm),
      },
      webm,
    );
    const originalPrepare = (svc as any).prepareSourceFile;
    (svc as any).prepareSourceFile = async () => {
      throw new Error("合成收尾失败");
    };
    await assert.rejects(
      svc.finalize(u, second.id, { session, count: 1 }),
      /合成收尾失败/,
    );
    const audio = svc.store.state.files.find(
      (f) => f.lessonId === second.id && f.kind === "audio",
    );
    assert.ok(audio, "录音记录应已入库");
    await access(resolve(svc.store.dir, audio!.storage));
    (svc as any).prepareSourceFile = originalPrepare;

    // 4) 来源替换后重传同一录音：去重命中也要恢复主来源关联。
    await svc.replaceSource(u, second.id, {
      sourceType: "audio",
      version: svc.store.state.lessons.find((l) => l.id === second.id)!.version,
      confirmed: true,
    });
    const cleared = svc.store.state.lessons.find((l) => l.id === second.id)!;
    assert.equal(cleared.sourceFileId, null);
    await svc.upload(
      u,
      second.id,
      "audio",
      audio!.name,
      "audio/webm",
      webm,
      {},
      false,
    );
    const restored = svc.store.state.lessons.find((l) => l.id === second.id)!;
    assert.equal(restored.sourceFileId, audio!.id);
    assert.equal(restored.audioFileId, audio!.id);
  } finally {
    await svc.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("审查回归：报告可连续修订、模板过期版本被拒、时间码微小重叠可保存", async () => {
  const dir = await mkdtemp(join(tmpdir(), "review-audit2b-"));
  const fake = {
    available: () => true,
    evaluate: async (_l: any, t: any) => templateFixture(t),
  };
  const svc = new ReviewService(new Store(dir), fake as any);
  await svc.init();
  try {
    const u = svc.store.state.users[0];
    u.mustChange = false;
    const lesson = await svc.createLesson(u, lessonInput("回归课堂四"));
    await svc.consent(u, lesson.id, {
      approved: true,
      unitAuthorization: "",
      external: true,
    });
    await svc.upload(
      u,
      lesson.id,
      "transcript",
      "课堂.txt",
      "text/plain",
      Buffer.from("请解释编码。这是用于回归验证的合成课堂逐字稿。"),
    );
    const task = await svc.task(u, {
      lessonId: lesson.id,
      kind: "evaluation",
      key: randomUUID(),
      externalConfirmed: true,
    });
    await svc.waitIdle();
    const report = svc.store.state.reports.find((r) => r.taskId === task.id)!;

    // 1) 同一页面连续修订：第二处修改用上一次返回的版本号即可成功。
    const first = await svc.editReport(u, report.id, {
      version: 1,
      summary: "这是第一次人工修订后的合成评价文本，用于验证连续保存。",
      reason: "第一次修订",
    });
    assert.equal(first.version, 2);
    const second = await svc.editReport(u, report.id, {
      version: first.version,
      summary: "这是第二次人工修订后的合成评价文本，继续验证连续保存。",
      reason: "第二次修订",
    });
    assert.equal(second.version, 3);

    // 2) 以过期版本为基线再次发布模板：拒绝，而不是生成同号版本被隐藏。
    const body = {
      name: "合成标准",
      subject: "信息科技",
      visibility: "private" as const,
      dimensions: svc.store.state.templates[0].dimensions,
      standard: "合成评价标准，用于验证模板版本唯一性。",
    };
    const v1 = await svc.template(u, body);
    const v2 = await svc.template(u, body, v1.id);
    assert.equal(v2.version, 2);
    await assert.rejects(
      () => svc.template(u, body, v1.id),
      /已有更新的版本/,
    );

    // 3) 识别分段毫秒级重叠：自动对齐后保存成功；真实逆序仍拒绝。
    const base = {
      version: svc.store.state.lessons.find((l) => l.id === lesson.id)!.version,
      text: "请解释编码。这是第二段。",
      timingSource: "manual" as const,
      audioFileId: null,
    };
    const saved = await svc.transcript(u, lesson.id, {
      ...base,
      segments: [
        { start: 0, end: 5, text: "请解释编码" },
        { start: 4.9, end: 9, text: "这是第二段" },
      ],
    });
    assert.equal(saved.segments[1].start, 5);
    await assert.rejects(
      () =>
        svc.transcript(u, lesson.id, {
          ...base,
          version: saved.version,
          segments: [
            { start: 0, end: 8, text: "请解释编码" },
            { start: 2, end: 9, text: "这是第二段" },
          ],
        }),
      /时间码顺序有误/,
    );
  } finally {
    await svc.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("审查回归：撤销外传授权后，排队中的IMA同步不再上传", async () => {
  const dir = await mkdtemp(join(tmpdir(), "review-audit2c-"));
  const uploads: string[] = [];
  const adapter = {
    available: () => true,
    authorize: async () => "",
    listLibraries: async () => [{ id: "lib", name: "合成库" }],
    listFiles: async () => [],
    upload: async (_u: string, _l: string, f: any) => {
      uploads.push(f.name);
      return { remoteId: randomUUID(), hash: "x" };
    },
    findByHash: async () => null,
    readBack: async () => Buffer.from("x"),
    revoke: async () => {},
  };
  const svc = new ReviewService(
    new Store(dir),
    { available: () => false, evaluate: async () => ({}) } as any,
    adapter as any,
  );
  await svc.init();
  try {
    const u = svc.store.state.users[0];
    u.mustChange = false;
    const lesson = await svc.createLesson(u, lessonInput("回归课堂五"));
    await svc.consent(u, lesson.id, {
      approved: true,
      unitAuthorization: "",
      external: true,
    });
    const file = await svc.upload(
      u,
      lesson.id,
      "design",
      "合成教案.txt",
      "text/plain",
      Buffer.from("合成教案正文，用于验证撤销外传后不再上传。"),
      {},
      false,
    );
    const sync = row(u.id, {
      lessonId: lesson.id,
      libraryId: "lib",
      fileId: file.id,
      kind: "design",
      name: file.name,
      hash: file.hash,
      size: file.size,
      status: "pending",
      progress: 0,
    });
    await svc.store.write((s) => s.syncs.push(sync));
    // 排队期间撤销外传许可。
    await svc.consent(u, lesson.id, {
      approved: true,
      unitAuthorization: "",
      external: false,
    });
    await (svc as any).runSync(sync.id);
    assert.equal(uploads.length, 0, "撤销授权后不得再有上传");
    assert.equal(
      svc.store.state.syncs.find((s) => s.id === sync.id)!.status,
      "failed",
    );
  } finally {
    await svc.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
