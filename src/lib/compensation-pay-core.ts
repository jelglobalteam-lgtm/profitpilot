import { approvalCheck, type ApprovalCheck } from "@/lib/cs-compensation";
import type { CsStoreKey } from "@/lib/cs-types";

/** Depois deste tempo já se pode ler o Shopify para saber como acabou uma devolução interrompida. */
export const SETTLE_MS = 10 * 60_000;

export type PayInput = {
  comp: { kind: string; percent: number; amount: number; baseAmount: number | null; status: string; startedAt: Date | null };
  /** O que está gravado é o que o Emanuel confirmou na app (approval-seal.ts). */
  sealed: boolean;
  store: CsStoreKey;
  role: string;
  negotiated: boolean;
  seenAmount: string;
  seenKey: string;
  now: Date;
};

export type PayStep =
  | { step: "erro"; error: string }
  /** Uma tentativa anterior ficou a meio: ler o Shopify e registar o que aconteceu. Nada se paga. */
  | { step: "conferir" }
  /** Já confirmada por ele e por fazer: segue com a mesma confirmação, para o Shopify reconhecer um pedido repetido. */
  | { step: "fazer" }
  | { step: "confirmar"; check: Extract<ApprovalCheck, { error: null }> };

/** O que faz o botão «Devolver X € agora» neste momento. Só ele confirma uma compensação. */
export function payStep(i: PayInput): PayStep {
  const { comp } = i;
  if (i.role !== "owner") return { step: "erro", error: "Só o Emanuel (proprietário) pode devolver dinheiro." };
  if (comp.status === "executada") return { step: "erro", error: "Já foi feita. Nada foi repetido." };
  if (comp.status === "em_execucao") {
    if (comp.startedAt && i.now.getTime() - comp.startedAt.getTime() < SETTLE_MS) {
      return { step: "erro", error: "Já está a ser feita. Espere 10 minutos e carregue em «Ver se ficou feita»." };
    }
    return { step: "conferir" };
  }
  const check = approvalCheck({
    comp,
    store: i.store,
    confirmed: true,
    negotiated: i.negotiated,
    role: i.role,
    seenAmount: i.seenAmount,
    seenKey: i.seenKey,
  });
  if (check.error !== null) return { step: "erro", error: check.error };
  return comp.status === "confirmada" && i.sealed ? { step: "fazer" } : { step: "confirmar", check };
}

/** Filtro da confirmação: se alguém mudar a compensação entre a leitura e a gravação, nada fica confirmado. */
export function payFilter<K extends string, S extends string>(comp: { kind: K; percent: number; amount: number; baseAmount: number | null; status: S }) {
  return {
    "compensation.status": comp.status,
    "compensation.amount": comp.amount,
    "compensation.kind": comp.kind,
    "compensation.percent": comp.percent,
    "compensation.baseAmount": comp.baseAmount,
  };
}

