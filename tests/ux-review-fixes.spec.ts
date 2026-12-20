import { test, expect } from "@playwright/test";
const headers = { Origin: "http://127.0.0.1:5174" };

test("课堂空状态指向实录、单一评课提交、取消无假成功与手机切换课堂", async ({
  page,
}, info) => {
  await page.request.post("/api/auth/login", {
    headers,
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  const response = await page.request.post("/api/lessons", {
    headers,
    data: {
      teacher: "合成教师",
      subject: "信息科技",
      title: "体验修复合成课堂",
      date: "2026-10-19",
      sourceType: "transcript",
    },
  });
  const lesson = await response.json();
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.user.externalAllowed = false;
    data.lessons = data.lessons.map((item: any) => ({
      ...item,
      externalConsent: false,
    }));
    await route.fulfill({ json: data });
  });
  let submissions = 0;
  await page.route("**/api/tasks", async (route) => {
    submissions++;
    await route.fulfill({
      status: 503,
      json: { message: "合成服务暂不可用，课堂内容仍保留" },
    });
  });
  await page.goto(`/lessons/${lesson.id}?tab=analysis`);
  await expect(page.getByRole("button", { name: "进入 AI 分析", exact: true })).toHaveCount(0);
  const switcher = page.getByRole("button", { name: "切换课堂", exact: true });
  if (page.viewportSize()!.width <= 700) {
    await expect(
      page.getByRole("textbox", { name: "搜索课堂", exact: true }),
    ).toBeHidden();
    await switcher.click();
    await expect(
      page.getByRole("textbox", { name: "搜索课堂", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "收起课堂列表", exact: true })
      .click();
    await expect(
      page.getByRole("textbox", { name: "搜索课堂", exact: true }),
    ).toBeHidden();
  } else
    await expect(
      page.getByRole("textbox", { name: "搜索课堂", exact: true }),
    ).toBeVisible();
  await page.getByRole("button", { name: "添加课堂实录", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "课堂实录", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const picker = page.waitForEvent("filechooser");
  await page
    .getByRole("button", { name: "上传已有逐字稿", exact: true })
    .click();
  await (
    await picker
  ).setFiles({
    name: "体验验收.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("教师：请解释编码。这是取消提交行为的合成测试内容。"),
  });
  await page.getByRole("button", { name: "前往AI评课", exact: true }).click();
  await expect(page.getByRole("button", { name: "前往AI评课", exact: true })).toHaveCount(0);
  expect(submissions).toBe(0);
  const submit = page.getByRole("button", {
    name: "开始 AI 评课",
    exact: true,
  });
  await expect(submit).toHaveCount(1);
  await submit.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "取消", exact: true }).click();
  await expect(submit).toBeEnabled();
  await expect(page.locator(".toast-stack .notice")).toHaveCount(0);
  expect(submissions).toBe(0);
  await expect(
    page.getByRole("tab", { name: "AI评课", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: `docs/evidence/ux-fixes-${info.project.name}-classroom.png`,
    fullPage: true,
  });
});

test("ima慢请求不覆盖当前知识库，加载和失败可见且可重试", async ({ page }) => {
  await page.request.post("/api/auth/login", {
    headers,
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.capabilities.ima = true;
    data.ima.defaultLibraryId = "A";
    await route.fulfill({ json: data });
  });
  await page.route("**/api/ima/libraries", (route) =>
    route.fulfill({
      json: ["A", "B", "C", "D"].map((id) => ({ id, name: `${id}知识库` })),
    }),
  );
  let releaseB: (() => void) | undefined;
  let finishedB: Promise<void> | undefined;
  let dAttempts = 0;
  await page.route("**/api/ima/files?*", async (route) => {
    const library = new URL(route.request().url()).searchParams.get(
      "libraryId",
    );
    if (library === "B") {
      const waiting = new Promise<void>((resolve) => {
        releaseB = resolve;
      });
      finishedB = waiting.then(() =>
        route.fulfill({ json: [{ id: "B-file", name: "旧B库资料.txt" }] }),
      );
      await finishedB;
      return;
    }
    if (library === "D" && ++dAttempts === 1) {
      await route.fulfill({ status: 503, json: { message: "合成读取失败" } });
      return;
    }
    await route.fulfill({
      json: [{ id: `${library}-file`, name: `${library}库资料.txt` }],
    });
  });
  await page.goto("/ima");
  await expect(page.getByText("A库资料.txt", { exact: true })).toBeVisible();
  const picker = page.getByRole("combobox", {
    name: "本人知识库",
    exact: true,
  });
  await expect(picker).toBeEnabled();
  await picker.selectOption("B");
  await expect.poll(() => !!releaseB).toBe(true);
  await expect(
    page.getByRole("status").filter({ hasText: "正在加载知识库资料" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存 0 份资料到课堂", exact: true }),
  ).toBeDisabled();
  await picker.selectOption("C");
  await expect(page.getByText("C库资料.txt", { exact: true })).toBeVisible();
  const bResponse = page.waitForResponse(response => new URL(response.url()).searchParams.get("libraryId") === "B");
  releaseB!();
  await finishedB;
  await (await bResponse).finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByText("旧B库资料.txt", { exact: true })).toHaveCount(0);
  await expect(page.getByText("C库资料.txt", { exact: true })).toBeVisible();
  await picker.selectOption("D");
  await expect(page.getByRole("alert")).toContainText("合成读取失败");
  await page.getByRole("button", { name: "重新加载资料", exact: true }).click();
  await expect(page.getByText("D库资料.txt", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
