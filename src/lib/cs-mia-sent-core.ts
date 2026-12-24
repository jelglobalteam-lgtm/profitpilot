import { isPlaceholder } from "@/lib/cs-case-groups";

type AskedCase = {
  status: string;
  decision?: string | null;
  decidedAt?: Date | null;
  proposedReply?: string;
  decisionQuestion?: string;
  sendState?: { stage?: string | null; at?: Date | null } | null;
};

/**
 * O envio de um pedido à Mia não tira o caso do sítio quando ainda há uma resposta ao cliente por sair ou por decidir:
 * a tarefa dos envios e o quadro "Para decidir" só veem estes estados (#1001, 22/12/2026: a resposta aprovada ficou presa).
 */
export function keepsStatusWhenMiaAsked(c: AskedCase): boolean {
  if (!["para_aprovar", "reembolso", "escalar"].includes(c.status)) return false;
  if (c.decision === "aprovado" || c.decision === "aprovado_com_edicao") {
    const sent = c.sendState?.stage === "enviado" && (c.sendState.at?.getTime() ?? 0) >= (c.decidedAt?.getTime() ?? 0);
    return !sent;
  }
  if (c.decision) return false;
  const reply = c.proposedReply ?? "";
  return Boolean(c.decisionQuestion?.trim()) || (Boolean(reply.trim()) && !isPlaceholder({ proposedReply: reply }));
}

/** Entrada da cronologia. Sem "proposta" nem "para aprovar": o envio leria isso como uma proposta nova. */
export const miaAskedEntry = (how: string, keeps: boolean) =>
  `Pedido enviado à Mia${how ? ` ${how}` : ""}. ${keeps ? "A resposta ao cliente continua por enviar." : "A aguardar resposta."}`;
