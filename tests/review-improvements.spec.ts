import { test, expect } from "@playwright/test";

const headers = { Origin: "http://127.0.0.1:5174" };
test("批量上传部分失败单独重试、来源下拉与私有模板默认值", async ({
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
  await page.goto("/resources");
  await page.getByRole("button", { name: "上传优质教研资源" }).click();
  await expect(page.getByLabel("资料来源")).toHaveJSProperty(
    "tagName",
    "SELECT",
  );
  await page.getByLabel("资料来源").selectOption("校本教研");
  const prefix = `${info.project.name}-${Date.now()}`;
  let fail = true;
  let requests = 0;
  await page.route("**/api/resources", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    requests++;
    if (fail && requests === 2) {
      fail = false;
      return route.abort("failed");
    }
    return route.continue();
  });
  await page.getByLabel("选择文档").setInputFiles([
    {
      name: `${prefix}-success.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from(`${prefix} 批量上传合成验收材料：解释编码。`),
    },
    {
      name: `${prefix}-retry.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from(`${prefix} retry-test 批量上传合成重试材料。`),
    },
  ]);
  await page
    .getByRole("button", { name: "上传并共享给同学科", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "资源上传与分类" }).getByRole("status"),
  ).toContainText("失败 1 份");
  await page.getByRole("button", { name: "重试失败文件" }).click();
  await expect(
    page.getByRole("region", { name: "资源上传与分类" }).getByRole("status"),
  ).toContainText("本批 1 份资料已保存");
  expect(requests).toBe(3);
  await expect(
    page.getByRole("list", { name: "批量上传结果" }).getByText(/已保存/),
  ).toHaveCount(2);
  const overflow = await page.evaluate(() =>
    Array.from(document.querySelectorAll("main *"))
      .filter(
        (element) => element.getBoundingClientRect().right > innerWidth + 1,
      )
      .map((element) => ({
        tag: element.tagName,
        class: element.className,
        text: element.textContent?.slice(0, 70),
        right: element.getBoundingClientRect().right,
      })),
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    JSON.stringify(overflow),
  ).toBeTruthy();
  await page.screenshot({
    path: `docs/evidence/review-improvements-${info.project.name}-upload.png`,
    fullPage: true,
  });
  await page.reload();
  const bootstrap = await (await page.request.get("/api/bootstrap")).json();
  expect(
    bootstrap.files.filter((f: any) => f.name.startsWith(prefix)),
  ).toHaveLength(2);
  await page.goto("/templates");
  await page.getByRole("button", { name: "新建模板" }).click();
  await expect(page.getByLabel("可见范围")).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "编辑评价模板" }).getByLabel("学科"),
  ).toHaveValue("信息科技");
});

test("旧报告折算百分制、图表与口语评课、分析阶段和刷新恢复", async ({
  page,
}, info) => {
  await page.request.post("/api/auth/login", {
    headers,
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  const data = await (await page.request.get("/api/bootstrap")).json();
  const report = data.reports.find((r: any) =>
    r.title.includes("合成报告课堂"),
  );
  expect(report).toBeTruthy();
  const task = {
    id: "synthetic-progress",
    lessonId: report.lessonId,
    kind: "evaluation",
    status: "running",
    created: new Date().toISOString(),
    stage: "模型正在分析课堂，等待结果",
    stageHistory: [
      { stage: "已整理课堂与2份参考资料", at: new Date().toISOString() },
    ],
  };
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    const current = payload.reports.find((r: any) => r.id === report.id);
    current.evaluation.oralReview =
      "合成教研交流稿：这节课请学生解释编码的环节有具体原文依据，下一步可以追问不同编码方式适合什么场景。";
    payload.tasks.push(task);
    await route.fulfill({ json: payload });
  });
  await page.route("**/api/tasks/status?*", (route) =>
    route.fulfill({
      json: { tasks: [task], lessons: [], reports: [], syncs: [] },
    }),
  );
  await page.goto(`/lessons/${report.lessonId}?tab=analysis`);
  await expect(page.locator(".score-ring strong")).toContainText(
    `${Number((report.evaluation.total * (report.evaluation.unit === "/100" ? 1 : 20)).toFixed(2))}`,
  );
  await expect(page.locator(".score-ring small")).toHaveText("/ 100");
  await expect(
    page.getByRole("img", { name: "各评价维度达成比例雷达图" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "教研交流评课" }),
  ).toBeVisible();
  await expect(
    page.getByText(/模型正在分析课堂，等待结果 · 已等待/),
  ).toBeVisible();
  await page.getByText("查看处理过程", { exact: true }).click();
  await expect(page.getByText(/已整理课堂与2份参考资料/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: `docs/evidence/review-improvements-${info.project.name}-report.png`,
    fullPage: true,
  });
  await page.reload();
  await expect(
    page.getByText(/模型正在分析课堂，等待结果 · 已等待/),
  ).toBeVisible();
});
