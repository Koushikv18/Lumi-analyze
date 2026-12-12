"use client";

import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const ACCENT = "#4f46e5";
const SECONDARY_GRAY = "#64748b";
const GRID_COLOR = "#e2e8f0";
const AXIS_COLOR = "#475569";

function useIsNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const check = () => setNarrow(window.innerWidth < 520);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  return narrow;
}

function wrapLabelLines(text: string, maxCharsPerLine: number): string[] {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= maxCharsPerLine) {
      current += ` ${w}`;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

interface CustomTickProps {
  x?: number;
  y?: number;
  payload?: { value: string };
  maxCharsPerLine?: number;
  fontSize?: number;
}

function WrappedYAxisTick({
  x = 0,
  y = 0,
  payload,
  maxCharsPerLine = 24,
  fontSize = 12,
}: CustomTickProps) {
  const lines = wrapLabelLines(payload?.value ?? "", maxCharsPerLine);
  const lineHeight = fontSize + 2;
  const startDy = -((lines.length - 1) * lineHeight) / 2 + 4;

  return (
    <g transform={`translate(${x},${y})`}>
      <text x={-6} y={0} textAnchor="end" fill="#334155" fontSize={fontSize} fontWeight={500}>
        {lines.map((line, i) => (
          <tspan key={i} x={-6} dy={i === 0 ? startDy : lineHeight}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
  );
}

function EndBarLabel(props: {
  x?: number | string;
  y?: number | string;
  width?: number | string;
  height?: number | string;
  value?: string | number;
}) {
  const x = Number(props.x ?? 0);
  const y = Number(props.y ?? 0);
  const width = Number(props.width ?? 0);
  const height = Number(props.height ?? 0);
  return (
    <text
      x={x + width + 6}
      y={y + height / 2 + 4}
      fill="#334155"
      fontSize={11}
      fontWeight={600}
      textAnchor="start"
    >
      {props.value}
    </text>
  );
}

export interface HorizontalBarItem {
  label: string;
  value: number;
  pct?: number;
  secondary_value?: number;
}

interface HorizontalCountChartProps {
  data: HorizontalBarItem[];
  primaryLabel?: string;
  secondaryLabel?: string | null;
  showLegend?: boolean;
  showPct?: boolean;
}

export function HorizontalCountChart({
  data,
  primaryLabel = "Count",
  secondaryLabel = null,
  showLegend = false,
  showPct = true,
}: HorizontalCountChartProps) {
  const isNarrow = useIsNarrowViewport();
  if (!data || data.length === 0) return null;

  const hasSecondary = Boolean(showLegend && secondaryLabel);
  const formatted = data.map((d) => ({
    ...d,
    displayValue:
      showPct && d.pct !== undefined
        ? `${d.value.toLocaleString()} (${d.pct}%)`
        : d.value.toLocaleString(),
  }));

  const maxChars = isNarrow ? 17 : 24;
  const yAxisWidth = isNarrow ? 128 : 175;
  const rightMargin = isNarrow ? 76 : 96;

  const maxWordsLines = Math.max(
    1,
    ...data.map((d) => wrapLabelLines(d.label, maxChars).length)
  );
  const rowHeight = hasSecondary
    ? Math.max(54, maxWordsLines * 17 + 18)
    : Math.max(42, maxWordsLines * 15 + 14);
  const chartHeight = Math.max(170, data.length * rowHeight + (hasSecondary ? 36 : 16));

  return (
    <div style={{ height: chartHeight }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={formatted}
          layout="vertical"
          margin={{ top: 8, right: rightMargin, left: 4, bottom: 8 }}
          barCategoryGap="22%"
        >
          <CartesianGrid strokeDasharray="3 3" stroke={GRID_COLOR} horizontal={false} />
          <XAxis
            type="number"
            allowDecimals={false}
            tick={{ fontSize: 11, fill: AXIS_COLOR }}
            axisLine={{ stroke: GRID_COLOR }}
            tickLine={false}
          />
          <YAxis
            type="category"
            dataKey="label"
            width={yAxisWidth}
            interval={0}
            axisLine={false}
            tickLine={false}
            tick={<WrappedYAxisTick maxCharsPerLine={maxChars} fontSize={isNarrow ? 11 : 12} />}
          />
          <Tooltip
            formatter={(val, name) => [Number(val).toLocaleString(), String(name)]}
            contentStyle={{
              borderRadius: 10,
              borderColor: GRID_COLOR,
              fontSize: 12,
            }}
          />
          {hasSecondary && (
            <Legend verticalAlign="top" height={28} wrapperStyle={{ fontSize: 12 }} />
          )}
          <Bar
            dataKey="value"
            name={primaryLabel}
            fill={ACCENT}
            radius={[0, 4, 4, 0]}
            maxBarSize={22}
            isAnimationActive={false}
          >
            <LabelList dataKey="displayValue" content={<EndBarLabel />} />
          </Bar>
          {hasSecondary && (
            <Bar
              dataKey="secondary_value"
              name={secondaryLabel ?? "Teams"}
              fill={SECONDARY_GRAY}
              radius={[0, 4, 4, 0]}
              maxBarSize={22}
              isAnimationActive={false}
            >
              <LabelList dataKey="secondary_value" content={<EndBarLabel />} />
            </Bar>
          )}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

interface DailyBarChartProps {
  data: Array<{ label: string; value: number }>;
  seriesLabel?: string;
}

export function DailyBarChart({ data, seriesLabel = "Registrations" }: DailyBarChartProps) {
  if (!data || data.length === 0) return null;

  return (
    <div className="h-60 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={GRID_COLOR} vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: AXIS_COLOR }}
            axisLine={{ stroke: GRID_COLOR }}
            tickLine={false}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fontSize: 11, fill: AXIS_COLOR }}
            axisLine={false}
            tickLine={false}
            width={36}
          />
          <Tooltip
            formatter={(val) => [Number(val).toLocaleString(), seriesLabel]}
            contentStyle={{
              borderRadius: 10,
              borderColor: GRID_COLOR,
              fontSize: 12,
            }}
          />
          <Bar
            dataKey="value"
            name={seriesLabel}
            fill={ACCENT}
            radius={[4, 4, 0, 0]}
            maxBarSize={36}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
