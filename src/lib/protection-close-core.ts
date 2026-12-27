import { isMutationText } from "@/lib/cost-guard-core";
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
  lineItems: { pageInfo: { hasNextPage: boolean }; nodes: { id: string; remainingQuantity: number; requiresShipping: boolean; lineItem: { title: string } }[] };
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
    if (!["OPEN", "IN_PROGRESS"].includes(r.status) || r.lineItems.pageInfo.hasNextPage || !r.supportedActions.some((a) => a.action === "CREATE_FULFILLMENT")) return [];
    const left = r.lineItems.nodes.filter((l) => l.remainingQuantity > 0);
    if (!left.length || !left.every((l) => isShippingProtection(l.lineItem.title) && !l.requiresShipping)) return [];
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

const PAGES = 5;
const SCOPES = `{ currentAppInstallation { accessScopes { handle } } }`;
const ORDERS = `query($q: String!, $after: String) { orders(first: 50, after: $after, sortKey: CREATED_AT, reverse: true, query: $q) {
  pageInfo { hasNextPage endCursor }
  nodes {
    id name cancelledAt
    lineItems(first: 50) { pageInfo { hasNextPage } nodes { title unfulfilledQuantity } }
    fulfillments(first: 20) { status fulfillmentLineItems(first: 5) { nodes { lineItem { title } } } }
  }
} }`;
const WAITING = `query($id: ID!) { order(id: $id) { fulfillmentOrders(first: 20) { nodes {
  id status supportedActions { action }
  lineItems(first: 50) { pageInfo { hasNextPage } nodes { id remainingQuantity requiresShipping lineItem { title } } }
} } } }`;
const CLOSE = `mutation($fulfillment: FulfillmentInput!) { fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { status } userErrors { message } } }`;

export type CloseGql = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
type OrdersPage = { orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: CloseOrder[] } };
type Closed = { fulfillmentCreate: { fulfillment: { status: string } | null; userErrors: { message: string }[] } };

/**
 * Fecha a proteção nas encomendas de uma loja cujos artigos já saíram. `goOn` corre antes de cada leitura e de cada escrita
 * e diz se ainda há tempo e se ninguém carregou em parar. Uma encomenda que falhe fica nos erros e não trava as outras; a noite seguinte volta a tentar.
 */
export async function closeInStore(gql: CloseGql, since: Date, goOn: () => Promise<boolean>): Promise<{ closed: number; errors: string[] }> {
  const out = { closed: 0, errors: [] as string[] };
  const { currentAppInstallation: app } = await gql<{ currentAppInstallation: { accessScopes: { handle: string }[] } }>(SCOPES);
  if (!canClose(app.accessScopes.map((s) => s.handle))) return out;
  const q = `fulfillment_status:partial created_at:>='${since.toISOString()}'`;
  let after: string | null = null;
  for (let page = 0; page < PAGES; page++) {
    if (!(await goOn())) return out;
    let orders: OrdersPage["orders"];
    try {
      ({ orders } = await gql<OrdersPage>(ORDERS, { q, after }));
    } catch (e) {
      // O que já se fechou tem de ficar contado.
      out.errors.push(`Leitura das encomendas: ${e instanceof Error ? e.message : "erro"}`);
      break;
    }
    for (const o of orders.nodes.filter(onlyProtectionLeft)) {
      if (!(await goOn())) return out;
      try {
        const { order } = await gql<{ order: { fulfillmentOrders: { nodes: FulfillmentOrderRow[] } } | null }>(WAITING, { id: o.id });
        const asks = protectionFulfillments(order?.fulfillmentOrders.nodes ?? []);
        // Também quando não vem nenhuma: a proteção pode estar num armazém que esta permissão não deixa ver.
        if (!asks.length) out.errors.push(`${o.name}: a Shopify não deixa fechar a proteção.`);
        for (const fulfillment of asks) {
          if (!(await goOn())) return out;
          const { fulfillmentCreate: r } = await gql<Closed>(CLOSE, { fulfillment });
          if (r.userErrors.length || !r.fulfillment) throw new Error(r.userErrors[0]?.message ?? "a Shopify não confirmou.");
          out.closed++;
        }
      } catch (e) {
        out.errors.push(`${o.name}: ${e instanceof Error ? e.message : "erro"}`);
      }
    }
    if (!orders.pageInfo.hasNextPage) break;
    after = orders.pageInfo.endCursor;
  }
  return out;
}

/**
 * Operações que dão artigos como enviados ou mexem num envio: só a app as faz, e só para a proteção.
 * Procura-se no pedido inteiro, como no travão do dinheiro, que já recusa as alterações em massa.
 */
const FULFILLMENT_MUTATIONS = /\b(?:fulfillment(?:Create|Cancel|EventCreate|TrackingInfoUpdate)\w*|fulfillment(?:Service|ConstraintRule)(?:Create|Update|Delete)|fulfillmentOrder(?!s?\b)\w+|reverse(?:Delivery|Fulfillment)\w+)\b/g;

export function fulfillmentMutations(query: string): string[] {
  return isMutationText(query) ? [...new Set(query.match(FULFILLMENT_MUTATIONS) ?? [])] : [];
}
