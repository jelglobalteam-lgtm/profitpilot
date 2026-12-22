/** Quem escreveu por último num caso: datas do último email enviado e do último recebido, lidas da cronologia. */

export type ContactEntry = { at: string | null; summary: string; role?: string };

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Entradas da cronologia em que a rotina regista um email enviado ao cliente. */
const SENT_RE =
  /message sent successfully|\bresposta (aprovada )?enviada\b|resposta de cancelamento[^.;]{0,40} enviada\b|enviad[ao] automaticamente|pedido de informa[çc][ãa]o enviado|aviso de variante sem stock enviado/i;
/** Entradas que falam de um envio que não aconteceu ou ainda não aconteceu (retido, bloqueado, "NÃO enviada", "será enviada"). */
const NOT_SENT_RE = /n[ãa]o (foi )?enviad|nunca foi enviad|retid|bloquead|nada enviado|ser[áa] enviad|por enviar/i;

/** A entrada regista um email que seguiu mesmo para o cliente (as notas sobre mensagens da Mia também falam de envios, mas não o são). */
export function isSentEntry(t: ContactEntry): boolean {
  return t.role !== "cliente" && t.role !== "mia" && !/^\s*mia\b/i.test(t.summary) && SENT_RE.test(t.summary) && !NOT_SENT_RE.test(t.summary);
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
const CUSTOMER_RE =
  /^\s*(caso reaberto[.:]?\s*)?(\d+\.?\s*[ºª]?\s*(email|contacto|mensagem)|\d+ emails|email\b(?!\s+movido|\s+de\s+morada\s+com\s+erro\s+enviado)|cliente\b|formul[áa]rio|pr[ée]-venda|novo email|nova mensagem)|^rotina[^:]{0,40}:\s*(o )?cliente (responde|volta a escrever|escreve|reenvia|insiste|envia)/i;

/** A entrada regista um email do cliente (papel "cliente" gravado pela rotina ou, nas antigas, o início do texto). */
export function customerWroteIn(t: ContactEntry): boolean {
  return t.role === "cliente" || (t.role !== "nos" && CUSTOMER_RE.test(t.summary));
}

/**
 * Data do último email recebido do cliente. Usa o campo gravado pela rotina (lastCustomerEmailAt) e, na falta dele,
 * a cronologia: a hora que o texto da entrada cita ("Cliente (30/11 21:12 UTC") quando existe, senão a hora da entrada.
 */
export function lastCustomerAt(timeline: ContactEntry[], stored: Date | null | undefined, openedAt: Date, now: number): number {
  let best = new Date(openedAt).getTime();
  if (stored) best = Math.max(best, new Date(stored).getTime());
  for (const t of timeline) {
    if (!t.at || !customerWroteIn(t)) continue;
    const at = new Date(t.at);
    let ms = at.getTime();
    const m = t.summary.slice(0, 80).match(/\b(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (m) {
      const cited = Date.UTC(at.getUTCFullYear(), Number(m[2]) - 1, Number(m[1]), m[3] ? Number(m[3]) : 12, m[4] ? Number(m[4]) : 0);
      if (cited <= ms + HOUR_MS * 3 && ms - cited <= 4 * DAY_MS) ms = cited;
    }
    if (ms > best) best = ms;
  }
  return Math.min(best, now);
}

