<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
import { useRoute } from "vue-router";
import {
  state,
  api,
  act,
  refresh,
  refreshTasks,
  liveState,
  ensureUser,
} from "./state";
import Icon from "./components/Icon.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import { cancelConfirmations } from "./confirmation";
const route = useRoute();
// 弹窗等待期间若浏览器后退或账号变化，取消旧操作，避免确认作用到另一个课堂。
watch(() => route.fullPath, cancelConfirmations);
watch(() => state.user?.id, cancelConfirmations);
// 能力状态按服务端实际配置显示，避免已接入却仍显示“待接入”。
let noticeTimer: ReturnType<typeof setTimeout>;
watch(
  () => state.notice,
  (notice) => {
    clearTimeout(noticeTimer);
    if (notice)
      noticeTimer = setTimeout(() => {
        state.notice = "";
      }, 2800);
  },
);
const credentials = ref({ username: "", password: "" });
const change = ref({ old: "", password: "" });
const busy = ref(false);
const links = computed(() => [
  ["/", "home", "工作台"],
  [
    state.user.role === "admin" ? "/admin/lessons" : "/lessons",
    "folder",
    "课堂档案",
  ],
  ["/resources", "library", "教研资源"],
  ["/growth", "chart", "教师成长"],
  ["/ima", "link", "IMA 知识库"],
  ["/templates", "sliders", "评价模板"],
  ["/account", "settings", "我的设置"],
]);
const mobileLinks = computed(() => [
  ["/", "home", "首页"],
  [state.user.role === "admin" ? "/admin/lessons" : "/lessons", "mic", "课堂"],
  ["/resources", "folder", "资源"],
  ["/growth", "chart", "成长"],
  ["/account", "users", "我的"],
]);
let timer: ReturnType<typeof setTimeout>;
let stopped = false;
let pollDelay = 2500;
async function poll() {
  if (stopped) return;
  const pending =
    liveState.active ||
    state.data?.files.some((f: any) =>
      ["queued", "running", "finishing"].includes(f.ocrStatus),
    ) ||
    state.data?.tasks.some((t: any) =>
      ["queued", "running"].includes(t.status),
    ) ||
    state.data?.syncs.some((s: any) =>
      ["pending", "syncing"].includes(s.status),
    );
  if (pending && state.user && document.visibilityState === "visible") {
    try {
      await refreshTasks(String(route.params.id || ""));
      // 上限 6 秒：任务完成到报告可见不应让教研员久等。
      pollDelay = Math.min(6000, pollDelay * 1.4);
    } catch {
      // 后台轮询属于辅助同步：瞬时的网络抖动由退避重试吸收，
      // 不能冒充成用户主动操作失败，在页面顶部弹全局错误横幅。
      pollDelay = Math.min(30000, pollDelay * 2);
    }
  } else pollDelay = 2500;
  if (!stopped) timer = setTimeout(poll, pollDelay);
}
onMounted(async () => {
  await act(async () => {
    state.user = await ensureUser();
    if (!state.user.mustChange) await refresh();
  });
  state.error = "";
  state.loading = false;
  window.addEventListener("offline", goOffline);
  window.addEventListener("online", goOnline);
  timer = setTimeout(poll, 2500);
});
onUnmounted(() => {
  stopped = true;
  clearTimeout(timer);
  clearTimeout(noticeTimer);
  window.removeEventListener("offline", goOffline);
  window.removeEventListener("online", goOnline);
});
// 断网先提示、恢复后立即刷新，避免教研员面对空白页反复重试。
function goOffline() {
  state.error = "网络已断开。当前页面内容保留，恢复网络后可继续操作";
}
function goOnline() {
  state.error = "";
  state.notice = "网络已恢复，正在同步最新数据";
  void act(() => refresh());
}
// 首屏 /bootstrap 失败时保留登录态，只补一份工作台数据；不把用户踢回登录页。
async function retry() {
  busy.value = true;
  await act(async () => {
    if (!state.user) state.user = await api("/auth/me");
    if (state.user && !state.user.mustChange) await refresh();
  });
  state.error = "";
  state.loading = false;
  busy.value = false;
}
function resetAfterChange() {
  state.user = null;
  state.data = null;
  change.value = { old: "", password: "" };
}
async function login() {
  busy.value = true;
  await act(async () => {
    state.user = await api("/auth/login", "POST", credentials.value);
    state.notice = "";
    if (!state.user.mustChange) await refresh();
    credentials.value.password = "";
  });
  busy.value = false;
}
async function logout() {
  await act(async () => {
    await api("/auth/logout", "POST");
    state.user = null;
    state.data = null;
  });
}
</script>
<template>
  <ConfirmDialog />
  <div v-if="state.loading" class="loading">正在连接教研工作台…</div>
  <main v-else-if="!state.user || state.user.mustChange" class="login-page">
    <div class="login-story">
      <div class="brand">
        <Icon name="book" :size="40" />
        <div>智能教研评课系统</div>
      </div>
      <h1>以课堂为起点，<br />让教研更有依据。</h1>
      <p>
        记录真实课堂，连接教学证据。<br />用持续的观察与反思，陪伴教师专业成长。
      </p>
      <div class="story-art">
        <Icon name="book" :size="150" /><span>观察 · 理解 · 改进</span>
      </div>
    </div>
    <section class="login-card">
      <h2>{{ state.user?.mustChange ? "设置您的新密码" : "登录您的账号" }}</h2>
      <p class="muted">
        {{
          state.user?.mustChange
            ? "该账号使用临时口令或被标记需要更新密码。"
            : "请使用管理员分配的独立账号登录。"
        }}
      </p>
      <form v-if="!state.user" @submit.prevent="login">
        <label
          >账号<input
            v-model="credentials.username"
            autocomplete="username"
            required
            placeholder="请输入账号" /></label
        ><label
          >密码<input
            v-model="credentials.password"
            type="password"
            autocomplete="current-password"
            required
            placeholder="请输入密码" /></label
        ><button class="primary wide" :disabled="busy">
          {{ busy ? "正在登录…" : "进入工作台" }}<Icon name="arrow" />
        </button>
      </form>
      <form
        v-else
        @submit.prevent="
          act(async () => {
            await api('/auth/password', 'PUT', change);
            resetAfterChange();
          }, '密码已更新，请重新登录')
        "
      >
        <label
          >原密码<input
            v-model="change.old"
            type="password"
            autocomplete="current-password"
            required /></label
        ><label
          >新密码<input
            v-model="change.password"
            type="password"
            autocomplete="new-password"
            required
            placeholder="包含字母、数字和符号，无最小长度限制" /></label
        ><button class="primary wide">保存新密码</button>
      </form>
      <p v-if="state.error" role="alert" class="error">{{ state.error }}</p>
      <p v-if="state.notice" role="status" class="notice">{{ state.notice }}</p>
      <div class="login-note">
        <Icon name="shield" /><span>个人账号独立授权 · 课堂资料私有保存</span>
      </div>
      <p class="app-copyright login-copyright">智能教研评课系统 · 开源分享版</p>
    </section>
  </main>
  <div v-else-if="state.data" class="app-shell">
    <aside class="sidebar">
      <RouterLink to="/" class="brand"
        ><Icon name="book" :size="33" />
        <div>智能教研评课</div></RouterLink
      >
      <nav>
        <RouterLink
          v-for="[path, icon, label] in links"
          :key="path"
          :to="path"
          :class="{
            active:
              path === '/' ? route.path === '/' : route.path.startsWith(path),
          }"
          ><Icon :name="icon" />{{ label }}</RouterLink
        ><RouterLink
          v-if="state.user.role === 'admin'"
          to="/admin"
          :class="{ active: route.path === '/admin' }"
          ><Icon name="shield" />管理控制台</RouterLink
        >
      </nav>
      <div class="side-bottom">
        <span class="status-dot"></span>智能教研工作台 <small>V1.1</small>
      </div>
    </aside>
    <div class="main-shell">
      <header class="topbar">
        <RouterLink to="/" class="topbar-title">智能教研评课</RouterLink>
        <div class="top-user">
          <span class="role-tag">{{
            state.user.role === "admin" ? "教研管理员" : "学科教研员"
          }}</span
          ><RouterLink to="/account" class="avatar" aria-label="我的设置">{{
            state.user.name.slice(-2)
          }}</RouterLink>
          <div>
            <strong>{{ state.user.name }}</strong
            ><small>{{ state.user.subjects.join(" / ") }}</small>
          </div>
          <button class="icon-button" aria-label="退出登录" @click="logout">
            <Icon name="logout" />
          </button>
        </div>
      </header>
      <Teleport to="body">
        <div class="toast-stack">
          <div v-if="state.error" class="toast error" role="alert">
            <Icon name="alert" />{{ state.error
            }}<button @click="state.error = ''" aria-label="关闭错误">×</button>
          </div>
          <div v-if="state.notice" class="toast notice" role="status">
            {{ state.notice
            }}<button @click="state.notice = ''" aria-label="关闭提示">
              ×
            </button>
          </div>
        </div>
      </Teleport>
      <main class="page">
        <RouterView />
        <footer class="app-copyright">智能教研评课系统 · 开源分享版</footer>
      </main>
    </div>
    <nav class="mobile-nav">
      <RouterLink
        v-for="[path, icon, label] in mobileLinks"
        :key="path"
        :to="path"
        ><Icon :name="icon" /><span>{{ label }}</span></RouterLink
      >
    </nav>
  </div>
  <!-- 已登录但工作台数据没拿到时不能白屏：给出原因与重试入口。 -->
  <main v-else class="login-page">
    <section class="login-card">
      <h2>工作台数据加载失败</h2>
      <p class="muted">
        服务可能正在重启或网络中断。您的登录状态仍然有效，重新加载不会丢失已保存内容。
      </p>
      <p v-if="state.error" class="error" role="alert">{{ state.error }}</p>
      <button class="primary wide" :disabled="busy" @click="retry">
        {{ busy ? "正在重新加载…" : "重新加载工作台" }}
      </button>
    </section>
  </main>
</template>
