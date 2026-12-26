import { isProtectionFulfillment, isShippingProtection } from "@/lib/shipping-protection";

/**
 * Fechar sozinha a linha da proteção de envio (Emanuel, 26/12/2026: «Automaticamente»).
 * A Shopify deixa a encomenda «parcialmente processada» para sempre, porque ninguém envia um serviço.
 * Só se fecha depois de os artigos terem saído: antes disso a encomenda parecia enviada e os cancelamentos eram recusados.
 */

export type CloseOrder = {
  id: string;
  name: string;
  cancelledAt: string | null;
  lineItems: { pageInfo: { hasNextPage: boolean }; nodes: { title: string; unfulfilledQuantity: number }[] };
  fulfillments: { status: string; fulfillmentLineItems: { nodes: { lineItem: { title: string } }[] } }[];
};

/** Os artigos já saíram todos e só a proteção está por processar? */
export function onlyProtectionLeft(o: CloseOrder): boolean {
  // Uma lista a meio não prova que não há mais artigos por enviar.
  if (o.cancelledAt || o.lineItems.pageInfo.hasNextPage) return false;
  const open = o.lineItems.nodes.filter((l) => l.unfulfilledQuantity > 0);
  if (!open.length || !open.every((l) => isShippingProtection(l.title))) return false;
  // Um artigo retirado ou reembolsado também fica sem nada por enviar: é preciso um envio a sério.
  return o.fulfillments.some((f) => {
    const titles = f.fulfillmentLineItems.nodes.map((x) => x.lineItem.title);
    return f.status === "SUCCESS" && titles.length > 0 && !isProtectionFulfillment(titles);
  });
}

export type FulfillmentOrderRow = {
  id: string;
  status: string;
  supportedActions: { action: string }[];
  lineItems: { pageInfo: { hasNextPage: boolean }; nodes: { id: string; remainingQuantity: number; lineItem: { title: string } }[] };
};

export type ProtectionFulfillment = {
  notifyCustomer: false;
  lineItemsByFulfillmentOrder: { fulfillmentOrderId: string; fulfillmentOrderLineItems: { id: string; quantity: number }[] }[];
};

/**
 * O que se pede à Shopify: um processamento por fulfillment order, sempre com as linhas escritas uma a uma.
 * Sem a lista das linhas, a Shopify processava tudo o que lá estivesse.
 */
export function protectionFulfillments(rows: FulfillmentOrderRow[]): ProtectionFulfillment[] {
  return rows.flatMap((r) => {
    if (r.status !== "OPEN" || r.lineItems.pageInfo.hasNextPage || !r.supportedActions.some((a) => a.action === "CREATE_FULFILLMENT")) return [];
    const left = r.lineItems.nodes.filter((l) => l.remainingQuantity > 0);
    if (!left.length || !left.every((l) => isShippingProtection(l.lineItem.title))) return [];
    return [
      {
        notifyCustomer: false as const,
        lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: r.id, fulfillmentOrderLineItems: left.map((l) => ({ id: l.id, quantity: l.remainingQuantity })) }],
      },
    ];
  });
}

/** Sem estas duas permissões a ligação da loja não vê nem processa nada: a tarefa fica desligada. */
export const CLOSE_SCOPES = ["read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders"];

export const canClose = (scopes: string[]): boolean => CLOSE_SCOPES.every((s) => scopes.includes(s));

/** Operações que dão artigos como enviados ou mexem num envio. Só a app as faz, e só para a proteção. */
const FULFILLMENT_MUTATIONS = /\b(?:fulfillment(?:Create|Cancel|Event|Order|TrackingInfo)\w*|reverse(?:Delivery|Fulfillment)\w*)(?=\s*\()/g;

export function fulfillmentMutations(query: string): string[] {
  const code = query.replace(/#.*$/gm, "");
  return /\bmutation\b/i.test(code) ? [...new Set(code.match(FULFILLMENT_MUTATIONS) ?? [])] : [];
}
