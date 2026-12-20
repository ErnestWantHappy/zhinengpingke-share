<script setup lang="ts">
import { computed, ref } from "vue";
import { state, api } from "../state";
const props = withDefaults(defineProps<{ file: any; label?: string }>(), {
  label: "查看解析文字",
});
const busy = ref(false);
const error = ref("");
const pdf = computed(() => /\.pdf$/i.test(props.file.name));
const pending = computed(() =>
  ["queued", "running", "finishing"].includes(props.file.ocrStatus),
);
const retry = computed(() =>
  ["failed", "partial", "blocked"].includes(props.file.ocrStatus),
);
const text = computed(() =>
  String(props.file.extracted || "")
    .replace(/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/gim, "")
    .trim(),
);
async function recognize() {
  if (busy.value || pending.value) return;
  busy.value = true;
  error.value = "";
  try {
    const file = await api(`/files/${props.file.id}/ocr`, "POST");
    const index = state.data.files.findIndex((f: any) => f.id === file.id);
    if (index >= 0) state.data.files[index] = file;
  } catch (e) {
    error.value = e instanceof Error ? e.message : "识别未开始，请重试";
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="document-text">
    <div
      v-if="pdf && (file.ocrStatus || !text)"
      role="status"
      aria-live="polite"
    >
      <p v-if="pending">
        {{
          file.ocrStatus === "queued"
            ? "已保存，排队等待本地文字识别"
            : file.ocrStatus === "finishing"
              ? "文字识别完成，正在保存正文"
              : file.ocrCurrentPage
                ? `正在识别第 ${file.ocrCurrentPage} / ${file.ocrTotalPages} 页`
                : "正在读取PDF页面并准备本地识别"
        }}
      </p>
      <progress
        v-if="pending && file.ocrTotalPages"
        :value="file.ocrCompletedPages || 0"
        :max="file.ocrTotalPages"
        :aria-label="`已完成 ${file.ocrCompletedPages || 0} / ${file.ocrTotalPages} 页`"
      ></progress>
      <progress v-else-if="pending" aria-label="正在整理PDF页面"></progress>
      <p v-if="pending" class="muted">
        识别在服务器后台进行，可以离开后回来查看。
      </p>
      <p v-else-if="file.ocrStatus === 'succeeded'" class="muted">
        本地识别完成，共
        {{ file.ocrTotalPages }} 页。模糊文字、公式和手写内容请核对原文件。
      </p>
      <p v-else-if="retry" class="warning">
        {{ file.ocrError
        }}<span v-if="file.ocrTotalPages"
          >（已成功 {{ file.ocrCompletedPages || 0 }} /
          {{ file.ocrTotalPages }} 页）</span
        >
      </p>
      <p v-else-if="!text" class="muted">尚未识别出正文，原文件已保存。</p>
    </div>
    <button
      v-if="
        pdf &&
        file.owner === state.user?.id &&
        !['succeeded', 'not_needed'].includes(file.ocrStatus)
      "
      :disabled="busy || pending"
      @click="recognize"
    >
      {{
        busy
          ? "正在提交…"
          : pending
            ? "文字识别进行中"
            : retry
              ? "重试文字识别"
              : "识别文字"
      }}
    </button>
    <p v-if="error" class="warning" role="alert">{{ error }}</p>
    <details v-if="text">
      <summary>{{ pending || retry ? "查看已识别文字" : label }}</summary>
      <pre class="extracted">{{ text }}</pre>
    </details>
  </div>
</template>
