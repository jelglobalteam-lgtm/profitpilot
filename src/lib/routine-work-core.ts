/**
 * Há trabalho para esta rotina? (pedido do Emanuel, 25/12/2026, ficheiro 22, «Quando a app chama as rotinas».) A app olha para os dados
 * sem gastar Claude e só lança a tarefa se houver algum motivo; em dúvida, lança. Aqui só há funções puras, que devolvem os motivos:
 * texto geral, sem números nem dados de clientes, para o registo da página Automações. A leitura está em routine-work.ts.
 */
import { isApproved, SENDABLE_STATUSES } from "@/lib/mail/case-send-core";
import { noteWaiting } from "@/lib/cs-escalation";
import { goodsParts } from "@/lib/shipping-protection";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type D = Date | string | null | undefined;
/** 0 quando falta ou não é uma data. */
export const ms = (d: D): number => (d ? new Date(d).getTime() || 0 : 0);

export type WorkEntry = { at?: D; summary?: string | null; text?: string | null; role?: string | null };
export type WorkCase = {
  store: string;
  status: string;
  decision: string | null;
  decidedAt: D;
  updatedAt: D;
  reply: string;
  timeline: WorkEntry[];
  /** Último email nosso ao cliente. */
  sentAt: D;
  issueType: string;
  emailFiledAt: D;
  cancelSecondDueAt: D;
  followUp: { dueAt?: D; doneAt?: D } | null;
  addressChange: { receivedAt?: D; completedAt?: D } | null;
  addressAdjusted: { done?: boolean; at?: D; customerNotifiedAt?: D } | null;
  exchangeDraft: { invoiceUrl?: string | null } | null;
  compensation: { status?: string | null; amount?: number | null } | null;
};
export type WorkChange = { store: string; status: string; updatedAt: D; doneAt: D };
export type StoreRun = { startedAt?: D; finishedAt?: D; inboxLeft?: number | null };

/** Diferença normal entre a hora marcada e a que a tarefa grava. */
const CLOCK_SLACK = 5 * MIN;

const CLOSED = new Set(["resolvido", "fechado"]);
const TO_DECIDE = new Set(["para_aprovar", "escalar", "reembolso"]);
const open = (c: WorkCase) => !CLOSED.has(c.status);
const noProposal = (c: WorkCase) => /^\s*\[Sem resposta proposta/i.test(c.reply);
/** Já há uma resposta escrita, por aprovar ou por enviar. */
const prepared = (c: WorkCase) => TO_DECIDE.has(c.status) && c.decision !== "rejeitado" && Boolean(c.reply.trim()) && !noProposal(c);
const entry = (e: WorkEntry) => `${e.summary ?? ""}${e.text ?? ""}`.trim();

/** A pergunta à Laura que o caso espera: por fazer, ou feita e quando. null = não espera por ela. */
export function waitingForLaura(timeline: WorkEntry[]): { askedAt: number | null } | null {
  let waiting: { askedAt: number | null } | null = null;
  for (const e of timeline) {
    const t = entry(e);
    if (/^À ESPERA DA LAURA/i.test(t)) waiting = { askedAt: null };
    else if (/^Decisão da Laura/i.test(t)) waiting = null;
    else if (waiting && /^Pergunta feita no grupo/i.test(t)) waiting = { askedAt: ms(e.at) };
  }
  return waiting;
}

const list = (checks: [boolean, string][]): string[] => checks.filter(([yes]) => yes).map(([, why]) => why);

/**
 * Uma loja: `newMail` são os emails que chegaram à entrada desde o início da última execução; `certainAt` é a hora certa mais recente,
 * que corre pelo Claude. Se essa falhou, a app substitui-a: há trabalho que só ela faz.
 */
export function storeWork(i: { cases: WorkCase[]; changes: WorkChange[]; run: StoreRun | null; certainAt: D; newMail: number; handoff: boolean }, now: Date): string[] {
  const t = now.getTime();
  const started = ms(i.run?.startedAt);
  const past = (d: D) => ms(d) > 0 && ms(d) <= t;
  const some = (f: (c: WorkCase) => boolean) => i.cases.some((c) => open(c) && f(c));
  return list([
    [i.newMail > 0 || Number(i.run?.inboxLeft ?? 0) > 0, "emails por tratar"],
    [some((c) => c.decision === "rejeitado"), "resposta rejeitada à espera de texto novo"],
    [some((c) => c.decision === "escalado" && noteWaiting(c)), "caso escalado com uma nota por tratar"],
    [some((c) => c.decision === null && noProposal(c)), "caso sem resposta proposta"],
    [some((c) => past(c.cancelSecondDueAt) && !prepared(c) && Math.max(ms(c.sentAt), ms(c.decidedAt), ms(c.followUp?.doneAt)) < ms(c.cancelSecondDueAt)), "segunda resposta de cancelamento por escrever"],
    [some((c) => ms(c.addressChange?.receivedAt) > 0 && !ms(c.addressChange?.completedAt)), "morada recebida por acabar"],
    // As mais antigas vê-as a execução certa da manhã.
    [i.changes.some((c) => c.status === "problema" && ms(c.updatedAt) > started), "alteração com problema"],
    [i.changes.some((c) => c.status === "em_curso" && t - ms(c.updatedAt) > HOUR) || some((c) => Boolean(c.exchangeDraft) && !c.exchangeDraft?.invoiceUrl), "alteração a meio"],
    [started < ms(i.certainAt) - CLOCK_SLACK, "a execução certa de hoje não correu"],
    [started > t + 2 * MIN, "hora da última execução gravada no futuro"],
    [!started || (ms(i.run?.finishedAt) < started && t - started > HOUR), "execução anterior por acabar"],
    [some((c) => past(c.followUp?.dueAt) && !ms(c.followUp?.doneAt) && !prepared(c)), "seguimento com a hora passada"],
    [
      some((c) => c.issueType === "alteracao_morada" && Boolean(c.addressAdjusted?.done) && !ms(c.addressAdjusted?.customerNotifiedAt) && (ms(c.addressAdjusted?.at) ? ms(c.sentAt) < ms(c.addressAdjusted?.at) : ms(c.updatedAt) > started) && !prepared(c)),
      "cliente por avisar da morada ajustada",
    ],
    // Estes casos costumam já estar fechados.
    [i.cases.some((c) => c.decision === "nao_responder" && !ms(c.emailFiledAt)), "caso sem resposta por arrumar"],
    [i.handoff, "recado de outra rotina"],
  ]);
}

export type PartFact = { store: string; number: string; status: string; paid: boolean; item: string; tracking: string; localTracking: string; shippedOn: string };

/** Alguma encomenda com duas ou mais partes ativas de produtos diferentes, uma delas por pagar, e nenhuma expedida. */
export function lauraWork(parts: PartFact[]): string[] {
  const orders = new Map<string, PartFact[]>();
  for (const p of goodsParts(parts)) {
    if (/cancel|refund|reembols/i.test(p.status)) continue;
    const key = `${p.store}|${p.number.split("-")[0]}`;
    orders.set(key, [...(orders.get(key) ?? []), p]);
  }
  const waits = [...orders.values()].some(
    (o) => new Set(o.map((p) => p.item.trim().toLowerCase())).size > 1 && o.some((p) => !p.paid) && !o.some((p) => p.shippedOn || p.tracking || p.localTracking),
  );
  return waits ? ["encomenda à espera de uma cotação por aceitar"] : [];
}

const number = (s: string) => Number(s.replace(/[^\d.,]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));

/** O Chefe já conferiu esta compensação com este valor? */
function compensationChecked(c: WorkCase): boolean {
  const amounts = c.timeline.flatMap((e) => {
    const m = /^(?:Compensação conferida pelo chefe:|Valor da compensação corrigido pelo chefe:.*? para) *(\d[\d.,]*)/i.exec(entry(e));
    return m ? [number(m[1].replace(/[.,]$/, ""))] : [];
  });
  return amounts.some((a) => Math.abs(a - Number(c.compensation?.amount ?? NaN)) < 0.005);
}

export type ValidationFacts = {
  cases: WorkCase[];
  changes: WorkChange[];
  /** Última revisão de propostas gravada pela validação. */
  reviewedAt: D;
  sweptAt: D;
  runs: StoreRun[];
  /** Outras datas gravadas pelas rotinas, para apanhar as que estão no futuro. */
  dates: D[];
  /** Emails que já estavam na entrada quando a última execução da loja começou e que lá ficaram. */
  stalledMail: number;
  /** Última alteração às mensagens à Mia por aprovar. null = não há nenhuma. */
  miaToApproveAt: D;
  /** Quando chegaram as mensagens da Mia ainda por tratar. */
  miaUnhandled: Date[];
  /** Última mensagem da Laura no grupo da equipa. */
  lauraSaidAt: D;
  handoff: boolean;
  /** Última vez que se olhou para tudo o que está por aprovar, e a hora em que isso era devido. */
  fullReviewAt: D;
  fullReviewDueAt: D;
};

const lisbonDay = (d: D) => (ms(d) ? new Date(ms(d)).toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" }) : "");

export function validationWork(f: ValidationFacts, now: Date): string[] {
  const t = now.getTime();
  const reviewed = ms(f.reviewedAt);
  const future = (d: D) => ms(d) > t + 2 * MIN;
  const toReview = (c: WorkCase) =>
    c.decision === null && ["para_aprovar", "escalar"].includes(c.status) && Boolean(c.reply.trim()) && !noProposal(c) && ms(c.updatedAt) > reviewed && !/^Proposta (revista|conferida) pelo chefe/i.test(entry(c.timeline.at(-1) ?? {}));
  const laura = f.cases.flatMap((c) => waitingForLaura(c.timeline) ?? []);
  return list([
    [f.changes.some((c) => ["em_curso", "por_validar", "em_espera"].includes(c.status)), "alterações por conferir"],
    [f.cases.some(toReview), "propostas novas por rever"],
    [f.cases.some((c) => ["proposta", "confirmada", "falhada"].includes(c.compensation?.status ?? "") && !compensationChecked(c)), "compensações por conferir"],
    [
      [...f.dates, ...f.runs.flatMap((r) => [r.startedAt, r.finishedAt]), ...f.changes.flatMap((c) => [c.updatedAt, c.doneAt]), ...f.cases.flatMap((c) => [c.updatedAt, ...c.timeline.map((e) => e.at)])].some(future),
      "datas gravadas no futuro",
    ],
    [f.cases.some((c) => c.decision === null && ["para_aprovar", "escalar"].includes(c.status) && noProposal(c) && t - ms(c.updatedAt) > 2 * HOUR), "casos sem resposta proposta"],
    [f.stalledMail > 0, "emails parados na entrada"],
    [f.runs.some((r) => ms(r.finishedAt) < ms(r.startedAt) && t - ms(r.startedAt) > 1.5 * HOUR), "execução de uma loja por acabar"],
    [ms(f.miaToApproveAt) > reviewed, "mensagens à Mia por aprovar alteradas"],
    [laura.some((l) => l.askedAt === null), "pergunta à Laura por fazer"],
    [laura.some((l) => l.askedAt !== null && ms(f.lauraSaidAt) > l.askedAt), "resposta da Laura por tratar"],
    [f.cases.some((c) => isApproved(c.decision) && SENDABLE_STATUSES.includes(c.status) && t - ms(c.decidedAt) > 3 * HOUR && ms(c.sentAt) < ms(c.decidedAt) && ms(c.cancelSecondDueAt) <= t), "resposta aprovada por enviar há mais de 3 horas"],
    [lisbonDay(f.sweptAt) !== lisbonDay(now), "verificação diária por fazer"],
    [ms(f.fullReviewAt) < ms(f.fullReviewDueAt) - CLOCK_SLACK && (ms(f.miaToApproveAt) > 0 || f.cases.some((c) => c.decision === null && TO_DECIDE.has(c.status))), "respostas e mensagens por aprovar"],
    [f.miaUnhandled.some((d) => t - d.getTime() > 2.5 * HOUR), "mensagens da Mia por tratar há mais de duas horas e meia"],
    [f.handoff, "recado de outra rotina"],
  ]);
}

/**
 * Desde quando se contam os emails novos: o início da última execução. `expectedAt` é a hora a que ela devia ter começado: uma hora
 * gravada muito depois disso está errada (já aconteceu gravarem-se horas no futuro) e escondia emails.
 */
export function newMailSince(run: StoreRun | null, now: Date, expectedAt?: D): Date {
  const started = ms(run?.startedAt) || now.getTime() - DAY;
  const latest = ms(expectedAt) ? ms(expectedAt) + 30 * MIN : now.getTime();
  return new Date(Math.min(started, latest) - 10 * MIN);
}
/** Os mais antigos já os viu a execução certa da manhã: a Marlow deixa lá um aviso de propósito. */
export const isStalled = (received: Date, run: StoreRun | null, now: Date): boolean => received < newMailSince(run, now) && now.getTime() - received.getTime() < DAY;

/** Uma hora marcada só conta como corrida se a tarefa deixou prova dentro dos 45 minutos seguintes. */
export const provenAt = (due: Date, proofs: Date[]): Date | null => proofs.find((p) => p.getTime() >= due.getTime() - MIN && p.getTime() - due.getTime() < 45 * MIN) ?? null;

/** Limites do saldo, em dias de custo de produto: abaixo de zero por mais do que isto, ou uma descida destas entre duas leituras. */
const LOW_DAYS = 0.3;
const DROP_DAYS = 0.5;

/** Custo médio de produto por dia: o que a PrimeFlow cobrou pelas partes das encomendas desse período. */
export function costPerDay(parts: { paid: boolean; status: string; quote: number }[], days: number): number {
  return parts.reduce((sum, p) => sum + (p.paid && !/cancel|refund|reembols/i.test(p.status) ? p.quote : 0), 0) / days;
}

/** Uma leitura do saldo. `low`: já passou o limite e ainda não voltou a zero. O limite muda com o custo, e só isso não repete o aviso. */
export type BalanceRead = { value: number; low: boolean };

/** O saldo passou o limite, ou desceu muito, desde a última leitura? null = sem custos no período não há medida: não chama nem guarda. */
export function balanceWork(value: number, before: BalanceRead | null, perDay: number): { reasons: string[]; low: boolean } | null {
  if (!(perDay > 0)) return null;
  const low = value < -LOW_DAYS * perDay || (value < 0 && Boolean(before?.low));
  return {
    low,
    reasons: list([
      [low && !before?.low, "saldo da PrimeFlow abaixo do limite"],
      [before !== null && before.value - value > DROP_DAYS * perDay, "saldo da PrimeFlow desceu muito"],
    ]),
  };
}
