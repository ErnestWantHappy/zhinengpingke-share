import { resolve } from "node:path";
import { createApp } from "../dist/app.js";
import { row, hashPassword, id } from "../dist/domain.js";

// 仅供隔离E2E进程启动：生产start脚本和dist不包含测试夹具注入入口。
if (
  process.env.PORT !== "3101" ||
  !process.env.DATA_DIR?.replaceAll("\\", "/").endsWith("/.data/e2e")
)
  throw new Error("测试服务器必须使用独立3101端口和.data/e2e目录");
const { app, service } = await createApp();
await service.store.write((s) => {
  // 固定隔离测试管理员口令，确保历史测试库也可重复回归；不触及业务库。
  const admin = s.users.find((u) => u.username === "e2e_admin");
  if (admin) {
    admin.passwordHash = hashPassword("E2eInitialAdmin1234!");
    admin.mustChange = true;
  }
  // 小维度报告使用独立账号和模板，避免影响现有界面回归所依赖的默认模板。
  if (!s.users.some((u) => u.username === "fixture_subdimensions")) {
    const subUser = row("system", {
      username: "fixture_subdimensions",
      name: "合成小维度测试",
      role: "researcher",
      subjects: ["信息科技"],
      quota: 10,
      budget: 10,
      active: true,
      mustChange: false,
      used: 0,
      passwordHash: hashPassword("FixtureSub1234!"),
    });
    s.users.push(subUser);
    const subTeacher = row(subUser.id, {
      name: "小维度合成教师",
      school: "自动化测试学校",
      key: "小维度合成教师|自动化测试学校",
    });
    s.teachers.push(subTeacher);
    const subTemplate = row(subUser.id, {
      name: "小维度合成模板",
      subject: "信息科技",
      visibility: "private",
      standard:
        "A. 问题设计（50 分）\nA1 核心问题（30 分）\nA2 问题链（20 分）",
      dimensions: [
        {
          key: "goal",
          label: "问题设计",
          weight: 50,
          core: true,
          subdimensions: [
            { key: "A1", label: "核心问题", weight: 30 },
            { key: "A2", label: "问题链", weight: 20 },
          ],
        },
        {
          key: "learning",
          label: "学习参与",
          weight: 30,
          core: true,
          subdimensions: [],
        },
        {
          key: "assessment",
          label: "评价设计",
          weight: 20,
          core: true,
          subdimensions: [],
        },
      ],
      version: 1,
      family: id(),
      unit: "/100",
    });
    s.templates.push(subTemplate);
    const subTranscript =
      "教师：请解释编码的作用。学生：编码能用符号表示信息。教师：请比较两种表达方式。";
    const subLesson = row(subUser.id, {
      teacherId: subTeacher.id,
      teacher: subTeacher.name,
      school: subTeacher.school,
      subject: "信息科技",
      title: "小维度合成课堂（仅自动化测试）",
      grade: "三年级",
      className: "1班",
      date: "2026-11-03",
      version: 1,
      transcript: subTranscript,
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
    s.lessons.push(subLesson);
    const subEvaluation = {
      summary:
        "这是隔离自动化测试库中的小维度合成评语，仅用于验证小项分数、理由和证据展示。",
      oralReview:
        "合成交流稿：本课让学生解释编码并比较表达方式，下一步可以追问两种方式各自的适用条件。",
      dimensions: [
        {
          key: "goal",
          score: 3.6,
          reason: "核心问题明确，学生需要解释编码并比较两种表达方式。",
          evidence: [],
          subdimensions: [
            {
              key: "A1",
              score: 4,
              reason: "学生被要求解释编码，说明核心问题明确；但追问的开放性还可以加强。",
              evidence: [{ quote: "请解释编码的作用", segment: 0 }],
              weightedScore: 24,
              evidenceStatus: "verified",
            },
            {
              key: "A2",
              score: 3,
              reason: "课堂安排了两种表达方式比较，问题链基本成立，但缺少迁移环节。",
              evidence: [{ quote: "请比较两种表达方式", segment: 2 }],
              weightedScore: 12,
              evidenceStatus: "verified",
            },
          ],
          weightedScore: 36,
          evidenceStatus: "insufficient",
        },
        {
          key: "learning",
          score: 4,
          reason: "学生有表达机会，参与方式以回答为主。",
          evidence: [{ quote: "编码能用符号表示信息", segment: 1 }],
          subdimensions: [],
          weightedScore: 24,
          evidenceStatus: "verified",
        },
        {
          key: "assessment",
          score: 5,
          reason: "课堂用比较任务检验理解，评价指向明确。",
          evidence: [{ quote: "请比较两种表达方式", segment: 2 }],
          subdimensions: [],
          weightedScore: 20,
          evidenceStatus: "verified",
        },
      ],
      highlights: [
        {
          text: "核心问题明确，学生需要解释编码。",
          dimensionKey: "goal",
          evidence: [{ quote: "请解释编码的作用", segment: 0 }],
          evidenceStatus: "verified",
        },
      ],
      issues: [
        {
          text: "问题链还缺少一个真实情境的迁移任务。",
          dimensionKey: "goal",
          evidence: [{ quote: "请比较两种表达方式", segment: 2 }],
          evidenceStatus: "verified",
        },
      ],
      suggestions: ["下次可以追问两种表达方式分别适合什么情况。"],
      total: 80,
      unit: "/100",
      disclaimer: "AI自动生成，供教研参考；不等同人事考核结论",
      timingAvailable: true,
    };
    s.reports.push(
      row(subUser.id, {
        lessonId: subLesson.id,
        teacherId: subTeacher.id,
        taskId: id(),
        title: subLesson.title,
        subject: subLesson.subject,
        date: subLesson.date,
        template: structuredClone(subTemplate),
        transcriptVersion: 1,
        sourceSnapshot: structuredClone(subLesson),
        evaluation: structuredClone(subEvaluation),
        originalAi: structuredClone(subEvaluation),
        version: 1,
        automatic: true,
        model: "synthetic-e2e",
        provider: "fixture",
        promptVersion: "evidence-v6-subdimensions",
      }),
    );
  }
  // 固定口令的独立管理员，避免其他回归改密后影响全区档案用例。
  if (!s.users.some((u) => u.username === "fixture_admin")) {
    s.users.push(
      row("system", {
        username: "fixture_admin",
        name: "合成管理员",
        role: "admin",
        subjects: ["信息科技"],
        quota: 10,
        budget: 10,
        active: true,
        mustChange: false,
        used: 0,
        passwordHash: hashPassword("FixtureAdmin1234!"),
      }),
    );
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
