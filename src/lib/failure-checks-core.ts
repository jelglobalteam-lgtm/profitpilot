/**
 * Controlo de falhas silenciosas (pedido do Emanuel, 22/12/2026): compara o que ficou prometido ou por fazer com o
 * que foi feito. Corre a cada leitura da ponte WhatsApp, sem Claude. O resultado é para o Chefe, não para o quadro
 * "Para decidir". Aqui só há funções puras; a leitura dos dados está em failure-checks.ts.
 */

import { ASKED_LATE_MS, subjects } from "@/lib/mia-asked-core";
import { eur } from "@/lib/cost-guard-core";
import { miaReadyAt } from "@/lib/mia-launch-core";
import { agentName } from "@/lib/handoffs-core";
import { RULES_WAIT, type MiaMessage } from "@/lib/mia-rules-core";
import { waitingForLaura } from "@/lib/routine-work-core";
import { extraInvoiceLines, type Reship } from "@/lib/reship-watch";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Sem uma execução há mais do que isto, o próprio controlo está parado e tem de o dizer. */
export const CONTROL_STALE_MS = HOUR;
/** Uma falha verificada e posta de lado volta a aparecer ao fim deste tempo. */
export const DISMISS_MS = 14 * DAY;
const RESOLVED_KEPT_MS = 2 * DAY;
const MAX_GAPS = 20;

export const CHECKS = {
  mia_contradiz: { source: "regras", label: "A Mia contradiz uma regra nossa", action: "Decidir em 24 h qual das duas vale, corrigir a regra e fechar com whatsapp_mia_rules_save. Até lá não escrever sobre esse tema." },
  mia_por_comparar: { source: "regras", label: "Mensagens da Mia por comparar com as nossas regras há mais de 5 h (sem contar das 22:00 às 8:00)", action: "Correr whatsapp_mia_rules_pending, comparar uma a uma e gravar com whatsapp_mia_rules_save. Até lá, o que se escreve para ela espera até 2 h depois de aprovado." },
  promessa: { source: "casos", label: "Promessa ao cliente sem notícias há mais de 48 h", action: "Ver se a resposta já existe. Se existe, propor o email; se não, perguntar à Mia hoje." },
  pergunta_escondida: { source: "casos", label: "Pergunta para o Emanuel fora do quadro «Para decidir»", action: "Se ainda faz sentido, levá-la ao Emanuel. Se não, pôr de lado." },
  seguimento_fechado_cedo: { source: "casos", label: "Seguimento dado por feito logo depois de prometer", action: "Ler o último email. Se a promessa continua por cumprir, tratar como promessa aberta." },
  aprovada_presa: { source: "casos", label: "Resposta aprovada que não saiu", action: "Falha grave: descobrir porque não saiu e corrigir hoje." },
  cliente_sem_resposta: { source: "casos", label: "Cliente escreveu e não há proposta", action: "A rotina da loja trata na execução seguinte." },
  compensacao_presa: { source: "casos", label: "Compensação confirmada e não executada", action: "Ver o erro da execução no caso." },
  cancelamento_atrasado: { source: "casos", label: "Segunda resposta de cancelamento em atraso", action: "Se a proposta está à espera do sim, dizê-lo. Se não há proposta, falhou a rotina." },
  mia_por_enviar: { source: "mia", label: "Mensagem à Mia escrita e não enviada", action: "Pôr à aprovação do Emanuel." },
  mia_sem_fecho: { source: "mia", label: "Pergunta à Mia sem fecho há mais de 3 dias", action: "Ler a conversa: pode ter saltado este ponto. Perguntar de novo só isto." },
  fila_whatsapp: { source: "fila", label: "Mensagem presa na fila do WhatsApp", action: "Ver o erro da mensagem em Operação, WhatsApp." },
  mia_por_conferir: { source: "conferir", label: "Mensagem à Mia segurada há mais de 1 h, à espera de ser revista", action: "A app chama a tarefa das mensagens da Mia para isto, se estiver ligada. Se continuar aqui, correr whatsapp_mia_check_pending, ver em 'mudou' ou em 'travao' o que a segurou e gravar com whatsapp_mia_check_save." },
  pergunta_desatualizada: { source: "conferir", label: "Caso por decidir sem conferir o que a Mia escreveu depois", action: "O caso está fora dos pendentes do Emanuel. Ler o que ela respondeu e atualizar a pergunta e a proposta, ou registar «Proposta conferida pelo chefe», para voltar." },
  dinheiro_sem_resposta: { source: "fila", label: "Mensagem sobre dinheiro à Mia há mais de 24 h", action: "Confirmar na conversa se respondeu a este ponto." },
  sem_custo: { source: "encomendas", label: "Venda com custo zero há mais de 3 dias", action: "Pedir ou registar a cotação: o lucro está inflacionado." },
  por_expedir: { source: "encomendas", label: "Encomenda paga e por expedir há mais de 3 dias", action: "Saber a causa na PrimeFlow." },
  reenvio_cobrado: { source: "custos", label: "Artigo já enviado que voltou a aparecer na PrimeFlow", action: "Ver se é um reenvio que devia ser sem custo. Se nos cobrou, avisar logo o Emanuel e preparar a reclamação." },
  fatura_com_extra: { source: "faturas", label: "Fatura da Mia com uma taxa fora do normal", action: "Ver se o Emanuel autorizou esse custo por escrito. Se não, avisá-lo e pedir o crédito." },
  disputa_por_responder: { source: "disputas", label: "Disputa na PrimeFlow à espera de resposta nossa", action: "Ler a conversa e responder no site da PrimeFlow: sem resposta nossa a disputa fica parada. Se for para desistir, pôr de lado." },
  rotina_sem_regras: { source: "rotinas", label: "Rotina sem prova de que leu as regras", action: "Falha grave: rever o que essa execução gravou e lançá-la de novo dentro do projeto." },
  rotina_parada: { source: "rotinas", label: "Rotina que não correu ou não acabou", action: "Ver a última execução e lançar de novo o que faltou." },
  tarefa_sem_arranque: { source: "arranques", label: "Tarefa do Claude que a app não conseguiu lançar", action: "Ver o motivo em Operação, Automações. Se diz que pode ter arrancado, confirmar primeiro se correu; só depois lançar à mão." },
  recado_por_ler: { source: "recados", label: "Recado entre agentes que ninguém leu dentro do prazo", action: "Ver se a rotina a que se destina correu e leu os recados. Se é urgente, tratar já." },
  recado_por_fechar: { source: "recados", label: "Recado entre agentes lido e por fechar depois do prazo", action: "Ver se o trabalho foi feito. Se foi, fechar com handoff_close; se não, decidir quem o faz hoje." },
  pontos_por_avaliar: { source: "pontos", label: "Pontos de melhoria há mais de 7 dias sem decisão", action: "O Chefe avalia; ao Emanuel só chega o que é decisão dele." },
} as const;

export type CheckId = keyof typeof CHECKS;
export type CheckSource = (typeof CHECKS)[CheckId]["source"];
export const CHECK_IDS = Object.keys(CHECKS) as CheckId[];
export const CHECK_SOURCES = [...new Set(CHECK_IDS.map((id) => CHECKS[id].source))] as CheckSource[];

/** Uma falha encontrada. A chave inclui a data do facto: um facto novo no mesmo caso volta a contar como novo. */
export type Finding = { key: string; check: CheckId; ref: string; store: string; since: Date | null };

type D = Date | null | undefined;
const ms = (d: D) => (d ? new Date(d).getTime() : 0);

const finding = (check: CheckId, id: string, ref: string, store: string, since: D): Finding => ({
  key: `${check}|${id}|${ms(since)}`,
  check,
  ref,
  store,
  since: since ? new Date(since) : null,
});

export type CaseFact = {
  id: string;
  orderNumber: string;
  store: string;
  status: string;
  decision: string;
  decidedAt: D;
  /** Último envio nosso: sendState.at ou, nos envios mais antigos, a entrada da cronologia que o diz. */
  sentAt: D;
  customerAt: D;
  /** Últimas 4 entradas da cronologia, da mais antiga para a mais recente. */
  tail: string[];
  /** Entradas da cronologia sobre decisões da Laura, por ordem. Um caso à espera dela não é um cliente esquecido. */
  laura?: string[];
  question: string;
  followReason: string;
  followDoneAt: D;
  compensation: string;
  cancelSecondDueAt: D;
};

/**
 * Entrada da cronologia que prova um email nosso ao cliente (os envios antigos não têm sendState). Um pedido enviado à
 * Mia, ou uma resposta "não enviada", não é um envio: contava como tal e escondia a resposta aprovada que ficou presa.
 */
export const SENT_ENTRY = "^(?!\\s*(Pedido|Lembrete) (re)?enviado)(?!.*n[ãa]o( foi)? enviad[ao]).*(enviad[ao]|Message sent)";

const WAITING = new Set(["a_aguardar_cliente", "a_aguardar_fornecedor", "respondido"]);
const CLOSED = new Set(["resolvido", "fechado"]);
const HIDDEN_QUESTION = /por decidir pelo Emanuel/;
const OPEN_PROMISE = /promessa[^.]{0,120}por cumprir|continua pendente do nosso lado|; pendente do nosso lado/;
const PROMISE_REASON = /verificar|acompanhar|Parcel Panel|por obter/i;
/** Agradecimentos e publicidade, que as regras de atendimento mandam não responder. */
const NO_REPLY_NEEDED = /\bR6\b|\bR11\b|agradec/i;

export function caseFindings(c: CaseFact, now: Date): Finding[] {
  const t = now.getTime();
  const sent = ms(c.sentAt);
  const out: Finding[] = [];
  const add = (check: CheckId, since: D) => out.push(finding(check, c.id, c.orderNumber || "Caso sem número", c.store, since));

  if (WAITING.has(c.status)) {
    const tail = c.tail.join(" ## ");
    if (c.question.trim() || HIDDEN_QUESTION.test(tail)) add("pergunta_escondida", c.sentAt);

    if (sent && t - sent > 48 * HOUR) {
      const done = ms(c.followDoneAt);
      if ((c.followReason.trim() && !done) || OPEN_PROMISE.test(tail)) add("promessa", c.sentAt);
      else if (done && done <= sent + 10 * MIN && PROMISE_REASON.test(c.followReason)) add("seguimento_fechado_cedo", c.sentAt);
    }

    const customer = ms(c.customerAt);
    if (customer > sent && t - customer > 2 * HOUR && !NO_REPLY_NEEDED.test(c.tail.slice(-2).join(" ")) && !waitingForLaura((c.laura ?? []).map((summary) => ({ summary })))) {
      add("cliente_sem_resposta", c.customerAt);
    }
  }

  if (!CLOSED.has(c.status)) {
    const decided = ms(c.decidedAt);
    // Fora dos estados de envio a resposta nunca sai sozinha: não se espera pelas 2 h.
    const wait = WAITING.has(c.status) ? 0 : 2 * HOUR;
    if (c.decision.startsWith("aprovado") && decided > sent && t - decided > wait && t - decided < 21 * DAY) {
      add("aprovada_presa", c.decidedAt);
    }
    // cancelSecondDueAt é a hora mínima da segunda resposta; só é atraso 12 h depois.
    const due = ms(c.cancelSecondDueAt);
    if (due && t - due > 12 * HOUR && sent < due) add("cancelamento_atrasado", c.cancelSecondDueAt);
  }
  if (["confirmada", "em_execucao", "falhada"].includes(c.compensation)) add("compensacao_presa", c.decidedAt);
  return out;
}

export type MiaFact = { id: string; orderNumber: string; status: string; createdAt: D };

export function miaFindings(m: MiaFact, now: Date): Finding[] {
  const age = now.getTime() - ms(m.createdAt);
  const ref = m.orderNumber || "Mensagem sem encomenda";
  if (m.status === "rascunho" && age > 4 * HOUR) return [finding("mia_por_enviar", m.id, ref, "", m.createdAt)];
  if (m.status === "enviada" && age > 3 * DAY) return [finding("mia_sem_fecho", m.id, ref, "", m.createdAt)];
  return [];
}

/** Segurada por se ter escrito no grupo sobre o mesmo. Sem ninguém a comparar, ficava esquecida. */
export function askedFindings(m: { key: string; text: string; since: D }, now: Date): Finding[] {
  if (!m.since || now.getTime() - ms(m.since) <= ASKED_LATE_MS) return [];
  const orders = subjects(m.text).orders.map((n) => `#${n}`).join(", ");
  return [finding("mia_por_conferir", m.key, orders || "Mensagem sem encomenda", "", m.since)];
}

/** As atrasadas contam como uma só falha, com a data da mais antiga; cada contradição por decidir é uma falha. */
export function ruleFindings(r: { late: MiaMessage[]; contradictions: { msgId: string; at: Date; source: string }[] }): Finding[] {
  const out = r.contradictions.map((c) => finding("mia_contradiz", c.msgId, `Mensagem de ${hhmm(c.at)} (${c.source})`, "", c.at));
  const n = r.late.length;
  if (n) out.push(finding("mia_por_comparar", "grupo", n === 1 ? "1 mensagem" : `${n} mensagens`, "", r.late[0].at));
  return out;
}

/** A tarefa da Mia espera que ela faça uma pausa, até hora e meia, e só depois trata as mensagens. As da noite, a partir das 7:00. */
const STALE_QUESTION_MS = 2.5 * HOUR;

/** A Mia escreveu depois da pergunta: passado esse tempo a rotina já a devia ter atualizado. */
export function staleQuestionFindings(q: { id: string; orderNumber: string; store: string; miaAt: D }, now: Date): Finding[] {
  if (!q.miaAt || now.getTime() - miaReadyAt(new Date(q.miaAt), now).getTime() <= STALE_QUESTION_MS) return [];
  return [finding("pergunta_desatualizada", q.id, q.orderNumber || "Caso sem número", q.store, q.miaAt)];
}

export type OutboxFact = {
  id: string;
  status: string;
  category: string;
  kind: string;
  createdAt: D;
  approvedAt: D;
  sentAt: D;
  /** Pedidos à Mia que a mensagem levou e que continuam sem resposta; null quando não leva nenhum. */
  openMiaMessages: number | null;
  error?: string;
};

export function outboxFindings(o: OutboxFact, now: Date): Finding[] {
  const t = now.getTime();
  const at = o.sentAt ?? o.approvedAt ?? o.createdAt;
  const day = at ? new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" }).format(new Date(at)) : "";
  const ref = `Mensagem de ${day}`;
  const stuck =
    o.status === "falhou" ||
    o.status === "por_confirmar" ||
    // Segurada pela comparação com as regras espera até 2 h, e essa falha já se mostra à parte.
    (["aprovada", "a_enviar"].includes(o.status) && t - ms(o.approvedAt) > (o.error === RULES_WAIT ? 3 : 1) * HOUR) ||
    (o.status === "por_aprovar" && t - ms(o.createdAt) > DAY);
  if (stuck) return [finding("fila_whatsapp", o.id, ref, "", at)];
  const age = t - ms(o.sentAt);
  if (
    o.status === "enviada" &&
    o.sentAt &&
    ["dinheiro", "reembolso", "reclamacao"].includes(o.category) &&
    o.kind !== "lembrete" &&
    age > DAY &&
    age < 7 * DAY &&
    o.openMiaMessages !== 0
  ) {
    return [finding("dinheiro_sem_resposta", o.id, ref, "", o.sentAt)];
  }
  return [];
}

export type OrderFact = {
  id: string;
  name: string;
  store: string;
  orderDate: D;
  financialStatus: string;
  fulfillmentStatus: string;
  missingCost: boolean;
};

export function orderFindings(o: OrderFact, now: Date): Finding[] {
  const age = now.getTime() - ms(o.orderDate);
  if (age < 3 * DAY || age > 21 * DAY) return [];
  const out: Finding[] = [];
  if (o.missingCost) out.push(finding("sem_custo", o.id, o.name, o.store, o.orderDate));
  if (["paid", "partially_refunded"].includes(o.financialStatus.toLowerCase()) && o.fulfillmentStatus.toLowerCase() !== "fulfilled") {
    out.push(finding("por_expedir", o.id, o.name, o.store, o.orderDate));
  }
  return out;
}

/** Reenvios vistos na PrimeFlow. O preço e o estado entram na chave: se passar a pago, volta a avisar. */
export function reshipFindings(r: Reship): Finding[] {
  const state = r.paid ? (r.amount > 0 ? `paga por nós, ${eur(r.amount)}` : "paga, sem valor") : r.amount > 0 ? `por pagar, ${eur(r.amount)}` : "sem preço";
  return [finding("reenvio_cobrado", `${r.store}|${r.number}|${r.paid ? "paga" : "por_pagar"}|${r.amount}`, `#${r.number} (${state})`, r.store, new Date(`${r.at || "1970-01-01"}T00:00:00Z`))];
}

/** Disputas em que falta a nossa resposta. A data da última mensagem entra na chave: uma mensagem nova volta a avisar. */
export function disputeFindings(d: { id: string; number: string; store: string; since: string }): Finding[] {
  const at = new Date(`${d.since.replace(" ", "T")}Z`);
  return [finding("disputa_por_responder", d.id || `${d.store}|${d.number}`, `#${d.number}`, d.store, Number.isNaN(at.getTime()) ? null : at)];
}

/** Taxas fora do imposto normal nas faturas da Mia dos últimos 30 dias. */
export function invoiceFindings(f: { id: string; number: string; label: string; amount: number; issueDate: D }, now: Date): Finding[] {
  if (now.getTime() - ms(f.issueDate) > 30 * DAY) return [];
  const extra = extraInvoiceLines(f);
  return extra.length ? [finding("fatura_com_extra", f.id, `${f.number}: ${extra.join(", ")}`, "", f.issueDate)] : [];
}

export type RoutineFact = {
  store: string;
  startedAt: D;
  finishedAt: D;
  /** Hora em que a execução abriu os ficheiros de regras; a rotina grava-a no fim, em inboxRun. */
  rulesReadAt: D;
  note: string;
  /** Quando é a app a lançá-la: última hora em que viu que não havia trabalho, e último arranque. */
  quietAt?: D;
  launchedAt?: D;
};

/** Maior intervalo normal sem execução nem verificação da app, com folga: a RivaSylt para das 22:05 às 8:05; as outras são às 9 e às 17. */
const ROUTINE_MAX_GAP_H: Record<string, number> = { rivasylt: 11 };
const RULES_UNREADABLE = /(ficheiro|pasta)[^.]*(n[ãa]o (acess|exist|abri|consegui)|inacess)/i;

export function routineFindings(r: RoutineFact, now: Date): Finding[] {
  const t = now.getTime();
  const started = ms(r.startedAt);
  const out: Finding[] = [];
  const add = (check: CheckId, since: D = r.startedAt) => out.push(finding(check, r.store, r.store, "", since));
  const seen = Math.max(started, ms(r.quietAt));
  const launched = ms(r.launchedAt);
  const unfinished = ms(r.finishedAt) < started;
  if (!started || t - seen > (ROUTINE_MAX_GAP_H[r.store] ?? 17) * HOUR || (unfinished && t - started > 1.5 * HOUR)) add("rotina_parada");
  // Havia trabalho, a app lançou-a e ela não começou.
  else if (launched > started + 5 * MIN && t - launched > 1.5 * HOUR) add("rotina_parada", r.launchedAt);
  // A meio de uma execução ainda não há registo; só se confere quando acaba. Folga de 5 minutos entre as duas horas.
  if (started && !unfinished && (RULES_UNREADABLE.test(r.note) || ms(r.rulesReadAt) < started - 5 * MIN)) add("rotina_sem_regras");
  return out;
}

export function launchFindings(i: { key: string; label: string; slot: Date; text: string }): Finding[] {
  return [finding("tarefa_sem_arranque", i.key, `${i.label}: ${i.text}`, "", i.slot)];
}

export type HandoffFact = { id: string; from: string; to: string; ref: string; dueAt: Date; seenAt: D };

/** A chave é a mesma antes e depois de lido: lê-lo fora do prazo não resolve nada. Com prazo novo (devolvido), volta a avisar. */
export function handoffFindings(h: HandoffFact, now: Date): Finding[] {
  if (now.getTime() <= ms(h.dueAt)) return [];
  const f = finding(h.seenAt ? "recado_por_fechar" : "recado_por_ler", h.id, `${h.ref} (de ${agentName(h.from)} para ${agentName(h.to)})`, "", h.dueAt);
  return [{ ...f, key: `recado|${h.id}|${ms(h.dueAt)}` }];
}

export type ReviewFact = { id: string; title: string; createdAt: D };

export function reviewFindings(r: ReviewFact, now: Date): Finding[] {
  if (now.getTime() - ms(r.createdAt) <= 7 * DAY) return [];
  return [finding("pontos_por_avaliar", r.id, r.title.slice(0, 120) || "Ponto sem título", "", r.createdAt)];
}

export type ReportItem = Finding & { firstSeenAt: Date };
export type Dismissal = { key: string; reason: string; at: Date };
export type FailureReport = {
  ranAt: Date | null;
  items: ReportItem[];
  resolved: { key: string; check: CheckId; ref: string; at: Date }[];
  dismissed: Dismissal[];
  /** Fontes que não se conseguiram ler na última execução. */
  errors: { source: CheckSource; error: string }[];
  /** Períodos em que o controlo não correu. */
  gaps: { from: Date; to: Date }[];
};

export const emptyReport = (): FailureReport => ({ ranAt: null, items: [], resolved: [], dismissed: [], errors: [], gaps: [] });

/**
 * Junta a execução de agora à anterior. Uma fonte que não se leu mantém as falhas que já tinha: não conseguir ler
 * nunca pode parecer resolvido.
 */
export function mergeReport(prev: FailureReport, found: Finding[], errors: FailureReport["errors"], now: Date): FailureReport {
  const failed = new Set(errors.map((e) => e.source));
  const before = new Map(prev.items.map((i) => [i.key, i]));
  const items = new Map<string, ReportItem>();
  for (const f of found) items.set(f.key, { ...f, firstSeenAt: before.get(f.key)?.firstSeenAt ?? now });
  for (const i of prev.items) if (CHECKS[i.check] && failed.has(CHECKS[i.check].source)) items.set(i.key, i);

  const resolved = prev.resolved.filter((r) => now.getTime() - ms(r.at) < RESOLVED_KEPT_MS && !items.has(r.key));
  for (const i of prev.items) if (!items.has(i.key)) resolved.push({ key: i.key, check: i.check, ref: i.ref, at: now });

  const gaps = [...prev.gaps];
  if (prev.ranAt && now.getTime() - ms(prev.ranAt) > CONTROL_STALE_MS) gaps.push({ from: prev.ranAt, to: now });

  return {
    ranAt: now,
    items: [...items.values()].sort((a, b) => ms(a.since) - ms(b.since)),
    resolved,
    dismissed: prev.dismissed.filter((d) => now.getTime() - ms(d.at) < DISMISS_MS),
    errors,
    gaps: gaps.slice(-MAX_GAPS),
  };
}

export type FailureSummary = {
  /** O controlo está parado: a lista é antiga. */
  stale: boolean;
  headline: string;
  warnings: string[];
  newCount: number;
  resolvedCount: number;
  continuingCount: number;
  groups: { check: CheckId; label: string; action: string; items: ReportItem[] }[];
  dismissed: (ReportItem & { reason: string })[];
};

const hhmm = (d: Date) =>
  new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

/** O que se mostra ao Chefe. Nova = vista pela primeira vez nas últimas 24 h. */
export function summarize(r: FailureReport, now: Date): FailureSummary {
  const t = now.getTime();
  const reasons = new Map(r.dismissed.filter((d) => t - ms(d.at) < DISMISS_MS).map((d) => [d.key, d.reason]));
  const live = r.items.filter((i) => !reasons.has(i.key));
  const newCount = live.filter((i) => t - ms(i.firstSeenAt) < DAY).length;
  const resolvedCount = r.resolved.filter((x) => t - ms(x.at) < DAY).length;
  const stale = !r.ranAt || t - ms(r.ranAt) > CONTROL_STALE_MS;

  const warnings: string[] = [];
  if (!r.ranAt) warnings.push("O controlo ainda não correu nenhuma vez.");
  else if (stale) warnings.push(`O controlo está parado desde ${hhmm(new Date(r.ranAt))}: a lista pode estar desatualizada.`);
  for (const e of r.errors) warnings.push(`Não se conseguiu ler: ${e.source}. As falhas dessa parte são as da última leitura boa.`);
  for (const g of r.gaps) if (t - ms(g.to) < DAY) warnings.push(`O controlo não correu entre ${hhmm(new Date(g.from))} e ${hhmm(new Date(g.to))}.`);

  const continuingCount = live.length - newCount;
  return {
    stale,
    headline: r.ranAt
      ? `Controlo de falhas às ${hhmm(new Date(r.ranAt))}: ${newCount} ${newCount === 1 ? "nova" : "novas"}, ${resolvedCount} ${resolvedCount === 1 ? "resolvida" : "resolvidas"}, ${continuingCount} que ${continuingCount === 1 ? "continua" : "continuam"}`
      : "Controlo de falhas: sem nenhuma execução",
    warnings,
    newCount,
    resolvedCount,
    continuingCount,
    groups: CHECK_IDS.map((check) => ({ check, label: CHECKS[check].label, action: CHECKS[check].action, items: live.filter((i) => i.check === check) })).filter((g) => g.items.length > 0),
    dismissed: r.items.filter((i) => reasons.has(i.key)).map((i) => ({ ...i, reason: reasons.get(i.key) ?? "" })),
  };
}
