'use client';

/**
 * ScoreRadar — pure SVG 雷达图，零依赖。
 *
 * 设计目标：
 *  - 任意 N 维（3..8 都能用，最常见 4/5 边形）
 *  - 同坐标系可叠多个 shape：以数组形式传 `series`；单 shape 用 `dimensions+color` 简写
 *  - 输入 value 是 0..100 整数。axis 标签贴在多边形外侧
 *  - 不引入任何样式库，配色直接用 cream/ink/claude-orange 调色板的 hex 值
 *
 * 用法（5 维）：
 *   <ScoreRadar
 *     size={240}
 *     dimensions={[
 *       { key: 'demand', label: '需求', value: 78 },
 *       { key: 'competition', label: '竞争', value: 62 },
 *       { key: 'margin', label: '毛利', value: 55 },
 *       { key: 'trend', label: '趋势', value: 71 },
 *       { key: 'seasonality', label: '季节', value: 49 },
 *     ]}
 *     color="#9383BC"
 *   />
 *
 * 用法（多组 overlay）：
 *   <ScoreRadar
 *     size={320}
 *     axes={['需求','竞争','季节','壁垒']}
 *     series={[
 *       { name: 'A', color: '#9383BC', values: [80, 60, 50, 70] },
 *       { name: 'B', color: '#0F766E', values: [55, 75, 60, 40] },
 *     ]}
 *   />
 */

export type RadarDimension = {
  key: string;
  label: string;
  value: number; // 0..100
};

export type RadarSeries = {
  name: string;
  color: string;
  values: number[]; // 0..100，长度需与 axes 对齐
};

export interface ScoreRadarProps {
  size?: number;
  // Single-series convenience API
  dimensions?: RadarDimension[];
  color?: string;
  // Multi-series overlay API
  axes?: string[];
  series?: RadarSeries[];
  // Optional：是否显示坐标轴上的刻度环（默认 4 环：25/50/75/100）
  rings?: number;
  // Optional: 标签字体大小
  labelSize?: number;
  className?: string;
}

const DEFAULT_COLOR = '#9383BC'; // claude-orange

export function ScoreRadar(props: ScoreRadarProps) {
  const size = props.size ?? 240;
  const rings = Math.max(2, props.rings ?? 4);
  const labelSize = props.labelSize ?? 10;

  // ── 1) 统一规整成 axes + series ──────────────────────────────
  const axes: string[] =
    props.axes ?? (props.dimensions ?? []).map((d) => d.label);

  const series: RadarSeries[] =
    props.series ??
    (props.dimensions
      ? [
          {
            name: 'value',
            color: props.color ?? DEFAULT_COLOR,
            values: props.dimensions.map((d) => clamp01to100(d.value)),
          },
        ]
      : []);

  const n = axes.length;
  if (n < 3 || series.length === 0) {
    // 不足 3 维时退化为占位卡片，避免 SVG 计算除零
    return (
      <div
        className={['flex items-center justify-center text-[10px] text-ink-400 bg-cream-50 border border-cream-200 rounded-lg', props.className ?? ''].join(' ')}
        style={{ width: size, height: size }}
      >
        radar (n={n})
      </div>
    );
  }

  // ── 2) 几何参数 ─────────────────────────────────────────────
  const cx = size / 2;
  const cy = size / 2;
  // padding 给标签留位置
  const labelPad = Math.max(18, Math.round(size * 0.12));
  const r = size / 2 - labelPad;

  // 顶点从正上方开始，顺时针
  const angleFor = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;

  const ringPoints = (radius: number) =>
    Array.from({ length: n }, (_, i) => {
      const a = angleFor(i);
      return [cx + Math.cos(a) * radius, cy + Math.sin(a) * radius] as const;
    });

  // ── 3) 渲染 ─────────────────────────────────────────────────
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={props.className}
      role="img"
      aria-label={`radar chart with ${n} axes`}
    >
      {/* 环 (grid) */}
      {Array.from({ length: rings }, (_, idx) => {
        const ratio = (idx + 1) / rings;
        const pts = ringPoints(r * ratio)
          .map((p) => p.join(','))
          .join(' ');
        return (
          <polygon
            key={`ring-${idx}`}
            points={pts}
            fill="none"
            stroke="rgb(var(--border))"
            strokeWidth={1}
            strokeDasharray={idx === rings - 1 ? '' : '3 3'}
          />
        );
      })}

      {/* 轴线 (spokes) */}
      {ringPoints(r).map((p, i) => (
        <line
          key={`spoke-${i}`}
          x1={cx}
          y1={cy}
          x2={p[0]}
          y2={p[1]}
          stroke="rgb(var(--border))"
          strokeWidth={1}
        />
      ))}

      {/* shapes (overlay) */}
      {series.map((s) => {
        const pts = s.values
          .slice(0, n)
          .map((v, i) => {
            const a = angleFor(i);
            const ratio = clamp01to100(v) / 100;
            return [cx + Math.cos(a) * r * ratio, cy + Math.sin(a) * r * ratio];
          });
        const poly = pts.map((p) => p.join(',')).join(' ');
        return (
          <g key={`series-${s.name}`}>
            <polygon
              points={poly}
              fill={s.color}
              fillOpacity={0.18}
              stroke={s.color}
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
            {pts.map((p, i) => (
              <circle
                key={`pt-${s.name}-${i}`}
                cx={p[0]}
                cy={p[1]}
                r={2.5}
                fill={s.color}
              />
            ))}
          </g>
        );
      })}

      {/* 轴标签 */}
      {axes.map((label, i) => {
        const a = angleFor(i);
        const lx = cx + Math.cos(a) * (r + labelPad * 0.55);
        const ly = cy + Math.sin(a) * (r + labelPad * 0.55);
        const anchor =
          Math.abs(Math.cos(a)) < 0.2
            ? 'middle'
            : Math.cos(a) > 0
            ? 'start'
            : 'end';
        const dy =
          Math.abs(Math.sin(a)) < 0.2
            ? '0.32em'
            : Math.sin(a) > 0
            ? '0.8em'
            : '-0.1em';
        return (
          <text
            key={`label-${i}`}
            x={lx}
            y={ly}
            fontSize={labelSize}
            fill="rgb(var(--fg-muted))"
            textAnchor={anchor}
            dy={dy}
            style={{ fontFamily: 'inherit', userSelect: 'none' }}
          >
            {label}
          </text>
        );
      })}
    </svg>
  );
}

/** 兼容默认导出，便于 dynamic import */
export default ScoreRadar;

function clamp01to100(v: number): number {
  if (Number.isNaN(v) || !Number.isFinite(v)) return 0;
  if (v <= 0) return 0;
  if (v >= 100) return 100;
  return v;
}
