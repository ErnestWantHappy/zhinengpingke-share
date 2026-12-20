<script setup lang="ts">
import { ref, watch, nextTick, onMounted, onBeforeUnmount } from "vue";
import {
  confirmation,
  answerConfirmation,
  cancelConfirmations,
} from "../confirmation";
const panel = ref<HTMLElement>();
const cancelButton = ref<HTMLButtonElement>();
let previousFocus: HTMLElement | null = null;
let previousOverflow = "";
let previousInert = false;
let pointerTrigger: HTMLElement | null = null;
function rememberTrigger(event: PointerEvent) {
  if (confirmation.value) return;
  // Safari 点击按钮时不一定聚焦，仍需在关闭弹窗后把焦点交还给入口。
  pointerTrigger =
    event.target instanceof Element
      ? event.target.closest<HTMLElement>(
          "button, a, input, select, textarea, [tabindex]",
        )
      : null;
}
onMounted(() =>
  document.addEventListener("pointerdown", rememberTrigger, true),
);

function restorePage() {
  const root = document.getElementById("app");
  if (root) root.inert = previousInert;
  document.body.style.overflow = previousOverflow;
  if (previousFocus?.isConnected) previousFocus.focus();
}
watch(confirmation, async (current, previous) => {
  if (!current) {
    restorePage();
    return;
  }
  if (!previous) {
    previousFocus =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : pointerTrigger;
    previousOverflow = document.body.style.overflow;
    const root = document.getElementById("app");
    previousInert = root?.inert || false;
    if (root) root.inert = true;
    document.body.style.overflow = "hidden";
  }
  await nextTick();
  // 默认聚焦取消，避免按回车误删资料或意外提交付费任务。
  cancelButton.value?.focus();
});
function keydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    answerConfirmation(false);
  }
  if (event.key !== "Tab") return;
  const buttons = panel.value?.querySelectorAll<HTMLButtonElement>(
    "button:not(:disabled)",
  );
  if (!buttons?.length) return;
  const first = buttons[0],
    last = buttons[buttons.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", rememberTrigger, true);
  if (confirmation.value) {
    cancelConfirmations();
    restorePage();
  }
});
</script>
<template>
  <Teleport to="body">
    <div
      v-if="confirmation"
      class="confirmation-backdrop"
      @click.self="answerConfirmation(false)"
      @keydown="keydown"
    >
      <section
        ref="panel"
        class="confirmation-panel panel"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirmation-title"
        aria-describedby="confirmation-message"
      >
        <h2 id="confirmation-title">{{ confirmation.title }}</h2>
        <p id="confirmation-message">{{ confirmation.message }}</p>
        <div class="confirmation-actions">
          <button
            ref="cancelButton"
            type="button"
            @click="answerConfirmation(false)"
          >
            取消
          </button>
          <button
            type="button"
            :class="confirmation.danger ? 'danger' : 'primary'"
            @click="answerConfirmation(true)"
          >
            {{ confirmation.confirmText }}
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>
<style scoped>
.confirmation-backdrop {
  position: fixed;
  inset: 0;
  z-index: 11000;
  display: grid;
  place-items: center;
  padding: max(16px, env(safe-area-inset-top)) 16px
    max(16px, env(safe-area-inset-bottom));
  background: #142c266b;
}
.confirmation-panel {
  width: min(100%, 480px);
  max-height: calc(100vh - 32px);
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  margin: 0;
  padding: 24px;
  box-shadow: 0 18px 60px #143e3133;
}
.confirmation-panel h2 {
  margin: 0 0 12px;
  font-size: 20px;
}
.confirmation-panel p {
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.confirmation-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 24px;
}
.confirmation-actions button {
  min-height: 44px;
}
@media (max-width: 480px) {
  .confirmation-actions button {
    flex: 1;
  }
}
</style>
