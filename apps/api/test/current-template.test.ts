import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";

test("每个教研员一个当前模板：替换、自动匹配、删除、隔离与持久化", async () => {
  const dir = await mkdtemp(join(tmpdir(), "current-template-"));
  const svc = new ReviewService(new Store(dir));
  await svc.init();
  try {
    const users = ["信息科技", "思想政治"].map((subject) => ({
      ...svc.store.state.users[0],
      id: randomUUID(),
      role: "researcher",
      subjects: [subject],
    }));
    await svc.store.write((s) => {
      s.users.push(...users);
    });
    const initial = svc.bootstrap(users[0]).templates[0];
    const payload = (name: string, subject: string) => ({
      name,
      subject,
      visibility: "private",
      standard: initial.standard,
      dimensions: structuredClone(initial.dimensions),
    });
    const first = await svc.template(users[0], payload("信息标准", "信息科技"));
    const politics = await svc.template(
      users[1],
      payload("政治标准", "思想政治"),
    );
    const revision = await svc.template(
      users[0],
      payload("信息标准修订", "信息科技"),
      first.id,
    );
    await assert.rejects(
      () => svc.template(users[0], payload("过期修改", "信息科技"), first.id),
      /更新的版本/,
    );
    const replacement = await svc.template(
      users[0],
      payload("全新标准", "信息科技"),
    );
    assert.deepEqual(
      svc.bootstrap(users[0]).templates.map((t) => t.id),
      [replacement.id],
    );
    assert.deepEqual(
      svc.bootstrap(users[1]).templates.map((t) => t.id),
      [politics.id],
    );
    await assert.rejects(
      () => svc.deleteTemplate(users[1], replacement.id, { confirmed: true }),
      /无权访问/,
    );
    await assert.rejects(() =>
      svc.deleteTemplate(users[0], replacement.id, {}),
    );
    await assert.rejects(
      () => svc.template(users[0], payload("越权学科", "思想政治")),
      /本人负责学科/,
    );
    const lesson = await svc.createLesson(users[0], {
      teacher: "合成教师",
      subject: "信息科技",
      title: "编码",
      date: "2026-11-02",
      sourceType: "transcript",
    });
    await svc.upload(
      users[0],
      lesson.id,
      "transcript",
      "实录.txt",
      "text/plain",
      Buffer.from("教师：请解释编码的作用。学生：编码能够表示信息。"),
    );
    await svc.externalConsent(users[0], { allowed: true });
    assert.equal(
      svc.preparation(users[0], lesson.id).templateId,
      replacement.id,
    );
    const task = await svc.task(users[0], {
      lessonId: lesson.id,
      kind: "evaluation",
      key: randomUUID(),
      externalConfirmed: true,
      templateId: first.id,
    });
    assert.equal(task.templateId, replacement.id);
    const snapshot = structuredClone(
      svc.store.state.tasks.find((t) => t.id === task.id)!.snapshot.template,
    );
    await svc.deleteTemplate(users[0], replacement.id, { confirmed: true });
    assert.equal(svc.bootstrap(users[0]).templates[0].id, initial.id);
    assert.equal(svc.preparation(users[0], lesson.id).templateId, initial.id);
    assert.equal(svc.bootstrap(users[1]).templates[0].id, politics.id);
    assert.deepEqual(
      svc.store.state.tasks.find((t) => t.id === task.id)!.snapshot.template,
      snapshot,
    );
    assert.equal(revision.version, 2);
    const reopened = new Store(dir);
    await reopened.init();
    try {
      assert.equal(
        new ReviewService(reopened).bootstrap(users[0]).templates[0].id,
        initial.id,
      );
      assert.equal(
        new ReviewService(reopened).bootstrap(users[1]).templates[0].id,
        politics.id,
      );
    } finally {
      await reopened.close();
    }
  } finally {
    await svc.waitIdle();
    await svc.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
