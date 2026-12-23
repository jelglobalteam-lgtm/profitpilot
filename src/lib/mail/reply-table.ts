/**
 * Tabelas no texto de uma resposta (medidas de um artigo, regra R9): o texto guarda-se com barras e o cliente recebe uma tabela.
 * Usado no email e no cartão do caso, para que se aprove o que sai. Sem dependências do servidor.
 */

export type ReplyBlock = { type: "text"; text: string } | { type: "table"; head: string[]; rows: string[][] };

/** Tabela escrita sem barras nas pontas: só conta com 3 linhas ou mais e células curtas, porque os nomes dos artigos também têm barras. */
const LOOSE_ROWS = 3;
const LOOSE_CELL = 30;
const RULE = /^:?-{2,}:?$/;

const isWrapped = (l: string) => /^\s*\|.*\|\s*$/.test(l);

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(^|[^\\])\|$/, "$1")
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, "|").trim());
}
const isRule = (line: string) => line.includes("|") && cells(line).every((c) => RULE.test(c));
function isLoose(line: string): boolean {
  if (isWrapped(line)) return false;
  const c = cells(line);
  return c.length >= 3 && c.every((x) => x.length <= LOOSE_CELL);
}

/** Todas as linhas têm de ter as mesmas colunas; o traço, se existir, fica logo abaixo do cabeçalho. */
function toTable(lines: string[]): { head: string[]; rows: string[][] } | null {
  const all = lines.map(cells);
  const width = all[0].length;
  if (width < 2 || all.some((r) => r.length !== width)) return null;
  const rows = isRule(lines[1] ?? "") ? all.slice(2) : all.slice(1);
  if (!rows.length || isRule(lines[0]) || lines.slice(2).some(isRule)) return null;
  return { head: all[0], rows };
}

/** Parte o texto em bocados de texto e tabelas. `broken`: há linhas de tabela que não formam uma tabela certa. */
export function parseReply(body: string): { blocks: ReplyBlock[]; broken: boolean } {
  const lines = body.replace(/\r/g, "").split("\n");
  const blocks: ReplyBlock[] = [];
  let broken = false;
  let text: string[] = [];
  const flush = () => {
    const t = text.join("\n").replace(/^\n+|\s+$/g, "");
    if (t) blocks.push({ type: "text", text: t });
    text = [];
  };
  for (let i = 0; i < lines.length; ) {
    const kind = isWrapped(lines[i]) ? isWrapped : isLoose(lines[i]) ? isLoose : null;
    if (!kind) {
      if (/^\s*\|/.test(lines[i]) || isRule(lines[i])) broken = true;
      text.push(lines[i++]);
      continue;
    }
    let end = i;
    while (end < lines.length && kind(lines[end])) end++;
    const run = lines.slice(i, end);
    const table = kind === isWrapped || run.length >= LOOSE_ROWS || run.some(isRule) ? toTable(run) : null;
    if (table) {
      flush();
      blocks.push({ type: "table", ...table });
    } else {
      if (kind === isWrapped || run.length >= LOOSE_ROWS || run.some(isRule)) broken = true;
      text.push(...run);
    }
    i = end;
  }
  flush();
  return { blocks, broken };
}

/** Texto simples do email: cada linha da tabela lê-se sozinha («S: Lunghezza 61; Torace 98»), mesmo num telemóvel. */
export function replyPlainText(body: string): string {
  const { blocks } = parseReply(body);
  if (!blocks.some((b) => b.type === "table")) return body.replace(/\r/g, "").trim();
  return blocks
    .map((b) =>
      b.type === "text"
        ? b.text
        : b.rows
            .map((r) => {
              const rest = r.slice(1).flatMap((v, i) => (v ? [`${b.head[i + 1]} ${v}`.trim()] : []));
              return [r[0], rest.join("; ")].filter(Boolean).join(": ");
            })
            .join("\n"),
    )
    .join("\n\n");
}
