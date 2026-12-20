import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("管理员配置学段与自建学科，教研员新课堂自动带入并可刷新找回", async ({ page }, info) => {
  const headers = { Origin: "http://127.0.0.1:5174" };
  const initial = "E2eInitialAdmin1234!", password = "StageAdmin123456!";
  const login = await page.request.post("/api/auth/login", { headers, data: { username: "e2e_admin", password: initial } });
  if (login.ok()) {
    expect((await page.request.put("/api/auth/password", { headers, data: { old: initial, password } })).ok()).toBeTruthy();
  } else {
    expect(login.status()).toBe(401);
  }
  expect((await page.request.post("/api/auth/login", { headers, data: { username: "e2e_admin", password } })).ok()).toBeTruthy();
  await page.goto("/admin");
  await page.getByRole("button", { name: "账号与额度", exact: true }).click();
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  const form = page.getByRole("form", { name: "账号配置" });
  const username = `stage_${randomUUID().slice(0, 8)}`;
  const subject = `人工智能${info.project.name}-${username}`;
  await form.getByLabel("登录账号").fill(username);
  await form.getByLabel("姓名", { exact: true }).fill("学段测试教研员");
  await form.getByLabel("任教学段").selectOption("小学");
  await form.getByRole("button", { name: "移除学科信息科技" }).click();
  await form.getByLabel("搜索或输入新学科").fill("科学");
  await form.getByRole("button", { name: "科学", exact: true }).click();
  await form.getByLabel("搜索或输入新学科").fill(subject);
  await form.getByRole("button", { name: `添加“${subject}”`, exact: true }).click();
  await form.getByRole("button", { name: "移除学科科学" }).click();
  await form.getByLabel("初始密码").fill("StageTeacher123456!");
  let fail = true;
  await page.route("**/api/admin/users", async (route) => {
    if (route.request().method() === "POST" && fail) { fail = false; return route.abort("failed"); }
    return route.continue();
  });
  await form.getByRole("button", { name: "保存账号", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("网络连接中断");
  await expect(form.getByLabel("任教学段")).toHaveValue("小学");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ path: `test-results/account-stage-${info.project.name}.png`, fullPage: true });
  await form.getByRole("button", { name: "保存账号", exact: true }).click();
  await expect(form).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "账号与额度", exact: true }).click();
  const account = page.getByRole("row").filter({ hasText: username });
  await expect(account).toContainText(`小学 · ${subject}`);
  await account.getByRole("button", { name: "配置 / 重置" }).click();
  await expect(form.getByLabel("任教学段")).toHaveValue("小学");
  await expect(form.getByRole("button", { name: `移除学科${subject}` })).toBeVisible();
  expect((await page.request.post("/api/auth/login", { headers, data: { username, password: "StageTeacher123456!" } })).ok()).toBeTruthy();
  await page.goto("/lessons");
  await page.getByRole("button", { name: "新建课堂", exact: true }).first().click();
  await expect(page.getByRole("combobox", { name: "学段", exact: true })).toHaveValue("小学");
  await expect(page.getByRole("combobox", { name: "学科 *", exact: true })).toHaveValue(subject);
  await page.getByLabel("授课教师 *").fill("测试教师");
  await page.getByLabel("课题 *").fill("认识人工智能");
  const panel = await page.locator(".create-panel").boundingBox();
  if (info.project.name.includes("mobile")) {
    expect(await page.locator(".create-panel > form").evaluate((f) => getComputedStyle(f).gridTemplateColumns.split(" ").length)).toBe(1);
  }
  for (const control of await page.locator(".create-panel input:visible, .create-panel select:visible").all()) {
    const bounds = await control.boundingBox();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(panel!.x + panel!.width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ path: `test-results/lesson-stage-${info.project.name}.png`, fullPage: true });
  // 用真实表单提交，随后刷新确认保存的学段可重新找到。
  await page.getByRole("button", { name: "创建并进入课堂", exact: true }).click();
  await expect(page).toHaveURL(/\/lessons\/[a-f0-9-]+/);
  await page.reload();
  await expect(page.getByText(/小学 · 年级未填写/)).toBeVisible();
  const data = await (await page.request.get("/api/bootstrap")).json();
  expect(data.lessons.find((l: any) => l.title === "认识人工智能").stage).toBe("小学");
  // 每个浏览器项目结束后恢复测试管理员口令，避免相互影响。
  await page.request.post("/api/auth/login", { headers, data: { username: "e2e_admin", password } });
  await page.request.put("/api/auth/password", { headers, data: { old: password, password: initial } });
});
