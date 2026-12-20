import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { audit, fail } from "./domain.js";
import type { Store } from "./store.js";

// 官方授权适配器取得Token后使用此保管箱；当前IMA阻塞，不创建或伪造任何Token。
export class CredentialVault {
  constructor(
    private store: Store,
    private encodedKey = process.env.CREDENTIAL_ENCRYPTION_KEY || "",
  ) {}
  private key() {
    const key = Buffer.from(this.encodedKey, "base64");
    if (key.length !== 32)
      fail(503, "授权凭证加密密钥未配置（须32字节Base64）");
    return key;
  }
  async put(userId: string, provider: string, value: Record<string, unknown>) {
    if (!/^[a-z]{2,30}$/.test(provider)) fail(422, "凭证供应商标识无效");
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key(), iv);
    cipher.setAAD(Buffer.from(`${userId}:${provider}:v1`));
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(value), "utf8"),
      cipher.final(),
    ]);
    const envelope = {
      version: 1,
      iv: iv.toString("base64"),
      data: encrypted.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
    };
    await this.store.write((s) => {
      const user =
        s.users.find((u) => u.id === userId && u.active) ??
        fail(403, "凭证所属账号不可用");
      user.credentials = { ...user.credentials, [provider]: envelope };
      audit(s, user, "credential.store", provider);
    });
  }
  get(userId: string, provider: string) {
    const user =
      this.store.state.users.find((u) => u.id === userId && u.active) ??
      fail(403, "凭证所属账号不可用");
    const e = user.credentials?.[provider];
    if (!e) return null;
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.key(),
        Buffer.from(e.iv, "base64"),
      );
      decipher.setAAD(Buffer.from(`${userId}:${provider}:v1`));
      decipher.setAuthTag(Buffer.from(e.tag, "base64"));
      return JSON.parse(
        Buffer.concat([
          decipher.update(Buffer.from(e.data, "base64")),
          decipher.final(),
        ]).toString("utf8"),
      );
    } catch {
      return fail(503, "授权凭证解密/归属校验失败，请重新授权");
    }
  }
  async revoke(userId: string, provider: string) {
    await this.store.write((s) => {
      const user =
        s.users.find((u) => u.id === userId) ?? fail(404, "账号不存在");
      if (user.credentials) delete user.credentials[provider];
      audit(s, user, "credential.revoke", provider);
    });
  }
}
