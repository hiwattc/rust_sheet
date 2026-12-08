// Display text for a value with an Excel number format (common formats only; no formulas).

const NUM = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export const isNumber = (v: string) => NUM.test(v.trim()) && v.trim() === v;

/** Text as shown in the grid. Unknown formats show the raw value. */
export function display(v: string, nf: string | undefined): string {
  if (!nf || nf === "General" || nf === "@" || !isNumber(v)) return v;
  const n = Number(v);
  // Sections: positive;negative;zero;text — use the first (and the second for negatives).
  const sections = nf.split(";");
  let fmt = sections[0];
  let neg = n < 0;
  if (n < 0 && sections[1]) {
    fmt = sections[1];
    neg = false;
  } else if (n === 0 && sections[2]) fmt = sections[2];
  const lit = fmt.replace(/\[[^\]]*\]/g, ""); // [Red], [$-412]
  const pct = lit.includes("%");
  const x = Math.abs(pct ? n * 100 : n);
  const m = /([#0,]*0[#0,]*|#[#,]*)(\.([0#]+))?/.exec(lit);
  if (!m) return v;
  const decimals = m[3]?.length ?? 0;
  const minDecimals = m[3] ? (m[3].match(/0/g) ?? []).length : 0;
  const grouping = m[1].includes(",");
  let body = x.toFixed(decimals);
  if (decimals > minDecimals) {
    // Optional digits (#): trim trailing zeros down to the required ones.
    const [i, f = ""] = body.split(".");
    let frac = f;
    while (frac.length > minDecimals && frac.endsWith("0")) frac = frac.slice(0, -1);
    body = frac ? `${i}.${frac}` : i;
  }
  if (grouping) {
    const [i, f] = body.split(".");
    body = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (f !== undefined ? `.${f}` : "");
  }
  const prefix = unquote(lit.slice(0, m.index));
  const suffix = unquote(lit.slice(m.index + m[0].length));
  return (neg ? "-" : "") + prefix + body + suffix;
}

function unquote(s: string): string {
  return s.replace(/"([^"]*)"/g, "$1").replace(/\\(.)/g, "$1").replace(/_./g, " ").replace(/\*./g, "");
}

export const NUMBER_FORMATS: { label: string; nf: string | undefined }[] = [
  { label: "일반", nf: undefined },
  { label: "숫자 (1,234)", nf: "#,##0" },
  { label: "소수 (1,234.56)", nf: "#,##0.00" },
  { label: "백분율 (12%)", nf: "0%" },
  { label: "백분율 (12.34%)", nf: "0.00%" },
  { label: "원 (1,234원)", nf: '#,##0"원"' },
  { label: "텍스트 (그대로)", nf: "@" },
];
