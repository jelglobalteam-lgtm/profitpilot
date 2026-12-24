/** Tamanho máximo de uma mensagem enviada pela ponte. À parte de whatsapp-outbox-core.ts, que usa node:crypto e não entra no navegador. */
export const OUTBOX_MAX_CHARS = 3000;

/**
 * Mensagens à Mia escritas e confirmadas pelo servidor: juntar partes, que sai sem o sim, e lista diária (DAILY_LIST_AUTO).
 * Não aceitam texto de fora nem custos, não entram na mensagem única e têm a sua própria regra contra repetições (mia-daily-list.ts).
 */
export const isServerWritten = (kind: string | null | undefined) => kind === "envio_junto" || kind === "lista_diaria";

/** Marca das mensagens da fila que seguiram dentro da mensagem única `id` (voltam à lista se essa for cancelada). */
export const joinedInto = (id: string) => `Junta na mensagem ${id}`;
export const isJoined = (o: { status: string; error?: string | null }) => o.status === "cancelada" && /^Junta na mensagem [0-9a-f]{24}$/.test(o.error ?? "");
