import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkAudioTranscoder,
  prepareAudio,
} from "../apps/api/dist/audio-segments.js";

// 使用合成音调验证真实编解码链路，不上传音频、不调用云服务。
const status = await checkAudioTranscoder();
assert.equal(status.available, true, status.message);
const directory = await mkdtemp(join(tmpdir(), "review-transcoder-"));
const run = promisify(execFile);
for (const [extension, codec] of [
  ["webm", "libopus"],
  ["m4a", "aac"],
]) {
  const source = join(directory, `synthetic.${extension}`);
  await run(
    process.env.FFMPEG_PATH,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-t",
      "180",
      "-c:a",
      codec,
      source,
    ],
    { timeout: 60000, windowsHide: true },
  );
  const parts = await prepareAudio(
    source,
    `synthetic.${extension}`,
    join(directory, extension),
  );
  assert.equal(parts.length, 2);
  assert.deepEqual(
    parts.map((part) => part.start),
    [0, 120],
  );
  assert.ok(
    Math.abs(parts.reduce((sum, part) => sum + part.duration, 0) - 180) < 0.1,
  );
  assert.ok(parts.every((part) => part.sampleRate === 16000));
  console.log(`${extension}：真实转码通过，2段，偏移0/120秒，总时长约180秒`);
}
console.log(`合成样本保留于：${directory}`);
