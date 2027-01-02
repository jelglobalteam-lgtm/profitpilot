/**
 * Quando perguntar à Mia por um pacote que só tem etiqueta (Emanuel, 02/01/2027: «tenho de criar algo que funcione para
 * sempre»). Cada produto compara-se com o tempo que ele próprio costuma demorar, medido nos últimos envios pela PrimeFlow,
 * por isso a regra acompanha o que se vende sem ninguém a rever. Funções puras; quem lê a PrimeFlow é o adaptador.
 *
 * Mede-se do pagamento ao primeiro movimento, as duas datas que a PrimeFlow guarda. A data da etiqueta não serve para
 * medir: perde-se quando o pacote começa a andar.
 */
import type { Part } from "@/lib/primeflow/core";
import { isLabelText } from "@/lib/mia-label-list";
import { CS_STORE_LABEL } from "@/lib/cs-types";
import { findReships } from "@/lib/reship-watch";
import { goodsParts } from "@/lib/shipping-protection";

/** Os valores da regra, todos aqui. */
export const LABEL_WAIT = {
  /** Dias além do tempo normal do produto até se perguntar. */
  marginDays: 2,
  /** Envios medidos a partir dos quais o produto tem tempo próprio. */
  minShipments: 5,
  /** Só contam os mais recentes: um produto que passa a demorar mais, ou menos, é acompanhado. */
  recentShipments: 10,
  /** Produto sem tempo próprio: dias desde a etiqueta. */
  newProductDays: 8,
  /** Dias desde a etiqueta em que se pergunta sempre, para um fornecedor lento não passar a parecer normal. */
  maxDays: 14,
  /** A etiqueta sai até 2 dias depois do pagamento. Se demorou mais, esteve parado do nosso lado (morada, cotação) e esse tempo não conta. */
  labelLagDays: 2,
  /** Até onde se vai buscar o histórico. Um reenvio pode sair semanas depois da encomenda. */
  historyDays: 90,
} as const;

const DAY = 86_400_000;
const GONE = /cancel|refund/i;
const RESENT = /re-?ship|re-?sen[dt]/i;
/** Com rastreio criado e ainda sem nenhum movimento. */
const WAITING = /^waiting for tracking update$/i;

/** «2027-01-02 09:00:00», em UTC, também no fim de «estado · data». */
export function pfDate(text: string): Date | null {
  const m = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*$/.exec(text.trim());
  const d = m ? new Date(`${m[1]}T${m[2]}Z`) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

/** O produto, sem a variante. O nome é o mesmo nas lojas que o partilham; o id da PrimeFlow não é. */
export const productOf = (p: Pick<Part, "item">) => p.item.split(" / ")[0].replace(/\s+/g, " ").trim();
const keyOf = (p: Pick<Part, "item">) => productOf(p).toLowerCase();

const live = (p: Part) => p.paid && Boolean(p.tracking) && !GONE.test(p.status) && !(p.refunded > 0 && p.refunded >= p.quote);

/** Um pacote por rastreio. Encomendas diferentes podem ir no mesmo. */
function parcels(parts: Part[]): Part[][] {
  const by = new Map<string, Part[]>();
  for (const p of goodsParts(parts).filter(live)) by.set(p.tracking, [...(by.get(p.tracking) ?? []), p]);
  return [...by.values()];
}

/** Quando o pacote pôde começar: paga a última peça. Num reenvio o pagamento é o antigo e conta a criação da peça nova. */
function startOf(ps: Part[]): number | null {
  const times = ps.map((p) => Math.max(pfDate(p.paidOn)?.getTime() ?? NaN, pfDate(p.created)?.getTime() ?? 0));
  return times.some(Number.isNaN) ? null : Math.max(...times);
}

export type ProductTime = { product: string; /** Mediana, em dias. */ days: number; shipments: number };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * O tempo de cada produto, pelos envios mais recentes. Só contam pacotes com um único produto: num pacote com vários, o mais
 * lento segura os outros e o tempo não é de nenhum. Os reenvios ficam de fora.
 */
export function productTimes(parts: Part[]): Map<string, ProductTime> {
  const again = new Set(findReships(parts).map((r) => `${r.store}|${r.number}`));
  const seen = new Map<string, { product: string; rows: { left: number; days: number }[] }>();
  for (const ps of parcels(parts)) {
    if (new Set(ps.map(keyOf)).size !== 1 || ps.some((p) => RESENT.test(p.status) || again.has(`${p.store}|${p.number}`))) continue;
    const left = ps.map((p) => pfDate(p.shippedOn)?.getTime() ?? NaN);
    const start = startOf(ps);
    if (start === null || left.some(Number.isNaN)) continue;
    const days = (Math.min(...left) - start) / DAY;
    if (days < 0) continue;
    const key = keyOf(ps[0]);
    const own = seen.get(key) ?? { product: productOf(ps[0]), rows: [] };
    own.rows.push({ left: Math.min(...left), days });
    seen.set(key, own);
  }
  return new Map(
    [...seen].map(([key, { product, rows }]) => {
      const recent = rows.sort((a, b) => b.left - a.left).slice(0, LABEL_WAIT.recentShipments);
      return [key, { product, days: median(recent.map((r) => r.days)), shipments: recent.length }];
    }),
  );
}

export type LabelParcel = {
  tracking: string;
  parts: Part[];
  labelAt: Date;
  /** A partir daqui está atrasado. */
  dueAt: Date;
  late: boolean;
  why: string;
};

const pt = (n: number) => n.toFixed(1).replace(".", ",");

/** Os pacotes que só têm etiqueta, com o dia em que se pergunta. `undated`: a PrimeFlow não dá a data da etiqueta, ou a do pagamento. */
export function labelParcels(parts: Part[], times: Map<string, ProductTime>, now: Date): { parcels: LabelParcel[]; undated: Part[] } {
  const out: LabelParcel[] = [];
  const undated: Part[] = [];
  for (const all of parcels(parts)) {
    // Um reenvio são duas linhas no mesmo rastreio: a peça antiga, que fica em «Resend» com o pagamento antigo, e a nova.
    const fresh = all.filter((p) => !RESENT.test(p.status));
    const ps = fresh.length ? fresh : all;
    if (!ps.every((p) => (WAITING.test(p.status.trim()) || RESENT.test(p.status)) && !p.shippedOn)) continue;
    const labels = ps.map((p) => pfDate(p.lastUpdate)?.getTime() ?? NaN);
    const paid = startOf(ps);
    if (paid === null || labels.some(Number.isNaN)) {
      undated.push(...ps);
      continue;
    }
    const label = Math.max(...labels);
    const start = Math.max(paid, label - LABEL_WAIT.labelLagDays * DAY);
    // O pacote espera pelo artigo mais lento.
    const rules = [...new Map(ps.map((p) => [keyOf(p), p])).values()]
      .map((p) => {
        const t = times.get(keyOf(p));
        if (t && t.shipments >= LABEL_WAIT.minShipments) return { at: start + (t.days + LABEL_WAIT.marginDays) * DAY, why: `${t.product} costuma sair ${pt(t.days)} dias depois de pago (${t.shipments} envios); mais ${LABEL_WAIT.marginDays}` };
        return { at: label + LABEL_WAIT.newProductDays * DAY, why: `${productOf(p)} só tem ${t?.shipments ?? 0} envio(s) medido(s): ${LABEL_WAIT.newProductDays} dias desde a etiqueta` };
      })
      .sort((a, b) => b.at - a.at);
    const cap = label + LABEL_WAIT.maxDays * DAY;
    const due = Math.min(rules[0].at, cap);
    out.push({
      tracking: ps[0].tracking,
      parts: ps,
      labelAt: new Date(label),
      dueAt: new Date(due),
      late: now.getTime() >= due,
      why: due === cap ? `${LABEL_WAIT.maxDays} dias desde a etiqueta, o limite para todos (${rules[0].why})` : rules[0].why,
    });
  }
  return { parcels: out.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime()), undated };
}

const lisbon = (d: Date, year = false) =>
  new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", ...(year ? { year: "numeric" } : {}) }).format(d);
/** Dia em Lisboa, AAAA-MM-DD, para comparar. */
const dayKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(d);

/** As peças de uma encomenda num pacote: «#1001-A», «#1001-A and 1001-B». */
function orderRef(number: string, parts: Part[], and: string): string {
  const letters = [...new Set(parts.map((p) => /^#?\d+-([A-Z]+)/.exec(p.number)?.[1] ?? ""))].sort();
  return letters.includes("") ? `#${number}` : letters.map((l, i) => `${i ? "" : "#"}${number}-${l}`).join(` ${and} `);
}

const orderOf = (p: Part) => /\d{3,}/.exec(p.number || p.shopifyNumber)?.[0] ?? "";

export type LabelAsk = { order: string; textEn: string; textPt: string };

/** A pergunta, sempre com estas palavras: é por elas que a mensagem única junta várias numa só (mia-label-list.ts). */
export function labelAsks(p: LabelParcel, label: (part: Part) => string): LabelAsk[] {
  const by = new Map<string, Part[]>();
  for (const x of p.parts) by.set(orderOf(x), [...(by.get(orderOf(x)) ?? []), x]);
  return [...by].map(([order, own]) => {
    const since = lisbon(p.labelAt);
    const store = label(own[0]);
    return {
      order,
      textEn: `Order ${orderRef(order, own, "and")} (${store}), tracking ${p.tracking}. Only label information since ${since}. Has the parcel left the warehouse? If not, when will it ship?`,
      textPt: `Encomenda ${orderRef(order, own, "e")} (${store}), rastreio ${p.tracking}. Só informação da etiqueta desde ${since}. O pacote já saiu do armazém? Se não, quando sai?`,
    };
  });
}

/** Pedido à Mia já gravado. `note`: o motivo da revisão e a resposta, onde fica «VOLTA A dd/mm/aaaa». */
export type PastAsk = { id: string; status: string; textEn: string; followUp: string; notes: string[]; updatedAt: Date };

/** Pergunta se o pacote saiu. «If it has not left the warehouse, please correct the address» é outro assunto. */
const ABOUT = [
  /label information|since the label|\bwhen will (?:it|they|each one) (?:ship|be handed)/i,
  /(?<!\bif\b[^.?!]{0,40})\bha(?:s|ve)\b[^.?!]*\b(?:left the warehouse|shipped)\b[^.?!]*\?/i,
  /\bdid\b[^.?!]*\b(?:leave the warehouse|ship)\b[^.?!]*\?/i,
  /\b(?:confirm|check|know|tell us)\b[^.?!]{0,40}\b(?:if|whether)\b(?:(?!\bnot\b)[^.?!])*\b(?:left the warehouse|shipped)\b/i,
];
const BACK = /VOLTA A (\d{2})\/(\d{2})(?:\/(\d{4}))?/;

/** «VOLTA A dd/mm/aaaa» → AAAA-MM-DD. Sem ano, é o que der a data mais próxima do dia em que se escreveu. */
function backOn(a: PastAsk): string | null {
  for (const note of a.notes) {
    const m = BACK.exec(note);
    if (!m) continue;
    const on = (year: number | string) => `${year}-${m[2]}-${m[1]}`;
    const far = (year: number) => Math.abs(Date.parse(on(year)) - a.updatedAt.getTime());
    const y = a.updatedAt.getUTCFullYear();
    return on(m[3] ?? [y - 1, y, y + 1].sort((b, c) => far(b) - far(c))[0]);
  }
  return null;
}

export type AskState =
  | { kind: "nova" }
  /** Por enviar ou à espera da resposta. */
  | { kind: "pedida"; id: string; sent: boolean; /** Só fala deste pacote, com o texto da ferramenta: pode retirar-se sem calar mais nada. */ alone: boolean }
  /** A Mia deu um prazo, ou decidiu-se esperar. */
  | { kind: "espera"; id: string; until: string }
  /** O prazo acabou: volta-se ao mesmo pedido. */
  | { kind: "repor"; id: string; until: string }
  /** Já houve resposta, sem data: a pergunta tem de contar com ela. */
  | { kind: "respondida"; id: string };

/** A RivaSylt IT e a DE são a mesma Shopify, com a mesma numeração. */
const shopOf = (label: string) => label.replace(/ (?:IT|DE)$/, "");

/** O que já se fez sobre este pacote, pelo pedido mais recente. `store`: o nome da loja, porque o mesmo número existe em várias. */
export function askState(order: string, store: string, tracking: string, asks: PastAsk[], now: Date): AskState {
  const last = asks
    .filter((a) => {
      const text = `${a.textEn}\n${a.followUp}`;
      if (!ABOUT.some((re) => re.test(text)) || !new RegExp(`(?<!\\d)${order}(?!\\d)`).test(text)) return false;
      if (text.includes(tracking)) return true;
      // O rastreio muda num reenvio: se o pedido cita rastreios, tem de ser este. Sem nenhum, não pode dizer só outra loja.
      const stores = Object.values(CS_STORE_LABEL).filter((l) => text.toLowerCase().includes(l.toLowerCase()));
      return !/\b(?=[A-Z0-9]*\d{6})[A-Z0-9]{12,}\b/.test(text) && (!stores.length || stores.some((l) => shopOf(l) === shopOf(store)));
    })
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const open = last.find((a) => a.status !== "respondida");
  if (open) return { kind: "pedida", id: open.id, sent: open.status === "enviada", alone: isLabelText(open.textEn) };
  if (!last.length) return { kind: "nova" };
  const until = backOn(last[0]);
  if (!until) return { kind: "respondida", id: last[0].id };
  return { kind: until > dayKey(now) ? "espera" : "repor", id: last[0].id, until };
}

const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** O que a rotina faz hoje com cada pacote só com etiqueta, já com o texto a gravar. */
export function labelReport(
  read: { parts: Part[]; complete: boolean },
  asks: PastAsk[],
  store: (p: Part) => string | null,
  now: Date,
): string {
  const parts = read.parts.filter((p) => store(p));
  const times = productTimes(parts);
  const { parcels: all, undated } = labelParcels(parts, times, now);
  const label = (p: Part) => store(p) ?? "";
  const ask: string[] = [];
  const restore: string[] = [];
  const reread: string[] = [];
  const done: string[] = [];
  const early: string[] = [];
  const wait: string[] = [];
  for (const p of all) {
    for (const a of labelAsks(p, label)) {
      const shop = label(p.parts.find((x) => orderOf(x) === a.order) ?? p.parts[0]);
      const who = `#${a.order} (${shop}), rastreio ${p.tracking}, etiqueta de ${lisbon(p.labelAt)}`;
      const s = askState(a.order, shop, p.tracking, asks, now);
      const due = `pergunta-se a partir de ${lisbon(p.dueAt, true)}`;
      if (!p.late) {
        if (s.kind === "pedida" && !s.sent && s.alone) early.push(`${who}. Pedido ${s.id}; ${due}: ${p.why}.`);
        else wait.push(`${who}: ${due}. ${p.why}.`);
      } else if (s.kind === "nova") ask.push(`${who}. ${p.why}.\n  textEn: ${a.textEn}\n  textPt: ${a.textPt}`);
      else if (s.kind === "repor") restore.push(`${who}. Pedido ${s.id}, prazo ${dmy(s.until)}.`);
      else if (s.kind === "respondida") reread.push(`${who}. Pedido ${s.id}.`);
      else if (s.kind === "espera") wait.push(`${who}: à espera até ${dmy(s.until)} (pedido ${s.id}).`);
      else done.push(`${who}. Pedido ${s.id}, ${s.sent ? "enviado" : "por enviar"}.`);
    }
  }
  const block = (title: string, rows: string[]) => `${title}: ${rows.length}${rows.length ? `\n${rows.map((r) => `- ${r}`).join("\n")}` : ""}`;
  const known = [...times.values()].filter((t) => t.shipments >= LABEL_WAIT.minShipments).sort((a, b) => b.shipments - a.shipments || b.days - a.days);
  return [
    read.complete ? "" : "ATENÇÃO: a PrimeFlow tinha mais páginas do que as lidas. Podem faltar pacotes nesta lista: dizê-lo no resumo.",
    block("PERGUNTAR AGORA (gravar um rascunho por linha, com estes textos sem os mudar)", ask),
    block("PRAZO ACABADO, REPOR o mesmo pedido, sem criar outro", restore),
    block("JÁ RESPONDIDO SEM DATA (ler a resposta; se não resolve, escrever a pergunta a contar com ela)", reread),
    block("POR ENVIAR CEDO DE MAIS (retirar com «VOLTA A» e a data)", early),
    block("JÁ PEDIDO, nada a fazer", done),
    block("ESPERAR, não perguntar", wait),
    undated.length ? block("SEM DATA DA ETIQUETA OU DO PAGAMENTO (ver à mão)", undated.map((p) => `${p.number} (${label(p)}), rastreio ${p.tracking}`)) : "",
    `TEMPO NORMAL (mediana do pagamento ao primeiro movimento, últimos ${LABEL_WAIT.recentShipments} envios de cada produto, com ${LABEL_WAIT.minShipments} ou mais):\n${known.length ? known.map((t) => `- ${t.product}: ${pt(t.days)} dias (${t.shipments} envios)`).join("\n") : "- nenhum produto ainda"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
