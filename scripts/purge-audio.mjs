import { DatabaseSync } from "node:sqlite";
import { resolve, join, dirname } from "node:path";
import { readFile, unlink, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
const root = resolve("."),
  directory = resolve(process.argv[2] || ".data");
const manifestPath = process.argv[3] ? resolve(process.argv[3]) : "";
const apply = process.argv.includes("--apply");
const inside = (base, path) =>
  path.startsWith(base + "/") || path.startsWith(base + "\\");
if (!inside(root, directory))
  throw new Error("只允许本项目内的隔离本地数据目录，不支持对生产MySQL执行");
try {
  const pid = Number(await readFile(join(directory, "server.lock"), "utf8"));
  if (pid > 0)
    try {
      process.kill(pid, 0);
      throw new Error("服务仍在运行，请先停写并备份");
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const db = new DatabaseSync(join(directory, "review.sqlite"));
const files = db
  .prepare("SELECT body FROM files")
  .all()
  .map((r) => JSON.parse(r.body));
const candidates = files.filter(
  (f) =>
    f.kind === "audio" &&
    f.deleted &&
    f.backupVerified &&
    !f.purged &&
    Date.now() - Date.parse(f.created) >= 90 * 86400000,
);
console.log(`已明确批准清理且满90天的录音：${candidates.length}；默认仅审核。`);
if (!apply) {
  for (const f of candidates) console.log(`${f.id} ${f.name} ${f.size}字节`);
  db.close();
  process.exit(0);
}
if (!manifestPath)
  throw new Error(
    "物理清理须提供独立备份manifest.json，不能仅凭文字备份编号删除",
  );
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const backupDirectory = dirname(manifestPath);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
for (const audio of candidates) {
  const sources = [
    audio,
    ...files.filter(
      (f) =>
        f.kind === "chunk" &&
        f.owner === audio.owner &&
        f.session === audio.session &&
        audio.session &&
        !f.purged,
    ),
  ];
  for (const file of sources) {
    const path = resolve(directory, file.storage);
    if (!inside(directory, path)) throw new Error("源文件路径超出私有目录");
    const backup = manifest.files.find(
      (x) =>
        x.path.replaceAll("\\", "/") === file.storage.replaceAll("\\", "/"),
    );
    if (!backup || backup.sha256 !== file.hash)
      throw new Error(`备份清单缺少正确摘要：${file.id}`);
    const backupPath = resolve(backupDirectory, backup.path);
    if (
      !inside(backupDirectory, backupPath) ||
      hash(await readFile(backupPath)) !== file.hash
    )
      throw new Error(`备份回读校验失败：${file.id}`);
    try {
      if (
        (await stat(path)).isFile() &&
        hash(await readFile(path)) !== file.hash
      )
        throw new Error(`待清理文件摘要不一致：${file.id}`);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  for (const file of sources) {
    const path = resolve(directory, file.storage);
    try {
      await unlink(path);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    file.purged = true;
    file.deleted = true;
    file.purgedAt = new Date().toISOString();
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const update = db.prepare("UPDATE files SET body=? WHERE id=?");
    for (const file of sources) update.run(JSON.stringify(file), file.id);
    const audit = {
      id: randomUUID(),
      owner: audio.owner,
      created: new Date().toISOString(),
      action: "retention.physicalPurge",
      target: audio.id,
      details: {
        actor: "offline-maintenance",
        files: sources.length,
        manifest: manifestPath,
        backupVerified: true,
      },
    };
    db.prepare("INSERT INTO audits VALUES(?,?,?,?)").run(
      audit.id,
      audit.owner,
      audit.created,
      JSON.stringify(audit),
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  console.log(
    `已核验独立备份并物理清理：${audio.id}（${sources.length}份本地文件）。`,
  );
}
db.close();
