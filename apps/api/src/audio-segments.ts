import { readFile, writeFile, mkdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fail } from "./domain.js";

export async function audioDuration(source: string): Promise<number> {
  if (!process.env.FFMPEG_PATH) fail(503, "请先配置音频转码器以核验时长");
  let output = "";
  try {
    const result = await promisify(execFile)(
      process.env.FFMPEG_PATH!,
      [
        "-hide_banner",
        "-nostdin",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        source,
      ],
      { timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
    output = result.stderr;
  } catch (e) {
    output = String((e as { stderr?: string }).stderr || "");
  }
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(output);
  if (!match) fail(422, "无法核验录音时长，请转换为 MP3、M4A 或 WAV 后重试");
  const duration =
    Number(match![1]) * 3600 + Number(match![2]) * 60 + Number(match![3]);
  if (!(duration > 0) || duration > 7200)
    fail(422, "录音时长须大于零且不能超过两小时");
  return duration;
}

export async function checkAudioTranscoder() {
  const executable = process.env.FFMPEG_PATH;
  if (!executable)
    return {
      available: false,
      message: "未配置FFMPEG_PATH，浏览器录音转码不可用",
    };
  try {
    const run = promisify(execFile);
    const options = {
      timeout: 5000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    };
    const { stdout: decoders } = await run(
      executable,
      ["-hide_banner", "-decoders"],
      options,
    );
    const { stdout: encoders } = await run(
      executable,
      ["-hide_banner", "-encoders"],
      options,
    );
    const has = (output: string, name: string) =>
      new RegExp(`^\\s*A\\S*\\s+${name}\\s`, "m").test(output);
    if (
      !has(decoders, "aac") ||
      !(has(decoders, "opus") || has(decoders, "libopus")) ||
      !has(decoders, "pcm_s16le") ||
      !has(encoders, "pcm_s16le")
    )
      return {
        available: false,
        message: "FFmpeg缺少AAC、Opus或PCM音频编解码能力",
      };
    return { available: true, message: "音频转码器就绪（AAC、Opus、PCM）" };
  } catch {
    // 不返回子进程原始错误，避免健康接口泄露本机路径。
    return {
      available: false,
      message: "FFmpeg无法执行或自检超时，请检查路径后重启服务",
    };
  }
}

export function pcmWav(data: Buffer, sampleRate = 16000) {
  const h = Buffer.alloc(44);
  h.write("RIFF");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
function wavData(bytes: Buffer) {
  if (
    bytes.subarray(0, 4).toString() !== "RIFF" ||
    bytes.subarray(8, 12).toString() !== "WAVE"
  )
    fail(422, "未取得有效WAV音频");
  let offset = 12,
    rate = 0,
    channels = 0,
    bits = 0,
    format = 0,
    data: Buffer | undefined;
  while (offset + 8 <= bytes.length) {
    const tag = bytes.subarray(offset, offset + 4).toString(),
      length = bytes.readUInt32LE(offset + 4),
      start = offset + 8;
    if (start + length > bytes.length) fail(422, "WAV数据不完整");
    if (tag === "fmt " && length >= 16) {
      format = bytes.readUInt16LE(start);
      channels = bytes.readUInt16LE(start + 2);
      rate = bytes.readUInt32LE(start + 4);
      bits = bytes.readUInt16LE(start + 14);
    }
    if (tag === "data") data = bytes.subarray(start, start + length);
    offset = start + length + (length % 2);
  }
  if (
    format !== 1 ||
    channels !== 1 ||
    bits !== 16 ||
    ![8000, 16000].includes(rate) ||
    !data ||
    !data.length
  )
    fail(
      503,
      "当前WAV须为8k/16k单声道16位PCM；其他格式请配置经过验证的完整FFmpeg转码器",
    );
  return { rate, data: data! };
}
async function convert(source: string, destination: string) {
  const executable = process.env.FFMPEG_PATH;
  if (!executable)
    fail(
      503,
      "缺少完整FFmpeg音频构建，webm/长压缩音频转码待配置；原始录音保持保存",
    );
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      executable!,
      [
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        source,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-y",
        destination,
      ],
      { stdio: "ignore", windowsHide: true },
    );
    let capped = false;
    const monitor = setInterval(() => {
      void stat(destination)
        .then((s) => {
          if (s.size > 128 * 1024 ** 2) {
            capped = true;
            child.kill();
          }
        })
        .catch(() => {});
    }, 250);
    const timeout = setTimeout(() => {
      capped = true;
      child.kill();
    }, 60000);
    child.on("error", () => {
      clearTimeout(timeout);
      clearInterval(monitor);
      reject(new Error("无法启动FFmpeg音频转码器"));
    });
    child.on("exit", (code) => {
      clearTimeout(timeout);
      clearInterval(monitor);
      if (code === 0 && !capped) resolve();
      else reject(new Error("音频转码失败、超时或超出128MB限制；原始文件保留"));
    });
  });
}
export async function prepareAudio(
  source: string,
  name: string,
  directory: string,
) {
  await mkdir(directory, { recursive: true });
  let bytes: Buffer;
  let converted: string | undefined;
  if (/\.wav$/i.test(name)) {
    bytes = await readFile(source);
    try {
      wavData(bytes);
    } catch (error) {
      if (!process.env.FFMPEG_PATH) throw error;
      converted = join(directory, "converted.wav");
      await convert(source, converted);
      bytes = await readFile(converted);
    }
  } else {
    converted = join(directory, "converted.wav");
    await convert(source, converted);
    bytes = await readFile(converted);
  }
  try {
    const { rate, data } = wavData(bytes);
    const samplesPerPart = rate * 120;
    const parts: {
      path: string;
      start: number;
      duration: number;
      name: string;
      sampleRate: number;
    }[] = [];
    for (
      let begin = 0, index = 0;
      begin < data.length;
      begin += samplesPerPart * 2, index++
    ) {
      const end = Math.min(data.length, begin + samplesPerPart * 2);
      const path = join(directory, `${index.toString().padStart(4, "0")}.wav`);
      await writeFile(path, pcmWav(data.subarray(begin, end), rate));
      parts.push({
        path,
        start: begin / (rate * 2),
        duration: (end - begin) / (rate * 2),
        name: `part-${index}.wav`,
        sampleRate: rate,
      });
    }
    return parts;
  } finally {
    if (converted) await unlink(converted).catch(() => {});
  }
}

export async function mergeAudioFiles(sources: string[], directory: string) {
  await mkdir(directory, { recursive: true });
  const buffers: Buffer[] = [];
  let total = 0;
  for (const [index, source] of sources.entries()) {
    const destination = join(directory, `${index}.wav`);
    await convert(source, destination);
    const { data } = wavData(await readFile(destination));
    total += data.length;
    if (total > 100 * 1024 ** 2 - 44)
      fail(422, "合并录音超过100MB，请减少所选录音");
    buffers.push(data);
  }
  return pcmWav(Buffer.concat(buffers));
}
