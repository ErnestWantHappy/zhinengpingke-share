import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractDocument, checkDocxExpansion } from "../dist/parse-document.js";
test("真实DOCX/PDF合成文件在限资源子进程中解析（不代表真实课堂）", async () => {
  for (const ext of [".docx", ".pdf"]) {
    const bytes = await readFile(
      new URL(`./fixtures/synthetic${ext}`, import.meta.url),
    );
    const text = await extractDocument(ext, bytes);
    assert.match(text, /Synthetic lesson transcript/);
  }
});
test("DOCX超大解压声明与无效中央目录被拒绝", () => {
  assert.throws(() => checkDocxExpansion(Buffer.from("PK invalid")));
  const bytes = Buffer.alloc(64);
  bytes.writeUInt32LE(0x02014b50, 0);
  bytes.writeUInt32LE(100 * 1024 ** 2, 24);
  assert.throws(() => checkDocxExpansion(bytes));
});
