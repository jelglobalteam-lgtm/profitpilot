import { createHash } from "node:crypto";
import { OUTBOX_MAX_CHARS } from "@/lib/whatsapp-outbox-limits";

/**
 * Regras puras do envio de mensagens pela ponte WhatsApp (sem base de dados), para se poderem testar.
 *
 * Princípio: nada sai sem aprovação. Quem aprova é o Emanuel na app (papel "owner"). A única exceção
 * é a política "sensiveis_com_sim", que ele tem de ligar na app: aí os pedidos operacionais do Chefe
 * (sem dinheiro, reembolsos nem reclamações) seguem sozinhos, com limite por dia. Com qualquer política,
 * também sai sozinho o pedido de juntar partes escrito pelo servidor (mia-ship-together.ts), no mesmo limite,
 * e, nas lojas de DAILY_LIST_AUTO_STORES, a lista diária de encomendas (mia-daily-list.ts), uma por dia.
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

/** Mensagens para a Mia que seguem sem o sim do Emanuel, por dia. */
export const AUTO_SEND_DAILY_CAP = 3;
/**
 * Lojas cuja lista diária sai sem o sim, só no formato de uma peça por linha (Emanuel, 24/12/2026 01:53). Ele viu o texto da
 * RivaSylt; o das outras lojas leva o nome da loja e fica por aprovar até ele o ver.
 */
const DAILY_LIST_AUTO_STORES = ["rivasylt-it"];
export const isDailyListAuto = (store: string) => DAILY_LIST_AUTO_STORES.includes(store);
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
  /** Pedido de juntar partes escrito e verificado pelo servidor: não depende da política (Emanuel, 22/12/2026 09:54). */
  shipTogether?: boolean;
  /** Loja da lista diária escrita e verificada pelo servidor. O limite é dela: uma por loja e por dia. */
  dailyList?: string;
}): { ok: boolean; why: string } {
  if (input.dailyList && !isDailyListAuto(input.dailyList)) return { ok: false, why: "a lista diária desta loja ainda precisa do sim" };
  const written = input.shipTogether || input.dailyList;
  if (!written && input.policy !== "sensiveis_com_sim") return { ok: false, why: "a regra em vigor pede o sim para todas as mensagens" };
  if (input.firstInChat) return { ok: false, why: "é a primeira mensagem neste grupo" };
  if (input.dailyList) return { ok: true, why: "lista diária de encomendas pagas: sai sem aprovação" };
  if (!written && input.category !== "operacional") return { ok: false, why: `fala de ${categoryLabel(input.category)}` };
  if (input.autoApprovedToday >= AUTO_SEND_DAILY_CAP)
    return { ok: false, why: `já seguiram hoje ${input.autoApprovedToday} mensagens sem sim (limite ${AUTO_SEND_DAILY_CAP})` };
  if (input.shipTogether) return { ok: true, why: "pedido para enviar as partes juntas: sai sem aprovação" };
  return { ok: true, why: "operacional, segue sem sim (política do Emanuel)" };
}

/** Travão contra repetições: mensagens por dia no grupo da equipa. */
export const TEAM_DAILY_CAP = 30;
/** Lugares só para os avisos do vigia das automações, além dos outros. */
export const ALARM_DAILY_CAP = 10;

/**
 * Grupo da equipa ("Chefe JEL"): as mensagens saem sem aprovação (Emanuel, 20/12/2026 23:47).
 * Só pára no travão diário, para uma rotina com erro não encher o grupo.
 */
export function canAutoSendTeam(input: { destino: string; sentToday: number; alarm?: boolean }): { ok: boolean; why: string } {
  if (input.destino !== "equipa") return { ok: false, why: "só o grupo da equipa recebe mensagens sem aprovação" };
  const cap = input.alarm ? ALARM_DAILY_CAP : TEAM_DAILY_CAP;
  if (input.sentToday >= cap)
    return { ok: false, why: `já seguiram hoje ${input.sentToday} mensagens para o grupo da equipa (travão de ${cap})` };
  return { ok: true, why: "grupo da equipa: sai sem aprovação" };
}

/** Mensagens feitas pela própria app: retirá-las perdia o pedido, porque a app não o volta a fazer. */
const APP_REQUESTERS = new Set(["emanuel", "conferência de faturas", "lembretes", "tarefas"]);

/** O conector pode retirar esta mensagem da fila? Só as pedidas pelo conector e ainda por aprovar. Nunca aprova. */
export function canWithdraw(row: { status: string; requestedBy?: string | null }): { ok: true } | { ok: false; error: string } {
  if (row.status !== "por_aprovar") return { ok: false, error: `Só se retira uma mensagem por aprovar (esta está ${row.status}).` };
  if (APP_REQUESTERS.has((row.requestedBy ?? "").trim().toLowerCase()))
    return { ok: false, error: "Esta mensagem foi feita pela app: só o Emanuel a cancela, na app." };
  return { ok: true };
}

/** Aprovações por palavras na conversa, por dia de Lisboa. O resto aprova-se na app. */
export const SPOKEN_DAILY_CAP = 3;
/** Entre o sim do Emanuel e a aprovação não pode passar mais do que isto. */
export const SPOKEN_MAX_AGE_MS = 2 * 3_600_000;
/** Tolerância para relógios desacertados. */
const SPOKEN_SKEW_MS = 2 * 60_000;

export type SpokenApproval = {
  /** Palavras exatas do Emanuel. */
  quote: string;
  /** Quando as escreveu (ISO com fuso). */
  saidAt: string;
  /** Id da mensagem dele na conversa (cmsg_...), para se poder conferir. */
  messageId: string;
  /** Impressão do texto que lhe foi mostrado (whatsapp_outbox). */
  fingerprint: string;
};

/** Impressão do que o Emanuel lê e do que segue para a Mia: muda se qualquer dos dois mudar. */
export function outboxFingerprint(row: { text: string; textPt?: string | null }): string {
  return createHash("sha256").update(JSON.stringify([row.text, row.textPt ?? ""])).digest("hex").slice(0, 16);
}

/**
 * O sim escrito na conversa serve para esta mensagem? (Emanuel, 22/12/2026 14:30)
 * O servidor não vê a conversa: não prova que a frase é dele. Confere o que pode e guarda a citação e o id para se conferir.
 */
export function canApproveSpoken(input: {
  row: { status: string; destino: "mia" | "equipa" | "primeflow"; text: string; textPt?: string | null; createdAt: Date };
  approval: SpokenApproval;
  /** Aprovadas por palavras hoje (dia de Lisboa). */
  spokenToday: number;
  /** Esta mensagem dele já serviu para aprovar alguma coisa. */
  messageUsed: boolean;
  now: Date;
}): { ok: true; saidAt: Date } | { ok: false; error: string } {
  const { row, approval, now } = input;
  const no = (error: string) => ({ ok: false as const, error });
  if (row.destino !== "mia") return no("Só se aprovam por palavras as mensagens para a Mia.");
  if (row.status !== "por_aprovar") return no(`A mensagem não está por aprovar (está ${row.status}).`);
  if (!approval.quote.trim()) return no("Faltam as palavras exatas do Emanuel ('quote').");
  if (!/^cmsg_[A-Za-z0-9]{8,}$/.test(approval.messageId)) return no("Falta o id da mensagem dele na conversa ('message_id', cmsg_...).");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(approval.saidAt) || Number.isNaN(Date.parse(approval.saidAt)))
    return no("'said_at' tem de ser a data e hora ISO com fuso, por exemplo 2026-12-22T14:29:31Z.");
  const saidAt = new Date(approval.saidAt);
  if (saidAt.getTime() > now.getTime() + SPOKEN_SKEW_MS) return no("A hora do sim está no futuro.");
  if (now.getTime() - saidAt.getTime() > SPOKEN_MAX_AGE_MS) return no("O sim tem mais de 2 horas: mostrar outra vez o texto e pedir um sim novo.");
  if (saidAt.getTime() < row.createdAt.getTime()) return no("O sim é anterior a esta mensagem: ele não pode ter visto este texto.");
  if (approval.fingerprint !== outboxFingerprint(row)) return no("O texto não é o que lhe foi mostrado: ler a fila, mostrar-lhe o texto atual e pedir um sim novo.");
  if (input.messageUsed) return no("Esse sim já serviu para uma aprovação: cada mensagem precisa do seu.");
  if (input.spokenToday >= SPOKEN_DAILY_CAP) return no(`Já foram aprovadas hoje ${input.spokenToday} por palavras (limite ${SPOKEN_DAILY_CAP}): esta aprova-se na app.`);
  return { ok: true, saidAt };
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
export function pickForRun(rows: OutboxRow[], allowedChats: string[], limit = SENDS_PER_RUN): OutboxRow[] {
  const allowed = new Set(allowedChats.filter(Boolean));
  return rows
    .filter((r) => r.status === "aprovada" && allowed.has(r.chatJid))
    .sort((a, b) => (a.approvedAt?.getTime() ?? 0) - (b.approvedAt?.getTime() ?? 0))
    .slice(0, Math.max(0, Math.min(limit, SENDS_PER_RUN)));
}

/** Texto livre para a equipa ("kind" vazio) escrito antes da última mensagem que chegou ao grupo: espera por nova conferência. */
export function isUnread(row: { kind?: string | null; seenAt?: Date | null }, lastWrite: Date | null): boolean {
  return !row.kind && Boolean(row.seenAt && lastWrite && lastWrite > row.seenAt);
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
