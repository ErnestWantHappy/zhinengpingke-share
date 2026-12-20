<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { state, api, act, taskLabel } from "../state";
import Icon from "../components/Icon.vue";
const overview = ref<any>(null);
const isAdmin = computed(() => state.user.role === "admin");
const ownLessons = computed(() =>
  state.data.lessons
    .filter((l: any) => !!l.id)
    .slice()
    .reverse(),
);
const lessons = computed(() =>
  isAdmin.value
    ? (overview.value?.lessonRows || [])
        .slice()
        .sort(
          (a: any, b: any) =>
            Date.parse(b.updated || b.created) -
            Date.parse(a.updated || a.created),
        )
    : ownLessons.value,
);
const reports = computed(() => state.data.reports);
const hasReport = (lesson: any) =>
  isAdmin.value
    ? lesson.reportCount > 0
    : reports.value.some((r: any) => r.lessonId === lesson.id);
const active = computed(() =>
  state.data.tasks.filter((t: any) =>
    ["queued", "running", "blocked", "failed"].includes(t.status),
  ),
);
const statCards = computed(() =>
  isAdmin.value
    ? [
        {
          icon: "book",
          label: "全区课堂",
          value: overview.value?.stats.lessons ?? 0,
          unit: "堂",
        },
        {
          icon: "file",
          label: "AI评课报告",
          value: overview.value?.stats.reports ?? 0,
          unit: "份",
        },
        {
          icon: "chart",
          label: "已分析课堂",
          value: overview.value?.stats.analyzedLessons ?? 0,
          unit: "堂",
        },
        {
          icon: "users",
          label: "参与教研员",
          value: overview.value?.stats.participants ?? 0,
          unit: "人",
        },
      ]
    : [
        {
          icon: "book",
          label: "我的课堂",
          value: state.data.lessons.length,
          unit: "堂",
        },
        {
          icon: "file",
          label: "正式评课报告",
          value: reports.value.length,
          unit: "份",
        },
        {
          icon: "users",
          label: "授课教师档案",
          value: state.data.teachers.length,
          unit: "位",
        },
        {
          icon: "chart",
          label: "剩余评课次数",
          value: Math.max(0, state.user.quota - state.user.used),
          unit: "次",
        },
      ],
);
onMounted(() => {
  if (isAdmin.value)
    act(async () => {
      overview.value = await api("/admin/overview");
    });
});
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>您好，{{ state.user.name }}<span class="heading-dot">。</span></h1>
    </div>
    <div class="date-label">
      {{
        new Date().toLocaleDateString("zh-CN", {
          year: "numeric",
          month: "long",
          day: "numeric",
          weekday: "long",
        })
      }}
    </div>
  </div>
  <section class="hero">
    <div class="hero-copy">
      <h2>评你所见，研有所据。</h2>
      <p>把课堂中的每一次思考，<br />变成教师成长的下一步。</p>
      <RouterLink class="button hero-button" to="/lessons?new=1"
        ><Icon name="mic" />开始评课<Icon name="arrow"
      /></RouterLink>
    </div>
    <div class="hero-visual">
      <div class="orbit"></div>
      <div class="book-illustration"><Icon name="book" :size="140" /></div>
      <span class="floating-note"
        >教 · 学 · 评<br /><strong>一致性</strong></span
      >
    </div>
  </section>
  <section v-if="state.user.role === 'admin'" class="panel admin-entry">
    <div>
      <p class="eyebrow">管理员视角</p>
      <h2>全区课堂与 AI 评课</h2>
      <p class="muted">
        汇总所有教研员上传的课堂、正式报告、学科与人员分布。
      </p>
    </div>
    <RouterLink class="button primary" to="/admin"
      >进入全区评课<Icon name="next" :size="16"
    /></RouterLink>
  </section>
  <div class="stats-grid">
    <div
      class="stat-card"
      v-for="item in statCards"
      :key="item.label"
    >
      <div class="stat-icon"><Icon :name="item.icon" :size="24" /></div>
      <div>
        <span>{{ item.label }}</span
        ><strong
          >{{ item.value }}<small>{{ item.unit }}</small></strong
        >
      </div>
    </div>
  </div>
  <div class="dashboard-columns">
    <section class="panel">
      <div class="section-heading">
        <h2>
          {{ isAdmin ? "全区最近课堂" : "最近课堂"
          }}<span class="count">{{ lessons.length }}</span>
        </h2>
        <RouterLink :to="isAdmin ? '/admin/lessons' : '/lessons'"
          >{{
            isAdmin ? `查看全部 ${lessons.length} 堂` : "全部课堂"
          }}
          <Icon name="next" :size="16"
        /></RouterLink>
      </div>
      <p v-if="lessons.length > 5" class="muted lesson-list-note">
        这里显示最近 5 堂，共 {{ lessons.length }} 堂；其余请点“查看全部”。
      </p>
      <div v-if="!lessons.length" class="empty">
        <Icon name="book" :size="42" />
        <h3>{{ isAdmin ? "全区暂无课堂" : "从您的第一堂课开始" }}</h3>
        <p>
          {{
            isAdmin
              ? "教研员上传课堂后，可在这里查看全区最新动态。"
              : "创建课堂后，即可录音、整理逐字稿与开展循证评课。"
          }}
        </p>
        <RouterLink
          class="button outline"
          :to="isAdmin ? '/admin/lessons' : '/lessons?new=1'"
          ><Icon :name="isAdmin ? 'chart' : 'plus'" />{{
            isAdmin ? "进入全区档案" : "新建课堂"
          }}</RouterLink
        >
      </div>
      <RouterLink
        v-for="l in lessons.slice(0, 5)"
        :key="l.id"
        :to="isAdmin ? `/admin/lessons/${l.id}` : `/lessons/${l.id}`"
        class="lesson-row"
        ><div class="subject-tile">
          <Icon name="book" :size="25" /><small>{{ l.subject }}</small>
        </div>
        <div class="lesson-info">
          <h3>{{ l.title }}</h3>
          <p>
            {{ isAdmin ? l.ownerName + " · " : "" }}{{ l.teacher }} ·
            {{ l.school || "学校待补充" }} ·
            {{ l.grade || "年级待补充" }}
          </p>
          <small>{{ l.date }}</small>
        </div>
        <span
          :class="['badge', hasReport(l) ? 'green' : 'gold']"
          >{{ hasReport(l) ? "已归档" : "待评课" }}</span
        ><Icon name="next" :size="17"
      /></RouterLink>
    </section>
    <div class="side-panels">
      <section class="panel quick-panel">
        <div class="section-heading">
          <h2>快捷开始</h2>
          <Icon name="arrow" />
        </div>
        <RouterLink to="/lessons?new=1" class="quick-card"
          ><span class="quick-icon"><Icon name="upload" /></span>
          <div>
            <strong>开始评课</strong><small>现场录音、已有录音或逐字稿三选一</small>
          </div>
          <Icon name="next" :size="16" /></RouterLink
        ><RouterLink to="/templates" class="quick-card gold-card"
          ><span class="quick-icon"><Icon name="sliders" /></span>
          <div>
            <strong>选择评价标准</strong
            ><small>统一核心维度，关注学科特色</small>
          </div>
          <Icon name="next" :size="16"
        /></RouterLink>
      </section>
      <section class="panel">
        <div class="section-heading">
          <h2>任务动态</h2>
          <span class="count">{{ active.length }}</span>
        </div>
        <p class="muted" v-if="!active.length">
          暂无待处理任务。您可以安心开启新的课堂。
        </p>
        <RouterLink
          v-for="t in active.slice(-3)"
          :key="t.id"
          :to="`/lessons/${t.lessonId}?tab=analysis`"
          class="task-row"
          ><span class="status-dot"></span>
          <div>
            <strong
              >{{ t.kind === "asr" ? "课堂转写" : "AI评课" }} ·
              {{ taskLabel(t.status) }}</strong
            ><small>{{ t.error || "离开页面后任务仍会继续" }}</small>
          </div></RouterLink
        >
      </section>
      <section class="privacy-note">
        <Icon name="shield" />
        <div>
          <strong>有边界的智能，有依据的评价</strong>
          <p>
            AI报告供教研参考，不等同人事考核结论。课堂资料仅在您明确授权后向外部服务发送。
          </p>
        </div>
      </section>
    </div>
  </div>
</template>
