import { MAX_PIECES, MIN_PIECES } from "@/lib/collection-flow/creative-core";

/** Faturação mínima de um concorrente novo, por mês, em euros. */
export const MIN_REVENUE = 100_000;
/** Os dados de um concorrente reutilizam-se durante este tempo, para poupar consultas no Winning Hunter. */
export const DATA_DAYS = 14;

export function bestSellerProblem(items: { link: string; kind: string | null; brand: boolean }[]): string | null {
  if (items.length < MIN_PIECES || items.length > MAX_PIECES) return `Escolha ${MIN_PIECES} a ${MAX_PIECES} peças.`;
  if (items.some((i) => i.kind !== "product")) return "Todas as ligações têm de ser de produtos.";
  if (items.some((i) => i.brand)) return "Uma das peças tem marca ou desenho próprio da loja. Tire-a da escolha.";
  return null;
}

export const isFresh = (at: Date | null | undefined, now: Date) => Boolean(at && now.getTime() - at.getTime() < DATA_DAYS * 86_400_000);
