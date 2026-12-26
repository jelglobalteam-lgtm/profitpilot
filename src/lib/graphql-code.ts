/**
 * Um pedido GraphQL sem textos nem comentários, para se procurar o nome das operações. Numa só passagem:
 * um «#» dentro de um texto não começa um comentário, e uma aspa dentro de um comentário não abre um texto.
 *
 * Há textos que nem todos os leitores de GraphQL fecham no mesmo sítio: com \""" lá dentro, ou com uma mudança
 * de linha entre aspas simples (sobra uma aspa solta). Aí devolve o pedido inteiro: mais vale recusar a mais.
 */
export function graphqlCode(query: string): string {
  if (query.includes('\\"""')) return query;
  const code = query.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n\r])*"|#[^\n\r]*/g, " ");
  return code.includes('"') ? query : code;
}
