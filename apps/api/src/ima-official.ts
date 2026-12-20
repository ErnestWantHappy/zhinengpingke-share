import { createHash, createHmac } from "node:crypto";
import { extname } from "node:path";
import { z } from "zod";
import { CredentialVault } from "./credential-vault.js";
import { audit, digest, fail, now, parse } from "./domain.js";
import type { ImaAdapter } from "./providers.js";
import type { Row, Store } from "./store.js";

// 契约来自 ima 官方发布的 ima-skills-1.1.10.zip，不使用网页 Cookie 或内部接口。
export class OfficialIma implements ImaAdapter {
  private vault: CredentialVault;
  constructor(private store: Store) { this.vault = new CredentialVault(store); }
  private user(userId: string) {
    return this.store.state.users.find((u) => u.id === userId && u.active) ?? fail(403, "账号不可用");
  }
  available(userId: string) {
    const u = this.user(userId);
    return process.env.EXTERNAL_CALLS_ENABLED === "true" && !!u.credentials?.ima && !!u.imaConnection?.verifiedAt;
  }
  status(userId: string) {
    const u = this.user(userId);
    return { connected: this.available(userId), configured: !!u.credentials?.ima, verifiedAt: u.imaConnection?.verifiedAt || null, mode: "official_manual", officialUrl: "https://ima.qq.com/agent-interface", qrAvailable: false };
  }
  private async request(userId: string, action: string, body: unknown, credentials?: any) {
    if (process.env.EXTERNAL_CALLS_ENABLED !== "true") fail(503, "管理员尚未启用外部服务，未发送 IMA 请求");
    const c = credentials ?? this.vault.get(userId, "ima") ?? fail(503, "请先使用本人官方 IMA 凭证连接");
    let response: Response;
    try {
      response = await fetch(`https://ima.qq.com/openapi/wiki/v1/${action}`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(30000), headers: { "Content-Type": "application/json", "ima-openapi-clientid": c.clientId, "ima-openapi-apikey": c.apiKey, "ima-openapi-ctx": "skill_version=1.1.10" }, body: JSON.stringify(body) });
    } catch { return fail(502, "IMA 网络请求未完成；未记录凭证或响应正文"); }
    if (!response.ok) fail(502, `IMA 接口返回 HTTP ${response.status}`);
    const result = await response.json() as any;
    if (result.code !== 0 || !result.data) fail(502, `IMA 官方接口未接受请求（代码 ${Number.isFinite(result.code) ? result.code : "未知"}），请核对权限与凭证`);
    return result.data;
  }
  async connect(userId: string, body: unknown) {
    this.user(userId);
    if (this.store.state.syncs.some((s) => s.owner === userId && ["pending", "syncing"].includes(s.status))) fail(409, "同步进行中，请稍后更新 IMA 凭证");
    const b = parse(z.object({ clientId: z.string().trim().min(1).max(512), apiKey: z.string().trim().min(1).max(4096), confirmed: z.literal(true) }), body);
    // 用待保存凭证取完整可添加列表：既验证连接，也复核已存默认知识库是否仍在本凭证授权范围。
    const libraries = await this.libraries(userId, b);
    await this.vault.put(userId, "ima", { clientId: b.clientId, apiKey: b.apiKey });
    const cleared = await this.store.write((s) => {
      const u = s.users.find((x) => x.id === userId)!;
      const invalid = !!u.imaDefaultLibraryId && !libraries.some((l) => l.id === u.imaDefaultLibraryId);
      if (invalid) delete u.imaDefaultLibraryId;
      u.imaConnection = { verifiedAt: now(), mode: "official_manual" };
      u.imaAutoSyncError = invalid ? "原默认知识库不在当前凭证的授权范围，请重新选择报告同步目标" : "";
      audit(s, u, "ima.manualConnect", userId);
      return invalid;
    });
    return { ...this.status(userId), defaultLibraryCleared: cleared };
  }
  async authorize(_userId: string, _state: string): Promise<string> { return fail(503, "尚未验证独立第三方微信扫码授权；可在 IMA 页面使用官方手动凭证连接"); }
  private async pages(userId: string, action: string, field: string, body = {}, credentials?: any): Promise<any[]> {
    const rows: any[] = []; let cursor = "";
    for (let page = 0; page < 100; page++) {
      const result = await this.request(userId, action, { ...body, cursor, limit: 50 }, credentials);
      if (!Array.isArray(result[field])) fail(502, "IMA 列表格式不符合官方契约");
      rows.push(...result[field]);
      if (result.is_end === true) return rows;
      if (!result.next_cursor || result.next_cursor === cursor) fail(502, "IMA 分页未完成，已停止以防资料遗漏");
      cursor = result.next_cursor;
    }
    return fail(422, "IMA 列表过大，请在官方客户端整理后重试");
  }
  // 传 credentials 时用待保存的凭证取列表，用于连接校验，不读取已存凭证。
  private async libraries(userId: string, credentials?: any) {
    return (await this.pages(userId, "get_addable_knowledge_base_list", "addable_knowledge_base_list", {}, credentials)).map((x) => ({ id: String(x.id), name: String(x.name) }));
  }
  async listLibraries(userId: string) {
    return this.libraries(userId);
  }
  async listFiles(userId: string, libraryId: string) {
    if (!(await this.listLibraries(userId)).some((x) => x.id === libraryId)) fail(403, "知识库不在本人可用范围");
    const queue = [undefined as string | undefined], visited = new Set<string>(), files: any[] = [];
    while (queue.length) {
      const folder = queue.shift();
      const rows = await this.pages(userId, "get_knowledge_list", "knowledge_list", { knowledge_base_id: libraryId, ...(folder ? { folder_id: folder } : {}) });
      for (const r of rows) {
        const folderId = r.folder_id || (Number(r.media_type) === 99 ? r.media_id : "");
        if (folderId) {
          if (!visited.has(String(folderId))) { visited.add(String(folderId)); queue.push(String(folderId)); }
        } else if (r.media_id) files.push({ id: String(r.media_id), name: String(r.title), kind: "IMA资料", typePending: true });
      }
      if (visited.size > 100) fail(422, "知识库文件夹较多，请在 IMA 客户端查看");
    }
    return files;
  }
  async listFolder(userId: string, libraryId: string, folderId: string) {
    if (!(await this.listLibraries(userId)).some((x) => x.id === libraryId)) fail(403, "知识库不在本人可用范围");
    const rows = await this.pages(userId, "get_knowledge_list", "knowledge_list", { knowledge_base_id: libraryId, ...(folderId ? { folder_id: folderId } : {}) });
    return rows.flatMap((r) => {
      // 官方实际响应使用 media_type=99、media_id 表示目录，同时兼容 folder_id 格式。
      const id = r.folder_id || (Number(r.media_type) === 99 ? r.media_id : "");
      return id
        ? [{ id: String(id), name: String(r.name || r.title || "未命名文件夹"), nodeType: "folder", folderId }]
        : r.media_id ? [{ id: String(r.media_id), name: String(r.title || "未命名资料"), nodeType: "file", folderId, kind: "IMA资料", typePending: true }] : [];
    });
  }
  async findByHash(userId: string, libraryId: string, hash: string) {
    const saved = this.store.state.syncs.find((s) => s.owner === userId && s.libraryId === libraryId && s.hash === hash && s.officialMediaId);
    if (!saved) return null;
    if (digest(await this.readBack(userId, saved.officialMediaId)) !== hash) fail(409, "远端文件与原文件不一致，已停止重传以避免重复");
    return { remoteId: saved.officialMediaId };
  }
  async upload(userId: string, libraryId: string, file: Row, bytes: Buffer, _idempotencyKey: string) {
    const ext = extname(file.name).slice(1).toLowerCase();
    const formats: Record<string, [number, string]> = { txt: [13, "text/plain"], md: [7, "text/markdown"], pdf: [1, "application/pdf"], docx: [3, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"], mp3: [15, "audio/mpeg"], m4a: [15, "audio/x-m4a"], wav: [15, "audio/wav"], aac: [15, "audio/aac"] };
    const format = formats[ext] ?? fail(422, "该文件类型尚不支持官方 IMA 上传，请保留在本系统");
    if (bytes.length > ([7, 13].includes(format[0]) ? 10 : 200) * 1024 ** 2) fail(422, "文件超过 IMA 官方类型大小限制");
    if (format[0] === 15 && (!Number.isFinite(file.duration) || file.duration > 7200)) fail(422, "音频须先验证时长且不能超过两小时");
    if (!(await this.listLibraries(userId)).some((l) => l.id === libraryId)) fail(403, "目标知识库不可用");
    // 已获取媒体 ID 即持久保存；上传超时也不创建第二个媒体，避免未知状态重复上传。
    const prior = this.store.state.syncs.find((s) => s.id === file.id && s.owner === userId);
    if (prior?.officialMediaId) fail(409, "此文件已有远端媒体编号，请先核对远端结果，系统不会重复创建");
    const created = await this.request(userId, "create_media", { file_name: file.name, file_size: bytes.length, content_type: format[1], knowledge_base_id: libraryId, file_ext: ext });
    const c = created.cos_credential;
    if (!created.media_id || !c?.secret_key || !/^[a-zA-Z0-9-]+$/.test(c.bucket_name) || !/^[a-z]+-[a-z]+(?:-[a-z]+)?$/.test(c.region) || typeof c.cos_key !== "string" || /[?#\r\n]/.test(c.cos_key)) fail(502, "IMA 未返回合法的官方临时上传凭证");
    await this.store.write((s) => { const sync = s.syncs.find((x) => x.id === file.id && x.owner === userId) ?? fail(409, "同步任务不存在"); sync.officialMediaId = String(created.media_id); sync.progress = 20; });
    const host = `${c.bucket_name}.cos.${c.region}.myqcloud.com`, path = `/${c.cos_key}`;
    const time = `${c.start_time};${c.expired_time}`;
    const hmac = (key: string, value: string) => createHmac("sha1", key).update(value).digest("hex");
    const sha = (v: string) => createHash("sha1").update(v).digest("hex");
    const signed = `content-length=${bytes.length}&host=${encodeURIComponent(host)}`;
    const signature = hmac(hmac(c.secret_key, time), `sha1\n${time}\n${sha(`put\n${path}\n\n${signed}\n`)}\n`);
    const authorization = `q-sign-algorithm=sha1&q-ak=${c.secret_id}&q-sign-time=${time}&q-key-time=${time}&q-header-list=content-length;host&q-url-param-list=&q-signature=${signature}`;
    let result: Response;
    try { result = await fetch(`https://${host}${path}`, { method: "PUT", redirect: "error", signal: AbortSignal.timeout(300000), headers: { "Content-Type": format[1], "Content-Length": String(bytes.length), Authorization: authorization, "x-cos-security-token": c.token }, body: new Uint8Array(bytes) }); }
    catch { return fail(502, "IMA 文件上传结果未知，已保留远端编号；请核对远端文件后重试"); }
    if (!result.ok) fail(502, `IMA 文件存储返回 HTTP ${result.status}`);
    await this.request(userId, "add_knowledge", { media_type: format[0], media_id: created.media_id, title: file.name, knowledge_base_id: libraryId, file_info: { cos_key: c.cos_key, file_size: bytes.length, file_name: file.name, last_modify_time: Math.floor(Date.now() / 1000) } });
    return { remoteId: String(created.media_id), hash: digest(bytes) };
  }
  async readBack(userId: string, remoteId: string): Promise<Buffer> {
    const data = await this.request(userId, "get_media_info", { media_id: remoteId });
    return (await this.download(data)).bytes;
  }
  async downloadForImport(userId: string, remote: Row) {
    // 列表不含媒体类型；通过本人授权列表校验后再查询，不能把界面标签当作业务类型。
    const data = await this.request(userId, "get_media_info", { media_id: remote.id });
    const mediaType = Number(data.media_type);
    if (![1, 3, 7, 13, 15].includes(mediaType)) fail(422, "该 IMA 资料类型暂不支持导入，请在 IMA 客户端查看；支持录音、TXT、Markdown、DOCX 和 PDF");
    const { bytes, contentType } = await this.download(data);
    let ext = extname(remote.name).toLowerCase();
    if (mediaType === 15) {
      // IMA 录音标题常无后缀，按实际容器识别，后续仍经过系统文件头校验。
      if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WAVE") ext = ".wav";
      else if (bytes.subarray(4, 8).toString() === "ftyp") ext = ".m4a";
      else if (bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) ext = ".webm";
      else if (bytes.subarray(0, 4).toString() === "OggS") ext = ".ogg";
      else if (bytes.subarray(0, 3).toString() === "ID3" || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0)) ext = ".mp3";
      else fail(422, "该 IMA 录音格式暂不支持，请从 IMA 导出为 MP3、M4A 或 WAV 后上传");
    } else if (mediaType === 3) {
      if (bytes.subarray(0, 2).toString() !== "PK") fail(422, "该 IMA Word 文件不是 DOCX，请转换为 DOCX 后上传");
      ext = ".docx";
    } else ext = ({ 1: ".pdf", 7: ".md", 13: ".txt" } as Record<number, string>)[mediaType];
    const mimes: Record<string, string> = { ".wav": "audio/wav", ".m4a": "audio/mp4", ".webm": "audio/webm", ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".pdf": "application/pdf", ".md": "text/markdown", ".txt": "text/plain", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    const name = remote.name.toLowerCase().endsWith(ext) ? remote.name : `${remote.name}${ext}`;
    return { bytes, name, mime: mimes[ext] || contentType, kind: mediaType === 15 ? "audio" : "reference" };
  }
  private async download(data: any): Promise<{ bytes: Buffer; contentType: string }> {
    if (!data.url_info?.url) fail(422, "该 IMA 资料未开放原文下载，请在官方客户端查看");
    const url = new URL(data.url_info.url);
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || ![".myqcloud.com", ".qq.com"].some((domain) => url.hostname.endsWith(domain))) fail(422, "IMA 原文地址不在已验证的腾讯官方存储域名范围");
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60000), headers: data.url_info.headers || {} });
    if (!response.ok || !response.body) fail(502, "IMA 原文回读失败，未标记同步成功");
    const chunks: Buffer[] = []; let size = 0;
    for await (const part of response.body as any) { size += part.length; if (size > 200 * 1024 ** 2) { fail(422, "IMA 回读文件超过安全大小限制"); } chunks.push(Buffer.from(part)); }
    return { bytes: Buffer.concat(chunks), contentType: response.headers.get("content-type")?.split(";")[0] || "application/octet-stream" };
  }
  async revoke(userId: string) {
    if (this.store.state.syncs.some((s) => s.owner === userId && ["pending", "syncing"].includes(s.status))) fail(409, "请等待同步结束后再断开连接");
    await this.vault.revoke(userId, "ima");
    // 断开后不再有同步，历史错误提示必须一起清掉，否则页面永久显示上一次失败。
    await this.store.write((s) => { const u = s.users.find((x) => x.id === userId)!; delete u.imaConnection; u.imaAutoSyncError = ""; });
  }
}
