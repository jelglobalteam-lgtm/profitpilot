import type { Part } from "@/lib/primeflow/core";
import { NO_CHOICES, WAITING_HOW, waitingWhy, type ItemChoices } from "@/lib/mia-item-choice";
import { asksShipTogether } from "@/lib/mia-ship-together";
import { goodsParts } from "@/lib/shipping-protection";

/**
 * Lista diária para a Mia no formato que ela pediu a 24/12/2026: uma peça por linha (1001-A-1), com tudo o que está pago e
 * ainda sem rastreio, também das encomendas de uma só peça. Ela só trata o que lá está, por isso a lista é sempre completa:
 * o que já se falou no grupo não sai dela, a não ser que se tenha pedido para não enviar ou que ela espere que se escolha o artigo.
 * Quem pede indica a loja; as peças e o texto são escritos aqui, pelos dados da PrimeFlow.
 */

/** Uma mensagem à mão no grupo conta como o mesmo pedido durante este tempo. */
export const GROUP_REPEAT_MS = 3 * 86_400_000;

/** Estados em que uma peça paga espera só pelo envio. */
const READY = new Set(["processing", "waiting for tracking update", "resend"]);
/** Peças que já não contam: canceladas ou reembolsadas. */
const GONE = /^(cancell?ed|refund(ed)?)$/i;
/** Peças que já saíram, mesmo que falte o rastreio nos dados. */
const SHIPPED = /transit|fulfilled|deliver/i;
/** Número de uma peça: encomenda, letra e número (a PrimeFlow também tem partes sem o último número). */
const PIECE = /^(\d+)-([A-Z]+)(?:-(\d+))?$/;

export type DailyOrder = { number: string; key: string; pieces: string[] };
export type DailyPlan = { orders: DailyOrder[]; out: string[] };

const hasLeft = (p: Part) => Boolean(p.tracking || p.localTracking || p.shippedOn) || SHIPPED.test(p.status);

/** As peças a enviar de uma encomenda. null = não há nada por enviar. Uma parte por pagar ou presa deixa a encomenda toda de fora. */
function planOrder(store: string, number: string, all: Part[]): DailyOrder | { why: string } | null {
  const parts = all.filter((p) => !GONE.test(p.status));
  const open = parts.filter((p) => !hasLeft(p));
  if (!open.length) return null;
  for (const p of parts) {
    if (PIECE.exec(p.number)?.[1] !== number) return { why: `peça com número inesperado (${p.number})` };
    if (!p.paid) return { why: `a peça ${p.number} está por ${p.quote > 0 ? "pagar" : "cotar"}` };
  }
  for (const p of open) {
    if (p.refunded) return { why: `a peça ${p.number} tem um estorno` };
    if (!READY.has(p.status.toLowerCase())) return { why: `a peça ${p.number} não está pronta para enviar (estado ${p.status || "desconhecido"})` };
  }
  const pieces = [...new Set(open.map((p) => p.number))].sort(byPiece);
  return { number, key: `${store}#${number}:${letters(pieces)}|`, pieces };
}

/** Todas as encomendas de uma loja com peças por enviar, pela ordem do número. `parts` tem de trazer as encomendas inteiras. */
export function planDailyList(store: string, parts: Part[]): DailyPlan {
  const by = new Map<string, Part[]>();
  for (const p of goodsParts(parts)) {
    const n = /^\d+/.exec(p.number)?.[0] ?? p.number;
    by.set(n, [...(by.get(n) ?? []), p]);
  }
  const plan: DailyPlan = { orders: [], out: [] };
  for (const [number, own] of [...by].sort(([a], [b]) => Number(a) - Number(b))) {
    const r = planOrder(store, number, own);
    if (r && "why" in r) plan.out.push(`#${number}: ${r.why}.`);
    else if (r) plan.orders.push(r);
  }
  return plan;
}

/** 1001-A-2 antes de 1001-A-10 e de 1001-B-1. */
const byPiece = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** Mesma forma da chave de planShipTogether com tudo pago, para um pedido não repetir o outro. */
const letters = (pieces: string[]) => [...new Set(pieces.map((p) => PIECE.exec(p)?.[2] ?? ""))].sort((a, b) => a.localeCompare(b)).join("+");

/** Loja e número guardados na chave de um pedido verificado. */
export function orderOfKey(key: string): { store: string; number: string; allPaid: boolean } | null {
  const m = /^([a-z-]+)#(\d+):[A-Z+]*\|([A-Z+]*)$/.exec(key);
  return m ? { store: m[1], number: m[2], allPaid: !m[3] } : null;
}

/** Hora da China até à qual ela trata a lista desse dia (Mia, 23/12/2026: 11:30). */
const CUTOFF_MIN = 11 * 60 + 30;

/** Dia de envio (AAAA-MM-DD) de uma lista que segue agora: hoje na China até à hora limite, depois o dia seguinte. */
export function listDay(now: Date): string {
  // A China está sempre em UTC+8, sem hora de verão.
  const china = new Date(now.getTime() + 8 * 3_600_000);
  if (china.getUTCHours() * 60 + china.getUTCMinutes() >= CUTOFF_MIN) china.setUTCDate(china.getUTCDate() + 1);
  return china.toISOString().slice(0, 10);
}

/** Hoje já não vai a tempo: uma lista pedida agora seria a do dia seguinte. */
export const pastCutoff = (now: Date) => listDay(now) !== new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

/** Tentativas de cada noite e a espera entre elas. */
export const NIGHTLY_TRIES = 3;
export const NIGHTLY_WAIT_MS = 30_000;
/** Primeira lista que a app envia sozinha: a de 24/12/2026 já tinha saído à mão. */
const NIGHTLY_FROM = "2026-12-25";
export const nightlyStarted = (now: Date) => listDay(now) >= NIGHTLY_FROM;

/** Resultado de um pedido de lista. Só "leitura" vale a pena repetir. */
export type ListState = "pedida" | "por_aprovar" | "ja_havia" | "repetida" | "vazia" | "leitura" | "recusada";

/** Encomendas pagas que não vão na lista e dependem de uma escolha nossa. */
export const waitingAlert = (waiting: string[]) => `Estas encomendas estão pagas, mas ficaram de fora da lista de hoje para a Mia:\n${waiting.join("\n")}\n${WAITING_HOW}`;

/** O que dizer ao grupo da equipa depois da lista da noite. "" = correu bem, nada a dizer. */
export function nightlyAlert(r: { state: ListState; message: string; missing?: string[]; out?: string[]; waiting?: string[] }, now: Date): string {
  const limit = new Date(`${listDay(now)}T03:30:00Z`).toLocaleTimeString("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const how = r.waiting?.length ? `\n${WAITING_HOW}` : "";
  // A lista à mão pode tê-las levado: diz-se só que esperam por nós.
  const held = r.waiting?.length ? `Há encomendas pagas à espera de uma escolha nossa:\n${r.waiting.join("\n")}${how}` : "";
  if (r.state === "repetida" && !r.missing?.length) return held;
  if (r.state === "repetida" && r.missing?.length)
    return `A lista de hoje para a Mia já tinha seguido no grupo e a app não a repetiu. Faltam nela estas peças, já pagas:\n${r.missing.join("\n")}\nPara seguirem hoje, têm de lhe ser pedidas até às ${limit}.${held ? `\n\n${held}` : ""}`;
  if (r.state === "vazia" && r.out?.length) return `Hoje não seguiu lista para a Mia: nenhuma encomenda está pronta. Ficaram de fora:\n${r.out.join("\n")}${how}`;
  if (r.state === "pedida" && r.waiting?.length) return waitingAlert(r.waiting);
  if (r.state === "leitura") return `A lista de hoje para a Mia não saiu: a app não conseguiu ler a PrimeFlow completa, mesmo depois de repetir. Para seguir hoje, tem de ser enviada à mão até às ${limit}.`;
  if (r.state === "recusada" || r.state === "por_aprovar") return `A lista de hoje para a Mia não saiu sozinha. ${r.state === "por_aprovar" ? "Está na app à espera do sim, em Operação, WhatsApp" : r.message.slice(0, 300)}. O limite dela é às ${limit}.`;
  return "";
}

export const listRef = (day: string, store: string) => `${day} ${store}`;
export const refDay = (ref: string) => ref.slice(0, 10);

/**
 * O formato aprovado para a RivaSylt a 24/12/2026. Nas outras lojas diz-se qual é, porque os números de encomenda podem
 * coincidir entre lojas. Se o texto mudar, volta a precisar de ser visto pelo Emanuel.
 */
export function dailyListMessage(store: string, storeLabel: string, pieces: string[]): { text: string; textPt: string } {
  const main = store === "rivasylt-it";
  const list = pieces.join("\n");
  return {
    text: `Here is today's list${main ? "" : ` for ${storeLabel}`}. Everything is paid, please keep items of the same order together:\n\n${list}`,
    textPt: `Aqui está a lista de hoje${main ? "" : ` da ${storeLabel}`}. Está tudo pago, mantenha juntas as peças da mesma encomenda:\n\n${list}`,
  };
}

/** As peças de uma lista, também à mão, com marcas ou várias na mesma linha: só contam as linhas que não têm mais nada. */
export function listedPieces(text: string): string[] {
  return text.split("\n").flatMap((l) => {
    const words = l.toUpperCase().split(/[\s,;#•*–—]+|(?<!\S)(?:-|\d+[.)])(?!\S)/).map((w) => w.replace(/[.:]+$/, "")).filter(Boolean);
    return words.every((w) => PIECE.test(w)) ? words : [];
  });
}

/**
 * Das peças dadas, as que já seguiram para o grupo em lista neste mesmo dia de envio. Menos de metade não é a mesma lista (pode
 * ser uma mensagem sobre uma peça): conta como nenhuma, porque a Mia só trata o que vai na lista e ela tem de sair.
 */
export function listedToday(group: Said[], pieces: string[], now: Date): string[] {
  const day = listDay(now);
  const sent = new Set(group.filter((g) => listDay(g.at) === day).flatMap((g) => listedPieces(g.text)));
  const again = pieces.filter((p) => sent.has(p));
  return again.length * 2 >= pieces.length ? again : [];
}

/** Pontos de uma mensagem numerada: o que se diz de uma encomenda não conta para as outras. */
const points = (text: string) => text.split(/\n(?=\s*\d+[.)]\s)/);
const mentions = (text: string, number: string) => new RegExp(`(^|\\D)${number}(\\D|$)`).test(text);

/**
 * Esta mensagem já pede para enviar esta encomenda junta? Com tudo pago (allPaid), um pedido antigo para segurar uma parte
 * até outra ser paga não é o mesmo: a Mia ainda não sabe que já pode enviar.
 */
export function alreadyAsked(text: string, number: string, allPaid: boolean): boolean {
  return points(text).some((p) => asksShipTogether(p, number) && !(allPaid && /\b(hold|until|once|waiting)\b/i.test(p)));
}

/** Pedimos à Mia para não enviar ou cancelar esta encomenda? Então não pode ir numa lista a pedir o envio. */
export function askedNotToShip(text: string, number: string): boolean {
  return points(text).some((p) => mentions(p, number) && /(\b(do not|don['’]?t|not to|stop)\b[^.\n]{0,30}\b(re)?(ship|send|process)|\bcancel)/i.test(p) && !asksShipTogether(p, number));
}

export type Said = { at: Date; text: string };

/** Um «não enviar» deixa de valer quando, depois dele, se deu à Mia a escolha que ela esperava. */
export function stillStopped(said: Said[], number: string, choices: ItemChoices): boolean {
  const chosen = choices.answered.get(number);
  return said.some((g) => askedNotToShip(g.text, number) && !(chosen && g.at < chosen));
}

/** Porque é que uma encomenda pronta não pode ir na lista. waiting: a equipa tem de saber, porque depende de uma escolha nossa. */
export function keepOut(number: string, said: Said[], choices: ItemChoices): { why: string; waiting: boolean } | null {
  const since = choices.open.get(number);
  if (since) return { why: waitingWhy(number, since), waiting: true };
  return stillStopped(said, number, choices) ? { why: `#${number}: pediu-se à Mia para não a enviar.`, waiting: choices.answered.has(number) } : null;
}

export type SendCheck =
  | { do: "enviar" }
  | { do: "cancelar"; why: string }
  | { do: "pedir_sim"; why: string }
  /** Lista diária sem as que se pediu para não enviar nem as que esperam uma escolha nossa (waiting: o que dizer à equipa). */
  | { do: "encurtar"; keys: string[]; text: string; textPt: string; waiting: string[] };

const names = (ns: string[]) => ns.map((n) => `#${n}`).join(", ");

type SendRow = { kind: string; orderKeys: string[]; ref: string; approvedHow: string; text: string };

/**
 * Última conferência de um pedido escrito pelo servidor, com o grupo acabado de ler. A 23/12/2026 a lista foi enviada à mão
 * às 18:38 e a app repetiu-a às 18:40, porque a última leitura era das 18:25.
 */
export function checkBeforeSend(row: SendRow, group: Said[], now: Date, storeLabel: (store: string) => string, choices: ItemChoices = NO_CHOICES): SendCheck {
  const orders = row.orderKeys.map((key) => ({ key, ...orderOfKey(key) }));
  const known = orders.filter((o): o is Known => Boolean(o.number));
  if (!known.length || known.length !== orders.length) return { do: "pedir_sim", why: "não se conseguiu conferir com o grupo: confirme" };
  const said = group.filter((g) => now.getTime() - g.at.getTime() < GROUP_REPEAT_MS);
  if (row.kind === "lista_diaria") return checkList(row, known, said, choices, group, now, storeLabel);
  const stopped = known.filter((o) => said.some((g) => askedNotToShip(g.text, o.number)));
  const asked = known.filter((o) => !stopped.includes(o) && said.some((g) => alreadyAsked(g.text, o.number, o.allPaid)));
  if (asked.length === known.length) return { do: "cancelar", why: `Já estava pedido no grupo (${names(asked.map((o) => o.number))}): não saiu.` };
  // Com o sim dele, só não se repete o que já lá está inteiro.
  if (row.approvedHow !== "politica") return { do: "enviar" };
  if (stopped.length) return { do: "pedir_sim", why: stoppedWhy(stopped) };
  return asked.length ? { do: "pedir_sim", why: `${names(asked.map((o) => o.number))} já está no grupo: confirme se quer repetir` } : { do: "enviar" };
}

type Known = { key: string; store: string; number: string; allPaid: boolean };
const stoppedWhy = (stopped: Known[]) => `no grupo pediu-se para não enviar ${names(stopped.map((o) => o.number))}: confirme`;

/** A lista é completa: falar de uma encomenda no grupo não a tira. Só não sai a mesma lista duas vezes no mesmo dia. */
function checkList(row: SendRow, known: Known[], said: Said[], choices: ItemChoices, group: Said[], now: Date, storeLabel: (store: string) => string): SendCheck {
  const pieces = listedPieces(row.text);
  if (!pieces.length) return { do: "pedir_sim", why: "não se conseguiu ler as peças da lista: confirme" };
  const repeated = listedToday(group, pieces, now);
  if (repeated.length === pieces.length) return { do: "cancelar", why: "Esta lista já estava hoje no grupo: não saiu outra vez." };
  if (row.approvedHow !== "politica") return { do: "enviar" };
  if (refDay(row.ref) !== listDay(now)) return { do: "pedir_sim", why: "passou a hora limite da lista: confirme se ainda faz sentido" };
  if (repeated.length) return { do: "pedir_sim", why: "parte desta lista já seguiu hoje no grupo: confirme se quer repetir" };
  const outs = known.flatMap((o) => {
    const r = keepOut(o.number, said, choices);
    return r ? [{ o, ...r }] : [];
  });
  if (!outs.length) return { do: "enviar" };
  const left = known.filter((o) => !outs.some((x) => x.o === o));
  if (!left.length) return { do: "pedir_sim", why: outs.some((x) => x.waiting) ? `a Mia espera uma escolha nossa ou pediu-se para não enviar ${names(known.map((o) => o.number))}: confirme` : stoppedWhy(known) };
  const keep = new Set(left.map((o) => o.number));
  const store = left[0].store;
  return { do: "encurtar", waiting: outs.filter((x) => x.waiting).map((x) => x.why), keys: left.map((o) => o.key), ...dailyListMessage(store, storeLabel(store), pieces.filter((p) => keep.has(p.split("-")[0]))) };
}
