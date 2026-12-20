import { test, expect, type Page } from "@playwright/test";
const headers = { Origin: "http://127.0.0.1:5174" };
async function createLesson(page: Page, sourceType = "transcript") {
  await page.request.post("/api/auth/login", {
    headers,
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  const response = await page.request.post("/api/lessons", {
    headers,
    data: {
      teacher: "合成教师",
      subject: "信息科技",
      title: "统一确认交互验收",
      date: "2026-10-19",
      sourceType,
    },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

test("删除确认支持取消、Escape、焦点循环和单次提交，手机弹层不溢出", async ({
  page,
}, info) => {
  const lesson = await createLesson(page);
  let nativeDialogs = 0,
    deletions = 0;
  page.on("dialog", async (dialog) => {
    nativeDialogs++;
    await dialog.dismiss();
  });
  await page.route(`**/api/lessons/${lesson.id}`, async (route) => {
    if (route.request().method() === "DELETE") deletions++;
    await route.continue();
  });
  await page.goto("/lessons");
  await page.locator(`a[href="/lessons/${lesson.id}"]`).click();
  const trigger = page.getByRole("button", { name: "删除课堂", exact: true });
  await trigger.focus();
  await trigger.click();
  const dialog = page.getByRole("alertdialog", {
    name: "删除课堂",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });
  const confirm = dialog.getByRole("button", {
    name: "移入回收站",
    exact: true,
  });
  await expect(cancel).toBeFocused();
  expect(
    await page
      .locator("#app")
      .evaluate((element) => (element as HTMLElement).inert),
  ).toBeTruthy();
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(confirm).toBeFocused();
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.screenshot({
    path: `docs/evidence/confirmation-${info.project.name}.png`,
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(deletions).toBe(0);
  await trigger.click();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(deletions).toBe(0);
  await trigger.click();
  await page.goBack();
  await expect(page).toHaveURL(/\/lessons$/);
  await expect(dialog).toHaveCount(0);
  expect(deletions).toBe(0);
  await page.locator(`a[href="/lessons/${lesson.id}"]`).click();
  await trigger.click();
  await dialog.getByRole("button", { name: "移入回收站", exact: true }).click();
  await expect(page).toHaveURL(/\/lessons$/);
  expect(deletions).toBe(1);
  expect(nativeDialogs).toBe(0);
  expect(
    await page
      .locator("#app")
      .evaluate((element) => (element as HTMLElement).inert),
  ).toBeFalsy();
});

test("离开保留真实草稿，损坏的定位草稿可恢复并保存，清空取消不改服务器正文", async ({
  page,
}) => {
  const lesson = await createLesson(page);
  const original = "教师：请解释编码。这是原有的合成课堂正文。";
  await page.request.post(`/api/lessons/${lesson.id}/files`, {
    headers,
    multipart: {
      kind: "transcript",
      file: {
        name: "原文.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(original),
      },
    },
  });
  await page.goto(`/lessons/${lesson.id}?tab=record`);
  await page.getByText("更多操作 · 修正逐字稿", { exact: true }).click();
  const draft = "教师：请解释编码。这是尚未保存、必须能找回的人工校对稿。";
  await page.getByLabel("逐字稿正文").fill(draft);
  const resources = page.getByRole("link", { name: /^(教研资源|资源)$/ });
  await resources.click();
  await page
    .getByRole("alertdialog", { name: "离开校对页面", exact: true })
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(page.getByLabel("逐字稿正文")).toHaveValue(draft);
  await resources.click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "保留草稿并离开", exact: true })
    .click();
  await expect(page).toHaveURL(/\/resources$/);
  expect(
    await page.evaluate(
      (id) => JSON.parse(localStorage.getItem(`review-draft:${id}`)!).text,
      lesson.id,
    ),
  ).toBe(draft);
  await page.evaluate((id) => {
    const key = `review-draft:${id}`;
    const value = JSON.parse(localStorage.getItem(key)!);
    value.timing = "损坏的本机定位信息";
    localStorage.setItem(key, JSON.stringify(value));
  }, lesson.id);
  await page.goto(`/lessons/${lesson.id}?tab=record`);
  await page
    .getByRole("alertdialog", { name: "恢复未保存的校对稿", exact: true })
    .getByRole("button", { name: "取消", exact: true })
    .click();
  expect(
    await page.evaluate(
      (id) => JSON.parse(localStorage.getItem(`review-draft:${id}`)!).text,
      lesson.id,
    ),
  ).toBe(draft);
  await page.goto("/resources");
  await page.goto(`/lessons/${lesson.id}?tab=record`);
  await page
    .getByRole("alertdialog", { name: "恢复未保存的校对稿", exact: true })
    .getByRole("button", { name: "载入草稿", exact: true })
    .click();
  await page.getByText("更多操作 · 修正逐字稿", { exact: true }).click();
  await expect(page.getByLabel("逐字稿正文")).toHaveValue(draft);
  await page
    .getByRole("button", { name: "以我的内容覆盖", exact: false })
    .click();
  await expect(page.locator(".toast-stack .notice")).toContainText(
    "逐字稿已保存",
  );
  const data = await (await page.request.get("/api/bootstrap")).json();
  expect(
    data.lessons.find((item: any) => item.id === lesson.id).transcript,
  ).toBe(draft);
  expect(
    await page.evaluate(
      (id) => localStorage.getItem(`review-draft:${id}`),
      lesson.id,
    ),
  ).toBeNull();
  await page.getByLabel("逐字稿正文").fill("");
  await page.getByRole("button", { name: "保存校对", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "清空逐字稿", exact: true })
    .getByRole("button", { name: "取消", exact: true })
    .click();
  const after = await (await page.request.get("/api/bootstrap")).json();
  expect(
    after.lessons.find((item: any) => item.id === lesson.id).transcript,
  ).toBe(draft);
  await page.getByLabel("逐字稿正文").fill(draft);
  await page.getByRole("button", { name: "保存校对", exact: true }).click();
});

test("录音离开确认不阻塞采集，取消继续录音，确认后自动保存", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name === "webkit-mobile",
    "WebKit不提供模拟麦克风，手机真机另验收",
  );
  await context.grantPermissions(["microphone"]);
  const lesson = await createLesson(page, "live");
  await page.goto(`/lessons/${lesson.id}?tab=record`);
  await page.getByRole("button", { name: "开始录音", exact: true }).click();
  await expect(page.getByText("正在录音", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: /^(教研资源|资源)$/ }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "离开录音页面",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect
    .poll(async () => page.locator(".timer").innerText())
    .not.toBe("00:00");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByText("正在录音", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: /^(教研资源|资源)$/ }).click();
  await dialog
    .getByRole("button", { name: "结束录音并离开", exact: true })
    .click();
  await expect(page).toHaveURL(/\/resources$/);
  await expect
    .poll(async () => {
      const data = await (await page.request.get("/api/bootstrap")).json();
      return data.files.some(
        (file: any) => file.lessonId === lesson.id && file.kind === "audio",
      );
    })
    .toBeTruthy();
});
