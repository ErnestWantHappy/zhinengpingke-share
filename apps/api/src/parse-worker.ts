import { unzipSync, strFromU8 } from "fflate";
import { SaxesParser } from "saxes";
import { PDFParse } from "pdf-parse";
import { cleanPdfText } from "./document-text.js";
process.once("message", async (workerData: any) => {
  try {
    const bytes = Buffer.from(workerData.bytes);
    let text = "";
    if (workerData.ext === ".docx") {
      const archive = unzipSync(bytes, {
        filter: (f) =>
          f.name === "word/document.xml" && f.originalSize <= 20 * 1024 ** 2,
      });
      if (!archive["word/document.xml"]) throw new Error("缺少正文");
      const xml = strFromU8(archive["word/document.xml"]);
      const parser = new SaxesParser({ xmlns: true });
      let inText = false,
        deleted = 0;
      const isWord = (uri: string) =>
        [
          "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
          "http://purl.oclc.org/ooxml/wordprocessingml/main",
        ].includes(uri);
      parser.on("doctype", () => {
        throw new Error("不允许DTD");
      });
      parser.on("opentag", (tag) => {
        if (!isWord(tag.uri)) return;
        if (tag.local === "del") deleted++;
        if (deleted) return;
        if (tag.local === "t") inText = true;
        if (tag.local === "tab") text += "\t";
        if (tag.local === "br") text += "\n";
      });
      parser.on("text", (value) => {
        if (inText && !deleted) text += value;
      });
      parser.on("closetag", (tag) => {
        if (!isWord(tag.uri)) return;
        if (tag.local === "t") inText = false;
        if (tag.local === "p" && !deleted) text += "\n";
        if (tag.local === "del") deleted--;
      });
      parser.write(xml).close();
    } else {
      const parser = new PDFParse({ data: bytes });
      try {
        const result = await parser.getText({ pageJoiner: "" });
        if (workerData.pages) {
          process.send!(
            {
              pages: result.pages.map((p) => ({
                page: p.num,
                text: cleanPdfText(p.text),
              })),
            },
            () => process.exit(0),
          );
          return;
        }
        text = result.pages
          .map((p) => cleanPdfText(p.text))
          .filter(Boolean)
          .join("\n\n");
      } finally {
        await parser.destroy();
      }
    }
    process.send!({ text }, () => process.exit(0));
  } catch {
    process.send!(
      {
        error: "文档无法解析，请确认是有效的DOCX或有文字层的PDF",
      },
      () => process.exit(0),
    );
  }
});
