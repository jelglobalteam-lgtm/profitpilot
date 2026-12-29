/**
 * Email único aos checkouts antigos: a app não envia nada. Depois do sim do proprietário põe uma etiqueta nos clientes
 * aprovados, e é um fluxo da Shopify («Cliente entrou no segmento» → «Send marketing email») que envia. Este ficheiro
 * não fala com a base de dados nem com a rede: recebe o acesso à loja, para se poder testar.
 */
import { isMutationText } from "@/lib/cost-guard-core";

export const APPROVED_TAG = "email-aprovado-checkouts";
export const AUDIENCE_DAYS = 30;
/** Acima disto recusa-se em vez de cortar: um corte calado parecia a lista toda. */
export const MAX_PEOPLE = 1000;
const PER_CALL = 25;

/**
 * Quem recebe: abandonou há pouco, nunca comprou, aceita emails e aceitou-os num pop-up. A caixa do checkout não conta,
 * porque o texto dela fala do rastreio e não de publicidade. Quem já tem a etiqueta já recebeu e nunca volta a entrar.
 */
export const AUDIENCE_QUERY = [
  `abandoned_checkout_date >= -${AUDIENCE_DAYS}d`,
  "email_subscription_status = 'SUBSCRIBED'",
  "number_of_orders = 0",
  "(customer_tags CONTAINS 'SendWILL Popups' OR customer_tags CONTAINS 'Popup tema')",
  `customer_tags NOT CONTAINS '${APPROVED_TAG}'`,
].join(" AND ");

/** O segmento a criar na Shopify para o fluxo arrancar. */
export const SHOPIFY_SEGMENT = `customer_tags CONTAINS '${APPROVED_TAG}' AND email_subscription_status = 'SUBSCRIBED'`;

export type EmailText = { subject: string; text: string; textPt: string };
export const LIMITS = { subject: 150, text: 3000 } as const;

export const defaultText = (store: string): EmailText => ({
  subject: "Possiamo aiutarti?",
  text: `Ciao,\n\nqualche giorno fa hai iniziato un ordine su ${store}, ma non l'hai completato.\n\nSe avevi un dubbio sulla taglia, sulla consegna o sul reso, rispondi a questa email: ti aiutiamo volentieri.\n\n[Torna al negozio]\n\n${store}`,
  textPt: `Olá,\n\nhá uns dias começou uma encomenda na ${store}, mas não a terminou.\n\nSe tinha dúvidas sobre o tamanho, a entrega ou a devolução, responda a este email: ajudamos com gosto.\n\n[Voltar à loja]\n\n${store}`,
});

export type ApprovalGql = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

const SCOPES = "{ currentAppInstallation { accessScopes { handle } } }";
export async function canTagCustomers(gql: ApprovalGql): Promise<boolean> {
  const d = await gql<{ currentAppInstallation: { accessScopes: { handle: string }[] } }>(SCOPES);
  return d.currentAppInstallation.accessScopes.some((s) => s.handle === "write_customers");
}

const MEMBERS = `query($q: String!, $after: String) { customerSegmentMembers(first: 250, after: $after, query: $q) {
  totalCount pageInfo { hasNextPage endCursor } edges { node { id defaultEmailAddress { emailAddress } } }
} }`;
type Members = { customerSegmentMembers: { totalCount: number; pageInfo: { hasNextPage: boolean; endCursor: string | null }; edges: { node: { id: string; defaultEmailAddress: { emailAddress: string } | null } }[] } };

const mail = (s: string) => s.trim().toLowerCase();

/** Os emails só servem para tirar quem tem um caso aberto no atendimento: devolvem-se números de cliente, nunca nomes nem emails. */
export async function readAudience(gql: ApprovalGql, openCaseEmails: readonly string[]): Promise<{ ids: string[]; withCase: number }> {
  const open = new Set(openCaseEmails.map(mail));
  const ids = new Set<string>();
  const seen = new Set<string>();
  let withCase = 0;
  let after: string | null = null;
  for (;;) {
    const page: Members["customerSegmentMembers"] = (await gql<Members>(MEMBERS, { q: AUDIENCE_QUERY, after })).customerSegmentMembers;
    if (page.totalCount > MAX_PEOPLE) throw new Error(`A lista tem ${page.totalCount} pessoas e o máximo é ${MAX_PEOPLE}.`);
    for (const { node } of page.edges) {
      const n = /(\d+)$/.exec(node.id)?.[1];
      const address = mail(node.defaultEmailAddress?.emailAddress ?? "");
      if (!n || !address || seen.has(n)) continue;
      seen.add(n);
      if (open.has(address)) withCase++;
      else ids.add(n);
    }
    if (!page.pageInfo.hasNextPage) return { ids: [...ids], withCase };
    if (!page.pageInfo.endCursor || page.pageInfo.endCursor === after) throw new Error("A Shopify não deu a lista completa.");
    after = page.pageInfo.endCursor;
  }
}

type Tagged = Record<string, { node: { id: string } | null; userErrors: { message: string }[] } | null>;

/**
 * Põe a etiqueta em grupos. `goOn` corre antes de cada grupo e lança se alguém carregou em parar; `saved` guarda logo
 * os que a Shopify confirmou. Repetir não faz mal: pôr outra vez a mesma etiqueta não muda nada.
 */
export async function tagApproved(gql: ApprovalGql, ids: readonly string[], goOn: () => Promise<void>, saved: (ids: string[]) => Promise<void>): Promise<{ failed: number }> {
  let failed = 0;
  for (let i = 0; i < ids.length; i += PER_CALL) {
    await goOn();
    const chunk = ids.slice(i, i + PER_CALL);
    const vars: Record<string, unknown> = { tags: [APPROVED_TAG] };
    chunk.forEach((id, j) => (vars[`id${j}`] = `gid://shopify/Customer/${id}`));
    const d = await gql<Tagged>(
      `mutation($tags: [String!]!, ${chunk.map((_, j) => `$id${j}: ID!`).join(", ")}) { ${chunk.map((_, j) => `a${j}: tagsAdd(id: $id${j}, tags: $tags) { node { id } userErrors { message } }`).join(" ")} }`,
      vars,
    );
    const good = chunk.filter((_, j) => d[`a${j}`]?.node && !d[`a${j}`]!.userErrors.length);
    failed += chunk.length - good.length;
    if (good.length) await saved(good);
  }
  return { failed };
}

/** Uma rotina não pode pôr esta etiqueta: pô-la é enviar o email. Procura-se no pedido e nas variáveis. */
export function touchesApprovedTag(query: string, variables: unknown): boolean {
  return isMutationText(query) && `${query} ${JSON.stringify(variables ?? {})}`.toLowerCase().includes(APPROVED_TAG);
}
