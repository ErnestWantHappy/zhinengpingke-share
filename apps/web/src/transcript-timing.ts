export type TranscriptSegment = { start: number; end: number; text: string };
const validSegments = (value: unknown): value is TranscriptSegment[] =>
  Array.isArray(value) &&
  value.every(
    (segment) =>
      segment &&
      Number.isFinite(segment.start) &&
      Number.isFinite(segment.end) &&
      segment.start >= 0 &&
      segment.end >= segment.start &&
      typeof segment.text === "string" &&
      segment.text.length > 0,
  );

export function readTranscriptTiming(raw: string, fallback: unknown) {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (validSegments(parsed)) return { segments: parsed, recovered: false };
  } catch {
    /* 本机定位草稿损坏时优先使用服务器上已保存的定位信息。 */
  }
  if (validSegments(fallback))
    return {
      segments: fallback.map((segment) => ({ ...segment })),
      recovered: true,
    };
  throw new Error(
    "暂时无法读取课堂录音的定位信息。校对文字仍保留，请先保存文字副本，再重新打开课堂尝试保存。",
  );
}

const normalize = (s: string) => {
  const chars: string[] = [];
  const index: number[] = [];
  let n = 0;
  for (const ch of s) {
    if (/[\s\p{P}\p{S}]/u.test(ch)) {
      n += ch.length;
      continue;
    }
    chars.push(ch);
    index.push(n);
    n += ch.length;
  }
  return { text: chars.join(""), index, original: s };
};
export function remapSegments(segments: TranscriptSegment[], text: string) {
  const flat = normalize(text);
  let cursor = 0;
  const kept: TranscriptSegment[] = [];
  const dropped: string[] = [];
  for (const segment of segments) {
    const target = normalize(String(segment.text || ""));
    if (!target.text) {
      dropped.push(String(segment.text || ""));
      continue;
    }
    const at = flat.text.indexOf(target.text, cursor);
    if (at < 0) {
      dropped.push(String(segment.text || ""));
      continue;
    }
    const start = flat.index[at];
    const end =
      at + target.text.length < flat.index.length
        ? flat.index[at + target.text.length]
        : text.length;
    kept.push({ ...segment, text: text.slice(start, end) });
    cursor = at + target.text.length;
  }
  return { kept, dropped };
}
