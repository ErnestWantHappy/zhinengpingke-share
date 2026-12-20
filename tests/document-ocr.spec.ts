import { test, expect } from "@playwright/test";
import { scannedPdf } from "../apps/api/test/fixtures/scanned-pdf";
const headers = { Origin: "http://127.0.0.1:5174" };

test("扫描件原文件保存、旧页码不充当正文、逐页进度、失败页重试和刷新回显", async ({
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
  const name = `合成扫描件-${info.project.name}-${Date.now()}.pdf`;
  const response = await page.request.post("/api/resources", {
    headers,
    multipart: {
      metadata: JSON.stringify({
        category: "excellent",
        subject: "信息科技",
        source: "校本教研",
        scope: "合成测试",
        title: name,
      }),
      file: {
        name,
        mimeType: "application/pdf",
        buffer: scannedPdf(2, `${info.project.name}-${Date.now()}`),
      },
    },
  });
  expect(response.ok()).toBeTruthy();
  let document = {
    ...(await response.json()),
    extracted: "-- 1 of 2 --\n-- 2 of 2 --",
    ocrStatus: "needed",
    ocrTotalPages: 2,
    ocrCompletedPages: 0,
  };
  let attempts = 0;
  let poll = 0;
  await page.route("**/api/bootstrap", async (route) => {
    const res = await route.fetch();
    const data = await res.json();
    data.files = data.files.map((f: any) =>
      f.id === document.id ? document : f,
    );
    await route.fulfill({ json: data });
  });
  await page.route(`**/api/files/${document.id}/ocr`, async (route) => {
    attempts++;
    poll = 0;
    document = {
      ...document,
      ocrStatus: "running",
      ocrCurrentPage: 2,
      ocrCompletedPages: 1,
      extracted: "第1页\n本页合成教案已识别，教师通过比较编码引导学生解释。",
    };
    await route.fulfill({ json: document });
  });
  await page.route("**/api/tasks/status?*", async (route) => {
    const res = await route.fetch();
    const data = await res.json();
    poll++;
    if (attempts && poll >= 2)
      document =
        attempts === 1
          ? {
              ...document,
              ocrStatus: "partial",
              ocrError: "部分页面识别失败，成功页已保留，可仅重试失败页",
            }
          : {
              ...document,
              ocrStatus: "succeeded",
              ocrCompletedPages: 2,
              extracted:
                "第1页\n本页合成教案已识别，教师通过比较编码引导学生解释。\n第2页\n学生比较两种编码方案并解释信息表达。",
              ocrError: "",
            };
    data.files = [document];
    await route.fulfill({ json: data });
  });
  await page.goto("/resources");
  await page.getByLabel("搜索资料").fill(name);
  const row = page.locator(".file-row").filter({ hasText: name }).first();
  await expect(row.getByText("尚未识别出正文，原文件已保存。")).toBeVisible();
  await expect(row.getByText("查看解析正文", { exact: true })).toHaveCount(0);
  await row.getByRole("button", { name: "识别文字", exact: true }).click();
  await expect(row.getByText("正在识别第 2 / 2 页")).toBeVisible();
  await expect(row.getByRole("progressbar")).toHaveAttribute("value", "1");
  await expect(
    row.getByRole("button", { name: "文字识别进行中" }),
  ).toBeDisabled();
  await page.screenshot({
    path: `docs/evidence/ocr-${info.project.name}-progress.png`,
    fullPage: true,
  });
  await expect(row.getByText(/部分页面识别失败/)).toBeVisible({
    timeout: 20000,
  });
  await row.getByRole("button", { name: "重试文字识别" }).click();
  await expect(row.getByText(/本地识别完成，共 2 页/)).toBeVisible({
    timeout: 20000,
  });
  expect(attempts).toBe(2);
  await page.reload();
  await page.getByLabel("搜索资料").fill(name);
  await row.getByText("查看解析正文", { exact: true }).click();
  await expect(row.locator("pre")).toContainText("学生比较两种编码方案");
  await expect(
    row.getByRole("button", { name: /重试文字识别|识别文字/ }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: `docs/evidence/ocr-${info.project.name}-complete.png`,
    fullPage: true,
  });
});
