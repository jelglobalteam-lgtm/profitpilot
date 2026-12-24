import { needsNegotiation, negotiatedBaseError, type CompensationKind } from "@/lib/cs-compensation";

/**
 * Execução das compensações confirmadas pelo Emanuel na app (reembolso parcial, crédito de loja e
 * cancelamento), pela API da Shopify. Regras do ficheiro 22, 3c, e da rotina diária: só com a confirmação
 * dele, só pelo valor certo, nunca duas vezes. A rede e a base de dados entram por `CompDeps`.
 */

export type CompCase = {
  id: string;
  store: string;
  orderNumber: string;
  customerEmail: string;
  customerName: string;
  deletedAt: Date | null;
  openedAt: Date | null;
  compensation: {
    kind: CompensationKind;
    percent: number;
    amount: number;
    /** Base negociada (valor pago pelos artigos em causa); null = todos os artigos que ficaram. */
    baseAmount?: number | null;
    /** Marca "negociada pelo Emanuel" dada na app; obrigatória fora do funil ou com base negociada. */
    negotiatedAt?: Date | null;
    status: string;
    confirmedAt: Date | null;
    confirmedBy: string | null;
    attempts: number;
    startedAt: Date | null;
    /** O valor é o que o Emanuel confirmou na app (approval-seal.ts). */
    sealOk: boolean;
  } | null;
};

export type CompOrder = {
  id: string;
  name: string;
  email: string;
  currency: string;
  customerId: string | null;
  cancelled: boolean;
  fulfilled: boolean;
  openDispute: boolean;
  /** Artigos que continuam na encomenda, com descontos e sem portes. */
  itemsPaid: number;
  received: number;
  refunded: number;
  refunds: Array<{ id: string; amount: number; createdAt: Date; note: string }>;
  sales: Array<{ id: string; gateway: string; amount: number; refunded: number }>;
};

export type ShopResult = { ok: true; id: string } | { ok: false; certain: boolean; error: string };

export interface CompDeps {
  loadCase(id: string): Promise<CompCase | null>;
  readOrder(c: CompCase): Promise<CompOrder | null>;
  /** Créditos de loja dados a este cliente desde a data. Lança erro se não houver permissão para os ler. */
  readCredits(c: CompCase, order: CompOrder, since: Date): Promise<Array<{ id: string; amount: number }>>;
  /** confirmada -> em_execucao numa só operação; false se outra execução chegou primeiro. */
  reserve(c: CompCase, now: Date): Promise<boolean>;
  refund(c: CompCase, order: CompOrder, parts: Array<{ parentId: string; gateway: string; amount: number }>, note: string): Promise<ShopResult>;
  credit(c: CompCase, order: CompOrder): Promise<ShopResult>;
  cancel(c: CompCase, order: CompOrder, note: string): Promise<ShopResult>;
  /** «em_execucao» só para guardar o motivo de um resultado desconhecido: continua reservada. */
  finish(c: CompCase, status: "executada" | "confirmada" | "falhada" | "em_execucao", info: { transactionId?: string; error?: string; summary: string }, now: Date): Promise<void>;
}

/** why: o motivo sem o cabeçalho das rotinas, para mostrar no caso. */
export type CompOutcome = { done: boolean; preview?: boolean; message: string; why?: string };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const near = (a: number, b: number) => Math.abs(a - b) <= 0.01 + 1e-9;
const money = (n: number, cur: string) => `${n.toFixed(2).replace(".", ",")} ${cur}`;
export const compNote = (id: string) => `ProfitPilot caso ${id}`;

/**
 * Conta certa: parcial e crédito sobre os artigos, sem portes; cancelamento devolve tudo o que o cliente pagou.
 * Com base negociada pelo Emanuel (só alguns artigos), a percentagem é sobre essa base.
 */
export function expectedAmount(
  kind: CompensationKind,
  percent: number,
  o: Pick<CompOrder, "itemsPaid" | "received" | "refunded">,
  baseAmount: number | null = null,
) {
  if (kind === "cancelamento") return round2(o.received - o.refunded);
  if (baseAmount !== null) return round2((percent / 100) * baseAmount);
  return round2((percent / 100) * (o.itemsPaid - o.refunded));
}

/** Reparte o reembolso pelos pagamentos que ainda têm valor por devolver. */
export function splitRefund(amount: number, sales: CompOrder["sales"]) {
  const parts: Array<{ parentId: string; gateway: string; amount: number }> = [];
  let left = round2(amount);
  for (const s of sales) {
    const free = round2(s.amount - s.refunded);
    if (left <= 0 || free <= 0) continue;
    const take = Math.min(left, free);
    parts.push({ parentId: s.id, gateway: s.gateway, amount: round2(take) });
    left = round2(left - take);
  }
  return left > 0 ? null : parts;
}

export function compBlocker(c: CompCase, o: CompOrder): { fatal: boolean; why: string } | null {
  const k = c.compensation!;
  const base = k.baseAmount ?? null;
  // Fora do funil ou com base negociada, só com a marca do Emanuel: uma rotina não a pode dar.
  if (needsNegotiation(k) && !k.negotiatedAt) {
    return { fatal: false, why: "a compensação está fora do funil e não tem a marca «negociada pelo Emanuel»: só ele a pode dar, na app." };
  }
  const baseBad = negotiatedBaseError(k);
  if (baseBad) return { fatal: true, why: baseBad };
  if (o.openDispute) return { fatal: false, why: "a encomenda tem uma disputa aberta: decide o Emanuel." };
  if (o.email.trim().toLowerCase() !== c.customerEmail.trim().toLowerCase()) {
    return { fatal: false, why: `o email da encomenda (${o.email || "vazio"}) não é o do caso (${c.customerEmail}): confirmar que é o mesmo cliente.` };
  }
  if (o.cancelled) return { fatal: true, why: "a encomenda já está cancelada no Shopify." };
  if (o.refunded > 0) return { fatal: true, why: `a encomenda já tem ${money(o.refunded, o.currency)} reembolsados.` };
  if (k.kind === "cancelamento" && o.fulfilled) {
    return { fatal: true, why: "a encomenda já tem expedição: o Emanuel tem de anular o processamento antes de cancelar." };
  }
  // Limite de segurança: a base negociada nunca passa o valor pago pelos artigos que ficaram.
  if (base !== null && base > round2(o.itemsPaid - o.refunded) + 0.01) {
    return { fatal: true, why: `a base negociada (${money(base, o.currency)}) passa o valor pago pelos artigos (${money(round2(o.itemsPaid - o.refunded), o.currency)}).` };
  }
  const right = expectedAmount(k.kind, k.percent, o, base);
  if (!near(k.amount, right)) {
    return { fatal: true, why: `o valor gravado é ${money(k.amount, o.currency)} e a conta certa é ${money(right, o.currency)}.` };
  }
  if (k.kind === "credito" && !o.customerId) return { fatal: true, why: "a encomenda não tem cliente associado no Shopify." };
  if (k.kind === "reembolso_parcial" && !splitRefund(k.amount, o.sales)) {
    return { fatal: true, why: "não há pagamento na Shopify com valor suficiente para devolver." };
  }
  return null;
}

/** Procura o resultado de uma execução anterior que parou a meio. */
async function findPrevious(deps: CompDeps, c: CompCase, o: CompOrder): Promise<string | null> {
  const k = c.compensation!;
  const since = k.startedAt ?? k.confirmedAt ?? new Date(0);
  if (k.kind === "credito") {
    // A hora da Shopify pode ficar uns segundos antes da nossa: sem margem, um crédito já dado não se reconhecia.
    return (await deps.readCredits(c, o, new Date(since.getTime() - 60_000))).find((x) => near(x.amount, k.amount))?.id ?? null;
  }
  const hit = o.refunds.find((r) => r.note.includes(c.id) || (r.createdAt >= since && near(r.amount, k.amount)));
  if (hit) return hit.id;
  return k.kind === "cancelamento" && o.cancelled ? o.id : null;
}

export async function runCompensation(
  deps: CompDeps,
  input: { caseId: string; confirm?: boolean; now?: Date; /** Só registar o fim de uma tentativa interrompida. */ onlySettle?: boolean },
): Promise<CompOutcome> {
  const now = input.now ?? new Date();
  const c = await deps.loadCase(input.caseId);
  if (!c || c.deletedAt) return { done: false, message: "Caso não encontrado." };
  const k = c.compensation;
  const label = `${c.orderNumber} ${c.customerName}`.trim();
  const held = (why: string): CompOutcome => ({ done: false, message: `NÃO EXECUTADA ${label}: ${why}`, why });
  if (!k) return held("o caso não tem compensação.");
  if (!["confirmada", "em_execucao"].includes(k.status)) return held(`a compensação está «${k.status}»; só se executa depois de o Emanuel a confirmar na app.`);
  if (!k.confirmedAt || !k.confirmedBy) return held("não tem o registo da confirmação do Emanuel.");
  if (!k.sealOk) return held("o valor não é o que o Emanuel confirmou na app, ou não foi confirmado lá: ele abre o caso em Pendentes de si e confirma o valor.");
  if (k.status === "em_execucao" && k.startedAt && now.getTime() - k.startedAt.getTime() < 10 * 60_000) {
    return held("está a ser executada neste momento.");
  }

  const o = await deps.readOrder(c);
  if (!o) return held("não foi possível ler a encomenda no Shopify.");
  const what = `${k.kind === "credito" ? "Crédito de loja" : k.kind === "cancelamento" ? "Cancelamento com reembolso" : "Reembolso"} de ${money(k.amount, o.currency)} (${k.percent}%)`;

  if (k.status === "em_execucao") {
    const id = await findPrevious(deps, c, o);
    if (input.confirm !== true) {
      return { done: false, preview: true, message: `${label}: uma execução anterior parou a meio; ${id ? `já existe no Shopify (${id}), falta registar` : "nada foi emitido, volta a confirmada"}. Repetir com confirm=true.` };
    }
    if (id) {
      await deps.finish(c, "executada", { transactionId: id, summary: `${what} confirmado no Shopify (${id}) depois de uma execução interrompida.` }, now);
      return { done: true, message: `REGISTADA ${label}: ${what} já existia no Shopify.` };
    }
    // Fica com a mesma confirmação: uma nova tentativa leva a mesma chave e o Shopify não a repete.
    const why = "A tentativa anterior parou a meio e nada saiu no Shopify.";
    await deps.finish(c, "confirmada", { error: why, summary: `${what}: ${why}` }, now);
    return { ...held("a execução anterior não emitiu nada; voltou a confirmada. Executar de novo."), why };
  }

  if (input.onlySettle) return held("não há nenhuma tentativa a meio.");
  const blocked = compBlocker(c, o);
  if (blocked) {
    if (blocked.fatal && input.confirm === true) {
      await deps.finish(c, "falhada", { error: blocked.why, summary: `${what} não executado: ${blocked.why}` }, now);
    }
    return held(blocked.why);
  }
  // Um reembolso repetido vê-se na encomenda; um crédito só se vê na conta do cliente.
  if (k.kind === "credito") {
    let given: Array<{ id: string; amount: number }>;
    try {
      given = await deps.readCredits(c, o, c.openedAt ?? new Date(0));
    } catch (e) {
      return held(`não foi possível ver se o crédito já tinha sido dado (${e instanceof Error ? e.message : "sem resposta"}).`);
    }
    const same = given.find((x) => near(x.amount, k.amount));
    if (same) {
      const why = `o cliente já recebeu um crédito de ${money(same.amount, o.currency)} depois de o caso abrir (${same.id}).`;
      // Fica «falhada», como um reembolso já feito: o caso mostra o motivo em vez de parecer a caminho.
      if (input.confirm === true) await deps.finish(c, "falhada", { error: why, summary: `${what} não executado: ${why}` }, now);
      return held(why);
    }
  }
  if (input.confirm !== true) {
    return { done: false, preview: true, message: `PRÉ-VISUALIZAÇÃO (nada executado) ${label}: ${what}, confirmado pelo Emanuel. O cliente recebe a notificação da Shopify. Repetir com confirm=true.` };
  }
  if (!(await deps.reserve(c, now))) return held("outra execução já a está a tratar ou o caso mudou.");

  const note = compNote(c.id);
  const r =
    k.kind === "credito"
      ? await deps.credit(c, o)
      : k.kind === "cancelamento"
        ? await deps.cancel(c, o, note)
        : await deps.refund(c, o, splitRefund(k.amount, o.sales)!, note);
  if (r.ok) {
    await deps.finish(c, "executada", { transactionId: r.id, summary: `${what} executado no Shopify (${r.id}), com notificação ao cliente.` }, now);
    return { done: true, message: `EXECUTADA ${label}: ${what} (${r.id}). A resposta do caso já pode ser enviada.` };
  }
  if (!r.certain) {
    const why = `A ligação ao Shopify caiu a meio (${r.error}) e não se sabe se ficou feita. Nada se repete.`;
    await deps.finish(c, "em_execucao", { error: why, summary: `${what}: ${why}` }, now);
    return held(`a ligação à Shopify falhou a meio (${r.error}). Não repetir: a execução seguinte lê o Shopify e regista o que aconteceu.`);
  }
  // Uma recusa não se repete sozinha: fica no caso, com o motivo, até ele carregar outra vez no botão.
  const why = `a Shopify recusou (${r.error}).`;
  await deps.finish(c, "falhada", { error: why, summary: `${what} não executado: ${why}` }, now);
  return held(why);
}
