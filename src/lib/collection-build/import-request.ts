/**
 * Pedidos de importação vindos do WhatsApp (grupo «Chefe JEL»): links na
 * mensagem e etiqueta. Sem servidor, para testar.
 */

import { parseSourceLink, sourceLinkUrl } from "@/lib/collection-build/source-links";

/** Grupo onde um link de coleção é um pedido de importação. */
export const IMPORT_GROUP_NAME = "Chefe JEL";

/** Links de lojas (coleções ou produtos) numa mensagem, sem repetidos. */
export function linksInText(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    const link = parseSourceLink(raw);
    if (!link) continue;
    const key = sourceLinkUrl(link);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
  }
  return out;
}

const bare = (h: string) => h.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");

/** Separa os links de lojas nossas (não se importam) dos de concorrentes. */
export function splitOwnLinks(urls: string[], ownHosts: string[]): { sources: string[]; own: string[] } {
  const own = new Set(ownHosts.filter(Boolean).map(bare));
  const sources: string[] = [];
  const mine: string[] = [];
  for (const u of urls) {
    const link = parseSourceLink(u);
    if (link && own.has(bare(link.domain))) mine.push(u);
    else sources.push(u);
  }
  return { sources, own: mine };
}

/** Etiqueta escrita na mensagem (ex.: «AC063», «ZJ002»), se houver. */
export function tagInText(text: string): string | null {
  const withoutLinks = text.replace(/https?:\/\/\S+/gi, " ");
  const m = /\b([A-Z]{2}\d{3}(?:_\d+)?)\b/.exec(withoutLinks);
  return m ? m[1] : null;
}

/** Próxima etiqueta com o prefixo dado (ex.: AC062 → AC063). Só conta 3 dígitos. */
export function nextTag(existing: string[], prefix = "AC"): string {
  const re = new RegExp(`^${prefix}(\\d{3})(?:_\\d+)?$`, "i");
  let max = 0;
  for (const t of existing) {
    const m = re.exec(t.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}
