const percentagePoints = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});

/** Display percentage points without converting them into currency or a ratio. */
export function formatPercentagePoints(value: number): string {
  return `${percentagePoints.format(value)}%`;
}
