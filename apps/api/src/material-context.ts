import type { Row } from "./store.js";
import { digest } from "./domain.js";

// 先按课堂适配条件过滤，再比较主题；同学科但主题无关的课例不凑数。
export function materialRelevance(file: Row, lesson: Row): number {
  if (file.lessonId === lesson.id) return 1000;
  const title = String(lesson.title || "").replace(/[\s\p{P}]/gu, "");
  const terms = [
    ...new Set(
      Array.from({ length: Math.max(0, title.length - 1) }, (_, i) =>
        title.slice(i, i + 2),
      ),
    ),
  ];
  const metadata = [file.title, file.name, file.chapter, file.unit]
    .filter(Boolean)
    .join(" ");
  const body = String(file.extracted || "");
  const topical = terms.reduce(
    (score, term) =>
      score + (metadata.includes(term) ? 8 : body.includes(term) ? 1 : 0),
    0,
  );
  if (!topical && !["standard", "textbook"].includes(file.category)) return 0;
  if (
    file.category === "textbook" &&
    (!topical || !materialContext(file, lesson).matched)
  )
    return 0;
  return (
    topical +
    (file.category === "standard" ? 12 : 0) +
    (file.grade && file.grade === lesson.grade ? 4 : 0)
  );
}

// 长教材按课题检索邻近段落，避免只读取书首；保留位置与摘要供报告核对。
export function materialContext(file: Row, lesson: Row) {
  const text = String(file.extracted || "");
  const budget = 6000;
  const terms = [
    ...new Set(
      [
        lesson.title,
        ...(String(lesson.title || "").match(/[\p{L}\p{N}]{2,}/gu) || []),
      ]
        .filter(Boolean)
        .flatMap((word) => {
          const clean = String(word).replace(/[\s\p{P}]/gu, "");
          return [
            String(word),
            ...Array.from({ length: Math.max(0, clean.length - 1) }, (_, i) =>
              clean.slice(i, i + 2),
            ),
          ];
        }),
    ),
  ].filter((word) => word.length >= 2);
  const blocks: { start: number; end: number; score: number }[] = [];
  for (let start = 0; start < text.length; start += 1500) {
    const end = Math.min(text.length, start + 3000);
    const part = text.slice(start, end);
    blocks.push({
      start,
      end,
      score: terms.reduce(
        (sum, term) => sum + (part.includes(term) ? term.length : 0),
        0,
      ),
    });
  }
  const ranked = blocks
    .filter((block) => block.score > 0)
    .sort((a, b) => b.score - a.score || a.start - b.start);
  const ranges: { start: number; end: number }[] = [];
  let used = 0;
  if (text.length <= budget) ranges.push({ start: 0, end: text.length });
  else
    for (const block of ranked) {
      if (
        used + block.end - block.start + (ranges.length ? 2 : 0) > budget ||
        ranges.some(
          (range) => block.start < range.end && block.end > range.start,
        )
      )
        continue;
      used += block.end - block.start + (ranges.length ? 2 : 0);
      ranges.push({ start: block.start, end: block.end });
    }
  ranges.sort((a, b) => a.start - b.start);
  const excerpt = ranges
    .map((range) => text.slice(range.start, range.end))
    .join("\n\n");
  return {
    text: excerpt,
    ranges,
    hash: digest(excerpt),
    matched: text.length <= budget || ranges.length > 0,
    method:
      text.length <= budget
        ? "全文"
        : ranges.length
          ? "课题关键词检索"
          : "未匹配相关章节",
    totalCharacters: text.length,
  };
}
