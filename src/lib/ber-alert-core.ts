/**
 * Aviso no grupo da equipa: produtos vendidos com BER acima de 2 (pedido do Emanuel, 23/12/2026).
 * As contas são as da página «Preços pela regra», para o aviso e a tabela mostrarem o mesmo número.
 */
import { DEFAULT_MIN_MARGIN_EUR, DEFAULT_TARGET_BER, TOP3_MAX_BER, checkPoints, priceByRule, refusePrice, type PricePoint, type PriceRule } from "@/lib/ber-pricing-core";
import { formatCurrency } from "@/lib/utils";

export const ALERT_BER = 2;
/** O mesmo produto, com o mesmo preço e custo, só volta a ser avisado passados estes dias. */
export const REPEAT_DAYS = 7;
const MAX_LINES = 10;

export type AlertProduct = {
  storeId: string;
  storeName: string;
  productId: string;
  title: string;
  currency: string;
  euFee: number;
  points: PricePoint[];
  active: boolean;
  topIn: string[];
};
export type Alerted = { storeId: string; productId: string; price: number; cost: number; at: Date };
export type BerAlert = {
  storeId: string;
  storeName: string;
  productId: string;
  title: string;
  currency: string;
  price: number;
  cost: number;
  /** null = o preço não cobre o custo e a taxa da UE. */
  ber: number | null;
  target: number | null;
  /** O preço sugerido chega ao riscado: é preciso mudar o riscado primeiro. */
  overCompare: boolean;
};

const minPrice = (p: AlertProduct) => Math.min(...p.points.map((x) => x.price));

/** Produtos ativos com BER acima de 2 que ainda não foram avisados, e quantos não têm custo. */
export function pickAlerts(products: AlertProduct[], alerted: Alerted[], now: Date): { alerts: BerAlert[]; noCost: number } {
  const since = now.getTime() - REPEAT_DAYS * 86_400_000;
  const alerts: BerAlert[] = [];
  let noCost = 0;
  for (const p of products) {
    if (!p.active) continue;
    const rule: PriceRule = { mode: "ber", ber: p.topIn.length > 0 ? TOP3_MAX_BER : DEFAULT_TARGET_BER, marginEur: DEFAULT_MIN_MARGIN_EUR };
    const check = checkPoints(p.points, p.euFee, rule, p.currency, null);
    if (!check) {
      noCost += 1;
      continue;
    }
    if (check.ber != null && Math.round(check.ber * 100) / 100 <= ALERT_BER) continue;
    const price = minPrice(p);
    const cost = Math.max(...p.points.map((x) => x.cost ?? 0));
    const known = alerted.some(
      (a) => a.storeId === p.storeId && a.productId === p.productId && a.price === price && a.cost === cost && a.at.getTime() > since,
    );
    if (known) continue;
    const target = priceByRule(p.points, p.euFee, rule, p.currency);
    alerts.push({
      storeId: p.storeId,
      storeName: p.storeName,
      productId: p.productId,
      title: p.title,
      currency: p.currency,
      price,
      cost,
      ber: check.ber,
      target,
      overCompare: target != null && /riscado/.test(refusePrice(p.points, target, p.euFee) ?? ""),
    });
  }
  alerts.sort((a, b) => (b.ber ?? Infinity) - (a.ber ?? Infinity));
  return { alerts, noCost };
}

/** Sem a frase de venda que alguns títulos levam depois do travessão. */
const shortTitle = (t: string) => {
  const s = t.split(/\s[–—]\s/)[0]!.trim();
  return s.length > 60 ? `${s.slice(0, 59).trimEnd()}…` : s;
};

const ratio = (n: number) => n.toFixed(2).replace(".", ",");

/** Texto da mensagem. null = nada de novo para avisar. */
export function berAlertText(alerts: BerAlert[], noCost: number, link: (storeId: string) => string): string | null {
  if (!alerts.length) return null;
  const n = alerts.length;
  const shown = alerts.slice(0, MAX_LINES);
  const out = [`Preços a rever: ${n === 1 ? "1 produto vendido" : `${n} produtos vendidos`} nos últimos 7 dias ${n === 1 ? "tem" : "têm"} BER acima de ${ALERT_BER}.`];
  for (const storeId of new Set(shown.map((a) => a.storeId))) {
    const list = shown.filter((a) => a.storeId === storeId);
    out.push("", list[0]!.storeName);
    for (const a of list) {
      const money = (v: number) => formatCurrency(v, a.currency).replace(/\u00a0/g, " ");
      const now = a.ber != null ? `BER ${ratio(a.ber)}` : "sem margem";
      out.push(`- ${shortTitle(a.title)}: está a ${money(a.price)}, ${now}.${a.target != null ? ` Preço sugerido: ${money(a.target)}.` : ""}${a.overCompare ? " Antes, é preciso subir o preço riscado." : ""}`);
    }
    out.push(`Ver e mudar o preço: ${link(storeId)}`);
  }
  if (n > shown.length) out.push("", `${n - shown.length === 1 ? "Mais 1 produto está" : `Mais ${n - shown.length} produtos estão`} na tabela.`);
  if (noCost > 0) out.push("", `${noCost === 1 ? "1 produto vendido não tem" : `${noCost} produtos vendidos não têm`} custo na Shopify e não se ${noCost === 1 ? "pode" : "podem"} avaliar.`);
  out.push("", "Mude só o preço de venda; o preço riscado fica igual.");
  return out.join("\n");
}
