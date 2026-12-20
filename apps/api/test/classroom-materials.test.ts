import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { digest } from "../dist/domain.js";
import { pcmWav } from "../dist/audio-segments.js";

test("课堂材料：跨学科、补充实录不覆盖、参考导入与报告自动同步版本隔离", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-materials-"));
  const remote = new Map<string, Buffer>();
  const uploaded: { name: string; body: string }[] = [];
  const adapter = {
    available: () => true, authorize: async () => "", revoke: async () => {},
    listLibraries: async () => [{ id: "fixture-library", name: "合成知识库" }],
    listFiles: async () => ["text-one", "text-two", "reference", "audio"].map((id) => ({ id, kind: id === "audio" ? "audio" : "transcript", name: `${id}.${id === "audio" ? "wav" : "txt"}`, mime: id === "audio" ? "audio/wav" : "text/plain" })),
    findByHash: async (_u: string, _l: string, hash: string) => {
      const item = [...remote].find(([, bytes]) => digest(bytes) === hash);
      return item ? { remoteId: item[0] } : null;
    },
    upload: async (_u: string, _l: string, f: any, bytes: Buffer) => {
      assert.match(f.name, /\.md$/);
      assert.match(bytes.toString(), /综合评价/);
      const id = randomUUID(); remote.set(id, bytes);
      uploaded.push({ name: f.name, body: bytes.toString() }); return { remoteId: id };
    },
    readBack: async (_u: string, id: string) => remote.get(id) || (id === "audio" ? pcmWav(Buffer.alloc(3200)) : Buffer.from(id === "text-one" ? "请解释编码。这是合成课堂逐字稿。" : "另一份内容，不得静默覆盖人工正文。")),
  };
  const fake = { available: () => true, evaluate: async (_l: any, t: any) => ({ summary: "这是用于验证报告版本与同步流程的合成课堂评价。", dimensions: t.dimensions.map((d: any) => ({ key: d.key, score: 4, reason: "基于合成课堂文字。", evidence: [{ quote: "请解释编码", segment: null }] })), highlights: ["合成亮点"], issues: ["合成问题"], suggestions: ["进一步完善"] }) };
  const svc = new ReviewService(new Store(directory), fake, adapter);
  await svc.init();
  try {
    const user = svc.store.state.users[0];
    const lesson = await svc.createLesson(user, { teacher: "合成教师", subject: "物理", title: "合成课堂", date: "2026-10-19", sourceType: "transcript" });
    await svc.externalConsent(user, { allowed: true });
    await svc.importIma(user, { lessonId: lesson.id, libraryId: "fixture-library", remoteId: "text-one", purpose: "classroom", confirmed: true });
    const original = lesson.transcript;
    await svc.importIma(user, { lessonId: lesson.id, libraryId: "fixture-library", remoteId: "text-two", purpose: "classroom", confirmed: true });
    assert.equal(lesson.transcript, original);
    const material = await svc.importIma(user, { lessonId: lesson.id, libraryId: "fixture-library", remoteId: "reference", purpose: "reference", confirmed: true });
    assert.equal(svc.file(user, material.id).kind, "reference");
    assert.ok(svc.preparation(user, lesson.id).materialIds.includes(material.id));
    await svc.importIma(user, { lessonId: lesson.id, libraryId: "fixture-library", remoteId: "audio", purpose: "classroom", confirmed: true });
    assert.equal(lesson.transcript, original);
    assert.equal(svc.store.state.tasks.length, 0, "补充录音不触发收费转写");
    await assert.rejects(() => svc.importIma(user, { lessonId: lesson.id, libraryId: "fixture-library", remoteId: "audio", purpose: "reference", confirmed: true }), /录音/);
    await svc.setImaDefault(user, { libraryId: "fixture-library" });
    const task = await svc.task(user, { lessonId: lesson.id, kind: "evaluation", key: randomUUID(), externalConfirmed: true });
    await svc.waitIdle();
    assert.equal(svc.store.state.tasks.find((t) => t.id === task.id)?.status, "succeeded");
    assert.equal(uploaded.length, 1);
    const report = svc.store.state.reports[0];
    const before = uploaded[0].body;
    await svc.store.write((s) => { s.syncs.push({ ...s.syncs[0], id: randomUUID(), name: "旧版报告.json", status: "failed", remoteId: undefined, remoteHash: undefined, hash: "old-json", error: "不支持 JSON" }); });
    await svc.editReport(user, report.id, { version: 1, summary: "这是人工修订后的正式评价，用于确认新版报告会自动同步。", reason: "合成修订" });
    await svc.waitIdle();
    assert.equal(uploaded.length, 2);
    assert.match(uploaded[1].name, /v2\.md$/);
    assert.equal(svc.store.state.syncs[0].reportBody, before);
    assert.ok(svc.store.state.syncs.filter((s) => !s.name.endsWith('.json')).every((s) => s.status === "succeeded" && s.hash === s.remoteHash));
    assert.equal(svc.store.state.syncs.find((s) => s.name.endsWith('.json'))?.status, "superseded");
    await svc.setImaDefault(user, { libraryId: "fixture-library" });
    await svc.waitIdle();
    assert.equal(uploaded.length, 2, "重复设置不重复上传");
  } finally { await svc.store.close(); await rm(directory, { recursive: true, force: true }); }
});
