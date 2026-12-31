import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Mudar cookies ao desenhar uma página dá erro 500: quem tinha uma sessão já apagada não via a página de entrada.
it("ler a sessão atual não muda cookies", () => {
  const source = readFileSync(new URL("../src/lib/auth.ts", import.meta.url), "utf8");
  const start = source.indexOf("export const getCurrentUser");
  const end = source.indexOf("export async function logout");
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(source.slice(start, end), /cookieStore\.(set|delete)/);
  assert.match(source.slice(end), /cookieStore\.delete\(SESSION_COOKIE\)/);
});
