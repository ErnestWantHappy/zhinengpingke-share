import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { row, own } from "../dist/domain.js";
import { materialContext } from "../dist/material-context.js";

test("资料编辑保留共享选择，取消共享后改名或分类不得重新公开", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-share-edit-"));
  const svc = new ReviewService(new Store(directory));
  await svc.init();
  try {
    const user = svc.store.state.users[0];
    const metadata = {
      category: "excellent",
      subject: "信息科技",
      title: "原名称",
      source: "合成自有材料",
      scope: "同学科共享",
    };
    const file = await svc.uploadResource(
      user,
      metadata,
      "教学设计.txt",
      "text/plain",
      Buffer.from("用于共享状态隔离验证的合成材料。"),
    );
    await svc.classifyResource(user, file.id, {
      ...metadata,
      title: "共享状态下改名",
    });
    assert.equal(svc.file(user, file.id).visibility, "shared");
    await svc.requestShare(user, file.id, {
      action: "revoke",
      confirmed: true,
    });
    await svc.classifyResource(user, file.id, {
      ...metadata,
      category: "reflection",
      title: "私人状态下修改分类",
    });
    assert.equal(svc.file(user, file.id).visibility, "private");
    const other = { ...user, id: randomUUID() };
    await svc.store.write((s) => { s.users.push(other); });
    assert.equal(
      svc.bootstrap(other).files.some((item) => item.id === file.id),
      false,
    );
    assert.throws(() => svc.file(other, file.id), /无权访问/);
    await svc.requestShare(user, file.id, {
      action: "request",
      confirmed: true,
    });
    assert.equal(svc.file(user, file.id).visibility, "shared");
  } finally {
    await svc.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("课堂回收站：关联访问隔离、恢复原文件、活动任务保护、越权与30天期限", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-recycle-"));
  const svc = new ReviewService(new Store(directory));
  await svc.init();
  try {
    const user = svc.store.state.users[0];
    const lesson = await svc.createLesson(user, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "回收测试",
      date: "2026-10-19",
      sourceType: "transcript",
    });
    const file = await svc.upload(
      user,
      lesson.id,
      "transcript",
      "实录.txt",
      "text/plain",
      Buffer.from("这是用于回收恢复的合成课堂实录。"),
    );
    const task = row(user.id, {
      lessonId: lesson.id,
      kind: "asr",
      status: "running",
    });
    await svc.store.write((s) => s.tasks.push(task));
    await assert.rejects(
      () => svc.recycleLesson(user, lesson.id, { confirmed: true }),
      /正在/,
    );
    await svc.store.write((s) => {
      s.tasks.find((t) => t.id === task.id)!.status = "failed";
    });
    const report = row(user.id, { lessonId: lesson.id });
    await svc.store.write((s) => {
      s.reports.push(report);
    });
    await svc.recycleLesson(user, lesson.id, { confirmed: true });
    assert.equal(svc.bootstrap(user).lessons.length, 0);
    assert.equal(svc.bootstrap(user).reports.length, 0);
    assert.equal(svc.bootstrap(user).files.length, 0);
    assert.equal(svc.bootstrap(user).recycledLessons.length, 1);
    assert.equal(svc.taskStatuses(user, [task.id]).tasks.length, 0);
    assert.throws(() => svc.file(user, file.id), /不可访问/);
    assert.throws(
      () => own(svc.store.state, "reports", report.id, user),
      /回收站/,
    );
    await assert.rejects(
      () =>
        svc.restoreLesson({ ...user, id: randomUUID() }, lesson.id, {
          confirmed: true,
        }),
      /没有/,
    );
    await svc.restoreLesson(user, lesson.id, { confirmed: true });
    assert.equal(svc.bootstrap(user).lessons.length, 1);
    assert.equal(svc.bootstrap(user).reports.length, 1);
    assert.equal(svc.file(user, file.id).hash, file.hash);
    assert.equal(
      (await readFile(join(directory, file.storage))).toString(),
      "这是用于回收恢复的合成课堂实录。",
    );
    await svc.recycleLesson(user, lesson.id, { confirmed: true });
    await svc.store.write((s) => {
      s.lessons.find((l) => l.id === lesson.id)!.restoreUntil = new Date(
        Date.now() - 1,
      ).toISOString();
    });
    await assert.rejects(
      () => svc.restoreLesson(user, lesson.id, { confirmed: true }),
      /超过30天/,
    );
  } finally {
    await svc.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("教研资源：默认共享、教材必填、课标管理员维护、长教材按章节检索", async () => {
  const directory = await mkdtemp(join(tmpdir(), "review-material-context-"));
  const svc = new ReviewService(new Store(directory));
  await svc.init();
  try {
    const user = svc.store.state.users[0];
    const metadata = {
      category: "textbook",
      subject: "信息科技",
      source: "合成自有内容",
      scope: "同学科共享",
      stage: "初中",
      grade: "七年级",
      edition: "合成2026版",
      chapter: "编码与信息表达",
    };
    await assert.rejects(
      () =>
        svc.uploadResource(
          user,
          { ...metadata, grade: "" },
          "教材.txt",
          "text/plain",
          Buffer.from("教材"),
        ),
      /必须填写/,
    );
    await assert.rejects(
      () =>
        svc.uploadResource(
          { ...user, role: "researcher" },
          { ...metadata, category: "standard" },
          "课标.txt",
          "text/plain",
          Buffer.from("课标"),
        ),
      /管理员/,
    );
    const body =
      "完全无关的书首内容。".repeat(4000) +
      "\n编码与信息表达：通过比较编码方案理解符号表示信息。\n" +
      "其他章节。".repeat(4000);
    const file = await svc.uploadResource(
      user,
      metadata,
      "教材.txt",
      "text/plain",
      Buffer.from(body),
    );
    assert.equal(file.visibility, "shared");
    const lesson = await svc.createLesson(user, {
      teacher: "合成教师",
      subject: "信息科技",
      title: "编码与信息表达",
      grade: "七年级",
      date: "2026-10-19",
    });
    const context = materialContext(svc.file(user, file.id), lesson);
    assert.match(context.text, /比较编码方案/);
    assert.ok(context.ranges[0].start > 18000);
    assert.ok(context.text.length <= 18020);
    assert.equal(context.hash.length, 64);
    assert.ok(svc.preparation(user, lesson.id).materialIds.includes(file.id));
    const missing = materialContext(
      { ...file, extracted: "无关段落。".repeat(5000), chapter: "" },
      lesson,
    );
    assert.equal(missing.matched, false);
    assert.equal(missing.text, "");
    for (const category of ["excellent-transcript", "reflection"]) {
      const resource = await svc.uploadResource(
        user,
        { ...metadata, category },
        "教研.txt",
        "text/plain",
        Buffer.from(category),
      );
      assert.equal(resource.visibility, "shared");
      assert.equal(resource.category, category);
    }
  } finally {
    await svc.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
