import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { WebSocket } from "ws";
import { pcmWav } from "../dist/audio-segments.js";
import { createApp } from "../dist/app.js";
import { Store } from "../dist/store.js";
import { ReviewService } from "../dist/service.js";
import { digest, validateEvaluation, password } from "../dist/domain.js";

// 所有课堂与模型结果均为合成夹具；生产默认适配器从不返回这些分数。
let directory: string,
  svc: ReviewService,
  app: any,
  admin: any,
  a: any,
  b: any,
  lesson: any,
  teacherId: string,
  template: any;
// 维度必须与模板一致，否则校验会拒绝归档；这里按实际模板生成，模板扩维后无需改测试。
const fixture = (template: any) => ({
  summary: "这是自动化测试合成的模型评语，仅验证业务归档逻辑。",
  dimensions: (template?.dimensions || []).map((d: any) => ({
    key: d.key,
    score: 4,
    reason: "依据合成课堂中的真实文本片段验证评分链路。",
    evidence: [{ quote: "请同学解释编码", segment: null }],
  })),
  highlights: ["合成测试亮点"],
  issues: ["合成测试问题"],
  suggestions: ["合成测试建议，请在下次课堂记录反馈。"],
});
const fake = {
  available: () => true,
  evaluate: async (_lesson: any, template: any) =>
    structuredClone(fixture(template)),
};
const userPayload = (username: string) => ({
  username,
  name: `测试${username}`,
  role: "researcher",
  subjects: ["信息科技"],
  quota: 10,
  budget: 10,
  active: true,
  password: "InitialTest1234!",
});
before(async () => {
  process.env.BOOTSTRAP_PASSWORD = "InitialAdmin1234!";
  directory = await mkdtemp(join(tmpdir(), "teaching-review-test-"));
  svc = new ReviewService(new Store(directory), fake);
  ({ app } = await createApp(svc));
  await app.listen(0, "127.0.0.1");
  admin = svc.store.state.users[0];
  await svc.changePassword(admin, {
    old: "InitialAdmin1234!",
    password: "ChangedAdmin1234!",
  });
  await svc.manageUser(admin, userPayload("researcher_a"));
  await svc.manageUser(admin, userPayload("researcher_b"));
  a = svc.store.state.users.find((u) => u.username === "researcher_a")!;
  b = svc.store.state.users.find((u) => u.username === "researcher_b")!;
  await svc.changePassword(a, {
    old: "InitialTest1234!",
    password: "ChangedTest1234!",
  });
  await svc.changePassword(b, {
    old: "InitialTest1234!",
    password: "ChangedTest1234!",
  });
  template = svc.store.state.templates[0];
});
after(async () => {
  await svc.waitIdle();
  await app.close();
  await svc.store.close();
  await rm(directory, { recursive: true, force: true });
});
test("未认证请求与错误密码不返回业务数据", async () => {
  await request(app.getHttpServer()).get("/api/bootstrap").expect(401);
  await assert.rejects(() =>
    svc.login({ username: "researcher_a", password: "wrong" }),
  );
});
test("HttpOnly会话与CSRF来源检查", async () => {
  const login = await request(app.getHttpServer())
    .post("/api/auth/login")
    .set("Origin", "http://127.0.0.1:5173")
    .send({ username: "researcher_a", password: "ChangedTest1234!" })
    .expect(201);
  const cookie = login.headers["set-cookie"][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  await request(app.getHttpServer())
    .post("/api/lessons")
    .set("Cookie", cookie)
    .set("Origin", "https://evil.example")
    .send({})
    .expect(403);
  await request(app.getHttpServer())
    .post("/api/lessons")
    .set("Cookie", cookie)
    .send({})
    .expect(403);
  await request(app.getHttpServer())
    .get("/api/bootstrap")
    .set("Cookie", cookie)
    .expect(200);
});
test("课堂核心字段、学科授权与显式选择稳定教师", async () => {
  await assert.rejects(() =>
    svc.createLesson(a, {
      teacher: "甲",
      subject: "非内置学科",
      title: "无效学科",
      date: "2026-10-17",
    }),
  );
  lesson = await svc.createLesson(a, {
    teacher: "合成教师",
    subject: "信息科技",
    title: "合成编码课堂",
    date: "2026-10-17",
    school: "自动测试学校",
  });
  teacherId = lesson.teacherId;
  const second = await svc.createLesson(a, {
    teacher: " 合成教师 ",
    teacherId,
    subject: "信息科技",
    title: "合成第二课",
    date: "2026-10-18",
    school: "自动测试学校",
  });
  assert.equal(second.teacherId, teacherId);
  assert.equal(svc.bootstrap(b).lessons.length, 0);
});
test("双用户越权修改课堂、文件与管理员数据均拒绝", async () => {
  await assert.rejects(() =>
    svc.transcript(b, lesson.id, {
      text: "越权",
      version: 0,
      segments: [],
      timingSource: "none",
    }),
  );
  assert.throws(() => svc.adminData(a));
  assert.throws(() => svc.file(b, randomUUID()));
});
test("逐字稿校对、乐观版本与禁止冒充ASR时间码", async () => {
  await svc.transcript(a, lesson.id, {
    text: "教师：请同学解释编码。学生：编码用于表达信息。",
    version: 0,
    segments: [],
    timingSource: "none",
  });
  await assert.rejects(() =>
    svc.transcript(a, lesson.id, {
      text: "覆盖",
      version: 0,
      segments: [],
      timingSource: "none",
    }),
  );
  await assert.rejects(() =>
    svc.transcript(a, lesson.id, {
      text: "教师",
      version: 1,
      segments: [],
      timingSource: "asr",
    }),
  );
  assert.equal(svc.revisions(a, lesson.id).length, 1);
});
test("模板权重、核心维度、共享权限、版本快照", async () => {
  const original = structuredClone(template);
  await assert.rejects(() =>
    svc.template(a, {
      name: "无效",
      subject: "信息科技",
      visibility: "private",
      standard: original.standard,
      dimensions: original.dimensions.map((d: any) => ({ ...d, weight: 5 })),
    }),
  );
  const publicTemplate = await svc.template(a, {
    name: "主动公开的模板",
    subject: "信息科技",
    visibility: "shared",
    standard: original.standard,
    dimensions: original.dimensions,
  });
  assert.equal(publicTemplate.visibility, "shared");
  const t1 = await svc.template(a, {
    name: "我的模板",
    subject: "信息科技",
    visibility: "private",
    standard: original.standard,
    dimensions: original.dimensions,
  });
  const t2 = await svc.template(
    a,
    {
      name: "我的模板2",
      subject: "信息科技",
      visibility: "private",
      standard: original.standard,
      dimensions: original.dimensions,
    },
    t1.id,
  );
  assert.equal(t2.version, 2);
  assert.equal(t2.family, t1.family);
  assert.equal(t1.version, 1);
});
test("上传内容头校验、UTF8解析、幂等与授权控制", async () => {
  await assert.rejects(() =>
    svc.upload(
      a,
      lesson.id,
      "audio",
      "fake.wav",
      "audio/wav",
      Buffer.from("not audio"),
    ),
  );
  await assert.rejects(() =>
    svc.upload(
      a,
      lesson.id,
      "transcript",
      "fake.pdf",
      "application/pdf",
      Buffer.from("plain text"),
    ),
  );
  await assert.rejects(() =>
    svc.upload(
      a,
      lesson.id,
      "transcript",
      "fake.txt",
      "text/plain",
      Buffer.from([255, 0]),
    ),
  );
  const bytes = Buffer.from("合成测试逐字稿：请同学解释编码");
  const f = await svc.upload(
    a,
    lesson.id,
    "transcript",
    "测试.txt",
    "text/plain",
    bytes,
  );
  const repeat = await svc.upload(
    a,
    lesson.id,
    "transcript",
    "测试.txt",
    "text/plain",
    bytes,
  );
  assert.equal(f.id, repeat.id);
  assert.match(f.extracted, /合成测试/);
  assert.throws(() => svc.file(b, f.id));
  await assert.rejects(() =>
    svc.upload(b, lesson.id, "transcript", "x.txt", "text/plain", bytes),
  );
});
test("本地音频分片无需前置告知，摘要、顺序、重试与合并校验", async () => {
  const session = randomUUID();
  const bytes = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.from("synthetic-test-container-not-real-audio"),
  ]);
  const input = { session, seq: 0, mime: "audio/webm", hash: digest(bytes) };
  // 录音保存在本机与服务器私有目录，不再要求先做告知记录。
  assert.equal((await svc.chunk(a, lesson.id, input, bytes)).saved, true);
  await svc.consent(a, lesson.id, {
    approved: true,
    unitAuthorization: "自动化合成测试，不是真实单位授权",
    external: true,
  });
  await assert.rejects(() =>
    svc.chunk(a, lesson.id, { ...input, hash: "0".repeat(64) }, bytes),
  );
  assert.equal((await svc.chunk(a, lesson.id, input, bytes)).saved, true);
  assert.equal((await svc.chunk(a, lesson.id, input, bytes)).saved, true);
  await assert.rejects(() =>
    svc.chunk(
      a,
      lesson.id,
      { ...input, hash: digest(Buffer.from("different")) },
      Buffer.from("different"),
    ),
  );
  await assert.rejects(() => svc.finalize(a, lesson.id, { session, count: 2 }));
  const f = await svc.finalize(a, lesson.id, { session, count: 1 });
  assert.equal(f.hash, digest(bytes));
  assert.equal(
    (await svc.finalize(a, lesson.id, { session, count: 1 })).id,
    f.id,
  );
  assert.deepEqual(await readFile(join(directory, f.storage)), bytes);
});
test("任务幂等、自动正式归档、原AI快照、不自动同步IMA", async () => {
  const key = randomUUID();
  const body = {
    lessonId: lesson.id,
    kind: "evaluation",
    templateId: template.id,
    materialIds: [],
    key,
    externalConfirmed: true,
  };
  const t = await svc.task(a, body);
  const duplicate = await svc.task(a, body);
  assert.equal(t.id, duplicate.id);
  await svc.waitIdle();
  const finished = svc.store.state.tasks.find((x) => x.id === t.id)!;
  assert.equal(finished.status, "succeeded");
  const report = svc.store.state.reports.find((r) => r.taskId === t.id)!;
  assert.equal(report.automatic, true);
  assert.equal(report.evaluation.total, 80);
  assert.equal(report.evaluation.timingAvailable, false);
  assert.equal(
    svc.store.state.reports.filter((r) => r.taskId === t.id).length,
    1,
  );
  assert.equal(svc.store.state.syncs.length, 0);
  assert.equal(svc.store.state.users.find((x) => x.id === a.id)!.used, 1);
});
test("伪造引用拒绝归档，真实原文的错误索引可重新匹配", () => {
  const l = svc.store.state.lessons.find((x) => x.id === lesson.id)!;
  assert.throws(() =>
    validateEvaluation(
      {
        ...fixture(template),
        dimensions: fixture(template).dimensions.map((d) => ({
          ...d,
          evidence: [{ quote: "不存在的发言", segment: null }],
        })),
      },
      l,
      template,
    ),
  );
  const corrected = validateEvaluation(
    {
      ...fixture(template),
      dimensions: fixture(template).dimensions.map((d) => ({
        ...d,
        evidence: [{ quote: "请同学解释编码", segment: 20 }],
      })),
    },
    l,
    template,
  );
  assert.notEqual(corrected.dimensions[0].evidence[0].segment, 20);
  assert.throws(() =>
    validateEvaluation(
      {
        ...fixture(template),
        dimensions: fixture(template).dimensions.slice(1),
      },
      l,
      template,
    ),
  );
});
test("正式报告修改保留原AI与审计版本，禁止越权及旧版本覆盖", async () => {
  const report = svc.store.state.reports[0];
  await assert.rejects(() =>
    svc.editReport(b, report.id, {
      version: 1,
      summary: "越权修改的足够长度文本",
      reason: "测试",
    }),
  );
  await svc.editReport(a, report.id, {
    version: 1,
    summary: "这是人工修订后的测试评语，保留原始模型内容。",
    reason: "合成校对",
  });
  const r = svc.store.state.reports[0];
  assert.equal(r.version, 2);
  assert.equal(r.originalAi.summary, fixture(template).summary);
  assert.equal(svc.revisions(a, r.id).length, 1);
  await assert.rejects(() =>
    svc.editReport(a, r.id, {
      version: 1,
      summary: "重复覆盖的足够长度文本",
      reason: "过期版本",
    }),
  );
});
test("额度不足阻止新分析但允许历史访问", async () => {
  const current = svc.store.state.users.find((x) => x.id === a.id)!;
  await svc.manageUser(
    admin,
    { ...userPayload("researcher_a"), password: undefined, quota: 1 },
    a.id,
  );
  await assert.rejects(() =>
    svc.task(current, {
      lessonId: lesson.id,
      kind: "evaluation",
      templateId: template.id,
      key: randomUUID(),
      externalConfirmed: true,
    }),
  );
  assert.equal(svc.bootstrap(current).reports.length, 1);
});
test("无外部配置记录阻塞，不产生正式报告或费用", async () => {
  const other = await svc.createLesson(b, {
    teacher: "合成乙",
    title: "阻塞测试",
    subject: "信息科技",
    date: "2026-10-17",
  });
  await svc.consent(b, other.id, {
    approved: true,
    unitAuthorization: "合成授权",
    external: true,
  });
  const original = svc.llm.available;
  svc.llm.available = () => false;
  await svc.transcript(b, other.id, {
    text: "请同学解释编码",
    version: 0,
    segments: [],
    timingSource: "none",
  });
  const t = await svc.task(b, {
    lessonId: other.id,
    kind: "evaluation",
    templateId: template.id,
    key: randomUUID(),
    externalConfirmed: true,
  });
  assert.equal(t.status, "blocked");
  assert.equal(svc.bootstrap(b).reports.length, 0);
  assert.equal(svc.bootstrap(b).usage.length, 0);
  svc.llm.available = original;
});
test("IMA返回真实阻塞，不生成远端ID或模拟绑定", async () => {
  await assert.rejects(() => svc.ima.authorize(a.id, randomUUID()));
  await assert.rejects(() =>
    svc.sync(a, {
      lessonId: lesson.id,
      libraryId: "not-real",
      fileIds: [randomUUID()],
      confirmed: true,
      key: randomUUID(),
    }),
  );
  assert.equal(svc.bootstrap(a).ima.status, "blocked");
  assert.equal(svc.store.state.syncs.length, 0);
});
test("90天只是清理候选，未备份不能删、未满90天不能删", async () => {
  const f = svc.store.state.files.find((f) => f.kind === "audio")!;
  await assert.rejects(() =>
    svc.retention(a, f.id, {
      action: "delete",
      backupReference: "test",
      confirmed: true,
    }),
  );
  await assert.rejects(() =>
    svc.retention(admin, f.id, {
      action: "delete",
      backupReference: "test",
      confirmed: true,
    }),
  );
  await svc.store.write((s) => {
    s.files.find((x) => x.id === f.id)!.created = new Date(
      Date.now() - 91 * 86400000,
    ).toISOString();
  });
  await assert.rejects(() =>
    svc.retention(admin, f.id, {
      action: "delete",
      backupReference: "test",
      confirmed: true,
    }),
  );
  assert.equal(svc.adminData(admin).retention.length, 1);
  await svc.retention(admin, f.id, {
    action: "verifyBackup",
    backupReference: "synthetic-backup-reference",
    confirmed: true,
  });
  await svc.retention(admin, f.id, {
    action: "delete",
    backupReference: "synthetic-backup-reference",
    confirmed: true,
  });
  assert.throws(() => svc.file(a, f.id));
  assert.equal(svc.store.state.reports.length, 1);
});
test("密码重置和停用撤销会话；最后管理员受保护", async () => {
  const login = await svc.login({
    username: "researcher_b",
    password: "ChangedTest1234!",
  });
  assert.equal(svc.user(login.token).id, b.id);
  await svc.manageUser(
    admin,
    { ...userPayload("researcher_b"), password: undefined, active: false },
    b.id,
  );
  assert.throws(() => svc.user(login.token));
  await assert.rejects(() =>
    svc.manageUser(
      admin,
      { ...userPayload("admin"), role: "researcher", password: undefined },
      admin.id,
    ),
  );
});
test("持久化数据库可重开，正式报告/审计不会丢失", async () => {
  const reopened = new Store(directory);
  await reopened.init();
  assert.equal(reopened.state.reports.length, 1);
  assert.ok(
    reopened.state.audits.some((a) => a.action === "report.autoArchive"),
  );
  assert.equal(
    reopened.state.reports[0].originalAi.summary,
    fixture(template).summary,
  );
  await reopened.close();
});

test("独立优秀课例主动共享、同学科限制、撤销即时生效且不共享课堂", async () => {
  await svc.store.write((s) => {
    s.users.find((u) => u.id === b.id)!.active = true;
  });
  const design = await svc.uploadResource(
    a,
    {
      category: "excellent",
      subject: "信息科技",
      source: "合成自有内容",
      scope: "同学科可用",
    },
    "合成教案.md",
    "text/markdown",
    Buffer.from("合成脱敏优秀课例：目标、学习活动与评价一致。"),
  );
  assert.equal(svc.file(b, design.id).visibility, "shared");
  await svc.requestShare(a, design.id, { action: "request", confirmed: true });
  await assert.rejects(() =>
    svc.approveShare(a, design.id, { approved: true, confirmed: true }),
  );
  assert.equal(svc.file(b, design.id).id, design.id);
  assert.equal(
    svc.bootstrap(b).lessons.some((l) => l.id === lesson.id),
    false,
  );
  assert.ok(svc.bootstrap(b).files.some((f) => f.id === design.id));
  // 界面与文档承诺“同学科共享”：跨学科账号既看不到也不能下载全文。
  const math = { ...b, subjects: ["数学"] };
  assert.equal(
    svc.bootstrap(math).files.some((f) => f.id === design.id),
    false,
  );
  assert.throws(() => svc.file(math, design.id));
  await svc.requestShare(a, design.id, { action: "revoke", confirmed: true });
  assert.throws(() => svc.file(b, design.id));
  const transcript = svc.store.state.files.find(
    (f) => f.owner === a.id && f.kind === "transcript",
  )!;
  await assert.rejects(() =>
    svc.requestShare(a, transcript.id, { action: "request", confirmed: true }),
  );
});

test("IMA适配契约合成测试：手动确认、逐文件回读、部分失败、幂等去重与单项重试", async () => {
  const remote = new Map<
    string,
    { owner: string; hash: string; bytes: Buffer }
  >();
  let uploads = 0;
  let failReport = true;
  const adapter = {
    available: () => true,
    authorize: async () => "",
    listLibraries: async () => [
      { id: "authorized-test-library", name: "合成测试库" },
    ],
    listFiles: async () => [],
    revoke: async () => {},
    findByHash: async (owner: string, _lib: string, hash: string) => {
      const r = [...remote].find(
        ([, v]) => v.owner === owner && v.hash === hash,
      );
      return r ? { remoteId: r[0] } : null;
    },
    upload: async (owner: string, _lib: string, f: any, bytes: Buffer) => {
      uploads++;
      const remoteId = randomUUID();
      remote.set(remoteId, { owner, hash: f.hash, bytes });
      return { remoteId, hash: f.hash };
    },
    readBack: async (owner: string, rid: string) => {
      const r = remote.get(rid)!;
      assert.equal(r.owner, owner);
      if (failReport && r.bytes.toString().startsWith("# "))
        throw new Error("合成回读失败");
      return r.bytes;
    },
  };
  const connected = new ReviewService(svc.store, svc.llm, adapter);
  const report = svc.store.state.reports[0];
  const transcript = svc.store.state.files.find(
    (f) => f.owner === a.id && f.kind === "transcript",
  )!;
  const payload = {
    lessonId: lesson.id,
    libraryId: "authorized-test-library",
    fileIds: [transcript.id, report.id],
    key: randomUUID(),
    confirmed: true,
  };
  await assert.rejects(() =>
    connected.sync(a, { ...payload, confirmed: false }),
  );
  await assert.rejects(() =>
    connected.sync(a, { ...payload, libraryId: "other-user-library" }),
  );
  assert.equal(remote.size, 0);
  const items = await connected.sync(a, payload);
  await connected.waitIdle();
  assert.equal(items.length, 2);
  let records = svc.store.state.syncs.filter((x) => x.owner === a.id);
  assert.equal(records.filter((r) => r.status === "succeeded").length, 1);
  assert.equal(records.filter((r) => r.status === "failed").length, 1);
  assert.equal(uploads, 2);
  const failed = records.find((r) => r.status === "failed")!;
  assert.ok(failed.remoteId);
  assert.equal(failed.progress, 80);
  await assert.rejects(() =>
    connected.retrySync(b, failed.id, { confirmed: true }),
  );
  failReport = false;
  await connected.retrySync(a, failed.id, { confirmed: true });
  await connected.waitIdle();
  records = svc.store.state.syncs.filter((x) => x.owner === a.id);
  assert.equal(records.filter((r) => r.status === "succeeded").length, 2);
  assert.equal(uploads, 2);
  assert.ok(records.every((r) => r.hash === r.remoteHash));
  await connected.sync(a, { ...payload, key: randomUUID() });
  await connected.waitIdle();
  assert.equal(uploads, 2);
  assert.equal(svc.bootstrap(b).syncs.length, 0);
});

test("私有音频Range下载、越权与实时网关缺凭证拒绝路径", async () => {
  const l = await svc.createLesson(a, {
    teacher: "范围合成教师",
    subject: "信息科技",
    title: "Range合成测试",
    date: "2026-10-17",
  });
  await svc.consent(a, l.id, {
    approved: true,
    unitAuthorization: "合成授权",
    external: true,
  });
  const bytes = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.from("synthetic-range-test"),
  ]);
  const f = await svc.upload(
    a,
    l.id,
    "audio",
    "range.webm",
    "audio/webm",
    bytes,
  );
  const login = await svc.login({
    username: "researcher_a",
    password: "ChangedTest1234!",
  });
  const cookie = `review_session=${login.token}`;
  const partial = await request(app.getHttpServer())
    .get(`/api/files/${f.id}/content`)
    .set("Cookie", cookie)
    .set("Range", "bytes=0-3")
    .expect(206);
  assert.equal(partial.headers["content-range"], `bytes 0-3/${bytes.length}`);
  assert.equal(partial.body.length, 4);
  await request(app.getHttpServer())
    .get(`/api/files/${f.id}/content`)
    .set("Range", "bytes=0-3")
    .expect(401);
  const address = app.getHttpServer().address();
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${address.port}/api/asr/live/${l.id}?offset=0&session=${randomUUID()}`,
      { headers: { Origin: "http://127.0.0.1:5173", Cookie: cookie } },
    );
    socket.on("unexpected-response", (_req, res) => {
      try {
        assert.equal(res.statusCode, 503);
        res.resume();
        socket.terminate();
        resolve();
      } catch (e) {
        reject(e);
      }
    });
    socket.on("open", () => {
      socket.close();
      reject(new Error("缺凭证时不应建立实时ASR连接"));
    });
    socket.on("error", () => {});
  });
});
test("DOCX/PDF上传进行真实解析并保存来源文件", async () => {
  for (const ext of [".docx", ".pdf"]) {
    const bytes = await readFile(
      new URL(`./fixtures/synthetic${ext}`, import.meta.url),
    );
    const f = await svc.upload(
      a,
      lesson.id,
      "design",
      `synthetic${ext}`,
      ext === ".docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "application/pdf",
      bytes,
    );
    assert.match(f.extracted, /Synthetic lesson transcript/);
  }
});
test("并发新任务原子预占额度，伪造引用降级归档且结构错误触发熔断", async () => {
  await svc.manageUser(admin, { ...userPayload("concurrency_test"), quota: 1 });
  const c = svc.store.state.users.find(
    (u) => u.username === "concurrency_test",
  )!;
  const lids = [];
  for (let i = 0; i < 2; i++) {
    const l = await svc.createLesson(c, {
      teacher: "并发合成教师",
      subject: "信息科技",
      title: `并发合成课堂${i}`,
      date: "2026-10-17",
    });
    await svc.consent(c, l.id, {
      approved: true,
      unitAuthorization: "合成授权",
      external: true,
    });
    await svc.transcript(c, l.id, {
      version: 0,
      text: "请同学解释编码",
      segments: [],
      timingSource: "none",
    });
    lids.push(l.id);
  }
  const jobs = await Promise.allSettled(
    lids.map((lessonId) =>
      svc.task(c, {
        lessonId,
        kind: "evaluation",
        templateId: template.id,
        key: randomUUID(),
        externalConfirmed: true,
      }),
    ),
  );
  assert.equal(jobs.filter((j) => j.status === "fulfilled").length, 1);
  assert.equal(jobs.filter((j) => j.status === "rejected").length, 1);
  await svc.waitIdle();
  assert.equal(svc.bootstrap(c).reports.length, 1);
  await svc.manageUser(admin, userPayload("failure_test"));
  const f = svc.store.state.users.find((u) => u.username === "failure_test")!;
  const l = await svc.createLesson(f, {
    teacher: "失败合成教师",
    subject: "信息科技",
    title: "拒绝伪造证据",
    date: "2026-10-17",
  });
  await svc.consent(f, l.id, {
    approved: true,
    unitAuthorization: "合成授权",
    external: true,
  });
  await svc.transcript(f, l.id, {
    version: 0,
    text: "请同学解释编码",
    segments: [],
    timingSource: "none",
  });
  const original = svc.llm.evaluate;
  svc.llm.evaluate = async (_l: any, t: any) => ({
    ...fixture(t),
    dimensions: fixture(t).dimensions.map((d: any) => ({
      ...d,
      evidence: [{ quote: "伪造证据，不在原文", segment: null }],
    })),
  });
  try {
    const t = await svc.task(f, {
      lessonId: l.id,
      kind: "evaluation",
      templateId: template.id,
      key: randomUUID(),
      externalConfirmed: true,
    });
    await svc.waitIdle();
    const retried = svc.store.state.tasks.find((x) => x.id === t.id)!;
    // 首次即丢弃不可核验的引用并标记证据不足，不再为引用问题整份重试。
    assert.equal(retried.status, "succeeded", retried.error);
    assert.equal(retried.externalAttempts, 1);
    const reports = svc.bootstrap(f).reports;
    assert.equal(reports.length, 1);
    assert.ok(reports[0].evaluation.evidenceWarnings.length > 0);
    for (const d of reports[0].evaluation.dimensions) {
      assert.equal(d.evidence.length, 0);
      assert.equal(d.evidenceStatus, "insufficient");
    }

    // 维度 key 不符无法通过丢弃证据修复，用它验证连续失败后的熔断。
    svc.llm.evaluate = async (_l: any, t: any) => ({
      ...fixture(t),
      dimensions: fixture(t).dimensions.map((d: any, i: number) =>
        i === 0 ? { ...d, key: "unknown-dimension" } : d,
      ),
    });
    for (let i = 0; i < 3; i++) {
      const failed = await svc.task(f, {
        lessonId: l.id,
        kind: "evaluation",
        templateId: template.id,
        key: randomUUID(),
        externalConfirmed: true,
      });
      await svc.waitIdle();
      assert.equal(
        svc.store.state.tasks.find((x) => x.id === failed.id)!.status,
        "failed",
      );
    }
    assert.equal(svc.bootstrap(f).reports.length, 1);
    assert.equal(svc.bootstrap(f).usage.length, 4);
    await assert.rejects(
      () =>
        svc.task(f, {
          lessonId: l.id,
          kind: "evaluation",
          templateId: template.id,
          key: randomUUID(),
          externalConfirmed: true,
        }),
      /熔断/,
    );
  } finally {
    svc.llm.evaluate = original;
  }
});
test("长WAV转写适配契约：三段独立任务、样本偏移合并、原始音频关联和后台归档", async () => {
  await svc.manageUser(admin, userPayload("asr_merge_test"));
  const user = svc.store.state.users.find(
    (u) => u.username === "asr_merge_test",
  )!;
  const l = await svc.createLesson(user, {
    teacher: "转写合成教师",
    subject: "信息科技",
    title: "合成WAV长文件任务",
    date: "2026-10-17",
  });
  await svc.consent(user, l.id, {
    approved: true,
    unitAuthorization: "合成测试授权",
    external: true,
  });
  const file = await svc.upload(
    user,
    l.id,
    "audio",
    "synthetic-241sec.wav",
    "audio/wav",
    pcmWav(Buffer.alloc(16000 * 2 * 241)),
  );
  const originalAvailable = svc.asr.available,
    originalTranscribe = svc.asr.transcribe;
  let calls = 0;
  svc.asr.available = () => true;
  svc.asr.transcribe = async (
    f: any,
    bytes: Buffer,
    persist: (rid: number) => Promise<void>,
  ) => {
    assert.ok(bytes.length < 5 * 1024 ** 2);
    calls++;
    await persist(calls);
    return {
      text: `合成转写片段${calls}，仅验证适配契约`,
      segments: [
        {
          start: 0,
          end: Math.min(1, (bytes.length - 44) / (f.sampleRate * 2)),
          text: `合成转写片段${calls}`,
        },
      ],
    };
  };
  try {
    const t = await svc.task(user, {
      lessonId: l.id,
      kind: "asr",
      fileId: file.id,
      key: randomUUID(),
      externalConfirmed: true,
    });
    await svc.waitIdle();
    const finished = svc.store.state.tasks.find((x) => x.id === t.id)!;
    assert.equal(finished.status, "succeeded", finished.error);
    assert.equal(calls, 3);
    assert.equal(Object.keys(finished.remoteParts).length, 3);
    const updated = svc.store.state.lessons.find((x) => x.id === l.id)!;
    assert.deepEqual(
      updated.segments.map((s: any) => s.start),
      [0, 120, 240],
    );
    assert.equal(updated.audioFileId, file.id);
    assert.equal(updated.timingSource, "asr");
    assert.equal(svc.bootstrap(user).reports.length, 0);
    assert.equal(svc.bootstrap(user).syncs.length, 0);
  } finally {
    svc.asr.available = originalAvailable;
    svc.asr.transcribe = originalTranscribe;
  }
});
test("人工修订维度分数与证据仍受校验，总分重算且原AI完整保留", async () => {
  const report = svc.store.state.reports[0];
  const beforeVersion = report.version;
  await svc.suggestion(a, report.lessonId, {
    key: `${report.id}:0`,
    status: "done",
    note: "旧建议的合成落实记录",
  });
  const dimensions = structuredClone(report.evaluation.dimensions);
  dimensions[0].score = 3;
  await svc.editReport(a, report.id, {
    version: beforeVersion,
    summary: report.evaluation.summary,
    reason: "合成维度修订",
    dimensions,
    highlights: ["人工修订合成亮点"],
    issues: ["人工修订合成问题"],
    suggestions: ["人工修订合成建议"],
  });
  const updated = svc.store.state.reports[0];
  // 总分按模板权重重算：只有一个维度降 1 分，按该维度权重折减。
  const weights = template.dimensions as { weight: number }[];
  const firstWeight = weights[0].weight;
  const expectedTotal = Number((80 - firstWeight / 5).toFixed(2));
  assert.equal(updated.evaluation.total, expectedTotal);
  assert.equal(updated.originalAi.total, 80);
  assert.equal(updated.version, beforeVersion + 1);
  assert.equal(
    svc.bootstrap(a).lessons.find((l) => l.id === report.lessonId)!.suggestions[
      `${report.id}:0`
    ],
    undefined,
  );
  assert.equal(
    svc.revisions(a, report.id).at(-1)!.suggestionTrackingBefore[
      `${report.id}:0`
    ].status,
    "done",
  );
  const invalid = structuredClone(dimensions);
  invalid[0].evidence[0].quote = "不在原文的人工假引用";
  await assert.rejects(() =>
    svc.editReport(a, report.id, {
      version: updated.version,
      summary: updated.evaluation.summary,
      reason: "应拒绝",
      dimensions: invalid,
    }),
  );
  assert.equal(svc.store.state.reports[0].version, beforeVersion + 1);
  assert.equal(svc.revisions(a, report.id).at(-1)!.after.total, expectedTotal);
});
test("本地20路并发授权读取保持隔离与响应基线（不是生产压测）", async (t) => {
  const login = await svc.login({
    username: "researcher_a",
    password: "ChangedTest1234!",
  });
  const samples = await Promise.all(
    Array.from({ length: 20 }, async () => {
      const start = performance.now();
      const response = await request(app.getHttpServer())
        .get("/api/bootstrap")
        .set("Cookie", `review_session=${login.token}`)
        .expect(200);
      assert.equal(response.body.user.id, a.id);
      assert.ok(response.body.lessons.every((l: any) => l.owner === a.id));
      assert.equal(response.body.user.passwordHash, undefined);
      return performance.now() - start;
    }),
  );
  samples.sort((a, b) => a - b);
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
  t.diagnostic(
    `本地20路并发GET /api/bootstrap：P95=${p95.toFixed(1)}ms，最大=${samples.at(-1)!.toFixed(1)}ms；合成小样本，不代表生产容量`,
  );
  assert.ok(p95 < 3000, `本地小样本读取退化：${p95.toFixed(1)}ms`);
});

test("管理员可查看全区的课堂与AI报告，教研员不能读取管理端报告", () => {
  const report = svc.store.state.reports[0];
  const data = svc.adminData(admin);
  const row = data.lessonRows.find((l: any) => l.id === report.lessonId);
  assert.ok(row);
  assert.equal(row.owner, a.id);
  assert.ok(row.reportCount >= 1);
  assert.ok(data.stats.analyzedLessons >= 1);
  assert.ok(
    (data.stats.workload.find((w: any) => w.id === a.id)?.reports || 0) >= 1,
  );
  const detail = svc.adminReport(admin, report.id);
  assert.equal(detail.report.id, report.id);
  assert.equal(detail.owner?.id, a.id);
  assert.throws(() => svc.adminReport(a, report.id));
});

test("管理员只读查看全区课堂：可读详情与文件，不可写，查看留痕", async () => {
  const file = await svc.upload(
    a,
    lesson.id,
    "transcript",
    "admin-readonly.txt",
    "text/plain",
    Buffer.from("管理员只读合成资料", "utf8"),
    {},
    false,
  );
  const bundle = await svc.adminLesson(admin, lesson.id);
  assert.equal(bundle.lesson.id, lesson.id);
  assert.equal(bundle.owner?.id, a.id);
  assert.ok(bundle.files.some((f: any) => f.id === file.id));
  assert.equal(bundle.files.some((f: any) => "storage" in f), false);
  assert.equal(svc.fileForRead(admin, file.id).id, file.id);
  assert.ok(
    svc.store.state.audits.some(
      (row) => row.action === "admin.view.lesson" && row.target === lesson.id,
    ),
  );
  await assert.rejects(
    () => svc.adminLesson(b, lesson.id),
    (error: any) => error.getStatus?.() === 403,
  );
  assert.throws(
    () => svc.fileForRead(b, file.id),
    (error: any) => error.getStatus?.() === 404,
  );
  await assert.rejects(
    () =>
      svc.transcript(admin, lesson.id, {
        version: 0,
        text: "管理员越权修改",
        segments: [],
        timingSource: "none",
      }),
    (error: any) => error.getStatus?.() === 404,
  );
  await assert.rejects(
    () => svc.recycleLesson(admin, lesson.id, { confirmed: true }),
    (error: any) => error.getStatus?.() === 404,
  );
});

test("密码只校验字母数字符号组合，不设长度门槛", () => {
  for (const value of ["a1!", "A2@", "a1" + "!".repeat(130)])
    assert.equal(password.safeParse(value).success, true);
  for (const value of ["", "abc123", "a!", "1!", "a1 ", "a1中文"])
    assert.equal(password.safeParse(value).success, false);
});
