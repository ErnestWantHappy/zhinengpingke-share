import { z } from "zod";
import { CredentialVault } from "./credential-vault.js";
import { audit, fail, now, parse } from "./domain.js";
import { LlmProvider, TencentAsr, type LlmConfig } from "./providers.js";
import { tencentRequest, type TencentConfig } from "./tencent.js";
import type { Row, Store } from "./store.js";

type Kind = "asr" | "llm";
const modeSchema = z.enum(["system", "personal"]);
const secret = z.string().trim().max(4096);
const officialModels: Record<string, { label: string; url: string }> = {
  "api.deepseek.com": { label: "DeepSeek 开放平台", url: "https://platform.deepseek.com/api_keys" },
  "api.openai.com": { label: "OpenAI 平台", url: "https://platform.openai.com/api-keys" },
  "dashscope.aliyuncs.com": { label: "阿里云百炼", url: "https://bailian.console.aliyun.com/" },
  "ark.cn-beijing.volces.com": { label: "火山方舟", url: "https://console.volcengine.com/ark" },
  "api.moonshot.cn": { label: "Moonshot 开放平台", url: "https://platform.moonshot.cn/" },
  "open.bigmodel.cn": { label: "智谱开放平台", url: "https://open.bigmodel.cn/" },
  "api.siliconflow.cn": { label: "硅基流动", url: "https://cloud.siliconflow.cn/" },
};
export function validatePersonalBaseUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return fail(422, "请输入完整的模型 HTTPS 地址"); }
  // 个人配置不能让服务器携带密钥访问内网或任意中转；其他供应商须由管理员明确批准。
  const extra = (process.env.PERSONAL_LLM_ALLOWED_HOSTS || "").split(",").map((v) => v.trim()).filter(Boolean);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || (url.port && url.port !== "443") || (!officialModels[url.hostname] && !extra.includes(url.hostname)))
    fail(422, "模型地址须为受支持的官方 HTTPS 地址；其他服务请管理员核实并加入允许名单");
  if (/\/chat\/completions\/?$/.test(url.pathname)) fail(422, "Base URL 不应包含 /chat/completions");
  return url.toString().replace(/\/$/, "");
}

export class PersonalServices {
  private vault: CredentialVault;
  constructor(private store: Store) { this.vault = new CredentialVault(store); }
  private user(u: Row) {
    return this.store.state.users.find((v) => v.id === u.id && v.active) ?? fail(403, "账号不可用");
  }
  private kind(value: string): Kind { return parse(z.enum(["asr", "llm"]), value); }
  source(u: Row, kind: Kind): "system" | "personal" {
    return this.user(u).serviceSettings?.[kind]?.mode === "personal" ? "personal" : "system";
  }
  asrConfig(u: Row): TencentConfig | undefined {
    if (this.source(u, "asr") === "system") return undefined;
    return this.vault.get(u.id, "personalasr") ?? fail(503, "个人语音服务尚未配置");
  }
  llmConfig(u: Row): LlmConfig | undefined {
    if (this.source(u, "llm") === "system") return undefined;
    return this.vault.get(u.id, "personalllm") ?? fail(503, "个人模型服务尚未配置");
  }
  asr(u: Row) { return new TencentAsr(this.asrConfig(u)); }
  llm(u: Row) { return new LlmProvider(this.llmConfig(u)); }
  status(u: Row) {
    const user = this.user(u);
    const describe = (kind: Kind) => {
      const mode = this.source(u, kind);
      const setting = user.serviceSettings?.[kind] || {};
      const configured = mode === "personal" ? !!user.credentials?.[`personal${kind}`] : kind === "asr" ? !!(process.env.TENCENT_SECRET_ID && process.env.TENCENT_SECRET_KEY) : !!(process.env.LLM_API_KEY && process.env.LLM_BASE_URL && process.env.LLM_MODEL);
      const fields = setting.fields || {};
      const baseUrl = mode === "system" ? process.env.LLM_BASE_URL : fields.baseUrl;
      let link;
      try { link = officialModels[new URL(baseUrl).hostname]; } catch { /* 未配置时不推断供应商。 */ }
      return {
        mode, configured, available: configured && process.env.EXTERNAL_CALLS_ENABLED === "true",
        status: setting.lastTest?.ok ? "connected" : setting.lastTest ? "failed" : "untested",
        lastTest: setting.lastTest || null,
        fields,
        officialLinks: kind === "asr" ? [
          { label: "腾讯云语音识别", url: "https://console.cloud.tencent.com/asr" },
          { label: "腾讯云 API 密钥", url: "https://console.cloud.tencent.com/cam/capi" },
        ] : link ? [link] : [],
      };
    };
    return { asr: describe("asr"), llm: describe("llm") };
  }
  async save(u: Row, inputKind: string, body: unknown) {
    const kind = this.kind(inputKind);
    const input = parse(z.object({ mode: modeSchema }).passthrough(), body);
    const user = this.user(u);
    if (this.store.state.tasks.some((t) => t.owner === u.id && ["queued", "running", "submission_unknown"].includes(t.status) && (kind === "asr" ? ["asr", "realtime"].includes(t.kind) : t.kind === "evaluation")))
      fail(409, "相关任务尚未结束，请稍后切换服务或更新密钥，避免任务归属变化");
    let fields = user.serviceSettings?.[kind]?.fields || {};
    if (input.mode === "personal") {
      const previous = this.vault.get(u.id, `personal${kind}`);
      if (kind === "asr") {
        const b = parse(z.object({ appId: z.string().trim().regex(/^\d{4,30}$/), secretId: secret.optional(), secretKey: secret.optional(), region: z.string().regex(/^[a-z]+-[a-z]+(?:-[a-z]+)?$/).default("ap-shanghai"), product: z.literal("recording").default("recording") }), input);
        const secretId = b.secretId || previous?.secretId || fail(422, "请输入腾讯云 SecretId");
        const secretKey = b.secretKey || previous?.secretKey || fail(422, "请输入腾讯云 SecretKey");
        await this.vault.put(u.id, "personalasr", { ...b, secretId, secretKey });
        fields = { appId: b.appId, region: b.region, product: b.product };
      } else {
        const b = parse(z.object({ baseUrl: z.string().trim().max(2048), model: z.string().trim().min(1).max(200), apiKey: secret.optional() }), input);
        const baseUrl = validatePersonalBaseUrl(b.baseUrl);
        const apiKey = b.apiKey || previous?.apiKey || fail(422, "请输入大模型 API Key");
        await this.vault.put(u.id, "personalllm", { baseUrl, model: b.model, apiKey });
        fields = { baseUrl, model: b.model };
      }
    }
    await this.store.write((s) => {
      const current = s.users.find((v) => v.id === u.id)!;
      current.serviceSettings = { ...current.serviceSettings, [kind]: { mode: input.mode, fields, version: (current.serviceSettings?.[kind]?.version || 0) + 1 } };
      audit(s, current, "service.preference", kind, { mode: input.mode });
    });
    return this.status(u);
  }
  async test(u: Row, inputKind: string) {
    const kind = this.kind(inputKind);
    this.user(u);
    if (process.env.EXTERNAL_CALLS_ENABLED !== "true") fail(503, "管理员尚未启用外部服务，未发送测试请求");
    const checkedAt = now();
    let ok = false;
    let message = "连接失败，请核对凭证、服务权限和网络";
    const scope = kind === "asr" ? "语音接口身份与查询权限；未创建转写，不验证余额、AppID或实时识别" : "模型列表读取权限；未发起模型推理，不验证余额或评课能力";
    try {
      if (kind === "asr") {
        if (!this.asr(u).available()) fail(503, "语音服务未配置");
        try {
          const response = await tencentRequest("DescribeTaskStatus", { TaskId: 0 }, this.asrConfig(u));
          ok = !!response?.RequestId && !!response?.Data;
        } catch (e) {
          if ((e as any)?.providerCode === "FailedOperation.NoSuchTask") ok = true;
          else throw e;
        }
        message = ok ? "腾讯云已接受身份及任务查询；尚未验证转写权限、AppID、额度和实时识别" : "供应商未返回可验证的任务查询响应";
      } else {
        const config = this.llmConfig(u) ?? { baseUrl: process.env.LLM_BASE_URL || "", model: process.env.LLM_MODEL || "", apiKey: process.env.LLM_API_KEY || "" };
        if (!config.apiKey || !config.model || !config.baseUrl) fail(503, "模型服务未配置");
        const base = new URL(config.baseUrl);
        if (base.protocol !== "https:") fail(422, "模型地址须为 HTTPS");
        const response = await fetch(new URL(`${base.pathname.replace(/\/$/, "")}/models`, base), { method: "GET", redirect: "error", signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${config.apiKey}` } });
        if (!response.ok) { message = `模型列表接口返回 HTTP ${response.status}；部分供应商不支持此只读检测，尚不能确认推理是否可用`; }
        else {
          const result = await response.json() as any;
          ok = Array.isArray(result.data) && result.data.some((m: any) => m.id === config.model);
          message = ok ? "真实模型列表包含所选模型；尚未验证推理权限、余额和评课能力" : "接口已响应，但未在模型列表中找到所选模型，请核对模型名称";
        }
      }
    } catch (e) {
      const code = (e as any)?.providerCode;
      message = code ? `腾讯云返回 ${String(code).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 100)}，请在官方控制台核对服务权限与额度` : "连接测试未通过，请检查服务配置、权限及网络；未记录密钥或响应正文";
    }
    const result = { ok, scope, message, checkedAt };
    await this.store.write((s) => {
      const current = s.users.find((v) => v.id === u.id)!;
      current.serviceSettings = { ...current.serviceSettings, [kind]: { ...current.serviceSettings?.[kind], lastTest: result } };
      audit(s, current, "service.test", kind, { ok });
    });
    return result;
  }
}
