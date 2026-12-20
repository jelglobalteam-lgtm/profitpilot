/**
 * Leitura do texto dos PDFs de fatura da agência de Google Ads (comissão sobre o gasto).
 * Há dois modelos de PDF:
 * - antigo: "NUMBER: #INF-…", "DATE: July 16, 2026", "Billing Period: 2026-07-09 - 2026-07-15",
 *   linhas "Loja / Google Ads · 1234567890 / 2026-07-09 - / 2026-07-15 / $gasto $comissão";
 * - novo: "Invoice / INF-…", "Issue date Nov 12, 2026", "Due date Nov 13, 2026",
 *   linhas "Loja / Google Ads 123-456-7890 · Nov 5 – 11, 2026 / $gasto $comissão".
 * Só lê: a conferência (10% por linha, soma, gasto da app) está em cs-invoices.ts.
 */

export type AgencyPdfLine = {
  label: string;
  spend: number;
  fee: number;
  /** Conta Google Ads só com dígitos (vazio se o PDF não a traz). */
  account: string;
  /** Período da linha (AAAA-MM-DD), quando o PDF o traz. */
  from: string | null;
  to: string | null;
};

export type AgencyInvoicePdf = {
  number: string;
  issueDate: string | null;
  dueDate: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  currency: string;
  amount: number | null;
  lines: AgencyPdfLine[];
};

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const money = (s: string) => Number(s.replace(/,/g, ""));

/** "July 16, 2026" ou "Nov 5, 2026" → "2026-07-16". */
export function parseEnglishDate(s: string): string | null {
  const m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  return month ? iso(Number(m[3]), month, Number(m[2])) : null;
}

/**
 * Período em qualquer dos formatos: "2026-07-09 - 2026-07-15", "2026-10-08 ’ 2026-11-04",
 * "Nov 5 – 11, 2026", "Nov 26 – Dec 2, 2026", "Dec 28, 2026 – Jan 3, 2027".
 */
export function parsePeriod(s: string): { from: string; to: string } | null {
  const isoPair = s.match(/(\d{4}-\d{2}-\d{2})\s*\S?\s*(\d{4}-\d{2}-\d{2})/);
  if (isoPair) return { from: isoPair[1], to: isoPair[2] };
  const m = s.match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,\s*(\d{4}))?\s*[–—-]\s*(?:([A-Za-z]{3})[a-z]*\s+)?(\d{1,2}),\s*(\d{4})/);
  if (!m) return null;
  const m1 = MONTHS[m[1].toLowerCase()];
  const m2 = m[4] ? MONTHS[m[4].toLowerCase()] : m1;
  if (!m1 || !m2) return null;
  const y2 = Number(m[6]);
  const y1 = m[3] ? Number(m[3]) : m2 < m1 ? y2 - 1 : y2;
  return { from: iso(y1, m1, Number(m[2])), to: iso(y2, m2, Number(m[5])) };
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Devolve null se o texto não for uma fatura da agência (sem número INF-…). */
export function parseAgencyInvoicePdf(text: string): AgencyInvoicePdf | null {
  const num = text.match(/\b(INF-(?:[A-Z]-)?\d{4}-\d+)\b/);
  if (!num) return null;
  const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const issueRaw = text.match(/Issue date\s+(.+)/i)?.[1] ?? text.match(/^DATE:\s*(.+)$/im)?.[1] ?? "";
  const issueDate = parseEnglishDate(issueRaw);
  const dueRaw = text.match(/Due date\s+(.+)/i)?.[1] ?? "";
  let dueDate = parseEnglishDate(dueRaw);
  const within = text.match(/^DUE:\s*Within\s+(\d+)\s+day/im);
  if (!dueDate && within && issueDate) dueDate = addDays(issueDate, Number(within[1]));

  const periodRaw = text.match(/Billing period:?\s*(.+)/i)?.[1] ?? "";
  const period = parsePeriod(periodRaw);

  const amountRaw =
    text.match(/Amount due\s+\$([\d,]+\.\d{2})/i)?.[1] ?? text.match(/TOTAL DUE[^$\n]*\$([\d,]+\.\d{2})/i)?.[1] ?? null;

  const lines: AgencyPdfLine[] = [];
  rows.forEach((row, i) => {
    // O par "$gasto $comissão" vem numa linha própria ou no fim da linha "Google Ads …" (primeiras faturas).
    const pair = row.match(/(?:^|^Google Ads\b.*\s)\$([\d,]+\.\d{2})\s+\$([\d,]+\.\d{2})$/i);
    if (!pair) return;
    // Para trás até à linha "Google Ads …": a de cima é a loja; as do meio (modelo antigo) são o período.
    let g = i;
    while (g >= 0 && !/^Google Ads\b/i.test(rows[g])) g--;
    if (g < 0) return;
    const store = g > 0 ? rows[g - 1] : "";
    const account = (rows[g].match(/Google Ads\s*·?\s*([\d-]{10,12})/i)?.[1] ?? "").replace(/-/g, "");
    const periodText = [rows[g].split("·").slice(1).join("·"), ...rows.slice(g + 1, i)].join(" ").replace(/\$[\d,]+\.\d{2}/g, "");
    const p = parsePeriod(periodText);
    lines.push({
      label: [store, p ? `${p.from} a ${p.to}` : ""].filter(Boolean).join(" · "),
      spend: money(pair[1]),
      fee: money(pair[2]),
      account,
      from: p?.from ?? null,
      to: p?.to ?? null,
    });
  });

  return {
    number: num[1],
    issueDate,
    dueDate,
    periodFrom: period?.from ?? null,
    periodTo: period?.to ?? null,
    currency: /\bUSD\b|\$/.test(text) ? "USD" : "EUR",
    amount: amountRaw ? money(amountRaw) : null,
    lines,
  };
}
