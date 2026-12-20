import { test, expect } from "@playwright/test";

const headers = { Origin: "http://127.0.0.1:5174" };
test("课堂三页签、文件可追溯、旧失败收起、回收恢复与ima自动加载", async ({
  page,
}, info) => {
  expect(
    (
      await page.request.post("/api/auth/login", {
        headers,
        data: { username: "fixture_researcher", password: "FixtureReport1234" },
      })
    ).ok(),
  ).toBeTruthy();
  const response = await page.request.post("/api/lessons", {
    headers,
    data: {
      teacher: "合成教师",
      subject: "信息科技",
      title: "课堂流程整合验收",
      date: "2026-10-19",
      sourceType: "transcript",
    },
  });
  const lesson = await response.json();
  await page.goto(`/lessons/${lesson.id}?tab=record`);
  await expect(page.getByRole("tab")).toHaveText([
    "课堂实录",
    "参考材料",
    "AI评课",
  ]);
  const picker = page.waitForEvent("filechooser");
  await page
    .getByRole("button", { name: "上传已有逐字稿", exact: true })
    .click();
  await (
    await picker
  ).setFiles({
    name: "原始逐字稿.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("教师：请解释编码。这是课堂整合的合成验收材料。"),
  });
  await expect(
    page.getByRole("heading", { name: "当前评课逐字稿" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "下载当前逐字稿" }),
  ).toBeVisible();
  await expect(page.getByText("原始逐字稿.txt", { exact: true })).toBeVisible();
  await page.route("**/api/bootstrap", async (route) => {
    const result = await route.fetch();
    const data = await result.json();
    data.capabilities.ima = true;
    data.ima.defaultLibraryId = "default-library";
    data.tasks.push({
      id: "old-failed",
      lessonId: lesson.id,
      kind: "asr",
      status: "failed",
      created: "2026-10-18T10:00:00Z",
      error: "合成历史失败提示",
    });
    await route.fulfill({ json: data });
  });
  await page.goto(`/lessons/${lesson.id}?tab=transcript`);
  await expect(page.getByRole("tab", { name: "课堂实录" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("heading", { name: /语音转写/ })).toHaveCount(0);
  await expect(page.getByText("合成历史失败提示")).toBeHidden();
  await page.getByText("转写处理记录与历史结果", { exact: true }).click();
  await expect(page.getByText("合成历史失败提示")).toBeVisible();
  await page.screenshot({
    path: `docs/evidence/workflow-v2-${info.project.name}-record.png`,
    fullPage: true,
  });
  await page.route("**/api/ima/libraries", (route) =>
    route.fulfill({
      json: [
        { id: "other", name: "其他库" },
        { id: "default-library", name: "本人的默认知识库" },
      ],
    }),
  );
  await page.route("**/api/ima/files?*", (route) =>
    route.fulfill({
      json: [
        { id: "ima-one", name: "自动加载的逐字稿.txt", kind: "transcript" },
      ],
    }),
  );
  await page
    .getByRole("link", { name: "从 ima 多选导入实录", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "本人知识库", exact: true }),
  ).toHaveValue("default-library");
  await expect(
    page
      .getByRole("combobox", { name: "本人知识库", exact: true })
      .locator("option"),
  ).toHaveCount(2);
  await expect(
    page.getByText("自动加载的逐字稿.txt", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "导入到课堂", exact: true }),
  ).toHaveValue(lesson.id);
  await expect(
    page.getByRole("combobox", { name: "保存用途", exact: true }),
  ).toHaveValue("classroom");
  await page.goto(`/lessons/${lesson.id}?tab=materials`);
  await page.getByRole("link", { name: "从 ima 多选导入参考材料" }).click();
  await expect(
    page.getByRole("combobox", { name: "保存用途", exact: true }),
  ).toHaveValue("reference");
  await page.unroute("**/api/bootstrap");
  await page.goto(`/lessons/${lesson.id}?tab=record`);
  await page.getByRole("button", { name: "删除课堂", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "移入回收站", exact: true }).click();
  await expect(page).toHaveURL(/\/lessons$/);
  await page.getByRole("button", { name: /回收站/ }).click();
  const recycleRow = page
    .locator(".file-row")
    .filter({ hasText: "课堂流程整合验收" })
    .first();
  await recycleRow.getByRole("button", { name: "恢复课堂" }).click();
  await expect(page.locator(".lesson-banner h2")).toHaveText(
    "课堂流程整合验收",
  );
  await page.getByRole("tab", { name: "课堂实录", exact: true }).click();
  await expect(page.getByText("原始逐字稿.txt", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
});

test("资源统一上传、默认共享与设置精简", async ({ page }, info) => {
  await page.request.post("/api/auth/login", {
    headers,
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  await page.goto("/resources");
  await page.getByRole("button", { name: "上传优质教研资源" }).click();
  await expect(page.getByLabel("授权使用范围")).toHaveCount(0);
  await expect(page.getByText("共享范围：同学科教研共享", { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("combobox", { name: "资料分类", exact: true })
      .locator("option"),
  ).toHaveText([
    "优秀教学设计",
    "优秀课堂实录 / 逐字稿",
    "教学反思与评课案例",
    "教材资源",
  ]);
  await page
    .getByRole("combobox", { name: "资料分类", exact: true })
    .selectOption("textbook");
  await expect(
    page.getByRole("combobox", { name: "学段", exact: true }),
  ).toHaveAttribute("required", "");
  await page.getByRole("combobox", { name: "学段", exact: true }).selectOption("初中");
  await expect(page.getByRole("combobox", { name: "适用年级", exact: true }).locator("option")).toHaveText(["选择年级（必填）", "七年级", "八年级", "九年级"]);
  await page.getByRole("combobox", { name: "适用年级", exact: true }).selectOption("七年级");
  await page
    .getByRole("combobox", { name: "资料分类", exact: true })
    .selectOption("excellent-transcript");
  await page.getByLabel("课题 / 名称").fill("共享逐字稿合成验收");
  await page
    .getByLabel("选择文档")
    .setInputFiles({
      name: "优质实录.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("优秀课堂实录，仅作合成验收，不是真实课堂。"),
    });
  await page
    .getByRole("button", { name: "上传并共享给同学科", exact: true })
    .click();
  await page.getByRole("button", { name: "优秀逐字稿", exact: true }).click();
  await expect(
    page.locator(".file-row").filter({ hasText: "共享逐字稿合成验收" }).first(),
  ).toContainText("同学科共享");
  await page.screenshot({
    path: `docs/evidence/workflow-v2-${info.project.name}-resources.png`,
    fullPage: true,
  });
  await page.goto("/account");
  await expect(page.getByText("我的教研资料与共享课例")).toHaveCount(0);
  await expect(page.getByText("评价模板与版本")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "修改个人密码" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
});
