<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount, onMounted } from "vue";
import {
  useRoute,
  useRouter,
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
} from "vue-router";
import {
  state,
  api,
  act,
  refresh,
  currentDate,
  liveState,
  fmt,
  size,
  taskLabel,
} from "../state";
import { confirmAction } from "../confirmation";
import Icon from "../components/Icon.vue";
import { readTranscriptTiming, remapSegments } from "../transcript-timing";
import ScoreCharts from "../components/ScoreCharts.vue";
import ReportDimension from "../components/ReportDimension.vue";
import { hundredScore, weightedScore } from "../scores";
import DocumentText from "../components/DocumentText.vue";
import Recorder from "../components/Recorder.vue";
const route = useRoute(),
  router = useRouter();
const creating = ref(route.query.new === "1");
const creatingBusy = ref(false);
const taskBusy = ref(false);
const sourceType = ref("live");

const preparation = ref<any>({ limitations: [] });
const normalizeTab = (value: unknown) =>
  ({
    overview: "analysis",
    transcript: "record",
    analysis: "analysis",
    record: "record",
    materials: "materials",
  })[String(value)] || "record";
const tab = ref(normalizeTab(route.query.tab));
const recorder = ref<InstanceType<typeof Recorder>>();
const recordingPanelOpen = ref(false);
const recycleOpen = ref(false);
const lessonListOpen = ref(false);
const merging = ref(false);
const mergeIds = ref<string[]>([]);
async function removeLesson() {
  if (recorder.value?.isRecording || liveState.active) {
    state.error = "请先结束并保存录音";
    return;
  }
  if (
    !(await confirmAction(
      "将本课堂及录音、逐字稿、资料和报告移入回收站？30天内可恢复，已发布的独立教研资源保留。",
      { title: "删除课堂", confirmText: "移入回收站", danger: true },
    ))
  )
    return;
  await act(async () => {
    await api(`/lessons/${lesson.value.id}`, "DELETE", { confirmed: true });
    await refresh();
    await router.push("/lessons");
  }, "课堂已移入回收站，30天内可恢复");
}
async function restoreLesson(id: string) {
  await act(async () => {
    await api(`/lessons/${id}/restore`, "POST", { confirmed: true });
    await refresh();
    await router.push(`/lessons/${id}`);
  }, "课堂及关联资料已恢复");
}
async function transcribeFile(f: any) {
  if (
    !(await confirmAction(
      "将对这份录音进行语音转写并使用账号额度。已有逐字稿会保留，完成后可核对并采用新结果。继续？",
      { title: "转写课堂录音", confirmText: "开始转写" },
    ))
  )
    return;
  audioId.value = f.id;
  await task("asr");
  tab.value = "record";
}
async function mergeRecordings() {
  if (merging.value || mergeIds.value.length < 2) return;
  if (
    !(await confirmAction(
      "按下方列表顺序合并勾选的录音并转写，将使用账号额度；原录音和当前逐字稿均保留。继续？",
      { title: "合并并转写录音", confirmText: "合并并转写" },
    ))
  )
    return;
  merging.value = true;
  await act(async () => {
    if (!(await ensureExternalConsent())) return false;
    await api(`/lessons/${lesson.value.id}/merge-recordings`, "POST", {
      fileIds: audios.value
        .filter((f: any) => mergeIds.value.includes(f.id))
        .map((f: any) => f.id),
      confirmed: true,
    });
    await refresh();
    mergeIds.value = [];
  }, "合并录音已保存，转写状态见课堂实录");
  merging.value = false;
}
function downloadTranscript() {
  const url = URL.createObjectURL(
    new Blob([lesson.value.transcript], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${lesson.value.title}-当前逐字稿.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const form = ref({
  teacher: "",
  subject: state.user.subjects[0] || "",
  title: "",
  date: currentDate(),
  school: "",
  grade: "",
  stage: state.user.stage || "",
  edition: "",
  className: "",
  teachingType: "",
});
try {
  const last = JSON.parse(
    localStorage.getItem(`review-defaults:${state.user.id}`) || "{}",
  );
  Object.assign(form.value, {
    school: last.school || "",
    grade: last.grade || "",
    stage: state.user.stage || last.stage || "",
    edition: last.edition || "",
    className: last.className || "",
    teachingType: last.teachingType || "",
  });
} catch {
  /* 常用值损坏时回退为空，不影响新建课堂。 */
}
const lesson = computed(() =>
  state.data.lessons.find((l: any) => l.id === route.params.id),
);
const lessons = computed(() =>
  state.data.lessons
    .filter((l: any) =>
      `${l.title}${l.teacher}${l.school}${l.subject}`.includes(state.search),
    )
    .slice()
    .reverse(),
);
const files = computed(() =>
  state.data.files.filter(
    (f: any) =>
      f.lessonId === lesson.value?.id && f.kind !== "chunk" && !f.deleted,
  ),
);
const audios = computed(() =>
  files.value.filter((f: any) => f.kind === "audio"),
);
const tasks = computed(() =>
  state.data.tasks
    .filter((t: any) => t.lessonId === lesson.value?.id)
    .slice()
    .reverse(),
);
const reports = computed(() =>
  state.data.reports
    .filter((r: any) => r.lessonId === lesson.value?.id)
    .slice()
    .reverse(),
);
const report = computed(() => reports.value[0]);
const selectedReport = ref("");
const shownReport = computed(
  () =>
    reports.value.find((r: any) => r.id === selectedReport.value) ||
    report.value,
);
// 这个 watch 是 immediate 的，必须在它之前初始化，否则 setup 阶段会读未初始化的 const。
const findingLines = (items: any[] | undefined) =>
  (items || [])
    .map((item) => (typeof item === "string" ? item : item?.text || ""))
    .join("\n");
const transcript = ref("");
const version = ref(0);
const transcriptDirty = ref(false);
const timingDirty = ref(false);
const timing = ref("[]");
const timingAudioId = ref("");
// 保存草稿期间禁用重复提交，并在 409 后保留本页修改供用户选择。
const saving = ref(false);
const conflictDraft = ref(false);
const remoteChanged = ref(false);
let syncedText = "";
const reportAudio = computed(() =>
  audios.value.find(
    (f: any) => f.id === shownReport.value?.sourceSnapshot.audioFileId,
  ),
);
const templateId = ref(state.data.templates[0]?.id || "");
const materialIds = ref<string[]>([]);
const audioId = ref("");
const kind = ref("transcript");
const progress = ref(false);
const incompleteDocument = (f: any) =>
  [
    "needed",
    "queued",
    "running",
    "finishing",
    "failed",
    "partial",
    "blocked",
  ].includes(f.ocrStatus);
const documentIssue = computed(() =>
  (state.data.files || []).some(
    (f: any) =>
      !f.deleted &&
      (f.lessonId === lesson.value?.id || materialIds.value.includes(f.id)) &&
      incompleteDocument(f),
  ),
);
const uploadInput = ref<HTMLInputElement>();
async function publishDesign(f: any) {
  if (
    !(await confirmAction(
      "确认将这份本课教案复制到优秀教学设计库并按学科共享？请先确认内容适合公开教研使用。",
      { title: "发布优秀教学设计", confirmText: "发布并共享" },
    ))
  )
    return;
  await act(async () => {
    await api(`/files/${f.id}/publish-design`, "POST", { confirmed: true });
    await refresh();
  }, "已发布到优秀教学设计库，课堂原件仍保留");
}
function chooseUpload(value: string) {
  kind.value = value;
  uploadInput.value?.click();
}
const clockNow = ref(Date.now());
const progressTimer = window.setInterval(() => {
  clockNow.value = Date.now();
}, 1000);
onBeforeUnmount(() => window.clearInterval(progressTimer));
const latestAsr = computed(
  () =>
    tasks.value
      .filter((t: any) => t.kind === "asr")
      .slice()
      .sort((a: any, b: any) => b.created.localeCompare(a.created))[0],
);
const asrElapsed = computed(() =>
  latestAsr.value
    ? Math.max(
        0,
        Math.floor(
          ((latestAsr.value.finished
            ? Date.parse(latestAsr.value.finished)
            : clockNow.value) -
            Date.parse(latestAsr.value.created)) /
            1000,
        ),
      )
    : 0,
);
watch(
  () => latestAsr.value?.status,
  (status, previous) => {
    if (status === "succeeded" && previous && previous !== "succeeded")
      state.notice = "语音转写已完成，可打开逐字稿查看与校对";
  },
);
// 录音页的“补充外部处理许可”与 AI 分析页的“费用确认”必须分开，
// 否则勾了前者会把后者的合规确认静默预勾选。

// 报告修订的基线版本单独保存，自动刷新只更新展示版本，不改草稿基线。
const editBaseVersion = ref(0);
const editSummary = ref("");
const editDimensions = ref<any[]>([]),
  editHighlights = ref(""),
  editIssues = ref(""),
  editSuggestions = ref("");
const lines = (s: string) =>
  s
    .split("\n")
    .map((v) => v.trim())
    .filter(Boolean);
const editReason = ref("");
const reasonInput = ref<HTMLInputElement>();
const revisions = ref<any[]>([]);
const syncDialog = ref(false);
const syncFiles = ref<string[]>([]);
const libraryId = ref("");
const libraries = ref<{ id: string; name: string }[]>([]);
async function openSync() {
  await act(async () => {
    await api(`/lessons/${lesson.value.id}/prepare-sync`, "POST", {
      reportId: shownReport.value.id,
    });
    await refresh();
  });
  syncFiles.value = [
    ...files.value
      .filter((f: any) => ["audio", "transcript", "design"].includes(f.kind))
      .map((f: any) => f.id),
    shownReport.value.id,
  ];
  confirmed.value = false;
  libraryId.value = state.data.ima.defaultLibraryId || "";
  syncDialog.value = true;
  if (state.data.capabilities.ima)
    await act(async () => {
      libraries.value = await api("/ima/libraries");
    });
}
async function sendSync() {
  await act(async () => {
    if (!confirmed.value) throw new Error("请确认待同步清单");
    await api("/ima/sync", "POST", {
      lessonId: lesson.value.id,
      libraryId: libraryId.value,
      fileIds: syncFiles.value,
      confirmed: true,
      key: crypto.randomUUID(),
    });
    await refresh();
    syncDialog.value = false;
  }, "已提交手动同步，可在IMA页面查看逐文件回读状态");
}
const confirmed = ref(false);
const audio = ref<HTMLAudioElement>();
const seconds = ref(0);
watch(
  () => route.query.new,
  (v) => (creating.value = v === "1"),
);
watch(
  () => route.query.tab,
  (v) => {
    if (v) tab.value = normalizeTab(v);
  },
);
// 任务在后台完成后，切回报告页立即取最新数据，避免看到空白报告。
watch(tab, (v) => {
  if (v === "analysis") void act(() => refresh());
});
let lastLessonId = "";
// 切换课堂才重置整页状态；同一课堂的版本推进只更新未被编辑的字段。
// 旧实现把 id 与 version 放在同一个监听里，导致轮询一刷新就重置报告与音频选择、
// 覆盖人工时间码；脏稿时又连带跳过 version，使保存永久 409。
watch(
  () => lesson.value?.id || "",
  (id) => {
    if (!id || id === lastLessonId) return;
    lastLessonId = id;
    transcriptDirty.value = false;
    timingDirty.value = false;
    remoteChanged.value = false;
    conflictDraft.value = false;
    transcript.value = lesson.value?.transcript || "";
    syncedText = transcript.value;
    version.value = lesson.value?.version || 0;
    timing.value = JSON.stringify(lesson.value?.segments || [], null, 2);
    timingAudioId.value = lesson.value?.audioFileId || "";
    selectedReport.value = "";
    audioId.value = audios.value[0]?.id || "";
  },
  { immediate: true },
);
watch(
  () => lesson.value?.version ?? -1,
  () => {
    const l = lesson.value;
    if (!l) return;
    // 版本号必须始终跟随服务端，否则保存会被永久判为冲突。
    version.value = l.version;
    if (!transcriptDirty.value) {
      transcript.value = l.transcript || "";
      syncedText = transcript.value;
      remoteChanged.value = false;
    } else if ((l.transcript || "") !== syncedText) {
      // 编辑期间服务端被别的标签页或识别任务改写：提示，不静默覆盖用户输入。
      remoteChanged.value = true;
    }
    if (!timingDirty.value) {
      timing.value = JSON.stringify(l.segments || [], null, 2);
      timingAudioId.value = l.audioFileId || "";
    }
    if (
      !audioId.value ||
      !audios.value.some((f: any) => f.id === audioId.value)
    )
      audioId.value = audios.value[0]?.id || "";
  },
);
watch(
  () => shownReport.value?.id,
  () => {
    editSummary.value = shownReport.value?.evaluation.summary || "";
    editDimensions.value = JSON.parse(
      JSON.stringify(shownReport.value?.evaluation.dimensions || []),
    );
    editHighlights.value = findingLines(
      shownReport.value?.evaluation.highlights,
    );
    editIssues.value = findingLines(shownReport.value?.evaluation.issues);
    editSuggestions.value =
      shownReport.value?.evaluation.suggestions.join("\n") || "";
    // 修订提交必须使用“开始编辑时的版本”，否则自动刷新会把新版本号配上旧草稿，
    // 静默覆盖另一个标签页刚保存的结论。
    editBaseVersion.value = shownReport.value?.version || 0;
    revisions.value = [];
  },
  { immediate: true },
);
async function ensureExternalConsent() {
  if (lesson.value.externalConsent || state.user.externalAllowed) return true;
  if (
    !(await confirmAction(
      "语音识别和AI评课会将本次所需课堂内容发送给所选服务商，并使用账号额度。请确认已获得必要许可。同意后用于后续课堂，可在我的设置中撤销。",
      { title: "使用外部 AI 服务", confirmText: "同意并继续" },
    ))
  )
    return false;
  await api("/account/external-consent", "PUT", { allowed: true });
  await refresh();
  return true;
}
async function loadPreparation() {
  const lid = lesson.value?.id;
  if (!lid) return;
  const prepared = await api(`/lessons/${lid}/preparation`);
  if (lesson.value?.id !== lid) return;
  preparation.value = prepared;
  templateId.value = prepared.templateId || "";
  materialIds.value = prepared.materialIds;
}
async function removeFile(fileId: string) {
  if (
    !(await confirmAction("删除这份文件？已被报告引用的资料会受保护。", {
      title: "删除课堂文件",
      confirmText: "删除文件",
      danger: true,
    }))
  )
    return;
  await act(async () => {
    await api(`/files/${fileId}`, "DELETE", { confirmed: true });
    await refresh();
  }, "文件已删除");
}
async function retryPreparation() {
  await act(async () => {
    if (!(await ensureExternalConsent())) return false;
    await api(`/lessons/${lesson.value.id}/prepare-source`, "POST", {});
    await refresh();
  });
}
const workflowStatus = computed(() => {
  if (progress.value) return "上传中";
  if (
    tasks.value.some(
      (t: any) =>
        ["queued", "running"].includes(t.status) && t.kind === "evaluation",
    )
  )
    return "AI分析中";
  if (
    tasks.value.some(
      (t: any) => ["queued", "running"].includes(t.status) && t.kind === "asr",
    )
  )
    return "转写中";
  if (report.value) return "报告已生成";
  if (lesson.value?.transcript?.trim()) return "待评课";
  // V1.0 旧课堂可能已有录音但从未成功转写；要能继续转写，而不是被当成“尚未选来源”。
  if (
    lesson.value &&
    (lesson.value.audioFileId || lesson.value.sourceFileId) &&
    lesson.value.sourceType !== "transcript"
  )
    return "等待转写";
  if (lesson.value?.sourceType === "live") return "等待录音";
  return lesson.value?.sourceType ? "等待上传" : "等待选择来源";
});
watch(
  () => lesson.value?.id,
  () => {
    lessonListOpen.value = false;
    if (!lesson.value) return;
    kind.value = lesson.value.sourceType === "audio" ? "audio" : "transcript";
    tab.value = route.query.tab
      ? normalizeTab(route.query.tab)
      : report.value || lesson.value.transcript?.trim()
        ? "analysis"
        : "record";
    recordingPanelOpen.value =
      lesson.value.sourceType === "live" && !audios.value.length;
    mergeIds.value = [];
    void act(loadPreparation);
  },
  { immediate: true },
);
watch(
  () =>
    (state.data.files || [])
      .filter((f: any) => f.ocrStatus)
      .map((f: any) => `${f.id}:${f.ocrStatus}`)
      .join("|"),
  async (_value, previous) => {
    const lid = lesson.value?.id;
    if (!lid) return;
    try {
      const prepared = await api(`/lessons/${lid}/preparation`);
      if (lesson.value?.id !== lid) return;
      preparation.value = prepared;
      // 识别完成后补入新就绪资料，不覆盖教师已选择的评价模板和参考顺序。
      const selected = materialIds.value.filter(
        (id: string) =>
          !incompleteDocument(
            state.data.files.find((f: any) => f.id === id) || {},
          ),
      );
      const previousStates = new Map(
        (previous || "").split("|").map((entry: string) => {
          const [id, status] = entry.split(":");
          return [id, status] as const;
        }),
      );
      const newlyReady = new Set(
        state.data.files
          .filter(
            (f: any) =>
              f.ocrStatus === "succeeded" &&
              previousStates.has(f.id) &&
              previousStates.get(f.id) !== "succeeded",
          )
          .map((f: any) => f.id),
      );
      materialIds.value = [
        ...new Set([
          ...selected,
          ...prepared.materialIds.filter((id: string) => newlyReady.has(id)),
        ]),
      ].slice(0, 5);
    } catch {
      /* 瞬时网络失败保留当前选择，下一次识别状态更新或重新进入时再读取。 */
    }
  },
);
async function create() {
  if (creatingBusy.value) return;
  creatingBusy.value = true;
  await act(async () => {
    const l = await api("/lessons", "POST", {
      ...form.value,
      sourceType: sourceType.value,
    });
    localStorage.setItem(
      `review-defaults:${state.user.id}`,
      JSON.stringify(form.value),
    );
    await refresh();
    creating.value = false;
    await router.push(`/lessons/${l.id}`);
    tab.value = "record";
    recordingPanelOpen.value = sourceType.value === "live";
    kind.value = sourceType.value === "audio" ? "audio" : "transcript";
  }, "课堂已创建，请准备课堂内容");
  creatingBusy.value = false;
}
// 校对通常只改错别字或标点，精确子串匹配会把整段时间码判为“无法对应”。
// 这里忽略空白与标点比较，并把命中位置映射回原文，尽量保留已核对的时间定位。
async function saveTranscript(force = false) {
  if (saving.value) return;
  if (remoteChanged.value && !force) {
    conflictDraft.value = true;
    state.error = "";
    state.notice = "";
    return;
  }
  if (!transcript.value.trim()) {
    if (
      !(await confirmAction(
        "确定清空本课堂逐字稿吗？录音定位关联也会一并移除，原始录音文件仍保留。",
        { title: "清空逐字稿", confirmText: "清空逐字稿", danger: true },
      ))
    )
      return;
  }
  saving.value = true;
  const submitted = transcript.value;
  let dropped = 0;
  // 版本冲突单独处理：保留草稿并给出“用我的内容覆盖 / 放弃我的修改”两个出口，
  // 而不是按旧提示让用户刷新——刷新恰好是唯一会丢稿的动作。
  try {
    const decoded = readTranscriptTiming(timing.value, lesson.value.segments);
    if (decoded.recovered) timingAudioId.value = lesson.value.audioFileId || "";
    const remapped = remapSegments(decoded.segments, transcript.value);
    dropped = remapped.dropped.length;
    if (
      dropped &&
      !force &&
      !(await confirmAction(
        `${dropped} 处文字修改较大，暂时无法对应原录音位置。继续保存将保留文字，但这些位置将无法点击跳转录音。是否继续？`,
        { title: "保存校对内容", confirmText: "保存校对" },
      ))
    ) {
      saving.value = false;
      return;
    }
    state.error = "";
    state.notice = "";
    await api(`/lessons/${lesson.value.id}/transcript`, "PUT", {
      text: transcript.value,
      version: version.value,
      segments: remapped.kept,
      // 只有完全未改动的识别片段沿用自动识别来源；人工调整后的对应关系标为校对结果。
      timingSource: remapped.kept.length
        ? lesson.value.timingSource === "asr" &&
          JSON.stringify(remapped.kept) ===
            JSON.stringify(lesson.value.segments)
          ? "asr"
          : "manual"
        : "none",
      audioFileId: remapped.kept.length ? timingAudioId.value || null : null,
      confirmEmpty: !transcript.value.trim(),
    });
    syncedText = submitted;
    // 只清掉已提交内容的脏标记；保存期间新输入的文字继续保留为待保存。
    if (transcript.value === submitted) transcriptDirty.value = false;
    timingDirty.value = false;
    remoteChanged.value = false;
    conflictDraft.value = false;
    localStorage.removeItem(`review-draft:${lesson.value.id}`);
    await refresh();
    version.value = lesson.value.version;
    if (transcript.value !== submitted) {
      transcriptDirty.value = true;
      state.notice = "已保存提交前的版本；保存期间新输入的文字仍待保存";
    } else if (dropped)
      state.notice = `逐字稿已保存；${dropped} 处录音定位因文字修改较大而取消，正文已完整保留`;
    else
      state.notice = decoded.recovered
        ? "逐字稿已保存，已恢复使用课堂原有的录音定位信息"
        : "逐字稿已保存，修改历史已记录";
  } catch (e) {
    const message = e instanceof Error ? e.message : "保存失败";
    state.error = message;
    if (/已在别处修改|空内容/.test(message)) {
      // 草稿写入本地，刷新或误关标签页后仍能找回。
      localStorage.setItem(
        `review-draft:${lesson.value.id}`,
        JSON.stringify({ text: transcript.value, at: Date.now() }),
      );
      try {
        await refresh();
      } catch {
        /* 刷新失败时保持当前版本号，下次保存仍会提示冲突。 */
      }
      remoteChanged.value = true;
      conflictDraft.value = true;
      state.error = `${message}。您的修改仍保留在编辑框中，可先复制备份，再选择“以我的内容覆盖”或“放弃我的修改”。`;
    } else if (/时间码/.test(message)) {
      // 时间码格式或内容校验失败时保留编辑内容，交由用户修正。
    }
  } finally {
    saving.value = false;
  }
}
function adoptDraft() {
  remoteChanged.value = false;
  void saveTranscript(true);
}
function discardDraft() {
  transcript.value = lesson.value?.transcript || "";
  syncedText = transcript.value;
  timing.value = JSON.stringify(lesson.value?.segments || [], null, 2);
  transcriptDirty.value = false;
  timingDirty.value = false;
  remoteChanged.value = false;
  conflictDraft.value = false;
}
// 「用于逐字稿」会覆盖正文并清除时间码，属不可逆操作，必须先确认。
async function importTranscript(f: any) {
  const existing = (lesson.value.transcript || "").trim();
  if (
    existing &&
    !(await confirmAction(
      "本课堂已有逐字稿。导入会替换正文，并取消当前录音定位关联（原内容可在修改历史中找回）。确认导入？",
      { title: "使用另一份逐字稿", confirmText: "采用并替换" },
    ))
  )
    return;
  await act(async () => {
    const r = await api(
      `/lessons/${lesson.value.id}/import-transcript`,
      "POST",
      {
        fileId: f.id,
        version: lesson.value.version,
        overwrite: !!existing,
      },
    );
    await refresh();
    transcript.value = lesson.value.transcript || "";
    syncedText = transcript.value;
    version.value = lesson.value.version;
    timing.value = JSON.stringify(lesson.value.segments || [], null, 2);
    timingAudioId.value = lesson.value.audioFileId || "";
    transcriptDirty.value = false;
    timingDirty.value = false;
    tab.value = "record";
    if (r?.unchanged) state.notice = "该文件内容与当前逐字稿一致，未做改动";
  }, "逐字稿已导入，可继续校对");
}
// 修改历史原先只能看原始 JSON，误删后无处恢复；这里把旧版本载回编辑框，
// 仍需教师点“保存校对”才落库，并照常留下新的修改记录。
function restoreRevision(r: any) {
  const before = r.before || {};
  transcript.value = before.text || "";
  timing.value = JSON.stringify(before.segments || [], null, 2);
  transcriptDirty.value = true;
  timingDirty.value = true;
  state.error = "";
  state.notice = "已载入该历史版本到编辑框，确认无误后请点击保存校对";
}
// 任务行原本只切到报告页，多份报告时会打开“最新或上次选中”的那份；
// 改为精确选中该任务生成的报告，避免看错版本。
function openTaskReport(t: any) {
  if (t.reportId && reports.value.some((r: any) => r.id === t.reportId))
    selectedReport.value = t.reportId;
  tab.value = "analysis";
}
async function upload(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  if (kind.value === "audio" && !(await ensureExternalConsent())) {
    input.value = "";
    return;
  }
  progress.value = true;
  await act(async () => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("kind", kind.value);
    await api(`/lessons/${lesson.value.id}/files`, "POST", fd);
    await refresh();
    await loadPreparation();
    tab.value = ["audio", "transcript"].includes(kind.value)
      ? "record"
      : "materials";
  }, "文件已保存到本课堂，已有逐字稿会保留");
  progress.value = false;
  input.value = "";
}
async function task(type: "evaluation" | "asr") {
  if (taskBusy.value) return;
  taskBusy.value = true;
  const submitted = await act(async () => {
    if (!(await ensureExternalConsent())) return false;
    await api("/tasks", "POST", {
      lessonId: lesson.value.id,
      kind: type,
      fileId: type === "asr" ? audioId.value : undefined,
      materialIds: materialIds.value,
      key: crypto.randomUUID(),
      externalConfirmed: true,
    });
    await refresh();
    tab.value = type === "asr" ? "record" : "analysis";
  }, "任务已提交，处理进度见下方列表；可离开页面");
  taskBusy.value = false;
  return submitted;
}
// 转写已付费完成、但因逐字稿在此期间被修改而未落库时，由用户确认后采用。
async function adoptAsr(t: any) {
  if (
    !(await confirmAction(
      "采用后会用本次识别结果替换当前逐字稿和录音定位，原内容仍保留在修改历史中。确认采用？",
      { title: "采用转写结果", confirmText: "采用并替换" },
    ))
  )
    return;
  await act(async () => {
    await api(`/tasks/${t.id}/apply-asr`, "POST", {
      version: version.value,
      confirmed: true,
    });
    await refresh();
    version.value = lesson.value.version;
    transcript.value = lesson.value.transcript || "";
    syncedText = transcript.value;
    transcriptDirty.value = false;
    timing.value = JSON.stringify(lesson.value.segments || [], null, 2);
    timingAudioId.value = lesson.value.audioFileId || "";
    timingDirty.value = false;
  }, "已采用转写结果，可在课堂实录中继续校对");
}
// 提交结果未知时，腾讯可能已计费。给用户一个补查入口：填入腾讯控制台的任务号，
// 服务端据此接续轮询，而不是盲目重新提交（会重复收费）。
const remoteTaskId = ref("");
async function retryTask(t: any) {
  await act(
    async () => {
      const body: any = { confirmed: true, key: crypto.randomUUID() };
      if (t.status === "submission_unknown") {
        if (!/^\d+$/.test(remoteTaskId.value.trim()))
          throw new Error(
            "请先填写腾讯控制台的数字任务编号；若确认该次未提交成功，请先替换主来源再重新转写，避免重复计费",
          );
        body.remoteTaskId = Number(remoteTaskId.value.trim());
      }
      await api(`/tasks/${t.id}/retry`, "POST", body);
      remoteTaskId.value = "";
      await refresh();
    },
    t.status === "submission_unknown" ? "已接入腾讯任务，正在核对识别结果" : "",
  );
}
function seek(e: any) {
  const r = shownReport.value;
  if (!r?.evaluation.timingAvailable || e.segment === null) return;
  const segment = r.sourceSnapshot.segments[e.segment];
  if (segment && audio.value) {
    audio.value.currentTime = segment.start;
    seconds.value = segment.start;
    void audio.value.play().catch(() => {});
  }
}
async function downloadReport() {
  await act(async () => {
    const r = await fetch(`/api/reports/${shownReport.value.id}/export`);
    if (!r.ok) throw new Error("报告下载失败，请重新登录后重试");
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${shownReport.value.title}-评课报告.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });
}
const displayTime = (n: number) =>
  `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
const findingText = (item: any) =>
  typeof item === "string" ? item : item?.text || "";
const findingDimension = (item: any) => {
  if (!item || typeof item === "string") return "";
  return (
    shownReport.value?.template.dimensions.find(
      (x: any) => x.key === item.dimensionKey,
    )?.label ||
    item.dimensionKey ||
    ""
  );
};
const findingEvidence = (item: any) =>
  typeof item === "string" ? [] : item?.evidence || [];
const evidenceLabel = (evidence: any) => {
  const r = shownReport.value;
  const index = evidence?.segment;
  const segment =
    r?.evaluation.timingAvailable &&
    index !== null &&
    index !== undefined &&
    Number.isInteger(index)
      ? r.sourceSnapshot?.segments?.[index]
      : null;
  return segment ? displayTime(segment.start) : "原文引用 · 无时间定位";
};
const templateSub = (dimensionKey: string, subKey: string) =>
  shownReport.value?.template.dimensions
    .find((x: any) => x.key === dimensionKey)
    ?.subdimensions?.find((x: any) => x.key === subKey);
// 修订框按行编辑文字；条目数量没变时保留原维度归属和证据，避免一次改字就丢证据。
const mergeFindings = (next: string[], original: any[]) => {
  if (!Array.isArray(original) || original.length !== next.length) return next;
  return next.map((text, index) =>
    typeof original[index] === "string"
      ? text
      : { ...original[index], text },
  );
};
// 未保存的校对稿是最容易被误操作丢掉的数据：离开页面、切课堂、关标签页都要拦一次。
const hasUnsavedDraft = () =>
  (transcriptDirty.value || timingDirty.value) && !!lesson.value;
function preserveDraft() {
  try {
    localStorage.setItem(
      `review-draft:${lesson.value.id}`,
      JSON.stringify({
        text: transcript.value,
        timing: timing.value,
        at: Date.now(),
      }),
    );
    return true;
  } catch {
    state.error =
      "暂时无法在本机保留校对草稿，请先保存校对或复制文字后再离开。";
    return false;
  }
}
const beforeUnload = (e: BeforeUnloadEvent) => {
  if (!hasUnsavedDraft()) return;
  preserveDraft();
  e.preventDefault();
  e.returnValue = "";
};
async function leaveTranscript() {
  if (!hasUnsavedDraft()) return true;
  const accepted = await confirmAction(
    "逐字稿校对内容尚未保存，离开将保留本机草稿。确认离开？",
    { title: "离开校对页面", confirmText: "保留草稿并离开" },
  );
  return accepted && preserveDraft();
}
onBeforeRouteLeave(leaveTranscript);
onBeforeRouteUpdate(
  (to, from) => to.params.id === from.params.id || leaveTranscript(),
);
onMounted(async () => {
  window.addEventListener("beforeunload", beforeUnload);
  // 恢复上次未保存的冲突草稿；只有确有内容且与服务端不同才提示。
  const raw = localStorage.getItem(`review-draft:${route.params.id}`);
  if (raw) {
    try {
      const draft = JSON.parse(raw);
      if (draft?.text && draft.text !== (lesson.value?.transcript || "")) {
        if (
          await confirmAction(
            "检测到本课堂有未保存的校对草稿（可能来自版本冲突或误关页面），是否载入编辑框？",
            { title: "恢复未保存的校对稿", confirmText: "载入草稿" },
          )
        ) {
          transcript.value = draft.text;
          if (draft.timing) timing.value = draft.timing;
          transcriptDirty.value = true;
          remoteChanged.value = true;
          conflictDraft.value = true;
        } else
          state.notice =
            "未载入校对草稿，草稿仍保留在本机，下次打开课堂可继续恢复";
      }
    } catch {
      state.error =
        "本机校对草稿暂时无法读取，原始草稿仍保留；您可以先查看服务器已保存的课堂内容。";
    }
  }
});
onBeforeUnmount(() => {
  audio.value?.pause();
  window.removeEventListener("beforeunload", beforeUnload);
});
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>课堂档案</h1>
      <p>记录课堂实录、教学设计与每一份专业反馈。</p>
    </div>
    <div class="button-row">
      <button @click="recycleOpen = !recycleOpen">
        回收站（{{ state.data.recycledLessons?.length || 0 }}）
      </button>
      <button class="primary" @click="creating = true">
        <Icon name="plus" />新建课堂
      </button>
    </div>
  </div>
  <section v-if="recycleOpen" class="panel">
    <h2>课堂回收站</h2>
    <p>删除后30天内可恢复全部关联资料，超过恢复期需联系管理员处理保留档案。</p>
    <p v-if="!state.data.recycledLessons?.length" class="muted">回收站为空</p>
    <div
      v-for="item in state.data.recycledLessons || []"
      :key="item.id"
      class="file-row"
    >
      <div>
        <strong>{{ item.title }} · {{ item.teacher }}</strong
        ><small
          >删除于 {{ fmt(item.deletedAt) }} · 可恢复至
          {{ fmt(item.restoreUntil) }}</small
        >
      </div>
      <button
        :disabled="Date.parse(item.restoreUntil) < Date.now()"
        @click="restoreLesson(item.id)"
      >
        恢复课堂
      </button>
    </div>
  </section>
  <section v-if="creating" class="panel create-panel">
    <div class="section-heading">
      <h2>新建听课记录</h2>
      <button @click="creating = false">取消</button>
    </div>
    <div class="source-choices" role="radiogroup" aria-label="课堂内容来源">
      <button
        v-for="[value, title, description] in [
          ['live', '现场录音', '现场记录课堂，结束后自动准备逐字稿'],
          ['audio', '上传已有录音', '上传音频，系统自动转写'],
          ['transcript', '上传已有逐字稿', '直接解析文字，无需录音和语音识别'],
        ]"
        :key="value"
        type="button"
        role="radio"
        :aria-checked="sourceType === value"
        :class="['source-choice', { selected: sourceType === value }]"
        @click="sourceType = value"
      >
        <strong>{{ title }}</strong
        ><small>{{ description }}</small>
      </button>
    </div>
    <form @submit.prevent="create" class="form-grid">
      <label
        >授课教师 *<input
          v-model="form.teacher"
          required
          maxlength="200"
          placeholder="教师姓名" /></label
      ><label
        >学科 *<select v-model="form.subject">
          <option v-for="s in state.data.subjects" :key="s">{{ s }}</option>
        </select></label
      ><label>学段<select v-model="form.stage">
        <option value="">请选择学段</option>
        <option>小学</option><option>初中</option><option>高中</option><option>中职</option>
      </select></label>
      <label class="span-2"
        >课题 *<input
          v-model="form.title"
          required
          maxlength="200"
          placeholder="本节课的课题" /></label
      ><label>听课日期<input v-model="form.date" type="date" required /></label>
      <details class="span-2">
        <summary>补充学校、年级等信息（可选）</summary>
        <div class="form-grid">
          <label
            >学校<input
              v-model="form.school"
              maxlength="100"
              placeholder="选填" /></label
          >
          <label
            >教材版本 / 出版社<input
              v-model="form.edition"
              maxlength="100"
              placeholder="选填，用于匹配教材资源"
          /></label>
          <label
            >年级<input
              v-model="form.grade"
              maxlength="40"
              placeholder="选填" /></label
          ><label
            >班级<input
              v-model="form.className"
              maxlength="40"
              placeholder="选填" /></label
          ><label
            >教学类型<input
              v-model="form.teachingType"
              maxlength="40"
              placeholder="选填，如新授课"
          /></label>
        </div>
      </details>
      <div class="form-action">
        <button class="primary" :disabled="creatingBusy">
          {{ creatingBusy ? "正在创建…" : "创建并进入课堂" }}
          <Icon name="next" />
        </button>
      </div>
    </form>
  </section>
  <div v-if="!creating" class="classroom-layout">
    <aside
      class="panel lesson-list"
      :class="{ 'lesson-list-collapsed': lesson && !lessonListOpen }"
    >
      <div class="section-heading">
        <h2>我的课堂</h2>
        <span class="count">{{ lessons.length }}</span>
        <button
          v-if="lesson"
          class="mobile-lesson-toggle"
          :aria-expanded="lessonListOpen"
          aria-controls="classroom-lesson-list"
          @click="lessonListOpen = !lessonListOpen"
        >
          {{ lessonListOpen ? "收起课堂列表" : "切换课堂" }}
        </button>
      </div>
      <div id="classroom-lesson-list" class="lesson-list-body">
        <div class="list-search">
          <Icon name="search" /><input
            v-model="state.search"
            aria-label="搜索课堂"
            placeholder="搜索教师 / 课题 / 学校"
          />
        </div>
        <p v-if="!lessons.length" class="empty compact">
          还没有课堂，点击右上角新建。
        </p>
        <RouterLink
          v-for="l in lessons"
          :key="l.id"
          :to="`/lessons/${l.id}`"
          :class="['class-list-item', { selected: l.id === lesson?.id }]"
          ><div class="subject-square"><Icon name="book" /></div>
          <div>
            <h3>{{ l.title }}</h3>
            <p>{{ l.teacher }} · {{ l.subject }}</p>
            <small>{{ l.date }} · {{ l.school || "学校未填写" }}</small>
          </div></RouterLink
        >
      </div>
    </aside>
    <div v-if="lesson" class="classroom-content">
      <section class="panel lesson-banner">
        <div class="subject-emblem"><Icon name="book" :size="35" /></div>
        <div>
          <div class="title-line">
            <h2>{{ lesson.title }}</h2>
            <button
              class="danger"
              :disabled="
                progress || taskBusy || merging || recorder?.isRecording
              "
              @click="removeLesson"
            >
              删除课堂
            </button>
            <span class="badge green">{{ workflowStatus }}</span>
          </div>
          <p>
            {{ lesson.teacher }} · {{ lesson.school || "学校未填写" }} ·
            {{ lesson.stage || "学段未填写" }} · {{ lesson.grade || "年级未填写" }} · {{ lesson.subject }} ·
            {{ lesson.date }}
          </p>
        </div>
      </section>
      <section class="panel workflow-card" aria-live="polite">
        <div class="section-heading">
          <h3>{{ workflowStatus }}</h3>
          <button
            v-if="
              lesson.transcript?.trim() &&
              !report &&
              tab !== 'analysis' &&
              workflowStatus !== 'AI分析中'
            "
            class="outline"
            @click="tab = 'analysis'"
          >
            前往AI评课</button
          ><button
            v-if="report && tab !== 'analysis'"
            @click="tab = 'analysis'"
          >
            查看报告
          </button>
        </div>
        <p v-if="workflowStatus === '转写中' || workflowStatus === 'AI分析中'">
          系统正在处理，离开页面后仍会继续。
        </p>
        <p v-if="workflowStatus === '等待转写'">
          课堂录音已在服务器上，但还没有逐字稿。补做转写会产生语音识别用量，确认后才会开始。
        </p>
        <div v-if="workflowStatus === '等待转写'" class="button-row">
          <button :disabled="taskBusy" @click="retryPreparation">
            继续转写</button
          ><button @click="tab = 'record'">自己上传逐字稿</button>
        </div>
        <p v-if="progress">正在上传与解析，请暂时保持此页面打开。</p>
        <div
          v-if="lesson.preparationError && !lesson.transcript?.trim()"
          class="warning"
        >
          {{ lesson.preparationError }}
          <button @click="retryPreparation">重试内容准备</button>
        </div>
      </section>
      <div class="tabs" role="tablist">
        <button
          v-for="[v, n] in [
            ['record', '课堂实录'],
            ['materials', '参考材料'],
            ['analysis', 'AI评课'],
          ]"
          :key="v"
          role="tab"
          :aria-selected="tab === v"
          :class="{ active: tab === v }"
          @click="tab = v"
        >
          {{ n }}
        </button>
      </div>
      <section
        v-if="
          latestAsr &&
          (['queued', 'running'].includes(latestAsr.status) ||
            (!lesson.transcript?.trim() &&
              (!latestAsr.fileId ||
                latestAsr.fileId ===
                  (lesson.audioFileId || lesson.sourceFileId))))
        "
        class="panel"
        role="status"
        aria-live="polite"
      >
        <div class="section-heading">
          <h3>语音转写 · {{ taskLabel(latestAsr.status) }}</h3>
          <span
            >已耗时 {{ Math.floor(asrElapsed / 60) }}分{{
              asrElapsed % 60
            }}秒</span
          >
        </div>
        <p v-if="['queued', 'running'].includes(latestAsr.status)">
          {{
            latestAsr.status === "queued"
              ? "排队等待处理"
              : latestAsr.stage || "识别中，正在等待语音服务返回结果"
          }}。可离开页面，返回后继续查看。
        </p>
        <p v-if="latestAsr.totalParts">
          已识别 {{ latestAsr.completedParts || 0 }} /
          {{ latestAsr.totalParts }} 段
        </p>
        <progress
          v-if="latestAsr.totalParts || latestAsr.status === 'succeeded'"
          :value="
            latestAsr.status === 'succeeded'
              ? 100
              : ((latestAsr.completedParts || 0) / latestAsr.totalParts) * 100
          "
          max="100"
        ></progress>
        <progress
          v-else-if="['queued', 'running'].includes(latestAsr.status)"
        ></progress>
        <p v-if="latestAsr.error" class="warning">{{ latestAsr.error }}</p>
        <button v-if="latestAsr.status === 'succeeded'" @click="tab = 'record'">
          查看逐字稿
        </button>
        <button
          v-if="
            ['failed', 'submission_unknown', 'blocked'].includes(
              latestAsr.status,
            )
          "
          @click="tab = 'analysis'"
        >
          查看任务与处理方式
        </button>
      </section>
      <p v-if="report && !state.data.ima.defaultLibraryId" class="panel">
        报告已保存。<RouterLink to="/ima">设置 ima 默认知识库</RouterLink
        >后自动同步正式评课报告。
      </p>
      <p v-if="state.data.ima.autoSyncError" class="warning">
        报告自动同步未完成：{{ state.data.ima.autoSyncError }}。<RouterLink
          to="/ima"
          >前往处理</RouterLink
        >
      </p>
      <section v-if="tab === 'record'" class="panel">
        <h2>课堂实录</h2>
        <p>
          录音在当前手机或电脑采集，上传完成后可在其他设备查看。原始文件与当前评课逐字稿分别保留。
        </p>
        <div class="button-row">
          <button @click="recordingPanelOpen = !recordingPanelOpen">
            现场录音</button
          ><button :disabled="progress" @click="chooseUpload('audio')">
            上传已有录音</button
          ><button :disabled="progress" @click="chooseUpload('transcript')">
            上传已有逐字稿</button
          ><RouterLink
            class="button"
            :to="`/ima?lessonId=${lesson.id}&purpose=classroom`"
            >从 ima 多选导入实录</RouterLink
          >
        </div>
        <p class="muted">
          录音 ≤100MB；逐字稿支持 TXT、MD、DOCX、可提取文字的 PDF（≤20MB）
        </p>
      </section>
      <Recorder
        ref="recorder"
        v-show="tab === 'record' && recordingPanelOpen"
        :key="lesson.id"
        :lesson="lesson"
      />
      <section v-if="tab === 'materials'" class="panel">
        <div class="section-heading">
          <h2>本课参考材料</h2>
          <span class="muted">仅本课堂可见</span>
        </div>
        <div class="upload-box">
          <h3>本课参考材料（可选）</h3>
          <p>用于理解教学目标与内容，不作为课堂实际发生的证据。</p>
          <div class="button-row">
            <button :disabled="progress" @click="chooseUpload('design')">
              上传本课教学设计
            </button>
            <button :disabled="progress" @click="chooseUpload('reference')">
              上传本课教材 / 参考资料
            </button>
            <RouterLink class="button" to="/resources"
              >资源库 · 上传优秀教学设计</RouterLink
            >
            <RouterLink
              class="button"
              :to="`/ima?lessonId=${lesson.id}&purpose=reference`"
              >从 ima 多选导入参考材料</RouterLink
            >
          </div>
          <p>支持 TXT、MD、DOCX、可提取文字的 PDF（≤20MB），仅本课堂可见。</p>
        </div>

        <div
          v-for="f in files.filter((f: any) =>
            ['design', 'reference'].includes(f.kind),
          )"
          :key="f.id"
          class="file-row"
        >
          <span class="file-icon"
            ><Icon :name="f.kind === 'audio' ? 'mic' : 'file'"
          /></span>
          <div>
            <strong>{{ f.name }}</strong
            ><small
              >{{ size(f.size) }} · {{ fmt(f.created) }} ·
              {{
                (
                  {
                    audio: "原始录音",
                    transcript: "逐字稿",
                    design: "教学设计",
                    reference: "参考材料",
                  } as any
                )[f.kind]
              }}</small
            >
            <DocumentText :file="f" />
          </div>
          <button
            v-if="f.kind === 'transcript'"
            :disabled="f.id === lesson.sourceFileId"
            @click="importTranscript(f)"
          >
            {{ f.id === lesson.sourceFileId ? "当前使用" : "用于本次评课" }}
          </button>
          <details>
            <summary>更多</summary>
            <a class="button" :href="`/api/files/${f.id}/content`" download
              >下载原文件</a
            ><button v-if="f.kind === 'design'" @click="publishDesign(f)">
              发布为优秀教学设计</button
            ><button @click="removeFile(f.id)">删除文件</button>
          </details>
        </div>
        <p
          v-if="
            !files.some((f: any) => ['design', 'reference'].includes(f.kind))
          "
          class="empty compact"
        >
          还没有上传资料。
        </p>
      </section>
      <input
        ref="uploadInput"
        type="file"
        hidden
        aria-label="上传资料"
        :disabled="progress"
        :accept="
          kind === 'audio'
            ? '.webm,.m4a,.mp4,.wav,.mp3,.ogg'
            : '.txt,.md,.docx,.pdf'
        "
        @change="upload"
      />
      <section v-if="tab === 'record'" class="panel">
        <h2>已保存的录音与逐字稿</h2>
        <p
          v-if="
            !files.some((f: any) => ['audio', 'transcript'].includes(f.kind))
          "
          class="muted"
        >
          暂无服务器文件，本机未完成的录音可在现场录音中恢复上传。
        </p>
        <div
          v-for="f in files.filter((f: any) =>
            ['audio', 'transcript'].includes(f.kind),
          )"
          :key="f.id"
          class="file-row"
        >
          <span class="file-icon"
            ><Icon :name="f.kind === 'audio' ? 'mic' : 'file'"
          /></span>
          <div>
            <label
              v-if="f.kind === 'audio' && audios.length > 1"
              class="checkbox"
              ><input
                v-model="mergeIds"
                type="checkbox"
                :value="f.id"
                :disabled="merging"
              />加入合并转写</label
            >
            <strong>{{ f.name }}</strong
            ><small
              >{{ size(f.size) }} · {{ fmt(f.created) }} ·
              {{
                (
                  {
                    audio: "原始录音",
                    transcript: "逐字稿",
                    design: "教学设计",
                    reference: "参考材料",
                  } as any
                )[f.kind]
              }}</small
            >
            <p class="muted">
              已保存到服务器
              <span v-if="f.id === lesson.sourceFileId">· 当前评课来源</span
              ><span v-if="f.id === lesson.audioFileId">· 当前关联音频</span
              ><span v-if="f.duration"> · {{ Math.round(f.duration) }}秒</span
              ><span v-else-if="f.kind === 'audio'"> · 时长由播放器加载</span>
            </p>
            <audio
              v-if="f.kind === 'audio'"
              controls
              preload="metadata"
              :src="`/api/files/${f.id}/content`"
              style="max-width: 100%"
            ></audio>
            <button
              v-if="f.kind === 'audio'"
              :disabled="taskBusy || merging"
              @click="transcribeFile(f)"
            >
              转写这份录音
            </button>
            <DocumentText :file="f" />
          </div>
          <button
            v-if="f.kind === 'transcript'"
            :disabled="f.id === lesson.sourceFileId"
            @click="importTranscript(f)"
          >
            {{ f.id === lesson.sourceFileId ? "当前使用" : "用于本次评课" }}
          </button>
          <details>
            <summary>更多</summary>
            <a class="button" :href="`/api/files/${f.id}/content`" download
              >下载原文件</a
            ><button v-if="f.kind === 'design'" @click="publishDesign(f)">
              发布为优秀教学设计</button
            ><button @click="removeFile(f.id)">删除文件</button>
          </details>
        </div>

        <div v-if="audios.length > 1" class="button-row">
          <button
            :disabled="merging || taskBusy || mergeIds.length < 2"
            @click="mergeRecordings"
          >
            {{ merging ? "正在合并…" : "按列表顺序合并并转写" }}</button
          ><small>至少选择两份录音，按列表从上到下合并，原文件保留。</small>
        </div>
      </section>
      <section v-if="tab === 'record'" class="panel">
        <div class="section-heading">
          <h2>当前评课逐字稿</h2>
          <button v-if="lesson.transcript?.trim()" @click="downloadTranscript">
            下载当前逐字稿
          </button>
        </div>
        <p class="muted">可直接用于AI评课，无需先校对。</p>
        <p v-if="!lesson.transcript?.trim()" class="empty compact">
          课堂内容尚未准备好，请先完成录音或上传。
        </p>
        <template v-else
          ><p>
            {{ lesson.transcript.slice(0, 240)
            }}{{ lesson.transcript.length > 240 ? "…" : "" }}
          </p>
          <details>
            <summary>查看全文</summary>
            <pre class="extracted">{{ lesson.transcript }}</pre>
          </details></template
        >
        <details>
          <summary>更多操作 · 修正逐字稿</summary>
          <p class="muted">
            仅在需要改错时修改；原文和已有时间定位会尽可能保留。
          </p>
          <div v-if="conflictDraft" class="warning">
            <Icon name="alert" /><span
              >本课堂的逐字稿在别处已被更新（可能是另一个标签页或刚完成的识别），您的修改仍保留在编辑框和本机草稿中。可选择覆盖，或放弃后载入最新版本。</span
            >
          </div>
          <div v-if="conflictDraft" class="button-row">
            <button class="primary" :disabled="saving" @click="adoptDraft()">
              以我的内容覆盖（会记录修改历史）</button
            ><button class="outline" @click="discardDraft()">
              放弃我的修改，载入最新版本
            </button>
          </div>
          <textarea
            v-model="transcript"
            rows="16"
            maxlength="200000"
            aria-label="逐字稿正文"
            placeholder="输入或从课堂资料导入逐字稿…"
            @input="transcriptDirty = true"
          ></textarea>
          <div class="button-row">
            <button
              class="primary"
              :disabled="saving"
              @click="saveTranscript()"
            >
              <Icon name="check" />{{
                saving ? "正在保存…" : "保存校对"
              }}</button
            ><button
              @click="
                act(async () => {
                  revisions = await api(`/revisions/${lesson.id}`);
                })
              "
            >
              修改历史
            </button>
          </div>
          <details v-for="r in revisions" :key="r.id">
            <summary>{{ fmt(r.created) }} · 校对记录</summary>
            <pre class="extracted">{{
              r.before?.text || r.before?.transcript || "无正文"
            }}</pre>
            <button @click="restoreRevision(r)">恢复此版本到编辑框</button>
          </details>
        </details>
      </section>
      <details
        v-if="tab === 'record' && tasks.some((t: any) => t.kind === 'asr')"
        class="panel"
      >
        <summary>转写处理记录与历史结果</summary>
        <div
          v-for="t in tasks.filter((t: any) => t.kind === 'asr')"
          :key="t.id"
          class="task-detail"
        >
          <strong>{{ fmt(t.created) }} · {{ taskLabel(t.status) }}</strong>
          <p v-if="t.error">{{ t.error }}</p>
          <details v-if="t.asrResult">
            <summary>查看识别结果</summary>
            <pre class="extracted">{{ t.asrResult.text }}</pre>
          </details>
          <button v-if="t.needsMerge" @click="adoptAsr(t)">
            采用本次转写结果</button
          ><button
            v-if="
              ['failed', 'blocked', 'submission_unknown'].includes(t.status)
            "
            @click="retryTask(t)"
          >
            查看或重试
          </button>
        </div>
      </details>
      <template v-if="tab === 'analysis'"
        ><details class="panel" :open="!report">
          <summary>
            {{ report ? "重新评课与参考资料设置" : "准备 AI 评课" }}
          </summary>
          <div class="section-heading">
            <h2>AI 循证评课</h2>
            <span class="badge gold">{{
              documentIssue ? "等待文字识别完成" : "准备好即可评课"
            }}</span>
          </div>
          <div class="analysis-steps">
            <div
              v-for="[n, label] in [
                ['1', '读取教案'],
                ['2', '整理证据'],
                ['3', '分维度评价'],
                ['4', '自动归档'],
              ]"
              :key="n"
            >
              <span>{{ n }}</span
              ><strong>{{ label }}</strong>
            </div>
          </div>
          <p>
            当前标准：{{
              state.data.templates.find((t: any) => t.id === templateId)
                ?.name || "暂无适配模板"
            }}
            · 已匹配 {{ materialIds.length }} 份参考
          </p>
          <p
            v-for="limitation in preparation.limitations"
            :key="limitation"
            class="muted"
          >
            {{ limitation }}
          </p>
          <details>
            <summary>查看评价标准与调整参考资料</summary>
            <p>
              自动使用当前模板，可在<RouterLink to="/templates"
                >评价模板</RouterLink
              >中修改。
            </p>
            <div class="reference-pick">
              <h3>选择参考资料（最多5份）</h3>
              <p class="muted">
                已选 {{ materialIds.length }} / 5
                份。仅提交勾选的资料，每份最多读取 6000
                字，长教材按课题检索相关段落；未匹配章节时不引用。
              </p>
              <label
                v-for="f in state.data.files.filter(
                  (f: any) =>
                    ['design', 'reference'].includes(f.kind) &&
                    ![
                      'needed',
                      'queued',
                      'running',
                      'finishing',
                      'failed',
                      'partial',
                      'blocked',
                    ].includes(f.ocrStatus) &&
                    !f.deleted &&
                    (f.lessonId === lesson.id ||
                      (!f.lessonId && f.subject === lesson.subject)),
                )"
                :key="f.id"
                class="checkbox"
                ><input
                  v-model="materialIds"
                  type="checkbox"
                  :value="f.id"
                  :disabled="
                    materialIds.length >= 5 && !materialIds.includes(f.id)
                  "
                />{{ f.name }}</label
              >
            </div>
          </details>
          <p v-if="documentIssue" class="warning">
            本课PDF尚未完成文字识别，请到“参考材料”或“课堂实录”查看进度、识别或重试后再评课。
          </p>
          <div class="button-row">
            <button
              class="primary"
              :disabled="
                taskBusy ||
                documentIssue ||
                !lesson.transcript?.trim() ||
                workflowStatus === 'AI分析中'
              "
              @click="task('evaluation')"
            >
              <Icon name="chart" />{{
                taskBusy
                  ? "正在提交…"
                  : report
                    ? "重新生成 AI 评课"
                    : "开始 AI 评课"
              }}</button
            ><span class="muted">生成后可随时查看与导出</span>
          </div>
          <div v-if="!state.data.capabilities.llm" class="warning">
            AI 服务暂未开通，提交后会显示为“等待处理”，不会生成虚假评分。
          </div>
        </details>
        <details
          class="panel"
          :open="
            !report ||
            tasks.some((t: any) => ['queued', 'running'].includes(t.status))
          "
        >
          <summary>评课处理记录与历史任务</summary>
          <div class="section-heading">
            <h2>分析任务与进度</h2>
            <span class="count">{{ tasks.length }}</span>
          </div>
          <div v-for="t in tasks" :key="t.id" class="task-detail">
            <div class="title-line">
              <strong>{{ t.kind === "asr" ? "音频转写" : "AI评课" }}</strong
              ><span
                :class="['badge', t.status === 'succeeded' ? 'green' : 'gold']"
                >{{ taskLabel(t.status) }}</span
              ><small>{{ fmt(t.created) }}</small>
            </div>
            <progress
              v-if="t.totalParts || t.status === 'succeeded'"
              :value="
                t.status === 'succeeded'
                  ? 100
                  : ((t.completedParts || 0) / t.totalParts) * 100
              "
              max="100"
            ></progress>
            <progress
              v-else-if="['queued', 'running'].includes(t.status)"
            ></progress>
            <div v-if="t.kind === 'evaluation'" aria-live="polite">
              <p v-if="['queued', 'running'].includes(t.status)">
                {{ t.stage || "等待处理" }} · 已等待
                {{
                  Math.max(
                    0,
                    Math.floor(
                      (clockNow - Date.parse(t.started || t.created)) / 1000,
                    ),
                  )
                }}
                秒
              </p>
              <details v-if="t.stageHistory?.length">
                <summary>查看处理过程</summary>
                <ol>
                  <li v-for="(step, i) in t.stageHistory" :key="i">
                    {{ fmt(step.at) }} · {{ step.stage }}
                  </li>
                </ol>
              </details>
            </div>
            <p v-if="t.error" class="muted">{{ t.error }}</p>
            <details v-if="t.asrResult">
              <summary>查看识别结果</summary>
              <pre>{{ t.asrResult.text }}</pre>
            </details>
            <button v-if="t.needsMerge" class="primary" @click="adoptAsr(t)">
              采用本次转写结果（覆盖当前正文）
            </button>
            <label v-if="t.status === 'submission_unknown'"
              >腾讯任务编号<input
                v-model="remoteTaskId"
                inputmode="numeric"
                maxlength="20"
                placeholder="在腾讯控制台查到的数字任务编号"
            /></label>
            <button
              v-if="
                ['failed', 'blocked', 'submission_unknown'].includes(t.status)
              "
              @click="retryTask(t)"
            >
              <Icon name="retry" :size="16" />{{
                t.status === "submission_unknown" ? "补查并就绪" : "重试"
              }}</button
            ><button
              v-if="t.reportId"
              class="outline"
              @click="openTaskReport(t)"
            >
              查看正式报告
            </button>
          </div>
          <p v-if="!tasks.length" class="empty compact">
            暂无任务。您可以离开页面，任务状态会持久保存。
          </p>
        </details></template
      >
      <template v-if="tab === 'analysis'"
        ><section
          v-if="!shownReport && !lesson.transcript?.trim()"
          class="panel empty"
        >
          <Icon name="chart" :size="48" />
          <h2>让评价从真实证据开始</h2>
          <p>选择一种课堂内容来源，准备完成即可开始AI评课。</p>
          <div class="button-row">
            <button class="primary" @click="tab = 'record'">
              添加课堂实录
            </button>
          </div>
        </section>
        <template v-if="shownReport"
          ><section class="panel report-summary">
            <div class="section-heading">
              <h2>AI 评课总览</h2>
              <select
                v-if="reports.length > 1"
                v-model="selectedReport"
                aria-label="历史报告"
              >
                <option value="">最新报告</option>
                <option v-for="r in reports" :key="r.id" :value="r.id">
                  {{ fmt(r.created) }} · {{ r.template.name }} v{{
                    r.template.version
                  }}
                </option>
              </select>
            </div>
            <p
              v-if="shownReport.evaluation.evidenceWarnings?.length"
              class="warning"
            >
              本次有 {{ shownReport.evaluation.evidenceWarnings.length }}
              条模型引用未能在逐字稿中定位，已丢弃并标记“证据不足”；相关评分仍保留，建议结合课堂实际复核。
            </p>
            <div class="report-disclaimer">
              <details>
                <summary>AI生成与版本信息</summary>
                <p>
                  模型：{{ shownReport.model || "无模型记录" }} · 服务：{{
                    shownReport.provider || "无服务记录"
                  }}
                  · 提示词：{{ shownReport.promptVersion || "无版本记录" }}
                </p>
              </details>
              {{ shownReport.evaluation.disclaimer }}
              <strong v-if="shownReport.version > 1">
                · 已由教研员人工修订，原AI版本保留</strong
              >
            </div>
            <div class="report-grid">
              <div class="score-ring">
                <strong
                  >{{ hundredScore(shownReport.evaluation)
                  }}<small>/ 100</small></strong
                ><span>循证评价</span>
              </div>
              <div class="dimension-bars">
                <div
                  v-for="d in shownReport.evaluation.dimensions"
                  :key="d.key"
                >
                  <span>{{
                    shownReport.template.dimensions.find(
                      (x: any) => x.key === d.key,
                    )?.label
                  }}</span
                  ><meter :value="d.score" min="0" max="5"></meter
                  ><strong
                    >{{ weightedScore(d, shownReport.template) }} 分</strong
                  >
                </div>
              </div>
              <div class="summary-box">
                <h3>综合评语</h3>
                <p class="muted">{{ shownReport.sourceSnapshot?.stage || "学段未填写" }} · {{ shownReport.subject }}</p>
                <p>{{ shownReport.evaluation.summary }}</p>
                <small
                  >{{ shownReport.template.name }} v{{
                    shownReport.template.version
                  }}
                  · 正式记录 v{{ shownReport.version }}</small
                >
              </div>
            </div>
          </section>
          <ScoreCharts :report="shownReport" />
          <section
            v-if="shownReport.evaluation.oralReview"
            class="panel oral-review"
          >
            <h2>教研交流评课</h2>
            <p class="muted">依据本课材料生成的交流稿，可结合现场观察补充。</p>
            <p>{{ shownReport.evaluation.oralReview }}</p>
          </section>
          <div class="report-bottom">
            <section class="panel">
              <h2>课堂亮点与问题</h2>
              <h3 class="green-text">课堂亮点</h3>
              <div
                v-for="(h, i) in shownReport.evaluation.highlights"
                :key="i"
                class="finding"
              >
                <p>
                  ✓ {{ findingText(h) }}
                  <span v-if="findingDimension(h)" class="badge">{{
                    findingDimension(h)
                  }}</span>
                </p>
                <button
                  v-for="(e, j) in findingEvidence(h)"
                  :key="j"
                  class="quote"
                  :disabled="
                    !shownReport.evaluation.timingAvailable ||
                    e.segment === null ||
                    !reportAudio
                  "
                  @click="seek(e)"
                >
                  <small>{{ evidenceLabel(e) }}</small>“{{ e.quote }}”
                </button>
              </div>
              <h3>可改进之处</h3>
              <div
                v-for="(h, i) in shownReport.evaluation.issues"
                :key="i"
                class="finding"
              >
                <p>
                  {{ findingText(h) }}
                  <span v-if="findingDimension(h)" class="badge">{{
                    findingDimension(h)
                  }}</span>
                </p>
                <button
                  v-for="(e, j) in findingEvidence(h)"
                  :key="j"
                  class="quote"
                  :disabled="
                    !shownReport.evaluation.timingAvailable ||
                    e.segment === null ||
                    !reportAudio
                  "
                  @click="seek(e)"
                >
                  <small>{{ evidenceLabel(e) }}</small>“{{ e.quote }}”
                </button>
              </div>
            </section>
            <section class="panel">
              <h2>可执行改进建议</h2>
              <div
                v-for="(s, i) in shownReport.evaluation.suggestions"
                :key="i"
                class="suggestion"
              >
                <p>{{ Number(i) + 1 }}. {{ s }}</p>
                <select
                  :value="
                    lesson.suggestions[`${shownReport.id}:${i}`]?.status ||
                    'pending'
                  "
                  :aria-label="`建议${Number(i) + 1}落实状态`"
                  @change="
                    act(async () => {
                      await api(`/lessons/${lesson.id}/suggestions`, 'PUT', {
                        key: `${shownReport.id}:${i}`,
                        status: ($event.target as HTMLSelectElement).value,
                        note: s,
                      });
                      await refresh();
                    })
                  "
                >
                  <option value="pending">待落实</option>
                  <option value="doing">跟进中</option>
                  <option value="done">已落实</option>
                </select>
              </div>
            </section>
          </div>
          <details class="panel" open>
            <summary>查看课堂证据、录音与参考来源</summary>
            <section class="panel">
              <div class="section-heading">
                <h2>课堂音频与证据</h2>
                <span class="badge">{{
                  shownReport.evaluation.timingAvailable
                    ? "时间码可定位"
                    : "证据时间定位不可用"
                }}</span>
              </div>
              <audio
                v-if="audios.length"
                ref="audio"
                :src="`/api/files/${reportAudio?.id || audios[0].id}/content`"
                controls
                @timeupdate="seconds = audio?.currentTime || 0"
              ></audio>
              <p v-else class="muted">
                该课堂没有原始音频，证据以原文引用展示。
              </p>
              <div class="evidence-grid">
                <ReportDimension
                  v-for="d in shownReport.evaluation.dimensions"
                  :key="d.key"
                  :dimension="d"
                  :template-dimension="
                    shownReport.template.dimensions.find(
                      (x: any) => x.key === d.key,
                    )
                  "
                  :segments="shownReport.sourceSnapshot.segments"
                  :timing-available="shownReport.evaluation.timingAvailable"
                  :seekable="!!reportAudio"
                  @seek="seek"
                />
              </div>
              <p v-if="audios.length" class="muted">
                播放器 {{ displayTime(seconds) }} · 时间码来源：{{
                  shownReport.sourceSnapshot.timingSource === "manual"
                    ? "人工校对"
                    : "ASR"
                }}。多段录音请在资料页逐份核对，时间码仅对校对时所用录音有效。
              </p>
            </section>
            <section
              v-if="shownReport.sourceSnapshot.segments.length"
              class="panel"
            >
              <div class="section-heading">
                <h2>课堂逐字稿与播放器定位</h2>
                <span class="badge">{{
                  reportAudio ? "已关联校对音频" : "未关联校对音频，仅显示原文"
                }}</span>
              </div>
              <button
                v-for="(segment, index) in shownReport.sourceSnapshot.segments"
                :key="index"
                :class="[
                  'transcript-segment',
                  {
                    selected: seconds >= segment.start && seconds < segment.end,
                  },
                ]"
                :disabled="
                  !reportAudio || !shownReport.evaluation.timingAvailable
                "
                @click="seek({ segment: index })"
              >
                <small
                  >{{ displayTime(segment.start) }} —
                  {{ displayTime(segment.end) }}</small
                ><span>{{ segment.text }}</span>
              </button>
            </section>
            <section v-if="shownReport.materialSources?.length" class="panel">
              <h2>本次评课参考来源</h2>
              <p class="muted">
                下列为实际提交给本次分析的资料；教材按课题定位相关段落，参考资料不能替代课堂实录证据。
              </p>
              <div
                v-for="s in shownReport.materialSources"
                :key="s.id"
                class="file-row"
              >
                <Icon name="file" />
                <div>
                  <strong>{{ s.name }}</strong
                  ><small v-if="s.edition"
                    >{{ s.edition }} {{ s.unit }} {{ s.chapter }}</small
                  >
                  <details v-if="s.context">
                    <summary>{{ s.context.method }} · 查看本次参考片段</summary>
                    <p v-if="!s.context.matched" class="warning">
                      未定位到相关章节，本次没有提供该资料正文。
                    </p>
                    <pre class="extracted">{{ s.context.text }}</pre>
                  </details>
                  <small
                    >来源：{{
                      s.source?.provider === "ima"
                        ? "本人授权IMA资料"
                        : "本地/授权共享资料"
                    }}
                  </small>
                </div>
              </div>
            </section>
          </details>
          <section class="panel">
            <details>
              <summary>事后修订与审计</summary>
              <label
                >综合评语<textarea
                  v-model="editSummary"
                  rows="5"
                ></textarea></label
              ><label
                >修改原因<input
                  ref="reasonInput"
                  v-model="editReason"
                  maxlength="200"
                  placeholder="必填，例如：补充学生活动证据"
              /></label>
              <div
                v-for="d in editDimensions"
                :key="d.key"
                class="report-edit-dimension"
              >
                <h3>
                  {{
                    shownReport.template.dimensions.find(
                      (x: any) => x.key === d.key,
                    )?.label
                  }}
                </h3>
                <label v-if="!d.subdimensions?.length"
                  >维度原始评分（0—5，保存后按权重折算）<input
                    v-model.number="d.score"
                    type="number"
                    min="0"
                    max="5"
                    step="0.1" /></label
                >
                <p v-else class="muted">
                  该维度由 {{ d.subdimensions.length }}
                  个小项自动折算；修改小项分数后，大维度分和总分由系统重算。
                </p>
                <label
                  >维度理由<textarea
                    v-model="d.reason"
                    rows="2"
                    maxlength="2000"
                  ></textarea></label
                >
                <div
                  v-for="sub in d.subdimensions || []"
                  :key="sub.key"
                  class="report-edit-subdimension"
                >
                  <h4>
                    {{ sub.key }}
                    {{ templateSub(d.key, sub.key)?.label || sub.key }}
                  </h4>
                  <label
                    >小项评分（0—5）<input
                      v-model.number="sub.score"
                      type="number"
                      min="0"
                      max="5"
                      step="0.1" /></label
                  ><label
                    >小项理由<textarea
                      v-model="sub.reason"
                      rows="2"
                      maxlength="2000"
                    ></textarea></label
                  ><label v-for="(e, index) in sub.evidence" :key="index"
                    >小项证据原文（必须来自报告对应逐字稿）<textarea
                      v-model="e.quote"
                      rows="2"
                      maxlength="500"
                    ></textarea
                    ><select v-model="e.segment" aria-label="证据对应时间段">
                      <option :value="null">无时间定位</option>
                      <option
                        v-for="(segment, i) in shownReport.sourceSnapshot
                          .segments"
                        :key="i"
                        :value="Number(i)"
                      >
                        {{ displayTime(segment.start) }} ·
                        {{ segment.text.slice(0, 24) }}
                      </option>
                    </select></label
                  >
                </div>
                <template v-if="!d.subdimensions?.length">
                  <label v-for="(e, index) in d.evidence" :key="index"
                    >证据原文（必须来自报告对应逐字稿）<textarea
                      v-model="e.quote"
                      rows="2"
                      maxlength="500"
                    ></textarea
                    ><select v-model="e.segment" aria-label="证据对应时间段">
                      <option :value="null">无时间定位</option>
                      <option
                        v-for="(segment, i) in shownReport.sourceSnapshot
                          .segments"
                        :key="i"
                        :value="Number(i)"
                      >
                        {{ displayTime(segment.start) }} ·
                        {{ segment.text.slice(0, 24) }}
                      </option>
                    </select></label
                  >
                </template>
              </div>
              <label
                >课堂亮点（每行一条）<textarea
                  v-model="editHighlights"
                  rows="3"
                ></textarea></label
              ><label
                >问题（每行一条）<textarea
                  v-model="editIssues"
                  rows="3"
                ></textarea></label
              ><label
                >改进建议（每行一条）<textarea
                  v-model="editSuggestions"
                  rows="3"
                ></textarea>
              </label>
              <div class="button-row">
                <button
                  class="primary"
                  @click="
                    act(async () => {
                      if (!editReason.trim()) {
                        reasonInput?.focus();
                        throw new Error('请填写修改原因，用于修改留痕');
                      }
                      const saved = await api(
                        `/reports/${shownReport.id}`,
                        'PUT',
                        {
                          version: editBaseVersion,
                          summary: editSummary,
                          dimensions: editDimensions,
                          highlights: mergeFindings(
                            lines(editHighlights),
                            shownReport.evaluation.highlights || [],
                          ),
                          issues: mergeFindings(
                            lines(editIssues),
                            shownReport.evaluation.issues || [],
                          ),
                          suggestions: lines(editSuggestions),
                          reason: editReason,
                        },
                      );
                      // 保存成功后把基线推进到服务端新版本，
                      // 否则同一页面的第二次修订会一直拿旧版本号撞 409。
                      editBaseVersion = saved.version;
                      await refresh();
                    }, '修订已保存，原AI版本保留')
                  "
                >
                  保存修订</button
                ><button
                  @click="
                    act(async () => {
                      revisions = await api(`/revisions/${shownReport.id}`);
                    })
                  "
                >
                  读取修改历史
                </button>
              </div>
              <details>
                <summary>查看原始 AI 综合评语</summary>
                <p>{{ shownReport.originalAi.summary }}</p>
                <p>
                  原AI总分：{{ hundredScore(shownReport.originalAi) }} / 100
                </p>
              </details>
              <details v-for="r in revisions" :key="r.id">
                <summary>{{ fmt(r.created) }} · {{ r.reason }}</summary>
                <p>修改前：{{ r.before.summary }}</p>
                <p>修改后：{{ r.after.summary }}</p>
              </details>
            </details>
            <div class="report-actions">
              <a
                class="button outline"
                :href="`/api/reports/${shownReport.id}/export`"
                :download="`${shownReport.title}-评课报告.md`"
                @click.prevent="downloadReport"
                ><Icon name="download" />下载报告</a
              ><button class="primary" @click="openSync">
                <Icon name="library" />保存到 IMA
              </button>
            </div>
          </section></template
        ></template
      >
    </div>
    <section v-else class="panel empty">
      <Icon name="folder" :size="50" />
      <h2>选择一堂课，开始教研</h2>
      <p>左侧查看已有课堂，或新建第一条听课记录。</p>
      <button class="primary" @click="creating = true">
        <Icon name="plus" />新建课堂
      </button>
    </section>
  </div>
  <div v-if="syncDialog" class="modal-backdrop">
    <section
      class="modal panel"
      role="dialog"
      aria-modal="true"
      aria-label="保存到IMA确认"
    >
      <div class="section-heading">
        <h2>保存到 IMA</h2>
        <button @click="syncDialog = false" aria-label="关闭同步确认">×</button>
      </div>
      <p v-if="!state.data.capabilities.ima" class="warning">
        IMA第三方授权尚未获准，当前无法真实列出知识库或同步。正式报告已保存在本系统。
      </p>
      <label
        >目标知识库<select
          v-model="libraryId"
          :disabled="!state.data.capabilities.ima"
        >
          <option value="">授权后加载本人可访问知识库</option>
          <option
            v-for="library in libraries"
            :key="library.id"
            :value="library.id"
          >
            {{ library.name }}
          </option>
        </select></label
      >
      <h3>待同步清单</h3>
      <label
        v-for="f in files.filter((f: any) => f.kind !== 'reference')"
        :key="f.id"
        class="checkbox"
        ><input v-model="syncFiles" type="checkbox" :value="f.id" />{{
          f.name
        }}
        · 未同步</label
      ><label class="checkbox"
        ><input
          v-model="syncFiles"
          type="checkbox"
          :value="shownReport.id"
        />当前 AI 评课报告 · 未同步</label
      ><label class="checkbox"
        ><input
          v-model="confirmed"
          type="checkbox"
        />确认仅将所选资料发送到本人目标知识库</label
      >
      <div class="button-row">
        <button
          class="primary"
          :disabled="
            !state.data.capabilities.ima ||
            !confirmed ||
            !libraryId ||
            !syncFiles.length
          "
          @click="sendSync"
        >
          {{
            state.data.capabilities.ima
              ? "确认所选文件并上传"
              : "第三方授权阻塞，尚未上传"
          }}</button
        ><RouterLink to="/ima" class="button" @click="syncDialog = false"
          >查看接入状态</RouterLink
        >
      </div>
    </section>
  </div>
</template>
