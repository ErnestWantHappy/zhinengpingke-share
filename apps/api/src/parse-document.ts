import { fork } from "node:child_process";
import { fail } from "./domain.js";
import type { DocumentPage } from "./document-text.js";
export function checkDocxExpansion(bytes: Buffer) {
  let offset = 0,
    total = 0,
    entries = 0;
  // 中央目录声明的解压总量用于拒绝压缩炸弹；实际解析另在限时限内存的子进程执行。
  while (offset < bytes.length - 46) {
    if (bytes.readUInt32LE(offset) === 0x02014b50) {
      const size = bytes.readUInt32LE(offset + 24);
      const name = bytes.readUInt16LE(offset + 28),
        extra = bytes.readUInt16LE(offset + 30),
        comment = bytes.readUInt16LE(offset + 32);
      total += size;
      entries++;
      if (size === 0xffffffff || total > 50 * 1024 ** 2 || entries > 2000)
        fail(422, "DOCX解压体积或条目数超限");
      offset += 46 + name + extra + comment;
    } else offset++;
  }
  if (!entries) fail(422, "DOCX中央目录无效");
}
export async function extractDocument(
  ext: string,
  bytes: Buffer,
): Promise<string> {
  if (ext === ".docx") checkDocxExpansion(bytes);
  return parseInWorker(ext, bytes, false) as Promise<string>;
}
export async function extractPdfPages(
  bytes: Buffer,
): Promise<Pick<DocumentPage, "page" | "text">[]> {
  return parseInWorker(".pdf", bytes, true) as Promise<
    Pick<DocumentPage, "page" | "text">[]
  >;
}
function parseInWorker(
  ext: string,
  bytes: Buffer,
  pages: boolean,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // PDF原生依赖在Windows工作线程中可能崩溃，使用隔离子进程保护API主进程。
    const worker = fork(new URL("./parse-worker.js", import.meta.url), [], {
      execArgv: ["--max-old-space-size=128"],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      worker.kill();
      reject(new Error("文档解析超时，请精简后重试"));
    }, 12000);
    worker.on("message", (result) => {
      const message = result as {
        error?: string;
        text?: string;
        pages?: unknown[];
      };
      clearTimeout(timer);
      worker.kill();
      if (message.error) reject(new Error(message.error));
      else if (pages && Array.isArray(message.pages)) resolve(message.pages);
      else if (!pages && typeof message.text === "string")
        resolve(message.text);
      else reject(new Error("解析子进程返回数据无效"));
    });
    worker.on("error", () => {
      clearTimeout(timer);
      reject(new Error("文档解析超过资源限制或失败"));
    });
    worker.on("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error("文档解析进程未正常完成"));
      }
    });
    worker.send({ ext, bytes, pages });
  });
}
