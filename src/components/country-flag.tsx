import type { ReactNode } from "react";

/** Desenhadas aqui, e não em emoji: no Windows as bandeiras em emoji aparecem como duas letras. */
const W = 30;
const H = 20;
const bars = (...c: string[]) => c.map((fill, i) => <rect key={i} x={(W / c.length) * i} width={W / c.length} height={H} fill={fill} />);
const rows = (...c: string[]) => c.map((fill, i) => <rect key={i} y={(H / c.length) * i} width={W} height={H / c.length} fill={fill} />);
const cross = (field: string, line: string, inner?: string) => (
  <>
    <rect width={W} height={H} fill={field} />
    <path d="M10 0V20M0 10H30" stroke={line} strokeWidth={inner ? 6 : 4} />
    {inner && <path d="M10 0V20M0 10H30" stroke={inner} strokeWidth={3} />}
  </>
);
const shield = (x: number, y: number, fill: string, inner: ReactNode = null) => (
  <>
    <path d={`M${x} ${y}h6v5q0 3-3 4q-3-1-3-4z`} fill={fill} stroke="#fff" strokeWidth={0.6} />
    {inner}
  </>
);

const FLAGS: Record<string, ReactNode> = {
  AT: rows("#c8102e", "#fff", "#c8102e"),
  BE: bars("#111", "#fdda24", "#ef3340"),
  BG: rows("#fff", "#00966e", "#d62612"),
  CY: <><rect width={W} height={H} fill="#fff" /><path d="M8 9q5-1 7-3l6-2-3 4q-2 4-8 4z" fill="#d57800" /><path d="M10 14q5 4 10 0" stroke="#4e5b31" strokeWidth={1.4} fill="none" /></>,
  CZ: <>{rows("#fff", "#d7141a")}<path d="M0 0L15 10L0 20z" fill="#11457e" /></>,
  DE: rows("#111", "#d00", "#ffce00"),
  DK: cross("#c8102e", "#fff"),
  EE: rows("#0072ce", "#111", "#fff"),
  ES: <><rect width={W} height={H} fill="#aa151b" /><rect y={5} width={W} height={10} fill="#f1bf00" /><rect x={7} y={7.5} width={4} height={5} rx={1} fill="#aa151b" /></>,
  FI: cross("#fff", "#003580"),
  FR: bars("#0055a4", "#fff", "#ef4135"),
  GR: <>{rows("#0d5eaf", "#fff", "#0d5eaf", "#fff", "#0d5eaf", "#fff", "#0d5eaf", "#fff", "#0d5eaf")}<rect width={11.1} height={11.1} fill="#0d5eaf" /><path d="M5.55 0V11.1M0 5.55H11.1" stroke="#fff" strokeWidth={2.2} /></>,
  HR: <>{rows("#ff0000", "#fff", "#171796")}{shield(12, 5, "#ff0000", <path d="M14 5h2v2h-2zM12 7h2v2h-2zM16 7h2v2h-2zM14 9h2v2h-2z" fill="#fff" />)}</>,
  HU: rows("#cd2a3e", "#fff", "#436f4d"),
  IE: bars("#169b62", "#fff", "#ff883e"),
  IT: bars("#009246", "#fff", "#ce2b37"),
  LT: rows("#fdb913", "#006a44", "#c1272d"),
  LU: rows("#ed2939", "#fff", "#00a1de"),
  LV: <><rect width={W} height={H} fill="#9e3039" /><rect y={8} width={W} height={4} fill="#fff" /></>,
  MT: <>{bars("#fff", "#cf142b")}<path d="M5 2.5V7.5M2.5 5H7.5" stroke="#96a0a8" strokeWidth={1.6} /></>,
  NL: rows("#ae1c28", "#fff", "#21468b"),
  PL: rows("#fff", "#dc143c"),
  PT: <><rect width={W} height={H} fill="#da291c" /><rect width={12} height={H} fill="#046a38" /><circle cx={12} cy={10} r={4.2} fill="#ffe900" />{shield(9.6, 7, "#da291c", <rect x={11.1} y={8.3} width={3} height={3.6} fill="#fff" />)}</>,
  RO: bars("#002b7f", "#fcd116", "#ce1126"),
  SE: cross("#006aa7", "#fecc00"),
  SI: <>{rows("#fff", "#005da4", "#ed1c24")}{shield(5, 3, "#005da4", <path d="M5.8 9.5L8 6l2.2 3.5z" fill="#fff" />)}</>,
  SK: <>{rows("#fff", "#0b4ea2", "#ee1c25")}{shield(5, 5.5, "#ee1c25", <path d="M8 6.5V12M6.4 8.6h3.2" stroke="#fff" strokeWidth={1.1} />)}</>,
};
const names = new Intl.DisplayNames(["pt-PT"], { type: "region" });

/** Bandeira e sigla. Um texto que não seja um país da UE aparece só como texto. */
export function Country({ code }: { code: string }) {
  const flag = Object.hasOwn(FLAGS, code) ? FLAGS[code] : null;
  if (!flag) return <span>{code}</span>;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap align-middle" title={names.of(code)}>
      <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true" className="h-3.5 w-[21px] shrink-0 rounded-[2px] ring-1 ring-foreground/20">{flag}</svg>
      {code}
    </span>
  );
}
