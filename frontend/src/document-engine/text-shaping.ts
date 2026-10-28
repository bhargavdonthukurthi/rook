/** Matches the renderer's scripts that require validated native shaping. */
export const requiresShaping = (value: string) =>
  /[\u0590-\u08ff\ufb1d-\ufeff]/u.test(value);
