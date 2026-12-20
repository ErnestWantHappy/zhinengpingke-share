import type { Row } from "./store.js";

const findingText = (item: any) =>
  typeof item === "string"
    ? item
    : `${item.text}${item.evidence?.length ? `\n${item.evidence.map((v: any) => `> ${v.quote}`).join("\n")}` : ""}`;

export function reportMarkdown(r: Row): string {
  const e = r.evaluation;
  return (
    `# ${r.title} · 评课报告\n\n学段：${r.sourceSnapshot?.stage || r.lessonStage || "未填写"}；学科：${r.subject}；日期：${r.date}；报告版本：${r.version}\n\n${e.disclaimer || ""}\n\n模板：${r.template.name} v${r.template.version}\n\n模型：${r.model || "未记录"}；服务：${r.provider || "未记录"}；提示词：${r.promptVersion || "未记录"}\n\n总分：${Number((e.total * (e.unit === "/100" ? 1 : 20)).toFixed(2))}/100\n\n## 综合评价\n${e.summary}\n\n` +
    (e.oralReview ? `## 教研交流评课\n${e.oralReview}\n\n` : "") +
    e.dimensions
      .map((d: any) => {
        const t = r.template.dimensions.find((x: any) => x.key === d.key);
        const weight = t?.weight || 0;
        const score = Number(
          (d.weightedScore ?? (d.score / 5) * weight).toFixed(2),
        );
        const subs =
          Array.isArray(d.subdimensions) && d.subdimensions.length
            ? d.subdimensions
                .map((s: any) => {
                  const st = (t?.subdimensions || []).find(
                    (x: any) => x.key === s.key,
                  );
                  return `### ${s.key} ${st?.label || s.key} ${s.weightedScore ?? Number(((s.score / 5) * (st?.weight || 0)).toFixed(2))}/${st?.weight || 0}分\n${s.reason}\n${s.evidence?.length ? s.evidence.map((v: any) => `> ${v.quote}`).join("\n") : "证据不足：暂无可核对的原文引用。"}`;
                })
                .join("\n\n")
            : d.evidence?.length
              ? d.evidence.map((v: any) => `> ${v.quote}`).join("\n")
              : "证据不足：暂无可核对的原文引用。";
        return `## ${t?.label || d.key} ${score}/${weight}分\n${d.reason}\n${subs}`;
      })
      .join("\n\n") +
    `\n\n## 亮点\n${(e.highlights || []).map(findingText).join("\n\n")}\n\n## 问题\n${(e.issues || []).map(findingText).join("\n\n")}\n\n## 改进建议\n${e.suggestions.join("\n\n")}\n` +
    (r.materialSources?.length
      ? `\n## 本次参考资料\n${r.materialSources.map((source: any) => `### ${source.name}\n版本：${source.edition || "未注明"}；章节：${source.unit || ""} ${source.chapter || ""}\n${source.context ? `${source.context.method}；片段摘要 SHA-256：${source.context.hash}\n\n${source.context.text || "未匹配相关章节，未提供正文"}` : "历史报告未记录参考片段"}`).join("\n\n")}\n`
      : "\n本次未提供额外参考资料。\n")
  );
}
