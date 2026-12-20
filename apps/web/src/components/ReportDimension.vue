<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{
  dimension: any;
  templateDimension: any;
  segments?: any[];
  timingAvailable?: boolean;
  seekable?: boolean;
}>();
const emit = defineEmits<{ seek: [evidence: any] }>();
const subdimensions = computed(() =>
  Array.isArray(props.dimension?.subdimensions)
    ? props.dimension.subdimensions
    : [],
);
const templateSub = (key: string) =>
  (props.templateDimension?.subdimensions || []).find(
    (item: any) => item.key === key,
  );
const weighted = (item: any, weight: number) =>
  Number(
    (
      item?.weightedScore ?? ((Number(item?.score) || 0) / 5) * (weight || 0)
    ).toFixed(2),
  );
const displayTime = (n: number) =>
  `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
const evidenceLabel = (evidence: any) => {
  const index = evidence?.segment;
  const segment =
    props.timingAvailable &&
    index !== null &&
    index !== undefined &&
    Number.isInteger(index)
      ? props.segments?.[index]
      : null;
  return segment
    ? displayTime(segment.start)
    : "原文引用 · 无时间定位";
};
const canSeek = (evidence: any) =>
  !!props.seekable &&
  !!props.timingAvailable &&
  evidence?.segment !== null &&
  evidence?.segment !== undefined;
</script>
<template>
  <div class="evidence-card">
    <h3>
      {{ templateDimension?.label || dimension.key }}
      <span
        >{{ weighted(dimension, templateDimension?.weight) }} /
        {{ templateDimension?.weight || 0 }} 分</span
      >
    </h3>
    <p>{{ dimension.reason }}</p>
    <p
      v-if="!dimension.evidence?.length && !subdimensions.length"
      class="warning"
    >
      证据不足：该维度分数仅供参考，暂无可核对的原文引用。
    </p>
    <div
      v-for="sub in subdimensions"
      :key="sub.key"
      class="subdimension-row"
    >
      <div class="subdimension-head">
        <strong
          >{{ sub.key }}
          {{ templateSub(sub.key)?.label || sub.key }}</strong
        >
        <span
          >{{ weighted(sub, templateSub(sub.key)?.weight) }} /
          {{ templateSub(sub.key)?.weight || 0 }} 分</span
        >
      </div>
      <p>{{ sub.reason }}</p>
      <p v-if="!sub.evidence?.length" class="warning">
        证据不足：该小项暂无可核对的原文引用。
      </p>
      <button
        v-for="(evidence, i) in sub.evidence || []"
        :key="i"
        class="quote"
        :disabled="!canSeek(evidence)"
        @click="emit('seek', evidence)"
      >
        <small>{{ evidenceLabel(evidence) }}</small>“{{ evidence.quote }}”
      </button>
    </div>
    <button
      v-for="(evidence, i) in dimension.evidence || []"
      :key="`dimension-${i}`"
      class="quote"
      :disabled="!canSeek(evidence)"
      @click="emit('seek', evidence)"
    >
      <small>{{ evidenceLabel(evidence) }}</small>“{{ evidence.quote }}”
    </button>
  </div>
</template>
