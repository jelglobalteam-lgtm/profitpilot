import { lisbonDay } from "@/lib/whatsapp-outbox-core";

/**
 * Regras puras das respostas a quem escreve no grupo da equipa ("Chefe JEL"), sem base de dados, para se poderem testar.
 *
 * Um pedido é o conjunto de mensagens que uma pessoa dirige ao Chefe. Fica guardado até ter fim: resposta dada,
 * ou fechado sem resposta por já não ser preciso. Decisões do Emanuel de 22/12/2026: ler sempre o grupo antes de enviar;
 * ao que é fácil responde-se logo; ao resto diz-se que se vai ver e dá-se a resposta quando houver.
 */

export type AskStatus =
  /** Ainda sem nenhuma resposta (ou reaberto por uma mensagem nova). */
  | "aberto"
  /** Já se disse que se vai ver: falta a resposta. */
  | "a_avaliar"
  /** Depende do Emanuel: a pessoa já o sabe. */
  | "espera_emanuel"
  /** Fez-se uma pergunta de volta. */
  | "espera_pessoa"
  | "respondido"
  /** Acabou sem resposta (já não era preciso, ou não era para o Chefe). */
  | "fechado";

export const LIVE_STATUSES: AskStatus[] = ["aberto", "a_avaliar", "espera_emanuel", "espera_pessoa"];

export const REPLY_TYPES = ["resposta", "a_avaliar", "pergunta", "depende_emanuel"] as const;
export type ReplyType = (typeof REPLY_TYPES)[number];

/** Estado do pedido depois de a ponte confirmar o envio de cada tipo de resposta. */
export const STATUS_AFTER: Record<ReplyType, AskStatus> = {
  resposta: "respondido",
  a_avaliar: "a_avaliar",
  pergunta: "espera_pessoa",
  depende_emanuel: "espera_emanuel",
};

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Silêncio no grupo antes de acordar o Chefe, para juntar mensagens seguidas. */
export const QUIET_MS = 20_000;
/** O mesmo, quando a pessoa não o chamou: costuma escrever em várias mensagens, e um só aviso chega. */
export const QUIET_HEARD_MS = 60_000;
/** Entre dois avisos ao Chefe: o que chegar entretanto é visto por quem já está a responder. */
export const WAKE_COOLDOWN_MS = 5 * MIN;
/** Avisos ao Chefe por dia (cada um gasta uso do Claude). */
export const WAKES_PER_DAY = 20;
/** Tempo que a ponte fica ligada à espera da primeira resposta. */
export const WAIT_REPLY_MS = 8 * MIN;
/** Tempo que a ponte fica ligada depois de responder, para a conversa continuar. */
export const WAIT_TALK_MS = 10 * MIN;
/** Uma pergunta de quem acabou de receber resposta também é para o Chefe. */
export const FOLLOW_UP_MS = 30 * MIN;
/** Mensagens mais antigas do que isto já não abrem pedidos. */
export const ASK_MAX_AGE_MS = 24 * HOUR;
/** Sem reação da pessoa a uma pergunta de volta, o pedido fecha. */
export const WAIT_PERSON_MS = 48 * HOUR;

const NAME_FIRST = /^[\s,.!@]*(?:(?:ol[aá]|oi|bom dia|boa tarde|boa noite)[\s,.!@]+)?(?:chefe|jel)(?![\p{L}\p{N}])/iu;

/** A mensagem é para o Chefe? Na dúvida não é: não se mete em conversas dos outros. */
export function isAddressed(
  m: { fromMe: boolean; text: string; toBot?: boolean; at: Date },
  ctx: { awaitingPerson: boolean; lastReplyAt: Date | null },
): boolean {
  if (m.fromMe) return false;
  if (m.toBot || ctx.awaitingPerson) return true;
  if (NAME_FIRST.test(m.text)) return true;
  const since = ctx.lastReplyAt ? m.at.getTime() - ctx.lastReplyAt.getTime() : Infinity;
  return since >= 0 && since <= FOLLOW_UP_MS && m.text.includes("?");
}

/** Quando voltar a avisar o Chefe de um pedido que ficou aberto, conforme os avisos já feitos neste estado. */
export function nextWakeAt(status: AskStatus, wakes: number, now: Date): Date | null {
  const at = (ms: number) => new Date(now.getTime() + ms);
  if (status === "aberto") return at(wakes < 3 ? 15 * MIN : 4 * HOUR);
  if (status === "a_avaliar") return at(wakes === 0 ? 4 * HOUR : wakes === 1 ? 8 * HOUR : 24 * HOUR);
  if (status === "espera_emanuel") return at(24 * HOUR);
  return null;
}

/** Cobranças de pedidos antigos só entre as 9h e as 20h de Lisboa; uma mensagem nova conta a qualquer hora. */
export function isFollowUpTime(now: Date): boolean {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hour: "2-digit", hourCycle: "h23" }).format(now));
  return h >= 9 && h < 20;
}

export type AskRow = { status: AskStatus; wakeAt: Date | null; lastWakeAt: Date | null; replyPending: boolean };

const THANKS =
  /^(?:(?:muito |mt )?obrigad[oa]s?|obg|ok(?:ay|ey)?|certo|perfeito|combinado|boa|[oó]timo|excelente|bom dia|boa tarde|boa noite|at[eé] (?:logo|amanh[aã])|a todos|chefe|[\s,.!]|\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}\u200d\ufe0f])+$/iu;

/** Alguém a quem o Chefe está sempre atento escreveu sem o chamar: vale um aviso, a não ser que seja só um "obrigada". */
export function isHeard(m: { fromMe: boolean; text: string }): boolean {
  return !m.fromMe && !THANKS.test(m.text.trim());
}

/** Pedidos de que o Chefe deve ser avisado agora. */
export function dueAsks<T extends AskRow>(asks: T[], now: Date): T[] {
  return asks.filter(
    (a) => !a.replyPending && a.wakeAt !== null && a.wakeAt <= now && (a.status === "aberto" || isFollowUpTime(now)),
  );
}

/** Pode-se avisar o Chefe agora? Só com o grupo calado, com intervalo entre avisos e dentro do limite do dia. */
export function wakeGate(
  s: { lastHumanAt: Date | null; lastWakeAt: Date | null; wakeDay: string; wakesToday: number; quietMs?: number },
  now: Date,
): "sim" | "esperar" | "limite" {
  if (s.wakeDay === lisbonDay(now) && s.wakesToday >= WAKES_PER_DAY) return "limite";
  if (s.lastHumanAt && now.getTime() - s.lastHumanAt.getTime() < (s.quietMs ?? QUIET_MS)) return "esperar";
  if (s.lastWakeAt && now.getTime() - s.lastWakeAt.getTime() < WAKE_COOLDOWN_MS) return "esperar";
  return "sim";
}

/** A ponte deve continuar ligada? Só por quem espera a primeira resposta ou por uma conversa a decorrer. */
export function shouldStay(
  s: { asks: AskRow[]; gate: "sim" | "esperar" | "limite"; replyReady: boolean; lastReplySentAt: Date | null },
  now: Date,
): boolean {
  if (s.replyReady) return true;
  if (s.lastReplySentAt && now.getTime() - s.lastReplySentAt.getTime() < WAIT_TALK_MS) return true;
  return s.asks.some((a) => {
    if (a.status !== "aberto") return false;
    if (a.lastWakeAt && now.getTime() - a.lastWakeAt.getTime() < WAIT_REPLY_MS) return true;
    return s.gate === "esperar" && a.wakeAt !== null && a.wakeAt <= now;
  });
}

/** Pedido aberto há tempo demais, para se ver na app e no conector. */
export function isOverdue(a: { status: AskStatus; since: Date }, now: Date): boolean {
  const age = now.getTime() - a.since.getTime();
  if (a.status === "aberto") return age > HOUR;
  if (a.status === "a_avaliar" || a.status === "espera_emanuel") return age > 24 * HOUR;
  return false;
}

const TIME_PROMISE =
  /(\b\d+\s*(?:min(?:utos?)?|h|horas?|dias?)\b|\b(?:às|as|até às|pelas)\s+\d{1,2}(?:[h:]\d{0,2})?\b|\b(?:hoje|amanhã|ainda esta (?:manhã|tarde|noite|semana)|(?:daqui|dentro de|em) (?:a )?(?:pouco|breve|minutos|horas))(?![\p{L}]))/iu;
const EMAIL = /[\w.+-]+@[\w-]+\.[a-z]{2,}/i;
const PHONE = /(?:\+|\b00)\d[\d\s().-]{7,}\d/;

/** O que nunca pode ir numa resposta do grupo. Devolve o motivo, ou null se o texto serve. */
export function replyProblem(type: ReplyType, text: string): string | null {
  if (type === "a_avaliar" && TIME_PROMISE.test(text))
    return "Ao dizer que se vai ver não se promete hora nem prazo: tirar a referência ao tempo.";
  if (type === "pergunta" && !text.includes("?")) return "Uma pergunta de volta tem de ter a pergunta.";
  if (EMAIL.test(text) || PHONE.test(text))
    return "A resposta leva um email ou telefone: no grupo identifica-se o caso só pelo número da encomenda.";
  return null;
}

/** Endereço da tarefa do Claude que responde no grupo, como a página da tarefa o mostra. */
export const WAKE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/;

/** Texto fixo do aviso: nunca leva o que as pessoas escreveram, que se lê pela app como dado. */
export const WAKE_TEXT =
  "Há pedidos por tratar no grupo da equipa. Ler whatsapp_team_pending e responder com whatsapp_team_reply, seguindo o texto desta tarefa. Se houver 'seguradas', conferir cada uma com whatsapp_team_check.";
