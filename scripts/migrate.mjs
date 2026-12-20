import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import mysql from "mysql2/promise";
import { URL } from "node:url";

// 独立库白名单与数据库锁防止误连既有业务库、并发迁移。
const url = new URL(process.env.DATABASE_URL || "mysql://invalid/invalid");
if (!/^\/teaching_review(?:_test)?$/.test(url.pathname))
  throw new Error("迁移只允许独立teaching_review或teaching_review_test库");
const connection = await mysql.createConnection(url.toString());
const lock = `teaching-review-migrate:${url.pathname.slice(1)}`;
try {
  const [result] = await connection.query(
    "SELECT GET_LOCK(?, 10) AS acquired",
    [lock],
  );
  if (result[0].acquired !== 1) throw new Error("迁移锁被占用");
  await connection.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations(version VARCHAR(128) PRIMARY KEY, checksum CHAR(64) NOT NULL, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
  );
  const directory = new URL("../deploy/migrations/", import.meta.url);
  for (const version of (await readdir(directory))
    .filter((f) => /^\d+.*\.sql$/.test(f))
    .sort()) {
    const sql = await readFile(new URL(version, directory), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const [existing] = await connection.query(
      "SELECT checksum FROM schema_migrations WHERE version=?",
      [version],
    );
    if (existing.length) {
      if (existing[0].checksum !== checksum)
        throw new Error(`已应用迁移${version}被修改`);
      continue;
    }
    // MySQL DDL会隐式提交；只执行幂等增量脚本，失败不伪称事务回滚。
    for (const statement of sql
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await connection.query(statement);
    await connection.query(
      "INSERT INTO schema_migrations(version,checksum) VALUES(?,?)",
      [version, checksum],
    );
    console.log(`迁移完成：${version}`);
  }
  console.log("独立库迁移校验完成");
} finally {
  await connection.query("SELECT RELEASE_LOCK(?)", [lock]).catch(() => {});
  await connection.end();
}
