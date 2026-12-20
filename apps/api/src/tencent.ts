import { createHash, createHmac, randomUUID } from "node:crypto";
import { fail } from "./domain.js";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) =>
  createHmac("sha256", key).update(value).digest();
export class AsrSubmissionUnknown extends Error {
  constructor() {
    super(
      "ASR提交响应未取得，远端可能已受理；请在腾讯控制台核对任务编号后补查，勿重复提交",
    );
  }
}
export function signTencent(
  action: string,
  payload: Record<string, unknown>,
  timestamp: number,
  secretId: string,
  secretKey: string,
  region = "ap-shanghai",
) {
  const body = JSON.stringify(payload);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const headers =
    "content-type:application/json; charset=utf-8\nhost:asr.tencentcloudapi.com\n";
  const canonical = `POST\n/\n\n${headers}\ncontent-type;host\n${sha(body)}`;
  const scope = `${date}/asr/tc3_request`;
  const toSign = `TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${sha(canonical)}`;
  const signature = createHmac(
    "sha256",
    hmac(hmac(hmac("TC3" + secretKey, date), "asr"), "tc3_request"),
  )
    .update(toSign)
    .digest("hex");
  return {
    body,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-TC-Action": action,
      "X-TC-Version": "2019-06-14",
      "X-TC-Timestamp": String(timestamp),
      "X-TC-Region": region,
      Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`,
    },
  };
}
export interface TencentConfig {
  appId?: string;
  secretId: string;
  secretKey: string;
  region?: string;
  product?: "recording";
}
export async function tencentRequest(
  action: string,
  payload: Record<string, unknown>,
  config?: TencentConfig,
) {
  // 提交包含音频正文，弱网上传需要比查询更长的等待时间。
  const submitting = action === "CreateRecTask";
  const timeoutKey = submitting
    ? "ASR_SUBMIT_TIMEOUT_MS"
    : "ASR_QUERY_TIMEOUT_MS";
  const configured = process.env[timeoutKey];
  const timeoutMs =
    configured === undefined || configured === ""
      ? submitting
        ? 180000
        : 30000
      : Number(configured);
  // 拒绝非法值，避免运行时把过大的定时器截断为极短时间。
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 2147483647
  )
    fail(503, `${timeoutKey}超时配置须为1至2147483647之间的整数毫秒`);
  const signed = signTencent(
    action,
    payload,
    Math.floor(Date.now() / 1000),
    config?.secretId ?? process.env.TENCENT_SECRET_ID!,
    config?.secretKey ?? process.env.TENCENT_SECRET_KEY!,
    config?.region ?? process.env.TENCENT_REGION ?? "ap-shanghai",
  );
  let response: Response;
  try {
    response = await fetch("https://asr.tencentcloudapi.com/", {
      method: "POST",
      ...signed,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (submitting) throw new AsrSubmissionUnknown();
    throw error;
  }
  if (submitting && response.status >= 500) throw new AsrSubmissionUnknown();
  if (!response.ok) fail(502, `腾讯ASR HTTP ${response.status}`);
  let result: any;
  try {
    result = ((await response.json()) as any).Response;
  } catch (error) {
    if (submitting) throw new AsrSubmissionUnknown();
    throw error;
  }
  if (result?.Error) {
    const error = new Error(`腾讯ASR错误 ${String(result.Error.Code).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 100)}（密钥及正文未记录）`);
    Object.assign(error, { providerCode: String(result.Error.Code), getStatus: () => 502 });
    throw error;
  }
  return result;
}
export function realtimeUrl(
  appId: string,
  secretId: string,
  secretKey: string,
  timestamp = Math.floor(Date.now() / 1000),
  voiceId = randomUUID(),
) {
  const params: Record<string, string> = {
    secretid: secretId,
    timestamp: String(timestamp),
    expired: String(timestamp + 3600),
    nonce: String(timestamp),
    engine_model_type: "16k_zh",
    voice_id: voiceId,
    voice_format: "1",
    needvad: "1",
    filter_dirty: "1",
    filter_modal: "0",
    filter_punc: "0",
    convert_num_mode: "1",
    word_info: "0",
  };
  const query = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  const path = `asr.cloud.tencent.com/asr/v2/${appId}?${query}`;
  const signature = createHmac("sha1", secretKey).update(path).digest("base64");
  return `wss://${path}&signature=${encodeURIComponent(signature)}`;
}
