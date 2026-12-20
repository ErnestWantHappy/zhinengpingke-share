import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { createApp } from "../dist/app.js";
import { row } from "../dist/domain.js";

const lesson = (sourceType = "transcript") => ({ teacher: "同名教师", subject: "信息科技", title: "编码", date: "2026-10-19", sourceType });
const metadata = { category: "excellent", subject: "信息科技", source: "合成测试自有内容", scope: "允许同学科教研使用", grade: "七年级", stage: "初中", title: "编码", edition: "2026", honor: "测试" };
const fake = { available: () => true, evaluate: async (_l: any, t: any) => ({ summary: "这是合成业务测试的课堂评价，非真实模型调用。", dimensions: t.dimensions.map((d: any) => ({ key: d.key, score: 4, reason: "依据课堂逐字稿真实文本校验。", evidence: [{ quote: "请解释编码", segment: null }] })), highlights: [], issues: [], suggestions: ["继续完善证据"] }) };

test("V1.1隔离业务：逐字稿直达报告、资源权限、来源保护、教师回退、增量API", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-v11-"));
  const svc = new ReviewService(new Store(directory), fake);
  const { app } = await createApp(svc);
  try {
    const a = svc.store.state.users[0];
    a.mustChange = false;
    const b = row("system", { username: "other", name: "同学科", subjects: ["信息科技"], active: true, quota: 10, budget: 10, used: 0 });
    const c = row("system", { username: "different", name: "异学科", subjects: ["数学"], active: true, quota: 10, budget: 10, used: 0 });
    await svc.store.write((s) => s.users.push(b, c));
    const first = await svc.createLesson(a, lesson());
    const second = await svc.createLesson(a, lesson());
    assert.notEqual(first.teacherId, second.teacherId, "同名不可自动合并");
    const merge = await svc.mergeTeachers(a, { sourceId: first.teacherId, targetId: second.teacherId, confirmed: true });
    await svc.revertTeacherMerge(a, merge.revisionId, { confirmed: true });
    assert.notEqual(svc.store.state.lessons[0].teacherId, svc.store.state.lessons[1].teacherId);
    const beforeAsr = svc.store.state.usage.length;
    const source = await svc.upload(a, first.id, "transcript", "课堂.txt", "text/plain", Buffer.from("请解释编码。这是可核对的合成课堂逐字稿，用来验证课堂证据与正式报告。"));
    assert.match(svc.store.state.lessons[0].transcript, /请解释编码/);
    assert.equal(svc.store.state.usage.length, beforeAsr);
    assert.equal(svc.store.state.tasks.length, 0);
    await svc.upload(a, first.id, "transcript", "替换.txt", "text/plain", Buffer.from("另一个来源"));
    assert.match(svc.store.state.lessons[0].transcript, /请解释编码/, "补充稿件不能覆盖当前正文");
    const resource = await svc.uploadResource(a, metadata, "参考.txt", "text/plain", Buffer.from("参考内容与课堂设计明确区分。"));
    assert.equal(svc.file(b, resource.id).visibility, "shared");
    await svc.requestShare(a, resource.id, { action: "request", confirmed: true });
    assert.equal(svc.file(b, resource.id).visibility, "shared");
    // 异学科账号不得读到同学科共享资料（列表与下载同一口径）。
    assert.equal(svc.bootstrap(c).files.some((f: any) => f.id === resource.id), false);
    assert.throws(() => svc.file(c, resource.id), /无权访问/);
    await assert.rejects(() => svc.requestShare(a, source.id, { action: "request", confirmed: true }), /仅允许/);
    await svc.requestShare(a, resource.id, { action: "revoke", confirmed: true });
    assert.throws(() => svc.file(b, resource.id));
    const prep = svc.preparation(a, first.id);
    assert.ok(prep.templateId);
    assert.ok(prep.materialIds.includes(resource.id));
    await svc.externalConsent(a, { allowed: true });
    const task = await svc.task(a, { lessonId: first.id, kind: "evaluation", key: randomUUID() });
    await svc.waitIdle();
    assert.equal(svc.store.state.tasks.find((t) => t.id === task.id)?.status, "succeeded");
    assert.equal(svc.store.state.reports.length, 1);
    assert.ok(svc.store.state.reports[0].teacherId);
    await assert.rejects(() => svc.replaceSource(a, first.id, { sourceType: "audio", version: svc.store.state.lessons[0].version, confirmed: true }), /正式报告/);
    await assert.rejects(() => svc.deleteFile(a, source.id, { confirmed: true }), /关联/);
    await assert.rejects(() => svc.deleteFile(a, resource.id, { confirmed: true }), /关联/);
    const status = svc.taskStatuses(a, [], first.id);
    assert.equal(status.reports.length, 1);
    assert.equal(status.lessons.length, 1);
    assert.equal(svc.taskStatuses(b, [task.id]).tasks.length, 0);
    const loginPassword = "GeneratedStrong12345!";
    const created = await svc.manageUser(a, { username: "strong_user", name: "测试账号", role: "researcher", subjects: ["信息科技"], quota: 10, budget: 10, active: true, password: loginPassword });
    assert.equal(created.mustChange, false);
    const login = await svc.login({ username: "strong_user", password: loginPassword });
    await request(app.getHttpServer()).get("/api/tasks/status?ids=" + task.id).set("Cookie", "review_session=" + login.token).expect(200).expect((r) => assert.deepEqual(r.body.tasks, []));
    await request(app.getHttpServer()).get("/api/account/services").set("Cookie", "review_session=" + login.token).expect(200);
    await svc.manageUser(a, { username: "strong_user", name: "测试账号", role: "researcher", subjects: ["信息科技"], quota: 10, budget: 10, active: true, mustChange: true }, created.id);
    assert.equal(svc.store.state.users.find((u) => u.id === created.id)?.mustChange, true);
    assert.ok(await readFile(join(directory, svc.store.state.files.find((f) => f.id === source.id)!.storage)));
  } finally {
    await svc.waitIdle(); await app.close(); await svc.store.close();
    assert.ok(directory.startsWith(join(tmpdir(), "review-v11-")));
    await rm(directory, { recursive: true, force: true });
  }
});

test("V1.1历史来源保守映射：唯一录音/逐字稿可继续，多份录音不猜且授权不产生费用", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-v11-source-"));
  const store = new Store(directory); await store.init();
  const audioFile = (lid: string) => row("legacy-user", { lessonId: lid, kind: "audio", name: "旧录音.wav", mime: "audio/wav", size: 10, hash: randomUUID(), storage: "files/" + randomUUID() + ".wav", deleted: false, visibility: "private" });
  const withAudio = row("legacy-user", { teacher: "李老师", subject: "信息科技", title: "旧课堂含录音", date: "2026-10-18", transcript: "", version: 1, audioFileId: randomUUID() });
  const audio1 = audioFile(withAudio.id);
  withAudio.audioFileId = audio1.id;
  const ambiguous = row("legacy-user", { teacher: "王老师", subject: "信息科技", title: "旧课堂多份录音", date: "2026-10-18", transcript: "", version: 1 });
  const bothAudio = [audioFile(ambiguous.id), audioFile(ambiguous.id)];
  const withText = row("legacy-user", { teacher: "赵老师", subject: "信息科技", title: "旧课堂含逐字稿", date: "2026-10-18", transcript: "历史课堂正文", version: 1 });
  const empty = row("legacy-user", { teacher: "陈老师", subject: "信息科技", title: "旧课堂空", date: "2026-10-18", version: 1 });
  await store.write((s) => { s.lessons.push(withAudio, ambiguous, withText, empty); s.files.push(audio1, ...bothAudio); });
  await store.close();
  const svc = new ReviewService(new Store(directory)); await svc.init();
  try {
    const get = (lid: string) => svc.store.state.lessons.find((l) => l.id === lid)!;
    assert.equal(get(withAudio.id).sourceType, "audio", "唯一旧录音可继续准备逐字稿");
    assert.equal(get(withAudio.id).sourceFileId, audio1.id);
    assert.equal(get(withAudio.id).sourceMigrated, "v1.1-conservative");
    assert.equal(get(ambiguous.id).sourceType, undefined, "多份录音无法判断主来源，不得猜测");
    assert.equal(get(withText.id).sourceType, "transcript", "历史逐字稿保持可评课");
    assert.equal(get(empty.id).sourceType, undefined);
    const audits = svc.store.state.audits.filter((a) => a.action === "lesson.source.migrate");
    assert.equal(audits.length, 2, "仅映射两节有唯一证据的课堂");
    // 账号级授权不得据此自动发起历史课堂转写，避免突然产生外部费用。
    await svc.externalConsent(svc.store.state.users[0], { allowed: true });
    assert.equal(svc.store.state.tasks.length, 0);
    const snapshot = svc.store.state.lessons.map((l) => [l.id, l.sourceType, l.sourceFileId]);
    await svc.store.close();
    const reopened = new ReviewService(new Store(directory)); await reopened.init();
    try {
      assert.deepEqual(reopened.store.state.lessons.map((l) => [l.id, l.sourceType, l.sourceFileId]), snapshot, "重复执行不改变映射");
      assert.equal(reopened.store.state.audits.filter((a) => a.action === "lesson.source.migrate").length, 2, "重复执行不重复写审计");
    } finally { await reopened.store.close(); }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("V1.1历史教师迁移幂等且保留原姓名、密码哈希、文件、报告", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-v11-migrate-"));
  const store = new Store(directory); await store.init();
  const oldLesson = row("legacy-user", { teacher: "张老师", subject: "信息科技", school: "", transcript: "历史正文", version: 1 });
  const report = row("legacy-user", { lessonId: oldLesson.id, sourceSnapshot: { teacher: "张老师", transcript: "历史正文" } });
  await store.write((s) => { s.lessons.push(oldLesson, row("legacy-user", { ...oldLesson, id: randomUUID() })); s.reports.push(report); });
  await store.close();
  const svc = new ReviewService(new Store(directory)); await svc.init();
  const ids = svc.store.state.lessons.map((l) => l.teacherId);
  assert.equal(new Set(ids).size, 2);
  assert.equal(svc.store.state.reports[0].teacherId, ids[0]);
  const hash = svc.store.state.users[0].passwordHash;
  const snapshot = JSON.stringify(svc.store.state.reports[0].sourceSnapshot);
  await svc.store.close();
  const reopened = new ReviewService(new Store(directory)); await reopened.init();
  try {
    assert.deepEqual(reopened.store.state.lessons.map((l) => l.teacherId), ids);
    assert.equal(reopened.store.state.teachers.length, 2);
    assert.equal(reopened.store.state.users[0].passwordHash, hash);
    assert.equal(JSON.stringify(reopened.store.state.reports[0].sourceSnapshot), snapshot);
  } finally { await reopened.store.close(); assert.ok(directory.startsWith(join(tmpdir(), "review-v11-migrate-"))); await rm(directory, { recursive: true, force: true }); }
});
