import { amountConfirmed, eur as euros } from "@/lib/cost-guard-core";
import type { CsStoreKey } from "@/lib/cs-types";

/** Compensações que a rotina pode executar no Shopify, depois de o Emanuel as confirmar na app. */
export const COMPENSATION_KINDS = ["reembolso_parcial", "credito", "cancelamento"] as const;
export type CompensationKind = (typeof COMPENSATION_KINDS)[number];

/** proposta: escrita pela rotina; confirmada: o Emanuel confirmou; em_execucao: a rotina reservou-a; executada; falhada. */
export const COMPENSATION_STATUSES = ["proposta", "confirmada", "em_execucao", "executada", "falhada"] as const;
export type CompensationStatus = (typeof COMPENSATION_STATUSES)[number];

/** Percentagens do funil: reembolso 10, 20 ou 30%; crédito 50, 75 ou 100%; cancelamento reembolsa 100%. */
const ALLOWED: Record<CompensationKind, number[]> = {
  reembolso_parcial: [10, 20, 30],
  credito: [50, 75, 100],
  cancelamento: [100],
};

/**
 * Nomes que as rotinas também escrevem para o mesmo tipo. "reembolso" é um reembolso no método original
 * (parcial ou integral conforme a percentagem): passa a "reembolso_parcial" em vez de bloquear a aprovação.
 */
const KIND_ALIASES: Record<string, CompensationKind> = {
  reembolso: "reembolso_parcial",
  reembolso_parcial: "reembolso_parcial",
  credito: "credito",
  cancelamento: "cancelamento",
};

/** Tipo reconhecido (com os nomes alternativos), ou null se não for nenhum dos três. */
export function normalizeCompensationKind(kind: string): CompensationKind | null {
  return KIND_ALIASES[String(kind ?? "").trim().toLowerCase()] ?? null;
}

/** Todos os nomes gravados que correspondem ao mesmo tipo (para filtros na base de dados). */
export function compensationKindAliases(kind: CompensationKind): string[] {
  return Object.keys(KIND_ALIASES).filter((k) => KIND_ALIASES[k] === kind);
}

export type CompensationView = {
  kind: CompensationKind;
  percent: number;
  /** Valor em euros calculado pela rotina a partir da encomenda; só serve para mostrar e confirmar. */
  amount: number;
  /**
   * Base negociada: valor pago pelos artigos em causa, quando a percentagem não é sobre todos os artigos
   * da encomenda (ex.: 40% de dois pares). null = base normal (todos os artigos que ficaram).
   */
  baseAmount: number | null;
  /** Que artigos formam a base negociada, em poucas palavras. */
  baseNote: string;
  /** Marca "negociada pelo Emanuel": quando a deu na app. null = sem marca. */
  negotiatedAt: string | null;
  status: CompensationStatus;
  /** Início da última tentativa. */
  startedAt: string | null;
  executedAt: string | null;
  transactionId: string;
  error: string;
  /** O que falta ao Emanuel fazer nesta compensação, ou null (compensation-hold.ts, compensationNeeds). */
  hold: string | null;
};

/**
 * Erros que impedem a confirmação. Uma percentagem fora do funil NÃO impede (decisão do Emanuel, 03/12/2026):
 * se é ele a confirmá-la, segue; outOfFunnel só o avisa no momento de confirmar.
 */
export function compensationError(kind: string, percent: number, store: CsStoreKey): string | null {
  const k = normalizeCompensationKind(kind);
  if (!k) {
    return `Tipo de compensação inválido («${kind}»). A rotina tem de gravar reembolso_parcial, credito ou cancelamento.`;
  }
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) return "Percentagem inválida: tem de estar entre 1 e 100%.";
  if (k === "cancelamento" && percent !== 100) return "O cancelamento reembolsa sempre 100%.";
  if (k === "credito" && store === "alma-vicentina") return "A Alma Vicentina não tem crédito de loja.";
  return null;
}

/** Aviso quando a percentagem não é do funil. */
export function outOfFunnel(kind: string, percent: number): string | null {
  const k = normalizeCompensationKind(kind);
  const allowed = k ? ALLOWED[k] : null;
  if (!allowed || allowed.includes(percent)) return null;
  return `Fora do funil (${allowed.join(", ")}%). Ao confirmar, autoriza ${percent}%.`;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

type NegotiableComp = { kind: string; percent: number; amount: number; baseAmount?: number | null };

/**
 * Precisa da marca "negociada pelo Emanuel": percentagem fora do funil ou base só com parte dos artigos.
 * Sem essa marca não se aprova nem se executa (as rotinas não a podem dar).
 */
export function needsNegotiation(c: NegotiableComp): boolean {
  return outOfFunnel(c.kind, c.percent) !== null || (c.baseAmount ?? null) !== null;
}

/**
 * Limites de segurança de uma compensação negociada, verificáveis sem ler a encomenda: base positiva,
 * valor igual à percentagem da base e nunca acima dela. Que a base não passa do valor pago pelos artigos
 * confere-se na execução, contra a encomenda no Shopify.
 */
export function negotiatedBaseError(c: NegotiableComp): string | null {
  if (c.baseAmount === null || c.baseAmount === undefined) return null;
  if (normalizeCompensationKind(c.kind) === "cancelamento") return "O cancelamento reembolsa sempre a encomenda toda; não aceita base negociada.";
  if (!Number.isFinite(c.baseAmount) || c.baseAmount <= 0) return "Base negociada inválida: tem de ser o valor pago pelos artigos em causa.";
  if (c.amount > c.baseAmount + 0.01) return "O valor da compensação passa o valor pago pelos artigos em causa.";
  const right = round2((c.percent / 100) * c.baseAmount);
  if (Math.abs(right - c.amount) > 0.01 + 1e-9) {
    return `O valor gravado (${c.amount.toFixed(2)}) não é ${c.percent}% da base negociada (${right.toFixed(2)}).`;
  }
  return null;
}

/** Nome da compensação para mostrar: um reembolso de 100% é integral, não parcial. */
export function compensationLabel(c: { kind: string; percent: number }): string {
  if (c.kind === "cancelamento") return "Cancelamento com reembolso total";
  if (c.kind === "credito") return "Crédito de loja";
  return c.percent >= 100 ? "Reembolso integral" : "Reembolso parcial";
}

const eur = (n: number) => n.toLocaleString("pt-PT", { style: "currency", currency: "EUR" });

/** Texto do aviso de confirmação mostrado ao Emanuel antes de devolver. */
export function confirmationText(
  c: Pick<CompensationView, "kind" | "percent" | "amount"> & { baseAmount?: number | null; baseNote?: string },
  orderNumber: string,
): string {
  if (c.kind === "cancelamento") {
    return `Tem a certeza que quer cancelar a encomenda ${orderNumber} e reembolsar ${eur(c.amount)} (100%) ao cliente?`;
  }
  const what = c.kind === "credito" ? "um crédito de loja" : c.percent >= 100 ? "um reembolso integral" : "um reembolso parcial";
  const base = c.baseAmount ? ` de ${eur(c.baseAmount)} pagos${c.baseNote ? ` por ${c.baseNote}` : " pelos artigos em causa"}` : "";
  return `Tem a certeza que quer emitir ${what} de ${c.percent}%${base} (${eur(c.amount)}) na encomenda ${orderNumber}?`;
}

/** O que ele viu além do valor: tipo, percentagem e base. O servidor compara com o que está gravado. */
export const compensationKey = (c: NegotiableComp) => [normalizeCompensationKind(c.kind) ?? c.kind, c.percent, c.baseAmount ?? ""].join("|");

/** Devolução por fazer que ainda não está a caminho: ao aprovar, ele diz se o email espera por ela. */
export const asksWhenToSend = (status: string | null | undefined) => status === "proposta" || status === "falhada";

/** A escolha dele ao aprovar, gravada no caso e dentro do selo. Vazia: não havia devolução por fazer. */
export const WAIT_FOR_MONEY = "espera";
/** «Enviar já» vale só para a devolução que ele viu: se o tipo ou o valor mudarem, o email volta a esperar. */
export const sendNow = (c: NegotiableComp & { amount: number }) => `ja:${compensationKey(c)}|${c.amount}`;

/**
 * O email aprovado espera pela devolução do caso? Quem o decide é o Emanuel ao aprovar, e não uma leitura do texto: há
 * sempre mais uma maneira de dizer que o dinheiro já foi. Sem a escolha dele, espera. Se escolheu, e a devolução
 * desapareceu do caso, o email já não é o que ele viu: não sai.
 */
export function waitsForMoney(comp: (NegotiableComp & { amount: number; status?: unknown }) | null | undefined, choice: string): boolean {
  if (!comp) return choice !== "";
  if (comp.status === "executada") return false;
  return !(asksWhenToSend(String(comp.status)) && choice === sendNow(comp));
}

/**
 * Texto do botão que aprova o email, com o custo que esse toque autoriza. Nunca leva uma compensação: aprovar não a paga.
 * promise: undefined = a resposta não promete nada (ou ainda se vai perguntar); 0 = sem custo.
 */
export function approvalLabel(verb: string, promise?: number | null): string {
  return promise == null ? verb : promise ? `${verb} até ${euros(promise)}` : `${verb} sem custo para nós`;
}

/** Texto do botão que devolve o dinheiro, sempre com o valor. */
export function payLabel(comp: { kind: string; amount: number }): string {
  if (comp.kind === "cancelamento") return `Cancelar a encomenda e devolver ${euros(comp.amount)} agora`;
  return comp.kind === "credito" ? `Dar crédito de ${euros(comp.amount)} agora` : `Devolver ${euros(comp.amount)} agora`;
}

export type ApprovalCheck =
  | { error: string }
  | { error: null; kind: CompensationKind; negotiated: boolean };

/**
 * Regras da confirmação de uma compensação, no momento em que o Emanuel carrega no botão que a faz.
 * Fora do funil ou com base negociada, só passa com a marca "negociada pelo Emanuel", e essa marca
 * só a dá o proprietário do espaço de trabalho (o Emanuel), nunca uma rotina nem outro membro.
 */
export function approvalCheck(input: {
  comp: NegotiableComp;
  store: CsStoreKey;
  confirmed: boolean;
  negotiated: boolean;
  role: string;
  /** Valor que ele tinha no ecrã ao aprovar. Tem de ser o que está gravado agora. */
  seenAmount: string;
  /** compensationKey do que ele tinha no ecrã. */
  seenKey: string;
}): ApprovalCheck {
  const { comp, store, confirmed, negotiated, role } = input;
  if (!confirmed) return { error: "Confirme o valor antes de o devolver." };
  if (role !== "owner") return { error: "Só o Emanuel (proprietário) pode confirmar uma compensação: sai dinheiro." };
  const bad = compensationError(comp.kind, comp.percent, store);
  if (bad) return { error: bad };
  if (!amountConfirmed(input.seenAmount, Number(comp.amount.toFixed(2)))) {
    return { error: `O valor deste caso mudou para ${eur(comp.amount)} e nada foi feito. Atualize a página e confirme o valor.` };
  }
  if (input.seenKey !== compensationKey(comp)) {
    return { error: `A compensação deste caso mudou para «${compensationLabel({ ...comp, kind: normalizeCompensationKind(comp.kind)! })}, ${comp.percent}%» e nada foi feito. Atualize a página e confirme.` };
  }
  const kind = normalizeCompensationKind(comp.kind)!;
  if (!needsNegotiation(comp)) return { error: null, kind, negotiated: false };
  const baseBad = negotiatedBaseError(comp);
  if (baseBad) return { error: baseBad };
  if (!negotiated) {
    return { error: "Esta compensação está fora do funil: marque «Negociada por mim» para a fazer." };
  }
  return { error: null, kind, negotiated: true };
}
