<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { state, api, act, refresh } from "../state";
import { confirmAction } from "../confirmation";
import { hundredScore } from "../scores";
import Icon from "../components/Icon.vue";
const teacherId = ref("");
const groupId = ref("");
const search = ref("");
const teacherTools = ref<any>();
const targetId = ref("");
const busy = ref(false);
const teachers = computed(() =>
  (state.data.teachers || []).filter((t: any) => !t.mergedInto),
);
const visibleTeachers = computed(() =>
  teachers.value.filter((t: any) =>
    [t.name, t.school, t.subject, ...(t.aliases || [])]
      .filter(Boolean)
      .join(" ")
      .includes(search.value.trim()),
  ),
);
async function loadTools() {
  teacherTools.value = await api("/teachers");
}
onMounted(() => act(loadTools));
async function merge() {
  if (
    !targetId.value ||
    !(await confirmAction(
      "确认这两个档案是同一位教师？合并会关联课堂与成长记录，并保留原记录和回退入口；重名但不同人请勿合并。",
      { title: "合并教师档案", confirmText: "合并档案" },
    ))
  )
    return;
  busy.value = true;
  await act(async () => {
    await api("/teachers/merge", "POST", {
      sourceId: teacherId.value,
      targetId: targetId.value,
      confirmed: true,
    });
    teacherId.value = targetId.value;
    targetId.value = "";
    await refresh();
    await loadTools();
  }, "教师档案已合并，原记录可回退");
  busy.value = false;
}
async function revert(m: any) {
  if (
    !(await confirmAction(
      "确认回退这次教师合并？系统会检查后续关联，恢复原教师归属；若存在冲突会保留当前数据并提示原因。",
      { title: "回退教师档案合并", confirmText: "回退合并" },
    ))
  )
    return;
  busy.value = true;
  await act(async () => {
    await api(`/teachers/merges/${m.id}/revert`, "POST", { confirmed: true });
    await refresh();
    await loadTools();
  }, "教师合并已回退");
  busy.value = false;
}
// 历史模板缺少稳定标识时逐份隔离，避免把不可比较的成绩拼成趋势。
const comparisonKey = (r: any) =>
  `${r.subject}|${r.template?.family || r.template?.id || r.id}|${r.template?.version ?? r.id}`;
const selected = computed(() =>
  state.data.teachers.find((t: any) => t.id === teacherId.value),
);
const reports = computed(() =>
  state.data.reports
    .filter((r: any) => r.teacherId === teacherId.value)
    .slice()
    .sort((a: any, b: any) => a.date.localeCompare(b.date)),
);
const groups = computed(
  () =>
    [...new Set(reports.value.map((r: any) => comparisonKey(r)))] as string[],
);
const group = computed(() =>
  groupId.value && groups.value.includes(groupId.value)
    ? groupId.value
    : groups.value[groups.value.length - 1],
);
const comparable = computed(() =>
  reports.value.filter((r: any) => comparisonKey(r) === group.value),
);
const points = computed(() =>
  comparable.value
    .map(
      (r: any, i: number) =>
        `${50 + (i * 560) / Math.max(1, comparable.value.length - 1)},${220 - hundredScore(r.evaluation) * 1.8}`,
    )
    .join(" "),
);
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>教师成长档案</h1>
      <p>看见每一次课堂变化，让改进建议形成持续的行动。</p>
    </div>
  </div>
  <div class="growth-layout">
    <section class="panel">
      <div class="section-heading">
        <h2>教师档案</h2>
        <span class="count">{{ teachers.length }}</span>
      </div>
      <label
        >查找教师<input
          v-model="search"
          type="search"
          placeholder="姓名、别名、学校或学科"
      /></label>
      <p v-if="!teachers.length" class="empty compact">
        新建课堂后建立教师档案。重名与历史关联不明确的记录需人工核对，不会仅凭姓名合并。
      </p>
      <button
        v-for="t in visibleTeachers"
        :key="t.id"
        :class="['teacher-row', { selected: t.id === teacherId }]"
        @click="
          teacherId = t.id;
          groupId = '';
        "
      >
        <span class="avatar">{{ t.name.slice(-2) }}</span>
        <div>
          <strong>{{ t.name }}</strong
          ><small
            >{{ t.school || "学校未填写" }} ·
            {{ t.subject || "学科待确认" }}</small
          ><small v-if="t.aliases?.length"
            >别名：{{ t.aliases.join("、") }}</small
          ><small v-if="t.needsReview">历史身份待核对</small>
        </div>
        <Icon name="next" :size="17" />
      </button>
      <p
        v-if="teachers.length && !visibleTeachers.length"
        class="empty compact"
      >
        没有匹配的教师，请调整搜索关键词。
      </p>
    </section>
    <div>
      <section v-if="!selected" class="panel empty">
        <Icon name="users" :size="50" />
        <h2>选择一位教师，回看成长足迹</h2>
        <p>仅展示自己授权范围内的教师课堂与正式报告。</p>
      </section>
      <template v-else
        ><section class="panel">
          <div class="section-heading">
            <div>
              <h2>{{ selected.name }}的成长记录</h2>
              <p class="muted">
                {{ selected.school || "学校未填写" }} ·
                {{ reports.length }} 份正式报告
              </p>
            </div>
            <span class="avatar large">{{ selected.name.slice(-2) }}</span>
          </div>
          <div class="warning">
            不同学科、评分模板和版本不可直接等同。图表仅比较同学科、同模板族、同版本的报告。
          </div>
          <details v-if="teacherTools?.canMerge" class="identity-tools">
            <summary>教师身份管理：合并同一人的重复档案</summary>
            <p class="muted">
              当前档案：{{ selected.name }} ·
              {{ selected.school || "学校未填写" }} ·
              {{
                selected.subject || "学科待确认"
              }}。请先核对身份；不同教师即使同名也不应合并。
            </p>
            <label
              >保留哪个教师档案<select v-model="targetId">
                <option value="">选择已确认是同一人的档案</option>
                <option
                  v-for="t in teachers.filter((t: any) => t.id !== teacherId)"
                  :key="t.id"
                  :value="t.id"
                >
                  {{ t.name }} · {{ t.school || "学校未填写" }} ·
                  {{ t.subject || "学科待确认" }}
                </option>
              </select></label
            >
            <button :disabled="!targetId || busy" @click="merge">
              核对并合并
            </button>
          </details>
          <label v-if="groups.length"
            >比较口径<select v-model="groupId">
              <option value="">默认最近口径</option>
              <option v-for="g in groups" :key="g" :value="g">
                {{
                  reports.find((r: any) => comparisonKey(r) === g)?.template
                    .name
                }}
                · v{{ g.split("|")[2] }} · {{ g.split("|")[0] }}
              </option>
            </select></label
          >
          <h3>课堂评价趋势 · /100</h3>
          <p class="empty compact" v-if="!comparable.length">
            该教师尚无正式评课报告。
          </p>
          <svg
            v-else
            viewBox="0 0 660 260"
            class="trend-chart"
            role="img"
            aria-label="同口径课堂评价趋势"
          >
            <g v-for="n in 6" :key="n">
              <line
                x1="45"
                x2="630"
                :y1="220 - (n - 1) * 36"
                :y2="220 - (n - 1) * 36"
                stroke="#e4ebe7"
              />
              <text
                x="20"
                :y="225 - (n - 1) * 36"
                fill="#87948e"
                font-size="12"
              >
                {{ (n - 1) * 20 }}
              </text>
            </g>
            <polyline
              :points="points"
              fill="none"
              stroke="#16815f"
              stroke-width="3"
            />
            <g v-for="(r, i) in comparable" :key="r.id">
              <circle
                :cx="
                  50 + (Number(i) * 560) / Math.max(1, comparable.length - 1)
                "
                :cy="220 - hundredScore(r.evaluation) * 1.8"
                r="5"
                fill="#16815f"
              />
              <text
                :x="50 + (Number(i) * 560) / Math.max(1, comparable.length - 1)"
                :y="210 - hundredScore(r.evaluation) * 1.8"
                text-anchor="middle"
                fill="#155441"
                font-size="13"
              >
                {{ hundredScore(r.evaluation) }}
              </text>
              <text
                :x="50 + (Number(i) * 560) / Math.max(1, comparable.length - 1)"
                y="247"
                text-anchor="middle"
                fill="#87948e"
                font-size="11"
              >
                {{ r.date.slice(5) }}
              </text>
            </g>
          </svg>
          <div
            v-for="d in comparable[0]?.template.dimensions || []"
            :key="d.key"
            class="growth-dimension"
          >
            <strong>{{ d.label }}</strong
            ><span v-for="r in comparable" :key="r.id"
              >{{ r.date }}
              <b>{{
                r.evaluation.dimensions.find((x: any) => x.key === d.key)?.score
              }}</b></span
            >
          </div>
        </section>
        <section class="panel">
          <h2>历次课堂与建议落实</h2>
          <RouterLink
            v-for="r in reports.slice().reverse()"
            :key="r.id"
            :to="`/lessons/${r.lessonId}`"
            class="lesson-row"
            ><div class="lesson-info">
              <h3>{{ r.title }}</h3>
              <p>
                {{ r.date }} · {{ r.template.name }} v{{ r.template.version }}
              </p>
              <small
                >已落实
                {{
                  Object.values(
                    state.data.lessons.find((l: any) => l.id === r.lessonId)
                      ?.suggestions || {},
                  ).filter((s: any) => s.status === "done").length
                }}
                条建议</small
              >
            </div>
            <strong class="green-text"
              >{{ hundredScore(r.evaluation) }}/100</strong
            ><Icon name="next"
          /></RouterLink>
          <p v-if="!reports.length" class="muted">
            暂无正式报告；不会从未完成的任务推算成绩。
          </p>
        </section></template
      >
    </div>
  </div>
  <section v-if="teacherTools?.merges?.length" class="panel">
    <h2>教师合并记录</h2>
    <p class="muted">
      保留原身份与课堂关联记录。回退前会检查合并后是否发生关联变化。
    </p>
    <div v-for="m in teacherTools.merges" :key="m.id" class="task-row">
      <div>
        <strong
          >{{ m.sourceName || m.sourceId }} →
          {{ m.targetName || m.targetId }}</strong
        ><small>{{ m.created }}</small>
      </div>
      <span v-if="m.revertedAt" class="badge">已回退</span
      ><button
        v-else-if="teacherTools.canMerge"
        :disabled="busy"
        @click="revert(m)"
      >
        回退此次合并
      </button>
    </div>
  </section>
</template>
<style scoped>
.identity-tools {
  margin: 16px 0;
}
</style>
