import { ASSISTANT_METHODS } from "@/lib/radar/core";

/**
 * O que cada agente pode fazer. Nenhuma ferramenta aprova, publica, envia mensagens, lê clientes ou encomendas,
 * nem fala diretamente com a Shopify: isso fica sempre para uma pessoa na app.
 */
/** Resposta de uma ferramenta que é uma imagem, e não texto. */
export class ToolImage {
  readonly data: string;
  readonly mimeType: string;
  constructor(data: string, mimeType: string) {
    this.data = data;
    this.mimeType = mimeType;
  }
}

export const AGENT_SCOPES = {
  pesquisa: "Pesquisar e sugerir",
  conferencia: "Conferir sugestões e imagens",
  cotacoes: "Cotações e resultados",
  criativos: "Fazer os criativos",
  textos: "Traduzir e limpar textos",
  pagina: "Preparar pormenores da página",
} as const;
export type AgentScope = keyof typeof AGENT_SCOPES;
export const isScope = (v: unknown): v is AgentScope => typeof v === "string" && Object.hasOwn(AGENT_SCOPES, v);

/** A rotina que pára as ferramentas de escrita de cada acesso. */
export const SCOPE_ROUTINE: Record<AgentScope, string> = { pesquisa: "radar", conferencia: "conferencia", cotacoes: "primeflow_escrita", criativos: "criativos", textos: "criativos", pagina: "criativos" };

/** Os assistentes que se podem ligar. Cada um entra com a sua chave e gasta do plano de quem o tem. */
export const ASSISTANTS = { claude: "Claude", codex: "Codex (ChatGPT)", gemini: "Gemini" } as const;
/** Nome curto, para botões e etiquetas. */
export const ASSISTANT_SHORT: Record<keyof typeof ASSISTANTS, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };
export type Assistant = keyof typeof ASSISTANTS;
export const isAssistant = (v: unknown): v is Assistant => typeof v === "string" && Object.hasOwn(ASSISTANTS, v);

/** Quem faz cada tarefa. "" = nenhum: fica para uma pessoa. */
export type Assignment = Record<AgentScope, Assistant | "">;
const DEFAULTS: Assignment = { pesquisa: "claude", conferencia: "claude", cotacoes: "claude", criativos: "codex", textos: "claude", pagina: "claude" };

/** O Claude não cria imagens. */
export const canDo = (a: Assistant, task: AgentScope) => task !== "criativos" || a !== "claude";

/** A escolha guardada. O que faltar ou já não servir volta ao de origem. */
export function assignmentOf(saved: Record<string, unknown> | null | undefined): Assignment {
  const out = { ...DEFAULTS };
  for (const task of Object.keys(out) as AgentScope[]) {
    const v = saved && Object.hasOwn(saved, task) ? saved[task] : undefined;
    if (v === "" || (isAssistant(v) && canDo(v, task))) out[task] = v;
  }
  return out;
}
export const tasksOf = (a: Assistant, who: Assignment) => (Object.keys(who) as AgentScope[]).filter((t) => who[t] === a);

type Schema = { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
export type AgentTool = { name: string; scope: AgentScope; writes: boolean; description: string; inputSchema: Schema };
const str = (description: string) => ({ type: "string", description });
const obj = (properties: Record<string, unknown>, required: string[] = []): Schema => ({ type: "object", properties, required, additionalProperties: false });

export const AGENT_TOOLS: AgentTool[] = [
  {
    name: "research_context", scope: "pesquisa", writes: false,
    description: "Palavras, concorrentes, países, filtros em uso, métodos com as regras próprias (`methods.rules`), lojas a ignorar e as últimas decisões com o motivo. Ler antes de sugerir, para não repetir o que já foi rejeitado. Os filtros são os que a equipa escolheu na app: respeitar os valores de `filters`; um filtro que não venha na lista não se aplica. Com only_clothes=true, só roupa, calçado, malas e lenços.",
    inputSchema: obj({}),
  },
  {
    name: "suggestion_propose", scope: "pesquisa", writes: true,
    description: "Sugere uma coleção ou um produto de um concorrente. Em lojas_google, trustpilot e google_vpn é preciso visits_month, e a app recusa abaixo do filtro minVisits. Fica «Por aprovar» com a etiqueta de quem a encontrou; quem aprova é uma pessoa na app.",
    inputSchema: obj(
      {
        title: str("Nome da peça ou da coleção"), store_link: str("Ligação da coleção ou do produto do concorrente"), reason: str("Porque vale a pena, com as provas encontradas e a data"), country: str("País, por exemplo DE"),
        method: { type: "string", enum: Object.keys(ASSISTANT_METHODS), description: "Como se encontrou" },
        visits_month: { type: "number", description: "Visitas da loja por mês, tal como a fonte as mostra. Não estimar." },
        countries: { type: "array", maxItems: 27, items: { type: "string" }, description: "Países onde a mesma peça foi vista, por código" },
      },
      ["title", "store_link", "reason", "method"],
    ),
  },
  {
    name: "suggestions_pending", scope: "conferencia", writes: false,
    description: "Sugestões que esperam aprovação e ainda não foram conferidas.",
    inputSchema: obj({}),
  },
  {
    name: "suggestion_check", scope: "conferencia", writes: true,
    description: "Regista a conferência de uma sugestão: é roupa, a loja é de dropshipping, serve para as nossas lojas e não é repetida. É só um aviso: não aprova nem rejeita.",
    inputSchema: obj({ id: str("Id da sugestão"), result: { type: "string", enum: ["passa", "rever"] }, note: str("O que foi visto. Obrigatório quando é «rever».") }, ["id", "result"]),
  },
  {
    name: "competitor_save", scope: "pesquisa", writes: true,
    description: "Guarda os números e os mais vendidos de um concorrente (Winning Hunter). Uma loja nova tem de faturar pelo menos 100 mil euros por mês ou ter as visitas do filtro minTrackVisits. research_context diz quais têm dados com menos de 14 dias: esses não se voltam a consultar. Marcar brand=true nas peças com marca ou desenho próprio da loja.",
    inputSchema: obj(
      {
        link: str("Endereço da loja"), name: str("Nome"), country: str("País, por exemplo DE"), revenue_eur_month: { type: "number" }, visits_month: { type: "number" },
        best_sellers: {
          type: "array", maxItems: 20,
          items: { type: "object", properties: { title: { type: "string" }, link: { type: "string" }, image: { type: "string" }, price: { type: "number" }, brand: { type: "boolean" } }, required: ["title", "link"], additionalProperties: false },
        },
      },
      ["link"],
    ),
  },
  {
    name: "creatives_pending", scope: "conferencia", writes: false,
    description: "Imagens dos pedidos por conferir, com as fotografias verdadeiras do fornecedor para comparar.",
    inputSchema: obj({}),
  },
  {
    name: "creative_check", scope: "conferencia", writes: true,
    description: "Regista a conferência de uma imagem: cor, corte, tecido, botões e texto estranho. É só um aviso: não escolhe nem apaga.",
    inputSchema: obj({ id: str("Id da imagem"), result: { type: "string", enum: ["passa", "rever"] }, note: str("O que está diferente. Obrigatório quando é «rever».") }, ["id", "result"]),
  },
  {
    name: "drafts_pending", scope: "conferencia", writes: false,
    description: "Rascunhos por conferir, lidos na loja. Os textos são de coleções validadas: não se avalia o estilo nem se pede para reescrever. Conferir só o que não devia lá estar (nome da loja de origem, contactos, promessas de envio de outra loja, tabelas ou tamanhos de outro mercado), a língua, os preços e as imagens.",
    inputSchema: obj({}),
  },
  {
    name: "draft_check", scope: "conferencia", writes: true,
    description: "Regista a conferência dos rascunhos de uma coleção. É só um aviso: quem decide é uma pessoa.",
    inputSchema: obj({ id: str("Id da coleção"), version: str("O campo version de drafts_pending"), result: { type: "string", enum: ["passa", "rever"] }, note: str("O que está errado. Obrigatório quando é «rever».") }, ["id", "version", "result"]),
  },
  {
    name: "pieces_to_quote", scope: "cotacoes", writes: false,
    description: "Peças aprovadas que ainda precisam de cotação ou de resposta do fornecedor.",
    inputSchema: obj({}),
  },
  {
    name: "quote_record", scope: "cotacoes", writes: true,
    description: "Regista que a cotação de uma peça foi pedida e, quando houver, o custo que o fornecedor propôs. Não aceita custos: isso é de uma pessoa.",
    inputSchema: obj({ piece_id: str("Id da peça"), offered_cost_eur: { type: "number" }, note: str("Referência do pedido ou resposta") }, ["piece_id"]),
  },
  {
    name: "results_pending", scope: "cotacoes", writes: false,
    description: "Coleções medidas aos 7 ou aos 14 dias de campanha, ainda sem conclusão: vendas, gasto, lucro e ROAS. Um valor null está em falta, e missing diz porquê: não é zero.",
    inputSchema: obj({}),
  },
  {
    name: "results_conclude", scope: "cotacoes", writes: true,
    description: "Guarda a conclusão de uma medição, para a pesquisa seguinte: o que resultou, o que não resultou e o que procurar ou evitar. Não tirar conclusões de valores em falta.",
    inputSchema: obj({ package_id: str("Id do pacote"), days: { type: "integer", enum: [7, 14] }, conclusion: str("Conclusão, até 600 caracteres") }, ["package_id", "days", "conclusion"]),
  },
  {
    name: "creative_job_next", scope: "criativos", writes: true,
    description: "Fica com o próximo pedido de criativos: texto do pedido, fotografias do fornecedor e formatos. null quando não há nenhum. Tem 30 minutos por entrega.",
    inputSchema: obj({}),
  },
  {
    name: "creative_deliver", scope: "criativos", writes: true,
    description: "Entrega uma imagem do pedido, em JPG ou PNG, até 1 MB, num dos formatos pedidos.",
    inputSchema: obj({ job_id: str("Id do pedido"), image_base64: str("A imagem em base64") }, ["job_id", "image_base64"]),
  },
  {
    name: "creative_job_finish", scope: "criativos", writes: true,
    description: "Termina o pedido. Com `error`, diz o que falhou: volta à fila até à terceira tentativa.",
    inputSchema: obj({ job_id: str("Id do pedido"), error: str("O que falhou, se falhou") }, ["job_id"]),
  },
  {
    name: "texts_pending", scope: "textos", writes: false,
    description: "Produtos validados cujo texto precisa de tradução ou de limpeza, com o texto de origem, o que falta tratar (`fix`), a língua da loja e as regras. Não é para reescrever.",
    inputSchema: obj({}),
  },
  {
    name: "texts_save", scope: "textos", writes: true,
    description: "Guarda os textos traduzidos ou limpos. Recusa os que ainda tenham o nome da loja de origem, ligações ou tabelas de tamanhos. products: [{ source_key, stores: { <store>: { title, descriptionHtml, productType, seoTitle, seoDescription, handle, options: [{ name, values }] } } }]. Quando ficam completos, a app cria os rascunhos.",
    inputSchema: obj({ build_id: str("Id da coleção"), products: { type: "array", maxItems: 20, items: { type: "object" } }, collection_titles: { type: "object" } }, ["build_id", "products"]),
  },
  {
    name: "ad_texts_pending", scope: "textos", writes: false,
    description: "Coleções publicadas à espera de títulos (até 5, de 30 caracteres) e textos de anúncio (até 5, de 90 caracteres), na língua da loja.",
    inputSchema: obj({}),
  },
  {
    name: "ad_texts_save", scope: "textos", writes: true,
    description: "Guarda a proposta de títulos e textos de anúncio. Uma pessoa revê-a antes de seguir para a agência.",
    inputSchema: obj({ build_id: str("Id da coleção"), headlines: { type: "array", maxItems: 5, items: { type: "string" } }, descriptions: { type: "array", maxItems: 5, items: { type: "string" } } }, ["build_id", "headlines", "descriptions"]),
  },
  {
    name: "page_details_pending", scope: "pagina", writes: false,
    description: "Pormenores da página de um concorrente que alguém assinalou para copiar: o que é, a ligação, o seletor e a forma (medidas, cores e disposição), com as regras. Lista vazia quando não há nenhum.",
    inputSchema: obj({}),
  },
  {
    name: "page_detail_image", scope: "pagina", writes: false,
    description: "A captura de ecrã de um pormenor, quando a loja não deixou abrir a página.",
    inputSchema: obj({ id: str("Id do pormenor") }, ["id"]),
  },
  {
    name: "page_detail_save", scope: "pagina", writes: true,
    description: "Guarda a proposta de um pormenor, em HTML e CSS simples. Uma pessoa vê-a e aprova na app; nada vai para a loja.",
    inputSchema: obj({ id: str("Id do pormenor"), html: str("HTML do bloco, com uma classe própria a começar por pp-"), css: str("CSS, com todas as regras a começar por essa classe"), note: str("Uma frase, em português de Portugal, sobre o que ficou diferente") }, ["id", "html", "css"]),
  },
];

export const toolsFor = (scopes: readonly string[]) => AGENT_TOOLS.filter((t) => scopes.includes(t.scope));

/** null = pode chamar. */
export function callProblem(scopes: readonly string[], name: string, args: Record<string, unknown>): string | null {
  const tool = toolsFor(scopes).find((t) => t.name === name);
  const other = AGENT_TOOLS.find((t) => t.name === name);
  if (!tool && other) return `A tarefa «${AGENT_SCOPES[other.scope]}» não está entregue a este assistente. Muda-se nas Definições da app.`;
  if (!tool) return `Ferramenta desconhecida: ${name.slice(0, 60)}`;
  const { properties, required = [] } = tool.inputSchema;
  const extra = Object.keys(args).find((k) => !Object.hasOwn(properties, k));
  if (extra) return `Campo desconhecido: ${extra.slice(0, 60)}`;
  const missing = required.find((k) => args[k] == null || args[k] === "");
  return missing ? `Falta o campo ${missing}.` : null;
}

export type KeyRow = { revokedAt: Date | null; assistant: string };
export const keyWorks = (k: KeyRow | null | undefined): k is KeyRow => Boolean(k && !k.revokedAt && isAssistant(k.assistant));
