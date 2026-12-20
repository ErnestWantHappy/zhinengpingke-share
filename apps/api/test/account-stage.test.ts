import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { reportMarkdown } from "../dist/report-markdown.js";

test("账号学段、自定义学科、评课快照及重启持久化形成闭环", async () => {
  const dir = await mkdtemp(join(tmpdir(), "account-stage-"));
  let modelStage = "";
  const svc = new ReviewService(new Store(dir), {
    available: () => true,
    evaluate: async (lesson: any, template: any) => {
      modelStage = lesson.stage;
      return {
        summary: "合成测试评语，仅验证学段传递。",
        dimensions: template.dimensions.map((d: any) => ({
          key: d.key, score: 4, reason: "依据合成实录进行测试。",
          evidence: [{ quote: "学生解释人工智能", segment: null }],
        })),
        highlights: ["合成测试亮点"], issues: ["合成测试问题"],
        suggestions: ["合成测试建议"],
      };
    },
  });
  await svc.init();
  try {
    const admin = svc.store.state.users[0];
    const payload = {
      username: "stage_teacher", name: "测试教研员", role: "researcher",
      stage: "小学", subjects: [" 人工智能教育 ", "人工智能教育"],
      quota: 10, budget: 100, active: true, password: "StageTest123456!",
    };
    const saved = await svc.manageUser(admin, payload);
    const user = svc.store.state.users.find((u) => u.id === saved.id)!;
    assert.equal(saved.stage, "小学");
    assert.deepEqual(saved.subjects, ["人工智能教育"]);
    assert.ok(svc.bootstrap(user).subjects.includes("人工智能教育"));
    await assert.rejects(() => svc.manageUser(admin, { ...payload, stage: "错误学段" }, user.id));
    await assert.rejects(() => svc.manageUser(user, payload), /仅管理员/);
    const lesson = await svc.createLesson(user, {
      teacher: "合成教师", subject: "人工智能教育", title: "认识人工智能", date: "2026-11-02", sourceType: "transcript",
    });
    assert.equal(lesson.stage, "小学");
    const other = await svc.createLesson(user, {
      teacher: "合成教师", subject: "人工智能教育", title: "跨学段听课", date: "2026-11-02", stage: "初中",
    });
    assert.equal(other.stage, "初中");
    await assert.rejects(() => svc.createLesson(user, {
      teacher: "测试", subject: "未登记的学科", title: "测试", date: "2026-11-02",
    }), /已有学科/);
    await svc.upload(user, lesson.id, "transcript", "实录.txt", "text/plain", Buffer.from("教师提问，学生解释人工智能。"));
    await svc.waitIdle();
    await svc.externalConsent(user, { allowed: true });
    const task = await svc.task(user, { lessonId: lesson.id, kind: "evaluation", key: randomUUID(), externalConfirmed: true });
    assert.equal(svc.store.state.tasks.find((t) => t.id === task.id)!.snapshot.lesson.stage, "小学");
    await svc.waitIdle();
    const report = svc.store.state.reports.find((r) => r.taskId === task.id)!;
    assert.ok(report, JSON.stringify(svc.store.state.tasks.find((t) => t.id === task.id)));
    assert.equal(modelStage, "小学");
    assert.equal(report.sourceSnapshot.stage, "小学");
    assert.match(reportMarkdown(report), /学段：小学；学科：人工智能教育/);
    const { password: _password, stage: _stage, ...legacy } = payload;
    await svc.manageUser(admin, { ...legacy, subjects: ["数学"] }, user.id);
    assert.equal(svc.bootstrap(user).user.stage, "小学");
    await svc.manageUser(admin, { ...payload, username: "legacy_teacher", subjects: ["语文"], stage: undefined });
    const oldUser = svc.store.state.users.find((u) => u.username === "legacy_teacher")!;
    assert.equal(svc.bootstrap(oldUser).user.stage, "");
    const reopened = new Store(dir);
    await reopened.init();
    try {
      const data = new ReviewService(reopened).bootstrap(reopened.state.users.find((u) => u.id === user.id)!);
      assert.equal(data.user.stage, "小学");
      assert.ok(data.subjects.includes("人工智能教育"));
    } finally { await reopened.close(); }
  } finally {
    await svc.waitIdle();
    await svc.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
