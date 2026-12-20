import { acceptConfirmations } from "./confirmations";
import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

const initial = "E2eInitialAdmin1234!",
  adminPassword = "E2eChangedAdmin1234!",
  password = "a1!";
async function adminSession(page: Page) {
  const r = await page.request.post("/api/auth/login", {
    headers: { Origin: "http://127.0.0.1:5174" },
    data: { username: "e2e_admin", password: adminPassword },
  });
  if (r.status() === 401) {
    await page.request.post("/api/auth/login", {
      headers: { Origin: "http://127.0.0.1:5174" },
      data: { username: "e2e_admin", password: initial },
    });
    await page.request.put("/api/auth/password", {
      data: { old: initial, password: adminPassword },
      headers: { Origin: "http://127.0.0.1:5174" },
    });
    await page.request.post("/api/auth/login", {
      headers: { Origin: "http://127.0.0.1:5174" },
      data: { username: "e2e_admin", password: adminPassword },
    });
  } else expect(r.ok()).toBeTruthy();
}
async function researcher(page: Page) {
  await adminSession(page);
  const username = `e2e_${randomUUID().slice(0, 8)}`;
  const create = await page.request.post("/api/admin/users", {
    headers: { Origin: "http://127.0.0.1:5174" },
    data: {
      username,
      name: "浏览器合成教研员",
      role: "researcher",
      subjects: ["信息科技"],
      quota: 20,
      budget: 20,
      active: true,
      password,
    },
  });
  expect(create.ok()).toBeTruthy();
  await page.request.post("/api/auth/logout", {
    headers: { Origin: "http://127.0.0.1:5174" },
  });
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "进入工作台" }).click();
  await expect(
    page.getByRole("heading", { name: "设置您的新密码" }),
  ).toBeVisible();
  await page.getByLabel("原密码", { exact: true }).fill(password);
  await page.getByLabel("新密码", { exact: true }).fill("b2@");
  await page.getByRole("button", { name: "保存新密码" }).click();
  await expect(
    page.getByRole("heading", { name: "登录您的账号" }),
  ).toBeVisible();
  await page.getByLabel("账号", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill("b2@");
  await page.getByRole("button", { name: "进入工作台" }).click();
  await expect(page.getByRole("heading", { name: /您好/ })).toBeVisible();
}
// V1.1新建课堂先选“课堂内容主来源”，学校等字段收在可选项里，不再强制填写。
async function createLesson(page: Page, source = "现场录音") {
  await page.goto("/lessons?new=1");
  await page.getByRole("radio", { name: new RegExp(source) }).click();
  await page.getByLabel("授课教师 *", { exact: true }).fill("合成教师");
  await page.getByLabel("课题 *", { exact: true }).fill("浏览器合成测试课堂");
  await page.getByRole("button", { name: "创建并进入课堂" }).click();
  // 左侧列表可能有同名课堂，限定详情横幅避免严格模式冲突。
  await expect(
    page.locator(".lesson-banner h2").filter({ hasText: "浏览器合成测试课堂" }),
  ).toBeVisible();
  return page.url().split("/lessons/")[1].split("?")[0];
}
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
}

test("真实空状态、建课、上传校对、阻塞任务、刷新恢复、IMA不伪造", async ({
  page,
}, info) => {
  await researcher(page);
  await expect(page.getByText("从您的第一堂课开始")).toBeVisible();
  await noOverflow(page);
  await page.screenshot({
    path: `test-results/${info.project.name}-dashboard.png`,
    fullPage: true,
  });
  const lid = await createLesson(page, "上传已有逐字稿");
  // 授权已改为账号级一次性确认，界面不再逐课勾选；这里仍通过同源API记录合成授权。
  const consent = await page.request.post(`/api/lessons/${lid}/consent`, {
    headers: { Origin: "http://127.0.0.1:5174" },
    data: { approved: true, unitAuthorization: "合成测试授权", external: true },
  });
  expect(consent.ok()).toBeTruthy();
  await page.getByRole("tab", { name: "课堂实录" }).click();
  await page.getByLabel("上传资料").setInputFiles({
    name: "合成逐字稿.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "教师：请解释二进制编码的作用。学生：可以用0和1表示信息。这是合成测试材料。",
    ),
  });
  // 上传完成会自动切到评课页，回到资料页再核对文件列表。
  await page.getByRole("tab", { name: "课堂实录" }).click();
  await expect(page.getByText("合成逐字稿.txt", { exact: true })).toBeVisible();
  // 上传逐字稿后系统自动成为课堂正文，无需再手动点“用于逐字稿”。
  const uploaded = await (await page.request.get("/api/bootstrap")).json();
  expect(uploaded.lessons.find((l: any) => l.id === lid).transcript).toContain(
    "合成测试材料",
  );
  await page.getByRole("tab", { name: "课堂实录" }).click();
  await page.getByText("更多操作 · 修正逐字稿", { exact: true }).click();
  await expect(page.getByLabel("逐字稿正文")).toHaveValue(/合成测试材料/);
  await page
    .getByLabel("逐字稿正文")
    .fill(
      "教师：请解释二进制编码的作用。学生：可以用0和1表示信息。合成测试校对。",
    );
  await page.getByRole("button", { name: "保存校对" }).click();
  await expect(page.locator(".toast-stack .notice")).toContainText(
    "逐字稿已保存",
  );
  await page.getByRole("tab", { name: "AI评课" }).click();
  // 外部处理的账号级许可已在上面通过API记录；这里不再有逐次费用勾选。
  await acceptConfirmations(page);
  await page.getByRole("button", { name: "开始 AI 评课" }).click();
  await expect(page.getByText("等待外部接入", { exact: true })).toBeVisible();
  await expect(
    page.getByText("缺少模型配置或单位外传开关，未调用外部服务", {
      exact: true,
    }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("tab", { name: "AI评课" }).click();
  await expect(page.getByText("等待外部接入", { exact: true })).toBeVisible();
  await noOverflow(page);
  await page.screenshot({
    path: `test-results/${info.project.name}-classroom.png`,
    fullPage: true,
  });
  await page.goto("/ima");
  // 第三方扫码未获官方开放，界面只允许官方凭证连接，不得显示假绑定。
  await expect(
    page.getByRole("heading", { name: "IMA 个人知识库" }),
  ).toBeVisible();
  await expect(page.getByText("尚未连接个人 IMA")).toBeVisible();
  await expect(
    page.getByText("尚未绑定 · 当前没有读取或上传任何 IMA 资料"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "验证并连接" })).toBeDisabled();
  await noOverflow(page);
  await page.screenshot({
    path: `test-results/${info.project.name}-ima.png`,
    fullPage: true,
  });
  await page.goto("/growth");
  await page.getByRole("button", { name: /合成教师/ }).click();
  await expect(page.getByText("该教师尚无正式评课报告。")).toBeVisible();
  await noOverflow(page);
  await page.goto("/templates");
  await page.getByRole("button", { name: "新建模板" }).click();
  await page.getByLabel("模板名称").fill("合成个人评价标准");
  await page.getByRole("button", { name: "保存当前模板" }).click();
  await expect(
    page.getByRole("heading", { name: "合成个人评价标准" }),
  ).toBeVisible();
  await noOverflow(page);
  await page.goto("/admin");
  // 非管理员进入管理控制台会被路由守卫送回工作台，并给出提示。
  await expect(page.getByText("管理控制台仅管理员可用")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  const admin = await page.request.get("/api/admin/overview");
  expect(admin.status()).toBe(403);
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "我的设置" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /IMA 个人知识库/ }),
  ).toBeVisible();
  await noOverflow(page);
});

test("管理员统计、账号配置、异常审计与无自动删除", async ({ page }, info) => {
  await adminSession(page);
  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { name: "教研管理控制台" }),
  ).toBeVisible();
  await expect(page.getByText("API估算费用", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "课堂与 AI 评课总览" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "各学科教研员评课量" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "查看分析" }).first().click();
  await expect(page.getByRole("heading", { name: "维度表现" })).toBeVisible();
  await page.getByRole("button", { name: "关闭" }).click();
  await noOverflow(page);
  await page.screenshot({
    path: `test-results/${info.project.name}-admin.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "账号与额度" }).click();
  await page.getByRole("button", { name: "创建账号" }).click();
  await page
    .getByLabel("登录账号", { exact: true })
    .fill(`ui_${randomUUID().slice(0, 8)}`);
  const displayName = "UI账号测试" + randomUUID().slice(0, 6);
  await page.getByLabel("姓名", { exact: true }).fill(displayName);
  await page.getByLabel("任教学段").selectOption("小学");
  await page.getByLabel("初始密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "保存账号" }).click();
  await expect(page.getByText(displayName, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "审计日志", exact: true }).click();
  await expect(
    page.getByText("user.create", { exact: true }).first(),
  ).toBeVisible();
  await noOverflow(page);
  await page.getByRole("button", { name: "音频保留", exact: true }).click();
  await expect(
    page.getByText("没有满90天的原始录音，不执行删除。"),
  ).toBeVisible();
});

test("隔离合成报告的证据、修订审计、下载、IMA手动确认与成长口径", async ({
  page,
}, info) => {
  const login = await page.request.post("/api/auth/login", {
    headers: { Origin: "http://127.0.0.1:5174" },
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  expect(login.ok()).toBeTruthy();
  const data = await (await page.request.get("/api/bootstrap")).json();
  const lesson = data.lessons[0];
  const report = data.reports.find((r: any) => r.lessonId === lesson.id);
  await page.goto(`/lessons/${lesson.id}`);
  await expect(page.getByText("循证评价", { exact: true })).toBeVisible();
  await expect(page.getByText(/本报告为自动化测试合成夹具/)).toBeVisible();
  // 证据与时间码收在“更多”折叠区，展开后再核对引用按钮状态。
  await page.getByText("查看课堂证据、录音与参考来源", { exact: true }).click();
  await expect(
    page.getByRole("button", { name: /请解释编码的作用/ }).first(),
  ).toBeDisabled();
  await noOverflow(page);
  await page.screenshot({
    path: `test-results/${info.project.name}-report.png`,
    fullPage: true,
  });
  await page.getByText("事后修订与审计", { exact: true }).click();
  await page
    .getByLabel("综合评语", { exact: true })
    .fill("这是浏览器人工修订的合成报告评语，仅测试版本与审计逻辑。");
  await page.getByLabel("修改原因", { exact: true }).fill("浏览器合成校对");
  await page.getByRole("button", { name: "保存修订" }).click();
  await expect(page.getByRole("status")).toContainText("修订已保存");
  await page.getByRole("button", { name: "读取修改历史" }).click();
  await expect(page.getByText(/浏览器合成校对/).first()).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "下载报告", exact: true }).click();
  expect((await download).suggestedFilename()).toContain("评课报告");
  await page.getByRole("button", { name: "保存到 IMA", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "保存到IMA确认" }),
  ).toBeVisible();
  await expect(
    page.getByText("第三方授权阻塞，尚未上传", { exact: true }),
  ).toBeDisabled();
  const bootstrap = await (await page.request.get("/api/bootstrap")).json();
  expect(bootstrap.syncs).toHaveLength(0);
  await page.getByRole("button", { name: "关闭同步确认" }).click();
  await page.goto("/growth");
  await page.getByRole("button", { name: /合成成长教师/ }).click();
  await expect(
    page.getByRole("img", { name: "同口径课堂评价趋势" }),
  ).toBeVisible();
  await noOverflow(page);
  await page.screenshot({
    path: `test-results/${info.project.name}-growth.png`,
    fullPage: true,
  });
  const history = await (
    await page.request.get(`/api/revisions/${report.id}`)
  ).json();
  expect(history.some((r: any) => r.reason === "浏览器合成校对")).toBeTruthy();
});

test("IndexedDB分片断网恢复与本机模拟麦克风录音", async ({
  page,
  context,
  browserName,
}, info) => {
  test.skip(browserName !== "chromium", "WebKit无本机模拟麦克风，真机另验收");
  await context.grantPermissions(["microphone"]);
  await researcher(page);
  await createLesson(page, "现场录音");
  await page.getByRole("button", { name: "开始录音", exact: true }).click();
  await expect(page.getByText("正在录音", { exact: true })).toBeVisible();
  await expect
    .poll(async () => await page.locator(".record-status").innerText(), {
      timeout: 15000,
    })
    .toMatch(/本地已保存\s*[1-9]/);
  await page.getByRole("tab", { name: "课堂实录" }).click();
  await page.getByRole("tab", { name: "课堂实录" }).click();
  await expect(page.getByText("正在录音", { exact: true })).toBeVisible();
  // 用请求中断模拟断网，比 setOffline 更快让上传失败，避免长时间挂起等待。
  await page.route("**/api/lessons/**", (route) =>
    route.abort("internetdisconnected"),
  );
  await page.getByRole("button", { name: "结束并保存" }).click();
  await expect(page.getByText(/上传未完成/)).toBeVisible({ timeout: 20000 });
  await page.unroute("**/api/lessons/**");
  await page.reload();
  await page.getByRole("tab", { name: "课堂实录" }).click();
  await expect(page.getByText("等待继续上传")).toBeVisible();
  await page.getByRole("button", { name: "继续上传" }).click();
  await expect(
    page.locator(".recovery-list").getByText("已保存到服务器", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "试听", exact: true }).click();
  await expect(page.locator("audio").first()).toBeVisible();
  await noOverflow(page);
  await page.screenshot({
    path: `test-results/${info.project.name}-recording.png`,
    fullPage: true,
  });
  await page.getByRole("tab", { name: "课堂实录" }).click();
  await expect(page.getByText(/课堂录音-/).first()).toBeVisible();
});
