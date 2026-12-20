import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { signTencent, realtimeUrl, tencentRequest } from "../dist/tencent.js";
import { TencentAsr } from "../dist/providers.js";
test("真实适配器请求详细时间码，并在无分段时去除正文时间前缀", async (t) => {
  const keys = [
    "EXTERNAL_CALLS_ENABLED",
    "TENCENT_SECRET_ID",
    "TENCENT_SECRET_KEY",
  ];
  const old = keys.map((k) => process.env[k]);
  t.after(() =>
    keys.forEach((k, i) => {
      if (old[i] === undefined) delete process.env[k];
      else process.env[k] = old[i];
    }),
  );
  process.env.EXTERNAL_CALLS_ENABLED = "true";
  process.env.TENCENT_SECRET_ID = "synthetic";
  process.env.TENCENT_SECRET_KEY = "synthetic";
  let detailed = true;
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      if (headers["X-TC-Action"] === "CreateRecTask") {
        assert.equal(JSON.parse(String(init.body)).ResTextFormat, 1);
        return new Response(
          JSON.stringify({ Response: { Data: { TaskId: 123 } } }),
        );
      }
      return new Response(
        JSON.stringify({
          Response: {
            Data: {
              Status: 2,
              Result: "[00:01.000,00:02.000] 合成语音",
              ResultDetail: detailed
                ? [{ StartMs: 1000, EndMs: 2000, FinalSentence: "合成语音" }]
                : [],
            },
          },
        }),
      );
    },
  );
  const asr = new TencentAsr();
  const file = {
    id: "synthetic",
    owner: "synthetic",
    created: "",
    name: "synthetic.wav",
  };
  const result = await asr.transcribe(file, Buffer.alloc(16), async () => {});
  assert.deepEqual(result.segments, [{ start: 1, end: 2, text: "合成语音" }]);
  detailed = false;
  const plain = await asr.transcribe(
    file,
    Buffer.alloc(16),
    async () => {},
    123,
  );
  assert.equal(plain.text, "合成语音");
  assert.deepEqual(plain.segments, []);
});

test("提交网络中断标记结果未知，查询中断不冒充提交未知", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException("timeout", "TimeoutError");
  });
  await assert.rejects(tencentRequest("CreateRecTask", {}), /远端可能已受理/);
  await assert.rejects(
    tencentRequest("DescribeTaskStatus", {}),
    (e: any) => e.name === "TimeoutError",
  );
});
test("ASR提交与查询使用独立时限，非法配置在发送前拒绝", async (t) => {
  const keys = ["ASR_SUBMIT_TIMEOUT_MS", "ASR_QUERY_TIMEOUT_MS"];
  const saved = keys.map((key) => process.env[key]);
  t.after(() =>
    keys.forEach((key, index) => {
      if (saved[index] === undefined) delete process.env[key];
      else process.env[key] = saved[index];
    }),
  );
  keys.forEach((key) => delete process.env[key]);
  const durations: number[] = [];
  t.mock.method(AbortSignal, "timeout", (duration: number) => {
    durations.push(duration);
    return new AbortController().signal;
  });
  const request = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify({ Response: { TaskId: 123 } })),
  );
  await tencentRequest("CreateRecTask", {});
  await tencentRequest("DescribeTaskStatus", {});
  process.env.ASR_SUBMIT_TIMEOUT_MS = "240000";
  process.env.ASR_QUERY_TIMEOUT_MS = "45000";
  await tencentRequest("CreateRecTask", {});
  await tencentRequest("DescribeTaskStatus", {});
  assert.deepEqual(durations, [180000, 30000, 240000, 45000]);
  for (const key of keys) {
    for (const value of ["0", "-1", "NaN", "1.5", "4294967296", " "]) {
      process.env[key] = value;
      await assert.rejects(
        tencentRequest(
          key === keys[0] ? "CreateRecTask" : "DescribeTaskStatus",
          {},
        ),
        /超时配置/,
      );
    }
    delete process.env[key];
  }
  assert.equal(request.mock.callCount(), 4);
});
test("腾讯TC3签名按UTC日期、规范化正文与多级HMAC生成（纯离线）", () => {
  const actual = signTencent(
    "DescribeTaskStatus",
    { TaskId: 123 },
    1600000000,
    "TEST_ID",
    "TEST_SECRET",
  );
  assert.equal(actual.headers["X-TC-Action"], "DescribeTaskStatus");
  assert.equal(actual.body, '{"TaskId":123}');
  assert.match(actual.headers.Authorization, /2020-09-13\/asr\/tc3_request/);
  const hash = (x: string) => createHash("sha256").update(x).digest("hex");
  const mac = (k: string | Buffer, v: string) =>
    createHmac("sha256", k).update(v).digest();
  const canonical =
    "POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:asr.tencentcloudapi.com\n\ncontent-type;host\n" +
    hash(actual.body);
  const signing = mac(
    mac(mac("TC3TEST_SECRET", "2020-09-13"), "asr"),
    "tc3_request",
  );
  const signature = createHmac("sha256", signing)
    .update(
      "TC3-HMAC-SHA256\n1600000000\n2020-09-13/asr/tc3_request\n" +
        hash(canonical),
    )
    .digest("hex");
  assert.ok(actual.headers.Authorization.endsWith(signature));
});
test("实时签名使用有序查询、PCM格式且只由后端生成", () => {
  const url = new URL(
    realtimeUrl(
      "TEST_APP",
      "TEST_ID",
      "TEST_SECRET",
      1600000000,
      "synthetic-voice",
    ),
  );
  assert.equal(url.protocol, "wss:");
  assert.equal(url.hostname, "asr.cloud.tencent.com");
  assert.equal(url.searchParams.get("voice_format"), "1");
  const signature = url.searchParams.get("signature");
  url.searchParams.delete("signature");
  const raw = url.host + url.pathname + "?" + url.search;
  const expected = createHmac("sha1", "TEST_SECRET")
    .update(raw.replace("??", "?"))
    .digest("base64");
  assert.equal(signature, expected);
  assert.equal(url.searchParams.has("secretkey"), false);
});
test("静音段返回完成但无文字时按空段返回，不判整单失败", async (t) => {
  const keys = [
    "EXTERNAL_CALLS_ENABLED",
    "TENCENT_SECRET_ID",
    "TENCENT_SECRET_KEY",
  ];
  const old = keys.map((k) => process.env[k]);
  t.after(() =>
    keys.forEach((k, i) => {
      if (old[i] === undefined) delete process.env[k];
      else process.env[k] = old[i];
    }),
  );
  process.env.EXTERNAL_CALLS_ENABLED = "true";
  process.env.TENCENT_SECRET_ID = "synthetic";
  process.env.TENCENT_SECRET_KEY = "synthetic";
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      if (headers["X-TC-Action"] === "CreateRecTask")
        return new Response(
          JSON.stringify({ Response: { Data: { TaskId: 456 } } }),
        );
      return new Response(
        JSON.stringify({
          Response: { Data: { Status: 2, Result: "", ResultDetail: [] } },
        }),
      );
    },
  );
  const asr = new TencentAsr();
  const result = await asr.transcribe(
    {
      id: "synthetic",
      owner: "synthetic",
      created: "",
      name: "synthetic.wav",
    },
    Buffer.alloc(16),
    async () => {},
  );
  assert.equal(result.text, "");
  assert.deepEqual(result.segments, []);
});
