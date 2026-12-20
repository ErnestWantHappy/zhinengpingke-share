import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../dist/store.js";
import { row } from "../dist/domain.js";

test("差量存储仅更新变化行，插入删除、SQL失败回滚与20路串行写入可恢复", async () => {
  const dir = await mkdtemp(join(tmpdir(), "review-delta-"));
  let store = new Store(dir);
  await store.init();
  const sql = new DatabaseSync(join(dir, "review.sqlite"));
  try {
    const a = row("owner", { value: 0 }),
      b = row("owner", { value: 2 });
    await store.write((s) => {
      s.lessons.push(a, b);
    });
    sql.exec(
      `CREATE TABLE touches(id TEXT); CREATE TRIGGER touch_update AFTER UPDATE ON lessons BEGIN INSERT INTO touches VALUES(new.id); END; CREATE TRIGGER touch_delete AFTER DELETE ON lessons BEGIN INSERT INTO touches VALUES(old.id); END;`,
    );
    await store.write((s) => {
      s.lessons[0].value++;
    });
    assert.deepEqual(
      sql
        .prepare("SELECT id FROM touches")
        .all()
        .map((r) => r.id),
      [a.id],
    );
    await assert.rejects(
      store.write((s) => {
        s.lessons[0].value = 100;
        s.users.push({ id: "invalid", owner: null, created: "" } as any);
      }),
    );
    assert.equal(store.state.lessons[0].value, 1);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM touches").get()!.n, 1);
    await Promise.all(
      Array.from({ length: 20 }, () =>
        store.write((s) => {
          s.lessons[0].value++;
        }),
      ),
    );
    await store.write((s) => {
      s.lessons = s.lessons.filter((r) => r.id !== b.id);
    });
    await store.close();
    store = new Store(dir);
    await store.init();
    assert.equal(store.state.lessons.length, 1);
    assert.equal(store.state.lessons[0].value, 21);
  } finally {
    sql.close();
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
