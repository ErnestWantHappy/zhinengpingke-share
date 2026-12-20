import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { cleanPdfText, meaningfulText } from "../dist/document-text.js";
import { extractDocument, extractPdfPages } from "../dist/parse-document.js";

import { scannedPdf } from "./fixtures/scanned-pdf.js";

test("扫描PDF没有文字时不返回解析器页码，混入页码不能通过正文检测", async () => {
  const pdf = scannedPdf();
  const pages = await extractPdfPages(pdf);
  assert.equal(pages.length, 2);
  assert.ok(pages.every((p) => !p.text.trim()));
  assert.equal(await extractDocument(".pdf", pdf), "");
  assert.equal(cleanPdfText("-- 1 of 5 --\n\n-- 2 of 5 --"), "");
  assert.equal(meaningfulText("-- 1 of 5 --"), false);
  assert.equal(meaningfulText("请同学们解释编码如何表达信息。"), true);
});

test("原文件先保存、逐页进度、权限隔离、失败只重试失败页，不将局部正文用于评课", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-ocr-"));
  const calls: number[] = [];
  let fail = true;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const engine = {
    available: async () => true,
    page: async (_s: string, page: number) => {
      calls.push(page);
      await waiting;
      if (page === 2 && fail) throw new Error("合成识别故障");
      return `第${page}页合成教学设计：通过比较编码方式解释信息表达。`;
    },
  };
  const svc = new ReviewService(
    new Store(directory),
    undefined,
    undefined,
    engine,
  );
  await svc.init();
  try {
    const user = svc.store.state.users[0];
    const lesson = await svc.createLesson(user, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "编码",
      date: "2026-10-20",
      sourceType: "transcript",
    });
    await svc.externalConsent(user, { allowed: true });
    const bytes = scannedPdf();
    const file = await svc.upload(
      user,
      lesson.id,
      "reference",
      "扫描教案.pdf",
      "application/pdf",
      bytes,
    );
    assert.deepEqual(await readFile(join(directory, file.storage)), bytes);
    assert.ok(["queued", "running"].includes(file.ocrStatus));
    await svc.documents.queue(user, file.id);
    await assert.rejects(
      () => svc.documents.queue({ ...user, id: randomUUID() }, file.id),
      /无权访问/,
    );
    await assert.rejects(
      () =>
        svc.task(user, {
          lessonId: lesson.id,
          kind: "evaluation",
          key: randomUUID(),
          externalConfirmed: true,
        }),
      /PDF尚未完成文字识别/,
    );
    release();
    await svc.waitIdle();
    let saved = svc.store.state.files.find((f) => f.id === file.id)!;
    assert.equal(saved.ocrStatus, "partial");
    assert.equal(saved.ocrCompletedPages, 1);
    assert.match(saved.extracted, /第1页合成/);
    assert.deepEqual(svc.preparation(user, lesson.id).materialIds, []);
    fail = false;
    await svc.documents.queue(user, file.id);
    await svc.waitIdle();
    saved = svc.store.state.files.find((f) => f.id === file.id)!;
    assert.equal(saved.ocrStatus, "succeeded");
    assert.equal(saved.ocrCompletedPages, 2);
    assert.deepEqual(calls, [1, 2, 2]);
    assert.ok(svc.preparation(user, lesson.id).materialIds.includes(file.id));
    const visible = svc.taskStatuses(user, [], "", [], [file.id]).files[0];
    assert.equal("storage" in visible, false);
    assert.equal("text" in visible.ocrPages[0], false);
    assert.equal(
      svc.taskStatuses({ ...user, id: randomUUID() }, [], "", [], [file.id])
        .files.length,
      0,
    );
    assert.equal(
      svc.taskStatuses(user, []).files.length,
      0,
      "完成后的大文档不应在每次轮询反复发送",
    );
  } finally {
    release();
    await svc.waitIdle();
    await svc.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("引擎不可用仍保留扫描件；重启恢复已完成页，旧页码正文可由真实OCR替换", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-ocr-resume-"));
  const first = new ReviewService(new Store(directory), undefined, undefined, {
    available: async () => false,
    page: async () => "",
  });
  await first.init();
  let second: ReviewService | undefined;
  try {
    const user = first.store.state.users[0];
    const lesson = await first.createLesson(user, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "扫描实录",
      date: "2026-10-20",
      sourceType: "transcript",
    });
    const file = await first.upload(
      user,
      lesson.id,
      "transcript",
      "扫描实录.pdf",
      "application/pdf",
      scannedPdf(),
    );
    await first.waitIdle();
    assert.equal(
      first.store.state.files.find((f) => f.id === file.id)!.ocrStatus,
      "blocked",
    );
    assert.equal(lesson.transcript, "");
    await first.store.write((s) => {
      const f = s.files.find((f) => f.id === file.id)!;
      f.ocrStatus = "running";
      f.ocrPages[0] = {
        page: 1,
        text: "已经完成的合成课堂文字，教师请学生比较编码。",
        status: "ready",
      };
      s.lessons.find((l) => l.id === lesson.id)!.transcript =
        "-- 1 of 2 --\n-- 2 of 2 --";
    });
    await first.store.close();
    const calls: number[] = [];
    second = new ReviewService(new Store(directory), undefined, undefined, {
      available: async () => true,
      page: async (_s, page) => {
        calls.push(page);
        return "学生解释编码并比较两种方案，这是合成恢复测试。";
      },
    });
    await second.init();
    await second.waitIdle();
    const saved = second.store.state.files.find((f) => f.id === file.id)!;
    assert.equal(saved.ocrStatus, "succeeded");
    assert.deepEqual(calls, [2]);
    const restored = second.store.state.lessons.find(
      (l) => l.id === lesson.id,
    )!;
    assert.match(restored.transcript, /已经完成的合成课堂文字/);
    assert.match(restored.transcript, /学生解释编码/);
    assert.doesNotMatch(restored.transcript, /of 2/);
    assert.equal(restored.timingSource, "none");
    assert.equal(restored.audioFileId, null);
    assert.match(
      second
        .taskStatuses(user, [], "", [], [file.id])
        .lessons.find((l) => l.id === lesson.id)!.transcript,
      /学生解释编码/,
    );
  } finally {
    if (second) {
      await second.waitIdle();
      await second.store.close();
    } else await first.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("空白扫描页或仅有页码的OCR结果不能冒充识别成功", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-ocr-blank-"));
  const svc = new ReviewService(new Store(directory), undefined, undefined, {
    available: async () => true,
    page: async () => "-- 1 of 1 --",
  });
  await svc.init();
  try {
    const user = svc.store.state.users[0];
    const lesson = await svc.createLesson(user, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "空白扫描验证",
      date: "2026-10-20",
      sourceType: "transcript",
    });
    const file = await svc.upload(
      user,
      lesson.id,
      "transcript",
      "空白.pdf",
      "application/pdf",
      scannedPdf(1),
    );
    await svc.waitIdle();
    const saved = svc.store.state.files.find((f) => f.id === file.id)!;
    assert.equal(saved.ocrStatus, "failed");
    assert.equal(saved.extracted, "");
    assert.match(saved.ocrError, /没有识别到正文/);
    assert.equal(lesson.transcript, "");
    assert.deepEqual(
      await readFile(join(directory, saved.storage)),
      scannedPdf(1),
    );
  } finally {
    await svc.waitIdle();
    await svc.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
