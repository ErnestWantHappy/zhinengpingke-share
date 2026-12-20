<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed } from "vue";
import { state, api, act, refresh, fmt } from "../state";
import { useRoute } from "vue-router";
import { confirmAction } from "../confirmation";
import Icon from "../components/Icon.vue";
const route = useRoute();
const resourceImport = computed(() => route.query.target === "resources");
const resourceInfo = ref({
  category: "excellent",
  subject: state.user.subjects?.[0] || "",
  stage: "",
  grade: "",
  edition: "",
  title: "",
  source: "IMA个人知识库",
  scope: "仅本人",
});
const resourceCategories = computed(() => ({
  excellent: "优秀教学设计",
  "excellent-transcript": "优秀课堂实录 / 逐字稿",
  reflection: "教学反思与评课案例",
  textbook: "教材资源",
  ...(state.user.role === "admin" ? { standard: "课程标准" } : {}),
}));
const resourceGrades = computed(
  () =>
    (
      ({
        小学: ["一年级", "二年级", "三年级", "四年级", "五年级", "六年级"],
        初中: ["七年级", "八年级", "九年级"],
        高中: ["高一", "高二", "高三"],
        中职: ["一年级", "二年级", "三年级"],
      }) as Record<string, string[]>
    )[resourceInfo.value.stage] || [],
);
const resourceError = computed(() => {
  const info = resourceInfo.value;
  if (!info.subject) return "请选择学科";
  if (
    ["textbook", "standard"].includes(info.category) &&
    (!info.stage || !info.edition.trim())
  )
    return "请填写学段和版本";
  if (info.category === "textbook" && !info.grade) return "请选择教材适用年级";
  return "";
});
const selectedFiles = ref<string[]>([]);
const importPurpose = ref(routePurpose());
function routePurpose() {
  return new URLSearchParams(location.search).get("purpose") === "reference"
    ? "reference"
    : "classroom";
}
const importing = ref(false);
const librariesLoading = ref(false);
const filesLoading = ref(false);
const filesLoaded = ref(false);
const browseError = ref("");
let browseSequence = 0;
onBeforeUnmount(() => {
  browseSequence++;
});
const importResults = ref<
  { id: string; name: string; error?: string; visibility?: string }[]
>([]);
const defaultLibrary = ref(state.data.ima.defaultLibraryId || "");
const defaultLibraryName = computed(
  () =>
    libraries.value.find((l) => l.id === state.data.ima.defaultLibraryId)
      ?.name || "默认知识库暂不可用，请重新设置",
);
async function saveDefault() {
  const saved = await act(async () => {
    await api("/ima/default-library", "PUT", {
      libraryId: defaultLibrary.value,
    });
    await refresh();
  }, "默认知识库已保存，正式报告将自动同步；已有报告也已排入同步");
  // 保存失败通常是旧知识库已不在本人授权范围：清空选择，避免反复提交同一个旧编号。
  if (!saved) defaultLibrary.value = "";
}
// 凭证还在但默认知识库已失效时，主动复核并给出可执行的下一步。
async function recheck() {
  const ok = await act(async () => {
    const result = await api("/ima/recheck", "POST", {});
    await refresh();
    defaultLibrary.value = state.data.ima.defaultLibraryId || "";
    if (!result.ok) {
      state.error = result.message;
      return false;
    }
    return true;
  }, "已重新检测：默认知识库有效，正式报告已重新排入同步");
  if (!ok && !state.error) state.error = "重新检测未完成，请稍后重试";
}
const filter = ref("");
type ImaEntry = {
  id: string;
  name: string;
  nodeType?: string;
  folderId?: string;
  kind?: string;
  typePending?: boolean;
};
const folderContents = ref<Record<string, ImaEntry[]>>({});
const expandedFolders = ref<string[]>([]);
const folderLoading = ref<Record<string, boolean>>({});
const folderErrors = ref<Record<string, string>>({});
const allFiles = computed(() =>
  [...remoteFiles.value, ...Object.values(folderContents.value).flat()].filter(
    (entry) => entry.nodeType !== "folder",
  ),
);
const visibleEntries = computed(() => {
  const result: { entry: ImaEntry; depth: number }[] = [];
  const visited = new Set<string>();
  function walk(entries: ImaEntry[], depth: number) {
    for (const entry of entries) {
      if (entry.nodeType === "folder") {
        if (visited.has(entry.id)) continue;
        visited.add(entry.id);
        result.push({ entry, depth });
        if (expandedFolders.value.includes(entry.id))
          walk(folderContents.value[entry.id] || [], depth + 1);
      } else if (entry.name.includes(filter.value))
        result.push({ entry, depth });
    }
  }
  walk(remoteFiles.value, 0);
  return result;
});
const visibleFiles = computed(() =>
  visibleEntries.value.filter(({ entry }) => entry.nodeType !== "folder"),
);
function selectVisible() {
  selectedFiles.value = [
    ...new Set([
      ...selectedFiles.value,
      ...visibleFiles.value.map(({ entry }) => entry.id),
    ]),
  ];
}
function selectedInFolder(id: string, visited = new Set<string>()): number {
  if (visited.has(id)) return 0;
  visited.add(id);
  return (folderContents.value[id] || []).reduce(
    (count, entry) =>
      count +
      (entry.nodeType === "folder"
        ? selectedInFolder(entry.id, visited)
        : Number(selectedFiles.value.includes(entry.id))),
    0,
  );
}
async function toggleFolder(entry: ImaEntry, retry = false) {
  if (importing.value || folderLoading.value[entry.id]) return;
  if (!retry && expandedFolders.value.includes(entry.id)) {
    expandedFolders.value = expandedFolders.value.filter(
      (id) => id !== entry.id,
    );
    return;
  }
  if (!expandedFolders.value.includes(entry.id))
    expandedFolders.value.push(entry.id);
  if (!retry && folderContents.value[entry.id]) return;
  const sequence = browseSequence,
    libraryId = selectedLibrary.value;
  folderLoading.value[entry.id] = true;
  delete folderErrors.value[entry.id];
  try {
    const entries = await api(
      `/ima/files?libraryId=${encodeURIComponent(libraryId)}&folderId=${encodeURIComponent(entry.id)}`,
    );
    // 切换知识库后丢弃旧目录请求，保留当前库的选择与加载状态。
    if (sequence === browseSequence) folderContents.value[entry.id] = entries;
  } catch (error) {
    if (sequence === browseSequence)
      folderErrors.value[entry.id] =
        error instanceof Error ? error.message : "文件夹加载失败";
  } finally {
    if (sequence === browseSequence) folderLoading.value[entry.id] = false;
  }
}
const credentials = ref({ clientId: "", apiKey: "", confirmed: false });
const changingCredentials = ref(false);
async function connect() {
  await act(async () => {
    await api("/ima/credentials", "POST", credentials.value);
    changingCredentials.value = false;
    credentials.value = { clientId: "", apiKey: "", confirmed: false };
    await refresh();
    await loadLibraries();
  }, "官方接口验证通过，已连接个人 IMA");
}
const libraries = ref<any[]>([]),
  remoteFiles = ref<ImaEntry[]>([]),
  selectedLibrary = ref(""),
  targetLesson = ref(String(route.query.lessonId || ""));
onMounted(() => {
  if (state.data.capabilities.ima)
    void act(async () => {
      await loadLibraries();
    });
});
async function loadLibraries() {
  librariesLoading.value = true;
  try {
    libraries.value = await api("/ima/libraries");
    let last = "";
    try {
      last = localStorage.getItem(`ima-library:${state.user.id}`) || "";
    } catch {
      /* 不影响浏览 */
    }
    selectedLibrary.value =
      [state.data.ima.defaultLibraryId, last, libraries.value[0]?.id].find(
        (id) => libraries.value.some((library) => library.id === id),
      ) || "";
    // 服务端保存的默认知识库可能已失效：同步下拉框，避免把旧编号再次提交。
    if (!libraries.value.some((library) => library.id === defaultLibrary.value))
      defaultLibrary.value = "";
    if (!defaultLibrary.value && libraries.value.length === 1)
      defaultLibrary.value = libraries.value[0].id;
  } finally {
    librariesLoading.value = false;
  }
  await browse();
}
async function browse() {
  const sequence = ++browseSequence;
  const libraryId = selectedLibrary.value;
  remoteFiles.value = [];
  folderContents.value = {};
  expandedFolders.value = [];
  folderLoading.value = {};
  folderErrors.value = {};
  selectedFiles.value = [];
  importResults.value = [];
  browseError.value = "";
  filesLoaded.value = false;
  filesLoading.value = !!libraryId;
  if (!libraryId) return;
  try {
    localStorage.setItem(`ima-library:${state.user.id}`, selectedLibrary.value);
  } catch {
    /* 不影响浏览 */
  }
  try {
    const files = await api(
      `/ima/files?libraryId=${encodeURIComponent(libraryId)}`,
    );
    // 切库后只接收当前请求，避免慢请求把另一个库的文件覆盖回来。
    if (sequence !== browseSequence || selectedLibrary.value !== libraryId)
      return;
    remoteFiles.value = files;
    filesLoaded.value = true;
  } catch (error) {
    if (sequence !== browseSequence) return;
    browseError.value =
      error instanceof Error ? error.message : "知识库资料读取失败";
  } finally {
    if (sequence === browseSequence) filesLoading.value = false;
  }
}
async function importSelected() {
  if (
    importing.value ||
    filesLoading.value ||
    librariesLoading.value ||
    (resourceImport.value ? !!resourceError.value : !targetLesson.value) ||
    !selectedFiles.value.length
  )
    return;
  importing.value = true;
  importResults.value = [];
  const lessonId = targetLesson.value,
    libraryId = selectedLibrary.value,
    purpose = importPurpose.value;
  const destination = resourceImport.value
    ? { target: "resources", metadata: { ...resourceInfo.value } }
    : { lessonId, purpose };
  try {
    for (const remoteId of [...selectedFiles.value]) {
      const name =
        allFiles.value.find((f) => f.id === remoteId)?.name || remoteId;
      try {
        const saved = await api("/ima/import", "POST", {
          ...destination,
          libraryId,
          remoteId,
          folderId:
            allFiles.value.find((f) => f.id === remoteId)?.folderId || "",
          confirmed: true,
        });
        importResults.value.push({
          id: remoteId,
          name: saved.name || name,
          visibility: saved.visibility,
        });
        selectedFiles.value = selectedFiles.value.filter(
          (id) => id !== remoteId,
        );
      } catch (e) {
        importResults.value.push({
          id: remoteId,
          name,
          error: e instanceof Error ? e.message : "导入失败",
        });
      }
    }
    await refresh();
  } finally {
    importing.value = false;
  }
}
async function revoke() {
  if (
    !(await confirmAction(
      "确认删除本系统保存的 IMA 凭证？如需使 API Key 全局失效，请到 IMA 官方页面撤销。",
      { title: "断开 ima 连接", confirmText: "断开连接", danger: true },
    ))
  )
    return;
  await act(async () => {
    await api("/ima/authorization", "DELETE");
    browseSequence++;
    filesLoading.value = false;
    filesLoaded.value = false;
    browseError.value = "";
    await refresh();
    remoteFiles.value = [];
    folderContents.value = {};
    expandedFolders.value = [];
    folderLoading.value = {};
    folderErrors.value = {};
    selectedFiles.value = [];
    libraries.value = [];
    selectedLibrary.value = "";
    changingCredentials.value = false;
    credentials.value = { clientId: "", apiKey: "", confirmed: false };
  }, "本系统 IMA 凭证已删除");
}
async function retry(id: string) {
  if (
    !(await confirmAction(
      "确认重新尝试此文件同步？将先核对远端摘要以避免重复。",
      { title: "重新同步文件", confirmText: "重新同步" },
    ))
  )
    return;
  await act(async () => {
    await api(`/ima/sync/${id}/retry`, "POST", { confirmed: true });
    await refresh();
  });
}
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>IMA 个人知识库</h1>
      <p>在合法授权的范围内，连接您的个人教研积累。</p>
    </div>
  </div>
  <section class="ima-banner">
    <span class="ima-logo"><Icon name="link" :size="45" /></span>
    <div>
      <span class="eyebrow">我的 IMA 连接</span>
      <h2>
        {{
          state.data.capabilities.ima
            ? "官方接口已验证连接"
            : "尚未连接个人 IMA"
        }}
      </h2>
      <p>
        {{
          state.data.capabilities.ima
            ? "仅展示本人授权范围 · 正式报告可自动同步到默认知识库"
            : "尚未绑定 · 当前没有读取或上传任何 IMA 资料"
        }}
      </p>
    </div>
    <button v-if="state.data.capabilities.ima" @click="revoke">
      断开本系统连接
    </button>
  </section>
  <div class="dashboard-columns">
    <section class="panel">
      <div class="section-heading">
        <h2>
          {{ resourceImport ? "从 IMA 导入教研参考资料" : "授权资料浏览" }}
        </h2>
        <span class="badge gold">{{
          state.data.capabilities.ima ? "本人授权范围" : "等待连接"
        }}</span>
      </div>
      <template v-if="state.data.capabilities.ima"
        ><label
          >本人知识库<select
            v-model="selectedLibrary"
            :disabled="importing || librariesLoading"
            @change="browse"
          >
            <option v-if="!libraries.length" value="">
              {{ librariesLoading ? "正在读取知识库…" : "暂无可用知识库" }}
            </option>
            <option v-for="l in libraries" :key="l.id" :value="l.id">
              {{ l.name }}
            </option>
          </select></label
        ><label v-if="!resourceImport"
          >导入到课堂<select v-model="targetLesson" :disabled="importing">
            <option value="">选择自己的课堂档案</option>
            <option v-for="l in state.data.lessons" :key="l.id" :value="l.id">
              {{ l.teacher || "未填写教师" }} · {{ l.date }} · {{ l.title }}
            </option>
          </select></label
        >
        <RouterLink v-if="resourceImport" to="/resources"
          >返回参考资源库</RouterLink
        >
        <fieldset
          v-if="resourceImport"
          :disabled="importing"
          class="resource-fields"
        >
          <div class="form-grid">
            <label
              >资料分类<select v-model="resourceInfo.category">
                <option
                  v-for="(label, key) in resourceCategories"
                  :key="key"
                  :value="key"
                >
                  {{ label }}
                </option>
              </select></label
            >
            <label
              >学科<select v-model="resourceInfo.subject">
                <option
                  v-for="subject in state.data.subjects"
                  :key="subject"
                  :value="subject"
                >
                  {{ subject }}
                </option>
              </select></label
            >
            <label
              >学段<select
                v-model="resourceInfo.stage"
                @change="resourceInfo.grade = ''"
              >
                <option value="">
                  {{
                    ["textbook", "standard"].includes(resourceInfo.category)
                      ? "选择学段（必填）"
                      : "未限定"
                  }}
                </option>
                <option>小学</option>
                <option>初中</option>
                <option>高中</option>
                <option>中职</option>
              </select></label
            >
            <label
              >适用年级<select v-model="resourceInfo.grade">
                <option value="">
                  {{
                    resourceInfo.category === "textbook"
                      ? "选择年级（必填）"
                      : "不限年级"
                  }}
                </option>
                <option v-for="grade in resourceGrades" :key="grade">
                  {{ grade }}
                </option>
              </select></label
            >
            <label
              v-if="['textbook', 'standard'].includes(resourceInfo.category)"
              >版本 / 版次<input
                v-model="resourceInfo.edition"
                placeholder="如：2022年版 / 教材出版社与版次"
            /></label>
          </div>
          <p v-if="resourceError" class="muted">{{ resourceError }}</p>
          <p class="muted">
            新导入资料默认仅本人可见，名称沿用文件名；相同资料已存在时沿用原记录及共享状态。可在参考资源库修改分类或主动共享。
          </p>
        </fieldset>
        <p
          v-if="!resourceImport && state.data.ima.defaultLibraryId"
          class="muted"
        >
          报告自动同步目标：{{ defaultLibraryName }}
        </p>
        <label v-if="!resourceImport"
          >保存用途<select v-model="importPurpose" :disabled="importing">
            <option value="classroom">课堂实录（录音 / 逐字稿）</option>
            <option value="reference">课堂参考资料（教案 / 教材等）</option>
          </select></label
        >
        <p v-if="!resourceImport">
          展开文件夹后勾选需要的文件，可跨文件夹多选。实录中的文档按逐字稿保存；已有正文会保留，新稿可在课堂确认采用。参考资料仅本课堂可见。
        </p>
        <p v-else>
          展开文件夹后勾选文档，可跨文件夹多选。支持
          TXT、MD、DOCX、PDF（含扫描件），导入结果保存在教研资源的参考资源库。
        </p>
        <div class="list-search">
          <Icon name="search" /><input
            v-model="filter"
            placeholder="筛选已展开的文件，文件夹可继续展开"
            aria-label="检索IMA资料"
          />
        </div>
        <p v-if="librariesLoading || filesLoading" role="status">
          {{ filesLoading ? "正在加载知识库资料…" : "正在读取知识库列表…" }}
        </p>
        <div v-if="browseError" class="warning" role="alert">
          {{ browseError }}。您可以重新加载，已保存资料不受影响。<button
            :disabled="filesLoading"
            @click="browse"
          >
            重新加载资料
          </button>
        </div>
        <p v-if="filesLoaded && !remoteFiles.length" class="muted">
          这个知识库暂无可导入资料，可以切换其他知识库。
        </p>
        <div class="button-row">
          <button
            :disabled="
              importing ||
              filesLoading ||
              librariesLoading ||
              !visibleFiles.length
            "
            @click="selectVisible"
          >
            全选可见文件</button
          ><button :disabled="importing" @click="selectedFiles = []">
            清空选择
          </button>
          <span role="status"
            >已选 {{ selectedFiles.length }} 份文件（含已收起文件夹）</span
          >
        </div>
        <div
          v-for="{ entry: f, depth } in visibleEntries"
          :key="`${f.nodeType}:${f.id}`"
          class="ima-entry"
          :style="{ marginLeft: `${Math.min(depth, 4) * 12}px` }"
        >
          <template v-if="f.nodeType === 'folder'">
            <div class="file-row ima-folder">
              <button
                class="ima-folder-toggle"
                :aria-expanded="expandedFolders.includes(f.id)"
                :aria-label="`${expandedFolders.includes(f.id) ? '收起' : '展开'}文件夹 ${f.name}`"
                :disabled="importing || folderLoading[f.id]"
                @click="toggleFolder(f)"
              >
                <span aria-hidden="true">{{
                  expandedFolders.includes(f.id) ? "▾" : "▸"
                }}</span
                ><Icon name="folder" /><strong>{{ f.name }}</strong>
              </button>
              <small>{{
                selectedInFolder(f.id)
                  ? `已选 ${selectedInFolder(f.id)} 份`
                  : "文件夹"
              }}</small>
            </div>
            <template v-if="expandedFolders.includes(f.id)">
              <p v-if="folderLoading[f.id]" role="status" class="muted">
                正在加载 {{ f.name }}…
              </p>
              <div v-else-if="folderErrors[f.id]" role="alert" class="warning">
                {{ folderErrors[f.id]
                }}<button :disabled="importing" @click="toggleFolder(f, true)">
                  重试加载 {{ f.name }}
                </button>
              </div>
              <p v-else-if="folderContents[f.id]?.length === 0" class="muted">
                此文件夹暂无资料。
              </p>
            </template>
          </template>
          <label v-else class="file-row ima-file">
            <input
              v-model="selectedFiles"
              type="checkbox"
              :value="f.id"
              :disabled="importing"
              :aria-label="`选择 ${f.name}`"
            />
            <span>
              <strong>{{ f.name }}</strong
              ><small>{{
                f.typePending ? "IMA资料 · 导入时核验文件格式" : f.kind
              }}</small>
            </span>
          </label>
        </div>
        <p
          v-if="
            filesLoaded && remoteFiles.length && !visibleFiles.length && filter
          "
          class="muted"
        >
          已展开的文件中没有匹配项，请展开其他文件夹或清空筛选。
        </p>
        <button
          class="primary"
          :disabled="
            importing ||
            filesLoading ||
            librariesLoading ||
            (resourceImport ? !!resourceError : !targetLesson) ||
            !selectedFiles.length
          "
          @click="importSelected"
        >
          {{
            importing
              ? "正在逐份导入…"
              : `保存 ${selectedFiles.length} 份资料到${resourceImport ? "参考资源库" : "课堂"}`
          }}
        </button>
        <p
          v-for="result in importResults"
          :key="result.id"
          :class="result.error ? 'warning' : 'muted'"
          role="status"
        >
          {{ result.name }}：{{
            result.error ||
            (resourceImport
              ? result.visibility === "shared"
                ? "已保存到参考资源库（沿用已有资料的同学科共享状态）"
                : "已保存到参考资源库（仅本人可见）"
              : "已保存到课堂")
          }}
        </p>
        <RouterLink
          v-if="!resourceImport && targetLesson"
          :to="`/lessons/${targetLesson}?tab=${importPurpose === 'reference' ? 'materials' : 'record'}`"
          >查看课堂资料</RouterLink
        >
        <RouterLink v-if="resourceImport" class="button" to="/resources"
          >查看参考资源库</RouterLink
        >
      </template>
      <div v-if="!state.data.capabilities.ima" class="list-search">
        <Icon name="search" /><input
          v-model="filter"
          placeholder="授权后可检索本人知识库与资料"
          aria-label="检索IMA资料"
          :disabled="!state.data.capabilities.ima"
        />
      </div>
      <div v-if="!state.data.capabilities.ima" class="resource-types">
        <div
          v-for="[icon, name] in [
            ['file', '教学设计'],
            ['mic', '课堂原始录音'],
            ['file', '课堂逐字稿'],
            ['chart', '历次评课报告'],
          ]"
          :key="name"
        >
          <Icon :name="icon" /><span>{{ name }}</span
          ><small>未授权，未读取</small>
        </div>
      </div>
      <div v-if="!state.data.capabilities.ima" class="empty">
        <Icon name="library" :size="45" />
        <h3>连接能力验证后，资料才会出现在这里</h3>
        <p>
          可选使用官方个人 API Key 连接；不使用 WorkBuddy 内部凭证或浏览器
          Cookie。
        </p>
      </div>
    </section>
    <div>
      <section class="panel">
        <h2>使用官方凭证连接</h2>
        <p>
          微信扫码绑定第三方应用尚待官方开放确认。现可使用 IMA
          官方接口页面提供的个人 Client ID 和 API
          Key；连接成功前不会显示已绑定。
        </p>
        <p>
          <a
            href="https://ima.qq.com/agent-interface"
            target="_blank"
            rel="noopener noreferrer"
            >打开 IMA 官方接口页面</a
          >
        </p>
        <div v-if="state.data.capabilities.ima && !changingCredentials">
          <p class="badge">凭证已添加 · 已验证连接</p>
          <p>Client ID：已添加<br />API Key：已添加</p>
          <button @click="changingCredentials = true">更换凭证</button>
        </div>
        <form v-else @submit.prevent="connect">
          <label
            >Client ID<input
              v-model="credentials.clientId"
              type="password"
              autocomplete="off"
              required
          /></label>
          <label
            >API Key<input
              v-model="credentials.apiKey"
              type="password"
              autocomplete="off"
              required
          /></label>
          <label
            ><input
              v-model="credentials.confirmed"
              type="checkbox"
              required
            />我确认使用本人官方凭证连接，允许查询本人可用知识库。设置默认知识库后，正式评课报告将自动同步。</label
          >
          <button class="primary" :disabled="!credentials.confirmed">
            验证并连接
          </button>
          <button
            v-if="state.data.capabilities.ima"
            type="button"
            @click="
              changingCredentials = false;
              credentials = { clientId: '', apiKey: '', confirmed: false };
            "
          >
            取消更换
          </button>
        </form>
        <p>
          凭证仅在服务端加密保存。断开只删除本系统凭证；使密钥全局失效需在 IMA
          官方页面撤销。
        </p>
      </section>
      <section class="privacy-note">
        <Icon name="shield" />
        <div>
          <strong>正式评课报告自动同步</strong>
          <p>
            正式报告始终保存在本系统。设置默认知识库后，新报告和人工修订版本自动以
            Markdown 同步；录音、逐字稿等仍可在报告页单独选择同步。
          </p>
        </div>
      </section>
    </div>
  </div>
  <section class="panel">
    <div v-if="state.data.capabilities.ima" class="default-library">
      <label
        >报告默认知识库<select v-model="defaultLibrary">
          <option v-if="!defaultLibrary" value="" disabled>
            {{ libraries.length ? "尚未设置报告同步目标" : "暂无可用知识库" }}
          </option>
          <option v-for="l in libraries" :key="l.id" :value="l.id">
            {{ l.name }}
          </option>
        </select></label
      >
      <button :disabled="!defaultLibrary" @click="saveDefault">
        保存默认知识库并同步正式报告
      </button>
      <button :disabled="librariesLoading" @click="recheck">
        重新检测并重试同步
      </button>
      <p v-if="state.data.ima.autoSyncError" class="warning">
        {{ state.data.ima.autoSyncError }}
      </p>
    </div>
    <div class="section-heading">
      <h2>报告与文件同步记录</h2>
      <span class="count">{{ state.data.syncs.length }}</span>
    </div>
    <div v-for="s in state.data.syncs" :key="s.id" class="task-detail">
      <div class="title-line">
        <strong>{{ s.name }}</strong
        ><span class="badge">{{
          (
            {
              pending: "待同步",
              syncing: "同步中",
              succeeded: "回读已验证",
              failed: "同步失败",
              superseded: "已改用 Markdown 同步",
            } as any
          )[s.status]
        }}</span>
      </div>
      <progress :value="s.progress" max="100"></progress>
      <p v-if="s.error" class="error">{{ s.error }}</p>
      <small
        >目标知识库 {{ s.libraryId }} · 远端ID {{ s.remoteId || "尚未返回" }} ·
        {{ fmt(s.created) }}</small
      >

      <button v-if="s.status === 'failed'" @click="retry(s.id)">
        确认单文件重试
      </button>
    </div>
    <p v-if="!state.data.syncs.length" class="empty compact">
      当前没有实际同步记录。未产生远端文件ID，不显示同步成功。
    </p>
  </section>
</template>
<style scoped>
.ima-folder {
  flex-wrap: wrap;
}
.ima-folder-toggle {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  flex: 1;
  min-width: 0;
  text-align: left;
  white-space: normal;
  border: 0;
  background: transparent;
}
.ima-folder-toggle strong,
.ima-file span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.ima-file {
  flex-direction: row;
  flex-wrap: nowrap;
  text-align: left;
  cursor: pointer;
  margin: 0;
}
.ima-file > span {
  flex: 1;
}
.ima-file > input {
  flex-shrink: 0;
}
.ima-entry > p,
.ima-entry > .warning {
  margin-left: 12px;
}
.default-library {
  margin-bottom: 24px;
}
.default-library button {
  margin-top: 12px;
  white-space: normal;
}
</style>
