import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

/** Uma conta criada por um estranho nunca pode chegar às credenciais que o conector das rotinas usa. */
test("lojas, caixas de email e PrimeFlow leem-se só do nosso espaço de trabalho", () => {
  for (const file of ["lib/shop-gql.ts", "lib/mailbox.ts", "lib/primeflow/index.ts"]) {
    const text = src(file);
    const queries = [...text.matchAll(/(?:WorkspaceAccessCredential|\bStore)\.find(?:One)?\(\{([\s\S]*?)\}\)/g)].map((m) => m[1]);
    assert.ok(queries.length, file);
    // As lojas lidas pelos ids de credenciais já filtradas também contam como nossas.
    for (const q of queries.filter((x) => !/_id: \{ \$in: storeIds/.test(x))) assert.match(q, /workspaceId/, `${file}: ${q}`);
  }
  assert.doesNotMatch(src("app/api/mcp/[token]/route.ts"), /\bStore\.find/);
});

test("o registo confirma que a app ainda não tem utilizadores antes de criar seja o que for", () => {
  const body = src("lib/auth.ts").split("export async function registerUser")[1];
  const guard = body.indexOf("assertRegistrationOpen()");
  assert.ok(guard > 0 && guard < body.indexOf("User.create"));
});
