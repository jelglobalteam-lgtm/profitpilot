import { shiftDay } from "@/lib/agency/rules-core";

/** Uma entrega: a coleção, as imagens e os textos com que se faz uma campanha Demand Gen. */
export const DELIVERY = { images: 20, imageBytes: 5 * 1024 * 1024, headlines: 5, headline: 30, descriptions: 5, description: 90, businessName: 25 } as const;

/** Códigos do Google (Geo Targets e Language Codes). */
export const COUNTRIES = {
  IT: { name: "Itália", geo: 2380, languages: [1004] },
  PT: { name: "Portugal", geo: 2620, languages: [1014] },
  ES: { name: "Espanha", geo: 2724, languages: [1003] },
  FR: { name: "França", geo: 2250, languages: [1002] },
  DE: { name: "Alemanha", geo: 2276, languages: [1001] },
  AT: { name: "Áustria", geo: 2040, languages: [1001] },
  NL: { name: "Países Baixos", geo: 2528, languages: [1010] },
  BE: { name: "Bélgica", geo: 2056, languages: [1010, 1002] },
  GB: { name: "Reino Unido", geo: 2826, languages: [1000] },
  IE: { name: "Irlanda", geo: 2372, languages: [1000] },
} as const;
export type CountryCode = keyof typeof COUNTRIES;
export const isCountry = (v: string): v is CountryCode => v in COUNTRIES;

export type ImageSlot = "marketingImages" | "squareMarketingImages" | "portraitMarketingImages" | "tallPortraitMarketingImages";
const SLOTS: { slot: ImageSlot; ratio: number; w: number; h: number; label: string }[] = [
  { slot: "marketingImages", ratio: 1.91, w: 600, h: 314, label: "1,91:1" },
  { slot: "squareMarketingImages", ratio: 1, w: 300, h: 300, label: "1:1" },
  { slot: "portraitMarketingImages", ratio: 4 / 5, w: 480, h: 600, label: "4:5" },
  { slot: "tallPortraitMarketingImages", ratio: 9 / 16, w: 600, h: 1067, label: "9:16" },
];
export const IMAGE_FORMATS = SLOTS.map((s) => s.label).join(", ").replace(/, ([^,]*)$/, " ou $1");

/** Onde cabe a imagem no anúncio, com a margem de 1% que o Google aceita. null = o Google recusa-a. */
export function imageSlot(width: number, height: number): ImageSlot | null {
  if (!(width > 0 && height > 0)) return null;
  const s = SLOTS.find((x) => Math.abs(width / height / x.ratio - 1) <= 0.01);
  return s && width >= s.w && height >= s.h ? s.slot : null;
}

export type DeliveryImage = { id: string; name: string; width: number; height: number; contentType: string };
export type DeliveryInput = {
  name: string;
  url: string;
  countries: string[];
  headlines: string[];
  descriptions: string[];
  images: DeliveryImage[];
};
export type LaunchSettings = { businessName: string; logoUrl: string; hosts: string[] };

const host = (u: string) => {
  try {
    const x = new URL(u);
    return x.protocol === "https:" && !x.username && !x.password ? x.hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};
export const cleanHost = (v: string) => host(/^https?:\/\//.test(v) ? v.replace(/^http:/, "https:") : `https://${v}`);

/** O servidor vai buscar o logótipo: só a endereços da loja ou da Shopify. */
export function logoAllowed(url: string, hosts: string[]): boolean {
  const h = host(url);
  return Boolean(h && [...hosts.map(cleanHost), "cdn.shopify.com"].includes(h));
}

const texts = (list: string[], label: string, max: number, limit: number): string[] => {
  const t = list.map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  if (!t.length) out.push(`Falta pelo menos um ${label}.`);
  if (t.length > max) out.push(`No máximo ${max} em cada anúncio (${label}).`);
  const long = t.filter((s) => s.length > limit).length;
  if (long) out.push(`${long === 1 ? `Um ${label} passa` : `${long} textos (${label}) passam`} os ${limit} caracteres.`);
  if (new Set(t.map((s) => s.toLowerCase())).size !== t.length) out.push(`Há um ${label} repetido.`);
  return out;
};

/** O que falta para o Google aceitar a entrega. Vazio = pronta. */
export function deliveryProblems(d: DeliveryInput, s: LaunchSettings): string[] {
  const out: string[] = [];
  if (!d.name.trim()) out.push("Falta o nome.");
  const h = host(d.url);
  if (!h) out.push("O endereço da coleção tem de começar por https://.");
  else if (!s.hosts.map(cleanHost).includes(h)) out.push("O endereço da coleção não é desta loja.");
  if (!d.countries.length) out.push("Falta o país.");
  else if (!d.countries.every(isCountry)) out.push("Há um país que a app não conhece.");
  if (!d.images.length) out.push("Faltam as imagens. Escolha-as na Montagem.");
  if (d.images.length > DELIVERY.images) out.push(`No máximo ${DELIVERY.images} imagens por coleção.`);
  const webp = d.images.filter((i) => !/^image\/(jpeg|png|gif)$/.test(i.contentType)).length;
  if (webp) out.push(`${webp === 1 ? "Uma imagem não é" : `${webp} imagens não são`} JPG nem PNG: o Google não aceita.`);
  const slots = d.images.map((i) => imageSlot(i.width, i.height));
  const bad = slots.filter((x) => !x).length;
  if (bad) out.push(`${bad === 1 ? "Uma imagem não tem" : `${bad} imagens não têm`} uma medida que o Google aceite (${IMAGE_FORMATS}).`);
  if (d.images.length && !slots.some((x) => x === "marketingImages" || x === "squareMarketingImages")) out.push("Falta pelo menos uma imagem 1:1 ou 1,91:1.");
  out.push(...texts(d.headlines, "título", DELIVERY.headlines, DELIVERY.headline));
  out.push(...texts(d.descriptions, "texto", DELIVERY.descriptions, DELIVERY.description));
  if (!s.businessName.trim()) out.push("Falta o nome da marca, nas definições da loja.");
  else if (s.businessName.trim().length > DELIVERY.businessName) out.push(`O nome da marca passa os ${DELIVERY.businessName} caracteres.`);
  if (!s.logoUrl.trim()) out.push("Falta o logótipo, nas definições da loja.");
  else if (!logoAllowed(s.logoUrl, s.hosts)) out.push("O logótipo tem de estar nos Ficheiros da loja (cdn.shopify.com).");
  return out;
}

/** Publica-se na passagem da manhã: o primeiro dia possível é amanhã. */
export const earliestPublish = (today: string) => shiftDay(today, 1);

/** O código no fim é único: serve para reencontrar a campanha no Google se a resposta se perder. */
export const campaignName = (delivery: { id: string; name: string }) => `${delivery.name.trim().slice(0, 100)} [PP-${delivery.id.slice(-8)}]`;
