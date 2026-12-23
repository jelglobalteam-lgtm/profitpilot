import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPullRequest, isScreen, orderNumbers, parseDiff, readControl } from "../.github/controlo/controlo-pr-core.mjs";

const HEAD = "abc1234def5678900000000000000000000000ff";
// Montados aos bocados, para este ficheiro não trazer ele próprio um número fora da lista.
const real = "#" + "4321";
const bare = "43" + "21";
const control = (over: Record<string, string> = {}) => {
  const f = { "Pedido do Emanuel": "parar uma rotina, 23/12", "Commit visto": "`abc1234`", Resultado: "PASSA", "Por testar": "nada", ...over };
  return `Texto.\n\n## Controlo\n\n${Object.entries(f).map(([k, v]) => `- ${k}: ${v}`).join("\n")}\n\n## Outra\n- Resultado: FALTA`;
};
const file = (path: string, text = "x", removed: string[] = []) => ({ path, added: [{ line: 3, text }], removed });
const run = (body: string, files = [file("src/lib/a.ts")], title = "Título") => checkPullRequest({ title, body, headSha: HEAD, files }).map((p: { text: string }) => p.text);

test("números de encomenda: apanha os reais e deixa passar inventados, cores, HTML e anos", () => {
  assert.deepEqual(orderNumbers(`veja ${real}, ${real}-A e ${real}B`), [bare]);
  assert.deepEqual(orderNumbers(`encomenda ${bare}`), [bare]);
  assert.deepEqual(orderNumbers(`{ orderNumber: "${bare}" }`), [bare]);
  assert.deepEqual(orderNumbers(`"order": "${bare}"`), [bare]);
  for (const s of [`order_number: "${bare}"`, `order_group_id: "${bare}"`, `orderNo: ${bare}`, `orderId:   ${bare}`, `orderTo: ${bare}`, `"${bare}-A"`, `${bare}-B-1`, `encomenda n.º ${bare}`, `encomenda número ${bare}`, `pedido ${bare}`, `commande ${bare}`, `Bestellnummer ${bare}`, `PF-${bare}`, `orders: ["${bare}"]`, `order ${bare}`, `orders ${bare}`, `encomendas ${bare}`, `Bestellungen ${bare}`, `ordini ${bare}`, `/orders/${bare}`])
    assert.deepEqual(orderNumbers(s), [bare], s.replace(bare, "NNNN"));
  assert.deepEqual(orderNumbers("order: 1500, orders: 2500; maxOrders = 5000; z-order: 9999; encomendas: 1000, encomendas (2000); 2026-12-23; ISO-8601; 1500-A4"), []);
  assert.deepEqual(orderNumbers("#1001 #1009-B encomenda 1005"), []);
  assert.deepEqual(orderNumbers("#111827 #11182a #1f2937 #11182aff &#8217; PR #90 encomendas 2026"), []);
  assert.equal(orderNumbers("#" + "1010").length, 1);
});

test("diferença: linhas novas com o número certo, também quando o texto parece um cabeçalho", () => {
  const files = parseDiff(["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -2 +2,2 @@ f", "-antes", "+++ b/falso", "+depois", "@@ -9,0 +11 @@", "+fim", "diff --git a/y.ts b/y.ts", "--- a/y.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-z", ""].join("\n"));
  assert.deepEqual(files, [
    { path: "x.ts", added: [{ line: 2, text: "++ b/falso" }, { line: 3, text: "depois" }, { line: 11, text: "fim" }], removed: ["antes"] },
    { path: "y.ts", added: [], removed: ["z"] },
  ]);
});

test("pedido completo passa e a secção acaba no título seguinte", () => {
  assert.deepEqual(run(control()), []);
  assert.equal(readControl(control())?.result, "PASSA");
});

test("cada falta dá o seu erro", () => {
  assert.match(run("sem secção")[0], /Falta a secção/);
  assert.match(run(control({ "Pedido do Emanuel": "" }))[0], /Pedido do Emanuel/);
  assert.match(run(control({ "Pedido do Emanuel": "<!-- por preencher -->" }))[0], /Pedido do Emanuel/);
  assert.match(run(control({ Resultado: "FALTA no ponto C1" }))[0], /começar por PASSA/);
  assert.match(run(control({ Resultado: "não passa" }))[0], /começar por PASSA/);
  assert.match(run(control({ Resultado: "PASSA em C1, FALTA em C2" }))[0], /sem nenhum FALTA/);
  assert.match(run(control({ Resultado: "PASSA ou FALTA" }))[0], /sem nenhum FALTA/);
  assert.match(run(control({ "Pedido do Emanuel": "-" }))[0], /Pedido do Emanuel/);
  assert.deepEqual(run(control({ "Commit visto": "1234567, depois abc1234" })), []);
  assert.deepEqual(run(control().replace("## Controlo", "## **Controlo:**")), []);
  assert.match(run(control({ "Por testar": "" }))[0], /Por testar/);
  assert.match(run(control({ "Commit visto": "" }))[0], /falta o «Commit visto»/);
  assert.match(run(control({ "Commit visto": "1234567" }))[0], /não é o último do ramo/);
});

test("ecrãs pedem a web-design-guidelines com resultado", () => {
  const screen = [file("src/app/(app)/x/page.tsx")];
  assert.ok(isScreen("src/components/a.tsx") && !isScreen("src/app/api/x/route.ts"));
  assert.match(run(control(), screen)[0], /ecrãs alterados/);
  assert.match(run(control({ "Ecrã (web-design-guidelines)": "" }), screen)[0], /ecrãs alterados/);
  assert.deepEqual(run(control({ "Ecrã (web-design-guidelines)": "3 pontos, corrigidos" }), screen), []);
  assert.match(run(control({ "Ecrã (web-design-guidelines)": "ainda não passada" }), screen)[0], /ecrãs alterados/);
  assert.deepEqual(run(control({ "Ecrã": "web-design-guidelines: sem nada a corrigir" }), screen), []);
});

test("número real: diz onde está sem o repetir; linha só mudada de sítio não conta", () => {
  const out = checkPullRequest({ title: "t", body: control(), headSha: HEAD, files: [file("src/a.ts", `// ${real}`)] });
  assert.deepEqual([out.length, out[0].file, out[0].line], [1, "src/a.ts", 3]);
  assert.ok(!JSON.stringify(out).includes(bare));
  assert.deepEqual(run(control(), [file("src/a.ts", `  // ${real}`, [`// ${real}`])]), []);
  assert.match(run(control({ "Por testar": `a ${real}` }))[0], /título ou a descrição/);
  assert.match(run(control(), [file("a.ts")], `Corrige ${real}`)[0], /título ou a descrição/);
});
