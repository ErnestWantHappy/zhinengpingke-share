// 旧报告仍保留五分制原值，展示时统一换算，避免改写历史原始记录。
export const hundredScore = (evaluation: any) =>
  Number(
    (Number(evaluation.total) * (evaluation.unit === "/100" ? 1 : 20)).toFixed(
      2,
    ),
  );
export const weightedScore = (dimension: any, template: any) =>
  Number(
    (
      (dimension.score / 5) *
      (template.dimensions.find((d: any) => d.key === dimension.key)?.weight ||
        0)
    ).toFixed(2),
  );
