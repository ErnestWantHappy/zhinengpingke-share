<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { state, api, act, refresh } from "../state";
import Icon from "../components/Icon.vue";
import { DEFAULT_DIMENSIONS, DEFAULT_STANDARD } from "../template-defaults";
import { confirmAction } from "../confirmation";
const busy = ref(false),
  feedback = ref(""),
  failed = ref(false);
const editor = ref<HTMLElement>();
const resultMessage = ref<HTMLElement>();
const editing = ref(false),
  previous = ref("");
// 与后端 template-defaults.ts 保持一致：新建模板直接带出团队定稿的量规。
const blank = () => ({
  name: "",
  subject: state.user.subjects?.length === 1 ? state.user.subjects[0] : "通用",
  visibility: "private",
  standard: DEFAULT_STANDARD,
  dimensions: DEFAULT_DIMENSIONS.map((d) => ({
    ...d,
    subdimensions: [] as any[],
  })),
});
const form = ref<any>(blank());
const preview = ref<any>(null);
const previewBusy = ref(false);
const previewError = ref("");
const dimensionLetter = (index: number | string) =>
  String.fromCharCode(65 + Number(index));
const subTotal = (dimension: any) =>
  Number(
    (dimension.subdimensions || [])
      .reduce((n: number, s: any) => n + Number(s.weight || 0), 0)
      .toFixed(2),
  );
const subError = (dimension: any) =>
  !!dimension.subdimensions?.length &&
  Math.abs(subTotal(dimension) - Number(dimension.weight || 0)) >= 0.01;
const hasSubErrors = computed(() =>
  form.value.dimensions.some((d: any) => subError(d)),
);
const totalWeight = computed(() =>
  Number(
    form.value.dimensions
      .reduce((n: number, d: any) => n + Number(d.weight || 0), 0)
      .toFixed(2),
  ),
);
const weightError = computed(
  () => Math.abs(totalWeight.value - 100) >= 0.001,
);
const weightHint = computed(() =>
  totalWeight.value < 100
    ? `还差 ${(100 - totalWeight.value).toFixed(1)}%`
    : `超出 ${(totalWeight.value - 100).toFixed(1)}%`,
);
const labelError = computed(
  () =>
    form.value.dimensions.some((d: any) => !String(d.label || "").trim()) ||
    form.value.dimensions.some((d: any) =>
      (d.subdimensions || []).some((s: any) => !String(s.label || "").trim()),
    ),
);
const subdimensionCount = (template: any) =>
  (template.dimensions || []).reduce(
    (n: number, d: any) => n + (d.subdimensions?.length || 0),
    0,
  );
const templateSummary = (template: any) =>
  `${template.subject} · 百分制总分 · ${template.dimensions.length} 个评价维度${
    subdimensionCount(template)
      ? ` · ${subdimensionCount(template)} 个小维度`
      : ""
  }`;
const displaySubCode = (
  dimensionIndex: number | string,
  subIndex: number | string,
) => `${dimensionLetter(dimensionIndex)}${Number(subIndex) + 1}`;
const isGeneratedUuidKey = (key: string) =>
  /^custom_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    key,
  );
const keyLabel = (key: string) =>
  isGeneratedUuidKey(key) ? "系统生成" : key;
function nextCustomKey() {
  const used = new Set(form.value.dimensions.map((d: any) => d.key));
  let index = 1;
  while (used.has(`custom_${index}`)) index++;
  return `custom_${index}`;
}
function addDimension() {
  form.value.dimensions.push({
    key: nextCustomKey(),
    label: "",
    weight: 10,
    core: false,
    subdimensions: [],
  });
}
function removeDimension(index: number | string) {
  const position = Number(index);
  const dimension = form.value.dimensions[position];
  if (!dimension || dimension.core) return;
  form.value.dimensions.splice(position, 1);
}
function addSubdimension(dimension: any) {
  dimension.subdimensions ||= [];
  if (dimension.subdimensions.length >= 10) return;
  const index = form.value.dimensions.indexOf(dimension);
  // 新小项默认吃掉当前维度剩余分值；一次添加即可与父维度对齐，减少手工凑分。
  const remaining = Math.max(
    0,
    Number(dimension.weight || 0) - subTotal(dimension),
  );
  dimension.subdimensions.push({
    key: displaySubCode(index, dimension.subdimensions.length),
    label: "",
    weight: remaining > 0 ? Number(remaining.toFixed(2)) : 0.1,
  });
}
function removeSubdimension(dimension: any, index: number | string) {
  dimension.subdimensions.splice(Number(index), 1);
}
async function detectSubdimensions() {
  if (previewBusy.value) return;
  previewBusy.value = true;
  previewError.value = "";
  preview.value = null;
  const ok = await act(async () => {
    preview.value = await api("/templates/subdimensions/preview", "POST", {
      standard: form.value.standard,
      dimensions: form.value.dimensions.map((d: any) => ({
        key: d.key,
        label: d.label,
        weight: Number(d.weight),
        core: d.core,
        subdimensions: d.subdimensions || [],
      })),
    });
  });
  previewBusy.value = false;
  if (!ok) previewError.value = state.error;
}
function applyPreview() {
  if (!preview.value) return;
  form.value.dimensions = preview.value.dimensions.map((d: any) => ({
    ...d,
    weight: Number(d.weight),
    subdimensions: (d.subdimensions || []).map((s: any) => ({
      ...s,
      weight: Number(s.weight),
    })),
  }));
  preview.value = null;
  feedback.value = "已应用识别结果，请核对小项名称和分值后再保存。";
}
async function edit(t?: any) {
  feedback.value = "";
  previous.value = t?.owner === state.user.id ? t.id : "";
  if (t) {
    const copy = JSON.parse(
      JSON.stringify({
        name: t.name,
        subject: t.subject,
        visibility: "private",
        standard: t.standard,
        dimensions: t.dimensions,
      }),
    );
    copy.dimensions = (copy.dimensions || []).map((d: any) => ({
      ...d,
      subdimensions: d.subdimensions || [],
    }));
    form.value = copy;
  } else form.value = blank();
  editing.value = true;
  await nextTick();
  editor.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  editor.value?.querySelector("input")?.focus({ preventScroll: true });
}
async function save() {
  if (busy.value) return;
  if (weightError.value) {
    failed.value = true;
    feedback.value = `维度权重合计 ${totalWeight.value}%，必须为 100%（${weightHint.value}）。`;
    return;
  }
  if (labelError.value) {
    failed.value = true;
    feedback.value = "还有维度或小项名称为空，请先补齐。";
    return;
  }
  if (hasSubErrors.value) {
    failed.value = true;
    feedback.value = "有小维度分值合计与维度分值不一致，请先修正后再保存。";
    return;
  }
  busy.value = true;
  feedback.value = "";
  const used = new Set(
    form.value.dimensions.map((d: any) => d.key).filter(Boolean),
  );
  const ensureKey = (dimension: any) => {
    if (dimension.key && !isGeneratedUuidKey(dimension.key))
      return dimension.key;
    let index = 1;
    while (used.has(`custom_${index}`)) index++;
    used.add(`custom_${index}`);
    return `custom_${index}`;
  };
  const payload = {
    ...form.value,
    dimensions: form.value.dimensions.map((d: any, dimensionIndex: number) => ({
      ...d,
      key: ensureKey(d),
      label: String(d.label || "").trim(),
      weight: Number(d.weight),
      subdimensions: (d.subdimensions || []).map(
        (s: any, subIndex: number) => ({
          ...s,
          // 编码按当前二级顺序重排，界面上显示的 A1/A2 就是保存后的 key。
          key: displaySubCode(dimensionIndex, subIndex),
          label: String(s.label || "").trim(),
          weight: Number(s.weight),
        }),
      ),
    })),
  };
  const ok = await act(async () => {
    await api(
      previous.value ? `/templates/${previous.value}/versions` : "/templates",
      "POST",
      payload,
    );
    await refresh();
    editing.value = false;
  }, "模板新版本已保存，历史报告口径保持不变");
  busy.value = false;
  failed.value = !ok;
  feedback.value = ok
    ? "已保存为当前模板，后续评课自动使用。历史报告不变。"
    : state.error;
  await nextTick();
  resultMessage.value?.scrollIntoView({ block: "nearest" });
}
async function remove(t: any) {
  if (
    busy.value ||
    !(await confirmAction(`删除“${t.name}”后恢复初始模板，历史报告不受影响。`, {
      title: "删除评价模板",
      confirmText: "删除并恢复初始模板",
      danger: true,
    }))
  )
    return;
  busy.value = true;
  const ok = await act(async () => {
    await api(`/templates/${t.id}`, "DELETE", { confirmed: true });
    await refresh();
  });
  busy.value = false;
  failed.value = !ok;
  feedback.value = ok
    ? "已删除个人模板，后续评课自动使用初始模板。"
    : state.error;
  await nextTick();
  resultMessage.value?.scrollIntoView({ block: "nearest" });
}
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>评价模板</h1>
      <p>
        每个账号保留一个当前模板，评课自动使用；新建或复制保存后替换原模板。
      </p>
    </div>
    <button class="primary" :disabled="busy || editing" @click="edit()">
      <Icon name="plus" />新建模板
    </button>
  </div>
  <p
    v-if="feedback && !editing"
    ref="resultMessage"
    :role="failed ? 'alert' : 'status'"
  >
    {{ feedback }}
  </p>
  <section
    v-if="editing"
    ref="editor"
    class="panel template-editor"
    aria-label="编辑评价模板"
  >
    <div class="section-heading">
      <h2>{{ previous ? "修改评价模板" : "新建评价模板" }}</h2>
      <button
        :disabled="busy"
        @click="
          editing = false;
          feedback = '';
        "
      >
        取消
      </button>
    </div>
    <form @submit.prevent="save">
      <div class="editor-guide">
        <strong>怎么填</strong>
        <ol>
          <li>先写/粘贴完整评分标准，它说明每个小项“看什么、怎么判断”。</li>
          <li>
            点“从评分标准识别小维度”，系统会按 A/B/C… 把小项自动挂到对应大维度下。
          </li>
          <li>
            核对大维度权重（合计必须 100%）和小项分值；英文编码由系统自动生成，不需要填写。
          </li>
        </ol>
        <p>
          评分标准正文是 AI
          判断的依据，会影响每个小项的理由和分数；报告的分数结构、权重和总分以“维度与小维度”为准。
        </p>
      </div>
      <div class="form-grid">
        <label>模板名称<input v-model="form.name" required /></label
        ><label
          >学科<select v-model="form.subject">
            <option>通用</option>
            <option
              v-for="s in state.user.role === 'admin'
                ? state.data.subjects
                : state.user.subjects"
              :key="s"
            >
              {{ s }}
            </option>
          </select></label
        ><label class="span-2">
          <span>评分标准（完整量规，AI 判断依据）</span>
          <textarea
            v-model="form.standard"
            rows="10"
            required
            minlength="10"
          ></textarea>
          <small class="field-hint"
            >这段文字说明每个小项的具体要求；真正的评分结构和分值在下面的“维度与小维度”。</small
          >
        </label>
      </div>
      <div class="button-row subdimension-detect">
        <button
          type="button"
          :disabled="busy || previewBusy"
          @click="detectSubdimensions"
        >
          {{ previewBusy ? "正在识别…" : "从评分标准识别小维度" }}
        </button>
        <small class="muted">只生成预览，不会自动保存。</small>
      </div>
      <p v-if="previewError" role="alert">{{ previewError }}</p>
      <section v-if="preview" class="subdimension-preview">
        <div class="section-heading">
          <h3>识别结果预览</h3>
          <button type="button" @click="preview = null">关闭</button>
        </div>
        <p class="muted">
          识别到 {{ preview.summary.dimensions }} 个维度、{{
            preview.summary.subdimensions
          }}
          个小项，合计 {{ preview.summary.points }} 分。
        </p>
        <ul v-if="preview.warnings.length" class="warning-list">
          <li v-for="(warning, i) in preview.warnings" :key="i">
            {{ warning }}
          </li>
        </ul>
        <div
          v-for="(d, i) in preview.dimensions"
          :key="d.key"
          class="preview-dimension"
        >
          <h4>{{ dimensionLetter(i) }} · {{ d.label }}（{{ d.weight }} 分）</h4>
          <p v-if="!d.subdimensions?.length" class="muted">
            没有识别到小项，保持平铺评分。
          </p>
          <table v-else class="data-table">
            <thead>
              <tr>
                <th>编码</th>
                <th>小项</th>
                <th>分值</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in d.subdimensions" :key="s.key">
                <td>{{ s.key }}</td>
                <td>{{ s.label }}</td>
                <td>{{ s.weight }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="button-row">
          <button type="button" class="primary" @click="applyPreview">
            应用到当前模板
          </button>
          <button type="button" @click="preview = null">取消</button>
        </div>
      </section>
      <div class="section-heading dimension-heading">
        <div>
          <h3>维度与小维度（评分结构）</h3>
          <p class="section-hint">
            每个大维度下可以有几个小项；小项分数按分值折算成大维度分，再汇总成 100
            分。英文编码由系统自动生成，不需要老师填写。
          </p>
        </div>
      </div>
      <div
        v-for="(d, i) in form.dimensions"
        :key="d.key || i"
        class="dimension-card"
      >
        <div class="dimension-head">
          <span class="dimension-letter">{{ dimensionLetter(i) }}</span>
          <label class="dimension-name"
            >维度名称<input
              v-model="d.label"
              placeholder="例如：问题设计"
              required /></label
          ><label class="dimension-weight"
            >满分 / 权重 %<input
              v-model.number="d.weight"
              type="number"
              min="0.1"
              max="100"
              step="0.1"
              required /></label
          ><span class="badge">{{ d.core ? "统一核心" : "学科自定义" }}</span>
          <code class="dimension-key" title="系统自动生成，不需要填写">{{
            keyLabel(d.key)
          }}</code>
          <button
            v-if="!d.core"
            type="button"
            class="link-button"
            @click="removeDimension(i)"
          >
            移除
          </button>
        </div>
        <div class="subdimension-block">
          <div class="subsection-heading">
            <strong
              >小维度
              <small>{{ subTotal(d) }} / {{ d.weight }} 分</small></strong
            >
            <button
              type="button"
              :disabled="(d.subdimensions || []).length >= 10"
              @click="addSubdimension(d)"
            >
              + 添加小项
            </button>
          </div>
          <p v-if="!d.subdimensions?.length" class="muted subdimension-empty">
            还没有小项。可以点上方“从评分标准识别小维度”，或手动添加。
          </p>
          <div
            v-for="(s, j) in d.subdimensions || []"
            :key="j"
            class="subdimension-edit-row"
          >
            <span class="subdimension-code">{{ displaySubCode(i, j) }}</span>
            <label
              >小项名称<input
                v-model="s.label"
                placeholder="例如：核心问题劣构化"
                required /></label
            ><label class="subdimension-weight"
              >分值<input
                v-model.number="s.weight"
                type="number"
                min="0.1"
                max="100"
                step="0.1"
                required /></label
            ><button
              type="button"
              class="link-button"
              @click="removeSubdimension(d, j)"
            >
              移除
            </button>
          </div>
          <p v-if="subError(d)" class="warning">
            小项分值合计 {{ subTotal(d) }} 分，与维度分值
            {{ d.weight }} 分不一致；请调整后再保存。
          </p>
        </div>
      </div>
      <div class="editor-total" :class="{ invalid: weightError }">
        <strong>维度权重合计 {{ totalWeight }}%</strong>
        <span v-if="weightError">必须为 100%（{{ weightHint }}）</span>
        <span v-else>合计正确</span>
      </div>
      <div class="button-row">
        <button type="button" @click="addDimension">+ 添加学科维度</button>
        <button class="primary" :disabled="busy">
          {{ busy ? "正在保存…" : "保存当前模板" }}
        </button>
      </div>
      <p
        v-if="feedback"
        ref="resultMessage"
        :role="failed ? 'alert' : 'status'"
      >
        {{ feedback }}
      </p>
    </form>
  </section>
  <div class="template-grid">
    <section
      v-for="t in state.data.templates"
      :key="t.id"
      class="panel template-card"
    >
      <div class="section-heading">
        <span class="template-icon"><Icon name="sliders" :size="27" /></span
        ><span class="badge"
          >{{ t.owner === state.user.id ? "当前个人模板" : "初始模板" }} · v{{
            t.version
          }}</span
        >
      </div>
      <h2>{{ t.name }}</h2>
      <p class="muted">{{ templateSummary(t) }}</p>
      <div class="template-weights">
        <div
          v-for="d in t.dimensions"
          :key="d.key"
          class="template-dimension"
        >
          <span
            >{{ d.label }}<small>{{ d.core ? "核心" : "自定义" }}</small></span
          ><strong>{{ d.weight }}%</strong>
          <div v-if="d.subdimensions?.length" class="template-subs">
            <span v-for="s in d.subdimensions" :key="s.key"
              >{{ s.key }} {{ s.label }} {{ s.weight }}分</span
            >
          </div>
        </div>
      </div>
      <details>
        <summary>查看评分标准</summary>
        <p class="standard-text">{{ t.standard }}</p>
      </details>
      <div class="button-row">
        <button class="outline" :disabled="busy || editing" @click="edit(t)">
          {{ t.owner === state.user.id ? "修改当前模板" : "复制并修改"
          }}<Icon name="arrow" :size="17" />
        </button>
        <button
          v-if="t.owner === state.user.id"
          class="danger"
          :disabled="busy || editing"
          @click="remove(t)"
        >
          删除模板
        </button>
      </div>
    </section>
  </div>
</template>
<style scoped>
.template-grid {
  grid-template-columns: minmax(0, 1fr);
  max-width: 960px;
}
.template-editor {
  scroll-margin-top: 16px;
}
.standard-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: #526343;
  font-size: 14px;
}
.template-card h2 {
  overflow-wrap: anywhere;
}
.editor-guide {
  border: 1px solid #dfe9d5;
  border-radius: 8px;
  padding: 12px 16px;
  background: #f7faf2;
  margin-bottom: 16px;
  font-size: 13px;
  color: #526343;
  line-height: 1.8;
}
.editor-guide strong {
  display: block;
  margin-bottom: 4px;
  color: #33502f;
}
.editor-guide ol {
  margin: 0 0 8px 18px;
  padding: 0;
}
.editor-guide p {
  margin: 0;
  color: #6f7f63;
}
.field-hint,
.section-hint {
  display: block;
  margin: 4px 0 0;
  color: #7a8a6f;
  font-size: 12px;
  line-height: 1.6;
}
.subdimension-detect {
  margin: 10px 0;
}
.subdimension-preview {
  margin: 16px 0;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fbfdf8;
}
.subdimension-preview h4 {
  margin: 14px 0 6px;
}
.warning-list {
  margin: 8px 0;
  padding-left: 20px;
  color: #9a6a1f;
}
.dimension-heading {
  align-items: flex-start;
  margin-top: 22px;
}
.dimension-card {
  border: 1px solid #dfe9d5;
  border-radius: 8px;
  padding: 14px 16px;
  margin-top: 12px;
  background: #fcfdf9;
}
.dimension-head {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) 120px auto auto auto;
  align-items: end;
  gap: 10px;
}
.dimension-letter {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: #2f6b4f;
  color: #fff;
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 14px;
  align-self: center;
}
.dimension-name,
.dimension-weight {
  min-width: 0;
}
.dimension-key {
  align-self: center;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  color: #7c8c70;
  background: #f1f5ec;
  border: 1px solid #e2ead8;
  border-radius: 4px;
  padding: 3px 6px;
  white-space: nowrap;
}
.link-button {
  background: none;
  border: 0;
  color: #5f7a4d;
  padding: 4px 6px;
  cursor: pointer;
  font-size: 12px;
}
.subdimension-block {
  margin: 12px 0 0 44px;
  padding-left: 14px;
  border-left: 2px solid #dfe9d5;
}
.subsection-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.subsection-heading strong {
  font-size: 13px;
  color: #4f6b40;
}
.subsection-heading small {
  font-weight: 400;
  color: #7d8f6c;
  margin-left: 6px;
}
.subdimension-edit-row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) 100px auto;
  gap: 8px;
  align-items: end;
  padding-top: 8px;
  margin-top: 8px;
  border-top: 1px dashed #e7eedd;
}
.subdimension-edit-row label {
  min-width: 0;
}
.subdimension-code {
  align-self: center;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  color: #5f7a4d;
  font-weight: 600;
}
.subdimension-empty {
  margin: 6px 0 0;
  font-size: 12px;
}
.editor-total {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 16px;
  padding: 10px 12px;
  border: 1px solid #dfe9d5;
  border-radius: 8px;
  background: #f7faf2;
  font-size: 13px;
}
.editor-total.invalid {
  border-color: #e6c9a8;
  background: #fdf7ee;
  color: #8a5a1f;
}
.template-dimension {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 10px;
  padding: 6px 0;
  border-bottom: 1px solid #eef2e9;
}
.template-dimension:last-child {
  border-bottom: 0;
}
.template-subs {
  flex-basis: 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 10px;
  color: #7d8f6c;
}
.template-subs span {
  background: #f4f8ee;
  border-radius: 3px;
  padding: 1px 5px;
}
@media (max-width: 700px) {
  .dimension-head {
    grid-template-columns: 30px minmax(0, 1fr);
  }
  .dimension-weight {
    grid-column: 2;
  }
  .dimension-head .badge,
  .dimension-key,
  .dimension-head .link-button {
    grid-column: 2;
    justify-self: start;
  }
  .subdimension-block {
    margin-left: 0;
    padding-left: 12px;
  }
  .subdimension-edit-row {
    grid-template-columns: 32px minmax(0, 1fr);
  }
  .subdimension-weight,
  .subdimension-edit-row .link-button {
    grid-column: 2;
    justify-self: start;
  }
  .button-row {
    flex-wrap: wrap;
  }
}
</style>
