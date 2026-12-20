import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { createApp } from "../dist/app.js";
import { digest } from "../dist/domain.js";
import { pcmWav } from "../dist/audio-segments.js";

// 本轮修复的回归：逐字稿破坏性操作需要确认、转写冲突不再丢弃已付费结果、
// 录音合并后清理分片。全部使用本地合成数据，不调用任何外部服务。
test("审计修复：导入确认、空稿确认、转写冲突可合并、分片清理", async () => {
  process.env.BOOTSTRAP_PASSWORD = "Synthetic123!";
  const dir = await mkdtemp(join(tmpdir(), "review-fixes-"));
  const svc = new ReviewService(new Store(dir), {
    available: () => false,
    metadata: () => undefined,
    evaluate: async () => {
      throw new Error("本用例不调用模型");
    },
  } as any);
  const { app } = await createApp(svc);
  await app.init();
  const admin = svc.store.state.users[0];
  try {
    await svc.changePassword(admin, {
      old: "Synthetic123!",
      password: "Changed123!",
    });
    const u = (await svc.manageUser(admin, {
      username: "fix_a",
      name: "合成账号",
      role: "researcher",
      subjects: ["信息科技"],
      quota: 10,
      budget: 100,
      active: true,
      password: "Test123!",
    })) as any;
    const lesson = await svc.createLesson(u, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "修复回归课堂",
      date: "2026-10-19",
    });
    await svc.consent(u, lesson.id, {
      approved: true,
      unitAuthorization: "合成测试许可",
      external: true,
    });
    const lid = lesson.id;

    // 1) 「用于逐字稿」必须显式确认，且相同内容不应清空已校对的时间码。
    const file = await svc.upload(
      u,
      lid,
      "transcript",
      "导入.txt",
      "text/plain",
      Buffer.from("导入的第一段\n导入的第二段", "utf8"),
    );
    await svc.transcript(u, lid, {
      version: 0,
      text: "原有正文",
      segments: [{ start: 0, end: 2, text: "原有正文" }],
      timingSource: "manual",
    });
    // store 返回的是内存中的活对象，断言前先取标量，避免读取到已更新的版本。
    const baseVersion = svc.store.state.lessons.find((l) => l.id === lid)!
      .version;
    assert.equal(baseVersion, 1);
    await assert.rejects(
      svc.applyTranscriptFile(u, lid, file.id, baseVersion),
      /已有逐字稿/,
    );
    // 内容一致时直接返回，不清空分段与音频关联：先覆盖导入，再原样重复导入。
    const imported = await svc.applyTranscriptFile(
      u,
      lid,
      file.id,
      baseVersion,
      true,
    );
    assert.equal(imported.version, baseVersion + 1);
    const afterImport = svc.store.state.lessons.find((l) => l.id === lid)!;
    const same = await svc.applyTranscriptFile(
      u,
      lid,
      file.id,
      afterImport.version,
      true,
    );
    assert.equal(same.unchanged, true);
    assert.equal(
      svc.store.state.lessons.find((l) => l.id === lid)!.version,
      afterImport.version,
    );

    // 2) 清空整篇逐字稿必须二次确认。
    const current = svc.store.state.lessons.find((l) => l.id === lid)!;
    await assert.rejects(
      svc.transcript(u, lid, {
        version: current.version,
        text: "",
        segments: [],
        timingSource: "none",
        audioFileId: null,
      }),
      /确认后再保存/,
    );
    await svc.transcript(u, lid, {
      version: current.version,
      text: "",
      segments: [],
      timingSource: "none",
      audioFileId: null,
      confirmEmpty: true,
    });
    assert.equal(svc.store.state.lessons.find((l) => l.id === lid)!.transcript, "");

    // 3) 转写完成但逐字稿被改：任务仍成功、结果保留，并可由用户确认采用。
    svc.asr.available = () => true;
    svc.asr.transcribe = async () => {
      // 模拟识别耗时，给“编辑期间被修改”留出真实窗口。
      await new Promise((r) => setTimeout(r, 30));
      return {
        text: "识别结果第一段\n识别结果第二段",
        segments: [
          { start: 0, end: 1, text: "识别结果第一段" },
          { start: 1, end: 2, text: "识别结果第二段" },
        ],
      };
    };
    const audio = await svc.upload(
      u,
      lid,
      "audio",
      "录音.wav",
      "audio/wav",
      pcmWav(Buffer.alloc(32000)),
    );
    const asr = await svc.task(u, {
      lessonId: lid,
      kind: "asr",
      fileId: audio.id,
      key: randomUUID(),
      externalConfirmed: true,
    });
    // 识别进行中，教师在另一个标签页保存了校对内容。
    const during = svc.store.state.lessons.find((l) => l.id === lid)!;
    await svc.transcript(u, lid, {
      version: during.version,
      text: "教师正在录入的人工草稿",
      segments: [],
      timingSource: "none",
    });
    await svc.waitIdle();
    const done = svc.store.state.tasks.find((t) => t.id === asr.id)!;
    assert.equal(done.status, "succeeded");
    assert.equal(done.needsMerge, true);
    assert.ok(done.asrResult);
    assert.equal(
      svc.store.state.usage.filter((x) => x.taskId === asr.id).length,
      1,
    );
    assert.equal(
      svc.store.state.lessons.find((l) => l.id === lid)!.transcript,
      "教师正在录入的人工草稿",
    );
    const lessonNow = svc.store.state.lessons.find((l) => l.id === lid)!;
    await svc.applyAsr(u, asr.id, {
      version: lessonNow.version,
      confirmed: true,
    });
    const merged = svc.store.state.lessons.find((l) => l.id === lid)!;
    assert.equal(merged.transcript.includes("识别结果"), true);
    assert.equal(merged.segments.length, 2);
    assert.equal(
      svc.store.state.tasks.find((t) => t.id === asr.id)!.needsMerge,
      false,
    );

    // 4) 录音合并成功后分片记录与文件都被清理，不再双倍占用配额。
    const session = randomUUID();
    const chunk = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      Buffer.alloc(1024, 7),
    ]);
    for (let seq = 0; seq < 2; seq++)
      await svc.chunk(
        u,
        lid,
        {
          session,
          seq,
          mime: "audio/webm",
          hash: digest(chunk),
        },
        chunk,
      );
    const chunkRows = svc.store.state.files.filter(
      (f) => f.session === session && f.kind === "chunk",
    );
    assert.equal(chunkRows.length, 2);
    const chunkPaths = chunkRows.map((f) => join(dir, f.storage));
    await svc.finalize(u, lid, { session, count: 2 });
    assert.equal(
      svc.store.state.files.filter(
        (f) => f.session === session && f.kind === "chunk",
      ).length,
      0,
    );
    for (const path of chunkPaths)
      await assert.rejects(readFile(path));
    const audioFile = svc.store.state.files.find(
      (f) => f.session === session && f.kind === "audio",
    )!;
    assert.ok(audioFile);
    // 课堂已有时间码（来自上一段录音的识别结果）时必须保留原关联，
    // 否则人工核对过的时间码会被指到另一条音轨。
    assert.equal(
      svc.store.state.lessons.find((l) => l.id === lid)!.audioFileId,
      audio.id,
    );
    // 补充录音保留原音频关联，教师明确采用新转写结果后才切换。
    const empty = await svc.createLesson(u, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "无时间码课堂",
      date: "2026-10-19",
    });
    await svc.consent(u, empty.id, {
      approved: true,
      unitAuthorization: "合成测试许可",
      external: true,
    });
    const s2 = randomUUID();
    await svc.chunk(
      u,
      empty.id,
      { session: s2, seq: 0, mime: "audio/webm", hash: digest(chunk) },
      chunk,
    );
    const first = await svc.finalize(u, empty.id, { session: s2, count: 1 });
    assert.equal(
      svc.store.state.lessons.find((l) => l.id === empty.id)!.audioFileId,
      first.id,
    );
    const s3 = randomUUID();
    await svc.chunk(
      u,
      empty.id,
      { session: s3, seq: 0, mime: "audio/webm", hash: digest(chunk) },
      chunk,
    );
    const second = await svc.finalize(u, empty.id, { session: s3, count: 1 });
    assert.notEqual(second.id, first.id);
    assert.equal(
      svc.store.state.lessons.find((l) => l.id === empty.id)!.audioFileId,
      first.id,
    );
  } finally {
    await svc.waitIdle();
    await app.close();
    await svc.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
