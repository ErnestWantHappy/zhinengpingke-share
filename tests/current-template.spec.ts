import { test, expect } from "@playwright/test";

test("当前模板在电脑和手机上可复制、修改、替换、删除并自动用于评课", async ({
  page,
}, info) => {
  const headers = { Origin: "http://127.0.0.1:5174" };
  expect(
    (
      await page.request.post("/api/auth/login", {
        headers,
        data: { username: "fixture_researcher", password: "FixtureReport1234" },
      })
    ).ok(),
  ).toBeTruthy();
  const bootstrap = async () =>
    (await page.request.get("/api/bootstrap")).json();
  let data = await bootstrap();
  if (data.templates[0]?.owner === data.user.id) {
    expect(
      (
        await page.request.delete(`/api/templates/${data.templates[0].id}`, {
          headers,
          data: { confirmed: true },
        })
      ).ok(),
    ).toBeTruthy();
  }
  data = await bootstrap();
  const report = structuredClone(data.reports[0]);
  const lessonId = data.lessons.find((l: any) => l.subject === "信息科技").id;
  await page.goto("/templates");
  await expect(page.locator(".template-card")).toHaveCount(1);
  await page.getByRole("button", { name: "复制并修改" }).click();
  const editor = page.getByRole("region", { name: "编辑评价模板" });
  const name = `${info.project.name}个人标准`;
  await editor.getByLabel("模板名称").fill(name);
  await editor.getByLabel("学科").selectOption("信息科技");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: `docs/evidence/current-template-editor-${info.project.name}.png`,
    fullPage: true,
  });
  let failures = 0;
  await page.route("**/api/templates", async (route) => {
    if (route.request().method() === "POST" && failures++ === 0)
      return route.abort("failed");
    return route.continue();
  });
  await editor.getByRole("button", { name: "保存当前模板" }).click();
  await expect(editor.getByRole("alert")).toContainText("网络连接中断");
  await expect(editor.getByLabel("模板名称")).toHaveValue(name);
  await editor.getByRole("button", { name: "保存当前模板" }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".template-card")).toHaveCount(1);
  await expect(page.locator(".template-card h2")).toHaveText(name);
  await page.getByRole("button", { name: "修改当前模板" }).click();
  await editor.getByLabel("模板名称").fill(`${name}修订`);
  await editor.getByRole("button", { name: "保存当前模板" }).click();
  await expect(page.locator(".template-card h2")).toHaveText(`${name}修订`);
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  await expect(editor.getByLabel("学科")).toHaveValue("信息科技");
  await editor.getByLabel("模板名称").fill(`${name}替换`);
  await editor.getByRole("button", { name: "保存当前模板" }).click();
  await expect(editor).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".template-card")).toHaveCount(1);
  await expect(page.locator(".template-card h2")).toHaveText(`${name}替换`);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: `docs/evidence/current-template-${info.project.name}.png`,
    fullPage: true,
  });
  data = await bootstrap();
  const prepared = await (
    await page.request.get(`/api/lessons/${lessonId}/preparation`)
  ).json();
  expect(prepared.templateId).toBe(data.templates[0].id);
  await page.goto(`/lessons/${lessonId}?tab=analysis`);
  const settings = page
    .locator("details.panel")
    .filter({ hasText: "AI 循证评课" });
  await expect(settings).toBeVisible();
  if ((await settings.getAttribute("open")) === null)
    await settings.locator("summary").first().click();
  await expect(
    page.getByText(`当前标准：${name}替换`, { exact: false }),
  ).toBeVisible();
  await expect(page.getByLabel("评价模板", { exact: true })).toHaveCount(0);
  await page.goto("/templates");
  await page.getByRole("button", { name: "删除模板", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(page.locator(".template-card h2")).toHaveText(`${name}替换`);
  await page.getByRole("button", { name: "删除模板", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "删除并恢复初始模板", exact: true })
    .click();
  await expect(page.locator(".template-card h2")).toHaveText("初始评价模板");
  await expect(
    page.getByRole("button", { name: "删除模板", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".template-card")).toHaveCount(1);
  await expect(page.locator(".template-card h2")).toHaveText("初始评价模板");
  expect(
    (await bootstrap()).reports.find((r: any) => r.id === report.id),
  ).toEqual(report);
});
