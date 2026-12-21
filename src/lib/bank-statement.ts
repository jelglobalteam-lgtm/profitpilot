/**
 * Extrato do banco em CSV (ou folha de cálculo convertida em CSV pela ponte do WhatsApp).
 * Lê qualquer extrato com cabeçalho: procura as colunas de data, valor (ou débito/crédito), descrição e moeda
 * pelo nome, em inglês ou em português. Saídas ficam com valor negativo.
 * Só lê: a comparação com as recargas e as faturas está em cs-invoices.ts.
 */

export type BankLine = { date: string; amount: number; currency: string; description: string };

/** Divide uma linha CSV respeitando aspas. Aceita vírgula, ponto e vírgula ou tab. */
export function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** "-1,234.56", "(1,234.56)", "1.234,56 €", "$-20.00" → número. */
export function parseMoney(raw: string): number | null {
  let s = raw.replace(/[^\d.,()\-−]/g, "");
  if (!/\d/.test(s)) return null;
  const negative = /^\(.*\)$/.test(s) || /[-−]/.test(s);
  s = s.replace(/[()\-−]/g, "");
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

const HEAD = {
  date: /^(date|data|posted|transaction date|data do movimento|data valor|created|completed)/i,
  amount: /^(amount|valor|montante|importe|net amount)/i,
  debit: /^(debit|débito|debito|withdrawal|money out|saída|saida)/i,
  credit: /^(credit|crédito|credito|deposit|money in|entrada)/i,
  description: /(description|descri|merchant|counterparty|payee|memo|beneficiár|beneficiar|details|reference|referência|name|nome)/i,
  currency: /^(currency|moeda|divisa)$/i,
  status: /^(status|estado)$/i,
};

/** Movimentos que não chegaram a sair do banco. */
const NOT_SETTLED = /^(failed|declined|canceled|cancelled|reversed|rejected|falhad|recusad|cancelad|anulad)/i;

/** Datas em AAAA-MM-DD, DD/MM/AAAA ou MM/DD/AAAA (a ordem decide-se pelo conjunto das datas). */
function dateParser(samples: string[], portuguese: boolean): (s: string) => string | null {
  let dayFirst = portuguese;
  for (const s of samples) {
    const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (!m) continue;
    if (Number(m[1]) > 12) dayFirst = true;
    if (Number(m[2]) > 12) {
      dayFirst = false;
      break;
    }
  }
  return (s) => {
    const iso = s.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (!m) return null;
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    const [d, mo] = dayFirst ? [m[1], m[2]] : [m[2], m[1]];
    if (Number(mo) > 12 || Number(d) > 31) return null;
    return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  };
}

/** Devolve null se o texto não tiver cabeçalho de extrato (data e valor, ou data e débito/crédito). */
export function parseBankStatement(text: string, defaultCurrency = "USD"): BankLine[] | null {
  const rows = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("# "));
  for (let h = 0; h < Math.min(rows.length, 15); h++) {
    const sep = [",", ";", "\t"].sort((a, b) => rows[h].split(b).length - rows[h].split(a).length)[0];
    const head = splitCsvLine(rows[h], sep).map((c) => c.replace(/^\uFEFF/, ""));
    const find = (re: RegExp) => head.findIndex((c) => re.test(c));
    const iDate = find(HEAD.date);
    const iAmount = find(HEAD.amount);
    const iDebit = find(HEAD.debit);
    const iCredit = find(HEAD.credit);
    if (iDate < 0 || (iAmount < 0 && iDebit < 0)) continue;
    const iDesc = head.findIndex((c, i) => i !== iDate && i !== iAmount && HEAD.description.test(c));
    const iCur = find(HEAD.currency);
    const iStatus = find(HEAD.status);
    const body = rows.slice(h + 1).map((l) => splitCsvLine(l, sep));
    const portuguese = head.some((c) => /^(data|valor|montante|descri|moeda)/i.test(c));
    const toDate = dateParser(body.map((r) => r[iDate] ?? ""), portuguese);
    const out: BankLine[] = [];
    for (const r of body) {
      const date = toDate(r[iDate] ?? "");
      if (!date) continue;
      if (iStatus >= 0 && NOT_SETTLED.test(r[iStatus] ?? "")) continue;
      let amount: number | null = null;
      if (iAmount >= 0) amount = parseMoney(r[iAmount] ?? "");
      else {
        const debit = parseMoney(r[iDebit] ?? "");
        const credit = iCredit >= 0 ? parseMoney(r[iCredit] ?? "") : null;
        amount = debit ? -Math.abs(debit) : credit;
      }
      if (amount == null || amount === 0) continue;
      const curRaw = iCur >= 0 ? (r[iCur] ?? "").toUpperCase() : "";
      out.push({
        date,
        amount: Math.round(amount * 100) / 100,
        currency: /^[A-Z]{3}$/.test(curRaw) ? curRaw : defaultCurrency,
        description: iDesc >= 0 ? (r[iDesc] ?? "").slice(0, 200) : "",
      });
    }
    return out.length ? out : null;
  }
  return null;
}

const dayMs = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / dayMs);

export type Payment = { id: string; date: string; amount: number; currency: string };
export type PaymentMatch = { paymentId: string; bank: BankLine | null };

/**
 * Para cada pagamento esperado (recarga anunciada, fatura), procura uma saída no extrato com o mesmo valor e moeda,
 * de `before` dias antes a `after` dias depois. Cada saída só serve um pagamento. Com `onlyCovered`, pagamentos fora do
 * período do extrato não entram no resultado (não se pode dizer que faltam).
 */
export function matchPayments(payments: Payment[], bank: BankLine[], before = 4, after = 4, onlyCovered = true): PaymentMatch[] {
  if (!bank.length) return [];
  const from = bank.reduce((m, l) => (l.date < m ? l.date : m), bank[0].date);
  const to = bank.reduce((m, l) => (l.date > m ? l.date : m), bank[0].date);
  const used = new Set<number>();
  const out: PaymentMatch[] = [];
  for (const p of [...payments].sort((a, b) => a.date.localeCompare(b.date))) {
    if (onlyCovered && (p.date < from || p.date > to)) continue;
    let best = -1;
    bank.forEach((l, i) => {
      if (used.has(i) || l.amount >= 0 || l.currency !== p.currency) return;
      if (Math.abs(Math.abs(l.amount) - p.amount) > 0.01) return;
      const d = days(p.date, l.date);
      if (d < -before || d > after) return;
      if (best < 0 || Math.abs(d) < Math.abs(days(p.date, bank[best].date))) best = i;
    });
    if (best >= 0) used.add(best);
    out.push({ paymentId: p.id, bank: best >= 0 ? bank[best] : null });
  }
  return out;
}
