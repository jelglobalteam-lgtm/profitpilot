import { euCustomsFeePerOrderEurForDay } from "@/lib/eu-category-fees-types";
import { matchPayments } from "@/lib/bank-statement";
export const INVOICE_KINDS = ["mia_imposto", "mia_recarga", "agencia_google"] as const;
/** Identificador da loja RivaSylt IT nas faturas da Mia ("Store Name" no PDF). */
export const RIVASYLT_IT_STORE_ID = "7ff85d-50";
/** As faturas da Mia desta loja contam a partir de 19/09/2026; as anteriores não se aplicam. */
export const MIA_INVOICES_FROM = "20260919";
/**
 * Lojas cujas faturas da Mia não se conferem (decisão do Emanuel, 20/12/2026: só as lojas ativas ou recentes,
 * sem retroativos). As faturas entram na mesma, porque o saldo pré-pago é um só para todas as lojas.
 */
export const MIA_STORES_NOT_CHECKED = ["vb41je-1c", "cvdjph-i1", "j1tn5d-q0"];
const isChecked = (i: { storeName?: string }) => !MIA_STORES_NOT_CHECKED.includes(i.storeName ?? "");

/** Número de fatura (WWLLYaaaammdd...) dentro do período que conta. */
export function isInvoiceInScope(number: string): boolean {
  const m = /^WWLLY(\d{8})/i.exec(number);
  return !m || m[1] >= MIA_INVOICES_FROM;
}

/** Recarga que é na verdade o saldo que a Mia indica numa data: já inclui as faturas anteriores. */
export const isOpeningBalance = (i: { kind: string; number: string }) => i.kind === "mia_recarga" && /^saldo anterior/i.test(i.number);

export type InvoiceKind = (typeof INVOICE_KINDS)[number];

export const INVOICE_KIND_LABEL: Record<InvoiceKind, string> = {
  mia_imposto: "Mia, imposto UE",
  mia_recarga: "Mia, recarga de saldo",
  agencia_google: "Agência Google (10%)",
};

export type AgencyLine = {
  label: string;
  spend: number;
  fee: number;
  /** Conta Google Ads (só dígitos) e período da linha (AAAA-MM-DD), quando a fatura os traz. */
  account?: string;
  from?: string | null;
  to?: string | null;
  /** Gasto dessa conta nesse período, lido da app (sync da API Google Ads). */
  appSpend?: number | null;
};

/** Faturas da agência lidas sozinhas do WhatsApp a partir desta data (AAAA-MM-DD). As anteriores conferiram-se à mão a 20/12/2026. */
export const AGENCY_WHATSAPP_FROM = "2026-11-01";

export type InvoiceView = {
  id: string;
  kind: InvoiceKind;
  number: string;
  issueDate: string;
  dueDate: string | null;
  currency: string;
  amount: number;
  paid: boolean;
  quantity: number | null;
  orderFrom: number | null;
  orderTo: number | null;
  miaBalance: number | null;
  periodFrom: string | null;
  periodTo: string | null;
  lines: AgencyLine[];
  notes: string;
  /** Gasto Google Ads da app no período da fatura (só agência). */
  appSpend: number | null;
  /** Loja da fatura da Mia ("Store Name" do PDF). Os números de encomenda repetem-se entre lojas. */
  storeName?: string;
  /** Intervalo tal como vem no PDF (ex.: "#2001-A - #2020-A"), com as letras das partes. */
  rangeText?: string;
  /** Linhas do resumo do PDF (normalmente só "EU Customs Duty"). */
  label?: string;
};

/** Descrição normal de uma fatura de imposto da Mia. Outra descrição quer dizer que cobra outra coisa. */
export const MIA_TAX_LABEL = "EU Customs Duty";

/** `ask`: mensagem (em inglês) para o fornecedor; o aviso só sai depois de o Emanuel a enviar. */
export type InvoiceIssue = {
  invoiceId: string;
  level: "alto" | "medio";
  message: string;
  to?: "Mia" | "agência";
  ask?: string;
  /** Estado da conversa com a Mia sobre esta diferença (só nos pedidos à Mia). */
  mia?: MiaAskStatus;
};

export type MiaAskState = "por_reportar" | "por_aprovar" | "aprovada" | "reportado" | "respondido";
export type MiaAskStatus = { state: MiaAskState; text: string; reply?: string };

/**
 * Estado de um pedido à Mia numa frase curta, a partir da mensagem da fila do WhatsApp que o leva e das mensagens
 * dela no grupo. A resposta mostrada é a primeira mensagem de texto dela depois do envio (cortada), para o
 * Emanuel ver o que ela disse; a diferença desaparece sozinha quando os dados mostram que ficou resolvida.
 */
export function miaAskStatus(
  out: { status: string; sentAt?: string | null; approvedAt?: string | null } | null,
  replies: { at: string; text: string }[],
): MiaAskStatus {
  const dm = (iso: string) => new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });
  if (!out || out.status === "cancelada" || out.status === "falhou") return { state: "por_reportar", text: "Por reportar à Mia (a mensagem prepara-se sozinha)" };
  if (out.status === "por_aprovar") return { state: "por_aprovar", text: "Mensagem à Mia por aprovar na página WhatsApp" };
  if (!out.sentAt) return { state: "aprovada", text: "Aprovada, segue para a Mia na próxima leitura do WhatsApp" };
  const sent = out.sentAt;
  const reply = [...replies].sort((a, b) => a.at.localeCompare(b.at)).find((r) => r.at > sent && r.text.trim());
  if (!reply) return { state: "reportado", text: `Reportado à Mia a ${dm(sent)}, a aguardar resposta` };
  const t = reply.text.trim().replace(/\s+/g, " ");
  return { state: "respondido", text: `Reportado a ${dm(sent)}. Mia respondeu a ${dm(reply.at)}`, reply: t.length > 140 ? `${t.slice(0, 139)}…` : t };
}

const eur = (n: number, c = "EUR") => `${n.toFixed(2)} ${c === "EUR" ? "€" : c}`;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Saldo pré-pago de impostos: recargas menos faturas de imposto, por ordem de data. */
export function prepaidBalance(invoices: InvoiceView[]): number {
  const sorted = [...invoices].sort((a, b) => a.issueDate.localeCompare(b.issueDate));
  let run = 0;
  for (const i of sorted) {
    if (isOpeningBalance(i)) run = i.amount;
    else if (i.kind === "mia_recarga") run += i.amount;
    else if (i.kind === "mia_imposto") run -= i.amount;
  }
  return round2(run);
}

/** Dias, a contar da data da fatura, em que se procura o pagamento no extrato (o mesmo prazo de markAgencyPaidFromBank). */
const AGENCY_PAYMENT_DAYS = 14;

/** `bankUntil`: último dia (AAAA-MM-DD) coberto pelos extratos recebidos; null quando ainda não chegou nenhum. */
export function checkInvoices(invoices: InvoiceView[], now = Date.now(), bankUntil: string | null = null): InvoiceIssue[] {
  const out: InvoiceIssue[] = [];
  const sorted = [...invoices].sort((a, b) => a.issueDate.localeCompare(b.issueDate));
  const seen = new Map<string, InvoiceView>();
  const mia = sorted.filter((i) => i.kind === "mia_imposto" && isChecked(i));
  // Só se avisa de diferenças contra o Emanuel. Quando há mensagem para o fornecedor, o aviso só sai depois de a enviar.
  const ask = (invoiceId: string, level: "alto" | "medio", message: string, to: "Mia" | "agência", text: string) =>
    out.push({ invoiceId, level, message, to, ask: text });
  for (const inv of sorted) {
    const dupKey = `${inv.kind}:${inv.number}`;
    if (seen.has(dupKey)) out.push({ invoiceId: inv.id, level: "alto", message: `A fatura ${inv.number} está registada duas vezes.` });
    seen.set(dupKey, inv);

    // O saldo da Mia confere-se pelas mensagens de saldo dela (ledgerIssues e miaLedgerBalance), não somando faturas:
    // as faturas de todas as lojas saem do mesmo saldo e as recargas só se conhecem pelo que ela escreve.
    if (inv.kind === "mia_imposto" && isChecked(inv)) {
      if (inv.quantity && inv.quantity > 0) {
        const rate = round2(inv.amount / inv.quantity);
        const expected = euCustomsFeePerOrderEurForDay(inv.issueDate.slice(0, 10));
        if (rate > expected + 0.001 && (!inv.label || inv.label === MIA_TAX_LABEL)) {
          ask(inv.id, "alto", `${inv.number}: ${eur(rate)} por encomenda, acima da tarifa de ${eur(expected)}.`, "Mia",
            `Hi Mia, invoice ${inv.number} charges ${rate.toFixed(2)} EUR per order, but we expected ${expected.toFixed(2)} EUR. Could you please confirm the rate applied and send the settlement list?`);
        }
        if (inv.orderFrom != null && inv.orderTo != null) {
          const span = inv.orderTo - inv.orderFrom + 1;
          if (span < inv.quantity) {
            ask(inv.id, "alto", `${inv.number}: a fatura cobra ${inv.quantity} encomendas e o intervalo #${inv.orderFrom} a #${inv.orderTo} só tem ${span} números.`, "Mia",
              `Hi Mia, invoice ${inv.number} charges ${inv.quantity} orders but the range #${inv.orderFrom} to #${inv.orderTo} only has ${span}. Could you please send the settlement list so we can check?`);
          }
        }
      }
      // Intervalos sobrepostos são normais: a Mia processa partes da mesma encomenda em dias diferentes
      // (parte C num dia, parte B no seguinte). Só o mesmo intervalo exato, na mesma loja, é sinal de cobrança dupla.
      for (const other of mia) {
        if (other.id === inv.id || other.issueDate > inv.issueDate || other.number === inv.number) continue;
        if ((other.storeName ?? "") !== (inv.storeName ?? "") || !inv.rangeText || other.rangeText !== inv.rangeText) continue;
        ask(inv.id, "alto", `${inv.number}: cobra o mesmo intervalo (${inv.rangeText}) que a fatura ${other.number}, da mesma loja. Pode ser a mesma encomenda cobrada duas vezes.`, "Mia",
          `Hi Mia, invoice ${inv.number} charges the same orders (${inv.rangeText}) as invoice ${other.number}. Could you please check whether these orders were charged twice?`);
      }
      if (inv.label && inv.label !== MIA_TAX_LABEL) {
        out.push({ invoiceId: inv.id, level: "medio", message: `${inv.number}: a fatura não é só imposto (${inv.label}). Confirmar cada linha antes de pagar.` });
      }
    }
    if (inv.kind === "agencia_google") {
      for (const l of inv.lines) {
        if (l.fee > round2(l.spend * 0.1) + 0.011) {
          ask(inv.id, "alto", `${inv.number}, ${l.label}: 10% de ${eur(l.spend, inv.currency)} são ${eur(round2(l.spend * 0.1), inv.currency)} e a fatura cobra ${eur(l.fee, inv.currency)}.`, "agência",
            `Hi, on invoice ${inv.number} the line "${l.label}" charges ${l.fee.toFixed(2)} ${inv.currency}, but 10% of ${l.spend.toFixed(2)} ${inv.currency} is ${round2(l.spend * 0.1).toFixed(2)} ${inv.currency}. Could you please review it?`);
        }
      }
      // Gasto de cada linha contra o gasto da mesma conta, no mesmo período, na app. Diferenças de cêntimos são normais (acertos do Google).
      for (const l of inv.lines) {
        if (l.appSpend == null || l.spend <= 0) continue;
        const over = round2(l.spend - l.appSpend);
        if (over > 1 && over / l.spend > 0.01) {
          ask(inv.id, "medio", `${inv.number}, ${l.label}: a agência fatura sobre ${eur(l.spend, inv.currency)} e a app tem ${eur(l.appSpend, inv.currency)} de gasto nessa conta e período.`, "agência",
            `Hi, on invoice ${inv.number} the line "${l.label}" bills 10% on ${l.spend.toFixed(2)} ${inv.currency}, but the Google Ads account shows ${l.appSpend.toFixed(2)} ${inv.currency} for the same period. Could you please confirm the figures?`);
        }
      }
      const feeSum = round2(inv.lines.reduce((s, l) => s + l.fee, 0));
      const spendSum = round2(inv.lines.reduce((s, l) => s + l.spend, 0));
      if (inv.lines.length && inv.amount > feeSum + 0.011) {
        ask(inv.id, "alto", `${inv.number}: as comissões somam ${eur(feeSum, inv.currency)} e o total a pagar é ${eur(inv.amount, inv.currency)}.`, "agência",
          `Hi, invoice ${inv.number} lists fees of ${feeSum.toFixed(2)} ${inv.currency} but the total to pay is ${inv.amount.toFixed(2)} ${inv.currency}. Could you please review it?`);
      }
      if (inv.lines.length && inv.amount > round2(spendSum * 0.1) + 0.02) {
        ask(inv.id, "medio", `${inv.number}: 10% do gasto total (${eur(spendSum, inv.currency)}) seriam ${eur(round2(spendSum * 0.1), inv.currency)}; o total a pagar é ${eur(inv.amount, inv.currency)}.`, "agência",
          `Hi, 10% of the total ad spend on invoice ${inv.number} (${spendSum.toFixed(2)} ${inv.currency}) is ${round2(spendSum * 0.1).toFixed(2)} ${inv.currency}, but the total to pay is ${inv.amount.toFixed(2)} ${inv.currency}. Could you please review it?`);
      }
      if (inv.appSpend != null && spendSum > 0 && spendSum > inv.appSpend && (spendSum - inv.appSpend) / spendSum > 0.03) {
        ask(inv.id, "medio", `${inv.number}: o gasto de Google Ads na app é ${eur(inv.appSpend, inv.currency)} e a agência fatura sobre ${eur(spendSum, inv.currency)}.`, "agência",
          `Hi, invoice ${inv.number} bills 10% on an ad spend of ${spendSum.toFixed(2)} ${inv.currency}, but our Google Ads account shows ${inv.appSpend.toFixed(2)} ${inv.currency} for the same period. Could you please confirm the figures?`);
      }
    }
    if (!inv.paid && inv.dueDate && inv.kind !== "mia_recarga") {
      const days = Math.floor((now - new Date(inv.dueDate).getTime()) / 86_400_000);
      if (days >= 0 && inv.kind === "agencia_google") {
        // Só se diz que falta pagar quando o extrato já cobre o prazo de pagamento e não o mostra. Até lá não se sabe.
        const searched = new Date(new Date(inv.issueDate).getTime() + AGENCY_PAYMENT_DAYS * 86_400_000).toISOString().slice(0, 10);
        out.push(
          bankUntil && bankUntil >= searched
            ? { invoiceId: inv.id, level: "alto", message: `${inv.number} venceu há ${days} dia(s) e não está paga: a agência pausa as campanhas Google se não for paga.` }
            : { invoiceId: inv.id, level: "medio", message: `${inv.number} (${eur(inv.amount, inv.currency)}) à espera de confirmação do pagamento: o extrato do banco ainda não chegou a estas datas.` },
        );
      }
    }
  }
  // Lacunas: encomendas entre intervalos de faturas da Mia que não estão cobertas por nenhuma fatura importada.
  // Por loja: cada loja tem a sua numeração de encomendas.
  const byStore = new Map<string, InvoiceView[]>();
  for (const i of mia) {
    if (i.orderFrom == null || i.orderTo == null) continue;
    // Lojas fora da UE (tarifa 0): há encomendas sem imposto, logo sem fatura. Uma lacuna aí não diz nada.
    if (mia.every((o) => (o.storeName ?? "") !== (i.storeName ?? "") || o.amount === 0)) continue;
    const k = i.storeName ?? "";
    byStore.set(k, [...(byStore.get(k) ?? []), i]);
  }
  for (const [store, list] of byStore) {
    const ranged = [...list].sort((a, b) => (a.orderFrom as number) - (b.orderFrom as number));
    let reach: InvoiceView | null = null;
    for (const inv of ranged) {
      if (reach && (inv.orderFrom as number) > (reach.orderTo as number) + 1) {
        const from = (reach.orderTo as number) + 1;
        const to = (inv.orderFrom as number) - 1;
        out.push({
          invoiceId: inv.id,
          level: "alto",
          message: `Faltam faturas da Mia das encomendas #${from}${to > from ? ` a #${to}` : ""}${store ? ` (loja ${store})` : ""}, entre ${reach.number} e ${inv.number}. Confirmar com a Mia se houve imposto nessas encomendas.`,
        });
      }
      if (!reach || (inv.orderTo as number) > (reach.orderTo as number)) reach = inv;
    }
  }
  return out;
}

/**
 * Saldo pré-pago de impostos a partir da última mensagem de saldo da Mia ("All left ..."), que já desconta as faturas
 * de todas as lojas. `ourErrors`: soma do que as contas dela deram a menos do que a conta certa (dinheiro nosso).
 */
export type MiaLedgerBalance = { at: string; stated: number; computed: number; ourErrors: number };
export function miaLedgerBalance(notes: MiaLedgerNoteView[]): MiaLedgerBalance | null {
  if (!notes.length) return null;
  const last = [...notes].sort((a, b) => a.at.localeCompare(b.at))[notes.length - 1];
  const ourErrors = round2(notes.reduce((s, n) => s + Math.max(0, round2(n.computed - n.stated)), 0));
  return { at: last.at, stated: last.stated, computed: last.computed, ourErrors };
}

/** Movimento que entrou depois da última conta da Mia: recarga (positivo) ou fatura (negativo). */
export type MiaBalanceMove = { date: string; label: string; amount: number };
export type MiaBalanceEstimate = { value: number; moves: MiaBalanceMove[] };

/** As datas das faturas da Mia são o dia na China. */
const chinaDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
const ptDay = (iso: string) => new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });

/**
 * Saldo estimado: a última conta da Mia mais as recargas e menos as faturas que entraram depois dela.
 * Faturas do próprio dia da conta só contam se o valor não estiver nas contas que ela escreveu nesse dia.
 * Devolve null quando não entrou nada depois (o saldo dela é o atual).
 */
export function estimateMiaBalance(notes: MiaLedgerNoteView[], invoices: InvoiceView[]): MiaBalanceEstimate | null {
  const last = miaLedgerBalance(notes);
  if (!last) return null;
  const lastDay = chinaDay(last.at);
  const accounted = notes
    .filter((n) => chinaDay(n.at) === lastDay)
    .map((n) => (n.expr.match(/-\s*\d+(?:\.\d+)?/g) ?? []).map((t) => Number(t.replace(/[-\s]/g, ""))));
  /** Quantas vezes o valor aparece na conta desse dia que mais o repete (as contas do dia repetem-se umas às outras). */
  const timesIn = (amount: number) => Math.max(0, ...accounted.map((terms) => terms.filter((t) => Math.abs(t - amount) < 0.005).length));
  const seen = new Map<string, number>();
  const moves: (MiaBalanceMove & { at: string })[] = [];
  for (const i of [...invoices].sort((a, b) => a.issueDate.localeCompare(b.issueDate))) {
    if (i.amount === 0 || isOpeningBalance(i)) continue;
    if (i.kind === "mia_recarga" && i.issueDate > last.at) {
      moves.push({ at: i.issueDate, date: ptDay(i.issueDate), label: "Recarga", amount: i.amount });
    } else if (i.kind === "mia_imposto") {
      const day = i.issueDate.slice(0, 10);
      if (day < lastDay) continue;
      if (day === lastDay) {
        const k = i.amount.toFixed(2);
        const n = (seen.get(k) ?? 0) + 1;
        seen.set(k, n);
        if (n <= timesIn(i.amount)) continue;
      }
      moves.push({ at: i.issueDate, date: ptDay(i.issueDate), label: "Fatura", amount: -i.amount });
    }
  }
  if (!moves.length) return null;
  return { value: round2(last.stated + moves.reduce((s, m) => s + m.amount, 0)), moves: moves.map(({ date, label, amount }) => ({ date, label, amount })) };
}

/** Aviso de saldo negativo: o saldo estimado quando entrou algo depois da última conta da Mia; senão, o que ela escreveu. */
export function miaBalanceIssues(b: MiaLedgerBalance | null, estimate: MiaBalanceEstimate | null = null): InvoiceIssue[] {
  if (b && estimate) {
    if (estimate.value >= 0) return [];
    return [{ invoiceId: "", level: "alto", message: `O saldo pré-pago de impostos da Mia está negativo (${eur(estimate.value)}, estimativa da app). Falta uma recarga. Última conta dela: ${eur(b.stated)} a ${ptDay(b.at)}.` }];
  }
  if (!b || b.stated >= 0) return [];
  const d = new Date(b.at).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" });
  return [{ invoiceId: "", level: "alto", message: `O saldo pré-pago de impostos da Mia está negativo (${eur(b.stated)} na última conta dela, de ${d}). Falta uma recarga, ou uma recarga já feita ainda não foi creditada.` }];
}

/** Mensagem de saldo da Mia ("All left ...") guardada pela app, com a conta refeita por nós. */
export type MiaLedgerNoteView = { at: string; expr: string; stated: number; computed: number };

/** A Mia escreve o saldo depois de cada fatura. Se a conta dela der menos do que a conta certa, é dinheiro nosso. */
export function ledgerIssues(notes: MiaLedgerNoteView[]): InvoiceIssue[] {
  return notes
    .filter((n) => round2(n.computed - n.stated) > 0.005)
    .map((n) => {
      const d = new Date(n.at).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" });
      const en = new Date(n.at).toLocaleDateString("en-GB", { timeZone: "Europe/Lisbon" });
      const diff = round2(n.computed - n.stated);
      return {
        invoiceId: "",
        level: "alto" as const,
        message: `Saldo da Mia de ${d}: a conta "${n.expr}" dá ${eur(n.computed)} e ela escreveu ${eur(n.stated)} (${eur(diff)} contra nós).`,
        to: "Mia" as const,
        ask: `Hi Mia, in the balance you sent on ${en} ("${n.expr}") the result should be ${n.computed.toFixed(2)} EUR, but it shows ${n.stated.toFixed(2)} EUR. Could you please correct the balance by ${diff.toFixed(2)} EUR?`,
      };
    });
}

/** Intervalos de importação: Mia de 3 em 3 dias, agência Google semanal. */
export const MIA_IMPORT_DAYS = 3;
export const GOOGLE_IMPORT_DAYS = 7;

/** Avisos de faturas por importar, a partir da data da última fatura registada de cada tipo. */
export function missingInvoiceAlerts(invoices: InvoiceView[], now = Date.now()): InvoiceIssue[] {
  const out: InvoiceIssue[] = [];
  const check = (kind: InvoiceKind, days: number, label: string) => {
    const dates = invoices.filter((i) => i.kind === kind).map((i) => new Date(i.issueDate).getTime());
    const last = dates.length ? Math.max(...dates) : null;
    const age = last == null ? null : Math.floor((now - last) / 86_400_000);
    if (age == null) out.push({ invoiceId: "", level: "alto", message: `Ainda não importou nenhuma ${label}.` });
    else if (age >= days) out.push({ invoiceId: "", level: "alto", message: `Não chega nenhuma ${label} há ${age} dias. Ver se a ponte do WhatsApp está a ler e se o fornecedor a enviou.` });
  };
  // As faturas da Mia entram sozinhas pela ponte do WhatsApp; se não chega nenhuma, a ponte ou a Mia pararam.
  check("mia_imposto", MIA_IMPORT_DAYS, "fatura de imposto da Mia");
  check("agencia_google", GOOGLE_IMPORT_DAYS, "fatura da agência Google");
  return out;
}

/** Recarga que a Mia diz ter recebido, com o valor em dólares tirado do registo ("… 100 USD …"). */
export type RechargeView = { id: string; date: string; usd: number; eur: number };

/**
 * Recargas anunciadas pela Mia sem saída correspondente no extrato do banco (mesmo valor em USD, até 4 dias antes
 * ou 1 dia depois do anúncio). Só se avalia o período coberto pelo extrato.
 */
export function bankRechargeIssues(recharges: RechargeView[], matches: { paymentId: string; found: boolean }[]): InvoiceIssue[] {
  const byId = new Map(recharges.map((r) => [r.id, r]));
  return matches
    .filter((m) => !m.found)
    .map((m) => byId.get(m.paymentId))
    .filter((r): r is RechargeView => !!r)
    .map((r) => ({
      invoiceId: r.id,
      level: "alto" as const,
      message: `A Mia anunciou a ${r.date} uma recarga de ${r.usd} USD (${eur(r.eur)}) e o extrato do banco não tem nenhum pagamento desse valor nesses dias. Confirmar se o pagamento existiu ou se a recarga está repetida.`,
    }));
}

/**
 * O que o ecrã de faturas pede ao Emanuel, e só isso: dinheiro (fatura da agência vencida, saldo da Mia negativo)
 * e pedidos à Mia, que seguem juntos numa só mensagem pela fila do WhatsApp (ele aprova no separador Mia).
 * O resto (lacunas, faturas por chegar, pedidos à agência, descrições diferentes) é trabalho da rotina e do Chefe.
 */
export type InvoiceActions = { pay: InvoiceIssue[]; miaAsks: InvoiceIssue[]; others: InvoiceIssue[] };
export const isPayIssue = (i: InvoiceIssue) => /^O saldo pré-pago de impostos da Mia está negativo|venceu há \d+ dia/.test(i.message);
export function invoiceActions(issues: InvoiceIssue[]): InvoiceActions {
  const pay = issues.filter(isPayIssue);
  const miaAsks = issues.filter((i) => !isPayIssue(i) && i.to === "Mia" && i.ask);
  const others = issues.filter((i) => !isPayIssue(i) && !(i.to === "Mia" && i.ask));
  return { pay, miaAsks, others };
}

/** Uma só mensagem à Mia com todos os pedidos (em inglês) e o mesmo em português, para o Emanuel aprovar. */
export function miaAskMessage(asks: InvoiceIssue[]): { text: string; textPt: string } | null {
  if (!asks.length) return null;
  if (asks.length === 1) return { text: asks[0].ask as string, textPt: `Olá Mia, ${lower(asks[0].message)}` };
  const body = (s: string) => s.replace(/^Hi( Mia)?,\s*/i, "").replace(/^./, (c) => c.toUpperCase());
  return {
    text: `Hi Mia, could you please check the following points?\n${asks.map((i, n) => `${n + 1}. ${body(i.ask as string)}`).join("\n")}`,
    textPt: `Olá Mia, pode verificar estes pontos?\n${asks.map((i, n) => `${n + 1}. ${i.message}`).join("\n")}`,
  };
}
const lower = (s: string) => s.replace(/^./, (c) => c.toLowerCase());

/**
 * Recargas da Mia contra o extrato do banco. Uma recarga só pode ser creditada depois de enviada: procura-se a saída
 * até 4 dias antes do anúncio (nunca depois). Quem recebe as recargas não fica escrito em lado nenhum: aprende-se do
 * destinatário mais frequente das saídas que correspondem aos anúncios. Uma saída posterior para esse destinatário,
 * com mais de um dia e sem anúncio que lhe corresponda, é uma recarga por creditar e vira um pedido à Mia.
 */
export function rechargeBankCheck(
  recharges: RechargeView[],
  bank: { date: string; amount: number; currency: string; description: string }[],
  now: number,
): {
  matches: { paymentId: string; found: boolean }[];
  uncredited: InvoiceIssue[];
  /** Saídas do banco para quem recebe as recargas, com a recarga anunciada que lhes corresponde (ou nenhuma). */
  payments: { date: string; usd: number; rechargeId: string | null }[];
} {
  const pays = recharges.map((r) => ({ id: r.id, date: r.date, amount: r.usd, currency: "USD" }));
  const first = matchPayments(pays, bank, 4, 0);
  const count = new Map<string, number>();
  for (const m of first) if (m.bank) count.set(m.bank.description, (count.get(m.bank.description) ?? 0) + 1);
  const payee = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!payee) return { matches: first.map((m) => ({ paymentId: m.paymentId, found: !!m.bank })), uncredited: [], payments: [] };
  const toPayee = bank.filter((l) => l.description === payee);
  const second = matchPayments(pays, toPayee, 4, 0);
  const used = new Set(second.filter((m) => m.bank).map((m) => m.bank));
  // Só depois da última recarga já creditada: as antigas, de antes de a Mia escrever as recargas assim, não contam.
  const start = [...used].reduce((m, l) => (l && l.date.slice(0, 10) > m ? l.date.slice(0, 10) : m), "");
  const limit = new Date(now - 86_400_000).toISOString().slice(0, 10);
  const uncredited = toPayee
    .filter((l) => l.amount < 0 && l.currency === "USD" && !used.has(l) && l.date.slice(0, 10) > start && l.date.slice(0, 10) <= limit)
    .map((l) => {
      const usd = Math.abs(l.amount);
      const d = new Date(`${l.date.slice(0, 10)}T12:00:00Z`);
      const pt = d.toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" });
      const en = d.toLocaleDateString("en-GB", { timeZone: "Europe/Lisbon" });
      return {
        invoiceId: "",
        level: "alto" as const,
        message: `Recarga de ${usd} USD enviada a ${pt} que ainda não aparece no saldo da Mia.`,
        to: "Mia" as const,
        ask: `Hi Mia, on ${en} we sent a top-up of ${usd} USD, but it does not appear in your balance yet. Could you please confirm it was credited?`,
      };
    });
  const byLine = new Map(second.filter((m) => m.bank).map((m) => [m.bank, m.paymentId]));
  const payments = toPayee
    .filter((l) => l.amount < 0 && l.currency === "USD")
    .map((l) => ({ date: l.date.slice(0, 10), usd: Math.abs(l.amount), rechargeId: byLine.get(l) ?? null }));
  return { matches: second.map((m) => ({ paymentId: m.paymentId, found: !!m.bank })), uncredited, payments };
}
