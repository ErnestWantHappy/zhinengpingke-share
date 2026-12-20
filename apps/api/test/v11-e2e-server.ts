import { resolve } from "node:path";
import { createApp } from "../dist/app.js";
import { row, hashPassword, id } from "../dist/domain.js";

// 仅供隔离E2E进程启动：生产start脚本和dist不包含测试夹具注入入口。
if (
  process.env.PORT !== "3101" ||
  !process.env.DATA_DIR?.replaceAll("\\", "/").endsWith("/.data/v11-e2e")
)
  throw new Error("测试服务器必须使用独立3101端口和.data/v11-e2e目录");
const { app, service } = await createApp();
await service.store.write((s) => {
  // 固定隔离测试管理员口令，确保历史测试库也可重复回归；不触及业务库。
  const admin = s.users.find((u) => u.username === "e2e_admin");
  if (admin) {
    admin.passwordHash = hashPassword("E2eInitialAdmin1234!");
    admin.mustChange = false;
  }
  const existing = s.users.find((u) => u.username === "fixture_researcher");
  if (existing) {
    for (const r of s.reports.filter((r) => r.owner === existing.id))
      r.evaluation.disclaimer = r.originalAi.disclaimer;
    return;
  }
  const user = row("system", {
    username: "fixture_researcher",
    name: "合成报告界面测试",
    role: "researcher",
    subjects: ["信息科技"],
    quota: 10,
    budget: 10,
    active: true,
    mustChange: false,
    used: 2,
    passwordHash: hashPassword("FixtureReport1234"),
  });
  s.users.push(user);
  const teacher = row(user.id, {
    name: "合成成长教师",
    school: "自动化测试学校",
    key: "合成成长教师|自动化测试学校",
  });
  s.teachers.push(teacher);
  const template = s.templates[0];
  const transcript =
    "教师：请解释编码的作用。学生：编码能用符号表示信息。教师：请比较两种表达方式。";
  for (let i = 0; i < 2; i++) {
    const lesson = row(user.id, {
      teacherId: teacher.id,
      teacher: teacher.name,
      school: teacher.school,
      subject: "信息科技",
      title: `合成报告课堂${i + 1}（仅自动化测试）`,
      grade: "三年级",
      className: "1班",
      date: `2026-10-${12 + i}`,
      version: 1,
      transcript,
      segments: [
        { start: 0, end: 5, text: "教师：请解释编码的作用。" },
        { start: 5, end: 10, text: "学生：编码能用符号表示信息。" },
        { start: 10, end: 15, text: "教师：请比较两种表达方式。" },
      ],
      timingSource: "manual",
      consent: true,
      externalConsent: true,
      unitAuthorization: "合成测试授权",
      suggestions: {},
    });
    s.lessons.push(lesson);
    const evaluation = {
      summary:
        "这是隔离自动化测试库中的合成评语，仅用于验证报告界面、证据链和导出，不是真实AI评课。",
      dimensions: template.dimensions.map((d: any) => ({
        key: d.key,
        score: 3.5 + i * 0.5,
        reason: "合成测试：依据课堂原文引用验证界面交互，不用于实际教学评价。",
        evidence: [{ quote: "请解释编码的作用", segment: 0 }],
      })),
      highlights: ["合成测试亮点：引用了逐字稿原文。"],
      issues: ["合成测试问题：不代表真实教师表现。"],
      suggestions: ["合成测试建议：下次课堂记录学生解释并核对评价标准。"],
      total: 3.5 + i * 0.5,
      unit: "/5",
      disclaimer:
        "AI自动生成，供教研参考；不等同人事考核结论。本报告为自动化测试合成夹具。",
      timingAvailable: true,
    };
    s.reports.push(
      row(user.id, {
        lessonId: lesson.id,
        teacherId: teacher.id,
        taskId: id(),
        title: lesson.title,
        subject: lesson.subject,
        date: lesson.date,
        template: structuredClone(template),
        transcriptVersion: 1,
        sourceSnapshot: structuredClone(lesson),
        evaluation,
        originalAi: structuredClone(evaluation),
        version: 1,
        automatic: true,
      }),
    );
  }
});
await app.listen(3101, "127.0.0.1");
console.log(
  `隔离E2E服务器：${resolve(service.store.dir)}；合成夹具仅用于测试。`,
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    void (async () => {
      await service.waitIdle();
      await app.close();
      await service.store.close();
      process.exit(0);
    })();
  });

