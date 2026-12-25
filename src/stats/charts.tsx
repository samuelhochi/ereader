import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { formatNumber } from '../ui/format';

/** Schlanke Diagramme ohne Bibliothek. Farben und Masse stehen als Variablen in index.css. */
export interface Point { label: string; value: number }
const HEIGHT = 190;
const PLOT = { top: 14, bottom: 24, left: 38, right: 10 };

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw)!);
  const ticks = [0];
  while (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step);
  return ticks;
}

function Frame({ title, points, unit, draw }: {
  title: string; points: Point[]; unit: string;
  draw: (g: { x: (i: number) => number; y: (v: number) => number; band: number; active: number | null; base: number }) => ReactNode;
}) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const ticks = niceTicks(Math.max(0, ...points.map((p) => p.value)));
  const top = ticks[ticks.length - 1]!;
  const inner = Math.max(1, width - PLOT.left - PLOT.right);
  const band = inner / Math.max(1, points.length);
  const x = (i: number) => PLOT.left + band * (i + 0.5);
  const base = HEIGHT - PLOT.bottom;
  const y = (v: number) => base - (v / top) * (base - PLOT.top);
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(inner / 80))));
  const point = active === null ? undefined : points[active];
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    setActive((a) => Math.min(points.length - 1, Math.max(0, (a ?? (step > 0 ? -1 : points.length)) + step)));
  };
  return (
    <div>
      <div ref={ref} className="relative">
        {width > 0 && (
          <svg width={width} height={HEIGHT} role="img" aria-label={`${title}. Werte in der Tabelle darunter.`} tabIndex={0} onKeyDown={onKey} onBlur={() => setActive(null)}
            onPointerMove={(e) => {
              const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - PLOT.left) / band);
              setActive(i >= 0 && i < points.length ? i : null);
            }}
            onPointerLeave={() => setActive(null)} style={{ touchAction: 'pan-y' }}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PLOT.left} x2={width - PLOT.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--control)' : 'var(--grid)'} />
                <text x={PLOT.left - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)" className="tabular-nums">{formatNumber(t)}</text>
              </g>
            ))}
            {points.map((p, i) => (i % every === 0 ? <text key={i} x={x(i)} y={HEIGHT - 6} textAnchor="middle" fontSize={11} fill="var(--muted)">{p.label.split('–')[0]}</text> : null))}
            {draw({ x, y, band, active, base })}
          </svg>
        )}
        {point && active !== null && (
          <div role="status" className="pointer-events-none absolute top-0 rounded-lg bg-raised px-3 py-1.5 text-sm shadow-lg"
            style={{ left: Math.min(Math.max(0, x(active) - 60), Math.max(0, width - 140)) }}>
            <strong>{formatNumber(point.value)} {unit}</strong><span className="block text-xs text-muted">{point.label}</span>
          </div>
        )}
      </div>
      <button type="button" aria-expanded={table} onClick={() => setTable(!table)} className="mt-1 min-h-9 text-sm text-accent">{table ? 'Tabelle ausblenden' : 'Als Tabelle'}</button>
      {table && (
        <div className="max-h-56 overflow-y-auto">
          <table className="w-full text-sm tabular-nums"><caption className="sr-only">{title}</caption>
            <tbody>{points.map((p, i) => <tr key={i} className="border-t border-line"><th scope="row" className="py-1 text-left font-normal text-muted">{p.label}</th><td className="text-right">{formatNumber(p.value)} {unit}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function BarChart(props: { title: string; points: Point[]; unit: string }) {
  return (
    <Frame {...props} draw={({ x, y, band, active, base }) => {
      const w = Math.max(2, Math.min(24, band - 2));
      return props.points.map((p, i) => {
        if (p.value <= 0) return null;
        const [l, t] = [x(i) - w / 2, y(p.value)];
        const r = Math.min(4, w / 2, base - t);
        return <path key={i} d={`M${l} ${base}V${t + r}Q${l} ${t} ${l + r} ${t}H${l + w - r}Q${l + w} ${t} ${l + w} ${t + r}V${base}Z`} fill="var(--series-1)" opacity={active === null || active === i ? 1 : 0.5} />;
      });
    }} />
  );
}

export function LineChart(props: { title: string; points: Point[]; unit: string }) {
  return (
    <Frame {...props} draw={({ x, y, active, base }) => {
      const line = props.points.map((p, i) => `${i ? 'L' : 'M'}${x(i)} ${y(p.value)}`).join('');
      const last = active ?? props.points.length - 1;
      return (
        <>
          <path d={`${line}L${x(props.points.length - 1)} ${base}L${x(0)} ${base}Z`} fill="var(--series-1)" opacity={0.1} />
          {active !== null && <line x1={x(active)} x2={x(active)} y1={PLOT.top} y2={base} stroke="var(--control)" />}
          <path d={line} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {props.points[last] && <circle cx={x(last)} cy={y(props.points[last].value)} r={5} fill="var(--series-1)" stroke="var(--card)" strokeWidth={2} />}
        </>
      );
    }} />
  );
}

const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--control)'];

/** Kreis- oder Ringdiagramm mit höchstens vier Teilen. Weitere werden zusammengefasst. */
export function ShareChart({ title, points, unit, ring }: { title: string; points: Point[]; unit: string; ring?: boolean }) {
  const [active, setActive] = useState<number | null>(null);
  const parts = points.length <= 4 ? points : [...points.slice(0, 3), { label: 'Übrige', value: points.slice(3).reduce((s, p) => s + p.value, 0) }];
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (total === 0) return <p className="text-sm text-muted">Noch keine Daten.</p>;
  let angle = -Math.PI / 2;
  const [c, r, hole] = [70, 66, ring ? 42 : 0];
  const at = (a: number, radius: number) => `${c + radius * Math.cos(a)} ${c + radius * Math.sin(a)}`;
  return (
    <div className="flex flex-wrap items-center gap-5">
      <svg width={140} height={140} role="img" aria-label={`${title}: ${parts.map((p) => `${p.label} ${p.value}`).join(', ')}`}>
        {parts.map((p, i) => {
          if (p.value === 0) return null;
          const from = angle;
          const to = (angle += (p.value / total) * Math.PI * 2);
          const opacity = active === null || active === i ? 1 : 0.5;
          const events = { onPointerEnter: () => setActive(i), onPointerLeave: () => setActive(null), opacity };
          if (p.value === total) {
            return ring ? <circle key={i} cx={c} cy={c} r={(r + hole) / 2} strokeWidth={r - hole} fill="none" stroke={SERIES[i]} {...events} /> : <circle key={i} cx={c} cy={c} r={r} fill={SERIES[i]} {...events} />;
          }
          const large = to - from > Math.PI ? 1 : 0;
          const d = ring
            ? `M${at(from, r)}A${r} ${r} 0 ${large} 1 ${at(to, r)}L${at(to, hole)}A${hole} ${hole} 0 ${large} 0 ${at(from, hole)}Z`
            : `M${c} ${c}L${at(from, r)}A${r} ${r} 0 ${large} 1 ${at(to, r)}Z`;
          return <path key={i} d={d} fill={SERIES[i]} stroke="var(--card)" strokeWidth={2} {...events} />;
        })}
        {ring && <text x={c} y={c + 7} textAnchor="middle" fontSize={22} fontWeight={600} fill="var(--ink)">{formatNumber(total)}</text>}
      </svg>
      <ul className="min-w-40 flex-1 text-sm">
        {parts.map((p, i) => (
          <li key={p.label} className="flex min-h-8 items-center gap-2" onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(null)}>
            <span aria-hidden className="size-3 shrink-0 rounded-sm" style={{ background: SERIES[i] }} />
            <span className="flex-1">{p.label}</span><span className="text-muted tabular-nums">{formatNumber(p.value)} {unit} · {Math.round((p.value / total) * 100)} %</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Waagrechte Balken für den Vergleich zwischen Büchern. */
export function RankBars({ points, unit }: { points: Point[]; unit: string }) {
  const max = Math.max(1, ...points.map((p) => p.value));
  if (points.length === 0) return <p className="text-sm text-muted">Noch keine Daten.</p>;
  return (
    <ul>
      {points.map((p, i) => (
        <li key={i} className="mb-3 text-sm">
          <span className="mb-1 flex justify-between gap-3"><span className="truncate">{p.label}</span><span className="shrink-0 tabular-nums">{formatNumber(p.value)} {unit}</span></span>
          <span className="block h-3 rounded-r-sm" style={{ width: `${(p.value / max) * 100}%`, minWidth: p.value ? 3 : 0, background: 'var(--series-1)' }} />
        </li>
      ))}
    </ul>
  );
}
