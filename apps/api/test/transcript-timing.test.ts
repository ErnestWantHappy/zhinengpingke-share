import { test } from "node:test";
import assert from "node:assert/strict";
import { readTranscriptTiming, remapSegments } from "../../web/src/transcript-timing.ts";

test("损坏的本机录音定位草稿回退到服务器，不丢校对正文或输出技术报错", () => {
  const original = [{ start: 0, end: 3, text: "请解释编码。" }];
  for (const raw of ["损坏的草稿", "{}", '[{"start":-1,"end":3,"text":"错误"}]']) {
    const decoded = readTranscriptTiming(raw, original);
    assert.equal(decoded.recovered, true);
    assert.deepEqual(decoded.segments, original);
    assert.notEqual(decoded.segments, original);
    const mapped = remapSegments(decoded.segments, "请解释编码！");
    assert.deepEqual(mapped.kept, [{ start: 0, end: 3, text: "请解释编码！" }]);
    assert.equal(mapped.dropped.length, 0);
  }
  assert.throws(() => readTranscriptTiming("损坏草稿", null), error => error instanceof Error && error.message.includes("校对文字仍保留") && !/JSON|ASR/.test(error.message));
});

test("校对保留顺序和可匹配的录音位置，无法匹配的内容显式交由用户决定", () => {
  const segments = [{ start: 1, end: 2, text: "请解释编码。" }, { start: 3, end: 4, text: "比较两种方案。" }];
  assert.equal(readTranscriptTiming(JSON.stringify(segments), []).recovered, false);
  const mapped = remapSegments(segments, "请解释编码！这段是新增的课堂说明。");
  assert.equal(mapped.kept.length, 1);
  assert.equal(mapped.kept[0].start, 1);
  assert.deepEqual(mapped.dropped, ["比较两种方案。"]);
});
