<script setup lang="ts">
import { ref } from "vue";
import { state, api, act, refresh } from "../state";
import { confirmAction } from "../confirmation";
import Icon from "../components/Icon.vue";
import PersonalServices from "../components/PersonalServices.vue";
const password = ref({ old: "", password: "" });
const consent = ref(false);
async function setConsent(allowed: boolean) {
  if (
    !allowed &&
    !(await confirmAction(
      "撤销后将停止新的外部转写与 AI 评课请求；已经提交到供应商的任务可能仍会处理。确认撤销？",
      { title: "撤销外部服务授权", confirmText: "撤销授权", danger: true },
    ))
  )
    return;
  await act(
    async () => {
      await api("/account/external-consent", "PUT", { allowed });
      consent.value = false;
      await refresh();
    },
    allowed ? "账号外部服务授权已保存" : "已撤销账号外部服务授权",
  );
}
async function change() {
  await act(async () => {
    await api("/auth/password", "PUT", password.value);
    state.user = null;
    state.data = null;
  }, "密码已更新，所有旧会话已撤销，请重新登录");
}
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>我的设置</h1>
      <p>管理个人账号、安全设置与知识库连接。</p>
    </div>
  </div>
  <div class="dashboard-columns">
    <section class="panel">
      <div class="section-heading">
        <div>
          <h2>{{ state.user.name }}</h2>
          <p class="muted">
            {{ state.user.role === "admin" ? "教研管理员" : "学科教研员" }} ·
            {{ state.user.subjects.join("、") }}
          </p>
        </div>
        <span class="avatar large">{{ state.user.name.slice(-2) }}</span>
      </div>
      <a class="quick-card" href="#ai-services"
        ><Icon name="sliders" />
        <div>
          <strong>AI 服务设置</strong
          ><small>分别设置语音转写和大模型评课服务</small>
        </div>
        <Icon name="next"
      /></a>
      <RouterLink class="quick-card" to="/ima"
        ><Icon name="link" />
        <div>
          <strong>IMA 个人知识库</strong
          ><small>{{ state.data.ima.message }}</small>
        </div>
        <Icon name="next"
      /></RouterLink>
    </section>
    <section class="panel">
      <h2>修改个人密码</h2>
      <p class="muted">
        包含字母、数字和符号，无最小长度限制。修改后所有旧会话立即失效。
      </p>
      <form @submit.prevent="change">
        <label
          >原密码<input
            v-model="password.old"
            type="password"
            required
            autocomplete="current-password" /></label
        ><label
          >新密码<input
            v-model="password.password"
            type="password"
            required
            autocomplete="new-password" /></label
        ><button class="primary">
          <Icon name="shield" />更新密码并重新登录
        </button>
      </form>
    </section>
  </div>
  <PersonalServices>
    <details>
      <summary>外部服务处理授权</summary>
      <p>
        启用语音转写时，课堂音频会发送给语音识别供应商；启用 AI
        评课时，逐字稿与选定参考资料会发送给大模型供应商。服务可能产生费用，受账号预算和额度控制。请确认已取得相关课堂资料的处理授权。
      </p>
      <p v-if="state.user.externalAllowed" class="badge green">
        已授权，可在此随时撤销
      </p>
      <template v-else
        ><label class="checkbox"
          ><input
            v-model="consent"
            type="checkbox"
          />我已阅读并同意使用上述外部服务处理课堂资料</label
        ><button class="primary" :disabled="!consent" @click="setConsent(true)">
          同意并启用
        </button></template
      >
      <button v-if="state.user.externalAllowed" @click="setConsent(false)">
        撤销外部服务授权
      </button>
    </details>
  </PersonalServices>
</template>
