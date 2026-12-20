<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { api, act, fmt, size, state } from "../state";
import Icon from "../components/Icon.vue";
import ReportDimension from "../components/ReportDimension.vue";
import { hundredScore } from "../scores";

const route = useRoute();
const overview = ref<any>(null);
const bundle = ref<any>(null);
const loading = ref(false);
const tab = ref("report");
const filters = ref({ subject: "", owner: "", status: "", keyword: "" });
const audio = ref<HTMLAudioElement>();
const lessonId = computed(() => String(route.params.id || ""));
const isDetail = computed(() => !!lessonId.value);
const rows = computed(() => overview.value?.lessonRows || []);
const subjects = computed<string[]>(() =>
  [
    ...new Set<string>(
      rows.value
        .map((row: any) => String(row.subject || ""))
        .filter(Boolean),
    ),
  ].sort(),
);
const owners = computed<[string, string][]>(() =>
  [
    ...new Map<string, string>(
      rows.value.map((row: any) => [
        String(row.owner),
        String(row.ownerName || ""),
      ]),
    ).entries(),
  ].sort((a, b) => a[1].localeCompare(b[1], "zh")),
);
const filteredRows = computed(() => {
  const keyword = filters.value.keyword.trim().toLowerCase();
  return rows.value.filter((row: any) => {
    if (filters.value.subject && row.subject !== filters.value.subject)
      return false;
    if (filters.value.owner && row.owner !== filters.value.owner) return false;
    if (filters.value.status === "analyzed" && !row.reportCount) return false;
    if (filters.value.status === "pending" && row.reportCount) return false;
    if (
      keyword &&
      !`${row.title}${row.teacher}${row.school}${row.ownerName}`
        .toLowerCase()
        .includes(keyword)
    )
      return false;
    return true;
  });
});
const lesson = computed(() => bundle.value?.lesson);
const files = computed(() => bundle.value?.files || []);
const reports = computed(() =>
  (bundle.value?.reports || [])
    .slice()
    .sort(
      (a: any, b: any) =>
        Date.parse(b.created) - Date.parse(a.created) || b.version - a.version,
    ),
);
const report = computed(() => reports.value[0]);
const audios = computed(() =>
  files.value.filter((file: any) => file.kind === "audio"),
);
const materials = computed(() =>
  files.value.filter((file: any) => file.kind !== "audio"),
);
const reportAudio = computed(
  () =>
    audios.value.find(
      (file: any) => file.id === report.value?.sourceSnapshot?.audioFileId,
    ) || audios.value[0],
);
const reportSegments = computed(
  () => report.value?.sourceSnapshot?.segments || lesson.value?.segments || [],
);
const displayTime = (n: number) =>
  `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
const findingText = (item: any) =>
  typeof item === "string" ? item : item?.text || "";
const findingDimension = (item: any) =>
  typeof item === "string"
    ? ""
    : report.value?.template?.dimensions.find(
        (dimension: any) => dimension.key === item.dimensionKey,
      )?.label ||
      item.dimensionKey ||
      "";
const findingEvidence = (item: any) =>
  typeof item === "string" ? [] : item?.evidence || [];
function seek(evidence: any) {
  const index = evidence?.segment;
  if (
    index === null ||
    index === undefined ||
    !reportSegments.value[index] ||
    !audio.value
  )
    return;
  audio.value.currentTime = reportSegments.value[index].start;
  void audio.value.play().catch(() => {});
}
async function load() {
  if (!isDetail.value) {
    bundle.value = null;
    await act(async () => {
      overview.value = await api("/admin/overview");
    });
    return;
  }
  overview.value = null;
  bundle.value = null;
  loading.value = true;
  await act(async () => {
    bundle.value = await api(`/admin/lessons/${lessonId.value}`);
  });
  loading.value = false;
  tab.value = "report";
}
watch(lessonId, load, { immediate: true });
</script>
<template>
  <div v-if="!isDetail">
    <div class="page-heading">
      <div>
        <h1>全区课堂档案</h1>
        <p>
          管理员只读查看全区课堂、逐字稿、录音和 AI
          报告；不能修改其他教研员的内容。每次打开非本人课堂都会记录查看日志。
        </p>
      </div>
      <RouterLink class="button outline" to="/admin"
        >返回管理控制台</RouterLink
      >
    </div>
    <section class="panel">
      <div class="section-heading">
        <h2>全区课堂<span class="count">{{ filteredRows.length }}</span></h2>
      </div>
      <div class="filters">
        <label
          >学科<select v-model="filters.subject">
            <option value="">全部学科</option>
            <option v-for="subject in subjects" :key="subject">
              {{ subject }}
            </option>
          </select></label
        ><label
          >教研员<select v-model="filters.owner">
            <option value="">全部教研员</option>
            <option v-for="[id, name] in owners" :key="id" :value="id">
              {{ name }}
            </option>
          </select></label
        ><label
          >AI 状态<select v-model="filters.status">
            <option value="">全部</option>
            <option value="analyzed">已分析</option>
            <option value="pending">待分析</option>
          </select></label
        ><label
          >关键词<input
            v-model="filters.keyword"
            placeholder="课堂、教师、学校或教研员"
        /></label>
      </div>
      <p v-if="!rows.length" class="empty">暂无全区课堂。</p>
      <div v-else class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>教研员</th>
              <th>学科</th>
              <th>课堂</th>
              <th>日期</th>
              <th>AI 报告</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in filteredRows" :key="row.id">
              <td>
                <strong>{{ row.ownerName }}</strong>
                <small>{{
                  row.ownerRole === "admin" ? "管理员" : "教研员"
                }}</small>
              </td>
              <td><span class="subject-pill">{{ row.subject }}</span></td>
              <td>
                <div class="lesson-cell">
                  <strong>{{ row.title }}</strong>
                  <small
                    >{{ row.teacher }} · {{ row.school || "学校未填写" }}</small
                  >
                </div>
              </td>
              <td>{{ row.date }}</td>
              <td>
                <span :class="['badge', row.reportCount ? 'green' : 'gold']">{{
                  row.reportCount ? `${row.reportCount} 份` : "暂无"
                }}</span>
                <small v-if="row.latestScore != null"
                  >{{ row.latestScore }} / 100</small
                >
              </td>
              <td>
                <RouterLink
                  class="button outline"
                  :to="`/admin/lessons/${row.id}`"
                  >打开档案</RouterLink
                >
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="rows.length && !filteredRows.length" class="empty">
        没有符合筛选条件的课堂。
      </p>
    </section>
  </div>
  <div v-else>
    <div class="page-heading">
      <div>
        <p class="eyebrow">管理员只读查看</p>
        <h1>{{ lesson?.title || "课堂档案" }}</h1>
        <p v-if="lesson">
          {{ lesson.teacher }} · {{ lesson.school || "学校未填写" }} ·
          {{ lesson.subject }} · {{ lesson.date }} · 教研员
          {{ bundle?.owner?.name || "已删除账号" }}
        </p>
      </div>
      <RouterLink class="button outline" to="/admin/lessons"
        >返回全区档案</RouterLink
      >
    </div>
    <p v-if="loading" class="muted">正在读取课堂档案…</p>
    <template v-else-if="lesson">
      <p class="readonly-banner">
        <Icon name="shield" :size="16" />只读模式：可以查看逐字稿、录音、资料和
        AI 报告，不能修改、删除或重新评课。
      </p>
      <div class="tabs" role="tablist">
        <button
          v-for="item in [
            ['report', 'AI 评课报告'],
            ['transcript', '逐字稿'],
            ['audio', '课堂录音'],
            ['materials', '课堂资料'],
          ]"
          :key="item[0]"
          :class="{ active: tab === item[0] }"
          @click="tab = item[0]"
        >
          {{ item[1] }}
        </button>
      </div>
      <template v-if="tab === 'report'">
        <section v-if="report" class="panel">
          <div class="section-heading">
            <h2>AI 评课报告</h2>
            <span class="badge">只读 · v{{ report.version }}</span>
          </div>
          <p class="muted">
            模板：{{ report.template?.name }} v{{ report.template?.version }} ·
            归档时间：{{ fmt(report.created) }}
          </p>
          <p v-if="report.evaluation.evidenceWarnings?.length" class="warning">
            有 {{ report.evaluation.evidenceWarnings.length }}
            条引用未能在逐字稿中匹配，已丢弃并标记证据不足。
          </p>
          <div class="report-detail-score">
            <div class="score-ring">
              <strong>{{ hundredScore(report.evaluation) }}</strong>
              <small>/ 100</small>
              <span>AI 总分</span>
            </div>
            <p>{{ report.evaluation.summary }}</p>
          </div>
          <p v-if="report.evaluation.oralReview" class="report-oral">
            {{ report.evaluation.oralReview }}
          </p>
          <audio
            v-if="reportAudio"
            ref="audio"
            :src="`/api/files/${reportAudio.id}/content`"
            controls
            class="report-audio"
          ></audio>
          <p v-else class="muted">
            该报告没有关联原始音频，证据以原文引用展示。
          </p>
          <div class="evidence-grid">
            <ReportDimension
              v-for="dimension in report.evaluation.dimensions"
              :key="dimension.key"
              :dimension="dimension"
              :template-dimension="
                report.template.dimensions.find(
                  (item: any) => item.key === dimension.key,
                )
              "
              :segments="reportSegments"
              :timing-available="report.evaluation.timingAvailable"
              :seekable="!!reportAudio"
              @seek="seek"
            />
          </div>
          <div class="report-bottom">
            <section class="panel">
              <h3>课堂优点</h3>
              <div
                v-for="(item, index) in report.evaluation.highlights"
                :key="index"
                class="finding"
              >
                <p>
                  {{ findingText(item) }}
                  <span v-if="findingDimension(item)" class="badge">{{
                    findingDimension(item)
                  }}</span>
                </p>
                <small v-for="(evidence, i) in findingEvidence(item)" :key="i"
                  >“{{ evidence.quote }}”</small
                >
              </div>
              <p v-if="!report.evaluation.highlights?.length" class="muted">
                暂无
              </p>
            </section>
            <section class="panel">
              <h3>课堂问题</h3>
              <div
                v-for="(item, index) in report.evaluation.issues"
                :key="index"
                class="finding"
              >
                <p>
                  {{ findingText(item) }}
                  <span v-if="findingDimension(item)" class="badge">{{
                    findingDimension(item)
                  }}</span>
                </p>
                <small v-for="(evidence, i) in findingEvidence(item)" :key="i"
                  >“{{ evidence.quote }}”</small
                >
              </div>
              <p v-if="!report.evaluation.issues?.length" class="muted">暂无</p>
            </section>
          </div>
          <section class="panel">
            <h3>改进建议</h3>
            <ol>
              <li
                v-for="(item, index) in report.evaluation.suggestions"
                :key="index"
              >
                {{ item }}
              </li>
            </ol>
          </section>
          <p class="muted">{{ report.evaluation.disclaimer }}</p>
        </section>
        <p v-else class="empty">该课堂还没有 AI 评课报告。</p>
      </template>
      <section v-else-if="tab === 'transcript'" class="panel">
        <div class="section-heading">
          <h2>逐字稿</h2>
          <span class="badge">{{
            lesson.segments?.length ? "含时间码" : "纯文本"
          }}</span>
        </div>
        <div v-if="lesson.segments?.length" class="transcript-readonly">
          <div
            v-for="(segment, index) in lesson.segments"
            :key="index"
            class="transcript-segment"
          >
            <small>{{ displayTime(segment.start) }} — {{ displayTime(segment.end) }}</small>
            <p>{{ segment.text }}</p>
          </div>
        </div>
        <pre v-else class="standard-text">{{
          lesson.transcript || "暂无逐字稿"
        }}</pre>
      </section>
      <section v-else-if="tab === 'audio'" class="panel">
        <div class="section-heading"><h2>课堂录音</h2></div>
        <p v-if="!audios.length" class="empty">该课堂没有原始录音。</p>
        <div v-for="file in audios" :key="file.id" class="file-row">
          <div>
            <strong>{{ file.name }}</strong>
            <small>{{ size(file.size) }} · {{ fmt(file.created) }}</small>
          </div>
          <audio :src="`/api/files/${file.id}/content`" controls></audio>
          <a class="button outline" :href="`/api/files/${file.id}/content`"
            >下载</a
          >
        </div>
      </section>
      <section v-else class="panel">
        <div class="section-heading"><h2>课堂资料</h2></div>
        <p v-if="!materials.length" class="empty">该课堂没有其他资料。</p>
        <div v-else class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>类型</th>
                <th>大小</th>
                <th>上传时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="file in materials" :key="file.id">
                <td>{{ file.name }}</td>
                <td>{{ file.kind }}</td>
                <td>{{ size(file.size) }}</td>
                <td>{{ fmt(file.created) }}</td>
                <td>
                  <a
                    class="button outline"
                    :href="`/api/files/${file.id}/content`"
                    >下载</a
                  >
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
    <p v-else-if="state.error" class="error" role="alert">{{ state.error }}</p>
  </div>
</template>
<style scoped>
.readonly-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid #d9e4f2;
  border-radius: 8px;
  background: #f4f8fd;
  color: #335a86;
  font-size: 13px;
}
.filters {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 14px 0;
}
.filters label {
  min-width: 0;
}
.report-audio {
  width: 100%;
  margin: 14px 0;
}
.transcript-readonly {
  max-height: 60vh;
  overflow: auto;
}
.transcript-segment {
  display: flex;
  gap: 14px;
  padding: 8px 0;
  border-bottom: 1px solid #eef2e9;
}
.transcript-segment small {
  min-width: 95px;
  color: #728369;
  font-size: 10px;
}
.transcript-segment p {
  margin: 0;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 0;
  border-bottom: 1px solid #eef2e9;
}
.file-row audio {
  flex: 1;
  min-width: 220px;
}
@media (max-width: 900px) {
  .filters {
    grid-template-columns: 1fr 1fr;
  }
  .file-row {
    flex-wrap: wrap;
  }
}
</style>
