import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

/**
 * Chart wrappers (Phase 9.8.6, Recharts). Colors reference design
 * tokens only; every chart is paired with numeric totals in the page
 * so meaning never depends on color alone.
 */

const axisTick = { fill: "var(--ink-faint)", fontSize: 11 } as const;
const gridStroke = "var(--line)";

export interface TrendPoint {
  label: string;
  requests: number;
  errors5xx: number;
}

export function RequestsTrendChart({ data }: { data: TrendPoint[] }) {
  return (
    <div className="h-64 w-full" role="img" aria-label="Requests over time chart">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
          <CartesianGrid stroke={gridStroke} strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="label"
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            minTickGap={40}
          />
          <YAxis
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            allowDecimals={false}
          />
          <Tooltip
            contentStyle={{
              background: "var(--surface)",
              border: "1px solid var(--line)",
              borderRadius: 8,
              color: "var(--ink)",
              fontSize: 12,
            }}
          />
          <Area
            type="monotone"
            dataKey="requests"
            name="Requests"
            stroke="var(--accent)"
            fill="var(--accent-soft)"
            strokeWidth={2}
            dot={false}
          />
          <Area
            type="monotone"
            dataKey="errors5xx"
            name="5xx errors"
            stroke="var(--warning)"
            fill="transparent"
            strokeWidth={2}
            dot={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface LatencyPoint {
  label: string;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms?: number | null;
}

export function LatencyChart({ data }: { data: LatencyPoint[] }) {
  const chartData = data.map((point) => ({
    label: point.label,
    p50: point.p50Ms,
    p95: point.p95Ms,
    p99: point.p99Ms,
  }));
  return (
    <div
      className="h-56 w-full"
      role="img"
      aria-label="Latency percentiles chart (milliseconds)"
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
          <CartesianGrid stroke={gridStroke} strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="label"
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            minTickGap={40}
          />
          <YAxis tick={axisTick} tickLine={false} axisLine={false} unit="ms" />
          <Tooltip
            contentStyle={{
              background: "var(--surface)",
              border: "1px solid var(--line)",
              borderRadius: 8,
              color: "var(--ink)",
              fontSize: 12,
            }}
            formatter={(value: unknown) =>
              value === null || value === undefined || value === "" ? "—" : `${value} ms`
            }
          />
          <Line
            type="monotone"
            dataKey="p50"
            name="p50"
            stroke="var(--accent)"
            strokeWidth={2}
            dot={false}
            connectNulls
          />
          <Line
            type="monotone"
            dataKey="p95"
            name="p95"
            stroke="var(--ink)"
            strokeWidth={2}
            dot={false}
            connectNulls
          />
          <Line
            type="monotone"
            dataKey="p99"
            name="p99"
            stroke="var(--warning)"
            strokeWidth={2}
            dot={false}
            connectNulls
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface RuntimePointData {
  label: string;
  rssMiB: number | null;
  cpuPercent: number | null;
  elP95Ms: number | null;
}

export function RuntimeChart({ data }: { data: RuntimePointData[] }) {
  return (
    <div className="h-64 w-full" role="img" aria-label="Process runtime chart">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
          <CartesianGrid stroke={gridStroke} strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="label"
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            minTickGap={40}
          />
          <YAxis tick={axisTick} tickLine={false} axisLine={false} />
          <Tooltip
            contentStyle={{
              background: "var(--surface)",
              border: "1px solid var(--line)",
              borderRadius: 8,
              color: "var(--ink)",
              fontSize: 12,
            }}
          />
          <Line
            type="monotone"
            dataKey="rssMiB"
            name="RSS (MiB)"
            stroke="var(--accent)"
            strokeWidth={2}
            dot={false}
            connectNulls
          />
          <Line
            type="monotone"
            dataKey="cpuPercent"
            name="Process CPU %"
            stroke="var(--success)"
            strokeWidth={2}
            dot={false}
            connectNulls
          />
          <Line
            type="monotone"
            dataKey="elP95Ms"
            name="Event-loop p95 (ms)"
            stroke="var(--warning)"
            strokeWidth={2}
            dot={false}
            connectNulls
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface StageDurationData {
  stage: string;
  avgMs: number;
  p95Ms: number;
}

export function StageDurationsChart({ data }: { data: StageDurationData[] }) {
  return (
    <div className="h-56 w-full" role="img" aria-label="Deployment stage durations chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
          <CartesianGrid stroke={gridStroke} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="stage" tick={axisTick} tickLine={false} axisLine={false} />
          <YAxis tick={axisTick} tickLine={false} axisLine={false} unit="ms" />
          <Tooltip
            contentStyle={{
              background: "var(--surface)",
              border: "1px solid var(--line)",
              borderRadius: 8,
              color: "var(--ink)",
              fontSize: 12,
            }}
            formatter={(value: unknown) =>
              value === undefined || value === null || value === "" ? "—" : `${value} ms`
            }
          />
          <Bar
            dataKey="avgMs"
            name="Average"
            fill="var(--accent)"
            radius={[4, 4, 0, 0]}
          />
          <Bar
            dataKey="p95Ms"
            name="p95"
            fill="var(--accent-soft)"
            stroke="var(--accent)"
            radius={[4, 4, 0, 0]}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
