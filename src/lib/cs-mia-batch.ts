import type { CsMiaMessageView } from "@/lib/cs-types";
import { OUTBOX_MAX_CHARS } from "@/lib/whatsapp-outbox-limits";
import { miaBatchMessage, miaBatchMessagePt } from "@/lib/cs-quotes";

/**
 * Mensagem junta para a Mia: perguntas novas (rascunhos) e lembretes (pedidos "enviada" sem resposta há mais de 18 h).
 * Regras do lembrete (ficheiro 22, REVISÃO DOS RASCUNHOS À MIA, LEMBRETES; decisão do Emanuel, 19/12/2026):
 * - cita sempre o número da encomenda ou a ligação do produto (nunca "the parcel");
 * - ao 3.º lembrete do mesmo pedido não se lembra mais: decide o Emanuel.
 */
export const MIA_REMINDER_HOURS = 18;
/** Envios do mesmo pedido (o 1.º e os lembretes) a partir dos quais deixa de entrar na mensagem junta. */
export const MIA_MAX_SENDS = 3;

/**
 * Pedidos nossos à Mia. As rotinas gravaram alguns com direction "pedido" (que é o que se recebe dela) e a app
 * escondia-os (22/12/2026). Uma mensagem recebida fica sempre "respondida": um rascunho ou um enviado é nosso.
 */
export const MIA_ASKS = {
  $or: [
    { direction: "pergunta" as const },
    { status: { $in: ["rascunho" as const, "enviada" as const] } },
    { textEn: { $nin: ["", null] } },
  ],
};

/** O mesmo critério de MIA_ASKS, para um documento já lido. */
export function isMiaAsk(m: { direction?: string | null; status?: string | null; textEn?: string | null }): boolean {
  return m.direction === "pergunta" || m.status === "rascunho" || m.status === "enviada" || Boolean(m.textEn);
}

/** forUser: precisa de uma decisão do Emanuel; false = é a rotina que corrige (não se mostra ao Emanuel). */
export type MiaHeld = { message: CsMiaMessageView; why: string; forUser: boolean };
export type MiaBatchPlan = {
  fresh: CsMiaMessageView[];
  reminders: CsMiaMessageView[];
  /** Fora da mensagem junta, com o motivo: o Emanuel decide. */
  held: MiaHeld[];
  waiting: CsMiaMessageView[];
};

export const orderNums = (s: string) => [...s.matchAll(/#\s?(\d{3,6})\b/g)].map((x) => x[1]);
/** Texto do lembrete: o seguimento escrito pela rotina depois de uma resposta intermédia, ou a pergunta original. */
export const reminderText = (m: Pick<CsMiaMessageView, "followUp" | "textEn">) => m.followUp.trim() || m.textEn;
const identifies = (s: string) => orderNums(s).length > 0 || /https?:\/\//.test(s);

/** Pedidos que já vão numa mensagem da fila ainda por enviar (as enviadas e as canceladas não contam). */
export function queuedMiaIds(outbox: { status: string; miaMessageIds: string[] }[]): Set<string> {
  return new Set(outbox.filter((o) => o.status !== "enviada" && o.status !== "cancelada").flatMap((o) => o.miaMessageIds));
}

/**
 * inQueue: pedidos que já vão numa mensagem da fila do WhatsApp ainda por enviar. Ficam fora da mensagem junta,
 * senão o mesmo pedido aparecia em dois sítios e podia seguir duas vezes.
 */
export function planMiaBatch(messages: CsMiaMessageView[], now: number, inQueue: ReadonlySet<string> = new Set()): MiaBatchPlan {
  const all = messages.filter((m) => m.direction === "pergunta");
  const questions = all.filter((m) => !inQueue.has(m.id));
  const staleAt = now - MIA_REMINDER_HOURS * 3_600_000;
  const fresh = questions.filter((m) => m.status === "rascunho");
  // Encomendas já citadas num rascunho novo ou num pedido enviado há menos de 18 h não voltam a aparecer como lembrete.
  const recentNums = new Set([
    ...fresh.flatMap((m) => orderNums(m.textEn)),
    ...all.filter((m) => inQueue.has(m.id)).flatMap((m) => orderNums(m.textEn)),
    ...questions.filter((m) => m.status === "enviada" && new Date(m.updatedAt).getTime() >= staleAt).flatMap((m) => orderNums(m.textEn)),
  ]);
  const reminders: CsMiaMessageView[] = [];
  const held: MiaHeld[] = [];
  for (const m of questions) {
    if (m.status !== "enviada" || new Date(m.updatedAt).getTime() >= staleAt) continue;
    const nums = orderNums(m.textEn);
    if (nums.length > 0 && nums.every((n) => recentNums.has(n))) continue;
    if ((m.sentCount ?? 0) >= MIA_MAX_SENDS) {
      held.push({ message: m, why: `já foi enviado ${m.sentCount} vezes sem resposta definitiva`, forUser: true });
    } else if (!identifies(reminderText(m))) {
      held.push({ message: m, why: "o lembrete não diz a encomenda nem o produto: a rotina tem de o reescrever", forUser: false });
    } else {
      reminders.push(m);
    }
  }
  const out = new Set([...fresh, ...reminders, ...held.map((h) => h.message)]);
  const waiting = questions.filter((m) => m.status === "enviada" && !out.has(m));
  return { fresh, reminders, held, waiting };
}

/**
 * A mensagem junta tal como se aprova: os pedidos que leva, o texto que segue (inglês) e o que o Emanuel lê.
 * only: só estes pedidos (os que ele não deixou de fora). Os mais antigos primeiro; o que não couber numa mensagem
 * do WhatsApp fica para a seguinte (left).
 */
export function buildMiaBatch(plan: Pick<MiaBatchPlan, "fresh" | "reminders">, only?: ReadonlySet<string>): { ids: string[]; text: string; textPt: string; left: number } {
  const chosen = [
    ...[...plan.fresh].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((m) => ({ m, fresh: true })),
    ...plan.reminders.map((m) => ({ m, fresh: false })),
  ].filter(({ m }) => !only || only.has(m.id));
  const build = (items: typeof chosen) => {
    const fresh = items.filter((x) => x.fresh).map((x) => x.m);
    const reminders = items.filter((x) => !x.fresh).map((x) => x.m);
    return {
      ids: items.map((x) => x.m.id),
      // Depois de uma resposta intermédia da Mia, o lembrete usa o texto de seguimento escrito pela rotina, não a pergunta original.
      text: miaBatchMessage(fresh.map((m) => m.textEn), reminders.map(reminderText)),
      textPt: miaBatchMessagePt(fresh.map((m) => m.textPt), reminders.map((m) => m.textPt)),
    };
  };
  let n = chosen.length;
  let out = build(chosen);
  while (n > 1 && out.text.length > OUTBOX_MAX_CHARS) out = build(chosen.slice(0, --n));
  return { ...out, left: chosen.length - n };
}

/** Encomendas citadas neste texto que também aparecem noutra mensagem ainda por enviar (para avisar antes de aprovar). */
export function sharedOrders(text: string, others: string[]): string[] {
  const elsewhere = new Set(others.flatMap(orderNums));
  return [...new Set(orderNums(text))].filter((n) => elsewhere.has(n));
}
