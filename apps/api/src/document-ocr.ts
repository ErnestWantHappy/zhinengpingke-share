import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { Store, type Row } from "./store.js";
import { fail, now, own, audit } from "./domain.js";
import { extractPdfPages } from "./parse-document.js";
import {
  cleanPdfText,
  meaningfulText,
  type DocumentPage,
} from "./document-text.js";

const execute = promisify(execFile);
export interface PdfOcrEngine {
  available(): Promise<boolean>;
  page(source: string, page: number, directory: string): Promise<string>;
}
export class LocalPdfOcr implements PdfOcrEngine {
  async available() {
    try {
      const langs = await execute(
        process.env.TESSERACT_PATH || "tesseract",
        ["--list-langs"],
        { windowsHide: true, timeout: 10000 },
      );
      await execute(process.env.PDFTOPPM_PATH || "pdftoppm", ["-v"], {
        windowsHide: true,
        timeout: 10000,
      });
      return /\bchi_sim\b/.test(langs.stdout) && /\beng\b/.test(langs.stdout);
    } catch {
      return false;
    }
  }
  async page(source: string, page: number, directory: string) {
    const prefix = join(directory, `page-${page}`);
    // 每次只渲染一页并限制图片尺寸和线程，避免扫描书籍占满 API 内存和 CPU。
    await execute(
      process.env.PDFTOPPM_PATH || "pdftoppm",
      [
        "-f",
        String(page),
        "-l",
        String(page),
        "-singlefile",
        "-r",
        "220",
        "-scale-to",
        "3000",
        "-png",
        source,
        prefix,
      ],
      { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 },
    );
    try {
      const result = await execute(
        process.env.TESSERACT_PATH || "tesseract",
        [prefix + ".png", "stdout", "-l", "chi_sim+eng", "--psm", "3"],
        {
          windowsHide: true,
          timeout: 90000,
          maxBuffer: 2 * 1024 * 1024,
          env: { ...process.env, OMP_THREAD_LIMIT: "1" },
        },
      );
      return cleanPdfText(result.stdout);
    } finally {
      await rm(prefix + ".png", { force: true });
    }
  }
}

export const ocrPending = (f: Row) =>
  ["queued", "running", "finishing"].includes(f.ocrStatus);
export const ocrIncomplete = (f: Row) =>
  [
    "needed",
    "queued",
    "running",
    "finishing",
    "failed",
    "partial",
    "blocked",
  ].includes(f.ocrStatus);
export const publicDocument = ({
  storage: _storage,
  ocrPages,
  ...file
}: Row) => ({
  ...file,
  ...(ocrPages
    ? {
        ocrPages: ocrPages.map(({ page, status, error }: DocumentPage) => ({
          page,
          status,
          error,
        })),
      }
    : {}),
});

export class DocumentOcr {
  running = false;
  private stopping = false;
  stop() {
    this.stopping = true;
  }
  constructor(
    readonly store: Store,
    readonly engine: PdfOcrEngine = new LocalPdfOcr(),
    readonly onReady: (file: Row) => Promise<void> = async () => {},
  ) {}
  async resume() {
    await this.store.write((s) => {
      for (const file of s.files.filter(
        (f) => /\.pdf$/i.test(f.name) && !f.deleted,
      )) {
        file.extracted = cleanPdfText(file.extracted || "");
        if (["running", "finishing"].includes(file.ocrStatus))
          file.ocrStatus = "queued";
        if (!meaningfulText(file.extracted) && !file.ocrStatus)
          file.ocrStatus = "needed";
      }
    });
    this.kick();
  }
  async queue(user: Row, fileId: string) {
    await this.store.write((s) => {
      const file = own(s, "files", fileId, user);
      if (file.deleted || !/\.pdf$/i.test(file.name))
        fail(422, "请选择未删除的PDF文件");
      if (ocrPending(file)) return;
      if (file.ocrStatus === "succeeded" || file.ocrStatus === "not_needed")
        return;
      file.ocrStatus = "queued";
      file.ocrError = "";
      file.ocrStarted = null;
      file.ocrCurrentPage = null;
      // 已成功页保留；上次识别全为空时允许重新识别，避免空结果被永远缓存。
      if (
        !file.extracted?.trim() &&
        file.ocrPages?.every((p: DocumentPage) => p.status === "ready")
      )
        delete file.ocrPages;
      audit(s, user, "file.ocr.queue", fileId);
    });
    this.kick();
    return publicDocument(own(this.store.state, "files", fileId, user));
  }
  kick() {
    if (this.running) return;
    this.running = true;
    void this.work()
      .catch((error) =>
        console.error(
          "本地文字识别队列异常：",
          error instanceof Error ? error.message : "存储错误",
        ),
      )
      .finally(() => {
        this.running = false;
        if (
          !this.stopping &&
          this.store.state.files.some((f) => f.ocrStatus === "queued")
        )
          setTimeout(() => this.kick(), 1000);
      });
  }
  private valid(file: Row) {
    return (
      !file.deleted &&
      this.store.state.users.some((u) => u.id === file.owner && u.active) &&
      !this.store.state.lessons.some(
        (l) => l.id === file.lessonId && l.deletedAt,
      )
    );
  }
  private async work() {
    for (;;) {
      if (this.stopping) return;
      const file = await this.store.write((s) => {
        const next = s.files.find((f) => f.ocrStatus === "queued");
        if (!next) return;
        next.ocrStatus = "running";
        next.ocrStarted = now();
        return structuredClone(next);
      });
      if (!file) return;
      let directory = "";
      try {
        if (!this.valid(file))
          throw new Error("文件已删除、课堂已归档或账号已停用，识别已停止");
        const source = resolve(this.store.dir, file.storage);
        if (!source.startsWith(resolve(this.store.dir, "files") + sep))
          throw new Error("文件存储位置无效");
        const pages: DocumentPage[] =
          file.ocrPages ||
          (await extractPdfPages(await readFile(source))).map((page) => ({
            ...page,
            status: meaningfulText(page.text) ? "ready" : "queued",
          }));
        if (!pages.length || pages.length > 100)
          throw new Error("本地识别支持1—100页PDF，较长文档请拆分后上传");
        await this.save(file.id, pages);
        if (
          pages.some((p) => p.status !== "ready") &&
          !(await this.engine.available())
        ) {
          await this.store.write((s) => {
            const f = s.files.find((f) => f.id === file.id)!;
            f.ocrStatus = "blocked";
            f.ocrError = "本地文字识别引擎尚未就绪，原文件已保存，可稍后重试";
          });
          continue;
        }
        directory = await mkdtemp(join(resolve(this.store.dir), "ocr-"));
        for (const page of pages.filter((p) => p.status !== "ready")) {
          if (this.stopping) return;
          const current = this.store.state.files.find((f) => f.id === file.id)!;
          if (!this.valid(current))
            throw new Error("文件或账号状态已变化，识别已停止");
          await this.store.write((s) => {
            s.files.find((f) => f.id === file.id)!.ocrCurrentPage = page.page;
          });
          try {
            const recognized = await this.engine.page(
              source,
              page.page,
              directory,
            );
            page.text = meaningfulText(recognized) ? recognized : "";
            page.status = "ready";
            delete page.error;
          } catch {
            page.status = "error";
            page.error = "该页识别失败，可重试";
          }
          await this.save(file.id, pages);
        }
        const hasErrors = pages.some((p) => p.status === "error");
        await this.store.write((s) => {
          const f = s.files.find((f) => f.id === file.id)!;
          f.ocrStatus = hasErrors
            ? f.extracted
              ? "partial"
              : "failed"
            : f.extracted
              ? "finishing"
              : "failed";
          f.ocrError = hasErrors
            ? "部分页面识别失败，成功页已保留，可仅重试失败页"
            : f.extracted
              ? ""
              : "没有识别到正文，请检查扫描清晰度或文件是否为空白";
          f.ocrFinished = now();
          f.ocrEngine = "Tesseract 本地识别";
        });
        if (
          !hasErrors &&
          this.store.state.files.find((f) => f.id === file.id)!.extracted
        ) {
          await this.onReady(
            this.store.state.files.find((f) => f.id === file.id)!,
          );
          await this.store.write((s) => {
            const f = s.files.find((f) => f.id === file.id)!;
            f.ocrStatus = "succeeded";
            f.ocrFinished = now();
          });
        }
      } catch (error) {
        await this.store.write((s) => {
          const f = s.files.find((f) => f.id === file.id)!;
          f.ocrStatus = "failed";
          f.ocrError =
            error instanceof Error
              ? error.message
              : "本地文字识别失败，原文件保留";
          f.ocrFinished = now();
        });
      } finally {
        if (directory && directory.startsWith(resolve(this.store.dir) + sep))
          await rm(directory, { recursive: true, force: true });
      }
    }
  }
  private async save(id: string, pages: DocumentPage[]) {
    const text = pages
      .filter((p) => p.status === "ready" && p.text.trim())
      .map((p) => `第${p.page}页\n${p.text.trim()}`)
      .join("\n\n");
    if (text.length > 200000)
      throw new Error("识别正文超过20万字符，请拆分文档后处理");
    await this.store.write((s) => {
      const f = s.files.find((f) => f.id === id)!;
      f.ocrPages = structuredClone(pages);
      f.ocrTotalPages = pages.length;
      f.ocrCompletedPages = pages.filter((p) => p.status === "ready").length;
      f.ocrAttemptedPages = pages.filter((p) => p.status !== "queued").length;
      f.extracted = text;
    });
  }
}
