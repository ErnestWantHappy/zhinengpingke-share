import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile, readFile, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Store } from "../dist/store.js";
import { digest, row } from "../dist/domain.js";
test("备份回读与离线物理清理：无清单拒绝、损坏副本拒绝、通过后仅清理批准的90天音频", async () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const suffix = randomUUID();
  const directory = resolve(root, ".data", `purge-test-${suffix}`);
  const backup = resolve(root, ".backups", `purge-test-${suffix}`);
  const store = new Store(directory);
  await store.init();
  const bytes = Buffer.from("synthetic archived audio for lifecycle test");
  const audio = row("synthetic-user", {
    kind: "audio",
    name: "synthetic.wav",
    storage: "files/synthetic.wav",
    hash: digest(bytes),
    size: bytes.length,
    created: new Date(Date.now() - 91 * 86400000).toISOString(),
    deleted: true,
    backupVerified: true,
    backupReference: "synthetic-test-backup",
  });
  await mkdir(join(directory, "files"), { recursive: true });
  await writeFile(join(directory, audio.storage), bytes);
  await store.write((s) => {
    s.files.push(audio);
    s.reports.push(row(audio.owner, { title: "合成报告长期保留" }));
  });
  await store.close();
  const run = (script: string, args: string[]) =>
    spawnSync(process.execPath, [resolve(root, "scripts", script), ...args], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    });
  try {
    assert.equal(run("purge-audio.mjs", [directory]).status, 0);
    assert.notEqual(
      run("purge-audio.mjs", [
        directory,
        join(backup, "missing.json"),
        "--apply",
      ]).status,
      0,
    );
    assert.deepEqual(await readFile(join(directory, audio.storage)), bytes);
    assert.equal(run("backup-local.mjs", [directory, backup]).status, 0);
    await writeFile(join(directory, audio.storage), "corrupted");
    assert.notEqual(
      run("purge-audio.mjs", [
        directory,
        join(backup, "manifest.json"),
        "--apply",
      ]).status,
      0,
    );
    await writeFile(join(directory, audio.storage), bytes);
    const purged = run("purge-audio.mjs", [
      directory,
      join(backup, "manifest.json"),
      "--apply",
    ]);
    assert.equal(purged.status, 0, purged.stderr);
    await assert.rejects(() => stat(join(directory, audio.storage)));
    const reopened = new Store(directory);
    await reopened.init();
    assert.equal(reopened.state.reports.length, 1);
    assert.equal(reopened.state.files[0].purged, true);
    assert.ok(
      reopened.state.audits.some((a) => a.action === "retention.physicalPurge"),
    );
    await reopened.close();
    assert.deepEqual(await readFile(join(backup, audio.storage)), bytes);
  } finally {
    for (const target of [directory, backup]) {
      assert.ok(
        target.startsWith(resolve(root, ".data") + "\\") ||
          target.startsWith(resolve(root, ".backups") + "\\") ||
          target.startsWith(resolve(root, ".data") + "/") ||
          target.startsWith(resolve(root, ".backups") + "/"),
      );
      await rm(target, { recursive: true, force: true });
    }
  }
});
