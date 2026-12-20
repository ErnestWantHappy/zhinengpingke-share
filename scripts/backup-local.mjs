import { DatabaseSync, backup } from "node:sqlite";
import { resolve, join } from "node:path";
import { mkdir, cp, writeFile, readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
const root = resolve(".");
const source = resolve(process.argv[2] || ".data");
const destination = resolve(
  process.argv[3] ||
    `.backups/${new Date().toISOString().replace(/[:.]/g, "-")}`,
);
if (!source.startsWith(root + "/") && !source.startsWith(root + "\\"))
  throw new Error("仅允许备份本项目内的隔离数据目录");
if (
  destination === source ||
  destination.startsWith(source + "/") ||
  destination.startsWith(source + "\\")
)
  throw new Error("备份目录不能位于数据目录内部");
await mkdir(destination, { recursive: true });
const db = new DatabaseSync(join(source, "review.sqlite"), { readOnly: true });
await backup(db, join(destination, "review.sqlite"));
db.close();
for (const sub of ["files", "chunks"])
  try {
    await cp(join(source, sub), join(destination, sub), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
async function hashes(directory, base = "") {
  const items = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const rel = join(base, entry.name);
    if (entry.isDirectory())
      items.push(...(await hashes(join(directory, entry.name), rel)));
    else
      items.push({
        path: rel,
        sha256: createHash("sha256")
          .update(await readFile(join(directory, entry.name)))
          .digest("hex"),
      });
  }
  return items;
}
await writeFile(
  join(destination, "manifest.json"),
  JSON.stringify(
    {
      created: new Date().toISOString(),
      note: "数据库为一致性快照；生产完整备份须停写后拷贝文件并复核清单",
      files: await hashes(destination),
    },
    null,
    2,
  ),
);
console.log(
  `本地备份完成：${destination}。恢复演练请使用 restore-local.mjs 到全新空目录。`,
);
