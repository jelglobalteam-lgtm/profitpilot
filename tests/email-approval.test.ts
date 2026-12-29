import assert from "node:assert/strict";
import { test } from "node:test";
import { APPROVED_TAG, AUDIENCE_QUERY, MAX_PEOPLE, canTagCustomers, readAudience, tagApproved, touchesApprovedTag, type ApprovalGql } from "../src/lib/email/approval-core.ts";

const node = (n: number, emailAddress: string | null = `p${n}@exemplo.test`) => ({ node: { id: `gid://shopify/CustomerSegmentMember/${n}`, defaultEmailAddress: emailAddress && { emailAddress } } });
const page = (edges: unknown[], next: string | null = null, totalCount = edges.length) => ({ customerSegmentMembers: { totalCount, pageInfo: { hasNextPage: Boolean(next), endCursor: next }, edges } });
const gqlOf = (f: (q: string, v: Record<string, unknown>) => unknown) => (async (q: string, v = {}) => f(q, v)) as ApprovalGql;

test("a lista só pede quem aceitou emails no pop-up, nunca comprou e ainda não recebeu", () => {
  for (const part of ["email_subscription_status = 'SUBSCRIBED'", "number_of_orders = 0", "-30d", "Popup tema", `NOT CONTAINS '${APPROVED_TAG}'`]) assert.ok(AUDIENCE_QUERY.includes(part), part);
});

test("lista: junta as páginas, tira casos abertos, repetidos e quem não tem email", async () => {
  const gql = gqlOf((_, v) => (v.after ? page([node(3), node(1)]) : page([node(1), node(2, "Aberto@Exemplo.test "), node(4, null)], "b")));
  assert.deepEqual(await readAudience(gql, ["aberto@exemplo.TEST"]), { ids: ["1", "3"], withCase: 1 });
});

test("lista: recusa em vez de cortar, e não fica presa numa página", async () => {
  await assert.rejects(readAudience(gqlOf(() => page([node(1)], null, MAX_PEOPLE + 1)), []), /máximo/);
  await assert.rejects(readAudience(gqlOf(() => page([node(1)], "a")), []), /completa/);
});

test("etiqueta: em grupos, guarda só os confirmados e conta os recusados", async () => {
  const ids = Array.from({ length: 30 }, (_, i) => String(i + 1));
  const saved: string[] = [];
  let checks = 0;
  const gql = gqlOf((q, v) => {
    assert.deepEqual(v.tags, [APPROVED_TAG]);
    return Object.fromEntries([...q.matchAll(/(a(\d+)): tagsAdd/g)].map(([, a, j]) => [a, v[`id${j}`] === "gid://shopify/Customer/27" ? { node: null, userErrors: [{ message: "não existe" }] } : { node: { id: "x" }, userErrors: [] }]));
  });
  const r = await tagApproved(gql, ids, async () => void checks++, async (ok) => void saved.push(...ok));
  assert.deepEqual([r.failed, saved.length, saved.includes("27"), checks], [1, 29, false, 2]);
});

test("etiqueta: parar entre grupos impede o grupo seguinte", async () => {
  let calls = 0;
  const gql = gqlOf((q) => (calls++, Object.fromEntries([...q.matchAll(/(a\d+): tagsAdd/g)].map(([, a]) => [a, { node: { id: "x" }, userErrors: [] }]))));
  let n = 0;
  await assert.rejects(tagApproved(gql, Array.from({ length: 60 }, (_, i) => String(i)), async () => { if (n++) throw new Error("parado"); }, async () => {}), /parado/);
  assert.equal(calls, 1);
});

test("sem write_customers não se envia", async () => {
  const has = (...h: string[]) => gqlOf(() => ({ currentAppInstallation: { accessScopes: h.map((handle) => ({ handle })) } }));
  assert.equal(await canTagCustomers(has("read_customers", "write_products")), false);
  assert.equal(await canTagCustomers(has("write_customers")), true);
});

test("as rotinas não podem pôr a etiqueta, nem pelas variáveis; ler podem", () => {
  assert.ok(touchesApprovedTag(`mutation { tagsAdd(id: "1", tags: ["${APPROVED_TAG}"]) { node { id } } }`, undefined));
  assert.ok(touchesApprovedTag("mutation($t: [String!]!) { tagsAdd(id: 1, tags: $t) { node { id } } }", { t: [APPROVED_TAG.toUpperCase()] }));
  assert.equal(touchesApprovedTag(`{ customers(query: "tag:${APPROVED_TAG}") { nodes { id } } }`, undefined), false);
  assert.equal(touchesApprovedTag("mutation { tagsAdd(id: 1, tags: [\"vip\"]) { node { id } } }", {}), false);
});
