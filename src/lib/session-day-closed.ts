import { addDaysToDateKey, dateKeyInTimezone, normalizeStoreTimezone } from "@/lib/store-timezone";

/** Dias para trás que se voltam a pedir à Shopify em cada atualização, além de hoje. */
export const SESSION_REFRESH_DAYS = 2;

/**
 * Um dia de sessões só fica fechado (e deixa de se pedir à Shopify) dois dias depois.
 * Antes, ficava fechado à meia-noite: o valor guardado era o da última atualização desse dia,
 * muitas vezes a da madrugada, com poucas sessões, e nunca mais se corrigia.
 */
export function sessionDayIsClosed(dateKey: string, timeZone?: string | null, now = new Date()): boolean {
  const tz = normalizeStoreTimezone(timeZone);
  const todayKey = dateKeyInTimezone(now, tz);
  return dateKey < addDaysToDateKey(todayKey, -SESSION_REFRESH_DAYS, tz);
}
