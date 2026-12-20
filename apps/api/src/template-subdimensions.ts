// 把“评分标准”正文里已经写好的 A1/A2… 小项识别成结构化数据。
// 这里只负责生成预览和警告，是否采用由用户在模板页确认，解析失败不覆盖原模板。
export interface DimensionLike {
  key: string;
  label: string;
  weight: number;
  core?: boolean;
  subdimensions?: { key: string; label: string; weight: number }[];
}

interface ParsedSection {
  letter: string;
  label: string;
  total: number;
  items: { key: string; label: string; weight: number }[];
  line: number;
}

const dimensionHeading =
  /^([A-Z])[.、．]\s*(.+?)\s*[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]\s*$/;
const subItem =
  /^([A-Z]\d{1,2})[.、．]?\s*(.+?)\s*[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]\s*(?:[：:]\s*(.*))?$/;

const round = (n: number) => Number(n.toFixed(2));
const normalize = (value: string) =>
  value.normalize("NFKC").replace(/[\s\p{P}]/gu, "");

function sameLabel(a: string, b: string) {
  const left = normalize(a);
  const right = normalize(b);
  return !left || !right || left.slice(0, 4) === right.slice(0, 4);
}

export function parseSubdimensions(
  standard: string,
  dimensions: DimensionLike[],
) {
  const warnings: string[] = [];
  const sections = new Map<string, ParsedSection>();
  let current: ParsedSection | undefined;
  let lineNo = 0;

  for (const raw of standard.split(/\r?\n/)) {
    lineNo++;
    const line = raw.normalize("NFKC").trim();
    if (!line) continue;

    const heading = dimensionHeading.exec(line);
    if (heading) {
      const letter = heading[1];
      current = {
        letter,
        label: heading[2].trim(),
        total: Number(heading[3]),
        items: [],
        line: lineNo,
      };
      if (sections.has(letter)) {
        warnings.push(
          `评分标准第 ${lineNo} 行重复出现 ${letter} 维度标题，后出现的标题覆盖前一个。`,
        );
      }
      sections.set(letter, current);
      continue;
    }

    const item = subItem.exec(line);
    if (!item) continue;
    const key = item[1];
    const letter = key[0];
    let section = sections.get(letter);
    if (!section) {
      // 没有维度标题时也允许按 A1/B1 的首字母分组，保证旧格式标准也能识别。
      section = { letter, label: "", total: 0, items: [], line: lineNo };
      sections.set(letter, section);
    }
    if (!current || current.letter !== letter) current = section;
    if (section.items.some((x) => x.key === key)) {
      warnings.push(`小维度编码 ${key} 重复，仅保留第一次出现的项。`);
      continue;
    }
    section.items.push({
      key,
      label: item[2].trim(),
      weight: Number(item[3]),
    });
  }

  const parsed = dimensions.map((dimension, index) => {
    const letter = String.fromCharCode(65 + index);
    const section = sections.get(letter);
    if (!section) {
      warnings.push(
        `维度「${dimension.label}」（${letter}）在评分标准中没有识别到小维度，将保持平铺评分。`,
      );
      return { ...dimension, subdimensions: [] };
    }
    if (!sameLabel(section.label, dimension.label))
      warnings.push(
        `评分标准中的 ${letter} 维度「${section.label}」与模板维度「${dimension.label}」名称不一致，请核对映射。`,
      );
    if (
      section.total &&
      Math.abs(section.total - dimension.weight) >= 0.01
    )
      warnings.push(
        `评分标准 ${letter} 维度标注 ${round(section.total)} 分，模板维度是 ${dimension.weight} 分，请核对。`,
      );
    if (!section.items.length) {
      warnings.push(
        `维度「${dimension.label}」在评分标准中没有识别到小维度，将保持平铺评分。`,
      );
      return { ...dimension, subdimensions: [] };
    }
    const sum = section.items.reduce((n, item) => n + item.weight, 0);
    if (Math.abs(sum - dimension.weight) >= 0.01)
      warnings.push(
        `维度「${dimension.label}」小维度分值合计 ${round(sum)}，与维度分值 ${dimension.weight} 不一致，请核对后再保存。`,
      );
    return { ...dimension, subdimensions: section.items };
  });

  for (const section of sections.values()) {
    if (section.letter.charCodeAt(0) - 65 >= dimensions.length)
      warnings.push(
        `评分标准中的 ${section.letter} 维度「${section.label || section.letter}」没有对应的模板维度，已忽略。`,
      );
  }

  const subdimensions = parsed.reduce(
    (n, dimension) => n + (dimension.subdimensions?.length || 0),
    0,
  );
  if (!subdimensions)
    warnings.push("评分标准中没有识别到小维度，模板保持不变。");

  return {
    dimensions: parsed,
    warnings,
    summary: {
      dimensions: parsed.length,
      subdimensions,
      points: round(
        parsed.reduce(
          (n, dimension) =>
            n +
            (dimension.subdimensions || []).reduce(
              (sum, item) => sum + item.weight,
              0,
            ),
          0,
        ),
      ),
    },
  };
}
