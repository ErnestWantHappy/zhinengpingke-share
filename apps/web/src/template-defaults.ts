// 与 apps/api/src/template-defaults.ts 同源；前端只用于“新建模板”的初始值。
export const DEFAULT_STANDARD = [
  "劣构问题优先：良构问题（语法、概念辨识）可交给 AI；教师价值体现在设计真实困境式的劣构问题（数字公民、算法伦理、数据决策）。",
  "人机协同分工：AI 做检索、计算、初稿；教师做“人机协同的舵”——价值引领、批判审视、伦理把关。",
  "四大学科素养落地：计算思维（抽象与自动化）、数字化学习与创新、信息意识、信息社会责任，需在目标与成效中明确体现。",
  "深度学习证据：避免“讲软件、背步骤”的浅层产出，追求“设计方案、迁移解决、反思优化”的深度产出。",
].join("\n");
export const DEFAULT_DIMENSIONS = [
  { key: "goal", label: "问题设计·好课是问出来的", weight: 25, core: true },
  { key: "learning", label: "课堂结构·学为中心的骨架", weight: 10, core: true },
  { key: "assessment", label: "课堂行为·学为中心的脉搏", weight: 15, core: true },
  { key: "strategy", label: "教学策略·突出重点突破难点", weight: 20, core: false },
  { key: "outcome", label: "学习成效·一率三度", weight: 20, core: false },
  { key: "alignment", label: "教学评一致性", weight: 10, core: false },
];
