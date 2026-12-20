<script setup lang="ts">
import { ref, computed } from "vue";
import { state, size, fmt, api, act, refresh } from "../state";
import { confirmAction } from "../confirmation";
import DocumentText from "../components/DocumentText.vue";
import Icon from "../components/Icon.vue";
const type = ref("reference");
const search = ref("");
const editing = ref(false);
const editId = ref("");
const selectedFiles = ref<File[]>([]);
const uploads = ref<
  {
    file: File;
    name: string;
    status: string;
    error?: string;
    savedName?: string;
  }[]
>([]);
const sourceOptions = [
  "本人上传",
  "校本教研",
  "区县教研",
  "市级教研",
  "省级教研",
  "官方发布",
  "公开出版",
  "网络资料",
  "其他",
];
function selectFiles(event: Event) {
  selectedFiles.value = Array.from(
    (event.target as HTMLInputElement).files || [],
  );
  uploads.value = selectedFiles.value.map((f) => ({
    file: f,
    name: f.name,
    status: "等待上传",
  }));
}
const busy = ref(false);
const uploadStatus = ref("");
const form = ref<any>({});
const gradeOptions = computed(() => {
  const grades: Record<string, string[]> = {
    小学: ["一年级", "二年级", "三年级", "四年级", "五年级", "六年级"],
    初中: ["七年级", "八年级", "九年级"],
    高中: ["高一", "高二", "高三"],
    中职: ["一年级", "二年级", "三年级"],
  };
  return [...new Set(grades[form.value.stage] || Object.values(grades).flat())];
});
const labels: Record<string, string> = {
  excellent: "优秀教学设计",
  "excellent-transcript": "优秀课堂实录 / 逐字稿",
  reflection: "教学反思与评课案例",
  textbook: "教材资源",
  standard: "课程标准",
};
const uploadLabels = computed(() =>
  Object.fromEntries(
    Object.entries(labels).filter(
      ([key]) => key !== "standard" || state.user.role === "admin",
    ),
  ),
);
const isLibrary = (f: any) =>
  !f.lessonId && Object.keys(labels).includes(f.category);
const files = computed(() =>
  (state.data.files || [])
    .filter(
      (f: any) =>
        !f.deleted &&
        f.kind !== "chunk" &&
        (type.value === "all" ||
          (type.value === "reference"
            ? isLibrary(f)
            : type.value === "classroom"
              ? !!f.lessonId
              : f.category === type.value)) &&
        [f.name, f.title, f.subject, f.grade, f.source, f.edition]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(search.value.trim().toLowerCase()),
    )
    .slice()
    .reverse(),
);
function open(category: string, file?: any) {
  editId.value = file?.id || "";
  selectedFiles.value = [];
  uploads.value = [];
  form.value = {
    category,
    subject: state.user.subjects?.[0] || "",
    stage: "",
    grade: "",
    title: "",
    source: "本人上传",
    edition: "",
    unit: "",
    chapter: "",
    scope: "同学科教研共享",
    honor: "",
    ...(file || {}),
  };
  editing.value = true;
  uploadStatus.value = "";
}
async function save() {
  if (busy.value) return;

  busy.value = true;
  await act(async () => {
    const metadata = Object.fromEntries(
      [
        "category",
        "subject",
        "stage",
        "grade",
        "title",
        "source",
        "edition",
        "unit",
        "chapter",
        "scope",
        "honor",
      ].map((key) => [key, form.value[key]]),
    );
    if (editId.value) {
      await api(`/resources/${editId.value}`, "PUT", metadata);
    } else {
      if (!selectedFiles.value.length) throw new Error("请先选择要上传的文档");
      const batch = [...selectedFiles.value];
      const failed: File[] = [];
      for (let i = 0; i < batch.length; i++) {
        const file = batch[i];
        const entry = uploads.value.find((item) => item.file === file);
        if (entry) {
          entry.status = "上传并解析中";
          entry.error = "";
        }
        uploadStatus.value = `正在处理 ${i + 1}/${batch.length}：${file.name}`;
        try {
          const body = new FormData();
          body.append("file", file);
          body.append(
            "metadata",
            JSON.stringify({
              ...metadata,
              title:
                metadata.title ||
                file.name.replace(/\.[^.]+$/, "").slice(0, 200),
            }),
          );
          const saved = await api("/resources", "POST", body);
          if (entry) {
            entry.status = "已保存";
            entry.savedName = saved.name !== file.name ? saved.name : "";
          }
        } catch (error) {
          failed.push(file);
          if (entry) {
            entry.status = "上传失败";
            entry.error = error instanceof Error ? error.message : "请重试";
          }
        }
      }
      selectedFiles.value = failed;
      uploadStatus.value = failed.length
        ? `本批已保存 ${batch.length - failed.length} 份，失败 ${failed.length} 份；可仅重试失败文件。`
        : `本批 ${batch.length} 份资料已保存，可在下方资源库查找。`;
    }
    if (editId.value) {
      uploadStatus.value = "资料已保存";
      editing.value = false;
    }
    await refresh();
  });
  if (state.error) uploadStatus.value = "未完成：" + state.error;
  busy.value = false;
}
async function share(f: any) {
  const revoke = ["pending", "shared"].includes(f.visibility);
  if (
    !revoke &&
    !(await confirmAction(
      "确认您拥有该资料的共享授权，且已去除个人隐私？共享后同学科教研员可检索并引用这份参考资料。",
      { title: "共享教研资料", confirmText: "共享资料" },
    ))
  )
    return;
  await act(
    async () => {
      await api(`/files/${f.id}/share`, "POST", {
        action: revoke ? "revoke" : "request",
        confirmed: true,
      });
      await refresh();
    },
    revoke ? "已取消共享" : "已共享给同学科教研员",
  );
}
async function remove(f: any) {
  if (
    !(await confirmAction(
      `确认删除“${f.name}”？已被正式报告或任务引用的资料会受保护，无法删除。`,
      { title: "删除资料", confirmText: "删除资料", danger: true },
    ))
  )
    return;
  await act(async () => {
    await api(`/files/${f.id}`, "DELETE", { confirmed: true });
    await refresh();
  }, "资料已删除");
}
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>教研资源</h1>
      <p>积累优质教研材料，按学科共享并用于课堂比对。</p>
    </div>
    <div class="button-row">
      <RouterLink class="button outline" to="/ima?target=resources">
        <Icon name="library" />从 IMA 导入
      </RouterLink>
      <button class="primary" @click="open('excellent')">
        <Icon name="upload" />上传优质教研资源
      </button>
    </div>
  </div>
  <section v-if="editing" class="panel" aria-label="资源上传与分类">
    <div class="section-heading">
      <h2>{{ editId ? "修改资源分类与信息" : "上传参考资料" }}</h2>
      <button :disabled="busy" @click="editing = false">收起</button>
    </div>
    <p v-if="!editId" class="muted">
      可上传本地文档，或<RouterLink to="/ima?target=resources"
        >从 IMA 导入参考资料</RouterLink
      >，任选一种方式。
    </p>
    <form @submit.prevent="save">
      <fieldset class="resource-fields" :disabled="busy">
        <div class="form-grid">
          <label
            >资料分类<select v-model="form.category">
              <option
                v-for="(label, key) in uploadLabels"
                :key="key"
                :value="key"
              >
                {{ label }}
              </option>
            </select></label
          >
          <label
            >学科<select v-model="form.subject" required>
              <option v-for="s in state.data.subjects" :key="s" :value="s">
                {{ s }}
              </option>
            </select></label
          >
          <label
            >课题 / 名称<input
              v-model="form.title"
              placeholder="用于匹配课堂参考"
          /></label>
          <label
            >学段<select
              v-model="form.stage"
              :required="['textbook', 'standard'].includes(form.category)"
              @change="form.grade = ''"
            >
              <option value="">
                {{
                  form.category === "textbook" ? "选择学段（必填）" : "未限定"
                }}
              </option>
              <option>小学</option>
              <option>初中</option>
              <option>高中</option>
              <option>中职</option>
            </select></label
          >
          <label
            >适用年级<select
              v-model="form.grade"
              :required="form.category === 'textbook'"
            >
              <option value="">
                {{
                  form.category === "textbook" ? "选择年级（必填）" : "不限年级"
                }}
              </option>
              <option
                v-if="form.grade && !gradeOptions.includes(form.grade)"
                :value="form.grade"
              >
                {{ form.grade }}
              </option>
              <option v-for="grade in gradeOptions" :key="grade" :value="grade">
                {{ grade }}
              </option>
            </select></label
          >
          <label
            >{{
              form.category === "excellent"
                ? "荣誉层级（可选）"
                : "版本 / 版次"
            }}<input
              v-if="form.category === 'excellent'"
              v-model="form.honor" /><input
              v-else
              v-model="form.edition"
              :required="['textbook', 'standard'].includes(form.category)"
              placeholder="如：2022年版 / 教材出版社与版次"
          /></label>
          <label v-if="form.category === 'textbook'"
            >册次 / 单元（可选）<input
              v-model="form.unit"
              placeholder="如：七年级上册 · 第二单元"
          /></label>
          <label v-if="form.category === 'textbook'"
            >章节 / 内容主题（可选）<input
              v-model="form.chapter"
              placeholder="填写主题即可，不要求第几课"
          /></label>
          <label
            >资料来源<select v-model="form.source" required :disabled="busy">
              <option
                v-if="form.source && !sourceOptions.includes(form.source)"
                :value="form.source"
              >
                {{ form.source }}
              </option>
              <option v-for="source in sourceOptions" :key="source">
                {{ source }}
              </option>
            </select></label
          >
          <div class="span-2">
            <strong
              >共享范围：{{
                editId && !["shared", "pending"].includes(form.visibility)
                  ? "仅本人可见"
                  : "同学科教研共享"
              }}</strong
            >
            <p class="muted">
              {{
                editId
                  ? "保存资料信息不会改变共享状态；如需调整，请在资料列表操作共享或取消共享。"
                  : "上传后默认按所选学科共享，请确认资料可供教研使用；上传后可在列表取消共享。"
              }}
            </p>
          </div>
          <label v-if="!editId"
            >选择文档<input
              type="file"
              accept=".txt,.md,.docx,.pdf"
              :required="!selectedFiles.length && !uploads.length"
              multiple
              :disabled="busy"
              @change="selectFiles"
          /></label>
          <p
            v-if="uploadStatus"
            class="span-2"
            role="status"
            aria-live="polite"
          >
            {{ uploadStatus }}
          </p>
          <div class="button-row">
            <button
              class="primary"
              :disabled="
                busy || (!editId && uploads.length > 0 && !selectedFiles.length)
              "
            >
              {{
                busy
                  ? "正在保存…"
                  : editId
                    ? "保存修改"
                    : uploads.some((item) => item.status === "上传失败")
                      ? "重试失败文件"
                      : "上传并共享给同学科"
              }}</button
            ><button type="button" :disabled="busy" @click="editing = false">
              取消
            </button>
          </div>
        </div>
      </fieldset>
    </form>
    <p class="muted">
      支持 TXT、MD、DOCX、PDF（含扫描件），最大 20
      MB，可一次多选。批量上传时请保持页面打开；已保存文件可在资源库找到，失败文件可单独重试。资源默认按所选学科共享，请确认资料可供教研使用。
    </p>
  </section>
  <ul
    v-if="uploads.length"
    class="panel upload-results"
    aria-label="批量上传结果"
    aria-live="polite"
  >
    <li v-for="(item, i) in uploads" :key="i">
      <strong>{{ item.name }}</strong> · {{ item.status
      }}<span v-if="item.error">：{{ item.error }}</span>
      <span v-if="item.savedName"
        >（相同内容已存在，资源库名称：{{ item.savedName }}）</span
      >
    </li>
  </ul>
  <p v-if="uploadStatus && !editing" class="panel" role="status">
    {{ uploadStatus }}
  </p>
  <section class="panel">
    <label
      >搜索资料<input
        v-model="search"
        type="search"
        placeholder="搜索名称、学科、年级、来源或版本"
    /></label>
    <div class="tabs">
      <button
        v-for="[v, n] in [
          ['reference', '参考资源库'],
          ['excellent', '优秀教学设计'],
          ['excellent-transcript', '优秀逐字稿'],
          ['reflection', '反思与评课案例'],
          ['standard', '课程标准'],
          ['textbook', '教材资源'],
          ['classroom', '本课与历史资料'],
          ['all', '全部资料'],
        ]"
        :key="v"
        :class="{ active: type === v }"
        @click="type = v"
      >
        {{ n }}
      </button>
    </div>
    <div class="section-heading">
      <h2>可用资料</h2>
      <span class="count">{{ files.length }}</span>
    </div>
    <div v-if="!files.length" class="empty">
      <Icon name="library" :size="48" />
      <h3>{{ search ? "没有匹配的资料" : "从一份可靠参考开始" }}</h3>
      <p>
        {{
          search
            ? "试试其他关键词，或切换资料分类。"
            : "通过上方入口上传参考资料或从 IMA 导入；本节课教学设计请在所属课堂上传。"
        }}
      </p>
    </div>
    <div v-for="f in files" :key="f.id" class="file-row">
      <span class="file-icon"
        ><Icon :name="f.kind === 'audio' ? 'mic' : 'file'"
      /></span>
      <div>
        <strong>{{ f.title || f.name }}</strong
        ><small>{{ f.name }} · {{ size(f.size) }} · {{ fmt(f.created) }}</small
        ><small
          >{{
            labels[f.category] ||
            (f.kind === "design" ? "本课教学设计" : "课堂 / 历史资料")
          }}
          · {{ f.subject }} {{ f.grade }} {{ f.edition }}</small
        >
        <span class="badge">{{
          f.visibility === "shared"
            ? "同学科共享"
            : f.visibility === "pending"
              ? "历史待审批（尚未共享）"
              : "私人资料"
        }}</span>
        <RouterLink
          v-if="f.owner === state.user.id && f.lessonId"
          :to="`/lessons/${f.lessonId}?tab=materials`"
          >查看所属课堂</RouterLink
        >
        <DocumentText :file="f" label="查看解析正文" />
        <details>
          <summary>更多操作与来源</summary>
          <p v-if="f.source">来源：{{ f.source }}</p>
          <p v-if="f.scope">资料授权说明：{{ f.scope }}</p>
          <p v-if="f.honor">荣誉层级：{{ f.honor }}</p>
          <div class="button-row">
            <a class="button" :href="`/api/files/${f.id}/content`">下载原文件</a
            ><button
              v-if="f.owner === state.user.id && isLibrary(f)"
              @click="open(f.category, f)"
            >
              修改分类</button
            ><button
              v-if="f.owner === state.user.id"
              class="danger"
              @click="remove(f)"
            >
              删除资料
            </button>
          </div>
        </details>
      </div>
      <button
        v-if="
          f.owner === state.user.id &&
          (isLibrary(f) || ['shared', 'pending'].includes(f.visibility))
        "
        @click="share(f)"
      >
        {{
          ["pending", "shared"].includes(f.visibility)
            ? "取消共享"
            : "共享给同学科"
        }}
      </button>
    </div>
  </section>
  <section class="privacy-note">
    <Icon name="shield" />
    <div>
      <strong>由您主动决定共享范围</strong>
      <p>
        本地上传的参考资源按所选学科共享；从 IMA
        导入的资料默认仅本人可见，可主动共享给同学科，之后也可撤销。课堂录音、逐字稿和本课教案不会随参考资料公开；已被正式报告引用的文件受删除保护。
      </p>
    </div>
  </section>
</template>
<style scoped>
.resource-entries {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  margin-bottom: 20px;
}
.resource-entries .quick-card {
  margin: 0;
  text-align: left;
}
.file-row details {
  margin-top: 10px;
}
.file-row .button-row {
  margin: 10px 0;
}
@media (max-width: 900px) {
  .resource-entries {
    grid-template-columns: 1fr;
  }
}
</style>
