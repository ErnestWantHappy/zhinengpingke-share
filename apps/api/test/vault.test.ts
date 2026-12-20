import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../dist/store.js";
import { row } from "../dist/domain.js";
import { CredentialVault } from "../dist/credential-vault.js";
test("Token加密保管：随机IV、归属AAD、错误密钥拒绝与撤销（仅合成Token）", async () => {
  const directory = await mkdtemp(join(tmpdir(), "teaching-vault-test-"));
  const store = new Store(directory);
  await store.init();
  const a = row("system", { active: true }),
    b = row("system", { active: true });
  await store.write((s) => s.users.push(a, b));
  try {
    const key = randomBytes(32).toString("base64"),
      vault = new CredentialVault(store, key);
    await vault.put(a.id, "ima", {
      accessToken: "SYNTHETIC_TOKEN_ONLY",
      scope: ["test"],
    });
    assert.equal(vault.get(a.id, "ima").accessToken, "SYNTHETIC_TOKEN_ONLY");
    assert.equal(vault.get(b.id, "ima"), null);
    const first = structuredClone(store.state.users[0].credentials.ima);
    assert.equal(JSON.stringify(first).includes("SYNTHETIC_TOKEN_ONLY"), false);
    await vault.put(a.id, "ima", { accessToken: "SYNTHETIC_TOKEN_ONLY" });
    assert.notEqual(store.state.users[0].credentials.ima.iv, first.iv);
    assert.throws(() =>
      new CredentialVault(store, randomBytes(32).toString("base64")).get(
        a.id,
        "ima",
      ),
    );
    await store.write((s) => {
      s.users[1].credentials = { ima: first };
    });
    assert.throws(() => vault.get(b.id, "ima"));
    await vault.revoke(a.id, "ima");
    assert.equal(vault.get(a.id, "ima"), null);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
