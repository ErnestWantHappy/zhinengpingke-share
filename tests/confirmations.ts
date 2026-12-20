import type { Page } from "@playwright/test";

// 原有流程用例继续自动接受确认；弹窗自身的取消、焦点与键盘行为由专门用例验证。
export async function acceptConfirmations(page: Page) {
  page.on("dialog", (dialog) => dialog.accept());
  await page.addLocatorHandler(
    page.getByRole("alertdialog"),
    async (dialog) => {
      await dialog.getByRole("button").last().click();
    },
  );
}
