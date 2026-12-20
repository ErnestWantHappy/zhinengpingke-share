// 页码和解析器占位符不能作为课堂正文，也不能送给模型充当参考材料。
export function cleanPdfText(value: string) {
  return value.replace(/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/gim, "").trim();
}
export function meaningfulText(value: string) {
  const text = cleanPdfText(value);
  return (
    (text.match(/[\p{L}\p{N}]/gu) || []).length >= 8 &&
    (text.match(/\p{L}/gu) || []).length >= 3
  );
}
export type DocumentPage = {
  page: number;
  text: string;
  status: "ready" | "queued" | "error";
  error?: string;
};
