/**
 * Aviso no grupo da equipa: produtos vendidos com BER acima de 2 (pedido do Emanuel, 23/12/2026).
 * Só o número de artigos e a ligação: os preços veem-se e escolhem-se na página «Preços pela regra»,
 * que faz as mesmas contas e por isso mostra o mesmo número.
 */
import { DEFAULT_MIN_MARGIN_EUR, checkPoints, type PricePoint } from "@/lib/ber-pricing-core";

export const ALERT_BER = 2;
/** O filtro da página inclui o próprio valor, e o BER lê-se a duas casas: «acima de 2» é 2,01 ou mais. */
export const ALERT_FILTER_BER = ALERT_BER + 0.01;
/** O mesmo produto, com o mesmo preço e custo, só volta a dar aviso passados estes dias. */
export const REPEAT_DAYS = 7;

export type AlertProduct = {
  storeId: string;
  storeName: string;
  productId: string;
  currency: string;
  euFee: number;
  points: PricePoint[];
  active: boolean;
};
export type Alerted = { storeId: string; productId: string; price: number; cost: number; at: Date };
export type BerAlert = { storeId: string; storeName: string; productId: string; price: number; cost: number };

/**
 * Produtos ativos com BER acima de 2, para o número bater certo com a página.
 * Se todos já foram avisados e nada mudou, a lista vem vazia: não há mensagem.
 */
export function pickAlerts(products: AlertProduct[], alerted: Alerted[], now: Date): BerAlert[] {
  const since = now.getTime() - REPEAT_DAYS * 86_400_000;
  const rule = { mode: "ber" as const, ber: ALERT_FILTER_BER, marginEur: DEFAULT_MIN_MARGIN_EUR };
  const alerts = products
    .filter((p) => p.active && checkPoints(p.points, p.euFee, rule, p.currency, null)?.highBer)
    .map((p) => ({
      storeId: p.storeId,
      storeName: p.storeName,
      productId: p.productId,
      price: Math.min(...p.points.map((x) => x.price)),
      cost: Math.max(...p.points.map((x) => x.cost ?? 0)),
    }));
  const known = (a: BerAlert) =>
    alerted.some(
      (s) => s.storeId === a.storeId && s.productId === a.productId && s.price === a.price && s.cost === a.cost && s.at.getTime() > since,
    );
  return alerts.every(known) ? [] : alerts;
}

/** Texto da mensagem, com uma ligação por loja. null = nada de novo para avisar. */
export function berAlertText(alerts: BerAlert[], link: (storeId: string) => string): string | null {
  const stores = [...new Set(alerts.map((a) => a.storeId))].map((id) => {
    const own = alerts.filter((a) => a.storeId === id);
    return { name: own[0]!.storeName, count: own.length === 1 ? "1 artigo" : `${own.length} artigos`, url: link(id) };
  });
  if (!stores.length) return null;
  if (stores.length === 1) {
    const s = stores[0]!;
    return `Preços a rever: ${s.count} com BER acima de ${ALERT_BER} nos últimos 7 dias (${s.name}). Ver e ajustar: ${s.url}`;
  }
  return [`Preços a rever, com BER acima de ${ALERT_BER} nos últimos 7 dias:`, ...stores.map((s) => `${s.name}, ${s.count}. Ver e ajustar: ${s.url}`)].join("\n");
}
