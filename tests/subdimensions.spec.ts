import { test, expect } from "@playwright/test";

const headers = { Origin: "http://127.0.0.1:5174" };

test("小维度报告展示小项分数、理由和证据，模板页可识别并应用小维度", async ({
  page,
}) => {
  const login = await page.request.post("/api/auth/login", {
    headers,
    data: {
      username: "fixture_subdimensions",
      password: "FixtureSub1234!",
    },
  });
  expect(login.ok()).toBeTruthy();
  const bootstrap = await (await page.request.get("/api/bootstrap")).json();
  const lesson = bootstrap.lessons.find((item: any) =>
    item.title.includes("小维度合成课堂"),
  );
  expect(lesson).toBeTruthy();
  await page.goto(`/lessons/${lesson.id}`);
  await expect(page.locator(".score-ring strong").first()).toContainText("80");
  await page
    .getByText("查看课堂证据、录音与参考来源", { exact: true })
    .click();
  const evidence = page.locator(".evidence-grid");
  const a1 = evidence
    .locator(".subdimension-row")
    .filter({ hasText: "A1 核心问题" });
  const a2 = evidence
    .locator(".subdimension-row")
    .filter({ hasText: "A2 问题链" });
  await expect(a1).toBeVisible();
  await expect(a1.getByText(/24\s*\/\s*30\s*分/)).toBeVisible();
  await expect(a2).toBeVisible();
  await expect(a2.getByText(/12\s*\/\s*20\s*分/)).toBeVisible();
  await expect(evidence.getByText(/请解释编码的作用/).first()).toBeVisible();
  await expect(
    page.locator(".finding").getByText(/核心问题明确，学生需要解释编码/),
  ).toBeVisible();
  await page.getByText("事后修订与审计", { exact: true }).click();
  const editSub = page
    .locator(".report-edit-subdimension")
    .filter({ hasText: "A1 核心问题" });
  await expect(editSub).toBeVisible();
  await expect(editSub.getByLabel("小项评分（0—5）")).toHaveValue("4");

  await page.goto("/templates");
  await page.getByRole("button", { name: "新建模板" }).click();
  await page.getByLabel("模板名称").fill("小维度识别测试模板");
  await page.getByLabel("评分标准").fill(
    [
      "A. 问题设计（25 分）",
      "A1 核心问题（25 分）",
      "B. 课堂结构（10 分）",
      "B1 要素结构（10 分）",
      "C. 课堂行为（15 分）",
      "C1 学生主体（15 分）",
      "D. 教学策略（20 分）",
      "D1 重难点（20 分）",
      "E. 学习成效（20 分）",
      "E1 达成度（20 分）",
      "F. 教学评一致性（10 分）",
      "F1 目标对齐（10 分）",
    ].join("\n"),
  );
  await page.getByRole("button", { name: "从评分标准识别小维度" }).click();
  await expect(page.getByRole("heading", { name: "识别结果预览" })).toBeVisible();
  await expect(page.getByText(/识别到\s*6\s*个维度、\s*6\s*个小项/)).toBeVisible();
  await page.getByRole("button", { name: "应用到当前模板" }).click();
  await expect(page.getByLabel("维度编码")).toHaveCount(0);
  await expect(page.locator(".dimension-key").first()).toHaveText("goal");
  const firstSub = page.locator(".subdimension-edit-row").first();
  await expect(firstSub.locator(".subdimension-code")).toHaveText("A1");
  await expect(firstSub.getByLabel("小项名称")).toHaveValue("核心问题");
  const firstDimension = page.locator(".dimension-card").first();
  await firstDimension.getByLabel("满分 / 权重 %").fill("30");
  await page.getByRole("button", { name: "保存当前模板" }).click();
  await expect(
    page
      .locator('p[role="alert"]')
      .filter({ hasText: "维度权重合计 105%" }),
  ).toBeVisible();
  await firstDimension.getByLabel("满分 / 权重 %").fill("25");
  await firstSub.getByLabel("分值").fill("1");
  await page.getByRole("button", { name: "保存当前模板" }).click();
  await expect(
    page.getByText("有小维度分值合计与维度分值不一致"),
  ).toBeVisible();
});
