import { createApp } from "./app.js";
import { resolve } from "node:path";
import { acquireProcessLock } from "./process-lock.js";
const release = acquireProcessLock(
  resolve(process.env.DATA_DIR || "../../.data"),
);
process.once("exit", release);
// 后台队列与同步的收尾写入一旦抛出未捕获拒绝，Node 会直接结束进程，
// 正在录音的教师只会看到连接断开。这里降级为记录，服务继续对外提供读取与重试。
process.on("unhandledRejection", (e) => {
  console.error(
    "未捕获的异步异常（服务继续运行）：",
    e instanceof Error ? e.stack || e.message : e,
  );
});
const { app, service } = await createApp();
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 3100);
await app.listen(port, host);
console.log(
  `教研API：http://${host}:${port}/api/health；${service.store.mode}`,
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    void (async () => {
      service.documents.stop();
      await app.close();
      await service.waitIdle();
      await service.store.close();
      release();
      process.exit(0);
    })();
  });
