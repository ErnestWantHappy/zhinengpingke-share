import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import mysql, { type Pool } from "mysql2/promise";

export const tables = [
  "users",
  "sessions",
  "teachers",
  "lessons",
  "files",
  "templates",
  "tasks",
  "reports",
  "revisions",
  "audits",
  "usage",
  "syncs",
] as const;
export type Table = (typeof tables)[number];
const sqlTable = (t: Table) => "`" + t + "`";
export type Row = {
  id: string;
  owner: string;
  created: string;
  [key: string]: any;
};
export type State = Record<Table, Row[]>;
export class Store {
  state = Object.fromEntries(tables.map((t) => [t, []])) as unknown as State;
  private sqlite?: DatabaseSync;
  private pool?: Pool;
  private queue: Promise<unknown> = Promise.resolve();
  private persisted = new Map<Table, Map<string, string>>();
  mode = "SQLite 本地隔离模式（MySQL未验收）";
  constructor(
    readonly dir: string,
    private url?: string,
  ) {}
  async init() {
    mkdirSync(this.dir, { recursive: true });
    if (this.url) {
      if (
        process.env.NODE_ENV === "production" &&
        process.env.MIGRATIONS_MANAGED !== "true"
      )
        throw new Error("生产MySQL必须先运行迁移并设置MIGRATIONS_MANAGED=true");
      if (!/\/teaching_review(?:_test)?(?:\?|$)/.test(this.url))
        throw new Error(
          "只允许独立 teaching_review / teaching_review_test 数据库",
        );
      this.pool = mysql.createPool(this.url);
      this.mode = "MySQL 独立数据库";
      for (const t of tables) {
        if (process.env.MIGRATIONS_MANAGED !== "true")
          await this.pool.query(
            `CREATE TABLE IF NOT EXISTS ${sqlTable(t)} (id VARCHAR(128) PRIMARY KEY, owner VARCHAR(128) NOT NULL, created VARCHAR(32) NOT NULL, body JSON NOT NULL, INDEX owner_created(owner,created)) CHARACTER SET utf8mb4`,
          );
        const [rows] = await this.pool.query(`SELECT body FROM ${sqlTable(t)}`);
        this.state[t] = (rows as any[]).map((r) =>
          typeof r.body === "string" ? JSON.parse(r.body) : r.body,
        );
      }
    } else {
      this.sqlite = new DatabaseSync(resolve(this.dir, "review.sqlite"));
      this.sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
      for (const t of tables) {
        this.sqlite.exec(
          `CREATE TABLE IF NOT EXISTS ${sqlTable(t)}(id TEXT PRIMARY KEY,owner TEXT NOT NULL,created TEXT NOT NULL,body TEXT NOT NULL); CREATE INDEX IF NOT EXISTS ${t}_owner ON ${t}(owner,created);`,
        );
        this.state[t] = this.sqlite
          .prepare(`SELECT body FROM ${sqlTable(t)}`)
          .all()
          .map((r) => JSON.parse(r.body as string));
      }
    }
    for (const t of tables)
      this.persisted.set(
        t,
        new Map(this.state[t].map((r) => [r.id, JSON.stringify(r)])),
      );
  }
  // 单进程串行事务使额度预占、幂等键与报告归档共同提交，失败恢复内存快照。
  async write<T>(fn: (s: State) => T | Promise<T>): Promise<T> {
    const job = this.queue.then(async () => {
      const previous = structuredClone(this.state);
      try {
        const result = await fn(this.state);
        const changes = tables.map((table) => {
          const old = this.persisted.get(table)!;
          const current = new Map<string, string>();
          const updates: { row: Row; body: string }[] = [];
          for (const row of this.state[table]) {
            if (current.has(row.id)) throw new Error(`表${table}存在重复id`);
            const body = JSON.stringify(row);
            current.set(row.id, body);
            if (old.get(row.id) !== body) updates.push({ row, body });
          }
          return {
            table,
            current,
            updates,
            removed: [...old.keys()].filter((id) => !current.has(id)),
          };
        });
        if (!changes.some((c) => c.updates.length || c.removed.length))
          return result;
        if (this.pool) {
          const c = await this.pool.getConnection();
          try {
            await c.beginTransaction();
            for (const { table, updates, removed } of changes) {
              for (const id of removed)
                await c.query(`DELETE FROM ${sqlTable(table)} WHERE id=?`, [
                  id,
                ]);
              for (const { row: r, body } of updates)
                await c.query(
                  `INSERT INTO ${sqlTable(table)}(id,owner,created,body) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE owner=VALUES(owner),created=VALUES(created),body=VALUES(body)`,
                  [r.id, r.owner, r.created, body],
                );
            }
            await c.commit();
          } catch (e) {
            await c.rollback();
            throw e;
          } finally {
            c.release();
          }
        } else {
          this.sqlite!.exec("BEGIN IMMEDIATE");
          try {
            for (const { table, updates, removed } of changes) {
              if (!updates.length && !removed.length) continue;
              const remove = this.sqlite!.prepare(
                `DELETE FROM ${sqlTable(table)} WHERE id=?`,
              );
              for (const id of removed) remove.run(id);
              const insert = this.sqlite!.prepare(
                `INSERT INTO ${sqlTable(table)} VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,created=excluded.created,body=excluded.body`,
              );
              for (const { row: r, body } of updates)
                insert.run(r.id, r.owner, r.created, body);
            }
            this.sqlite!.exec("COMMIT");
          } catch (e) {
            this.sqlite!.exec("ROLLBACK");
            throw e;
          }
        }
        for (const c of changes) this.persisted.set(c.table, c.current);
        return result;
      } catch (e) {
        this.state = previous;
        throw e;
      }
    });
    this.queue = job.catch(() => {});
    return job;
  }
  async close() {
    await this.queue;
    this.sqlite?.close();
    await this.pool?.end();
  }
}
