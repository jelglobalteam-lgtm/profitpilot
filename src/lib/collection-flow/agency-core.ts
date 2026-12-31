import { COUNTRIES, DELIVERY, deliveryProblems, type DeliveryImage } from "@/lib/agency/launch-core";

/** Regras do pacote para a agência (sem servidor, para testar). */

export const LINK_DAYS = 30;
export const WARN_HOURS = 24;
/** Onde entra a ligação privada. Na fila fica só isto: a ligação verdadeira é posta no momento de enviar. */
export const LINK_MARK = "[private link]";

const EN: Record<keyof typeof COUNTRIES, string> = { IT: "Italy", PT: "Portugal", ES: "Spain", FR: "France", DE: "Germany", AT: "Austria", NL: "Netherlands", BE: "Belgium", GB: "United Kingdom", IE: "Ireland" };
export const countryEn = (c: string) => EN[c as keyof typeof COUNTRIES] ?? c;

export type PackageInput = { title: string; url: string; countries: string[]; headlines: string[]; descriptions: string[]; images: DeliveryImage[] };

/** O que falta para o pacote poder seguir. A marca e o logótipo são da conta de anúncios da agência, por isso não contam. */
export function packageProblems(p: PackageInput): string[] {
  let host = "";
  try {
    host = new URL(p.url).hostname;
  } catch {
    // Fica vazio, e as regras dizem que o endereço está errado.
  }
  return deliveryProblems({ ...p, name: p.title }, { businessName: "-", logoUrl: "https://cdn.shopify.com/-", hosts: [host] });
}

const clean = (list: unknown, max: number) => (Array.isArray(list) ? list : []).map((s) => String(s ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, max + 1);
/** Um a mais do que o máximo fica, para as regras se queixarem em vez de o texto desaparecer. */
export const cleanTexts = (headlines: unknown, descriptions: unknown) => ({ headlines: clean(headlines, DELIVERY.headlines), descriptions: clean(descriptions, DELIVERY.descriptions) });

/** Só os títulos e os textos, para a proposta do assistente. */
export function textProblems(t: { headlines: string[]; descriptions: string[] }): string[] {
  return packageProblems({ title: "-", url: "https://x.example/", countries: ["IT"], images: [{ id: "", name: "", width: 1000, height: 1000, contentType: "image/jpeg" }], headlines: t.headlines, descriptions: t.descriptions });
}

/** A mensagem para o grupo. Só isto pode sair para lá. */
export function packageMessage(p: { title: string; countries: string[] }): string {
  return [`New collection ready to launch: ${p.title.replace(/\s+/g, " ").trim()}`, `Market: ${p.countries.map(countryEn).join(", ")}`, "", `Images, texts and landing page: ${LINK_MARK}`, "", "Please press \"Received\" on that page once you have it, and \"Campaign live\" when it is running."].join("\n");
}
export const withLink = (text: string, link: string) => text.replace(LINK_MARK, () => link);

export type LinkRow = { active: boolean; expiresAt: Date };
export const linkOpen = (p: LinkRow | null | undefined, now: Date): boolean => Boolean(p?.active && p.expiresAt > now);

/** A mensagem saiu há mais de 24 horas e ninguém carregou em «Received». Avisa uma vez. */
export function needsWarning(p: { active: boolean; receivedAt: Date | null; warnedAt: Date | null }, sentAt: Date | null, now: Date): boolean {
  return Boolean(p.active && !p.receivedAt && !p.warnedAt && sentAt && now.getTime() - sentAt.getTime() >= WARN_HOURS * 3_600_000);
}
