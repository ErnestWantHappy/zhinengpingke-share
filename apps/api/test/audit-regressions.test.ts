import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { createApp } from "../dist/app.js";
import { row, validateEvaluation, fail } from "../dist/domain.js";
import { pcmWav } from "../dist/audio-segments.js";
import { AsrSubmissionUnknown } from "../dist/tencent.js";

// 模板维度可能增加，夹具按传入模板生成，避免校验判为“维度与模板不符”。
const fixture = (template?: any) => ({
  summary: "仅供离线回归的合成教学分析结果。",
  dimensions: (template?.dimensions || []).map((d: any) => ({
    key: d.key,
    score: 3,
    reason: "根据文本核对可观察教学行为",
    evidence: [] as any[],
  })),
  highlights: [],
  issues: [],
  suggestions: ["补充课堂观察证据"],
});

test("审计回归：空证据、重试、账号熔断、零配额、未知ASR补查与代理限流", async () => {
  process.env.BOOTSTRAP_PASSWORD = "Synthetic123!";
  const dir = await mkdtemp(join(tmpdir(), "review-audit-"));
  let calls = 0;
  const provider = {
    available: () => true,
    metadata: () => ({
      model: "synthetic-model",
      provider: "offline",
      promptVersion: "test-v1",
    }),
    evaluate: async (_lesson: any, template: any) => {
      calls++;
      if (calls === 1) fail(422, "模型未返回有效JSON");
      return fixture(template);
    },
  };
  const svc = new ReviewService(new Store(dir), provider);
  const { app } = await createApp(svc);
  await app.init();
  const admin = svc.store.state.users[0];
  try {
    await svc.changePassword(admin, {
      old: "Synthetic123!",
      password: "Changed123!",
    });
    const a = await svc.manageUser(admin, {
      username: "audit_a",
      name: "合成账号A",
      role: "researcher",
      subjects: ["信息科技"],
      quota: 20,
      budget: 100,
      active: true,
      password: "Test123!",
    });
    const b = await svc.manageUser(admin, {
      username: "audit_b",
      name: "合成账号B",
      role: "researcher",
      subjects: ["信息科技"],
      quota: 0,
      budget: 100,
      active: true,
      password: "Test123!",
    });
    const lesson = await svc.createLesson(a as any, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "回归合成课堂",
      date: "2026-10-17",
    });
    await svc.consent(a as any, lesson.id, {
      approved: true,
      unitAuthorization: "合成测试许可",
      external: true,
    });
    await svc.store.write((s) => {
      s.lessons.find((l) => l.id === lesson.id)!.transcript =
        "教师：请同学解释编码。";
    });
    const template = svc.store.state.templates[0];
    const body = {
      lessonId: lesson.id,
      kind: "evaluation",
      templateId: template.id,
      key: randomUUID(),
      externalConfirmed: true,
    };
    const task = await svc.task(a as any, body);
    await svc.waitIdle();
    const report = svc.store.state.reports.find((r) => r.taskId === task.id)!;
    assert.equal(calls, 2);
    assert.equal(report.model, "synthetic-model");
    assert.ok(
      report.evaluation.dimensions.every(
        (d: any) => d.evidenceStatus === "insufficient",
      ),
    );
    assert.equal(
      svc.store.state.usage.filter((u) => u.taskId === task.id).length,
      1,
    );
    assert.equal((await svc.task(a as any, body)).id, task.id);
    const normalized = fixture(template);
    normalized.dimensions[0].evidence = [
      { quote: "请同学 解释编码", segment: null },
    ];
    assert.equal(
      validateEvaluation(normalized, svc.store.state.lessons[0], template)
        .dimensions[0].evidence[0].matchSimilarity,
      1,
    );
    normalized.dimensions[0].evidence[0].quote = "完全不存在的引用";
    assert.throws(
      () =>
        validateEvaluation(normalized, svc.store.state.lessons[0], template),
      /证据不在/,
    );
    const other = await svc.createLesson(b as any, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "零配额",
      date: "2026-10-17",
    });
    await svc.consent(b as any, other.id, {
      approved: true,
      unitAuthorization: "合成测试许可",
      external: true,
    });
    await assert.rejects(
      svc.task(b as any, { ...body, lessonId: other.id, key: randomUUID() }),
      (e: any) => e.getStatus() === 429,
    );
    await svc.store.write((s) => {
      for (let i = 0; i < 3; i++)
        s.tasks.push(row(b.id, { kind: "evaluation", status: "failed" }));
    });
    const next = await svc.task(a as any, { ...body, key: randomUUID() });
    await svc.waitIdle();
    assert.equal(
      svc.store.state.tasks.find((t) => t.id === next.id)!.status,
      "succeeded",
    );
    await svc.clearCircuit(admin, { owner: b.id, kind: "evaluation" });
    assert.ok(
      svc.store.state.tasks
        .filter((t) => t.owner === b.id)
        .every((t) => t.circuitCleared),
    );

    svc.asr.available = () => true;
    let submitted = 0;
    svc.asr.transcribe = async (_file, _bytes, _persisted, remoteId) => {
      if (!remoteId) {
        submitted++;
        throw new AsrSubmissionUnknown();
      }
      assert.equal(remoteId, 12345);
      return {
        text: "合成转写",
        segments: [{ start: 0, end: 1, text: "合成转写" }],
      };
    };
    const file = await svc.upload(
      a as any,
      lesson.id,
      "audio",
      "test.wav",
      "audio/wav",
      pcmWav(Buffer.alloc(32000)),
    );
    const asr = await svc.task(a as any, {
      lessonId: lesson.id,
      kind: "asr",
      fileId: file.id,
      key: randomUUID(),
      externalConfirmed: true,
    });
    await svc.waitIdle();
    assert.equal(
      svc.store.state.tasks.find((t) => t.id === asr.id)!.status,
      "submission_unknown",
    );
    await assert.rejects(
      svc.retryTask(a as any, asr.id, { confirmed: true, key: randomUUID() }),
      /提交结果未知/,
    );
    await assert.rejects(
      svc.task(a as any, {
        lessonId: lesson.id,
        kind: "asr",
        fileId: file.id,
        key: randomUUID(),
        externalConfirmed: true,
      }),
      /已有任务/,
    );
    await svc.retryTask(a as any, asr.id, {
      confirmed: true,
      key: randomUUID(),
      remoteTaskId: 12345,
    });
    await svc.waitIdle();
    assert.equal(submitted, 1);
    assert.equal(
      svc.store.state.tasks.find((t) => t.id === asr.id)!.status,
      "succeeded",
    );
    assert.equal(
      svc.store.state.usage.filter((u) => u.taskId === asr.id).length,
      1,
    );
    assert.equal(svc.store.state.tasks.find((t) => t.id === asr.id)!.needsMerge, true);
    await svc.applyAsr(a as any, asr.id, { version: svc.store.state.lessons[0].version, confirmed: true });
    assert.equal(svc.store.state.lessons[0].timingSource, "asr");

    for (let i = 0; i < 21; i++)
      await request(app.getHttpServer())
        .post("/api/auth/login")
        .set("X-Forwarded-For", "192.0.2.1")
        .send({ username: "audit_a", password: "wrong" });
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .set("X-Forwarded-For", "192.0.2.1")
      .send({ username: "audit_a", password: "Test123!" })
      .expect(429);
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .set("X-Forwarded-For", "192.0.2.2")
      .send({ username: "audit_a", password: "Test123!" })
      .expect(201);
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .set("X-Forwarded-For", "192.0.2.1")
      .send({ username: "audit_b", password: "Test123!" })
      .expect(201);
  } finally {
    await svc.waitIdle();
    await app.close();
    await svc.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
