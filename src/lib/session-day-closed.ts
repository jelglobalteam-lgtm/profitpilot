import { addDaysToDateKey, dateKeyInTimezone, normalizeStoreTimezone } from "@/lib/store-timezone";

/**
 * Dias para trás que se voltam a pedir à Shopify em cada atualização, além de hoje.
 * São 3 porque a atualização automática corre uma vez por dia, à 1:00: assim cada dia
 * ainda se pede três vezes depois de acabar, já com os números finais da Shopify.
 */
export const SESSION_REFRESH_DAYS = 3;

/**
 * Um dia de sessões só fica fechado (e deixa de se pedir à Shopify) três dias depois.
 * Antes, ficava fechado à meia-noite: o valor guardado era o da última atualização desse dia,
 * muitas vezes a da madrugada, com poucas sessões, e nunca mais se corrigia.
 */
export function sessionDayIsClosed(dateKey: string, timeZone?: string | null, now = new Date()): boolean {
  const tz = normalizeStoreTimezone(timeZone);
  const todayKey = dateKeyInTimezone(now, tz);
  return dateKey < addDaysToDateKey(todayKey, -SESSION_REFRESH_DAYS, tz);
}
