// Regras do travão dos pedidos de junção (decisão de 23/12/2026). Sem rede e sem ficheiros: testado em tests/controlo-pr.test.ts.

/** Números de encomenda inventados que se podem escrever num repositório público. */
const INVENTED = /^100[1-9]$/;

const HASH = /(?<![&\w])#\s?([0-9A-Za-z]+)/g;
const COLOUR = /^([0-9a-f]{6}|[0-9a-f]{8})$/i;
/** Sem cardinal, só conta quando o que está à volta diz que é uma encomenda. */
const NAMED = [
  // «1001-A», «PF-1001»
  /(?<![\w.,/#-])(\d{4,5})-[A-Z](?![A-Za-z0-9])/g,
  /\bPF-(\d{4,})/g,
  // orderNumber: 1001, order_group_id: "1001", orderTo = 1001
  /\border[_-]?(?:numbers?|names?|no|nr|to|from|(?:group)?[_-]?id|group)["'`]?\s*[:=(,[]*\s*["'`[]*(\d{4,5})(?!\d)/gi,
  // encomenda 1001, pedido n.º 1001, commande 1001, Bestellnummer: 1001
  /(?<![\p{L}-])(?:encomenda|pedido|order|commande|bestellung|bestelling|bestellnummer|bestelnummer|ordine|pedidos?|encomendas|orders)\s*(?:n\.?\s?[ºo°]\.?|n[uú]mero|number|nummer|nr\.?|no\.?)\s*:?\s*["'`(]*(\d{4,5})(?!\d)/giu,
  /(?<![\p{L}-])(?:encomenda|pedido|commande|bestellung|bestelling|bestellnummer|bestelnummer|ordine)["'`]?[\s:=(["'`]{1,6}(\d{4,5})(?!\d|[.,]\d)/giu,
  // Em «order» e nos plurais, com aspas ou com um espaço; com dois pontos e sem aspas («encomendas: 2000») é uma quantidade.
  // A barra é a dos endereços: /orders/1001
  /(?<![\p{L}-])(?:encomendas|pedidos|orders?)["'`]?[\s:=([,]{0,5}["'`](\d{4,5})(?!\d)/giu,
  /(?<![\p{L}-])(?:orders\/|(?:orders?|encomendas|pedidos|bestellungen|bestellingen|ordini) )(\d{4,5})(?!\d|[.,]\d)/giu,
];

/**
 * Números de encomenda que o texto traz, sem os inventados. Não contam as cores (#1f2937), o HTML (&#8217;)
 * nem os anos. Um número sozinho entre aspas não se distingue de outro valor: esse fica para o controlador,
 * tal como um número de seis algarismos, igual a uma cor.
 */
export function orderNumbers(text) {
  const found = [];
  for (const m of text.matchAll(HASH)) {
    const digits = COLOUR.test(m[1]) ? null : /^\d{4,}/.exec(m[1]);
    if (digits) found.push(digits[0]);
  }
  for (const re of NAMED) for (const m of text.matchAll(re)) if (!/^20[2-3]\d$/.test(m[1])) found.push(m[1]);
  return [...new Set(found)].filter((n) => !INVENTED.test(n));
}

/** Linhas acrescentadas e retiradas de um `git diff --unified=0`, por ficheiro. */
export function parseDiff(diff) {
  const files = [];
  let file = null;
  let removedLeft = 0;
  let addedLeft = 0;
  let line = 0;
  for (const raw of diff.split("\n")) {
    if (removedLeft > 0 && raw.startsWith("-")) {
      file.removed.push(raw.slice(1));
      removedLeft--;
    } else if (addedLeft > 0 && raw.startsWith("+")) {
      file.added.push({ line: line++, text: raw.slice(1) });
      addedLeft--;
    } else if (raw.startsWith("diff --git ")) {
      file = { path: "", added: [], removed: [] };
      files.push(file);
    } else if (file && raw.startsWith("--- a/")) {
      file.path = raw.slice(6).replace(/\t$/, "");
    } else if (file && raw.startsWith("+++ b/")) {
      file.path = raw.slice(6).replace(/\t$/, "");
    } else {
      const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
      if (h && file) {
        removedLeft = Number(h[1] ?? 1);
        line = Number(h[2]);
        addedLeft = Number(h[3] ?? 1);
      }
    }
  }
  return files.filter((f) => f.path);
}

/** Ficheiros que mudam o que se vê num ecrã. */
export const isScreen = (path) => /^src\/(app|components)\/.*\.(tsx|css)$/.test(path);

const plain = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Campos da secção «Controlo» da descrição; null quando a secção não existe. */
export function readControl(body) {
  const lines = body.replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const start = lines.findIndex((l) => /^#{1,6}\s*\**controlo:?\**:?\s*$/.test(plain(l)));
  if (start < 0) return null;
  const names = { "pedido do emanuel": "request", "commit visto": "commit", resultado: "result", "por testar": "untested", ecra: "screen" };
  const fields = { request: "", commit: "", result: "", untested: "", screen: "" };
  let current = null;
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(l)) break;
    const m = /^\s*[-*]?\s*\**([^:*]+?)\**\s*:\**\s*(.*)$/.exec(l);
    const key = m && names[plain(m[1]).replace(/\s*\(.*\)$/, "").trim()];
    if (key) {
      current = key;
      // O modelo já diz «Ecrã (web-design-guidelines)»: o nome da revisão conta, mas só com um resultado escrito.
      const named = key === "screen" && m[2].trim() && /web-design-guidelines/i.test(m[1]);
      fields[key] = `${named ? "web-design-guidelines " : ""}${m[2].trim()}`;
    } else if (!l.trim()) current = current && !fields[current] ? current : null;
    else if (current) fields[current] = `${fields[current]} ${l.trim()}`.trim();
  }
  return fields;
}

/**
 * O que falta para o pedido poder entrar no main. Os números de encomenda nunca se repetem
 * no resultado, porque o registo do GitHub também é público.
 */
export function checkPullRequest({ title, body, headSha, files }) {
  const problems = [];
  for (const f of files) {
    if (/(^|\/)package-lock\.json$/.test(f.path)) continue;
    const already = new Set(f.removed.flatMap(orderNumbers));
    for (const a of f.added) {
      if (orderNumbers(a.text).some((n) => !already.has(n)))
        problems.push({ file: f.path, line: a.line, text: "Número de encomenda que pode ser real. Usar só #1001 a #1009." });
    }
  }
  if (orderNumbers(`${title}\n${body}`).length)
    problems.push({ text: "O título ou a descrição tem um número de encomenda que pode ser real. Usar só #1001 a #1009." });

  const c = readControl(body);
  if (!c) {
    problems.push({ text: "Falta a secção «Controlo» na descrição. O modelo está em .github/pull_request_template.md." });
    return problems;
  }
  if (!/\p{L}{3}/u.test(c.request)) problems.push({ text: "Controlo: falta «Pedido do Emanuel»." });
  if (!c.untested) problems.push({ text: "Controlo: falta «Por testar». Se não ficou nada, escrever «nada»." });
  if (!c.result) problems.push({ text: "Controlo: falta «Resultado»." });
  else if (!/^\W*passa\b/.test(plain(c.result)) || /\bFALTA\b/.test(c.result)) problems.push({ text: "Controlo: o «Resultado» tem de começar por PASSA, sem nenhum FALTA, para se poder juntar." });
  const commits = [...c.commit.matchAll(/\b[0-9a-f]{7,40}\b/gi)].map((m) => m[0].toLowerCase());
  const seen = commits.find((x) => headSha.toLowerCase().startsWith(x)) ?? commits[0];
  if (!seen) problems.push({ text: "Controlo: falta o «Commit visto» pelo controlador (7 letras e números, pelo menos)." });
  else if (!headSha.toLowerCase().startsWith(seen))
    problems.push({ text: `Controlo: o commit visto (${seen.slice(0, 7)}) não é o último do ramo (${headSha.slice(0, 7)}). Conferir o que mudou e atualizar.` });
  const screen = plain(c.screen);
  const reviewed =
    /web-design-guidelines/.test(screen) &&
    screen.replace(/web-design-guidelines|\W/g, "").length >= 5 &&
    !/nao (foi )?(passada|passou|feita|corrida)|por (fazer|passar)/.test(screen);
  if (files.some((f) => isScreen(f.path)) && !reviewed)
    problems.push({ text: "Controlo: há ecrãs alterados e falta em «Ecrã» o resultado da web-design-guidelines." });
  return problems;
}
