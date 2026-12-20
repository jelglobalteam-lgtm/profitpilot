import { createHash } from "node:crypto";

/**
 * Regras puras do envio de mensagens pela ponte WhatsApp (sem base de dados), para se poderem testar.
 *
 * Princípio: nada sai sem aprovação. Quem aprova é o Emanuel na app (papel "owner"). A única exceção
 * é a política "sensiveis_com_sim", que ele tem de ligar na app: aí os pedidos operacionais do Chefe
 * (sem dinheiro, reembolsos nem reclamações) seguem sozinhos, com limite por dia.
 */

/** tudo_com_sim = cada mensagem precisa do sim do Emanuel (por defeito). sensiveis_com_sim = só dinheiro, reembolsos e reclamações. */
export type SendPolicy = "tudo_com_sim" | "sensiveis_com_sim";
export const SEND_POLICIES: SendPolicy[] = ["tudo_com_sim", "sensiveis_com_sim"];

export type OutboxCategory = "dinheiro" | "reembolso" | "reclamacao" | "operacional";

export type OutboxStatus =
  | "por_aprovar"
  | "aprovada"
  | "a_enviar"
  | "enviada"
  /** A ponte levou a mensagem mas não confirmou o envio: nunca se reenvia sozinha. */
  | "por_confirmar"
  | "falhou"
  | "cancelada";

/** Tamanho máximo de uma mensagem enviada pela ponte. */
export const OUTBOX_MAX_CHARS = 3000;
/** Mensagens que seguem sem o sim do Emanuel, por dia (só com a política sensiveis_com_sim). */
export const AUTO_SEND_DAILY_CAP = 3;
/** Mensagens enviadas por execução da ponte (volume baixo, para não parecer envio em massa). */
export const SENDS_PER_RUN = 3;
/** Uma mensagem levada pela ponte sem confirmação passa a "por confirmar" ao fim deste tempo. */
export const CLAIM_STALE_MS = 30 * 60_000;

/**
 * Palavras que tornam uma mensagem sensível. Na dúvida, a mensagem é sensível: um falso alarme
 * só pede um sim a mais; um falso "operacional" mandava dinheiro ou reclamações sem o Emanuel ver.
 */
const MONEY = /(€|\beur\b|\beuros?\b|\busd\b|\$|\bprice|\bpric(e|ing)\b|\bcost|\bfee\b|\bfees\b|\bcharg|\binvoice|\bpay(ment|ing|s)?\b|\bpaid\b|\bquot(e|ation)|\bdiscount|\bbalance|\btop.?up|\bcredit|\bdebit|\bpreço|\bfatura|\bpagamento|\bpagar|\bcobra|\btaxa|\bdesconto|\bsaldo)/i;
const REFUND = /(\brefund|\breimburs|\bcompensat|\bmoney back|\breturn the money|\breembols|\bcompensa)/i;
const COMPLAINT = /(\bcomplain|\bwrong\b|\bdamaged?\b|\bbroken\b|\bfraud|\bdispute|\bnot the same\b|\bdifferent (product|item)|\bmistake|\bunacceptable|\bescalat|\bclaim\b|\breclama|\berrad|\bdanificad|\bfraude|\bdisputa|\binaceit)/i;

/** Categoria de uma mensagem pelo texto. Reembolso > dinheiro > reclamação > operacional. */
export function classifyOutbox(text: string): OutboxCategory {
  if (REFUND.test(text)) return "reembolso";
  if (MONEY.test(text)) return "dinheiro";
  if (COMPLAINT.test(text)) return "reclamacao";
  return "operacional";
}

/** A categoria declarada por quem pede só pode tornar a mensagem mais sensível, nunca menos. */
export function effectiveCategory(text: string, declared?: string | null): OutboxCategory {
  const byText = classifyOutbox(text);
  if (byText !== "operacional") return byText;
  return declared === "dinheiro" || declared === "reembolso" || declared === "reclamacao" ? declared : "operacional";
}

/** Uma mensagem pedida pelo Chefe ou por uma rotina pode seguir sem o sim do Emanuel? */
export function canAutoApprove(input: {
  policy: SendPolicy | string | null | undefined;
  category: OutboxCategory;
  /** Mensagens aprovadas sozinhas hoje (dia de Lisboa). */
  autoApprovedToday: number;
  /** Primeira mensagem num grupo (apresentação) precisa sempre do sim. */
  firstInChat: boolean;
}): { ok: boolean; why: string } {
  if (input.policy !== "sensiveis_com_sim") return { ok: false, why: "cada mensagem precisa do sim do Emanuel" };
  if (input.firstInChat) return { ok: false, why: "a primeira mensagem num grupo precisa sempre do sim do Emanuel" };
  if (input.category !== "operacional") return { ok: false, why: `mensagem de ${categoryLabel(input.category)}: precisa do sim do Emanuel` };
  if (input.autoApprovedToday >= AUTO_SEND_DAILY_CAP)
    return { ok: false, why: `já seguiram ${input.autoApprovedToday} mensagens sem sim hoje (limite ${AUTO_SEND_DAILY_CAP})` };
  return { ok: true, why: "operacional, segue sem sim (política do Emanuel)" };
}

/**
 * Lembretes e confirmações de tarefas: só no grupo da equipa, só operacionais, só com a regra ligada pelo Emanuel
 * e nunca como 1.ª mensagem no grupo (a 1.ª é a apresentação, sempre com o sim dele).
 */
export function canAutoSendTeamTask(input: { enabled: boolean; destino: string; category: OutboxCategory; firstInChat: boolean }): { ok: boolean; why: string } {
  if (input.destino !== "equipa") return { ok: false, why: "tarefas só se lembram no grupo da equipa" };
  if (!input.enabled) return { ok: false, why: "lembretes de tarefas precisam do sim do Emanuel (regra desligada)" };
  if (input.firstInChat) return { ok: false, why: "a primeira mensagem no grupo precisa sempre do sim do Emanuel" };
  if (input.category !== "operacional") return { ok: false, why: `mensagem de ${categoryLabel(input.category)}: precisa do sim do Emanuel` };
  return { ok: true, why: "lembrete de tarefa no grupo da equipa, segue sem sim (regra do Emanuel)" };
}

export function categoryLabel(c: OutboxCategory): string {
  return c === "dinheiro" ? "dinheiro" : c === "reembolso" ? "reembolso" : c === "reclamacao" ? "reclamação" : "operacional";
}

/** Limpa o texto antes de o guardar: sem espaços a mais, com limite de tamanho. */
export function cleanOutboxText(raw: string): { ok: true; text: string } | { ok: false; error: string } {
  const text = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return { ok: false, error: "Mensagem vazia." };
  if (text.length > OUTBOX_MAX_CHARS) return { ok: false, error: `Mensagem com mais de ${OUTBOX_MAX_CHARS} caracteres.` };
  return { ok: true, text };
}

/** Impressão digital do texto, para reconhecer a mensagem quando a ponte a lê de volta no grupo. */
export function textHash(text: string): string {
  const norm = text.replace(/\s+/g, " ").trim().toLowerCase();
  return createHash("sha256").update(norm).digest("hex").slice(0, 32);
}

/** Dia de Lisboa (AAAA-MM-DD), para o limite diário. */
export function lisbonDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export type OutboxRow = { id: string; status: OutboxStatus; chatJid: string; text: string; approvedAt: Date | null; claimedAt: Date | null };

/**
 * O que a ponte leva nesta execução: só aprovadas, do grupo permitido, pela ordem de aprovação, no máximo SENDS_PER_RUN.
 * Mensagens noutro grupo ficam à espera (o envio na v1 é só para o grupo da Mia).
 */
export function pickForRun(rows: OutboxRow[], allowedChats: string[]): OutboxRow[] {
  const allowed = new Set(allowedChats.filter(Boolean));
  return rows
    .filter((r) => r.status === "aprovada" && allowed.has(r.chatJid))
    .sort((a, b) => (a.approvedAt?.getTime() ?? 0) - (b.approvedAt?.getTime() ?? 0))
    .slice(0, SENDS_PER_RUN);
}

/** Levadas pela ponte sem notícias há mais de CLAIM_STALE_MS: passam a "por confirmar" (nunca a "aprovada"). */
export function staleClaims(rows: OutboxRow[], now: Date): OutboxRow[] {
  return rows.filter((r) => r.status === "a_enviar" && r.claimedAt && now.getTime() - r.claimedAt.getTime() > CLAIM_STALE_MS);
}

/**
 * Mensagens nossas lidas no grupo que provam o envio de uma mensagem "a enviar" ou "por confirmar"
 * (a ponte enviou mas não chegou a avisar a app). Devolve pares id da fila -> id da mensagem do WhatsApp.
 */
export function matchSentEcho(
  pending: { id: string; chatJid: string; hash: string; status: OutboxStatus }[],
  echoes: { chatJid: string; msgId: string; fromMe: boolean; text: string }[],
): { id: string; msgId: string }[] {
  const out: { id: string; msgId: string }[] = [];
  const used = new Set<string>();
  for (const p of pending) {
    if (p.status !== "a_enviar" && p.status !== "por_confirmar") continue;
    const e = echoes.find((x) => x.fromMe && x.chatJid === p.chatJid && !used.has(x.msgId) && textHash(x.text) === p.hash);
    if (e) {
      used.add(e.msgId);
      out.push({ id: p.id, msgId: e.msgId });
    }
  }
  return out;
}
