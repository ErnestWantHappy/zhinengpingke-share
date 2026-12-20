import { shallowRef } from "vue";

type ConfirmationOptions = {
  title: string;
  confirmText: string;
  danger?: boolean;
};
type Confirmation = ConfirmationOptions & {
  message: string;
  resolve: (accepted: boolean) => void;
};
export const confirmation = shallowRef<Confirmation | null>(null);
const queue: Confirmation[] = [];

export function confirmAction(
  message: string,
  options: ConfirmationOptions,
): Promise<boolean> {
  // 同一入口的连续点击只保留第一次，避免一次确认触发两次业务操作。
  if ([confirmation.value, ...queue].some((item) => item?.message === message))
    return Promise.resolve(false);
  return new Promise((resolve) => {
    const request = { ...options, message, resolve };
    if (confirmation.value) queue.push(request);
    else confirmation.value = request;
  });
}

export function answerConfirmation(accepted: boolean) {
  const current = confirmation.value;
  if (!current) return;
  confirmation.value = queue.shift() || null;
  current.resolve(accepted);
}

export function cancelConfirmations() {
  while (confirmation.value) answerConfirmation(false);
}
