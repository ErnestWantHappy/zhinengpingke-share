import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../dist/store.js";
import { row } from "../dist/domain.js";
import { PersonalServices, validatePersonalBaseUrl } from "../dist/personal-services.js";
import { OfficialIma } from "../dist/ima-official.js";
import { ReviewService } from "../dist/service.js";
import { pcmWav } from "../dist/audio-segments.js";
import { zipSync, strToU8 } from "fflate";

test("个人服务凭证独立加密、不回显、保留与切换；官方IMA仅真实成功响应才能连接（合成契约测试）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "v11-services-"));
  const env = { ...process.env }, originalFetch = globalThis.fetch;
  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.EXTERNAL_CALLS_ENABLED = "false";
  const store = new Store(dir); await store.init();
  const user = row("system", { active: true }), other = row("system", { active: true });
  await store.write((s) => s.users.push(user, other));
  try {
    const p = new PersonalServices(store);
    await p.save(user, "asr", { mode: "personal", appId: "123456", secretId: "ASR_ID_ONLY", secretKey: "ASR_KEY_ONLY" });
    await p.save(user, "llm", { mode: "personal", baseUrl: "https://api.deepseek.com/v1", model: "test-model", apiKey: "LLM_KEY_ONLY" });
    assert.equal(p.asrConfig(user).secretKey, "ASR_KEY_ONLY");
    assert.equal(p.llmConfig(user).apiKey, "LLM_KEY_ONLY");
    assert.equal(p.llmConfig(other), undefined);
    for (const secret of ["ASR_ID_ONLY", "ASR_KEY_ONLY", "LLM_KEY_ONLY"]) {
      assert.equal(JSON.stringify(p.status(user)).includes(secret), false);
      assert.equal(JSON.stringify(store.state).includes(secret), false);
    }
    await p.save(user, "asr", { mode: "personal", appId: "123456", secretId: "", secretKey: "" });
    assert.equal(p.asrConfig(user).secretId, "ASR_ID_ONLY");
    await p.save(user, "llm", { mode: "system" });
    assert.equal(p.llmConfig(user), undefined);
    assert.equal(p.source(user, "asr"), "personal");
    assert.throws(() => validatePersonalBaseUrl("https://127.0.0.1/v1"));
    assert.throws(() => validatePersonalBaseUrl("https://api.deepseek.com:444/v1"));
    const ima = new OfficialIma(store);
    const body = { clientId: "IMA_ID_ONLY", apiKey: "IMA_KEY_ONLY", confirmed: true };
    await assert.rejects(ima.connect(user.id, body));
    assert.equal(ima.available(user.id), false);
    process.env.EXTERNAL_CALLS_ENABLED = "true";
    globalThis.fetch = async () => Response.json({ code: 110030, data: {} });
    await assert.rejects(ima.connect(user.id, body));
    assert.equal(ima.status(user.id).configured, false);
    globalThis.fetch = async (url, opts) => {
      assert.equal(String(url), "https://ima.qq.com/openapi/wiki/v1/get_addable_knowledge_base_list");
      assert.equal((opts.headers as any)["ima-openapi-clientid"], "IMA_ID_ONLY");
      return Response.json({ code: 0, data: { addable_knowledge_base_list: [{ id: "library", name: "合成知识库" }], is_end: true } });
    };
    await ima.connect(user.id, body);
    assert.equal(ima.available(user.id), true);
    assert.equal(ima.available(other.id), false);
    assert.equal(JSON.stringify(store.state).includes("IMA_KEY_ONLY"), false);
    assert.deepEqual(await ima.listLibraries(user.id), [{ id: "library", name: "合成知识库" }]);
    await ima.revoke(user.id);
    assert.equal(ima.available(user.id), false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await store.close(); await rm(dir, { recursive: true, force: true });
  }
});

test("IMA官方资料导入：无后缀录音、DOCX、授权复核与不支持类型（合成接口回归）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ima-import-"));
  const env = { ...process.env }, originalFetch = globalThis.fetch;
  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.EXTERNAL_CALLS_ENABLED = "true";
  const store = new Store(dir); await store.init();
  const user = row("system", { active: true, role: "researcher", subjects: ["信息科技"] });
  await store.write((s) => s.users.push(user));
  const svc = new ReviewService(store);
  const ima = svc.ima as OfficialIma;
  const audio = pcmWav(Buffer.alloc(3200), 16000);
  const docx = Buffer.from(zipSync({ "word/document.xml": strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>合成教学参考资料</w:t></w:r></w:p></w:body></w:document>') }));
  let mediaRequests = 0, downloads = 0;
  let inaccessible = false, badHost = false;
  try {
    globalThis.fetch = async (url, opts) => {
      const address = String(url);
      if (address.startsWith("https://fixture.myqcloud.com/")) {
        downloads++;
        return new Response(new Uint8Array(address.endsWith("record") ? audio : docx));
      }
      const action = address.split("/").pop();
      if (action === "get_addable_knowledge_base_list") return Response.json({ code: 0, data: { addable_knowledge_base_list: [{ id: "library", name: "合成知识库" }], is_end: true } });
      if (action === "get_knowledge_list") {
        const { folder_id, cursor } = JSON.parse(String(opts?.body));
        const folders: Record<string, any[]> = {
          teaching: [{ media_id: "nested-doc", title: "文件夹内教案" }, { media_id: "empty", title: "空文件夹", media_type: "99" }],
          empty: [],
          other: [{ media_id: "other-doc", title: "其他文件" }],
        };
        if (folder_id) return Response.json({ code: 0, data: { knowledge_list: folders[folder_id] || [], is_end: true } });
        if (!cursor) return Response.json({ code: 0, data: { knowledge_list: [{ media_id: "teaching", title: "省优课资料", media_type: 99 }], is_end: false, next_cursor: "next" } });
        return Response.json({ code: 0, data: { knowledge_list: [{ media_id: "record", title: "奶奶_20261019_175317" }, { media_id: "document", title: "ima知识库使用指南.docx" }, { media_id: "web", title: "网页" }], is_end: true } });
      }
      assert.equal(action, "get_media_info");
      mediaRequests++;
      const { media_id } = JSON.parse(String(opts?.body));
      return Response.json({ code: 0, data: { media_type: media_id === "record" ? 15 : media_id === "web" ? 2 : 3, ...(!inaccessible ? { url_info: { url: `https://${badHost ? "untrusted.example" : "fixture.myqcloud.com"}/${media_id}` } } : {}) } });
    };
    await ima.connect(user.id, { clientId: "SYNTHETIC_ID", apiKey: "SYNTHETIC_KEY", confirmed: true });
    const lesson = await svc.createLesson(user, { teacher: "合成教师", subject: "信息科技", title: "IMA导入回归", date: "2026-10-19" });
    const input = { lessonId: lesson.id, libraryId: "library", remoteId: "record", confirmed: true };
    const root = await ima.listFolder(user.id, "library", "");
    assert.equal(root.length, 4);
    assert.deepEqual(root[0], { id: "teaching", name: "省优课资料", nodeType: "folder", folderId: "" });
    assert.deepEqual(await ima.listFolder(user.id, "library", "empty"), []);
    await assert.rejects(ima.listFolder(user.id, "not-owned", "teaching"), /本人可用范围/);
    const beforeFolders = mediaRequests;
    await assert.rejects(svc.importIma(user, { ...input, remoteId: "teaching", folderId: "" }), /不在本人授权列表/);
    await assert.rejects(svc.importIma(user, { ...input, remoteId: "folder-media" }), /不在本人授权列表/);
    await assert.rejects(svc.importIma(user, { ...input, remoteId: "nested-doc", folderId: "other" }), /不在本人授权列表/);
    assert.equal(mediaRequests, beforeFolders);
    const nested = await svc.importIma(user, { ...input, remoteId: "nested-doc", folderId: "teaching", purpose: "reference" });
    assert.equal(store.state.files.find((f) => f.id === nested.id)?.name, "文件夹内教案.docx");
    const importedAudio = await svc.importIma(user, input);
    const audioFile = store.state.files.find((f) => f.id === importedAudio.id)!;
    assert.equal(audioFile.kind, "audio");
    assert.equal(audioFile.name, "奶奶_20261019_175317.wav");
    assert.equal(audioFile.source.remoteId, "record");
    const importedDoc = await svc.importIma(user, { ...input, remoteId: "document" });
    const docFile = store.state.files.find((f) => f.id === importedDoc.id)!;
    assert.equal(docFile.kind, "reference");
    assert.match(docFile.extracted, /合成教学参考资料/);
    const before = mediaRequests;
    await assert.rejects(svc.importIma(user, { ...input, remoteId: "not-authorized" }), /不在本人授权列表/);
    assert.equal(mediaRequests, before);
    await assert.rejects(svc.importIma(user, { ...input, remoteId: "web" }), /类型暂不支持/);
    assert.equal(downloads, 3);
    inaccessible = true;
    await assert.rejects(svc.importIma(user, input), /未开放原文下载/);
    inaccessible = false; badHost = true;
    await assert.rejects(svc.importIma(user, input), /官方存储域名/);
    assert.equal(downloads, 3);
    assert.equal(JSON.stringify(ima.status(user.id)).includes("SYNTHETIC_KEY"), false);
    badHost = false;
    const resourceInput = {
      target: "resources", libraryId: "library", remoteId: "nested-doc", folderId: "teaching", confirmed: true,
      metadata: { category: "excellent", subject: "信息科技", source: "IMA个人知识库", scope: "仅本人" },
    };
    const libraryFile = await svc.importIma(user, resourceInput);
    const saved = store.state.files.find((f) => f.id === libraryFile.id)!;
    assert.equal(saved.lessonId, null);
    assert.equal(saved.category, "excellent");
    assert.equal(saved.visibility, "private");
    assert.equal(saved.kind, "design");
    assert.equal(saved.source, "IMA个人知识库");
    assert.equal(saved.imaSource.remoteId, "nested-doc");
    assert.equal(saved.title, "文件夹内教案");
    assert.match(saved.extracted, /合成教学参考资料/);
    assert.ok(svc.bootstrap(user).files.some((f) => f.id === saved.id));
    const other = row("system", { active: true, role: "researcher", subjects: ["信息科技"] });
    await store.write((s) => s.users.push(other));
    assert.equal(svc.bootstrap(other).files.some((f) => f.id === saved.id), false);
    const reopened = new Store(dir);
    await reopened.init();
    assert.equal(reopened.state.files.find((f) => f.id === saved.id)?.imaSource.remoteId, "nested-doc");
    await reopened.close();
    const count = store.state.files.length;
    assert.equal((await svc.importIma(user, resourceInput)).id, saved.id);
    assert.equal(store.state.files.length, count);
    await store.write((s) => { s.files.find((f) => f.id === saved.id)!.visibility = "shared"; });
    assert.equal((await svc.importIma(user, resourceInput)).visibility, "shared");
    assert.equal(store.state.files.length, count);
    const beforeInvalid = mediaRequests;
    await assert.rejects(svc.importIma(user, { ...resourceInput, metadata: { ...resourceInput.metadata, category: "standard" } }), /管理员/);
    await assert.rejects(svc.importIma(user, { ...resourceInput, metadata: { ...resourceInput.metadata, category: "textbook" } }), /教材必须/);
    await assert.rejects(svc.importIma(user, { ...resourceInput, remoteId: "teaching", folderId: "" }), /不在本人授权列表/);
    assert.equal(mediaRequests, beforeInvalid);
    await assert.rejects(svc.importIma(user, { ...resourceInput, remoteId: "record", folderId: "" }), /仅支持文档/);
    assert.equal(store.state.files.length, count);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await store.close(); await rm(dir, { recursive: true, force: true });
  }
});

test("默认知识库失效：重连复核、主动重新检测与断开清理（合成契约测试）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ima-default-"));
  const env = { ...process.env }, originalFetch = globalThis.fetch;
  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.EXTERNAL_CALLS_ENABLED = "true";
  const store = new Store(dir); await store.init();
  const user = row("system", { active: true, role: "researcher", subjects: ["信息科技"] });
  await store.write((s) => s.users.push(user));
  const svc = new ReviewService(store);
  const ima = svc.ima as OfficialIma;
  const body = { clientId: "SYNTHETIC_ID", apiKey: "SYNTHETIC_KEY", confirmed: true };
  let libraries: { id: string; name: string }[] = [{ id: "old-library", name: "旧库" }];
  try {
    globalThis.fetch = async () => Response.json({ code: 0, data: { addable_knowledge_base_list: libraries, is_end: true } });
    await ima.connect(user.id, body);
    await svc.setImaDefault(user, { libraryId: "old-library" });
    assert.equal(store.state.users[0].imaDefaultLibraryId, "old-library");
    // 该库已不在新凭证的可添加列表：重连必须复核并清掉旧编号，同时给出可执行的提示
    libraries = [{ id: "new-library", name: "新库" }];
    const cleared = await ima.connect(user.id, body) as any;
    assert.equal(cleared.defaultLibraryCleared, true);
    assert.equal(store.state.users[0].imaDefaultLibraryId, undefined);
    assert.match(store.state.users[0].imaAutoSyncError, /授权范围/);
    // 仍在授权范围时不得误清
    await svc.setImaDefault(user, { libraryId: "new-library" });
    const kept = await ima.connect(user.id, body) as any;
    assert.equal(kept.defaultLibraryCleared, false);
    assert.equal(store.state.users[0].imaDefaultLibraryId, "new-library");
    assert.equal(store.state.users[0].imaAutoSyncError, "");
    // 凭证未变但库被移出：主动重新检测清除设置并说明原因
    libraries = [];
    const invalid = await svc.recheckIma(user);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.cleared, true);
    assert.equal(store.state.users[0].imaDefaultLibraryId, undefined);
    assert.match(store.state.users[0].imaAutoSyncError, /授权范围/);
    // 库恢复后重新检测成功，并清掉历史错误提示
    libraries = [{ id: "new-library", name: "新库" }];
    await svc.setImaDefault(user, { libraryId: "new-library" });
    await store.write((s) => { s.users[0].imaAutoSyncError = "历史失败"; });
    const valid = await svc.recheckIma(user);
    assert.equal(valid.ok, true);
    assert.equal(store.state.users[0].imaAutoSyncError, "");
    // 断开连接后不得残留错误提示
    await store.write((s) => { s.users[0].imaAutoSyncError = "历史失败"; });
    await ima.revoke(user.id);
    assert.equal(store.state.users[0].imaAutoSyncError, "");
    assert.equal(ima.available(user.id), false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await store.close(); await rm(dir, { recursive: true, force: true });
  }
});
