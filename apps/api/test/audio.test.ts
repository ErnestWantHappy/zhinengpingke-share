import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepareAudio,
  pcmWav,
  checkAudioTranscoder,
} from "../dist/audio-segments.js";
test("转码器未配置或无效时明确报告不可用，且不泄露路径", async () => {
  const previous = process.env.FFMPEG_PATH;
  try {
    delete process.env.FFMPEG_PATH;
    assert.equal((await checkAudioTranscoder()).available, false);
    process.env.FFMPEG_PATH = "missing-private-transcoder-path";
    const result = await checkAudioTranscoder();
    assert.equal(result.available, false);
    assert.ok(!result.message.includes(process.env.FFMPEG_PATH));
  } finally {
    if (previous === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = previous;
  }
});
test("40分钟合成PCM WAV按样本切为20段，保留总时长且单段低于腾讯5MB直传上限", async () => {
  const directory = await mkdtemp(join(tmpdir(), "teaching-audio-test-"));
  try {
    const source = join(directory, "synthetic-40min.wav");
    await writeFile(source, pcmWav(Buffer.alloc(16000 * 2 * 40 * 60)));
    const parts = await prepareAudio(
      source,
      "synthetic-40min.wav",
      join(directory, "parts"),
    );
    assert.equal(parts.length, 20);
    assert.equal(
      parts.reduce((n, p) => n + p.duration, 0),
      2400,
    );
    for (let i = 0; i < parts.length; i++) {
      assert.equal(parts[i].start, i * 120);
      assert.ok((await stat(parts[i].path)).size < 5 * 1024 ** 2);
    }
    assert.ok((await stat(source)).size > 70 * 1024 ** 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
