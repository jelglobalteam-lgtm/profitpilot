/**
 * O que cada agente pode fazer. Nenhuma ferramenta aprova, publica, envia mensagens, lê clientes ou encomendas,
 * nem fala diretamente com a Shopify: isso fica sempre para uma pessoa na app.
 */
export const AGENT_SCOPES = {
  pesquisa: "Pesquisar e sugerir",
  conferencia: "Conferir sugestões e imagens",
} as const;
export type AgentScope = keyof typeof AGENT_SCOPES;
export const isScope = (v: unknown): v is AgentScope => typeof v === "string" && Object.hasOwn(AGENT_SCOPES, v);

type Schema = { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
export type AgentTool = { name: string; scope: AgentScope; writes: boolean; description: string; inputSchema: Schema };
const str = (description: string) => ({ type: "string", description });
const obj = (properties: Record<string, unknown>, required: string[] = []): Schema => ({ type: "object", properties, required, additionalProperties: false });

export const AGENT_TOOLS: AgentTool[] = [
  {
    name: "research_context", scope: "pesquisa", writes: false,
    description: "Palavras, concorrentes, países, lojas a ignorar e as últimas decisões com o motivo. Ler antes de sugerir, para não repetir o que já foi rejeitado.",
    inputSchema: obj({}),
  },
  {
    name: "suggestion_propose", scope: "pesquisa", writes: true,
    description: "Sugere uma coleção ou um produto de um concorrente. Fica «Por aprovar» com a etiqueta «Found by Claude»; quem aprova é uma pessoa na app.",
    inputSchema: obj(
      { title: str("Nome da peça ou da coleção"), store_link: str("Ligação da coleção ou do produto do concorrente"), reason: str("Porque vale a pena, com as provas encontradas e a data"), country: str("País, por exemplo DE") },
      ["title", "store_link", "reason"],
    ),
  },
  {
    name: "suggestions_pending", scope: "conferencia", writes: false,
    description: "Sugestões que esperam aprovação e ainda não foram conferidas.",
    inputSchema: obj({}),
  },
  {
    name: "suggestion_check", scope: "conferencia", writes: true,
    description: "Regista a conferência de uma sugestão: é roupa, serve para as lojas e não é repetida. É só um aviso: não aprova nem rejeita.",
    inputSchema: obj({ id: str("Id da sugestão"), result: { type: "string", enum: ["passa", "rever"] }, note: str("O que foi visto. Obrigatório quando é «rever».") }, ["id", "result"]),
  },
];

export const toolsFor = (scopes: readonly string[]) => AGENT_TOOLS.filter((t) => scopes.includes(t.scope));

/** null = pode chamar. A mesma resposta para «não existe» e «não é sua»: a chave não fica a saber o que há mais. */
export function callProblem(scopes: readonly string[], name: string, args: Record<string, unknown>): string | null {
  const tool = toolsFor(scopes).find((t) => t.name === name);
  if (!tool) return `Ferramenta desconhecida: ${name.slice(0, 60)}`;
  const { properties, required = [] } = tool.inputSchema;
  const extra = Object.keys(args).find((k) => !Object.hasOwn(properties, k));
  if (extra) return `Campo desconhecido: ${extra.slice(0, 60)}`;
  const missing = required.find((k) => args[k] == null || args[k] === "");
  return missing ? `Falta o campo ${missing}.` : null;
}

export type KeyRow = { revokedAt: Date | null; scopes: string[] };
export const keyWorks = (k: KeyRow | null | undefined): k is KeyRow => Boolean(k && !k.revokedAt && k.scopes.some(isScope));
