import { reactive } from "vue";
export const state = reactive<{
  data: any;
  user: any;
  loading: boolean;
  error: string;
  notice: string;
  search: string;
}>({
  data: null,
  user: null,
  loading: true,
  error: "",
  notice: "",
  search: "",
});
let refreshSeq = 0;
// 实时识别由服务端在 WebSocket 握手中创建任务，不出现在任务列表里；
// 录音页启动识别时置为 true，让轮询照常刷新，逐字稿才能及时回填。
export const liveState = reactive({ active: false });
export async function api(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<any> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers:
        body instanceof FormData
          ? {}
          : body
            ? { "Content-Type": "application/json" }
            : {},
      body:
        body instanceof FormData
          ? body
          : body
            ? JSON.stringify(body)
            : undefined,
    });
  } catch {
    // 网络中断时 fetch 只抛出英文 TypeError，这里换成教研员能看懂的提示。
    throw new Error("网络连接中断，请检查网络后重试；已填写的内容仍保留在页面");
  }
  const data = await r.json().catch(() => ({ message: "服务响应无效" }));
  if (!r.ok) {
    if (r.status === 401) {
      state.user = null;
      state.data = null;
    }
    throw new Error(
      Array.isArray(data.message)
        ? data.message.join("；")
        : data.message || "请求失败",
    );
  }
  return data;
}
let mePromise: Promise<any> | null = null;
// 路由守卫要在页面挂载前判断角色，复用同一个 /auth/me 请求，避免重复调用。
export function ensureUser(): Promise<any> {
  if (state.user) return Promise.resolve(state.user);
  if (!mePromise)
    mePromise = api("/auth/me")
      .then((u) => {
        state.user = u;
        return u;
      })
      .catch((e) => {
        mePromise = null;
        throw e;
      });
  return mePromise;
}
export async function refresh() {
  // 并发刷新时只接受最后一次请求的结果，避免晚返回的旧快照把页面退回旧版本。
  const seq = ++refreshSeq;
  const data = await api("/bootstrap");
  if (seq !== refreshSeq) return;
  state.data = data;
  state.user = data.user;
}
export async function refreshTasks(lessonId = "") {
  if (!state.data) return;
  const userId = state.user?.id;
  const ids = state.data.tasks
    .filter((t: any) => ["queued", "running"].includes(t.status))
    .map((t: any) => t.id);
  const syncIds = state.data.syncs
    .filter((s: any) => ["pending", "syncing"].includes(s.status))
    .map((s: any) => s.id);
  const query = new URLSearchParams({
    ids: ids.slice(0, 50).join(","),
    lessonId,
    syncIds: syncIds.join(","),
    documentIds: (state.data.files || [])
      .filter((f: any) =>
        ["queued", "running", "finishing"].includes(f.ocrStatus),
      )
      .slice(0, 50)
      .map((f: any) => f.id)
      .join(","),
  });
  const patch = await api(`/tasks/status?${query}`);
  // 退出或切换账号后，不让旧请求把另一个人的资料写回页面。
  if (!state.data || state.user?.id !== userId) return;
  for (const name of ["tasks", "lessons", "reports", "syncs", "files"]) {
    for (const item of patch[name] || []) {
      const index = state.data[name].findIndex(
        (old: any) => old.id === item.id,
      );
      if (index < 0) state.data[name].push(item);
      else state.data[name][index] = item;
    }
  }
}
export async function act(fn: () => Promise<unknown>, success = "") {
  // 新操作开始即清掉上一次的成功提示，避免“已保存”和“保存失败”同屏误导。
  state.error = "";
  state.notice = "";
  try {
    const result = await fn();
    // 主动取消不是成功，调用方用 false 保留原页面且不显示成功提示。
    if (result === false) return false;
    if (success) state.notice = success;
    return true;
  } catch (e) {
    state.error = e instanceof Error ? e.message : "操作失败";
    return false;
  }
}
export const fmt = (d: string) =>
  new Date(d).toLocaleString("zh-CN", { hour12: false });
export const size = (n: number) =>
  n > 1024 ** 2
    ? `${(n / 1024 ** 2).toFixed(1)} MB`
    : `${Math.ceil(n / 1024)} KB`;
export const taskLabel = (s: string) =>
  ({
    queued: "排队中",
    running: "分析中",
    succeeded: "已完成",
    failed: "失败，可重试",
    blocked: "等待外部接入",
    submission_unknown: "提交结果未知，待核对",
  })[s] || s;
export const currentDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
