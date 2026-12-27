/**
 * O que mudou quando a resposta é editada antes de aprovar, e o texto que foi rejeitado.
 * Sem isto só ficava registado que houve edição: a proposta era substituída e ninguém aprendia com a correção.
 */

/** Aviso à frente da tradução quando ela já não corresponde ao texto aprovado. */
export const STALE_PT = "Atenção: tradução do texto antes da edição. O que segue para o cliente é o texto na língua dele.";

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Frases do texto, sem partir abreviaturas ("Sig. Rossi"), números ("8.50") nem ligações. */
function sentences(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[^\s.]{4,}[.!?…]["»”)]?)\s+(?=["«“(¿¡]?\p{Lu})/u))
    .map(norm)
    .filter(Boolean);
}

/** Frases que saíram e frases que entraram. Mudar só espaços ou quebras de linha não conta. */
export function replyChange(before: string, after: string): { removed: string[]; added: string[] } {
  const a = sentences(before);
  const b = sentences(after);
  const minus = (from: string[], other: string[]) => {
    const left = [...other];
    return from.filter((s) => {
      const i = left.indexOf(s);
      if (i === -1) return true;
      left.splice(i, 1);
      return false;
    });
  };
  return { removed: minus(a, b), added: minus(b, a) };
}

export type ReplyRecord = {
  replyBefore: string;
  replyPtBefore: string;
  replyAfter: string;
  removed: string[];
  added: string[];
};

/** O que o evento da decisão guarda. Só nas edições e nas rejeições: numa aprovação simples, o texto é o do caso. */
export function replyRecord(
  decision: string,
  before: string,
  ptBefore: string,
  editedReply: string | undefined,
): ReplyRecord | null {
  if (decision === "rejeitado") {
    return before.trim() ? { replyBefore: before, replyPtBefore: ptBefore, replyAfter: "", removed: [], added: [] } : null;
  }
  if (decision !== "aprovado_com_edicao" || !editedReply) return null;
  return { replyBefore: before, replyPtBefore: ptBefore, replyAfter: editedReply, ...replyChange(before, editedReply) };
}

/** Tradução com o aviso, uma só vez. Sem tradução, ou se o texto não mudou, fica como está. */
export function ptAfterEdit(pt: string, before: string, after: string): string {
  if (!pt.trim() || pt.startsWith(STALE_PT)) return pt;
  const { removed, added } = replyChange(before, after);
  return removed.length || added.length ? `${STALE_PT}\n\n${pt}` : pt;
}
