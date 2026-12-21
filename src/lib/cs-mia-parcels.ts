/**
 * Taxas a dobrar: a Mia paga o imposto aduaneiro da UE por pacote (número de rastreio), não por encomenda.
 * Uma encomenda que sai em dois pacotes paga duas taxas. Funções puras, a partir das partes da PrimeFlow.
 *
 * Evitável: os pacotes saíram pelo mesmo fornecedor e pela mesma transportadora (prefixo do rastreio). Quase
 * sempre por as partes terem sido pagas em dias diferentes (regra F5: pagar todas as partes no mesmo dia).
 * Inevitável: armazéns ou transportadoras diferentes.
 */

export type ParcelPart = {
  /** Número da parte na PrimeFlow (ex.: 1413-B-1). */
  number: string;
  /** Identificador da loja Shopify (ex.: abc123-de). */
  store: string;
  tracking: string;
  supplier: string;
  /** Dia do pagamento na PrimeFlow (texto da API; só se usa a data). */
  paidOn: string;
};

export type SplitOrder = {
  order: string;
  store: string;
  packages: number;
  /** Mesmo fornecedor e mesma transportadora: podia ter saído num só pacote. */
  avoidable: boolean;
  /** Dias (AAAA-MM-DD) em que as partes foram pagas. */
  paidDays: string[];
};

export type ParcelSummary = {
  /** Encomendas com pelo menos um pacote com rastreio. */
  orders: number;
  packages: number;
  split: SplitOrder[];
};

const day = (s: string) => {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return iso[0];
  const dmy = /(\d{2})[-/](\d{2})[-/](\d{4})/.exec(s);
  return dmy ? `${dmy[3]}-${dmy[2]}-${dmy[1]}` : "";
};
/**
 * Transportadora pelos 4 primeiros caracteres do rastreio (4PX3…, JSEL…, DPE0…). As letras seguintes mudam de
 * pacote para pacote na mesma transportadora (JSELO…, JSELX…), por isso não entram.
 */
export const carrierOf = (tracking: string) => tracking.trim().toUpperCase().slice(0, 4);
const orderOf = (number: string) => /^#?(\d{3,7})/.exec(number.trim())?.[1] ?? "";

export function splitParcels(parts: ParcelPart[], stores: string[]): ParcelSummary {
  const scope = new Set(stores);
  const byOrder = new Map<string, ParcelPart[]>();
  for (const p of parts) {
    const order = orderOf(p.number);
    if (!order || !p.tracking.trim() || (scope.size && !scope.has(p.store))) continue;
    const key = `${p.store}|${order}`;
    byOrder.set(key, [...(byOrder.get(key) ?? []), p]);
  }
  let packages = 0;
  const split: SplitOrder[] = [];
  for (const [key, ps] of byOrder) {
    const tracks = new Map<string, ParcelPart>();
    for (const p of ps) if (!tracks.has(p.tracking.trim().toUpperCase())) tracks.set(p.tracking.trim().toUpperCase(), p);
    packages += tracks.size;
    if (tracks.size < 2) continue;
    const pk = [...tracks.values()];
    const avoidable =
      new Set(pk.map((p) => carrierOf(p.tracking))).size === 1 && new Set(pk.map((p) => p.supplier.trim().toLowerCase())).size === 1;
    const [store, order] = key.split("|");
    split.push({ order, store, packages: tracks.size, avoidable, paidDays: [...new Set(ps.map((p) => day(p.paidOn)).filter(Boolean))].sort() });
  }
  split.sort((a, b) => Number(b.order) - Number(a.order));
  return { orders: byOrder.size, packages, split };
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Taxa por pacote de cada loja: imposto faturado a dividir pelas taxas cobradas (faturas da Mia). */
export function taxPerPackage(invoices: { storeName: string; amount: number; quantity: number | null }[]): Record<string, number> {
  const sum = new Map<string, { a: number; q: number }>();
  for (const i of invoices) {
    if (!i.quantity || i.quantity <= 0) continue;
    const s = sum.get(i.storeName) ?? { a: 0, q: 0 };
    s.a += i.amount;
    s.q += i.quantity;
    sum.set(i.storeName, s);
  }
  return Object.fromEntries([...sum].map(([k, v]) => [k, round2(v.a / v.q)]));
}

/** Imposto pago a mais: uma taxa por cada pacote além do primeiro. */
export function extraTax(split: SplitOrder[], perPackage: Record<string, number>, onlyAvoidable = false): number {
  return round2(
    split.filter((s) => !onlyAvoidable || s.avoidable).reduce((t, s) => t + (s.packages - 1) * (perPackage[s.store] ?? 0), 0),
  );
}

const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const euro = (n: number) => `${n.toFixed(2).replace(".", ",")} €`;

/**
 * Encomendas com as partes todas pagas no mesmo dia que saíram em vários pacotes pela mesma transportadora:
 * a Mia junta o que é pago no mesmo dia, por isso a taxa a mais é reclamável. Viram pedidos à Mia (por aprovar).
 */
export function sameDaySplitIssues(
  split: Omit<SplitOrder, "extra">[],
  perPackage: Record<string, number>,
  storeNames: Record<string, string>,
): { store: string; order: string; issue: { invoiceId: string; level: "medio"; to: "Mia"; message: string; ask: string } }[] {
  return split
    .filter((s) => s.avoidable && s.paidDays.length === 1 && (s.packages - 1) * (perPackage[s.store] ?? 0) > 0)
    .map((s) => {
      const extra = Math.round((s.packages - 1) * (perPackage[s.store] ?? 0) * 100) / 100;
      const day = dmy(s.paidDays[0]);
      return {
        store: s.store,
        order: s.order,
        issue: {
          invoiceId: "",
          level: "medio" as const,
          to: "Mia" as const,
          message: `Encomenda #${s.order} (${storeNames[s.store] ?? s.store}): partes pagas no mesmo dia (${day}) saíram em ${s.packages} pacotes, ${euro(extra)} de imposto a mais.`,
          ask: `Hi Mia, order #${s.order}: all parts were paid on the same day (${day}) but were shipped in ${s.packages} parcels, so we paid the customs duty ${s.packages} times (€${extra.toFixed(2)} extra). Could you please check and credit the extra duty back to our balance?`,
        },
      };
    });
}

export type SplitStatus = { state: string; text: string; reply?: string };

/** Frase curta sobre a conversa com a Mia numa encomenda com taxa a dobrar. */
export function splitStatus(s: SplitOrder & { extra?: number }, mia: SplitStatus | null): SplitStatus {
  if (mia) return mia;
  if (!s.avoidable) return { state: "nao_se_reclama", text: "Não se reclama: armazéns ou transportadoras diferentes" };
  if (s.paidDays.length > 1) return { state: "nao_se_reclama", text: "Não se reclama: partes pagas em dias diferentes (a Mia só junta o que é pago no mesmo dia)" };
  return { state: "nao_se_reclama", text: "Não se reclama: sem imposto a mais nesta loja" };
}
