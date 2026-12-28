/** O que se vê de um toque em «Já está paga» (ou no visto da tabela), enquanto grava e depois. */
export type PaidMark = {
  /** O que se pediu para gravar. */
  target: boolean;
  status: "saving" | "done" | "error";
  /** Sítio onde se tocou: só um toque na lista das vencidas mantém lá a linha para se poder anular. */
  from: "lista" | "tabela";
  /** Estado da linha antes do toque, para o voltar a mostrar se falhar ou se anular. */
  unproven: boolean;
  error?: string;
};

/** A fatura está marcada como paga no ecrã? `saved` é o que os dados dizem. */
export function shownAsPaid(mark: PaidMark | undefined, saved: boolean): boolean {
  if (!mark) return saved;
  if (mark.status === "done") return mark.target;
  // A gravar ou com erro: nada mudou ainda.
  return !mark.target;
}

export const SAVE_FAILED = "Não foi possível gravar. Verifique a ligação e tente outra vez.";

/** Corre uma gravação e devolve sempre um texto quando falha, mesmo sem rede ou com o servidor em erro. */
export async function saveOrError<T extends { error?: string }>(save: () => Promise<T>, failed = SAVE_FAILED): Promise<{ result?: T; error?: string }> {
  try {
    const result = await save();
    return result?.error ? { error: result.error } : { result };
  } catch {
    return { error: failed };
  }
}
