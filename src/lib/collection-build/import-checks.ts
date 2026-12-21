/**
 * Verificação de uma importação contra as regras da app (sem servidor, para testar).
 * Cada produto criado ou etiquetado é lido de volta da Shopify e comparado com o
 * que a importação devia ter feito. O resultado vai para o relatório que o
 * Emanuel valida («Está bem» / «Pedir alterações»).
 */

import { housePrice } from "@/lib/collection-build/pricing";
import { isSizeOptionName } from "@/lib/collection-build/uk-sizes";

export type CheckLevel = "erro" | "aviso";

export type ImportCheck = {
  level: CheckLevel;
  store: string;
  jel?: string;
  text: string;
};

/** Produto tal como está na Shopify depois da importação. */
export type LiveProduct = {
  id: string;
  title: string;
  status: string;
  vendor: string;
  tags: string[];
  descriptionHtml: string;
  seoTitle: string;
  options: Array<{ name: string; values: string[] }>;
  published: number;
  media: number;
  variants: Array<{ price: number; compareAt: number | null; tracked: boolean; hasImage: boolean }>;
};

export type CheckStore = {
  name: string;
  lang: string;
  currency: string;
  closing: string;
  /** Canais de venda da loja (para «publicado em todos os canais»). */
  channels: number;
};

export type CheckExpect = {
  jel: string;
  /** Produto criado pela importação (false = já existia, só recebeu etiquetas). */
  created: boolean;
  /** Etiquetas que têm de estar no produto. */
  tags: string[];
  /** Preço esperado da 1.ª variante (só para produtos criados). */
  price?: number | null;
  /** Domínio da loja de origem: o nome dela não pode aparecer no texto. */
  sourceDomain?: string;
};

const FIXED_NAMES: Record<string, { color: string; size: string }> = {
  it: { color: "Colore", size: "Taglia" },
  nl: { color: "Kleur", size: "Maat" },
  en: { color: "Colour", size: "Size" },
  pt: { color: "Cor", size: "Tamanho" },
  de: { color: "Farbe", size: "Größe" },
  fr: { color: "Couleur", size: "Taille" },
};

function optionKind(name: string): "color" | "size" | null {
  if (/^(colou?r|colore|colori|kleur|farbe|couleur|cor|colores)$/i.test(name.trim())) return "color";
  if (isSizeOptionName(name)) return "size";
  return null;
}

/** Preço da casa: termina em x4,95 ou x9,95. */
export function hasHouseEnding(price: number): boolean {
  const cents = Math.round(price * 100);
  return cents > 0 && (cents % 500 === 495);
}

/** Nome da marca a partir do domínio (ex.: «www.modnykatwarszawa.com» → «modnykatwarszawa»). */
export function brandFromDomain(domain: string): string {
  const host = domain.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  const parts = host.split(".");
  return parts.length > 1 ? parts.slice(0, -1).join(".").split(".").pop() ?? "" : host;
}

const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Compara um produto lido da Shopify com o que a importação devia ter feito. */
export function checkProduct(p: LiveProduct, store: CheckStore, exp: CheckExpect): ImportCheck[] {
  const out: ImportCheck[] = [];
  const add = (level: CheckLevel, text: string) => out.push({ level, store: store.name, jel: exp.jel, text });

  const missingTags = exp.tags.filter((t) => t && !p.tags.some((x) => x.toLowerCase() === t.toLowerCase()));
  if (missingTags.length) add("erro", `faltam as etiquetas ${missingTags.join(", ")} (o produto não entra na coleção).`);

  // Produtos que já existiam: só se mexeu nas etiquetas, o resto não se avalia.
  if (!exp.created) return out;

  if (p.status !== "ACTIVE") add("erro", `está como ${p.status.toLowerCase()} e devia estar ativo.`);
  if (store.channels > 0 && p.published < store.channels) {
    add("aviso", `publicado em ${p.published} de ${store.channels} canais de venda.`);
  }
  if (p.media === 0) add("erro", "ficou sem imagens.");

  const badEnding = p.variants.filter((v) => !hasHouseEnding(v.price));
  if (badEnding.length) {
    add("erro", `${badEnding.length} ${badEnding.length === 1 ? "variante tem" : "variantes têm"} preço fora de x4,95/x9,95 (ex.: ${badEnding[0].price.toFixed(2)}).`);
  }
  const badCompare = p.variants.filter((v) => v.compareAt != null && v.compareAt <= v.price);
  if (badCompare.length) add("erro", "preço riscado igual ou abaixo do preço de venda.");
  if (exp.price != null && p.variants[0] && Math.abs(p.variants[0].price - exp.price) > 0.009) {
    add("aviso", `preço ${p.variants[0].price.toFixed(2)} ${store.currency}, a conta da app dava ${exp.price.toFixed(2)}.`);
  }
  if (p.variants.some((v) => v.tracked)) add("aviso", "stock controlado (a regra é não controlar o inventário).");
  if (p.variants.length > 1 && p.media > 1 && p.variants.some((v) => !v.hasImage)) {
    add("aviso", "há variantes sem imagem ligada.");
  }

  const fixed = FIXED_NAMES[store.lang];
  for (const o of p.options) {
    if (/^default title$/i.test(o.values[0] ?? "") && p.options.length === 1) continue;
    const kind = optionKind(o.name);
    if (!kind) continue;
    if (fixed && o.name !== fixed[kind]) add("aviso", `a opção «${o.name}» devia chamar-se «${fixed[kind]}».`);
    if (kind === "size" && store.currency === "GBP") {
      const notUk = o.values.filter((v) => /^(xxs|xs|s|m|l|xl|xxl|xxxl|[2-5]xl)$/i.test(v.trim()));
      if (notUk.length) add("aviso", `tamanhos sem formato UK (${notUk.slice(0, 3).join(", ")}).`);
    }
  }

  const text = plain(p.descriptionHtml);
  if (!text) add("erro", "ficou sem descrição.");
  else if (store.closing && !text.toLowerCase().includes(store.closing.toLowerCase().replace(/\.$/, ""))) {
    add("aviso", "a descrição não acaba com a frase de fecho da loja.");
  }
  const brand = exp.sourceDomain ? brandFromDomain(exp.sourceDomain) : "";
  if (brand.length >= 4) {
    const hay = `${p.title} ${text}`.toLowerCase().replace(/[\s-]+/g, "");
    if (hay.includes(brand.replace(/-/g, ""))) add("erro", `o texto ainda menciona a loja de origem (${brand}).`);
  }
  if (/https?:\/\//i.test(p.descriptionHtml)) add("aviso", "a descrição tem links.");
  if (p.seoTitle.length > 70) add("aviso", `título SEO com ${p.seoTitle.length} caracteres (máx. 70).`);
  if (p.vendor && p.vendor !== store.name) add("aviso", `fornecedor «${p.vendor}» em vez de «${store.name}».`);
  return out;
}

/**
 * A coleção tem todos os produtos e pela ordem da origem?
 * `expected` e `actual` são IDs de produto pela ordem.
 */
export function checkCollection(storeName: string, expected: string[], actual: string[]): ImportCheck[] {
  const out: ImportCheck[] = [];
  const have = new Set(actual);
  const missing = expected.filter((id) => !have.has(id));
  if (missing.length) {
    out.push({
      level: "erro",
      store: storeName,
      text: `${missing.length} ${missing.length === 1 ? "produto não está" : "produtos não estão"} na coleção.`,
    });
  }
  const pos = new Map(expected.map((id, i) => [id, i]));
  const ours = actual.filter((id) => pos.has(id));
  const inOrder = ours.every((id, i) => i === 0 || pos.get(ours[i - 1])! < pos.get(id)!);
  if (!inOrder) out.push({ level: "aviso", store: storeName, text: "a ordem da coleção não é a da origem." });
  return out;
}

/** Preço que a app devia pôr (para comparar com o que ficou). */
export function expectedPrice(sourcePrice: number, rate: number): number | null {
  if (!(sourcePrice > 0) || !(rate > 0)) return null;
  return housePrice(sourcePrice, null, rate).price;
}

/* ------------------------------------------------------------------ */
/* Relatório                                                           */
/* ------------------------------------------------------------------ */

export type ReportStore = {
  id: string;
  name: string;
  currency: string;
  lang: string;
  base: boolean;
  /** Taxa usada nos preços: origem → base (na base) ou base → loja (nas outras). */
  rate: number;
  collectionTitle: string;
  collectionUrl: string;
  created: number;
  tagged: number;
  template: string;
};

export type ReportProduct = {
  jel: string;
  sourceTitle: string;
  sourcePrice: number;
  created: boolean;
  image: string;
  stores: Record<string, { title: string; price: number | null; compareAt: number | null; options: string }>;
};

export type ImportReport = {
  at: string;
  tag: string;
  collectionTag: string;
  origin: { urls: string[]; domains: string[]; currency: string; title: string };
  stores: ReportStore[];
  changes: string[];
  products: ReportProduct[];
  checks: ImportCheck[];
  failed: Array<{ title: string; error: string }>;
  counts: { products: number; created: number; existing: number; errors: number; warnings: number };
};

const fmtRate = (n: number) => (Math.round(n * 10000) / 10000).toString().replace(".", ",");

/** Alterações que a importação fez (texto simples, igual para a app e o WhatsApp). */
export function describeChanges(r: Omit<ImportReport, "changes" | "counts">): string[] {
  const out: string[] = [];
  const created = r.products.filter((p) => p.created).length;
  const existing = r.products.length - created;
  const base = r.stores.find((s) => s.base);
  const names = r.stores.map((s) => s.name).join(", ");
  out.push(
    `Produtos: ${created} ${created === 1 ? "criado" : "criados"} em ${names}` +
      (existing ? `; ${existing} já ${existing === 1 ? "existia" : "existiam"} e só ${existing === 1 ? "recebeu" : "receberam"} as etiquetas (textos e preços não mexidos).` : "."),
  );
  if (created) {
    const rates = r.stores
      .filter((s) => s.rate !== 1)
      .map((s) => (s.base ? `${r.origin.currency}→${s.currency} ${fmtRate(s.rate)}` : `${base?.currency ?? ""}→${s.currency} ${fmtRate(s.rate)} (${s.name})`));
    out.push(
      "Preços: " +
        (rates.length ? `convertidos (${rates.join("; ")}) e ` : "") +
        "arredondados para terminar em x4,95 ou x9,95; o preço riscado mantém a percentagem de desconto da origem.",
    );
    out.push(
      "Textos: título, descrição, tipo de produto e SEO reescritos na língua de cada loja, sem o nome nem os links da loja de origem, com a frase de fecho da loja no fim.",
    );
    out.push("Opções: nomes fixos de cada loja (ex.: Colore/Taglia, Kleur/Maat, Colour/Size) e cores traduzidas.");
    const uk = r.stores.filter((s) => s.currency === "GBP").map((s) => s.name);
    if (uk.length) out.push(`Tamanhos: em ${uk.join(", ")} passam a formato UK (ex.: S = UK 8 (S), M = UK 10 (M)).`);
    out.push("Imagens: as da origem (até 20), cada cor ligada à sua imagem; nas outras lojas, as mesmas da loja base.");
    out.push("Stock não controlado; produtos ativos e publicados em todos os canais; fornecedor = nome da loja.");
    const tpl = r.stores.filter((s) => s.template).map((s) => `${s.name}: ${s.template}`);
    if (tpl.length) out.push(`Página de produto: ${tpl.join("; ")}.`);
  }
  out.push(
    `Etiquetas: ${[r.collectionTag, r.tag !== r.collectionTag ? r.tag : "", "código JEL", created ? "10DESCONTO e source-<id da origem>" : ""]
      .filter(Boolean)
      .join(", ")}.`,
  );
  const cols = r.stores.filter((s) => s.collectionTitle).map((s) => `${s.name} «${s.collectionTitle}»`);
  if (cols.length) out.push(`Coleção automática pela etiqueta ${r.collectionTag}, pela ordem da origem: ${cols.join("; ")}.`);
  return out;
}

/** Mensagem para o chat ou o WhatsApp, a acabar com a pergunta de validação. */
export function reportMessage(r: ImportReport, appUrl?: string): string {
  const lines: string[] = [];
  lines.push(`Importação ${r.tag}: ${r.origin.title || r.origin.domains.join(", ")} (${r.counts.products} produtos).`);
  lines.push("");
  lines.push("O que fiz:");
  r.changes.forEach((c) => lines.push(`• ${c}`));
  const links = r.stores.filter((s) => s.collectionUrl).map((s) => `${s.name}: ${s.collectionUrl}`);
  if (links.length) {
    lines.push("");
    lines.push("Coleções:");
    links.forEach((l) => lines.push(`• ${l}`));
  }
  lines.push("");
  if (!r.checks.length && !r.failed.length) {
    lines.push("Verificação: tudo de acordo com as regras da app.");
  } else {
    lines.push(`Verificação: ${r.counts.errors} ${r.counts.errors === 1 ? "erro" : "erros"}, ${r.counts.warnings} ${r.counts.warnings === 1 ? "aviso" : "avisos"}.`);
    r.failed.forEach((f) => lines.push(`• Não importado: ${f.title} (${f.error})`));
    const sorted = [...r.checks].sort((a, b) => (a.level === b.level ? 0 : a.level === "erro" ? -1 : 1));
    sorted.slice(0, 12).forEach((c) => lines.push(`• ${c.level === "erro" ? "Erro" : "Aviso"}, ${c.store}${c.jel ? ` ${c.jel}` : ""}: ${c.text}`));
    if (sorted.length > 12) lines.push(`• … e mais ${sorted.length - 12} na app.`);
  }
  if (appUrl) {
    lines.push("");
    lines.push(`Ver na app: ${appUrl}`);
  }
  lines.push("");
  lines.push("As alterações estão bem feitas? Quer mais alguma alteração?");
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Resumo antes de importar                                            */
/* ------------------------------------------------------------------ */

export type PlanStore = { id: string; name: string; currency: string; lang: string; rate: number; ukSizes: boolean };

/** O que a importação vai fazer, mostrado antes de começar (a importação só avança depois de confirmar). */
export type ImportPlan = {
  at: string;
  tag: string;
  title: string;
  urls: string[];
  sourceCurrency: string;
  products: number;
  /** Até 3 exemplos de preço: origem → loja base → outras lojas. */
  examples: Array<{ title: string; sourcePrice: number; prices: Record<string, number | null> }>;
  base: PlanStore;
  others: PlanStore[];
  /** Pedido de ajuste escrito na app antes de confirmar. */
  note?: string;
};

const LANG_NAME: Record<string, string> = {
  it: "italiano",
  nl: "neerlandês",
  en: "inglês",
  pt: "português",
  de: "alemão",
  fr: "francês",
  es: "espanhol",
};

/** Resumo em texto simples do que vai ser feito, a acabar com a pergunta. */
export function planMessage(p: ImportPlan, appUrl?: string): string {
  const all = [p.base, ...p.others];
  const lines: string[] = [];
  lines.push(`Antes de importar ${p.tag}: ${p.title} (${p.products} ${p.products === 1 ? "produto" : "produtos"}).`);
  lines.push("");
  lines.push("O que vou fazer:");
  lines.push(
    `• Lojas: ${p.base.name} (base)${p.others.length ? `, ${p.others.map((s) => s.name).join(", ")}` : ""}. Os produtos que já existirem só recebem as etiquetas.`,
  );
  lines.push(`• Etiqueta: ${p.tag}, mais o código JEL, 10DESCONTO e source-<id> em cada produto novo.`);
  const rates = all
    .map((s, i) => {
      const from = i === 0 ? p.sourceCurrency : p.base.currency;
      return s.rate !== 1 ? `${from}→${s.currency} ${fmtRate(s.rate)}${i === 0 ? "" : ` (${s.name})`}` : "";
    })
    .filter(Boolean);
  lines.push(
    `• Preços: ${rates.length ? `câmbio ${rates.join("; ")}, ` : "mesma moeda, "}arredondados para x4,95 ou x9,95; preço riscado com o desconto da origem.`,
  );
  for (const e of p.examples) {
    const parts = all.map((s) => {
      const v = e.prices[s.id];
      return v == null ? "" : `${s.name} ${v.toFixed(2).replace(".", ",")} ${s.currency}`;
    });
    lines.push(`   ex.: ${e.title}: ${e.sourcePrice.toFixed(2).replace(".", ",")} ${p.sourceCurrency} → ${parts.filter(Boolean).join(" · ")}`);
  }
  const uk = all.filter((s) => s.ukSizes).map((s) => s.name);
  if (uk.length) lines.push(`• Tamanhos: em ${uk.join(", ")} passam a UK (S = UK 8 (S), M = UK 10 (M)…).`);
  lines.push(
    `• Textos: título, descrição, tipo e SEO reescritos em ${[...new Set(all.map((s) => LANG_NAME[s.lang] ?? s.lang))].join(", ")}, sem o nome nem os links da origem, com a frase de fecho de cada loja.`,
  );
  lines.push("• Imagens da origem (até 20), stock não controlado, ativos em todos os canais.");
  lines.push(`• Coleção automática pela etiqueta ${p.tag} em cada loja, pela ordem da origem, com o nome traduzido.`);
  if (p.note) {
    lines.push("");
    lines.push(`Ajuste pedido: ${p.note}`);
  }
  if (appUrl) {
    lines.push("");
    lines.push(`Na app: ${appUrl}`);
  }
  lines.push("");
  lines.push("Falta alguma coisa ou quer ajustar algo antes de eu importar?");
  return lines.join("\n");
}
