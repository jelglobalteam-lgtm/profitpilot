/**
 * Código JEL: etiqueta única por produto, igual em todas as lojas
 * (JEL0001…). Serve para identificar o produto entre lojas e nos pedidos de
 * aumento de preço. Um código novo só é atribuído se não existir em
 * nenhuma loja ligada.
 */

/** Último código atribuído antes da app passar a gerir os códigos. */
export const JEL_FLOOR = 3514;

export function parseJelCode(tag: string): number | null {
  const m = /^JEL(\d{4,})$/i.exec(tag.trim());
  return m ? Number(m[1]) : null;
}

export function formatJelCode(n: number): string {
  return `JEL${String(n).padStart(4, "0")}`;
}

export function jelCodeFromTags(tags: readonly string[]): string | null {
  for (const t of tags) {
    const n = parseJelCode(t);
    if (n != null) return formatJelCode(n);
  }
  return null;
}

/**
 * Devolve `count` códigos livres a partir de `start`, saltando os que
 * `isUsed` indicar como já usados (em qualquer loja).
 */
export async function nextFreeJelCode(
  start: number,
  count: number,
  isUsed: (code: string) => Promise<boolean>,
): Promise<string[]> {
  const out: string[] = [];
  let n = start;
  while (out.length < count) {
    const code = formatJelCode(n);
    if (!(await isUsed(code))) out.push(code);
    n += 1;
  }
  return out;
}
