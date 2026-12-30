import { eur } from "@/lib/cost-guard-core";

/** Um exemplo dentro de uma linha do quadro (ex.: "#1001" e a pergunta de decisão). */
export type PendingDetail = { ref: string; text: string; at: string | null };

/** Uma linha do quadro "Para decidir": quantas, o quê, o que fazer, onde, e os primeiros casos. */
export type PendingItem = {
  key: string;
  count: number;
  label: string;
  hint: string;
  tab: string;
  /** Data do pedido mais antigo da linha (ISO), para mostrar há quanto tempo espera. */
  oldestAt: string | null;
  /** Até 5 exemplos, do mais antigo para o mais recente. */
  details: PendingDetail[];
  /** Os casos desta linha: a lista que ela abre mostra exatamente estes. */
  caseIds?: string[];
};

/** Linhas do quadro que abrem uma lista de casos só com os seus, e o nome dessa lista (Emanuel, 23/12/2026). */
export const PENDING_CASE_LISTS = {
  compensacoes: "Compensações paradas",
  casos: "Casos de clientes",
  laura: "À espera da Laura",
  noticias: "À espera de notícias nossas",
} as const;

export type PendingCaseList = keyof typeof PENDING_CASE_LISTS;

export const isPendingCaseList = (key: string | null): key is PendingCaseList => key !== null && Object.hasOwn(PENDING_CASE_LISTS, key);

/** As mensagens para a Mia aprovam-se no topo da página WhatsApp (Emanuel e Chefe, 21/12/2026). */
export const MIA_APPROVAL_HREF = "/operacao/whatsapp#mensagens";

/** Outras linhas que abrem um separador já filtrado no que contam. */
const FILTERED_LINES = ["contrapropostas", "confirmar", "pagamentos"];

/** Para onde leva cada linha do quadro: o separador do Atendimento (já só com o que a linha conta), a página WhatsApp (Mia) ou as Definições (cópias). */
export function pendingHref(tab: string, key?: string): string {
  if (tab === "mia") return MIA_APPROVAL_HREF;
  if (tab === "primeflow") return "/operacao/whatsapp#primeflow";
  if (tab === "copias") return "/definicoes#copias";
  const only = key && (isPendingCaseList(key) || FILTERED_LINES.includes(key)) ? `&so=${key}` : "";
  return `/operacao/atendimento?tab=${tab}${only}`;
}

/** Trabalho que existe mas não precisa do Emanuel (aparece só na explicação do quadro). */
export type NotForYou = { key: string; count: number; label: string; tab: string };

export type PendingBoardData = { items: PendingItem[]; notForYou: NotForYou[] };

export type PendingInput = {
  /** Casos de clientes à espera de aprovação ou de escolha. */
  cases: { id?: string; ref: string; question: string; at: string | null }[];
  /** Casos à espera do cliente ou do fornecedor com uma pergunta da rotina ao Emanuel (separador «Prazos e alertas»). */
  waitingQuestions?: { id?: string; ref: string; question: string; at: string | null }[];
  /** Casos que esperam uma resposta da Laura (30/12/2026). */
  lauraAsks?: { id?: string; ref: string; question: string; at: string | null }[];
  /** Compensações aprovadas que não se executam até o Emanuel as confirmar de novo. */
  heldCompensations?: { id?: string; ref: string; amount: number; reason: string; at: string | null }[];
  /** Clientes a quem prometemos notícias, com o prazo passado e sem resposta preparada a tempo. */
  lateNews?: { id?: string; ref: string; text: string; at: string | null }[];
  /** Pedidos à Mia por aprovar (cs_mia_messages): rascunhos e lembretes que vão na mensagem junta. */
  miaDrafts: { id: string; ref: string; text: string; at: string | null }[];
  /** Fila de envio do WhatsApp ainda não enviada nem cancelada. */
  outbox: { id?: string; /** Vai para o grupo da PrimeFlow, não para o da Mia. */ primeflow?: boolean; status: string; miaMessageIds: string[]; reason: string; text: string; at: string | null }[];
  /** O que está a ser comparado com o que já se escreveu no grupo ("f:<id>" e "m:<id>"): ainda não espera por ele. */
  held?: ReadonlySet<string>;
  /** Contrapropostas de preço da Mia por aceitar ou recusar. */
  counterOffers: { title: string; at: string | null }[];
  /** Mensagens dos avisos de faturas (só as que pedem dinheiro ao Emanuel chegam ao quadro). */
  invoiceMessages: string[];
  /** Cópias da base de dados ligadas mas sem nenhuma boa há mais de oito dias. */
  staleBackup?: { at: string | null } | null;
  /** Contagens do trabalho que fica nos separadores, para a explicação do quadro. */
  /** Casos por decidir retirados até se conferir o que a Mia escreveu entretanto. */
  casesToCheck?: number;
  quotesToRequest?: number;
  priceIncreases?: number;
  pricesToConfirm?: number;
};

const word = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Texto curto para caber numa linha: corta num espaço, nunca a meio de uma palavra. */
export function shortText(s: string, max = 110): string {
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s.,;:]+$/, "")}…`;
}

/** Avisos de faturas que pedem um pagamento ao Emanuel; os outros são das rotinas (importar, conferir, perguntar). */
export function isPaymentIssue(message: string): boolean {
  return /^O saldo pré-pago de impostos da Mia está negativo/.test(message) || /\bvenceu há \d+ dia/.test(message);
}

/** Fatura da agência vencida cujo pagamento o extrato ainda não pode confirmar: pode já estar paga. */
export function isAwaitingProof(message: string): boolean {
  return /à espera de confirmação do pagamento/.test(message);
}

const byAt = <T extends { at: string | null }>(a: T, b: T) => (a.at ?? "").localeCompare(b.at ?? "");
const oldest = (list: { at: string | null }[]) => list.map((x) => x.at).filter((x): x is string => !!x).sort()[0] ?? null;

/**
 * O quadro mostra só o que precisa de uma decisão do Emanuel.
 * Mensagens à Mia: as da fila do WhatsApp por aprovar e os rascunhos que ainda não estão nessa fila (sem contar duas vezes).
 */
export function pendingDecisions(i: PendingInput): PendingBoardData {
  const queued = new Set(i.outbox.flatMap((o) => o.miaMessageIds));
  const mia = [
    ...i.outbox.filter((o) => !o.primeflow && o.status === "por_aprovar" && !i.held?.has(`f:${o.id}`)).map((o) => ({ ref: "WhatsApp", text: shortText(o.reason || o.text), at: o.at })),
    ...i.miaDrafts.filter((d) => !queued.has(d.id) && !i.held?.has(`m:${d.id}`)).map((d) => ({ ref: d.ref || "Mia", text: shortText(d.text), at: d.at })),
  ].sort(byAt);
  const primeflow = i.outbox.filter((o) => o.primeflow && o.status === "por_aprovar").map((o) => ({ ref: "WhatsApp", text: shortText(o.reason || o.text), at: o.at })).sort(byAt);
  const payments = i.invoiceMessages.filter(isPaymentIssue);
  const unproven = i.invoiceMessages.filter(isAwaitingProof);
  const otherInvoices = i.invoiceMessages.length - payments.length - unproven.length;
  const cases = [...i.cases].sort(byAt).map((c) => ({ id: c.id, ref: c.ref, text: c.question ? shortText(c.question) : "Aprovar a resposta proposta.", at: c.at }));
  const offers = [...i.counterOffers].sort(byAt).map((o) => ({ ref: "Preço", text: o.title, at: o.at }));

  const items: PendingItem[] = [];
  const add = (key: string, list: (PendingDetail & { id?: string })[], one: string, many: string, hint: string, tab: string) => {
    if (list.length === 0) return;
    const details = list.slice(0, 5).map(({ ref, text, at }) => ({ ref, text, at }));
    const caseIds = isPendingCaseList(key) ? { caseIds: list.flatMap((x) => x.id ?? []) } : {};
    items.push({ key, count: list.length, label: word(list.length, one, many), hint, tab, oldestAt: oldest(list), details, ...caseIds });
  };
  const heldComp = [...(i.heldCompensations ?? [])].sort(byAt);
  const total = eur(heldComp.reduce((sum, c) => sum + c.amount, 0));
  add(
    "compensacoes",
    heldComp.map((c) => ({ id: c.id, ref: c.ref, text: `${eur(c.amount)}. ${c.reason}`, at: c.at })),
    `compensação parada (${total})`,
    `compensações paradas (${total})`,
    heldComp.length === 1 ? `${heldComp[0].ref}: ${heldComp[0].reason}` : "abrir cada caso e confirmar o valor",
    "casos",
  );
  add("casos", cases, "caso de cliente", "casos de clientes", "aprovar a resposta ou escolher a opção", "casos");
  // À parte dos dele. Um caso com uma resposta por aprovar e outra coisa pedida à Laura conta nas duas: são dois passos, de duas pessoas.
  const laura = [...(i.lauraAsks ?? [])].sort(byAt).map((c) => ({ id: c.id, ref: c.ref, text: shortText(c.question), at: c.at }));
  add("laura", laura, "pedido à Laura", "pedidos à Laura", "escolher a opção ou responder no caso", "casos");
  // Um caso conta numa só linha: se já espera uma decisão, não aparece também à espera de notícias.
  const listed = new Set([...i.cases, ...heldComp].flatMap((c) => c.id ?? []));
  const lateNews = (i.lateNews ?? []).filter((c) => !c.id || !listed.has(c.id)).sort(byAt);
  add("noticias", lateNews, "cliente à espera de notícias nossas", "clientes à espera de notícias nossas", "prometemos voltar a escrever e o prazo passou", "casos");
  // Perguntas em casos à espera do cliente ou da Mia: não aparecem em «Casos» como pendentes (Qualidade, 24/12/2026).
  const asked = new Set([...listed, ...lateNews.flatMap((c) => c.id ?? [])]);
  const questions = (i.waitingQuestions ?? [])
    .filter((c) => c.question.trim() && (!c.id || !asked.has(c.id)))
    .sort(byAt)
    .map((c) => ({ id: c.id, ref: c.ref, text: shortText(c.question), at: c.at }));
  add("perguntas", questions, "pergunta num caso em espera", "perguntas em casos em espera", "responder em «Prazos e alertas»", "prazos");
  add("mia", mia, "mensagem à Mia", "mensagens à Mia", "aprovar antes de seguir pelo WhatsApp", "mia");
  add("primeflow", primeflow, "mensagem à PrimeFlow", "mensagens à PrimeFlow", "aprovar antes de seguir pelo WhatsApp", "primeflow");
  add("contrapropostas", offers, "contraproposta de preço", "contrapropostas de preço", "aceitar ou recusar o preço da Mia", "precos");
  add("confirmar", unproven.map((m) => ({ ref: "Agência", text: shortText(m), at: null })), "pagamento por confirmar", "pagamentos por confirmar", "dizer se já pagou a fatura da agência", "faturas");
  add("pagamentos", payments.map((m) => ({ ref: "Pagar", text: shortText(m), at: null })), "pagamento por fazer", "pagamentos por fazer", "fatura vencida ou saldo da Mia negativo", "faturas");
  add(
    "copias",
    i.staleBackup ? [{ ref: "Cópia", text: "A cópia semanal da base de dados não está a ser feita.", at: i.staleBackup.at }] : [],
    "cópia de segurança em atraso",
    "cópias de segurança em atraso",
    "ver o que falhou e fazer uma cópia agora",
    "copias",
  );

  const notForYou: NotForYou[] = [];
  const later = (key: string, count: number | undefined, one: string, many: string, tab: string) => {
    if (count && count > 0) notForYou.push({ key, count, label: word(count, one, many), tab });
  };
  later("conferir", i.casesToCheck, "caso a conferir com o que a Mia escreveu", "casos a conferir com o que a Mia escreveu", "casos");
  later("cotacoes", i.quotesToRequest, "produto com cotação por pedir", "produtos com cotação por pedir", "precos");
  later("aumentos", i.priceIncreases, "aumento de preço a confirmar na PrimeFlow", "aumentos de preço a confirmar na PrimeFlow", "precos");
  later("confirmar", i.pricesToConfirm, "preço novo a conferir na fatura", "preços novos a conferir na fatura", "precos");
  later("faturas", otherInvoices, "aviso de faturas (importar ou conferir)", "avisos de faturas (importar ou conferir)", "faturas");
  return { items, notForYou };
}
