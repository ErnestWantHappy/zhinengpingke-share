<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { state, api, act, refresh, liveState } from "../state";
import { confirmAction } from "../confirmation";
import Icon from "./Icon.vue";
import { liveAsr } from "../live-asr";
import {
  sessionsFor,
  saveSession,
  saveChunk,
  uploadSession,
  localBlob,
  clearSession,
  type RecordingSession,
} from "../recording";
const props = defineProps<{ lesson: any }>();
const sessions = ref<RecordingSession[]>([]);
const active = ref(false);
const paused = ref(false);
defineExpose({ isRecording: active });
const seconds = ref(0);
const saved = ref(0);
const uploaded = ref(0);
const error = ref("");
const syncing = ref(false);
const storage = ref("");
const preview = ref("");
const liveStatus = ref("实时识别未启动");
const liveLines = ref<{ text: string; start: number; end: number }[]>([]);
const partial = ref("");
const liveStarted = ref(0);
let stopLive: (() => void) | undefined;
async function renewLive() {
  await toggleLive();
  await new Promise((resolve) => setTimeout(resolve, 3500));
  if (active.value && !paused.value) await toggleLive();
}
// 外部语音识别会把音频送出设备，需要账号级的一次性许可；保存后新课堂自动继承。
const allowBusy = ref(false);
async function allowExternal() {
  if (allowBusy.value) return;
  if (
    !(await confirmAction(
      "实时转写会将课堂声音发送给语音服务商，并使用账号额度。请确认已获得必要许可；可在我的设置中撤销。",
      { title: "开启实时转写", confirmText: "同意并开启" },
    ))
  )
    return;
  allowBusy.value = true;
  await act(async () => {
    await api(`/lessons/${props.lesson.id}/consent`, "POST", {
      approved: true,
      external: true,
    });
    await refresh();
  }, "已开启外部 AI 处理，可在我的设置中关闭");
  allowBusy.value = false;
  if (active.value && !paused.value) await toggleLive();
}
async function toggleLive() {
  if (stopLive) {
    stopLive();
    stopLive = undefined;
    liveState.active = false;
    liveStatus.value = "实时识别已停止";
    return;
  }
  if (!state.data.capabilities.realtime) {
    liveStatus.value = "实时转写暂不可用，录音不受影响";
    return;
  }
  if (!stream || !props.lesson.externalConsent) {
    liveStatus.value = props.lesson.externalConsent
      ? "请先开始录音"
      : "本课堂尚未开启外部处理许可";
    return;
  }
  // WebSocket 握手失败时浏览器拿不到原因（服务端只能回状态码），
  // 因此先用普通请求拿到可读原因，避免界面只显示“连接已关闭”。
  const check = await api(`/lessons/${props.lesson.id}/live-check`).catch(
    (e) => ({ ok: false, reason: e instanceof Error ? e.message : "检查失败" }),
  );
  if (!check.ok) {
    liveStatus.value = check.reason;
    return;
  }
  await act(async () => {
    liveStatus.value = "正在连接实时识别…";
    liveStarted.value = seconds.value;
    stopLive = await liveAsr(
      stream!,
      props.lesson.id,
      seconds.value,
      current.value!.id,
      (message) => {
        if (message.type === "ready") {
          liveStatus.value = "已连接，正在识别；文字会自动写入逐字稿";
          // 服务端在握手时创建实时任务，任务列表里看不到，需要主动告知轮询。
          liveState.active = true;
        } else if (message.type === "partial") partial.value = message.text;
        else if (message.type === "final") {
          partial.value = "";
          liveLines.value.push(message);
        } else if (message.type === "error" || message.type === "closed") {
          liveStatus.value = message.message;
          if (message.type === "closed") {
            stopLive = undefined;
            liveState.active = false;
            void refresh();
          }
        }
      },
    );
  });
}
let recorder: MediaRecorder | undefined;
let stream: MediaStream | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
const current = ref<RecordingSession>();
let writing = Promise.resolve();
let wake: WakeLockSentinel | undefined;
let previousTime = 0;
let elapsed = 0;
const time = (s: number) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const beforeUnload = (e: BeforeUnloadEvent) => {
  if (active.value) {
    e.preventDefault();
    e.returnValue = "";
  }
};
const leave = async () =>
  !active.value ||
  (await confirmAction("离开会结束录音并保存已录内容，确定离开？", {
    title: "离开录音页面",
    confirmText: "结束录音并离开",
  }));
onBeforeRouteLeave(leave);
onBeforeRouteUpdate((to, from) => to.params.id === from.params.id || leave());
async function load() {
  sessions.value = await sessionsFor(state.user.id, props.lesson.id);
}
onMounted(async () => {
  await act(load);
  const estimate = await navigator.storage?.estimate();
  if (estimate?.quota) {
    // 安卓 WebView 的配额以字节上报，直接除 MB 会得到“66310 MB”这种像故障的数字。
    const free = Math.floor(
      (estimate.quota - (estimate.usage || 0)) / 1024 ** 2,
    );
    storage.value =
      free >= 1024
        ? `浏览器可用缓存约 ${(free / 1024).toFixed(1)} GB`
        : `浏览器可用缓存约 ${free} MB`;
  }
  window.addEventListener("beforeunload", beforeUnload);
});
onBeforeUnmount(() => {
  stopLive?.();
  stopLive = undefined;
  if (active.value) recorder?.stop();
  stream?.getTracks().forEach((t) => t.stop());
  clearInterval(timer);
  void wake?.release();
  window.removeEventListener("beforeunload", beforeUnload);
  if (preview.value) URL.revokeObjectURL(preview.value);
});
async function start() {
  error.value = "";
  try {
    if (
      !window.isSecureContext ||
      !navigator.mediaDevices?.getUserMedia ||
      !window.MediaRecorder
    )
      throw new Error(
        "当前浏览器不支持网页录音，请使用 Chrome、Edge 或 Safari 打开本页面",
      );
    await navigator.storage?.persist();
    const capacity = await navigator.storage?.estimate();
    if (
      capacity?.quota &&
      capacity.quota - (capacity.usage || 0) < 100 * 1024 ** 2
    )
      throw new Error("手机存储空间不足，请先清理空间或下载已录内容");
    const mime = [
      "audio/webm;codecs=opus",
      "audio/mp4",
      "audio/ogg;codecs=opus",
    ].find((t) => MediaRecorder.isTypeSupported(t));
    if (!mime) throw new Error("当前浏览器不支持录音，请更换浏览器重试");
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
      },
    });
    for (const track of stream.getAudioTracks())
      track.onended = () => {
        error.value = "麦克风已断开，已录内容会自动保存";
        if (recorder && recorder.state !== "inactive") recorder.stop();
      };
    current.value = {
      id: crypto.randomUUID(),
      userId: state.user.id,
      lessonId: props.lesson.id,
      mime,
      count: 0,
      created: new Date().toISOString(),
      ended: false,
      completed: false,
      seconds: 0,
      markers: [],
    };
    await saveSession(current.value);
    saved.value = 0;
    uploaded.value = 0;
    seconds.value = 0;
    elapsed = 0;
    previousTime = performance.now();
    const recording = current.value;
    recorder = new MediaRecorder(stream, {
      mimeType: mime,
      audioBitsPerSecond: 64000,
    });
    recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      writing = writing
        .then(async () => {
          recording.seconds = seconds.value;
          await saveChunk(recording, e.data);
          saved.value = recording.count;
        })
        .catch((e) => {
          error.value = `保存失败：${e.message}。请停留在本页并先下载录音。`;
          if (recorder?.state !== "inactive") recorder?.stop();
        });
    };
    recorder.onerror = () => {
      error.value = "录音设备异常，已录内容可恢复，请结束录音后检查设备";
    };
    recorder.onstop = () => {
      stopLive?.();
      stopLive = undefined;
      active.value = false;
      paused.value = false;
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
      void wake?.release();
      void writing.then(async () => {
        recording.ended = true;
        recording.seconds = seconds.value;
        await saveSession(recording);
        await load();
        await sync(recording);
      });
    };
    recorder.start(5000);
    active.value = true;
    // 实时转写默认开启：录音一旦开始就自动连接，失败也只是提示，不影响本地录音。
    if (state.data.capabilities.realtime && props.lesson.externalConsent)
      void toggleLive();
    timer = setInterval(() => {
      const now = performance.now();
      if (!paused.value) elapsed += now - previousTime;
      previousTime = now;
      seconds.value = Math.floor(elapsed / 1000);
    }, 250);
    try {
      wake = await navigator.wakeLock?.request("screen");
    } catch {
      /* 唤醒锁不可用时仍能前台录音，界面持续提醒保持亮屏。 */
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : "录音启动失败";
    stream?.getTracks().forEach((t) => t.stop());
  }
}
function mark() {
  if (current.value) {
    current.value.markers.push(seconds.value);
    writing = writing.then(() => saveSession(current.value!));
  }
}
async function clear(s: RecordingSession) {
  if (
    await confirmAction("录音已保存到服务器，确定删除本机副本？", {
      title: "删除本机录音副本",
      confirmText: "删除本机副本",
      danger: true,
    })
  )
    await act(async () => {
      await clearSession(s);
      await load();
    });
}
function pause() {
  if (!recorder) return;
  if (paused.value) {
    recorder.resume();
    paused.value = false;
    if (state.data.capabilities.realtime && props.lesson.externalConsent)
      void toggleLive();
  } else {
    stopLive?.();
    stopLive = undefined;
    liveState.active = false;
    liveStatus.value = "录音已暂停，实时连接关闭；继续后可重新启动识别";
    recorder.pause();
    paused.value = true;
  }
}
async function sync(s: RecordingSession) {
  if (syncing.value) return;
  syncing.value = true;
  try {
    await uploadSession(s, (n) => (uploaded.value = n));
    await refresh();
    await load();
  } catch (e) {
    error.value = `上传未完成：${e instanceof Error ? e.message : "网络异常"}。录音仍在本机，可稍后继续上传。`;
  } finally {
    syncing.value = false;
  }
}
async function recover(s: RecordingSession) {
  if (!s.ended) {
    s.ended = true;
    await saveSession(s);
  }
  await sync(s);
}
async function download(s: RecordingSession) {
  const url = URL.createObjectURL(await localBlob(s));
  const a = document.createElement("a");
  a.href = url;
  a.download = `课堂录音-${s.id}.${s.mime.includes("mp4") ? "m4a" : s.mime.includes("ogg") ? "ogg" : "webm"}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function listen(s: RecordingSession) {
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = URL.createObjectURL(await localBlob(s));
}
</script>
<template>
  <section class="recorder panel">
    <div class="section-heading">
      <h2><Icon name="mic" />课堂录音</h2>
      <span :class="['badge', active ? 'green' : 'gold']">{{
        active ? (paused ? "已暂停" : "正在录音") : "未录音"
      }}</span>
    </div>
    <div class="record-display">
      <span class="eyebrow">{{
        active ? "正在记录真实课堂" : "点击开始录音"
      }}</span>
      <div class="timer">{{ time(seconds) }}</div>
      <div class="record-status" aria-live="polite">
        <p><strong>本地已保存</strong> {{ saved }} 段</p>
        <p><strong>服务器已收到</strong> {{ uploaded }} 段</p>
        <p><strong>转写状态</strong> {{ liveStatus }}</p>
      </div>
      <div class="record-controls">
        <button v-if="!active" class="primary" @click="start">
          <Icon name="mic" />开始录音</button
        ><template v-else
          ><button class="outline" @click="pause">
            <Icon :name="paused ? 'play' : 'pause'" />{{
              paused ? "继续" : "暂停"
            }}</button
          ><button class="secondary" @click="mark">
            标记 {{ current?.markers.length || 0 }}</button
          ><button class="danger" @click="recorder?.stop()">
            <Icon name="stop" />结束并保存
          </button></template
        >
      </div>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p class="hint">
      <Icon name="alert" /><span
        >请保持屏幕常亮并使用本页面，锁屏时可能停止录音。<template
          v-if="storage"
          >（{{ storage }}）</template
        ></span
      >
    </p>
    <section class="live-transcript">
      <div class="section-heading">
        <h3>实时转写</h3>
        <button :disabled="!active || paused" @click="toggleLive">
          {{ stopLive ? "停止实时识别" : "启动实时识别" }}
        </button>
      </div>
      <p
        v-if="
          !stopLive &&
          !lesson.externalConsent &&
          state.data.capabilities.realtime
        "
        class="muted"
      >
        开启后录音时自动转写，文字同步写入逐字稿。
        <button class="outline" :disabled="allowBusy" @click="allowExternal">
          开启实时转写
        </button>
      </p>
      <p v-else-if="!stopLive && liveStatus === '实时识别未启动'" class="muted">
        录音时自动开启，文字会同步写入逐字稿
      </p>
      <p v-else class="muted">{{ liveStatus }}</p>
      <div v-if="stopLive && seconds - liveStarted >= 55 * 60" class="warning">
        本次转写接近时长上限，续接后可继续。
        <button @click="renewLive">续接</button>
      </div>
      <div v-for="(line, i) in liveLines" :key="i" class="live-line">
        <small>{{ time(line.start) }}—{{ time(line.end) }}</small>
        <p>{{ line.text }}</p>
      </div>
      <p v-if="partial" class="muted">{{ partial }}（识别中）</p>
    </section>
    <div v-if="sessions.length" class="recovery-list">
      <h3>本机录音</h3>
      <div v-for="s in sessions" :key="s.id" class="recovery-item">
        <div>
          <strong>{{ new Date(s.created).toLocaleString("zh-CN") }}</strong
          ><small>{{
            s.completed
              ? "已保存到服务器"
              : s.ended
                ? "等待继续上传"
                : "录音中断，可继续上传"
          }}</small>
        </div>
        <div class="button-row">
          <button :disabled="active || syncing" @click="recover(s)">
            {{ syncing ? "正在上传…" : "继续上传" }}</button
          ><button :disabled="active" @click="listen(s)">试听</button
          ><button :disabled="active" @click="download(s)">下载</button
          ><button
            class="danger"
            :disabled="!s.completed || active"
            @click="clear(s)"
          >
            删除本机副本
          </button>
        </div>
      </div>
      <audio v-if="preview" :src="preview" controls />
    </div>
  </section>
</template>
