import type { LabChart } from './labs.ts';
import { TrendChart } from './TrendChart.tsx';

/** A lab test's numbers over time. */
export function LabTrend({ chart, height }: { chart: LabChart; height?: number }) {
  const largest = Math.max(...chart.points.map((p) => Math.abs(p.value)));
  return (
    <TrendChart
      points={chart.points}
      unitLabel={chart.unit}
      decimals={chart.decimals}
      color="var(--mantine-color-bark-7)"
      // Lab values can be tiny, so the scale follows them rather than whole numbers.
      minSpan={Math.max(largest / 10, 10 ** -chart.decimals)}
      dateOnly
      {...(height === undefined ? {} : { height })}
    />
  );
}
