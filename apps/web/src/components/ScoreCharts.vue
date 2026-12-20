<script setup lang="ts">
import { computed } from "vue";
import { weightedScore } from "../scores";
const props = defineProps<{ report: any }>();
const dimensions = computed(() => props.report.evaluation.dimensions);
const templateOf = (key: string) =>
  props.report.template.dimensions.find((item: any) => item.key === key);
// 雷达轴空间有限，取“·”前的短名；完整名称与得分保留在轴提示和右侧列表中。
const shortLabel = (d: any) => {
  const label = String(templateOf(d.key)?.label || "").trim();
  if (!label) return d.key;
  return label.split("·")[0].trim() || label;
};
const fullLabel = (d: any) => String(templateOf(d.key)?.label || d.key);
const center = { x: 210, y: 172 };
const radius = 108;
const angleOf = (i: number) =>
  (i * Math.PI * 2) / dimensions.value.length - Math.PI / 2;
const point = (i: number, value: number) => {
  const angle = angleOf(i);
  return [
    center.x + Math.cos(angle) * value * radius,
    center.y + Math.sin(angle) * value * radius,
  ];
};
const polygon = (scale: number) =>
  dimensions.value
    .map((_: any, i: number) => point(i, scale).join(","))
    .join(" ");
const actual = computed(() =>
  dimensions.value
    .map((d: any, i: number) => point(i, d.score / 5).join(","))
    .join(" "),
);
const anchorOf = (i: number) => {
  const cos = Math.cos(angleOf(i));
  return cos > 0.35 ? "start" : cos < -0.35 ? "end" : "middle";
};
const labelOffset = (i: number) => (anchorOf(i) === "start" ? 6 : anchorOf(i) === "end" ? -6 : 0);
const percent = (d: any) => Math.round((Number(d.score) / 5) * 100);
</script>
<template>
  <section class="panel">
    <h2>维度表现与得分构成</h2>
    <p class="muted">
      雷达图比较各维度达成比例；右侧显示按模板权重折算的实际得分。总分 =
      各项得分之和。
    </p>
    <div class="score-charts">
      <svg
        viewBox="0 0 420 340"
        role="img"
        aria-label="各评价维度达成比例雷达图"
      >
        <polygon
          v-for="n in 5"
          :key="n"
          :points="polygon(n / 5)"
          fill="none"
          stroke="#dce6e1"
        />
        <line
          v-for="(_, i) in dimensions"
          :key="i"
          :x1="center.x"
          :y1="center.y"
          :x2="point(Number(i), 1)[0]"
          :y2="point(Number(i), 1)[1]"
          stroke="#dce6e1"
        />
        <text
          v-for="n in 5"
          :key="`tick-${n}`"
          class="radar-tick"
          :x="point(0, n / 5)[0] + 6"
          :y="point(0, n / 5)[1] + 3"
        >
          {{ n * 20 }}%
        </text>
        <polygon
          :points="actual"
          fill="#16815f33"
          stroke="#16815f"
          stroke-width="2"
        />
        <circle
          v-for="(d, i) in dimensions"
          :key="`dot-${d.key}`"
          :cx="point(Number(i), d.score / 5)[0]"
          :cy="point(Number(i), d.score / 5)[1]"
          r="3.5"
          fill="#16815f"
        />
        <text
          v-for="(d, i) in dimensions"
          :key="`label-${d.key}`"
          class="radar-label"
          :x="point(Number(i), 1.16)[0] + labelOffset(Number(i))"
          :y="point(Number(i), 1.16)[1] + (Number(i) === 0 ? -4 : 5)"
          :text-anchor="anchorOf(Number(i))"
        >
          <title>
            {{ fullLabel(d) }} · {{ weightedScore(d, report.template) }} /
            {{ templateOf(d.key)?.weight }} 分
          </title>
          {{ shortLabel(d) }}
        </text>
      </svg>
      <div class="score-contributions">
        <div v-for="(d, i) in dimensions" :key="d.key">
          <label :for="`contribution-${d.key}`"
            >{{ Number(i) + 1 }}.
            {{ fullLabel(d) }}</label
          >
          <div class="contribution-row">
            <meter
              :id="`contribution-${d.key}`"
              min="0"
              max="100"
              :value="weightedScore(d, report.template)"
            ></meter>
            <small class="contribution-rate">{{ percent(d) }}%</small>
            <strong
              >{{ weightedScore(d, report.template) }} /
              {{ templateOf(d.key)?.weight }}
              分</strong
            >
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
