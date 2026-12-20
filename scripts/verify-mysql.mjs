import assert from "node:assert/strict";
import { URL } from "node:url";
import { Store } from "../apps/api/dist/store.js";
import { row } from "../apps/api/dist/domain.js";

const url = process.env.DATABASE_URL || "";
assert.equal(
  new URL(url).pathname,
  "/teaching_review_test",
  "只允许独立测试库",
);
process.env.MIGRATIONS_MANAGED = "true";
let store = new Store(
  process.env.DATA_DIR || "/tmp/teaching-review-mysql-check",
  url,
);
await store.init();
const owner = `mysql-verification-${Date.now()}`;
const a = row(owner, { value: 0 }),
  b = row(owner, { value: 1 });
try {
  await store.write((s) => s.lessons.push(a, b));
  await Promise.all(
    Array.from({ length: 20 }, () =>
      store.write((s) => {
        s.lessons.find((r) => r.id === a.id).value++;
      }),
    ),
  );
  await assert.rejects(
    store.write((s) => {
      s.lessons.find((r) => r.id === a.id).value = 999;
      s.users.push({ id: owner, owner: null, created: "" });
    }),
  );
  assert.equal(store.state.lessons.find((r) => r.id === a.id).value, 20);
  await store.write((s) => {
    s.lessons = s.lessons.filter((r) => r.id !== b.id);
  });
  await store.close();
  store = new Store(
    process.env.DATA_DIR || "/tmp/teaching-review-mysql-check",
    url,
  );
  await store.init();
  assert.equal(store.state.lessons.find((r) => r.id === a.id).value, 20);
  assert.ok(!store.state.lessons.some((r) => r.id === b.id));
  console.log(
    "MySQL：20路串行写入、按行删除、事务失败回滚、重启持久化通过；应用账号无需DDL权限",
  );
} finally {
  await store.close();
}
