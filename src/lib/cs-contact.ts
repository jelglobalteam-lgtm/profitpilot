/** Quem escreveu por último num caso: datas do último email enviado e do último recebido, lidas da cronologia. */

export type ContactEntry = { at: string | null; summary: string; role?: string };

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Entradas da cronologia em que a rotina regista um email enviado ao cliente. */
export const SENT_RE =
  /message sent successfully|\bresposta (aprovada )?enviada\b|resposta de cancelamento[^.;]{0,40} enviada\b|enviad[ao] automaticamente|pedido de informa[çc][ãa]o enviado|aviso de variante sem stock enviado/i;
/** Entradas que falam de um envio que não aconteceu ou ainda não aconteceu (retido, bloqueado, "NÃO enviada", "será enviada"). */
export const NOT_SENT_RE = /n[ãa]o (foi )?enviad|nunca foi enviad|retid|bloquead|nada enviado|ser[áa] enviad|por enviar/i;

export const MIA_NOTE_RE = /^\s*mia\b/i;

/** A entrada regista um email que seguiu mesmo para o cliente (as notas sobre mensagens da Mia também falam de envios, mas não o são). */
export function isSentEntry(t: ContactEntry): boolean {
  return t.role !== "cliente" && t.role !== "mia" && !MIA_NOTE_RE.test(t.summary) && SENT_RE.test(t.summary) && !NOT_SENT_RE.test(t.summary);
}

/** Data do último email enviado ao cliente, segundo a cronologia (nunca no futuro: a rotina às vezes adianta a hora). */
export function lastSentAt(timeline: ContactEntry[], now: number): number | null {
  let best: number | null = null;
  for (const t of timeline) {
    if (!t.at || !isSentEntry(t)) continue;
    const ms = new Date(t.at).getTime();
    if (best === null || ms > best) best = ms;
  }
  return best === null ? null : Math.min(best, now);
}

/** Entradas da cronologia que registam um email (ou formulário) recebido do cliente. */
export const CUSTOMER_RE =
  /^\s*(caso reaberto[.:]?\s*)?(\d+\.?\s*[ºª]?\s*(email|contacto|mensagem)|\d+ emails|email\b(?!\s+movido|\s+de\s+morada\s+com\s+erro\s+enviado)|cliente\b|formul[áa]rio|pr[ée]-venda|novo email|nova mensagem)|^rotina[^:]{0,40}:\s*(o )?cliente (responde|volta a escrever|escreve|reenvia|insiste|envia)/i;

/** A entrada regista um email do cliente (papel "cliente" gravado pela rotina ou, nas antigas, o início do texto). */
export function customerWroteIn(t: ContactEntry): boolean {
  return t.role === "cliente" || (t.role !== "nos" && CUSTOMER_RE.test(t.summary));
}

/** A hora que o texto cita: "Cliente (30/11 21:12 UTC"). Só no início, e só se não fugir da hora da entrada. */
export const CITED_DATE_RE = /\b(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/;
export const CITED_DATE_WITHIN = 80;
export const CITED_MAX_AFTER_MS = 3 * HOUR_MS;
export const CITED_MAX_BEFORE_MS = 4 * DAY_MS;

/** Data do último email do cliente registado na cronologia (null se não há nenhum com data). */
export function lastWrittenAt(timeline: ContactEntry[]): number | null {
  let best: number | null = null;
  for (const t of timeline) {
    if (!t.at || !customerWroteIn(t)) continue;
    const at = new Date(t.at);
    let ms = at.getTime();
    const m = t.summary.slice(0, CITED_DATE_WITHIN).match(CITED_DATE_RE);
    if (m) {
      const cited = Date.UTC(at.getUTCFullYear(), Number(m[2]) - 1, Number(m[1]), m[3] ? Number(m[3]) : 12, m[4] ? Number(m[4]) : 0);
      if (cited - ms <= CITED_MAX_AFTER_MS && ms - cited <= CITED_MAX_BEFORE_MS) ms = cited;
    }
    if (best === null || ms > best) best = ms;
  }
  return best;
}

/**
 * Data do último email recebido do cliente. Usa o campo gravado pela rotina (lastCustomerEmailAt) e, na falta dele,
 * a cronologia: a hora que o texto da entrada cita ("Cliente (30/11 21:12 UTC") quando existe, senão a hora da entrada.
 */
export function lastCustomerAt(timeline: ContactEntry[], stored: Date | null | undefined, openedAt: Date, now: number): number {
  return latestCustomerAt(lastWrittenAt(timeline), stored, openedAt, now);
}

/** O mesmo, com a data da cronologia já apurada. */
export function latestCustomerAt(written: number | null, stored: Date | null | undefined, openedAt: Date, now: number): number {
  return Math.min(Math.max(new Date(openedAt).getTime(), stored ? new Date(stored).getTime() : -Infinity, written ?? -Infinity), now);
}
