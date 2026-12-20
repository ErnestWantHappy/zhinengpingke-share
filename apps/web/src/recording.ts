import { openDB } from "idb";
import { api } from "./state";
export type RecordingSession = {
  id: string;
  userId: string;
  lessonId: string;
  mime: string;
  count: number;
  created: string;
  ended: boolean;
  completed: boolean;
  seconds: number;
  markers: number[];
};
export type Chunk = {
  key: string;
  session: string;
  seq: number;
  blob: Blob;
  hash: string;
  uploaded: boolean;
};
// Vue响应式代理不能直接进入IndexedDB，复制会话标量和标记数组后再持久化。
const plain = (s: RecordingSession) => ({ ...s, markers: [...s.markers] });
const db = () =>
  openDB("teaching-review-audio-v1", 1, {
    upgrade(db) {
      db.createObjectStore("sessions", { keyPath: "id" });
      db.createObjectStore("chunks", { keyPath: "key" }).createIndex(
        "session",
        "session",
      );
    },
  });
export async function sessionsFor(userId: string, lessonId: string) {
  const d = await db();
  return ((await d.getAll("sessions")) as RecordingSession[]).filter(
    (s) => s.userId === userId && s.lessonId === lessonId,
  );
}
export async function saveSession(s: RecordingSession) {
  await (await db()).put("sessions", plain(s));
}
export async function saveChunk(s: RecordingSession, blob: Blob) {
  const bytes = await blob.arrayBuffer();
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  )
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  const d = await db();
  const tx = d.transaction(["chunks", "sessions"], "readwrite");
  const chunk: Chunk = {
    key: `${s.id}:${s.count}`,
    session: s.id,
    seq: s.count,
    blob,
    hash,
    uploaded: false,
  };
  await tx.objectStore("chunks").put(chunk);
  const nextCount = s.count + 1;
  await tx.objectStore("sessions").put({ ...plain(s), count: nextCount });
  await tx.done;
  s.count = nextCount;
}
export async function getChunks(s: RecordingSession) {
  return (
    (await (await db()).getAllFromIndex("chunks", "session", s.id)) as Chunk[]
  ).sort((a, b) => a.seq - b.seq);
}
export async function uploadSession(
  s: RecordingSession,
  onProgress: (n: number) => void,
) {
  const d = await db();
  const chunks = await getChunks(s);
  for (const c of chunks) {
    if (!c.uploaded) {
      const form = new FormData();
      form.append("file", c.blob, "chunk");
      form.append("session", s.id);
      form.append("seq", String(c.seq));
      form.append("mime", s.mime.split(";")[0]);
      form.append("hash", c.hash);
      // 教师常见于校园网抖动：单次失败就停下会让人误以为录音丢了。
      // 这里对可重试的错误做短退避，网络类失败最多重试三次。
      let lastError: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await api(`/lessons/${s.lessonId}/chunks`, "POST", form);
          if (r.hash !== c.hash || !r.saved)
            throw new Error("保存未确认，录音仍在本机");
          lastError = undefined;
          break;
        } catch (e) {
          lastError = e;
          const message = e instanceof Error ? e.message : "";
          // 业务拒绝（摘要不符、越权、配额）重试无意义，直接抛出。
          // “尚未完成”是可重试的上传限流，重试即可，不要中断整段续传。
          if (/摘要|无权|额度|请登录|完整/.test(message)) break;
          await new Promise((r) => setTimeout(r, 800 * 3 ** attempt));
        }
      }
      if (lastError) throw lastError;
      c.uploaded = true;
      await d.put("chunks", c);
    }
    onProgress(c.seq + 1);
  }
  // 本机编号与实际录音段不一致时明确报错，避免“继续上传”看似成功却什么也没做。
  if (s.ended && chunks.length !== s.count)
    throw new Error(
      `本机录音不完整（应有${s.count}段，实际${chunks.length}段），请先下载后再试`,
    );
  if (s.ended && chunks.length === s.count && s.count) {
    await api(`/lessons/${s.lessonId}/finalize`, "POST", {
      session: s.id,
      count: s.count,
    });
    s.completed = true;
    await saveSession(s);
  }
}
export async function localBlob(s: RecordingSession) {
  return new Blob(
    (await getChunks(s)).map((c) => c.blob),
    { type: s.mime },
  );
}
export async function clearSession(s: RecordingSession) {
  if (!s.completed) throw new Error("尚未完成服务器归档，不能清除唯一副本");
  const d = await db();
  const chunks = await getChunks(s);
  const tx = d.transaction(["chunks", "sessions"], "readwrite");
  for (const c of chunks) await tx.objectStore("chunks").delete(c.key);
  await tx.objectStore("sessions").delete(s.id);
  await tx.done;
}
