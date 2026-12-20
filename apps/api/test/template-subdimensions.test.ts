import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSubdimensions } from "../dist/template-subdimensions.js";
import { validateSubdimensionWeights } from "../dist/domain.js";

// 与生产“课堂评价”模板同结构：A–F 六个维度、19 个小项、合计 100 分。
const dimensions = [
  { key: "goal", label: "问题设计·好课是问出来的", weight: 25, core: true },
  { key: "learning", label: "课堂结构·学为中心的骨架", weight: 10, core: true },
  { key: "assessment", label: "课堂行为·学为中心的脉搏", weight: 15, core: true },
  { key: "custom_3", label: "教学策略·突出重点突破难点", weight: 20, core: false },
  { key: "custom_4", label: "学习成效·一率三度", weight: 20, core: false },
  { key: "custom_5", label: "教学评一致性", weight: 10, core: false },
];
const standard = `
二、评价标准量表

A. 问题设计·好课是问出来的（25 分）

A1 核心问题劣构化（8 分）
评价要点：以真实情境、角色代入和多元制约设计主问题。
A2 问题链与思维支架（7 分）
评价要点：情境导入、核心探究、质疑反思、迁移创造。
A3 人机协同问题形态（5 分）
评价要点：基础问题交给 AI，课堂聚焦高阶核心问题。
A4 等待时间与容错（5 分）
评价要点：给足等待时间，允许沉默和试错。

B. 课堂结构·学为中心的骨架（10 分）

B1 要素结构清晰（5 分）
评价要点：教学主体、内容深度和容量适配学情。
B2 组织结构合理（5 分）
评价要点：空间、时间和学习形式组织得当。

C. 课堂行为·学为中心的脉搏（15 分）

C1 学生主体时长（5 分）
评价要点：学生发言、研讨、练习主导课堂。
C2 学习方式层次（ICAP）（5 分）
评价要点：达到建构和交互层次，而非被动听记。
C3 深度互动（5 分）
评价要点：多轮建设性对话、生生观点反驳与补充。

D. 教学策略·突出重点突破难点（20 分）

D1 授导互动突出重点（5 分）
评价要点：讲解条理分明、重难点突出。
D2 重难点突破（5 分）
评价要点：针对重点难点设计活动、对比或脚手架。
D3 思维激发（5 分）
评价要点：情境真实、指向高阶、问题成链。
D4 技术融合适切（5 分）
评价要点：技术选择确为所需，用在关键点。

E. 学习成效·一率三度（20 分）

用深度学习与浅层学习产出对比表反向验证。

E1 知能达成度（5 分）：能调用吗？用对了吗？用好了吗？
E2 过程参与度（5 分）：学生主体吗？身体融入吗？技术服务于学习吗？
E3 心智生长度（5 分）：有兴趣吗？有思维品质吗？敢发问吗？
E4 素养覆盖率（5 分）：对标信息意识、计算思维、数字化学习与创新、信息社会责任。

F. 教学评一致性（10 分）

F1 目标—活动—评价对齐（5 分）
评价要点：教学目标、教学活动和评价任务三者一致。
F2 评价反馈指向改进（5 分）
评价要点：反馈具体精准、时机及时。

三、信息科技学科特色要点（贯穿各维度）

劣构问题优先：良构问题可交给 AI。
人机协同分工：AI 做检索、计算、初稿，教师做价值引领。
`;

test("识别生产模板的 6 个维度、19 个小项和 100 分结构", () => {
  const parsed = parseSubdimensions(standard, dimensions);
  assert.equal(parsed.summary.dimensions, 6);
  assert.equal(parsed.summary.subdimensions, 19);
  assert.equal(parsed.summary.points, 100);
  assert.deepEqual(
    parsed.dimensions.map((d: any) =>
      d.subdimensions.reduce((n: number, s: any) => n + s.weight, 0),
    ),
    [25, 10, 15, 20, 20, 10],
  );
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.dimensions[0].subdimensions[0].key, "A1");
  assert.equal(parsed.dimensions[0].subdimensions[0].label, "核心问题劣构化");
  assert.equal(parsed.dimensions[4].subdimensions[0].key, "E1");
  assert.equal(parsed.dimensions[5].subdimensions[1].key, "F2");
});

test("没有维度标题时按 A1/B1 首字母分组，仍能识别", () => {
  const parsed = parseSubdimensions(
    "A1 核心问题（8 分）\nA2 问题链（7 分）",
    dimensions,
  );
  assert.equal(parsed.dimensions[0].subdimensions.length, 2);
  assert.match(parsed.warnings.join(""), /分值合计 15，与维度分值 25 不一致/);
});

test("重复小项编码和缺失小项都会给出警告，不静默覆盖", () => {
  const duplicated = `${standard}\nA1 重复项（8 分）`;
  const duplicate = parseSubdimensions(duplicated, dimensions);
  assert.match(duplicate.warnings.join(""), /A1 重复/);

  const missing = standard.replace("A4 等待时间与容错（5 分）", "");
  const missingParsed = parseSubdimensions(missing, dimensions);
  assert.match(
    missingParsed.warnings.join(""),
    /小维度分值合计 20，与维度分值 25 不一致/,
  );
});

test("保存时对分值不一致抛出带维度和差额的 422", () => {
  const parsed = parseSubdimensions(
    standard.replace("A4 等待时间与容错（5 分）", ""),
    dimensions,
  );
  assert.throws(
    () => validateSubdimensionWeights(parsed.dimensions),
    (error: any) =>
      error.getStatus?.() === 422 &&
      /问题设计·好课是问出来的/.test(error.message) &&
      /20/.test(error.message) &&
      /25/.test(error.message),
  );
});
