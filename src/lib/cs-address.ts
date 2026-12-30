/**
 * Casos de morada com erro (ficheiro 09, "Encomenda parada por morada com erro"; ajustes de 19/12/2026).
 * O aviso de morada é nosso (rotina Supply Chain ou Shopify), não um email do cliente.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Entrada da cronologia que regista o aviso de morada enviado por nós. */
export const ADDRESS_NOTICE_RE = /^\s*email de morada com erro enviado/i;

type Entry = { at: string | Date | null | undefined; summary: string };

/** Primeiro aviso de morada enviado e o fim do prazo de 3 dias (contados desse primeiro aviso). */
export function addressNoticeWindow(timeline: Entry[]): { sentAt: Date; deadline: Date } | null {
  let first: number | null = null;
  for (const t of timeline) {
    if (!t.at || !ADDRESS_NOTICE_RE.test(t.summary)) continue;
    const ms = new Date(t.at).getTime();
    if (Number.isFinite(ms) && (first === null || ms < first)) first = ms;
  }
  return first === null ? null : noticeWindow(new Date(first));
}

export function noticeWindow(sentAt: Date): { sentAt: Date; deadline: Date } {
  return { sentAt, deadline: new Date(sentAt.getTime() + 3 * DAY_MS) };
}

type AddressCase = { issueType: string; status: string };

/**
 * Caso de morada que espera o Emanuel. Só quando há uma proposta para aprovar ou o caso foi escalado:
 * à espera do cliente, a alteração e a confirmação ao fim de 3 dias são das rotinas (decisões de 24/11, 15/12 e 17/12/2026).
 */
export function addressNeedsManager(c: AddressCase): boolean {
  return c.issueType === "alteracao_morada" && (c.status === "para_aprovar" || c.status === "escalar");
}

/**
 * A morada só conta como alterada com a prova: a morada tal como ficou na PrimeFlow, gravada por quem a leu.
 * O antigo botão «Morada ajustada» gravava «feito» sem morada nenhuma e fechava o caso sem ninguém a confirmar.
 */
export function addressProven(a: { done?: boolean | null; address?: string | null } | null | undefined): boolean {
  return !!a?.done && !!a.address?.trim();
}
