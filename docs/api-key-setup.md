# 外部服务凭证填写说明

核对日期：2026-10-17。运行本地账号、课堂档案、上传校对等功能不需要申请 API Key；真实语音转写与 AI 评课分别需要以下两类凭证。

| 用途 | 申请入口 | 根目录 `.env` 对应字段 |
| --- | --- | --- |
| 腾讯云语音识别 | [开通 ASR](https://console.cloud.tencent.com/asr)，然后在 [API 密钥管理](https://console.cloud.tencent.com/cam/capi) 获取凭证 | `TENCENT_SECRET_ID`、`TENCENT_SECRET_KEY`、`TENCENT_APP_ID` |
| AI 评课模型，选择一家即可 | 例如 [DeepSeek API Key](https://platform.deepseek.com/api_keys)；已有兼容 Chat Completions 的模型服务也可复用 | `LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL` |

首次使用先复制 `.env.example` 为 `.env` 再填写；已有 `.env` 时保留其他配置，不要用示例文件覆盖本机密钥。密钥不要填到 Vue 前端或发送到聊天。

```dotenv
TENCENT_SECRET_ID=你的SecretId
TENCENT_SECRET_KEY=你的SecretKey
TENCENT_APP_ID=你的腾讯云AppID

# 以下示例选择 DeepSeek；其他服务需按其控制台修改地址和模型名。
LLM_BASE_URL=https://api.deepseek.com
LLM_API_KEY=你的APIKey
LLM_MODEL=deepseek-chat
```

`LLM_BASE_URL` 不填写 `/chat/completions`，后台会自动拼接。模型名以服务商控制台可用模型为准，可参考 [DeepSeek 官方文档](https://api-docs.deepseek.com/quick/_start/pricing/)。

实际准备外部调用、已取得单位资料外传许可时，将 `.env` 的 `EXTERNAL_CALLS_ENABLED` 改为 `true`，然后重启 `npm run dev`。课堂页面仍需确认对应课堂的授权。未准备调用时保持 `false`；填入凭证本身不表示真实转写或评课已经通过验收。服务开通、额度及可能的费用由账号持有人在官网确认，本项目不会自动购买。

腾讯云凭证需求依据：[官方实时语音接口说明](https://cloud.tencent.com/document/api/1093/48982)、[服务开通说明](https://cloud.tencent.com/document/product/1093/54362)。

IMA 扫码绑定目前仍缺少经过验证的第三方授权接入条件，没有可直接填写的 IMA Key 配置项。普通模型 Key 或腾讯云 SecretKey 不能替代 IMA 用户授权；需另行核实官方准入与授权流程，不能承诺填 Key 即可绑定。

`CREDENTIAL_ENCRYPTION_KEY` 为本机生成的凭证加密密钥，无需网上申请，也不要随意更换；数据库连接和 `FFMPEG_PATH` 也不是 API Key。
