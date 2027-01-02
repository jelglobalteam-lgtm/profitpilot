import { scanMiaCost } from "@/lib/cost-guard-core";
import { orderNums, reminderText, type MiaBatchPlan } from "@/lib/cs-mia-batch";
import { isLabelAsk, labelListText } from "@/lib/mia-label-list";
import { formatMiaItem, withoutGreeting } from "@/lib/mia-message-format";
import { classifyOutbox } from "@/lib/whatsapp-outbox-core";
import { OUTBOX_MAX_CHARS, isServerWritten } from "@/lib/whatsapp-outbox-limits";

/**
 * No máximo duas mensagens à Mia com tudo o que está por enviar, dinheiro e perguntas (Emanuel, 22/12/2026 18:51 e 23/12/2026 20:43): os rascunhos das rotinas, os
 * lembretes e os pedidos da fila, em pontos numerados, os urgentes primeiro.
 */
type Lang = "en" | "pt";
type QueueRow = { id: string; status: string; kind: string; text: string; textPt: string; createdAt: string; reason: string; miaMessageIds: string[]; cost?: unknown; category?: string };

export type JointItem = {
  /** "f:<id>" (fila do WhatsApp) ou "m:<id>" (pedido em cs_mia_messages). */
  key: string;
  from: "fila" | "rascunho" | "lembrete";
  id: string;
  en: string;
  pt: string;
  reason: string;
  createdAt: string;
  urgent: boolean;
  /** Fala de dinheiro, reembolso ou reclamação: vai numa mensagem à parte das perguntas simples. */
  money: boolean;
  /** Pontos que já traz numerados (uma mensagem da fila que junta várias encomendas). 0 = é um só ponto. */
  points: number;
  miaIds: string[];
};

const POINT = /^\s*\d{1,2}[.)]\s+/;
const pointCount = (text: string) => {
  const n = text.split("\n").filter((l) => POINT.test(l)).length;
  return n >= 2 ? n : 0;
};
const withoutThanks = (text: string) => text.replace(/\s*(?:Thank you|Obrigad[oa])\s*[.!]?\s*$/i, "").trim();

/** O que perde o efeito se a Mia só vir amanhã: mudar a morada ou o artigo, cancelar ou segurar. Só muda a ordem. */
export function isUrgentAsk(en: string): boolean {
  return /\burgent\b|\b(?:cancel|hold)\b|\b(?:chang|correct|updat|replac)\w*\b[^.?!\n]*\b(?:address|part|item|variant|size|colou?r)\b|\bstill (?:be |possible)|\bbefore (?:it|the (?:parcel|package|order)) (?:leaves|ships)|\bnot (?:ship|destroy)\b/i.test(en);
}

/**
 * O que se lê com mais atenção. Só separa e destaca as mensagens na página: a regra de envio continua a usar
 * classifyOutbox. "Fully paid orders" descreve as encomendas, não pede dinheiro.
 */
export function isMoneyAsk(en: string, pt: string, category?: string): boolean {
  if (category && category !== "operacional" && classifyOutbox(en) === "operacional") return true;
  return classifyOutbox(en.replace(/\b(?:fully|already) paid\b/gi, "")) !== "operacional" || scanMiaCost(en, pt).maybe.length > 0;
}

const acceptsCost = (en: string, pt: string) => scanMiaCost(en, pt).accepts.length > 0;

/** Pedidos das rotinas que aceitam um custo: não seguem até serem autorizados na app (mia-cost.ts) ou pedidos de novo com as palavras dele. */
export function costHeld(plan: Pick<MiaBatchPlan, "fresh" | "reminders">) {
  return [...plan.fresh, ...plan.reminders].filter((m) => acceptsCost(plan.reminders.includes(m) ? reminderText(m) : m.textEn, m.textPt));
}

/**
 * Uma mensagem da fila entra na mensagem única, salvo o envio junto e a lista diária (têm hora limite e regra própria) e as
 * que não têm os mesmos pontos em português e em inglês, porque a numeração deixava de bater certo. As que aceitam um
 * custo vão sempre à parte, com a sua confirmação do valor.
 */
export function isJoinable(o: Pick<QueueRow, "status" | "kind" | "text" | "textPt" | "cost">): boolean {
  return !o.cost && !acceptsCost(o.text, o.textPt) && o.status === "por_aprovar" && !isServerWritten(o.kind) && Boolean(o.textPt.trim()) && pointCount(o.text) === pointCount(o.textPt);
}

/** Tudo o que pode ir na mensagem, pela ordem em que vai: urgentes, mensagens da fila já com pontos, resto, lembretes. */
export function jointItems(plan: Pick<MiaBatchPlan, "fresh" | "reminders">, queue: QueueRow[]): JointItem[] {
  const held = new Set(costHeld(plan).map((m) => m.id));
  const items: JointItem[] = [
    ...queue.filter(isJoinable).map((o) => ({
      key: `f:${o.id}`, from: "fila" as const, id: o.id, en: o.text, pt: o.textPt, reason: o.reason, createdAt: o.createdAt,
      urgent: isUrgentAsk(o.text), money: isMoneyAsk(o.text, o.textPt, o.category), points: pointCount(o.text), miaIds: o.miaMessageIds,
    })),
    ...plan.fresh.filter((m) => !held.has(m.id)).map((m) => ({
      key: `m:${m.id}`, from: "rascunho" as const, id: m.id, en: m.textEn, pt: m.textPt, reason: "", createdAt: m.createdAt,
      urgent: isUrgentAsk(m.textEn), money: isMoneyAsk(m.textEn, m.textPt), points: 0, miaIds: [m.id],
    })),
    // Depois de uma resposta intermédia da Mia, o lembrete usa o texto de seguimento escrito pela rotina, não a pergunta original.
    ...plan.reminders.filter((m) => !held.has(m.id)).map((m) => ({
      key: `m:${m.id}`, from: "lembrete" as const, id: m.id, en: reminderText(m), pt: m.textPt, reason: "", createdAt: m.createdAt,
      urgent: false, money: isMoneyAsk(reminderText(m), m.textPt), points: 0, miaIds: [m.id],
    })),
  ];
  return items.sort((a, b) => section(a) - section(b) || a.createdAt.localeCompare(b.createdAt));
}

/** As mensagens a aprovar, cada uma com o seu sim: primeiro a do dinheiro, depois a das perguntas (Emanuel, 23/12/2026). */
export function jointGroups(items: JointItem[]): { money: boolean; items: JointItem[] }[] {
  return [true, false].map((money) => ({ money, items: items.filter((i) => i.money === money) })).filter((g) => g.items.length > 0);
}

const section = (i: JointItem) => (i.from === "lembrete" ? 3 : i.points ? 1 : i.urgent ? 0 : 2);

const WORDS = {
  en: { urgent: "*URGENT*", other: "*Other requests*", reminder: "*Reminder: still waiting for your answer*", thanks: "Thank you." },
  pt: { urgent: "*URGENTE*", other: "*Outros pedidos*", reminder: "*Lembrete: ainda sem a sua resposta*", thanks: "Obrigado." },
};

/** Um ponto. As mensagens da fila mantêm as linhas como foram escritas; os pedidos das rotinas arrumam-se por encomenda. */
function pointText(i: JointItem, lang: Lang): string {
  const raw = withoutThanks(withoutGreeting(lang === "en" ? i.en : i.pt || i.en));
  if (i.from === "fila") return raw;
  return formatMiaItem(raw.charAt(0).toUpperCase() + raw.slice(1), lang) || (lang === "pt" ? pointText(i, "en") : "");
}

/** "All orders below are …": com outros pedidos a seguir, "below" passa a dizer os pontos a que se refere. */
function scoped(text: string, from: number, to: number, lang: Lang): string {
  const start = text.split("\n").findIndex((l) => POINT.test(l));
  return text
    .split("\n")
    .map((l, k) => (k >= start ? l : lang === "en" ? l.replace(/\bbelow\b/i, `in points ${from} to ${to}`) : l.replace(/\babaixo\b/i, `dos pontos ${from} a ${to}`)))
    .join("\n");
}

function compose(items: JointItem[], lang: Lang): string {
  const w = WORDS[lang];
  // Só uma mensagem da fila: segue tal como foi pedida.
  if (items.length === 1 && items[0].from === "fila") return lang === "en" ? items[0].en : items[0].pt;
  const parts: string[] = [];
  let n = 0;
  let last = -1;
  // Os pacotes só com etiqueta de cada secção vão num ponto, no lugar do primeiro.
  const labels = (s: number) => items.filter((i) => section(i) === s && i.from !== "fila" && isLabelAsk(i));
  const single = items.length < 2 || (items.every((i) => section(i) === section(items[0])) && labels(section(items[0])).length === items.length);
  for (const i of items) {
    const s = section(i);
    const list = labels(s);
    const listed = list.length > 1 && list.includes(i);
    if (listed && i !== list[0]) continue;
    if (s !== last) {
      if (s === 3) parts.push(w.reminder);
      else if (items.length > 1 && s === 0) parts.push(w.urgent);
      else if (last !== -1 && s === 2) parts.push(w.other);
    }
    last = s;
    const text = listed ? labelListText(list, lang) : pointText(i, lang);
    if (i.points) parts.push(scoped(text, n + 1, n + i.points, lang).split("\n").map((l) => (POINT.test(l) ? l.replace(POINT, `${++n}. `) : l)).join("\n"));
    else parts.push(single ? text : `${++n}. ${text}`);
  }
  return parts.length ? `${parts.join("\n\n")}\n\n${w.thanks}` : "";
}

export type JointMessage = {
  keys: string[];
  /** Pedidos de cs_mia_messages que leva, incluindo os das mensagens da fila que junta. */
  miaIds: string[];
  outboxIds: string[];
  text: string;
  textPt: string;
  /** Escolhidos que não cabem no limite do WhatsApp: ficam para a mensagem seguinte. */
  left: number;
};

/** A mensagem tal como se aprova. only: só estes (os que ele não deixou de fora). */
export function buildJoint(items: JointItem[], only?: ReadonlySet<string>): JointMessage {
  const chosen = items.filter((i) => !only || only.has(i.key));
  let fit: JointItem[] = [];
  for (const i of chosen) {
    if (!pointText(i, "en")) continue;
    const next = [...fit, i];
    if (compose(next, "en").length <= OUTBOX_MAX_CHARS) fit = next;
  }
  return {
    keys: fit.map((i) => i.key),
    miaIds: [...new Set(fit.flatMap((i) => i.miaIds))],
    outboxIds: fit.filter((i) => i.from === "fila").map((i) => i.id),
    text: compose(fit, "en"),
    textPt: compose(fit, "pt"),
    left: chosen.length - fit.length,
  };
}

/** Encomendas que estão em mais de um dos pedidos escolhidos (para avisar antes de aprovar). */
export function repeatedOrders(items: JointItem[]): string[] {
  const seen = new Map<string, number>();
  for (const i of items) for (const n of new Set(orderNums(i.en))) seen.set(n, (seen.get(n) ?? 0) + 1);
  return [...seen].filter(([, c]) => c > 1).map(([n]) => n);
}

export type OpenPoint = { messageId: string; n: number | null; orders: string[]; text: string; sentAt: string };

/** Os pontos de uma mensagem, com as linhas de cada um. Sem numeração, a mensagem é um só ponto. */
export function splitPoints(text: string): { n: number | null; text: string }[] {
  if (!pointCount(text)) return [{ n: null, text: text.trim() }];
  const out: { n: number; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    if (POINT.test(line)) out.push({ n: Number(line.trim().match(/^\d+/)?.[0]), lines: [line.replace(POINT, "")] });
    // Os títulos ("*Returned parcels*") são da mensagem, não do ponto anterior.
    else if (out.length && !/^\s*\*[^*]+\*\s*$/.test(line)) out[out.length - 1].lines.push(line);
  }
  return out.map((p) => ({ n: p.n, text: p.lines.join("\n").trim() }));
}

/**
 * Pontos já enviados em que a Mia ainda não falou da encomenda. A Mia às vezes salta pontos de uma lista. Sem ler o
 * conteúdo: só se sabe que ela citou o número (com #) depois do envio. As faturas dela citam encomendas e não contam.
 * Um pedido repetido numa mensagem mais recente conta só nessa.
 */
export function openPoints(sent: { id: string; text: string; textPt: string; sentAt: string | null }[], replies: { at: string; text: string }[]): OpenPoint[] {
  const said = replies.filter((r) => !/Invoice Number\s*:/i.test(r.text)).map((r) => ({ at: Date.parse(r.at), nums: new Set(orderNums(r.text)) }));
  const newer = new Set<string>();
  const out: OpenPoint[] = [];
  for (const m of [...sent].filter((s) => s.sentAt).sort((a, b) => Date.parse(b.sentAt as string) - Date.parse(a.sentAt as string))) {
    const at = Date.parse(m.sentAt as string);
    const en = splitPoints(m.text);
    const pt = splitPoints(m.textPt);
    const here = new Set<string>();
    en.forEach((p, i) => {
      const orders = [...new Set(orderNums(p.text))];
      orders.forEach((o) => here.add(o));
      const open = orders.filter((o) => !newer.has(o) && !said.some((r) => r.at > at && r.nums.has(o)));
      if (open.length) out.push({ messageId: m.id, n: p.n, orders: open, text: (pt.length === en.length ? pt[i].text : "") || p.text, sentAt: m.sentAt as string });
    });
    here.forEach((o) => newer.add(o));
  }
  return out;
}
