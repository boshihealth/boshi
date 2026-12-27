import { Box, Paper, Text } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { useState, type PointerEvent } from 'react';
import { formatFullDate, formatTime } from '../home/dates.ts';
import { surfaces } from '../theme.ts';

export interface ChartPoint {
  id: string;
  time: number;
  value: number;
}

interface TrendChartProps {
  points: readonly ChartPoint[];
  unitLabel: string;
  decimals: number;
  /** Line colour (a CSS colour or Mantine variable). */
  color?: string;
  height?: number;
  /** Start and end of the visible time range; defaults to the points' own span. */
  from?: number;
  to?: number;
  /** The least the y-axis covers, so a tiny change doesn't look big. */
  minSpan?: number;
  /** Leave the time of day out of the tooltip. */
  dateOnly?: boolean;
}

const PAD = { top: 12, right: 12, bottom: 24, left: 44 };

/** A nice step (1, 2 or 5 × 10^n) for about `count` gridlines over `span`. */
export function niceStep(span: number, count = 3): number {
  if (span <= 0) {
    return 1;
  }
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  const nice = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10;
  return nice * pow;
}

/** The y-axis range and gridline values for the values shown, padded so the line isn't on an edge. */
export function yScale(
  values: readonly number[],
  minSpan = 1,
): { min: number; max: number; ticks: number[] } {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const step = niceStep(Math.max(hi - lo, Math.abs(hi) * 0.02, minSpan));
  const padded = Math.floor((lo - step / 2) / step) * step;
  // Don't show room below zero for something that is never negative.
  const min = lo >= 0 ? Math.max(padded, 0) : padded;
  const max = Math.ceil((hi + step / 2) / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 1000; v += step) {
    ticks.push(Number(v.toFixed(6)));
  }
  return { min, max, ticks };
}

/**
 * A small line chart for one measurement over time, drawn as SVG: a 2px line, round markers,
 * light dashed gridlines, dates along the bottom, and a tooltip on hover or touch.
 * The list of entries beside it is the accessible table view.
 */
export function TrendChart({
  points,
  unitLabel,
  decimals,
  color = 'var(--mantine-color-plum-7)',
  height = 200,
  from,
  to,
  minSpan,
  dateOnly = false,
}: TrendChartProps) {
  const { ref, width } = useElementSize();
  const [active, setActive] = useState<number>();

  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) {
    return <Box ref={ref} h={height} />;
  }

  const t0 = Math.min(from ?? first.time, first.time);
  const t1 = Math.max(to ?? last.time, last.time);
  const { min, max, ticks } = yScale(
    points.map((p) => p.value),
    minSpan,
  );
  // Gridlines closer together than the values' own decimals need more of them.
  const step = (ticks[1] ?? 1) - (ticks[0] ?? 0);
  const tickDecimals = Math.max(decimals, Math.ceil(-Math.log10(step) - 1e-9));
  const plotW = Math.max(width - PAD.left - PAD.right, 1);
  const plotH = height - PAD.top - PAD.bottom;
  const x = (t: number) => PAD.left + (t1 === t0 ? plotW / 2 : ((t - t0) / (t1 - t0)) * plotW);
  const y = (v: number) => PAD.top + (1 - (v - min) / (max - min)) * plotH;
  const path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.time).toFixed(1)},${y(p.value).toFixed(1)}`)
    .join(' ');
  const showDots = points.length <= 40;
  const hovered = active === undefined ? undefined : points[active];

  function onPointer(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(x(p.time) - px) < Math.abs(x(points[best]?.time ?? 0) - px)) {
        best = i;
      }
    });
    setActive(best);
  }

  // The year too when the chart is long, or isn't about this year.
  const withYear =
    t1 - t0 > 300 * 24 * 3600 * 1000 ||
    new Date(last.time).getFullYear() !== new Date().getFullYear();
  const dateLabel = (t: number) =>
    new Date(t).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {}),
    });

  return (
    <Box ref={ref} pos="relative" h={height}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`Chart of ${String(points.length)} entries, from ${dateLabel(first.time)} to ${dateLabel(last.time)}`}
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          onPointerLeave={() => {
            setActive(undefined);
          }}
          style={{ display: 'block', touchAction: 'pan-y' }}
        >
          {ticks.map((v) => (
            <g key={v}>
              <line
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(v)}
                y2={y(v)}
                stroke={surfaces.border}
                strokeDasharray="3 4"
                strokeWidth={1}
              />
              <text
                x={PAD.left - 8}
                y={y(v)}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={11}
                fill={surfaces.mutedText}
                fontFamily="var(--mantine-font-family-monospace)"
              >
                {v.toFixed(Number.isInteger(v) ? 0 : tickDecimals)}
              </text>
            </g>
          ))}
          {[t0, t1].map((t, i) => (
            <text
              key={i}
              x={i === 0 ? PAD.left : width - PAD.right}
              y={height - 6}
              textAnchor={i === 0 ? 'start' : 'end'}
              fontSize={11}
              fontWeight={600}
              fill={surfaces.mutedText}
            >
              {dateLabel(t)}
            </text>
          ))}
          {hovered && (
            <line
              x1={x(hovered.time)}
              x2={x(hovered.time)}
              y1={PAD.top}
              y2={PAD.top + plotH}
              stroke={surfaces.border}
              strokeWidth={1}
            />
          )}
          <path
            d={path}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {points.map((p, i) =>
            showDots || i === points.length - 1 || i === active ? (
              <circle
                key={p.id || i}
                cx={x(p.time)}
                cy={y(p.value)}
                r={i === active ? 5.5 : 4}
                fill={color}
                stroke={surfaces.card}
                strokeWidth={2}
              />
            ) : null,
          )}
        </svg>
      )}
      {hovered && (
        <Paper
          withBorder
          shadow="xs"
          radius="md"
          px="sm"
          py={6}
          pos="absolute"
          top={0}
          style={{
            left: Math.min(Math.max(x(hovered.time) - 70, 0), Math.max(width - 140, 0)),
            pointerEvents: 'none',
            width: 140,
          }}
        >
          <Text size="sm" fw={600}>
            {hovered.value.toFixed(decimals)} {unitLabel}
          </Text>
          <Text size="xs" c="dimmed">
            {formatFullDate(new Date(hovered.time))}
            {!dateOnly && `, ${formatTime(new Date(hovered.time))}`}
          </Text>
        </Paper>
      )}
    </Box>
  );
}
