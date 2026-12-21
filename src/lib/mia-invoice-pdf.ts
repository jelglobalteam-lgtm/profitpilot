/**
 * Leitura das faturas de imposto da Mia (PDF de uma página, já convertido em texto pela ponte do WhatsApp)
 * e das mensagens de saldo que ela escreve na conversa ("All left : ... = €X", "N＄=X€").
 * Funções puras: não usam a base nem a rede, para se poderem testar.
 *
 * Regra de base: o que a Mia escreve é uma afirmação, não um facto. Estas funções só extraem os números;
 * a conferência (cs-invoices.ts) refaz as contas e compara.
 */

export type MiaInvoicePdf = {
  /** Número da fatura sem espaços (ex.: WWLLYaaaammddA01-TPB). */
  number: string;
  /** Data da fatura (AAAA-MM-DD). */
  issueDate: string;
  /** "Store Name" do PDF (identificador da loja na plataforma). */
  storeName: string;
  /** Intervalo escrito no PDF, tal como está (ex.: "#2001-A - #2020-A"). */
  rangeText: string;
  orderFrom: number | null;
  orderTo: number | null;
  quantity: number | null;
  /** Descrição das linhas do resumo, juntas com " + " (normalmente só "EU Customs Duty"). */
  label: string;
  /** Valor a pagar. Quando o PDF traz uma conta ("€20-1.50-2.25=16.25") é o resultado escrito. */
  amount: number;
  /** Valor antes dos créditos, quando o PDF traz uma conta. */
  gross: number | null;
  /** Créditos descontados na própria fatura (ex.: diferenças de preço de trocas). */
  credits: number[];
  /** A conta escrita no PDF não dá o resultado escrito (diferença em euros, resultado menos conta). */
  arithmeticGap: number | null;
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (s: string) => Number(s.replace(/\s/g, "").replace(",", "."));

/** Conta simples com + e − ("50-10.49-3.29"). Devolve null se houver outra coisa. */
export function evalSimple(expr: string): number | null {
  const clean = expr.replace(/[€\s*]/g, "").replace(/−/g, "-");
  if (!/^-?\d+(\.\d+)?([+-]\d+(\.\d+)?)*$/.test(clean)) return null;
  const terms = clean.match(/[+-]?\d+(\.\d+)?/g) ?? [];
  return round2(terms.reduce((s, t) => s + Number(t), 0));
}

const isoDate = (s: string) => {
  const m = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
};

/** Lê o texto de uma fatura WIN-WIN. Devolve null se o texto não for uma fatura reconhecível. */
export function parseMiaInvoicePdf(text: string): MiaInvoicePdf | null {
  if (!/WIN-WIN\s+FULFILLMENT/i.test(text) || !/Invoice\s+No/i.test(text)) return null;
  const numberM = /Invoice\s+No\s+(WWLLY[\w]*(?:\s*-\s*TPB)?)/i.exec(text);
  const dateM = /Invoice\s+Date\s+([\d/-]+)/i.exec(text);
  if (!numberM || !dateM) return null;
  const storeM = /Store\s+Name\s+([\w-]+)/i.exec(text);
  const rangeM = /Orders\s+range\s+(.*?)\s+Orders\s+quantity\s+(\d+)/i.exec(text);
  const rangeText = rangeM ? rangeM[1].trim() : "";
  const ends = [...rangeText.matchAll(/#?(\d{3,6})/g)].map((m) => Number(m[1]));
  // Linhas do resumo: entre "Description Amount" e a nota final. Normalmente só "EU Customs Duty",
  // mas há faturas com custo de produto, taxa de serviço e "Total Amount Due".
  const block = /Description\s+Amount\s*\n([\s\S]*?)(?:\nNote:|$)/i.exec(text)?.[1] ?? "";
  const lines = block
    .split("\n")
    .map((l) => /^\s*([^€\n]*?)\s*(€[^\n]*)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ label: m[1].trim(), raw: m[2] }));
  if (lines.length === 0) return null;
  const total = lines.find((l) => /^total/i.test(l.label));
  const main = total ?? lines[lines.length - 1];
  const label = lines.map((l) => l.label).join(" + ");
  const raw = main.raw.replace(/€/g, "").replace(/\s/g, "");
  let amount: number;
  let gross: number | null = null;
  let credits: number[] = [];
  let arithmeticGap: number | null = null;
  const eq = raw.split("=");
  if (eq.length === 2) {
    amount = num(eq[1]);
    const computed = evalSimple(eq[0]);
    const terms = eq[0].match(/[+-]?\d+(\.\d+)?/g) ?? [];
    gross = terms.length ? Number(terms[0]) : null;
    credits = terms.slice(1).filter((t) => t.startsWith("-")).map((t) => round2(-Number(t)));
    if (computed != null && Number.isFinite(amount) && Math.abs(computed - amount) > 0.005) arithmeticGap = round2(amount - computed);
  } else {
    amount = num(raw);
  }
  if (!Number.isFinite(amount)) return null;
  return {
    number: numberM[1].replace(/\s/g, "").toUpperCase(),
    issueDate: isoDate(dateM[1]),
    storeName: storeM?.[1] ?? "",
    rangeText,
    orderFrom: ends.length ? Math.min(...ends) : null,
    orderTo: ends.length ? Math.max(...ends) : null,
    quantity: rangeM ? Number(rangeM[2]) : null,
    label,
    amount: round2(amount),
    gross,
    credits,
    arithmeticGap,
  };
}

export type MiaLedgerLine = {
  /** Recargas indicadas na mensagem ("100＄=90.50€"): dólares enviados e euros que a Mia creditou. */
  deposits: { usd: number; eur: number; times: number }[];
  /** Conta escrita pela Mia (lado esquerdo do "="), quando há "All left". */
  expr: string | null;
  /** Saldo que a Mia escreveu. */
  stated: number | null;
  /** Resultado da conta refeita por nós. */
  computed: number | null;
};

/**
 * Lê uma mensagem de saldo da Mia. Exemplos reais do formato:
 * "All left ：3.10+150-100=€53.10", "All left :180*2+1-30=€331", "100＄=90.50€".
 */
export function parseMiaLedgerLine(text: string): MiaLedgerLine | null {
  const t = text.replace(/：/g, ":").replace(/＄/g, "$");
  const deposits: MiaLedgerLine["deposits"] = [];
  for (const m of t.matchAll(/(\d+(?:[.,]\d+)?)\s*\$\s*(?:\*\s*(\d+))?\s*=\s*€?\s*(\d+(?:[.,]\d+)?)\s*€?/g)) {
    deposits.push({ usd: num(m[1]), eur: num(m[3]), times: m[2] ? Number(m[2]) : 1 });
  }
  const left = /All\s+left\s*:\s*([^=\n]+?)\s*=\s*\**\s*\**\s*(-?)\s*€?\s*\**\s*(-?\d+(?:[.,]\d+)?)/i.exec(t);
  if (!left && deposits.length === 0) return null;
  if (!left) return { deposits, expr: null, stated: null, computed: null };
  const expr = left[1].replace(/€/g, "").trim();
  // "180*2" = recarga repetida: multiplica antes de somar.
  const expanded = expr.replace(/(\d+(?:\.\d+)?)\s*\*\s*(\d+)/g, (_, a, b) => String(round2(Number(a) * Number(b))));
  const stated = num((left[2] || "") + left[3]);
  return { deposits, expr, stated: Number.isFinite(stated) ? round2(stated) : null, computed: evalSimple(expanded) };
}

/** Diferença contra nós numa conta de saldo da Mia: quanto o saldo escrito fica abaixo da conta certa. */
export function ledgerShortfall(l: Pick<MiaLedgerLine, "stated" | "computed">): number {
  if (l.stated == null || l.computed == null) return 0;
  const d = round2(l.computed - l.stated);
  return d > 0.005 ? d : 0;
}
