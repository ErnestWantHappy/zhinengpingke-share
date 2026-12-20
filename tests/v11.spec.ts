import { acceptConfirmations } from "./confirmations";
import { test, expect, type Page } from '@playwright/test';
const origin = { Origin: 'http://127.0.0.1:5174' };
async function login(page: Page) {
  const response = await page.request.post('/api/auth/login', { headers: origin, data: { username: 'fixture_researcher', password: 'FixtureReport1234' } });
  expect(response.ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /您好/ })).toBeVisible();
}
async function create(page: Page, source: string) {
  await page.goto('/lessons?new=1');
  await page.getByRole('radio', { name: new RegExp(source) }).click();
  await page.getByLabel('授课教师 *', { exact: true }).fill('V1.1合成测试教师');
  await page.getByLabel('课题 *', { exact: true }).fill(`V1.1合成${source}`);
  await page.getByRole('button', { name: '创建并进入课堂' }).click();
  // 左侧列表与详情横幅可能是同名标题，限定在详情横幅内避免严格模式冲突。
  await expect(page.locator('.lesson-banner h2').filter({ hasText: `V1.1合成${source}` })).toBeVisible();
  return page.url().split('/lessons/')[1].split('?')[0];
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
}
test('三选一逐字稿直接就绪、ASR零新增、真实失败不产假报告、视口提示', async ({ page }, info) => {
  await login(page);
  const before = await (await page.request.get('/api/bootstrap')).json();
  const lid = await create(page, '上传已有逐字稿');
  await page.getByLabel('上传资料').setInputFiles({ name: '合成逐字稿.txt', mimeType: 'text/plain', buffer: Buffer.from('教师：请解释编码的作用。学生：编码能用符号表示信息。教师：请比较两种表达方式。这是V1.1隔离合成测试。') });
  await expect(page.getByRole('button', { name: '前往AI评课', exact: true })).toBeEnabled();
  const after = await (await page.request.get('/api/bootstrap')).json();
  expect(after.lessons.find((l: any) => l.id === lid).transcript).toContain('V1.1隔离');
  expect(after.tasks.filter((t: any) => t.kind === 'asr').length).toBe(before.tasks.filter((t: any) => t.kind === 'asr').length);
  await acceptConfirmations(page);
  await page.getByRole('button', { name: '前往AI评课', exact: true }).click();
  await page.getByRole('button', { name: '开始 AI 评课', exact: true }).click();
  await expect(page.getByText('等待外部接入', { exact: true })).toBeVisible();
  const result = await (await page.request.get('/api/bootstrap')).json();
  expect(result.reports.filter((r: any) => r.lessonId === lid)).toHaveLength(0);
  await page.getByRole('tab', { name: '课堂实录', exact: true }).click();
  await page.getByText('更多操作 · 修正逐字稿', { exact: true }).click();
  await page.getByLabel('逐字稿正文').fill('教师：请解释编码的作用。学生：编码能用符号表示信息。合成修正，不是真实课堂。');
  await page.getByRole('button', { name: '保存校对', exact: true }).click();
  const toast = page.locator('.toast-stack .notice');
  await expect(toast).toBeVisible();
  const box = await toast.boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThan(page.viewportSize()!.height);
  await expect(toast).toBeHidden({ timeout: 5000 });
  await noOverflow(page);
  await page.screenshot({ path: `docs/evidence/v1.1-${info.project.name}-transcript.png`, fullPage: true });
});
test('独立资源入口、共享撤销、我的设置入口及历史报告布局', async ({ page }, info) => {
  await login(page);
  await page.goto('/resources');
  await page.getByRole('button', { name: '上传优质教研资源' }).click();
  await page.getByLabel('课题 / 名称').fill('V1.1合成参考');
  await page.getByLabel('资料来源').selectOption('校本教研');
  await page.getByLabel('选择文档').setInputFiles({ name: 'V11参考.txt', mimeType: 'text/plain', buffer: Buffer.from('这是一份合成教学参考资料。教学目标是通过比较编码理解信息表达。' + Date.now()) });
  await page.getByRole('button', { name: '上传并共享给同学科' }).click();
  await expect(page.getByRole('region', { name: '资源上传与分类' }).getByRole('status')).toContainText('资料已保存');
  const row = page.locator('.file-row').filter({ hasText: 'V1.1合成参考' }).first();
  await expect(row).toBeVisible();
  await acceptConfirmations(page);
  await expect(row.getByRole('button', { name: '取消共享' })).toBeVisible();
  await row.getByRole('button', { name: '取消共享' }).click();
  await expect(row.getByRole('button', { name: '共享给同学科' })).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: `docs/evidence/v1.1-${info.project.name}-resources.png`, fullPage: true });
  await page.goto('/account');
  await expect(page.getByRole('link', { name: /IMA/ }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /AI.*服务/ })).toBeVisible();
  await noOverflow(page);
  await page.goto('/lessons');
  await page.getByRole('link').filter({ hasText: '合成报告课堂1' }).click();
  await expect(page.getByRole('heading', { name: 'AI 评课总览' })).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: `docs/evidence/v1.1-${info.project.name}-report.png`, fullPage: true });
});
test('录音来源亮屏采集保存并自动准备、上传录音路径不要求现场录音', async ({ page }, info) => {
  test.skip(info.project.name === 'webkit-mobile', 'WebKit无模拟麦克风，不代替iPhone真机录音');
  await login(page);
  const lid = await create(page, '现场录音');
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await expect(page.getByText('正在录音', { exact: true })).toBeVisible();
  await expect(page.locator('.record-status')).toContainText('本地已保存');
  await expect(page.locator('.record-status')).toContainText('服务器已收到');
  await expect.poll(async () => page.locator('.record-status').innerText(), { timeout: 15000 }).toMatch(/本地已保存\s*[1-9]/);
  await page.getByRole('button', { name: '结束并保存' }).click();
  await expect.poll(async () => {
    const data = await (await page.request.get('/api/bootstrap')).json();
    return data.files.filter((f: any) => f.lessonId === lid && f.kind === 'audio').length;
  }).toBeGreaterThan(0);
  await noOverflow(page);
  await page.screenshot({ path: `docs/evidence/v1.1-${info.project.name}-recording.png`, fullPage: true });
  const audioLid = await create(page, '上传已有录音');
  const wav = Buffer.alloc(44 + 3200); wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(3200, 40);
  await acceptConfirmations(page);
  await page.getByLabel('上传资料').setInputFiles({ name: '合成音频.wav', mimeType: 'audio/wav', buffer: wav });
  await expect.poll(async () => {
    const data = await (await page.request.get('/api/bootstrap')).json();
    return data.tasks.filter((t: any) => t.lessonId === audioLid && t.kind === 'asr').length;
  }).toBe(1);
  await expect(page.getByRole('button', { name: '开始录音', exact: true })).toBeHidden();
});
