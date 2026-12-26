/**
 * Um pedido GraphQL sem textos nem comentários, para se procurar o nome das operações. Numa só passagem:
 * um «#» dentro de um texto não começa um comentário, e uma aspa dentro de um comentário não abre um texto.
 */
export const graphqlCode = (query: string): string =>
  query.replace(/"""(?:\\"""|[\s\S])*?"""|"(?:\\.|[^"\\\n\r])*"|#[^\n\r]*/g, (m) => (m[0] === "#" ? "" : '""'));
