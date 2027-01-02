/** Em que ponto está a coleção de uma sugestão já aprovada (sem base de dados, para se poder testar). */
export type BuildFacts = {
  kind: string; approvalFlow: boolean; published: boolean; publishing: boolean; creativesOk: boolean; imported: boolean; running: boolean; waitingCopy: number; drafts: number;
};

export function approvedState(b: BuildFacts | null): { label: string; creativesProblem: string | null; importProblem: string | null } {
  if (!b) return { label: "A coleção já não está na Montagem", creativesProblem: "A coleção foi apagada da Montagem.", importProblem: "A coleção foi apagada da Montagem." };
  const closed = b.published || b.publishing;
  const label = b.published ? "Publicada" : b.publishing ? "A publicar" : b.running ? "A criar os rascunhos" : b.imported ? "Rascunhos prontos" : b.waitingCopy ? `Faltam os textos de ${b.waitingCopy} ${b.waitingCopy === 1 ? "produto" : "produtos"}` : b.drafts ? "Rascunhos a meio" : b.kind === "page" ? "Na Montagem" : "Por importar";
  return {
    label: b.approvalFlow ? label : b.published ? label : "Passou para o processo à mão",
    creativesProblem: closed ? "A coleção já foi publicada." : b.creativesOk ? "Os criativos já estão marcados como OK. Reabra-os na Montagem." : null,
    importProblem: closed ? "A coleção já foi publicada." : !b.approvalFlow ? "Esta coleção está no processo à mão: importe na Montagem." : b.kind === "page" ? "A ligação é de uma página. Só se importam coleções e produtos." : b.running ? "Os rascunhos já estão a ser criados." : b.imported ? "Os rascunhos já estão criados." : null,
  };
}
