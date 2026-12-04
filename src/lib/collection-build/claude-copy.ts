import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

/**
 * Textos dos produtos por loja, escritos pelo Claude (API da Anthropic).
 * Uma chamada por produto devolve o texto de todas as lojas escolhidas.
 * Precisa de ANTHROPIC_API_KEY nas variáveis do Vercel.
 */

const MODEL = process.env.ANTHROPIC_MODEL || "claude-opus-5-5";

/** Dólares por milhão de tokens (entrada, saída). */
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

export type ClaudeUsage = { inputTokens: number; outputTokens: number; costUsd: number };

export function addUsage(a: ClaudeUsage | null | undefined, b: ClaudeUsage): ClaudeUsage {
  return {
    inputTokens: (a?.inputTokens ?? 0) + b.inputTokens,
    outputTokens: (a?.outputTokens ?? 0) + b.outputTokens,
    costUsd: (a?.costUsd ?? 0) + b.costUsd,
  };
}

let client: Anthropic | null = null;

function anthropic(): Anthropic {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      "Falta a chave da API do Claude. Adicione ANTHROPIC_API_KEY nas variáveis do Vercel e volte a publicar a app.",
    );
  }
  client ??= new Anthropic({ timeout: 150_000, maxRetries: 2 });
  return client;
}

type RawUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

function usageOf(u: RawUsage): ClaudeUsage {
  const p = PRICES[MODEL] ?? PRICES["claude-opus-5-5"];
  const write = u.cache_creation_input_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  const cost = (u.input_tokens * p.input + write * p.input * 1.25 + read * p.input * 0.1 + u.output_tokens * p.output) / 1e6;
  return { inputTokens: u.input_tokens + write + read, outputTokens: u.output_tokens, costUsd: cost };
}

function friendly(e: unknown): Error {
  if (e instanceof Anthropic.AuthenticationError) {
    return new Error("A chave da API do Claude (ANTHROPIC_API_KEY) não é válida.");
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new Error("O Claude está com muitos pedidos. Espere um minuto e carregue outra vez em Importar.");
  }
  if (e instanceof Anthropic.APIError) {
    return new Error(`Claude: ${e.message}`);
  }
  return e instanceof Error ? e : new Error("Erro ao falar com o Claude.");
}

const OptionSchema = z.object({ name: z.string(), values: z.array(z.string()) });

const CopySchema = z.object({
  stores: z.array(
    z.object({
      store: z.string(),
      title: z.string(),
      handle: z.string(),
      productType: z.string(),
      descriptionHtml: z.string(),
      seoTitle: z.string(),
      seoDescription: z.string(),
      options: z.array(OptionSchema),
    }),
  ),
});

export type ProductCopy = {
  title: string;
  handle: string;
  productType: string;
  descriptionHtml: string;
  seoTitle: string;
  seoDescription: string;
  options: Array<{ name: string; values: string[] }>;
};

/** Loja para a qual o Claude escreve. */
export type CopyStore = {
  /** Chave curta usada na resposta (s1, s2…). */
  key: string;
  name: string;
  locale: string;
  currency: string;
  /** Frase de fecho da descrição e do SEO. */
  closing: string;
  /** Títulos e tipos de produto que a loja já usa (para seguir o estilo). */
  titles: string[];
  types: string[];
  /** Nomes de opção fixos desta loja (ex.: Colore/Taglia). */
  optionNames?: { color: string; size: string };
  ukSizes?: boolean;
};

export type CopySource = {
  title: string;
  descriptionHtml: string;
  productType: string;
  options: Array<{ name: string; values: string[] }>;
};

const SYSTEM = `You write product listings for a group of fashion e-commerce stores on Shopify. The products come from other stores; each target store sells them in its own language and currency.

For every target store you receive its language (locale), currency, closing phrase, fixed option names, and examples of its current product titles and product types. Write one listing per store, in that store's language.

Rules:
- title: follow the style of the store's example titles (usually "Name | Short description"). The first name is a person's first name adapted to the store's market (for example Chiara in Italian, Clara in Dutch or English). Keep the description part short and natural.
- handle: lowercase ASCII words joined by hyphens, made from the title in the store's language, without accents.
- productType: a short category in the store's language. Reuse one of the store's existing product types when one fits.
- descriptionHtml: rewrite the source description in the store's language (not word for word) as clean HTML using only <p>, <ul>, <li>, <strong> and <br>. Keep the real facts (material, fit, details, care). Remove the source store's name, links, shipping, returns, size-chart and stock claims. End with the store's closing phrase in its own <p>, when one is given.
- seoTitle: at most 70 characters. seoDescription: at most 160 characters, ending with the closing phrase when one is given and it fits.
- options: exactly the same options in the same order as the source, each with the same number of values in the same order. Use the store's fixed option names when given (colour and size options); otherwise translate the option name. Translate colour names into the store's language. Keep size values as given, except for stores marked ukSizes, where letter sizes become UK sizes: XS = "UK 6 (XS)", S = "UK 8 (S)", M = "UK 10 (M)", L = "UK 12 (L)", XL = "UK 14 (XL)", 2XL/XXL = "UK 16 (2XL)", 3XL/XXXL = "UK 18 (3XL)". Never name an English option "Color"; use "Colour".
- Never mention the source store or its brand, and do not invent features the source does not support.
Return one entry per store, with "store" set to the store key you were given.`;

function stripHtml(html: string, max: number): string {
  return html.length > max ? html.slice(0, max) : html;
}

/** Escreve título, descrição, SEO, tipo e opções do produto para cada loja. */
export async function writeProductCopies(
  source: CopySource,
  stores: CopyStore[],
): Promise<{ copies: Record<string, ProductCopy>; usage: ClaudeUsage }> {
  if (!stores.length) return { copies: {}, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 } };
  const payload = {
    source: { ...source, descriptionHtml: stripHtml(source.descriptionHtml ?? "", 8000) },
    stores: stores.map((s) => ({
      store: s.key,
      name: s.name,
      locale: s.locale,
      currency: s.currency,
      closingPhrase: s.closing,
      optionNames: s.optionNames ?? null,
      ukSizes: Boolean(s.ukSizes),
      exampleTitles: s.titles,
      existingProductTypes: s.types,
    })),
  };
  const res = await anthropic()
    .messages.parse({
      model: MODEL,
      max_tokens: 16000,
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      output_config: { effort: "low", format: zodOutputFormat(CopySchema) },
      messages: [{ role: "user", content: JSON.stringify(payload) }],
    })
    .catch((e: unknown) => {
      throw friendly(e);
    });
  if (res.stop_reason === "refusal") throw new Error("O Claude não quis escrever este produto.");
  if (res.stop_reason === "max_tokens") throw new Error("O texto do Claude ficou cortado (produto demasiado grande).");
  const out = res.parsed_output;
  if (!out) throw new Error("O Claude devolveu uma resposta que não deu para ler.");
  const copies: Record<string, ProductCopy> = {};
  for (const s of stores) {
    const hit = out.stores.find((x) => x.store === s.key);
    if (!hit || !hit.title.trim()) throw new Error(`O Claude não escreveu o texto para ${s.name}.`);
    const { store: _store, ...copy } = hit;
    void _store;
    copies[s.key] = copy;
  }
  return { copies, usage: usageOf(res.usage) };
}

const TitlesSchema = z.object({ stores: z.array(z.object({ store: z.string(), title: z.string() })) });

/** Nome da coleção em cada língua (só usado se a coleção ainda não existir na loja). */
export async function writeCollectionTitles(
  title: string,
  stores: Array<{ key: string; name: string; locale: string }>,
): Promise<{ titles: Record<string, string>; usage: ClaudeUsage }> {
  const res = await anthropic()
    .messages.parse({
      model: MODEL,
      max_tokens: 2000,
      output_config: { effort: "low", format: zodOutputFormat(TitlesSchema) },
      messages: [
        {
          role: "user",
          content:
            "Translate this fashion collection name for each store, into the store's language (locale). " +
            "Keep numbers, dates and codes as they are, keep it short, and return one entry per store key.\n" +
            JSON.stringify({ collection: title, stores: stores.map((s) => ({ store: s.key, name: s.name, locale: s.locale })) }),
        },
      ],
    })
    .catch((e: unknown) => {
      throw friendly(e);
    });
  const titles: Record<string, string> = {};
  for (const s of stores) {
    titles[s.key] = res.parsed_output?.stores.find((x) => x.store === s.key)?.title.trim() || title;
  }
  return { titles, usage: usageOf(res.usage) };
}
