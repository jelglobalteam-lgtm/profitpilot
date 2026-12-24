/**
 * Produtos com reclamações (Atendimento > Produtos): junta os casos de reclamação por
 * produto, lê o motivo escrito pela rotina para dizer de que se queixam, cruza com as
 * unidades vendidas e sugere o passo seguinte. Só lê; não muda casos nem regras.
 */

/** Tipos de caso que contam como reclamação (igual ao ecrã anterior). */
export const COMPLAINT_TYPES = new Set(["qualidade", "troca_tamanho", "devolucao", "reembolso", "disputa"]);

/** Reclamações na última semana que marcam o produto como de risco (regra anterior, sem mudança). */
export const RISK_WEEK_THRESHOLD = 3;

/** Taxa de reclamações sobre o produto (em cada 100 vendidas) a partir da qual se pinta a âmbar e a vermelho. */
export const RATE_WARN = 5;
export const RATE_BAD = 10;

export const GENERIC_SUEDE = "Casaco de camurça (modelo não identificado)";

export type ComplaintCause = "material" | "fotos" | "tamanho" | "defeito" | "nao_gostou" | "nao_produto" | "sem_motivo";

/** Ordem de apresentação: primeiro o que aponta para o produto. */
export const CAUSES: ComplaintCause[] = ["material", "fotos", "tamanho", "defeito", "nao_gostou", "sem_motivo", "nao_produto"];

export const CAUSE_LABEL: Record<ComplaintCause, string> = {
  material: "Material não é o anunciado",
  fotos: "Diferente das fotos ou da cor",
  tamanho: "Tamanho ou corte",
  defeito: "Mal feito ou com defeito",
  nao_gostou: "Não gostou, sem defeito apontado",
  sem_motivo: "Sem motivo registado",
  nao_produto: "Não é do produto (engano, entrega)",
};

/** Causas que dizem alguma coisa sobre o produto (entram na taxa). */
export const PRODUCT_CAUSES = new Set<ComplaintCause>(["material", "fotos", "tamanho", "defeito", "nao_gostou"]);

/** O passo seguinte sugerido quando esta é a queixa principal. Só texto: nada se envia daqui. */
export const CAUSE_ACTION: Record<ComplaintCause, string> = {
  material: "Corrigir a página do produto com a composição real da etiqueta, ou pedir à Mia outro fornecedor.",
  fotos: "Trocar as fotos por fotos reais da peça que chega ao cliente.",
  tamanho: "Rever a tabela de medidas desta peça e avisar na página se veste pequeno.",
  defeito: "Pedir à Mia controlo de qualidade antes de enviar.",
  nao_gostou: "Sem defeito apontado: acompanhar mais uma semana.",
  sem_motivo: "A rotina não registou o motivo: ver os casos.",
  nao_produto: "As queixas não apontam para o produto.",
};

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

// A primeira regra que acertar ganha: o que não é do produto vem antes, para não confundir
// "dois artigos iguais por engano" com um problema da peça.
const CAUSE_RULES: [ComplaintCause, RegExp][] = [
  [
    "nao_produto",
    /engano|por erro|\berro\b|cancel|nao chegou|nunca foi feita|ainda nao (recebeu|chegou)|entrega|rastreio|aftersell|klarna|pre-?(venda|compra)|recebeu dois artigos iguais|duas .* identicas/,
  ],
  [
    "material",
    /material|camurca|scamosciata|\bpele\b|pelle|sintetic|poliester|plastic|ecopele|acrilic|visc|polar|tecido|\bfin[oa]\b|\bleve\b|enchimento|\bpu\b/,
  ],
  ["tamanho", /tamanho|pequen|serve|vestibilidade|assenta|apertad|larg|curt[oa]|medida|\b\d?x+l\b|crianca/],
  ["defeito", /costura|fecho|cheiro|descola|mal feit|(?<!sem )defeito|botoes|robust|ma copia/],
  // "Não correspondeu às expectativas" é desagrado, não diferença em relação às fotos.
  ["nao_gostou", /expectativ|esperava|desiludid/],
  ["fotos", /foto|imagem|imagens|\bcor\b|anunci|descri|diferente|nao corresponde|nao conforme|outro/],
  ["nao_gostou", /gost|insatisfeit|desagrado|qualidade/],
];

/** De que se queixa o cliente, a partir do motivo escrito pela rotina e do tipo do caso. */
export function complaintCause(reason: string | null | undefined, issueType: string): ComplaintCause {
  const text = norm(reason ?? "").trim();
  if (!text) return issueType === "troca_tamanho" ? "tamanho" : "sem_motivo";
  for (const [cause, re] of CAUSE_RULES) if (re.test(text)) return cause;
  return issueType === "troca_tamanho" ? "tamanho" : "nao_gostou";
}

/** Nome do produto sem variante, quantidade, nº de encomenda nem segundo artigo. */
export function productName(items: string): string {
  const first = (items ?? "").split(",")[0];
  const name = first
    .replace(/\([^)]*\)/g, " ") // variantes e notas entre parênteses
    .split(/;|\.\s/)[0] // notas e segundos artigos separados por ; ou ponto
    .split(/\s\+\s/)[0] // "A + B": fica só o primeiro artigo
    .replace(/^\s*\d+\s*x\s+/i, "") // "2x "
    .replace(/^\s*#\d+\s+/, "") // "#1001 "
    .replace(/\s+x\d+$/i, "") // " x2" no fim
    .replace(/\s+/g, " ")
    .trim();
  if (!name || /^sem (encomenda|produto)/i.test(name)) return "Sem produto";
  // Descrições vagas do casaco de camurça (sem nome de modelo) ficam numa só linha.
  if (/^giacca (in|di) (camoscio|pelle scamosciata)( marrone)?$/i.test(name)) return GENERIC_SUEDE;
  return name;
}

/** Chave para juntar o mesmo produto escrito de formas ligeiramente diferentes. */
export function productKey(name: string): string {
  return norm(name)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Duas chaves são o mesmo produto: iguais, ou uma (com 3 ou mais palavras) é o início da outra. */
export function sameProduct(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.split(" ").length >= 3 && long.startsWith(short + " ");
}

export type ComplaintCaseInput = {
  id: string;
  store: string;
  issueType: string;
  items: string;
  complaintReason: string;
  orderNumber: string;
  status: string;
  ageDays: number;
  openedAt: string;
  images: { id: string; name: string }[];
  /** Compensação já paga ao cliente, em euros (0 se não houve). */
  paidAmount: number;
};

export type ProductSales = { title: string; units: number };

export type ProductSalesData = {
  products: ProductSales[];
  /** Data da encomenda mais antiga lida (as vendas contam a partir daqui). */
  since: string | null;
};

export type ProductComplaintRow = {
  key: string;
  name: string;
  stores: string[];
  total: number;
  week: number;
  /** Reclamações por semana, da mais antiga (há 7 semanas) para a atual. */
  weekly: number[];
  causes: { cause: ComplaintCause; count: number }[];
  /** Queixa principal entre as que apontam para o produto (null se nenhuma). */
  mainCause: ComplaintCause | null;
  productComplaints: number;
  /** Unidades vendidas encontradas nas encomendas (null se o nome não bate com nenhuma venda). */
  sold: number | null;
  /** Reclamações sobre o produto em cada 100 vendidas (null sem vendas). */
  rate: number | null;
  paid: number;
  risk: boolean;
  cases: ComplaintCaseInput[];
  photos: { id: string; name: string; caseId: string }[];
};

export const TREND_WEEKS = 8;

export function buildProductComplaints(cases: ComplaintCaseInput[], sales: ProductSales[]): ProductComplaintRow[] {
  const complaints = cases.filter((c) => COMPLAINT_TYPES.has(c.issueType));
  // Um nome com pelo menos 3 palavras absorve os que começam por ele
  // (ex.: "... Scamosciata Brown L" fica junto de "... Scamosciata").
  const keys = [
    ...new Set(complaints.map((c) => productName(c.items)).filter((n) => n !== GENERIC_SUEDE).map(productKey)),
  ].sort((a, b) => a.length - b.length);
  const canonical = (key: string) =>
    keys.find((k) => k.split(" ").length >= 3 && (key === k || key.startsWith(k + " "))) ?? key;

  type Acc = { name: string; stores: Set<string>; cases: ComplaintCaseInput[] };
  const map = new Map<string, Acc>();
  for (const c of complaints) {
    const name = productName(c.items);
    const key = canonical(productKey(name));
    const acc = map.get(key) ?? { name, stores: new Set<string>(), cases: [] };
    if (name.length < acc.name.length) acc.name = name;
    acc.stores.add(c.store);
    acc.cases.push(c);
    map.set(key, acc);
  }

  const saleKeys = sales.map((s) => ({ key: productKey(s.title), units: s.units }));

  const rows: ProductComplaintRow[] = [];
  for (const [key, acc] of map) {
    const counts = new Map<ComplaintCause, number>();
    const weekly = Array.from({ length: TREND_WEEKS }, () => 0);
    let week = 0;
    let paid = 0;
    for (const c of acc.cases) {
      const cause = complaintCause(c.complaintReason, c.issueType);
      counts.set(cause, (counts.get(cause) ?? 0) + 1);
      if (c.ageDays <= 7) week += 1;
      const w = Math.floor(Math.max(c.ageDays, 0) / 7);
      if (w < TREND_WEEKS) weekly[TREND_WEEKS - 1 - w] += 1;
      paid += c.paidAmount || 0;
    }
    const causes = CAUSES.filter((k) => counts.has(k)).map((k) => ({ cause: k, count: counts.get(k) as number }));
    const productCauses = causes.filter((x) => PRODUCT_CAUSES.has(x.cause));
    const productComplaints = productCauses.reduce((s, x) => s + x.count, 0);
    const mainCause = productCauses.length
      ? [...productCauses].sort((a, b) => b.count - a.count || CAUSES.indexOf(a.cause) - CAUSES.indexOf(b.cause))[0].cause
      : null;
    const generic = acc.name === GENERIC_SUEDE || acc.name === "Sem produto";
    const matched = generic ? [] : saleKeys.filter((s) => sameProduct(s.key, key));
    const sold = matched.length ? matched.reduce((s, x) => s + x.units, 0) : null;
    const rate = sold ? Math.round((productComplaints / sold) * 1000) / 10 : null;
    const sorted = [...acc.cases].sort((a, b) => a.ageDays - b.ageDays);
    rows.push({
      key,
      name: acc.name,
      stores: [...acc.stores],
      total: acc.cases.length,
      week,
      weekly,
      causes,
      mainCause,
      productComplaints,
      sold,
      rate,
      paid: Math.round(paid * 100) / 100,
      risk: week >= RISK_WEEK_THRESHOLD,
      cases: sorted,
      photos: sorted.flatMap((c) => c.images.map((im) => ({ ...im, caseId: c.id }))),
    });
  }
  // Primeiro os de risco, depois os que mais reclamações têm.
  return rows.sort((a, b) => Number(b.risk) - Number(a.risk) || b.total - a.total || b.week - a.week);
}

export function rateTone(rate: number | null): "bad" | "warn" | "ok" | "none" {
  if (rate === null) return "none";
  if (rate >= RATE_BAD) return "bad";
  if (rate >= RATE_WARN) return "warn";
  return "ok";
}
