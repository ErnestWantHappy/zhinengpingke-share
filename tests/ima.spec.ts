import { acceptConfirmations } from "./confirmations";
import { test, expect } from "@playwright/test";

test("教研资源从IMA导入：无需课堂、目录多选、分类校验、失败重试与资源回访（合成接口）", async ({ page }, info) => {
  const login = await page.request.post("/api/auth/login", {
    headers: { Origin: "http://127.0.0.1:5174" },
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  expect(login.ok()).toBeTruthy();
  const saved: any[] = [];
  await page.route("**/api/bootstrap", async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.capabilities.ima = true;
    data.lessons = [];
    data.files = saved;
    await route.fulfill({ json: data });
  });
  await page.route("**/api/ima/libraries", route => route.fulfill({ json: [{ id: "resource-library", name: "参考知识库" }] }));
  await page.route("**/api/ima/files?*", route => route.fulfill({ json:
    new URL(route.request().url()).searchParams.get("folderId") === "folder"
      ? [{ id: "one", name: "教材甲.txt", nodeType: "file", folderId: "folder" }, { id: "two", name: "教材乙.txt", nodeType: "file", folderId: "folder" }]
      : [{ id: "folder", name: "参考资料目录", nodeType: "folder", folderId: "" }],
  }));
  let retry = false;
  const imports: any[] = [];
  await page.route("**/api/ima/import", async route => {
    const body = route.request().postDataJSON();
    imports.push(body);
    if (body.remoteId === "two" && !retry) {
      await route.fulfill({ status: 502, json: { message: "读取失败，请重试" } });
      return;
    }
    const name = body.remoteId === "one" ? "教材甲.txt" : "教材乙.txt";
    const user = await (await page.request.get("/api/auth/me")).json();
    saved.push({ id: body.remoteId, owner: user.id, lessonId: null, kind: "reference", name, title: name, created: new Date().toISOString(), size: 100, visibility: "private", extracted: "合成参考资料正文", ...body.metadata });
    await route.fulfill({ json: { id: body.remoteId, name } });
  });
  await page.goto("/resources");
  await page.getByRole("link", { name: "从 IMA 导入", exact: true }).click();
  await expect(page.getByRole("heading", { name: "从 IMA 导入教研参考资料" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "导入到课堂", exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "学科", exact: true })).toHaveValue("信息科技");
  await expect(page.getByRole("combobox", { name: "资料分类", exact: true }).getByRole("option", { name: "课程标准" })).toHaveCount(0);
  await page.getByRole("button", { name: "展开文件夹 参考资料目录", exact: true }).click();
  await page.getByRole("button", { name: "全选可见文件" }).click();
  await page.getByRole("combobox", { name: "资料分类", exact: true }).selectOption("textbook");
  const save = page.getByRole("button", { name: "保存 2 份资料到参考资源库", exact: true });
  await expect(save).toBeDisabled();
  await page.getByRole("combobox", { name: "学段", exact: true }).selectOption("初中");
  await page.getByRole("combobox", { name: "适用年级", exact: true }).selectOption("七年级");
  await page.getByRole("textbox", { name: "版本 / 版次", exact: true }).fill("测试版");
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "教材甲.txt：已保存到参考资源库（仅本人可见）" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "教材乙.txt：读取失败，请重试" })).toBeVisible();
  retry = true;
  await page.getByRole("button", { name: "保存 1 份资料到参考资源库", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "教材乙.txt：已保存到参考资源库（仅本人可见）" })).toBeVisible();
  expect(imports.map(body => body.remoteId)).toEqual(["one", "two", "two"]);
  expect(imports.every(body => body.target === "resources" && !body.lessonId && body.folderId === "folder" && body.metadata.category === "textbook")).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ path: `docs/evidence/ima-resource-import-${info.project.name}.png`, fullPage: true });
  await page.getByRole("link", { name: "查看参考资源库", exact: true }).click();
  await page.reload();
  await expect(page.getByText("教材甲.txt", { exact: true })).toBeVisible();
  await expect(page.getByText("教材乙.txt", { exact: true })).toBeVisible();
  await expect(page.getByText("私人资料", { exact: true })).toHaveCount(2);
});

test("IMA文件夹逐级展开、多选保留、加载重试与选择性导入（合成接口）", async ({ page }, info) => {
  const login = await page.request.post("/api/auth/login", {
    headers: { Origin: "http://127.0.0.1:5174" },
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  expect(login.ok()).toBeTruthy();
  const created = await page.request.post("/api/lessons", {
    headers: { Origin: "http://127.0.0.1:5174" },
    data: { teacher: "合成教师", subject: "信息科技", title: "文件夹多选验收", date: "2026-10-20" },
  });
  expect(created.ok()).toBeTruthy();
  const lesson = await created.json();
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.capabilities.ima = true;
    await route.fulfill({ json: data });
  });
  await page.route("**/api/ima/libraries", (route) => route.fulfill({ json: [{ id: "library", name: "合成知识库" }, { id: "second", name: "另一个知识库" }] }));
  let attempts = 0;
  const requests: string[] = [];
  await page.route("**/api/ima/files?*", async (route) => {
    const url = new URL(route.request().url());
    const folder = url.searchParams.get("folderId") || "";
    requests.push(folder);
    if (folder === "nested" && ++attempts === 1) {
      await route.fulfill({ status: 502, json: { message: "合成网络故障" } });
      return;
    }
    const entries: Record<string, unknown[]> = {
      "": [{ id: "teaching", name: "省优课资料", nodeType: "folder", folderId: "" }, { id: "root-file", name: "根目录说明.txt", nodeType: "file", folderId: "" }],
      teaching: [{ id: "one", name: "需要的教案.txt", nodeType: "file", folderId: "teaching" }, { id: "two", name: "暂不需要的教材.txt", nodeType: "file", folderId: "teaching" }, { id: "nested", name: "子文件夹", nodeType: "folder", folderId: "teaching" }, { id: "empty", name: "空文件夹", nodeType: "folder", folderId: "teaching" }],
      nested: [{ id: "three", name: "补充参考.txt", nodeType: "file", folderId: "nested" }], empty: [],
    };
    await route.fulfill({ json: entries[folder] || [] });
  });
  const imported: any[] = [];
  let failThree = true;
  await page.route("**/api/ima/import", async (route) => {
    const body = route.request().postDataJSON();
    imported.push(body);
    await route.fulfill(body.remoteId === "three" && failThree
      ? { status: 422, json: { message: "合成解析失败" } } : { json: { id: "saved" } });
  });
  await page.goto(`/ima?lessonId=${lesson.id}&purpose=reference`);
  await expect(page.getByRole("combobox", { name: "导入到课堂", exact: true }).locator("option:checked")).toHaveText("合成教师 · 2026-10-20 · 文件夹多选验收");
  await expect(page.getByRole("button", { name: "展开文件夹 省优课资料", exact: true })).toBeVisible();
  expect(requests).toEqual([""]);
  await expect(page.getByRole("checkbox", { name: "选择 省优课资料", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "展开文件夹 省优课资料", exact: true }).click();
  await page.getByRole("checkbox", { name: "选择 需要的教案.txt", exact: true }).check();
  await page.getByRole("button", { name: "展开文件夹 子文件夹", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("合成网络故障");
  await page.getByRole("button", { name: "重试加载 子文件夹" }).click();
  await page.getByRole("checkbox", { name: "选择 补充参考.txt", exact: true }).check();
  await page.getByRole("button", { name: "展开文件夹 空文件夹", exact: true }).click();
  await expect(page.getByText("此文件夹暂无资料。")).toBeVisible();
  await page.getByRole("button", { name: "收起文件夹 省优课资料", exact: true }).click();
  await expect(page.getByRole("button", { name: "保存 2 份资料到课堂" })).toBeEnabled();
  await page.getByRole("button", { name: "全选可见文件" }).click();
  await expect(page.getByRole("button", { name: "保存 3 份资料到课堂" })).toBeEnabled();
  await page.getByRole("checkbox", { name: "选择 根目录说明.txt", exact: true }).uncheck();
  await page.getByRole("button", { name: "展开文件夹 省优课资料", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "选择 需要的教案.txt", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "选择 暂不需要的教材.txt", exact: true })).not.toBeChecked();
  await page.getByLabel("检索IMA资料").fill("补充");
  await expect(page.getByRole("checkbox", { name: "选择 需要的教案.txt", exact: true })).toHaveCount(0);
  await page.getByLabel("检索IMA资料").fill("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ path: `docs/evidence/ima-folders-${info.project.name}.png`, fullPage: true });
  await page.getByRole("button", { name: "保存 2 份资料到课堂" }).click();
  await expect(page.getByText("需要的教案.txt：已保存到课堂")).toBeVisible();
  await expect(page.getByText("补充参考.txt：合成解析失败")).toBeVisible();
  expect(imported.map((body) => [body.remoteId, body.folderId, body.purpose])).toEqual([["one", "teaching", "reference"], ["three", "nested", "reference"]]);
  failThree = false;
  await page.getByRole("button", { name: "保存 1 份资料到课堂" }).click();
  await expect(page.getByText("补充参考.txt：已保存到课堂")).toBeVisible();
  await page.getByRole("checkbox", { name: "选择 暂不需要的教材.txt", exact: true }).check();
  await page.getByRole("combobox", { name: "本人知识库", exact: true }).selectOption("second");
  await expect(page.getByRole("button", { name: "保存 0 份资料到课堂" })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "选择 暂不需要的教材.txt", exact: true })).toHaveCount(0);
});

test("IMA已连接凭证状态、刷新保留、主动更换与断开（合成接口）", async ({ page }, info) => {
  const login = await page.request.post("/api/auth/login", {
    headers: { Origin: "http://127.0.0.1:5174" },
    data: { username: "fixture_researcher", password: "FixtureReport1234" },
  });
  expect(login.ok()).toBeTruthy();
  let connected = true;
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.capabilities.ima = connected;
    await route.fulfill({ json: data });
  });
  await page.route("**/api/ima/libraries", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/ima/credentials", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ clientId: "SYNTHETIC_CLIENT", apiKey: "SYNTHETIC_KEY", confirmed: true });
    connected = true;
    await route.fulfill({ json: { connected: true, configured: true } });
  });
  await page.route("**/api/ima/authorization", async (route) => {
    connected = false;
    await route.fulfill({ json: {} });
  });
  await page.goto("/ima");
  await expect(page.getByText("凭证已添加 · 已验证连接")).toBeVisible();
  await expect(page.getByLabel("API Key", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("凭证已添加 · 已验证连接")).toBeVisible();
  await page.getByRole("button", { name: "更换凭证", exact: true }).click();
  await page.getByLabel("API Key", { exact: true }).fill("CANCELLED_SYNTHETIC_KEY");
  await page.getByRole("button", { name: "取消更换" }).click();
  await page.getByRole("button", { name: "更换凭证", exact: true }).click();
  await expect(page.getByLabel("API Key", { exact: true })).toHaveValue("");
  await page.getByLabel("Client ID", { exact: true }).fill("SYNTHETIC_CLIENT");
  await page.getByLabel("API Key", { exact: true }).fill("SYNTHETIC_KEY");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "验证并连接" }).click();
  await expect(page.getByText("凭证已添加 · 已验证连接")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ path: `docs/evidence/ima-credentials-${info.project.name}.png`, fullPage: true });
  await acceptConfirmations(page);
  await page.getByRole("button", { name: "断开本系统连接" }).click();
  await expect(page.getByLabel("API Key", { exact: true })).toHaveValue("");
  await expect(page.getByRole("heading", { name: "尚未连接个人 IMA" })).toBeVisible();
});
