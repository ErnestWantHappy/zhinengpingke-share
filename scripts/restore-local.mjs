import { resolve, join } from "node:path";
import { readFile, mkdir, cp, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const source = resolve(process.argv[2] || "");
const destination = resolve(process.argv[3] || ".data-restore-drill");
const root = resolve(".");
if (!process.argv[2]) throw new Error("请传入备份目录");
if (!(
  destination.startsWith(root + "/") || destination.startsWith(root + "\\")
))
  throw new Error("恢复目标须位于本项目内");
try {
  await stat(destination);
  throw new Error("恢复目标已存在，拒绝覆盖");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const manifest = JSON.parse(
  await readFile(join(source, "manifest.json"), "utf8"),
);
for (const f of manifest.files) {
  const path = resolve(source, f.path);
  if (!path.startsWith(source + "/") && !path.startsWith(source + "\\"))
    throw new Error("备份清单路径非法");
  const hash = createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
  if (hash !== f.sha256) throw new Error(`备份摘要失败：${f.path}`);
}
await mkdir(destination, { recursive: false });
await cp(source, destination, {
  recursive: true,
  errorOnExist: true,
  force: false,
});
const db = new DatabaseSync(join(destination, "review.sqlite"), {
  readOnly: true,
});
const result = db.prepare("PRAGMA integrity_check").get();
if (result.integrity_check !== "ok")
  throw new Error("恢复数据库完整性检查失败");
const reports = db.prepare("SELECT COUNT(*) as count FROM reports").get();
db.close();
console.log(
  `恢复演练通过：${destination}；报告数：${reports.count}；未覆盖原目录。`,
);
