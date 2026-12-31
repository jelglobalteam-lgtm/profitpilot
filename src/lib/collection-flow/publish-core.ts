import { DEFAULT_MIN_MARGIN_EUR, DEFAULT_TARGET_BER, ceilToPriceEnding, eurToStore, minPriceForRule } from "@/lib/ber-pricing-core";
import { mentionsBrand, unwantedText } from "@/lib/collection-build/validated-copy";
import type { PricePair } from "@/lib/collection-build/pricing";

/** Regras da publicação das coleções com aprovação (sem servidor, para testar). */

export type DraftVariant = { id: string; title: string; price: number; compareAt: number | null };
export type DraftProduct = {
  id: string; title: string; handle: string; descriptionHtml: string; productType: string; seoTitle: string; seoDescription: string; template: string;
  tags: string[]; status: string; options: { name: string; values: string[] }[]; variants: DraftVariant[]; media: { id: string; ready: boolean }[];
  /** Custo aceite, em euros. null = por aceitar. */
  costEur: number | null;
  /** Nomes da loja de onde o texto veio. Falta nos produtos que já eram nossos. */
  brands?: string[];
};
export type DraftContent = { collection: { id: string; title: string; descriptionHtml: string } | null; products: DraftProduct[] };
/** `lang`: língua da loja, para saber que tamanhos são do nosso mercado. */
export type PriceRules = { currency: string; feeEur: number; lang?: string };

/** Preço mais baixo permitido para um custo aceite: BER 1,7 e margem de 35 €, terminado em x4,95 ou x9,95. */
export function floorPrice(costEur: number, r: PriceRules): number {
  return ceilToPriceEnding(minPriceForRule(eurToStore(costEur, r.currency), eurToStore(r.feeEur, r.currency), { mode: "ambas", ber: DEFAULT_TARGET_BER, marginEur: DEFAULT_MIN_MARGIN_EUR }, r.currency));
}

/** Sobe um preço até ao mínimo. O preço riscado só fica se continuar acima. */
export function atLeast(p: PricePair, floor: number | null): PricePair {
  if (floor == null || p.price >= floor) return p;
  return { price: floor, compareAt: p.compareAt != null && p.compareAt > floor ? p.compareAt : null };
}

/** HTML que não tem lugar numa descrição de produto: podia correr código na loja. */
const UNSAFE = /<\s*\/?\s*(script|iframe|object|embed|form|input|style|link|meta|svg|base)\b|<(?:"[^"]*"|'[^']*'|[^'">])*?[\s"'/]on[a-z]+\s*=|javascript:|data:text\/html/i;
export const unsafeHtml = (html: string) => UNSAFE.test(html);

/** Tudo o que impede a publicação. Lista vazia = pode publicar. */
export function publishProblems(c: DraftContent, r: PriceRules, expected: number): string[] {
  const out: string[] = [];
  if (!c.collection) out.push("A coleção ainda não existe na loja.");
  else if (unsafeHtml(c.collection.descriptionHtml)) out.push("A descrição da coleção tem código que não é permitido.");
  if (c.collection && mentionsBrand(`${c.collection.title} ${c.collection.descriptionHtml.replace(/<[^>]+>/g, " ")}`, c.products.flatMap((p) => p.brands ?? []))) out.push("O nome ou a descrição da coleção tem o nome da loja de origem.");
  if (!c.products.length) out.push("Ainda não há produtos.");
  if (c.products.length < expected) out.push(`Faltam ${expected - c.products.length} de ${expected} produtos em rascunho.`);
  for (const p of c.products) {
    const add = (t: string) => out.push(`${p.title || "Produto sem título"}: ${t}`);
    if (!p.title.trim()) add("falta o título.");
    if (!p.descriptionHtml.trim()) add("falta a descrição.");
    if (unsafeHtml(p.descriptionHtml)) add("a descrição tem código que não é permitido.");
    if (p.brands) unwantedText(p, p.brands, { currency: r.currency, lang: r.lang ?? "" }).forEach(add);
    if (!p.media.length) add("não tem fotografias.");
    else if (p.media.some((m) => !m.ready)) add("há fotografias por processar ou com erro.");
    if (!p.variants.length || p.variants.some((v) => !(v.price > 0))) add("há variantes sem preço.");
    if (p.variants.some((v) => v.compareAt != null && v.compareAt <= v.price)) add("o preço riscado não está acima do preço.");
    if (p.costEur == null) {
      add("falta aceitar o custo.");
      continue;
    }
    const min = floorPrice(p.costEur, r);
    const low = Math.min(...p.variants.map((v) => v.price));
    if (p.variants.length && low < min) add(`o preço ${low.toFixed(2)} está abaixo do mínimo ${min.toFixed(2)} ${r.currency}.`);
  }
  return out;
}

/**
 * O que fica selado no sim: textos, preços, imagens, opções, etiquetas e custos. O estado fica de fora, porque publicar
 * é o que o muda. A ordem não conta.
 */
export function contentKey(c: DraftContent, r: PriceRules): string {
  const by = <T>(list: T[], key: (x: T) => string) => [...list].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return JSON.stringify([
    r.currency,
    r.feeEur,
    c.collection && [c.collection.id, c.collection.title, c.collection.descriptionHtml],
    by(c.products, (p) => p.id).map((p) => [
      p.id, p.title, p.handle, p.descriptionHtml, p.productType, p.seoTitle, p.seoDescription, p.template, [...p.tags].sort(), p.options.map((o) => [o.name, o.values]),
      by(p.variants, (v) => v.id).map((v) => [v.id, v.title, v.price, v.compareAt]), p.media.map((m) => m.id), p.costEur,
    ]),
  ]);
}

/** A página abriu mesmo? Uma loja com palavra-passe responde 200 na página da palavra-passe. */
export function pageOpened(status: number, finalUrl: string): boolean {
  return status === 200 && !/\/password\/?(\?|$)/.test(finalUrl);
}
