/**
 * Estado de uma montagem, em dois trilhos independentes:
 * - criativos: em seleção até serem marcados como OK (prontos a carregar);
 * - produtos: opcionais. Sem links de origem é «só criativos» e nada vai para a loja.
 *   Com links, ficam prontos quando a loja principal e todas as outras lojas estão aplicadas.
 */
export type BuildStatus = "progress" | "done" | "published";

export type BuildStatusInput = {
  sourceCount: number;
  planCount: number;
  applied: boolean;
  targets: Array<{ status: string }>;
  creativesOk: boolean;
  /** Marcada à mão depois de publicar os anúncios. */
  published?: boolean;
};

/** Sem links nem produtos: a montagem só trata dos criativos. */
export function isCreativesOnly(b: Pick<BuildStatusInput, "sourceCount" | "planCount">): boolean {
  return b.sourceCount === 0 && b.planCount === 0;
}

export function productsDone(b: BuildStatusInput): boolean {
  if (isCreativesOnly(b)) return true;
  return b.applied && b.targets.every((t) => t.status === "applied");
}

export function buildStatus(b: BuildStatusInput): BuildStatus {
  if (b.published) return "published";
  return b.creativesOk && productsDone(b) ? "done" : "progress";
}

export const STATUS_LABEL: Record<BuildStatus, string> = {
  progress: "Em curso",
  done: "Pronta",
  published: "Publicada",
};

/** Cor do ponto de estado. */
export const STATUS_DOT: Record<BuildStatus, string> = {
  progress: "bg-warning",
  done: "bg-positive",
  published: "bg-accent",
};
