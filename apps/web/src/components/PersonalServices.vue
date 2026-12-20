<script setup lang="ts">
import { onMounted, ref } from "vue";
import { act, api } from "../state";
type ServiceKind = "asr" | "llm";
const services = ref<any>();
const forms = ref<Record<ServiceKind, any>>({ asr: {}, llm: {} });
const pending = ref("");
const results = ref<Record<string, any>>({});
async function load() {
  services.value = await api("/account/services");
  for (const kind of ["asr", "llm"] as ServiceKind[]) {
    forms.value[kind] = {
      mode: services.value[kind].mode,
      region: "ap-shanghai",
      product: "recording",
      ...services.value[kind].fields,
      secretId: "",
      secretKey: "",
      apiKey: "",
    };
  }
}
onMounted(() => act(load));
async function save(kind: ServiceKind) {
  pending.value = kind;
  await act(async () => {
    await api(`/account/services/${kind}`, "PUT", forms.value[kind]);
    // 保存后立即清空内存中的密钥，不向浏览器持久化存储写入凭证。
    forms.value[kind].secretId = "";
    forms.value[kind].secretKey = "";
    forms.value[kind].apiKey = "";
    delete results.value[kind];
    services.value = await api("/account/services");
  }, "服务配置已保存");
  pending.value = "";
}
async function test(kind: ServiceKind) {
  pending.value = kind;
  await act(async () => {
    results.value[kind] = await api(
      `/account/services/${kind}/test`,
      "POST",
      {},
    );
    services.value = await api("/account/services");
  });
  pending.value = "";
}
</script>
<template>
  <section id="ai-services" class="panel">
    <div class="section-heading">
      <h2>AI 服务设置</h2>
      <button :disabled="!!pending" @click="act(load)">刷新状态</button>
    </div>
    <p class="muted">
      语音转写和大模型评课可分别使用管理员提供的系统服务，也可分别配置个人服务。切回系统默认无需重新填写个人密钥。
    </p>
    <p v-if="!services" class="empty compact">服务设置暂未加载，请重试刷新。</p>
    <div v-else class="service-grid">
      <form
        v-for="kind in ['asr', 'llm'] as const"
        :key="kind"
        class="service-settings"
        @submit.prevent="save(kind)"
      >
        <h3>
          {{ kind === "asr" ? "腾讯云语音转写（ASR）" : "大模型评课（LLM）" }}
        </h3>
        <p v-if="!services[kind].available" class="muted">
          当前服务尚不可用，请联系管理员核对启用状态或保存有效配置。
        </p>
        <p class="badge">
          {{
            services[kind].status === "connected"
              ? "连接检查通过"
              : services[kind].status === "failed"
                ? "连接检查失败"
                : services[kind].configured
                  ? "已配置，尚未验证"
                  : "尚未配置"
          }}
        </p>
        <label
          >服务来源<select v-model="forms[kind].mode">
            <option value="system">使用系统默认</option>
            <option value="personal">使用个人配置</option>
          </select></label
        >
        <template v-if="forms[kind].mode === 'personal'">
          <template v-if="kind === 'asr'">
            <label
              >AppID<input
                v-model="forms.asr.appId"
                required
                autocomplete="off"
            /></label>
            <label
              >SecretId<input
                v-model="forms.asr.secretId"
                type="password"
                autocomplete="new-password"
                placeholder="首次填写；已保存时留空保持原值"
                spellcheck="false"
            /></label>
            <label
              >SecretKey<input
                v-model="forms.asr.secretKey"
                type="password"
                autocomplete="new-password"
                placeholder="已保存时留空保持原密钥"
            /></label>
            <label
              >服务区域<input
                v-model="forms.asr.region"
                required
                placeholder="ap-shanghai"
            /></label>
            <label
              >服务产品<select v-model="forms.asr.product">
                <option value="recording">录音文件识别</option>
              </select></label
            >
          </template>
          <template v-else>
            <label
              >服务地址（Base URL）<input
                v-model="forms.llm.baseUrl"
                type="url"
                required
                placeholder="供应商的官方 API 地址"
                spellcheck="false"
            /></label>
            <label
              >模型名称<input
                v-model="forms.llm.model"
                required
                autocomplete="off"
            /></label>
            <label
              >API Key<input
                v-model="forms.llm.apiKey"
                type="password"
                autocomplete="new-password"
                placeholder="已保存时留空保持原密钥"
            /></label>
          </template>
          <p class="muted">
            个人密钥只在服务端加密保存，不会回显。两项服务各用各的密钥。
          </p>
        </template>
        <div class="button-row">
          <button class="primary" :disabled="!!pending">
            {{ pending === kind ? "正在处理…" : "保存此项设置" }}</button
          ><button
            type="button"
            :disabled="!!pending || !services[kind].configured"
            @click="test(kind)"
          >
            检查已保存的连接
          </button>
        </div>
        <p v-if="pending === kind" role="status">正在处理该服务设置，请稍候…</p>
        <p
          v-if="results[kind] || services[kind].lastTest"
          :class="
            (results[kind] || services[kind].lastTest).ok
              ? 'privacy-note'
              : 'warning'
          "
          role="status"
        >
          {{ (results[kind] || services[kind].lastTest).message }}
        </p>
        <p class="muted">
          连接检查只核对当前已保存的配置和可访问能力；实际识别、评课及额度以供应商业务响应为准。
        </p>
        <div class="service-links">
          <a
            v-for="link in services[kind].officialLinks || []"
            :key="link.url"
            :href="link.url"
            target="_blank"
            rel="noopener noreferrer"
            >{{ link.label }}</a
          >
        </div>
      </form>
    </div>
    <slot />
  </section>
</template>
<style scoped>
.service-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 24px;
}
.service-settings {
  min-width: 0;
}
.service-links {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
@media (max-width: 700px) {
  .service-grid {
    grid-template-columns: 1fr;
  }
}
</style>
