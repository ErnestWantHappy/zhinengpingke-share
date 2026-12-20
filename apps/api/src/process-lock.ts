import {
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
  closeSync,
  unlinkSync,
  mkdirSync,
} from "node:fs";
import { resolve } from "node:path";
export function acquireProcessLock(directory: string) {
  mkdirSync(directory, { recursive: true });
  const path = resolve(directory, "server.lock");
  try {
    const previous = Number(readFileSync(path, "utf8"));
    if (Number.isInteger(previous) && previous > 0) {
      try {
        process.kill(previous, 0);
        throw new Error(`数据目录正在被进程${previous}使用，请勿重复启动`);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ESRCH") {
          // 进程已不存在：断电或强制结束都会留下这个锁，直接视为残留。
        } else if (code === "EPERM") {
          // Windows 上 PID 可能被系统进程复用，对系统进程发信号返回 EPERM。
          // 锁文件超过 24 小时视为残留（正常退出会自行删除），否则给出明确指引。
          const age = Date.now() - statSync(path).mtimeMs;
          if (age < 24 * 3600000)
            throw new Error(
              `数据目录锁由进程${previous}持有（无法确认是否为本服务）。` +
                `如确认没有其他实例在运行，请删除 ${path} 后重新启动`,
            );
        } else throw e;
      }
    }
    unlinkSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const fd = openSync(path, "wx", 0o600);
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  return () => {
    try {
      if (readFileSync(path, "utf8") === String(process.pid)) unlinkSync(path);
    } catch {
      /* 进程退出时不覆盖其他进程的锁。 */
    }
  };
}
