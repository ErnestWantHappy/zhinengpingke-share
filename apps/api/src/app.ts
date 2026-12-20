import { reportMarkdown } from "./report-markdown.js";
import "reflect-metadata";
import {
  Body,
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  Module,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { NestFactory } from "@nestjs/core";
import type { Request, Response } from "express";
import helmet from "helmet";
import { stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { Store } from "./store.js";
import { ReviewService } from "./service.js";
import { installRealtime } from "./realtime.js";
import { checkAudioTranscoder } from "./audio-segments.js";
import { admin, fail, own } from "./domain.js";

const token = (req: Request) =>
  req.headers.cookie
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("review_session="))
    ?.slice(15) || "";
const cookie = (value: string) =>
  `review_session=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${value ? 28800 : 0}${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`;
let service: ReviewService;
let audioTranscoder = { available: false, message: "音频转码器尚未自检" };
@Controller("api")
class ApiController {
  private user(req: Request, allowChange = false) {
    const u = service.user(token(req));
    if (u.mustChange && !allowChange) fail(403, "首次登录请先修改密码");
    return u;
  }
  @Get("health") health() {
    return { status: "ok", version: "1.0.0", audioTranscoder };
  }
  @Post("auth/login") async login(
    @Body() b: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await service.login(b);
    res.setHeader("Set-Cookie", cookie(result.token));
    return result.user;
  }
  @Post("auth/logout") async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await service.logout(token(req));
    res.setHeader("Set-Cookie", cookie(""));
    return { ok: true };
  }
  @Get("auth/me") me(@Req() req: Request) {
    const u = this.user(req, true);
    return { id: u.id, name: u.name, role: u.role, mustChange: u.mustChange };
  }
  @Put("auth/password") password(@Req() req: Request, @Body() b: unknown) {
    return service.changePassword(this.user(req, true), b);
  }
  @Get("bootstrap") bootstrap(@Req() req: Request) {
    return service.bootstrap(this.user(req));
  }
  @Put("account/external-consent") externalConsent(
    @Req() req: Request,
    @Body() b: unknown,
  ) {
    return service.externalConsent(this.user(req), b);
  }
  @Get("account/services") services(@Req() req: Request) {
    return service.personalServices.status(this.user(req));
  }
  @Put("account/services/:kind") saveService(
    @Req() req: Request,
    @Param("kind") kind: string,
    @Body() b: unknown,
  ) {
    return service.personalServices.save(this.user(req), kind, b);
  }
  @Post("account/services/:kind/test") testService(
    @Req() req: Request,
    @Param("kind") kind: string,
  ) {
    return service.personalServices.test(this.user(req), kind);
  }
  @Delete("lessons/:id") recycle(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.recycleLesson(this.user(req), id, b);
  }
  @Post("lessons/:id/restore") restore(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.restoreLesson(this.user(req), id, b);
  }
  @Post("lessons/:id/merge-recordings") mergeRecordings(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.mergeRecordings(this.user(req), id, b);
  }
  @Post("lessons/:id/source") source(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.replaceSource(this.user(req), id, b);
  }
  @Post("lessons/:id/prepare-source") prepareSource(
    @Req() req: Request,
    @Param("id") id: string,
  ) {
    return service.prepareSource(this.user(req), id);
  }
  @Get("lessons/:id/preparation") preparation(
    @Req() req: Request,
    @Param("id") id: string,
  ) {
    return service.preparation(this.user(req), id);
  }
  @Get("tasks/status") statuses(
    @Req() req: Request,
    @Query("ids") ids = "",
    @Query("lessonId") lessonId = "",
    @Query("syncIds") syncIds = "",
    @Query("documentIds") documentIds = "",
  ) {
    return service.taskStatuses(
      this.user(req),
      ids.split(",").filter(Boolean),
      lessonId,
      syncIds.split(",").filter(Boolean),
      documentIds.split(",").filter(Boolean),
    );
  }
  @Get("teachers") teachers(@Req() req: Request) {
    return service.teachers(this.user(req));
  }
  @Post("teachers/merge") mergeTeachers(
    @Req() req: Request,
    @Body() b: unknown,
  ) {
    return service.mergeTeachers(this.user(req), b);
  }
  @Post("teachers/merges/:id/revert") revertTeacherMerge(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.revertTeacherMerge(this.user(req), id, b);
  }
  @Post("resources")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 1, parts: 3 },
    }),
  )
  uploadResource(
    @Req() req: Request,
    @Body() b: any,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const u = this.user(req);
    if (!file) fail(422, "请选择文件");
    let metadata: unknown;
    try {
      metadata = JSON.parse(b.metadata);
    } catch {
      fail(422, "资料分类信息无效");
    }
    return service.uploadResource(
      u,
      metadata,
      Buffer.from(file.originalname, "latin1").toString("utf8"),
      file.mimetype,
      file.buffer,
    );
  }
  @Put("resources/:id") classify(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.classifyResource(this.user(req), id, b);
  }
  @Post("files/:id/ocr") recognizeFile(
    @Req() req: Request,
    @Param("id") id: string,
  ) {
    return service.documents.queue(this.user(req), id);
  }
  @Delete("files/:id") deleteFile(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.deleteFile(this.user(req), id, b);
  }
  @Post("lessons") lesson(@Req() req: Request, @Body() b: unknown) {
    return service.createLesson(this.user(req), b);
  }
  @Post("lessons/:id/consent") consent(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.consent(this.user(req), id, b);
  }
  @Put("lessons/:id/transcript") transcript(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.transcript(this.user(req), id, b);
  }
  @Get("lessons/:id/live-check") liveCheck(
    @Req() req: Request,
    @Param("id") id: string,
  ) {
    return service.liveCheck(this.user(req), id);
  }
  @Post("lessons/:id/import-transcript") importTranscript(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: any,
  ) {
    if (typeof b.fileId !== "string" || !Number.isInteger(b.version))
      fail(422, "文件或版本无效");
    return service.applyTranscriptFile(
      this.user(req),
      id,
      b.fileId,
      b.version,
      b.overwrite === true,
    );
  }
  @Post("lessons/:id/files")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 2, parts: 4 },
    }),
  )
  async upload(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: any,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const u = this.user(req);
    if (!file) fail(422, "请选择文件");
    const f = await service.upload(
      u,
      id,
      b.kind,
      Buffer.from(file.originalname, "latin1").toString("utf8"),
      file.mimetype,
      file.buffer,
    );
    const { storage: _storage, ...publicFile } = f;
    return publicFile;
  }
  @Post("lessons/:id/chunks")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 4, parts: 6 },
    }),
  )
  chunk(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: any,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) fail(422, "缺少分片");
    return service.chunk(this.user(req), id, b, file.buffer);
  }
  @Post("lessons/:id/finalize") async finalize(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: any,
  ) {
    const { storage: _storage, ...f } = await service.finalize(
      this.user(req),
      id,
      b,
    );
    return f;
  }
  @Post("lessons/:id/prepare-sync") prepareSync(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.prepareSync(this.user(req), id, b);
  }
  @Get("files/:id/content") async content(
    @Req() req: Request,
    @Param("id") id: string,
    @Res() res: Response,
  ) {
    const f = service.fileForRead(this.user(req), id);
    const path = resolve(service.store.dir, f.storage);
    const { size } = await stat(path);
    let start = 0,
      end = size - 1;
    res.setHeader("Content-Type", f.mime);
    res.setHeader(
      "Content-Disposition",
      `${f.kind === "audio" ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    );
    res.setHeader("Accept-Ranges", "bytes");
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (!match || (!match[1] && !match[2])) {
        res.setHeader("Content-Range", `bytes */${size}`);
        res.status(416).end();
        return;
      }
      start = match[1]
        ? Number(match[1])
        : Math.max(0, size - Number(match[2]));
      end =
        match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start > end ||
        start >= size
      ) {
        res.setHeader("Content-Range", `bytes */${size}`);
        res.status(416).end();
        return;
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    res.setHeader("Content-Length", Math.max(0, end - start + 1));
    if (!size) {
      res.end();
      return;
    }
    const stream = createReadStream(path, { start, end });
    res.once("close", () => stream.destroy());
    stream.once("error", () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
  }
  @Post("templates") template(@Req() req: Request, @Body() b: unknown) {
    return service.template(this.user(req), b);
  }
  @Post("templates/subdimensions/preview") previewSubdimensions(
    @Req() req: Request,
    @Body() b: unknown,
  ) {
    return service.previewSubdimensions(this.user(req), b);
  }
  @Delete("templates/:id") deleteTemplate(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.deleteTemplate(this.user(req), id, b);
  }
  @Post("files/:id/share") requestShare(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.requestShare(this.user(req), id, b);
  }
  @Post("admin/files/:id/share") approveShare(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.approveShare(this.user(req), id, b);
  }
  @Post("templates/:id/versions") templateVersion(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.template(this.user(req), b, id);
  }
  @Post("tasks") task(@Req() req: Request, @Body() b: unknown) {
    return service.task(this.user(req), b);
  }
  @Post("tasks/:id/retry") retryTask(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.retryTask(this.user(req), id, b);
  }
  // 转写已完成但逐字稿已被他人修改时，允许用户在确认当前版本后采用这份已付费的结果。
  @Post("tasks/:id/apply-asr") applyAsr(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.applyAsr(this.user(req), id, b);
  }
  @Get("tasks/:id") taskStatus(@Req() req: Request, @Param("id") id: string) {
    const { snapshot: _snapshot, ...t } = own(
      service.store.state,
      "tasks",
      id,
      this.user(req),
    );
    return t;
  }
  @Put("reports/:id") editReport(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.editReport(this.user(req), id, b);
  }
  @Get("reports/:id/export") exportReport(
    @Req() req: Request,
    @Param("id") id: string,
    @Res() res: Response,
  ) {
    const r = own(service.store.state, "reports", id, this.user(req));
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="teaching-report.md"; filename*=UTF-8''${encodeURIComponent(r.title + "-评课报告.md")}`,
    );
    res.send(reportMarkdown(r));
  }

  @Get("revisions/:id") revisions(
    @Req() req: Request,
    @Param("id") id: string,
  ) {
    return service.revisions(this.user(req), id);
  }
  @Put("lessons/:id/suggestions") suggestion(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.suggestion(this.user(req), id, b);
  }
  @Get("ima/status") ima(@Req() req: Request) {
    const u = this.user(req);
    return "status" in service.ima
      ? (service.ima as any).status(u.id)
      : service.bootstrap(u).ima;
  }
  @Post("ima/credentials") credentials(
    @Req() req: Request,
    @Body() b: unknown,
  ) {
    const u = this.user(req);
    if (!("connect" in service.ima)) fail(503, "当前适配器不支持官方凭证连接");
    return (service.ima as any).connect(u.id, b);
  }
  @Post("ima/authorize") authorize(@Req() req: Request) {
    return service.ima.authorize(this.user(req).id, crypto.randomUUID());
  }
  @Delete("ima/authorization") revoke(@Req() req: Request) {
    return service.ima.revoke(this.user(req).id);
  }
  @Get("ima/libraries") libraries(@Req() req: Request) {
    return service.ima.listLibraries(this.user(req).id);
  }
  @Get("ima/files") imaFiles(
    @Req() req: Request,
    @Query("libraryId") lid: string,
    @Query("folderId") folderId?: string,
  ) {
    if (service.ima.listFolder)
      return service.ima.listFolder(this.user(req).id, lid, folderId || "");
    return service.ima.listFiles(this.user(req).id, lid);
  }
  @Post("ima/sync") sync(@Req() req: Request, @Body() b: unknown) {
    return service.sync(this.user(req), b);
  }
  @Put("ima/default-library") defaultIma(
    @Req() req: Request,
    @Body() b: unknown,
  ) {
    return service.setImaDefault(this.user(req), b);
  }
  @Post("ima/recheck") recheckIma(@Req() req: Request) {
    return service.recheckIma(this.user(req));
  }
  @Post("files/:id/publish-design") publishDesign(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.publishDesign(this.user(req), id, b);
  }
  @Post("ima/import") importIma(@Req() req: Request, @Body() b: unknown) {
    return service.importIma(this.user(req), b);
  }
  @Post("ima/sync/:id/retry") retrySync(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.retrySync(this.user(req), id, b);
  }
  @Get("admin/overview") overview(@Req() req: Request) {
    return { ...service.adminData(this.user(req)), audioTranscoder };
  }
  @Get("admin/lessons/:id") adminLesson(
    @Req() req: Request,
    @Param("id") id: string,
  ) {
    return service.adminLesson(this.user(req), id);
  }
  @Get("admin/reports/:id") adminReport(
    @Req() req: Request,
    @Param("id") id: string,
  ) {
    return service.adminReport(this.user(req), id);
  }
  @Post("admin/users") createUser(@Req() req: Request, @Body() b: unknown) {
    return service.manageUser(this.user(req), b);
  }
  @Put("admin/users/:id") updateUser(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.manageUser(this.user(req), b, id);
  }
  @Post("admin/files/:id/retention") retention(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return service.retention(this.user(req), id, b);
  }
  @Get("admin/integrations") integrations(@Req() req: Request) {
    admin(this.user(req));
    return {
      externalEnabled: process.env.EXTERNAL_CALLS_ENABLED === "true",
      llm: service.llm.available(),
      asr: service.asr.available(),
      realtimeAsr: service.asr.available() && !!process.env.TENCENT_APP_ID,
      audioTranscoder,
      ima: false,
      message: "只从服务端环境变量读取凭证，客户端不接收密钥",
    };
  }
  @Post("admin/circuits/reset") clearCircuit(
    @Req() req: Request,
    @Body() b: unknown,
  ) {
    return service.clearCircuit(this.user(req), b);
  }
}
@Module({ controllers: [ApiController] })
class AppModule {}
export async function createApp(svc?: ReviewService) {
  // 只在启动时探测，健康检查不会反复创建子进程。
  audioTranscoder = await checkAudioTranscoder();
  service =
    svc ||
    new ReviewService(
      new Store(
        resolve(process.env.DATA_DIR || "../../.data"),
        process.env.DATABASE_URL,
      ),
    );
  await service.init();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ["error", "warn"],
    bodyParser: true,
  });
  // 仅信任本机反向代理，公网客户端不能自行伪造转发地址。
  app.set("trust proxy", "loopback");
  app.useBodyParser("json", { limit: "2mb" });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
          mediaSrc: ["'self'", "blob:"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );
  app.use((req: Request, res: Response, next: () => void) => {
    res.setHeader("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const allowed = (
        process.env.APP_ORIGINS ||
        "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:3100"
      ).split(",");
      if (req.headers.origin && !allowed.includes(req.headers.origin)) {
        res.status(403).json({ message: "请求来源不受信任" });
        return;
      }
      if (
        req.headers["sec-fetch-site"] === "cross-site" ||
        (!req.headers.origin && req.headers.cookie)
      ) {
        res.status(403).json({ message: "缺少同源请求标识" });
        return;
      }
    }
    next();
  });
  // 按地址及登录账号限制失败尝试；不写敏感请求体到日志。
  const buckets = new Map<string, { count: number; until: number }>();
  // 上传闸门按账号计数，避免一个人传大文件时把其他教研员一起挡掉；
  // 同时保留进程级上限，防止并发写满内存。
  const uploadsByUser = new Map<string, number>();
  let activeUploads = 0;
  const uploadLimitPerUser = 2;
  const uploadLimitTotal = 8;
  app.use((req: Request, res: Response, next: () => void) => {
    const login = req.path === "/api/auth/login";
    const account =
      typeof req.body?.username === "string"
        ? req.body.username.trim().toLowerCase().slice(0, 100)
        : "";
    const key = `${req.ip}:${login ? `login:${account}` : req.path}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.until < Date.now()) {
      bucket = { count: 0, until: Date.now() + 60000 };
      buckets.set(key, bucket);
    }
    bucket.count++;
    if (login)
      res.once("finish", () => {
        if (res.statusCode < 400)
          bucket!.count = Math.max(0, bucket!.count - 1);
      });
    if (bucket.count > (req.path === "/api/auth/login" ? 20 : 600)) {
      res.status(429).json({ message: "操作过于频繁，请稍后重试" });
      return;
    }
    if (buckets.size > 10000)
      for (const [k, v] of buckets) if (v.until < Date.now()) buckets.delete(k);
    next();
  });
  app.use((req: Request, res: Response, next: () => void) => {
    if (
      req.path.startsWith("/api/") &&
      !["/api/health", "/api/auth/login", "/api/auth/logout"].includes(req.path)
    ) {
      try {
        const u = service.user(token(req));
        if (
          u.mustChange &&
          !["/api/auth/me", "/api/auth/password"].includes(req.path)
        )
          fail(403, "首次登录请先修改密码");
      } catch (e) {
        const status =
          typeof (e as any)?.getStatus === "function"
            ? (e as any).getStatus()
            : 401;
        res
          .status(status)
          .json({ message: e instanceof Error ? e.message : "请登录" });
        return;
      }
    }
    if (Number(req.headers["content-length"] || 0) > 101 * 1024 ** 2) {
      res.status(413).json({ message: "上传请求体超出限制" });
      return;
    }
    if (req.headers["content-type"]?.startsWith("multipart/form-data")) {
      const who = token(req) || req.ip || "anonymous";
      const mine = uploadsByUser.get(who) || 0;
      if (mine >= uploadLimitPerUser || activeUploads >= uploadLimitTotal) {
        res.status(429).json({
          message:
            mine >= uploadLimitPerUser
              ? "您的上一个上传尚未完成，请稍候再试；本地文件不会丢失"
              : "服务器当前上传任务较多，请稍后重试；本地文件不会丢失",
        });
        return;
      }
      uploadsByUser.set(who, mine + 1);
      activeUploads++;
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          activeUploads--;
          const left = (uploadsByUser.get(who) || 1) - 1;
          if (left > 0) uploadsByUser.set(who, left);
          else uploadsByUser.delete(who);
        }
      };
      res.once("finish", release);
      res.once("close", release);
    }
    next();
  });
  app.useBodyParser("json", { limit: "2mb" });
  await app.init();
  const wss = installRealtime(app.getHttpServer(), service);
  app.getHttpServer().on("close", () => wss.close());
  return { app, service };
}
