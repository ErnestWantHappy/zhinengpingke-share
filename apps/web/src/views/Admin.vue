<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { state, api, act, fmt, size, refresh } from "../state";
import { confirmAction } from "../confirmation";
import { hundredScore } from "../scores";
import Icon from "../components/Icon.vue";
const data = ref<any>();
const integrations = ref<any>();
const tab = ref("data");
const editing = ref(false);
const uid = ref("");
const form = ref<any>({});
const subjects = ref<string[]>([]);
const subjectQuery = ref("");
const savingUser = ref(false);
const userError = ref("");
const subjectOptions = computed<string[]>(() =>
  [...new Set<string>([...(state.data.subjects || []), ...subjects.value])]
    .filter((s) => s.includes(subjectQuery.value.trim())),
);
function addSubject(name: string) {
  name = name.trim();
  if (!name || subjects.value.includes(name)) return;
  if (subjects.value.length >= 20) {
    userError.value = "最多选择20个学科";
    return;
  }
  subjects.value.push(name);
  subjectQuery.value = "";
  userError.value = "";
}
const backup = ref("");
const detail = ref<any>(null);
const detailLoading = ref(false);
const filters = ref({ subject: "", owner: "", status: "", keyword: "" });
const lessonRows = computed(() => data.value?.lessonRows || []);
const workload = computed(() =>
  (data.value?.stats.workload || []).filter(
    (item: any) => item.role === "researcher",
  ),
);
const subjectStats = computed(() => data.value?.stats.subjects || []);
const ownerOptions = computed(() =>
  (data.value?.stats.workload || []).filter(
    (item: any) => item.lessons || item.reports,
  ),
);
const coverage = computed(() => {
  const stats = data.value?.stats;
  return stats?.lessons
    ? Math.round((stats.analyzedLessons / stats.lessons) * 100)
    : 0;
});
const workloadMax = computed(() =>
  Math.max(
    1,
    ...workload.value.map((item: any) => item.lessons + item.reports),
  ),
);
const subjectMax = computed(() =>
  Math.max(1, ...subjectStats.value.map((item: any) => item.reports)),
);
const trend = computed(() => data.value?.stats.trend || []);
const trendGrid = [40, 77, 115, 152];
const trendMax = computed(() =>
  Math.max(
    1,
    ...trend.value.map((item: any) => Math.max(item.lessons, item.reports)),
  ),
);
const trendX = (index: number) =>
  42 + (index * 616) / Math.max(1, trend.value.length - 1);
const trendY = (value: number) => 152 - (value / trendMax.value) * 112;
const trendLine = (key: string) =>
  trend.value
    .map(
      (item: any, index: number) =>
        `${index ? "L" : "M"}${trendX(index).toFixed(1)},${trendY(item[key]).toFixed(1)}`,
    )
    .join(" ");
const trendArea = (key: string) =>
  `${trendLine(key)} L${trendX(trend.value.length - 1).toFixed(1)},152 L42,152 Z`;
const barWidth = (value: number, max: number) =>
  value ? `${Math.max(2, (value / max) * 100)}%` : "0%";
const initials = (name: string) => name?.slice(-2) || "?";
const scoreText = (row: any) =>
  row.latestScore == null ? "—" : `${row.latestScore} / 100`;
const filteredRows = computed(() => {
  const keyword = filters.value.keyword.trim().toLowerCase();
  return lessonRows.value.filter((row: any) => {
    if (filters.value.subject && row.subject !== filters.value.subject)
      return false;
    if (filters.value.owner && row.owner !== filters.value.owner) return false;
    if (
      filters.value.status === "analyzed" &&
      !row.reportCount
    )
      return false;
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
const dimensionLabel = (dimension: any) =>
  detail.value?.report?.template?.dimensions?.find(
    (item: any) => item.key === dimension.key,
  )?.label || dimension.key;
const dimensionWeight = (dimension: any) =>
  detail.value?.report?.template?.dimensions?.find(
    (item: any) => item.key === dimension.key,
  )?.weight || 0;
const dimensionScore = (dimension: any) =>
  Number(((dimension.score / 5) * dimensionWeight(dimension)).toFixed(2));
const templateSub = (dimensionKey: string, subKey: string) =>
  detail.value?.report?.template?.dimensions
    .find((item: any) => item.key === dimensionKey)
    ?.subdimensions?.find((item: any) => item.key === subKey);
const subWeighted = (sub: any, dimensionKey: string) =>
  Number(
    (
      sub.weightedScore ??
      (sub.score / 5) * (templateSub(dimensionKey, sub.key)?.weight || 0)
    ).toFixed(2),
  );
const findingText = (item: any) =>
  typeof item === "string" ? item : item?.text || "";
const findingDimension = (item: any) =>
  typeof item === "string"
    ? ""
    : detail.value?.report?.template?.dimensions.find(
        (dimension: any) => dimension.key === item.dimensionKey,
      )?.label ||
      item.dimensionKey ||
      "";
const findingEvidence = (item: any) =>
  typeof item === "string" ? [] : item?.evidence || [];
async function openReport(row: any) {
  if (!row.latestReportId) return;
  detail.value = null;
  detailLoading.value = true;
  await act(async () => {
    detail.value = await api(`/admin/reports/${row.latestReportId}`);
  });
  detailLoading.value = false;
}
async function load() {
  if (state.user.role === "admin") {
    [data.value, integrations.value] = await Promise.all([
      api("/admin/overview"),
      api("/admin/integrations"),
    ]);
  }
}
onMounted(() => act(load));
function edit(u?: any) {
  uid.value = u?.id || "";
  form.value = {
    username: u?.username || "",
    name: u?.name || "",
    role: u?.role || "researcher",
    stage: u?.stage || "",
    quota: u?.quota ?? 20,
    budget: u?.budget ?? 20,
    active: u?.active ?? true,
    password: "",
    mustChange: false,
  };
  subjects.value = [...(u?.subjects || ["信息科技"])];
  subjectQuery.value = "";
  userError.value = "";
  editing.value = true;
}
async function revokeShare(f: any) {
  if (
    !(await confirmAction(
      `确认撤销“${f.name}”的同学科共享？文件仍保留在所有者的私人资料中。`,
      { title: "撤销资料共享", confirmText: "取消共享", danger: true },
    ))
  )
    return;
  await act(async () => {
    await api(`/admin/files/${f.id}/share`, "POST", {
      approved: false,
      confirmed: true,
    });
    await load();
  }, "已撤销该资料的共享");
}
async function save() {
  if (savingUser.value) return;
  userError.value = "";
  if (!subjects.value.length) {
    userError.value = "请至少选择或添加一个任教学科";
    return;
  }
  if (subjectQuery.value.trim()) {
    userError.value = "搜索框中还有未添加的学科，请点击添加或清空后保存";
    return;
  }
  savingUser.value = true;
  try {
    await api(
      uid.value ? `/admin/users/${uid.value}` : "/admin/users",
      uid.value ? "PUT" : "POST",
      {
        ...form.value,
        password: form.value.password || undefined,
        subjects: subjects.value,
      },
    );
    editing.value = false;
    state.notice = "账号配置已保存";
    await Promise.all([load(), refresh()]);
  } catch (e) {
    userError.value = e instanceof Error ? e.message : "保存失败，请重试";
  } finally {
    savingUser.value = false;
  }
}
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>教研管理控制台</h1>
      <p>关注工作量、使用预算与运行异常，保持教研有序运行。</p>
    </div>
    <button v-if="state.user.role === 'admin'" @click="act(load)">
      <Icon name="retry" />刷新数据
    </button>
  </div>
  <div v-if="state.user.role !== 'admin'" class="panel empty">
    当前账号无管理员权限。
  </div>
  <template v-else-if="data"
    ><div class="stats-grid">
      <div
        class="stat-card"
        v-for="s in [
          {
            label: '课堂总数',
            value: data.stats.lessons,
            icon: 'book',
            unit: '堂',
          },
          {
            label: '正式报告',
            value: data.stats.reports,
            icon: 'file',
            unit: '份',
          },
          {
            label: '有效账号',
            value: data.stats.users,
            icon: 'users',
            unit: '人',
          },
          {
            label: 'API估算费用',
            value: data.stats.estimate.toFixed(2),
            icon: 'chart',
            unit: '元',
          },
        ]"
        :key="s.label"
      >
        <div class="stat-icon"><Icon :name="s.icon" :size="25" /></div>
        <div>
          <span>{{ s.label }}</span
          ><strong
            >{{ s.value }}<small>{{ s.unit }}</small></strong
          >
        </div>
      </div>
    </div>
    <div class="tabs">
      <button
        v-for="[v, n] in [
          ['data', '全区评课'],
          ['overview', '运行概览'],
          ['users', '账号与额度'],
          ['sharing', '共享治理'],
          ['tasks', '失败任务'],
          ['audit', '审计日志'],
          ['retention', '音频保留'],
        ]"
        :key="v"
        :class="{ active: tab === v }"
        @click="tab = v"
      >
        {{ n }}
      </button>
    </div>
    <template v-if="tab === 'data'">
      <section class="panel analytics-hero">
        <div class="analytics-hero-copy">
          <p class="eyebrow">全区数据</p>
          <h2>课堂与 AI 评课总览</h2>
          <p class="muted">
            汇总所有教研员上传的课堂、逐字稿和 AI
            分析报告。管理员只读查看，不改变课堂归属。
          </p>
          <div class="analytics-inline-stats">
            <span
              ><strong>{{ data.stats.analyzedLessons }}</strong> 堂已分析</span
            >
            <span
              ><strong>{{
                Math.max(0, data.stats.lessons - data.stats.analyzedLessons)
              }}</strong>
              堂待分析</span
            >
            <span
              ><strong>{{ data.stats.participants }}</strong> 位教研员参与</span
            >
          </div>
        </div>
        <div class="coverage-ring" :style="{ '--value': coverage }">
          <strong>{{ coverage }}<small>%</small></strong>
          <span>课堂分析覆盖率</span>
        </div>
      </section>
      <div class="analytics-grid">
        <section class="panel">
          <div class="section-heading">
            <h2>各学科教研员评课量</h2>
            <span class="count">{{ workload.length }} 人</span>
          </div>
          <div class="chart-legend">
            <span><i class="legend-dot lesson"></i>课堂档案</span>
            <span><i class="legend-dot report"></i>AI 评课报告</span>
          </div>
          <p v-if="!workload.length" class="empty compact">暂无教研员账号</p>
          <div v-for="w in workload" :key="w.id" class="workload-row">
            <span class="chart-name" :title="w.name"
              >{{ w.name }}<small>{{ w.subjects.join(" / ") }}</small></span
            >
            <div class="workload-track">
              <i
                class="lesson"
                :style="{ width: barWidth(w.lessons, workloadMax) }"
              ></i>
              <i
                class="report"
                :style="{ width: barWidth(w.reports, workloadMax) }"
              ></i>
            </div>
            <strong>{{ w.lessons }} / {{ w.reports }}</strong>
          </div>
        </section>
        <section class="panel">
          <div class="section-heading">
            <h2>学科评课覆盖</h2>
            <span class="count">{{ subjectStats.length }} 个学科</span>
          </div>
          <p v-if="!subjectStats.length" class="empty compact">暂无课堂数据</p>
          <div
            v-for="s in subjectStats"
            :key="s.subject"
            class="subject-row"
          >
            <span>{{ s.subject }}</span>
            <div class="subject-track">
              <div class="workload-track">
                <i
                  class="report"
                  :style="{ width: barWidth(s.reports, subjectMax) }"
                ></i>
              </div>
              <small>{{ s.analyzed }} / {{ s.lessons }} 堂已分析</small>
            </div>
            <strong>{{ s.reports }} 份</strong>
          </div>
        </section>
      </div>
      <section class="panel">
        <div class="section-heading">
          <h2>近 7 天教研动态</h2>
          <span class="count">课堂 / 报告</span>
        </div>
        <div v-if="trend.length" class="trend-wrap">
          <svg
            class="trend-chart"
            viewBox="0 0 700 190"
            role="img"
            aria-label="近7天课堂与AI评课报告趋势"
          >
            <defs>
              <linearGradient id="trend-lesson-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#5f9d77" stop-opacity=".24" />
                <stop offset="100%" stop-color="#5f9d77" stop-opacity="0" />
              </linearGradient>
              <linearGradient id="trend-report-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#c7aa63" stop-opacity=".22" />
                <stop offset="100%" stop-color="#c7aa63" stop-opacity="0" />
              </linearGradient>
            </defs>
            <line
              v-for="y in trendGrid"
              :key="y"
              x1="42"
              :y1="y"
              x2="658"
              :y2="y"
              class="trend-grid"
            />
            <path :d="trendArea('lessons')" fill="url(#trend-lesson-fill)" />
            <path :d="trendArea('reports')" fill="url(#trend-report-fill)" />
            <path :d="trendLine('lessons')" class="trend-line lesson" />
            <path :d="trendLine('reports')" class="trend-line report" />
            <circle
              v-for="(d, i) in trend"
              :key="`lesson-${d.date}`"
              :cx="trendX(Number(i))"
              :cy="trendY(d.lessons)"
              r="3.5"
              class="trend-dot lesson"
            >
              <title>课堂 {{ d.lessons }}</title>
            </circle>
            <circle
              v-for="(d, i) in trend"
              :key="`report-${d.date}`"
              :cx="trendX(Number(i))"
              :cy="trendY(d.reports)"
              r="3.5"
              class="trend-dot report"
            >
              <title>报告 {{ d.reports }}</title>
            </circle>
          </svg>
          <div class="trend-labels">
            <span v-for="d in trend" :key="d.date"
              >{{ d.date.slice(5) }}<small>{{ d.lessons }} / {{ d.reports }}</small></span
            >
          </div>
        </div>
      </section>
      <section class="panel">
        <div class="section-heading">
          <h2>全区课堂与 AI 评课明细</h2>
          <span class="count">{{ filteredRows.length }} 条</span>
        </div>
        <div class="data-filters">
          <label
            >学科<select v-model="filters.subject">
              <option value="">全部学科</option>
              <option
                v-for="s in subjectStats"
                :key="s.subject"
                :value="s.subject"
              >
                {{ s.subject }}
              </option>
            </select></label
          ><label
            >教研员<select v-model="filters.owner">
              <option value="">全部账号</option>
              <option
                v-for="w in ownerOptions"
                :key="w.id"
                :value="w.id"
              >
                {{ w.name }}（{{ w.role === "admin" ? "管理员" : "教研员" }}）
              </option>
            </select></label
          ><label
            >状态<select v-model="filters.status">
              <option value="">全部状态</option>
              <option value="analyzed">已分析</option>
              <option value="pending">待分析</option>
            </select></label
          ><label class="data-search"
            >搜索<input
              v-model="filters.keyword"
              placeholder="课题 / 教师 / 学校"
          /></label>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>教研员</th>
                <th>学科</th>
                <th>课堂</th>
                <th>AI 状态</th>
                <th>最新总分</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in filteredRows" :key="row.id">
                <td>
                  <div class="owner-cell">
                    <span class="mini-avatar">{{ initials(row.ownerName) }}</span>
                    <div>
                      <strong>{{ row.ownerName }}</strong>
                      <small>{{
                        row.ownerRole === "admin" ? "管理员" : "教研员"
                      }}</small>
                    </div>
                  </div>
                </td>
                <td>
                  <span class="subject-pill">{{ row.subject }}</span>
                  <small>{{ row.ownerSubjects.join(" / ") }}</small>
                </td>
                <td>
                  <div class="lesson-cell">
                    <strong>{{ row.title }}</strong>
                    <small
                      >{{ row.teacher }} · {{ row.school || "学校未填写" }} ·
                      {{ row.date }}</small
                    >
                  </div>
                </td>
                <td>
                  <span
                    :class="['badge', row.reportCount ? 'green' : 'gold']"
                    >{{ row.reportCount ? "已分析" : "待分析" }}</span
                  >
                  <small v-if="row.reportCount"
                    >{{ row.reportCount }} 份报告</small
                  >
                </td>
                <td>
                  <strong class="score-text">{{ scoreText(row) }}</strong>
                </td>
                <td>
                  <div class="table-actions">
                    <button
                      class="outline"
                      :disabled="!row.latestReportId || detailLoading"
                      @click="openReport(row)"
                    >
                      {{
                        detailLoading
                          ? "读取中…"
                          : row.latestReportId
                            ? "查看分析"
                            : "暂无报告"
                      }}
                    </button>
                    <RouterLink
                      class="button outline"
                      :to="`/admin/lessons/${row.id}`"
                      >查看档案</RouterLink
                    >
                  </div>
                </td>
              </tr>
              <tr v-if="!filteredRows.length">
                <td colspan="6" class="empty compact">没有符合条件的课堂</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
    <template v-if="tab === 'overview'"
      ><section class="panel">
        <h2>录音转码状态</h2>
        <p>
          文件ASR：{{ integrations?.asr ? "已配置" : "未配置或未启用" }} ·
          实时ASR：{{
            integrations?.realtimeAsr ? "已配置" : "未配置或未启用"
          }}
          · AI评课：{{ integrations?.llm ? "已配置" : "未配置或未启用" }}
        </p>
        <p>{{ data.audioTranscoder?.message || "尚未取得转码器状态" }}</p>
        <p v-if="!data.audioTranscoder?.available" class="muted">
          请配置完整音频版FFmpeg并重启API服务；原始录音仍保留。
        </p>
      </section>
      <div class="admin-charts">
        <section class="panel">
          <h2>学科课堂分布</h2>
          <p class="muted">统计课堂数量，不以跨模板分数排列学科绩效</p>
          <div v-if="!data.stats.subjects.length" class="empty compact">
            暂无课堂数据
          </div>
          <div
            v-for="s in data.stats.subjects"
            :key="s.subject"
            class="bar-row"
          >
            <span>{{ s.subject }}</span
            ><meter
              :value="s.count"
              :max="Math.max(1, data.stats.lessons)"
            ></meter
            ><strong>{{ s.count }}</strong>
          </div>
        </section>
        <section class="panel">
          <h2>教研员工作量</h2>
          <p class="muted">课堂档案与正式报告数量</p>
          <div v-for="u in data.stats.workload" :key="u.id" class="bar-row">
            <span>{{ u.name }}</span
            ><meter
              :value="u.lessons"
              :max="Math.max(1, data.stats.lessons)"
            ></meter
            ><strong>{{ u.lessons }} / {{ u.reports }}</strong>
          </div>
        </section>
        <section class="panel">
          <h2>最近 7 天任务趋势</h2>
          <div class="mini-chart">
            <div v-for="d in data.stats.trend" :key="d.date">
              <div>
                <i
                  :style="{ height: `${d.lessons * 15 + 2}px` }"
                  :title="`课堂${d.lessons}`"
                ></i
                ><i
                  class="gold-bar"
                  :style="{ height: `${d.reports * 15 + 2}px` }"
                  :title="`报告${d.reports}`"
                ></i>
              </div>
              <small>{{ d.date.slice(5) }}</small
              ><span>{{ d.lessons }} / {{ d.reports }}</span>
            </div>
          </div>
        </section>
      </div>
      <div class="dashboard-columns">
        <section class="panel">
          <div class="section-heading">
            <h2>近期异常任务</h2>
            <button @click="tab = 'tasks'">查看全部</button>
          </div>
          <div
            v-for="t in data.tasks.slice(-5).reverse()"
            :key="t.id"
            class="task-row"
          >
            <Icon name="alert" />
            <div>
              <strong
                >{{ t.kind === "asr" ? "音频转写" : "AI评课" }} ·
                {{ t.status === "blocked" ? "外部接入待配置" : "失败" }}</strong
              ><small>{{ t.error }}</small>
            </div>
          </div>
          <p v-if="!data.tasks.length" class="empty compact">暂无异常任务</p>
        </section>
        <section class="panel">
          <h2>运行与隐私边界</h2>
          <div class="checklist">
            <Icon name="shield" />
            <p>
              独立教研运行环境<small
                >独立数据库、文件和进程，不影响现有平台</small
              >
            </p>
          </div>
          <div class="checklist">
            <Icon name="folder" />
            <p>
              本地私有存储 {{ size(data.stats.bytes)
              }}<small>录音不经公开URL暴露</small>
            </p>
          </div>
          <div class="checklist">
            <Icon name="chart" />
            <p>
              费用为保守估算<small>包含失败外部请求预估，不代表账单结算</small>
            </p>
          </div>
          <button class="outline wide" @click="tab = 'users'">
            <Icon name="users" />管理账号与预算
          </button>
        </section>
      </div></template
    >
    <section v-if="tab === 'sharing'" class="panel">
      <h2>共享资源治理与历史申请</h2>
      <p class="warning">
        教研员可主动共享授权参考资料，无需逐件审批。管理员可撤销不当共享；旧版待审批记录保持原状态，不会自动公开。
      </p>
      <h3>已共享资源</h3>
      <div v-for="f in data.sharedResources || []" :key="f.id" class="file-row">
        <Icon name="file" />
        <div>
          <strong>{{ f.name }}</strong
          ><small
            >{{ f.subject }} ·
            {{ data.users.find((u: any) => u.id === f.owner)?.name }}</small
          >
        </div>
        <button class="danger" @click="revokeShare(f)">撤销不当共享</button>
      </div>
      <p v-if="!data.sharedResources?.length" class="empty compact">
        暂无已共享资源
      </p>
      <h3>历史待审批申请</h3>
      <div v-for="f in data.shareRequests" :key="f.id" class="file-row">
        <Icon name="file" />
        <div>
          <strong>{{ f.name }}</strong
          ><small
            >{{ f.subject }} ·
            {{ data.users.find((u: any) => u.id === f.owner)?.name }} ·
            {{ fmt(f.created) }}</small
          >
        </div>
        <button
          class="outline"
          @click="
            act(async () => {
              await api(`/admin/files/${f.id}/share`, 'POST', {
                approved: true,
                confirmed: true,
              });
              await load();
            }, '同学科共享已批准')
          "
        >
          批准同学科共享</button
        ><button
          @click="
            act(async () => {
              await api(`/admin/files/${f.id}/share`, 'POST', {
                approved: false,
                confirmed: true,
              });
              await load();
            }, '已驳回申请')
          "
        >
          驳回
        </button>
      </div>
      <p v-if="!data.shareRequests?.length" class="empty compact">
        暂无历史待审批申请
      </p>
    </section>
    <section v-if="tab === 'users'" class="panel">
      <div class="section-heading">
        <h2>独立账号与权限</h2>
        <button class="primary" @click="edit()">
          <Icon name="plus" />创建账号
        </button>
      </div>
      <form v-if="editing" @submit.prevent="save" class="form-grid admin-form" aria-label="账号配置">
        <fieldset class="account-fields" :disabled="savingUser">
        <label
          >登录账号<input
            v-model="form.username"
            required
            pattern="[a-zA-Z0-9_.-]{3,40}" /></label
        ><label>姓名<input v-model="form.name" required /></label
        ><label
          >角色<select v-model="form.role">
            <option value="researcher">学科教研员</option>
            <option value="admin">管理员</option>
          </select></label
        ><label
          >任教学段<select v-model="form.stage" :required="form.role === 'researcher'">
            <option value="" disabled>请选择学段</option>
            <option>小学</option><option>初中</option><option>高中</option><option>中职</option>
          </select></label>
        <fieldset class="subject-picker span-2">
          <legend>任教学科</legend>
          <p class="muted">可选多个，首项为新建课堂的默认学科；新学科随账号一起保存。</p>
          <div class="subject-tags" aria-label="已选学科">
            <button v-for="(s, index) in subjects" :key="s" type="button" :aria-label="`移除学科${s}`" @click="subjects.splice(index, 1)">
              {{ s }}{{ index === 0 ? '（默认）' : '' }} ×
            </button>
          </div>
          <label>搜索或输入新学科<input v-model="subjectQuery" maxlength="200" placeholder="搜索已有学科，或输入新名称" @keydown.enter.prevent="addSubject(subjectQuery)" /></label>
          <div class="subject-options" aria-label="可选学科">
            <button v-for="s in subjectOptions" :key="s" type="button" :disabled="subjects.includes(s)" @click="addSubject(s)">{{ s }}{{ subjects.includes(s) ? ' ✓' : '' }}</button>
            <button v-if="subjectQuery.trim() && !subjectOptions.includes(subjectQuery.trim())" type="button" class="primary" @click="addSubject(subjectQuery)">添加“{{ subjectQuery.trim() }}”</button>
          </div>
        </fieldset>
        <label
          >次数额度<input
            v-model.number="form.quota"
            type="number"
            min="0"
            required /></label
        ><label
          >预算上限（元）<input
            v-model.number="form.budget"
            type="number"
            min="0"
            step="0.01"
            required /></label
        ><label
          >{{ uid ? "重置密码（留空保持）" : "初始密码"
          }}<input
            v-model="form.password"
            type="password"
            autocomplete="new-password"
            :required="!uid" /></label
        ><label class="checkbox"
          ><input
            v-model="form.mustChange"
            type="checkbox"
          />新设或重置密码需下次登录修改（临时密码或风险账号）</label
        ><label class="checkbox"
          ><input v-model="form.active" type="checkbox" />账号启用</label
        >
        <div class="button-row">
          <button class="primary">{{ savingUser ? '正在保存…' : '保存账号' }}</button
          ><button type="button" @click="editing = false">取消</button>
        </div>
        </fieldset>
        <p v-if="userError" role="alert" class="span-2">{{ userError }}</p>
      </form>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>姓名 / 账号</th>
              <th>角色 / 学科</th>
              <th>次数</th>
              <th>预算</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in data.users" :key="u.id">
              <td>
                <strong>{{ u.name }}</strong
                ><small>{{ u.username }}</small>
              </td>
              <td>
                {{ u.role === "admin" ? "管理员" : "教研员"
                }}<small>{{ u.stage || "学段待补充" }} · {{ u.subjects.join("、") }}</small>
              </td>
              <td>{{ u.used }} / {{ u.quota }}</td>
              <td>¥{{ u.budget }}</td>
              <td>
                <span :class="['badge', u.active ? 'green' : 'gold']">{{
                  u.active ? "启用" : "停用"
                }}</span>
              </td>
              <td><button @click="edit(u)">配置 / 重置</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <section v-if="tab === 'tasks'" class="panel">
      <h2>失败与阻塞任务</h2>
      <div
        v-for="t in data.tasks.slice().reverse()"
        :key="t.id"
        class="task-detail"
      >
        <strong>{{ t.kind }} · {{ t.status }}</strong>
        <p>{{ t.error }}</p>
        <small>{{ fmt(t.created) }} · {{ t.id }}</small>
        <button
          v-if="t.status === 'failed'"
          @click="
            act(async () => {
              await api('/admin/circuits/reset', 'POST', {
                owner: t.owner,
                kind: t.kind,
              });
              await load();
            }, '该账号的服务熔断已解除')
          "
        >
          解除此账号熔断
        </button>
      </div>
      <p v-if="!data.tasks.length" class="empty compact">暂无失败任务</p>
    </section>
    <section v-if="tab === 'audit'" class="panel">
      <h2>操作审计（最近200条）</h2>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>时间</th>
              <th>操作人</th>
              <th>动作</th>
              <th>目标</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in data.audits" :key="a.id">
              <td>{{ fmt(a.created) }}</td>
              <td>
                {{
                  data.users.find((u: any) => u.id === a.owner)?.name || a.owner
                }}
              </td>
              <td>{{ a.action }}</td>
              <td>{{ a.target }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <section v-if="tab === 'retention'" class="panel">
      <h2>原始录音保留与清理</h2>
      <p class="warning">
        录音满90天仅进入可清理状态。默认没有自动删除任务；须提前提示、核验独立备份并由管理员确认。正式报告长期保留。
      </p>
      <label
        >已核验备份位置或编号<input
          v-model="backup"
          placeholder="真实备份位置 / 校验记录编号"
      /></label>
      <div v-for="f in data.retention" :key="f.id" class="file-row">
        <Icon name="mic" />
        <div>
          <strong>{{ f.name }}</strong
          ><small
            >{{ fmt(f.created) }} ·
            {{
              f.backupVerified ? "备份已核验" : "唯一副本风险：尚未核验备份"
            }}</small
          >
        </div>
        <button
          :disabled="!backup"
          @click="
            act(async () => {
              await api(`/admin/files/${f.id}/retention`, 'POST', {
                action: 'verifyBackup',
                backupReference: backup,
                confirmed: true,
              });
              await load();
            })
          "
        >
          记录备份核验</button
        ><button
          :disabled="!f.backupVerified || !backup"
          class="danger"
          @click="
            act(async () => {
              if (
                !(await confirmAction(
                  '确认已提前告知资料所有人，且备份可恢复？本操作将撤销原始录音访问。',
                  {
                    title: '撤销录音访问',
                    confirmText: '撤销访问',
                    danger: true,
                  },
                ))
              )
                return false;
              await api(`/admin/files/${f.id}/retention`, 'POST', {
                action: 'delete',
                backupReference: backup,
                confirmed: true,
              });
              await load();
            }, '已撤销访问；物理清理由离线维护流程执行')
          "
        >
          二次确认清理
        </button>
      </div>
      <p v-if="!data.retention.length" class="empty compact">
        没有满90天的原始录音，不执行删除。
      </p>
    </section>
  </template>
  <Teleport to="body">
    <div v-if="detail" class="modal-backdrop" @click.self="detail = null">
      <section class="panel modal admin-report-modal">
        <div class="section-heading">
          <div>
            <p class="eyebrow">AI 评课报告</p>
            <h2>{{ detail.report.title }}</h2>
          </div>
          <button @click="detail = null">关闭</button>
        </div>
        <div class="report-detail-meta">
          <span>教研员：{{ detail.owner?.name || "已删除账号" }}</span>
          <span>学科：{{ detail.lesson.subject }}</span>
          <span>授课教师：{{ detail.lesson.teacher }}</span>
          <span>听课日期：{{ detail.lesson.date }}</span>
          <span>归档时间：{{ fmt(detail.report.created) }}</span>
        </div>
        <div class="report-detail-score">
          <div class="score-ring">
            <strong>{{ hundredScore(detail.report.evaluation) }}</strong>
            <small>/ 100</small>
            <span>AI 总分</span>
          </div>
          <p>{{ detail.report.evaluation.summary }}</p>
        </div>
        <p v-if="detail.report.evaluation.oralReview" class="report-oral">
          {{ detail.report.evaluation.oralReview }}
        </p>
        <h3>维度表现</h3>
        <div
          v-for="d in detail.report.evaluation.dimensions"
          :key="d.key"
          class="report-dimension"
        >
          <div>
            <strong>{{ dimensionLabel(d) }}</strong>
            <span>{{ d.score }} / 5 · 折算 {{ dimensionScore(d) }} 分</span>
          </div>
          <div class="dimension-track">
            <i :style="{ width: `${(d.score / 5) * 100}%` }"></i>
          </div>
          <small>{{ d.reason }}</small>
          <div
            v-for="sub in d.subdimensions || []"
            :key="sub.key"
            class="subdimension-row"
          >
            <div class="subdimension-head">
              <strong
                >{{ sub.key }}
                {{ templateSub(d.key, sub.key)?.label || sub.key }}</strong
              >
              <span
                >{{ subWeighted(sub, d.key) }} /
                {{ templateSub(d.key, sub.key)?.weight || 0 }} 分</span
              >
            </div>
            <p class="muted">{{ sub.reason }}</p>
            <small v-for="(e, j) in sub.evidence || []" :key="j"
              >“{{ e.quote }}”</small
            >
          </div>
        </div>
        <div class="report-columns">
          <section>
            <h3>亮点</h3>
            <ul>
              <li
                v-for="(item, i) in detail.report.evaluation.highlights"
                :key="i"
              >
                {{ findingText(item) }}
                <span v-if="findingDimension(item)" class="badge">{{
                  findingDimension(item)
                }}</span>
                <small v-for="(e, j) in findingEvidence(item)" :key="j"
                  >“{{ e.quote }}”</small
                >
              </li>
            </ul>
            <p v-if="!detail.report.evaluation.highlights?.length" class="muted">
              暂无
            </p>
          </section>
          <section>
            <h3>问题</h3>
            <ul>
              <li v-for="(item, i) in detail.report.evaluation.issues" :key="i">
                {{ findingText(item) }}
                <span v-if="findingDimension(item)" class="badge">{{
                  findingDimension(item)
                }}</span>
                <small v-for="(e, j) in findingEvidence(item)" :key="j"
                  >“{{ e.quote }}”</small
                >
              </li>
            </ul>
            <p v-if="!detail.report.evaluation.issues?.length" class="muted">
              暂无
            </p>
          </section>
          <section>
            <h3>建议</h3>
            <ul>
              <li
                v-for="(item, i) in detail.report.evaluation.suggestions"
                :key="i"
              >
                {{ item }}
              </li>
            </ul>
          </section>
        </div>
        <p class="report-disclaimer">
          {{
            detail.report.evaluation.disclaimer ||
            "AI自动生成，供教研参考；不等同人事考核结论"
          }}
        </p>
      </section>
    </div>
  </Teleport>
</template>
