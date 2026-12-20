import { test, expect } from "@playwright/test";

const headers = { Origin: "http://127.0.0.1:5174" };

async function loginAdmin(page: any) {
  const login = await page.request.post("/api/auth/login", {
    headers,
    data: { username: "fixture_admin", password: "FixtureAdmin1234!" },
  });
  expect(login.ok()).toBeTruthy();
}

test("管理员从首页和课堂档案进入全区只读课堂", async ({ page }) => {
  await loginAdmin(page);
  await page.goto("/");
  await expect(page.getByText(/查看全部\s*\d+\s*堂/)).toBeVisible();
  const archiveLink = page
    .getByRole("link", { name: /课堂(档案)?$/ })
    .first();
  await expect(archiveLink).toHaveAttribute("href", "/admin/lessons");
  await archiveLink.click();
  await expect(page).toHaveURL(/\/admin\/lessons/);
  await expect(
    page.getByRole("heading", { name: "全区课堂档案" }),
  ).toBeVisible();
  const row = page
    .getByRole("row")
    .filter({ hasText: "小维度合成课堂（仅自动化测试）" });
  await expect(row).toBeVisible();
  await row.getByRole("link", { name: "打开档案" }).click();
  await expect(page.getByText("管理员只读查看")).toBeVisible();
  await expect(page.getByText(/只读模式/)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "AI 评课报告" }),
  ).toBeVisible();
  await expect(page.locator(".score-ring strong").first()).toContainText("80");
  await expect(page.getByText("A1 核心问题")).toBeVisible();
  await page.getByRole("button", { name: "逐字稿" }).click();
  await expect(page.getByText("教师：请解释编码的作用。")).toBeVisible();
  await page.getByRole("button", { name: "课堂录音" }).click();
  await expect(page.getByText("该课堂没有原始录音。")).toBeVisible();
  await page.getByRole("button", { name: "课堂资料" }).click();
  await expect(page.getByText("该课堂没有其他资料。")).toBeVisible();
  await expect(page.getByRole("button", { name: "删除" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /重新评课/ }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: /上传/ })).toHaveCount(0);
});

test("教研员不能进入管理员全区档案", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", {
    headers,
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  expect(login.ok()).toBeTruthy();
  await page.goto("/admin/lessons");
  await expect(page).toHaveURL(/\/$/);
});
