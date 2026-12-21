/**
 * Regras dos anexos da nossa resposta a um caso (TAR-15). Puras, para testar
 * sem base de dados: a rota /api/cs-cases/[id]/attachments só as aplica.
 */

/** Limite por ficheiro: o pedido ao servidor não pode passar de ~4,5 MB. */
export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
/** Limite da soma dos anexos de um caso, para o email não ser recusado. */
export const MAX_ATTACHMENTS_TOTAL_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_CASE = 5;

export const ATTACHMENT_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

/** Estados em que a resposta ainda está por aprovar: só aí se mexe nos anexos. */
const OPEN_STATUSES = new Set(["para_aprovar", "reembolso", "escalar"]);

export type AttachmentCaseState = {
  status: string;
  decision?: string | null;
  decidedAt?: Date | string | null;
  sendState?: { stage?: string | null; at?: Date | string | null } | null;
  attachments: { size?: number | null }[];
};

const time = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() : 0);

/** Aprovada e ainda por enviar (o envio grava sendState «enviado» depois de decidedAt). */
function approvedNotSent(c: AttachmentCaseState): boolean {
  if (c.decision !== "aprovado" && c.decision !== "aprovado_com_edicao") return false;
  return !(c.sendState?.stage === "enviado" && time(c.sendState.at) >= time(c.decidedAt));
}

/** Motivo para não deixar mexer nos anexos deste caso, ou null. */
export function attachmentsLocked(c: AttachmentCaseState): string | null {
  if (c.sendState?.stage === "a_enviar") {
    return "A resposta deste caso está a sair: os anexos já não mudam.";
  }
  if (approvedNotSent(c)) {
    return "A resposta já está aprovada: reverta a decisão para mudar os anexos.";
  }
  if (!OPEN_STATUSES.has(c.status)) {
    return "Só se juntam anexos a uma resposta por aprovar. Reverta a decisão primeiro.";
  }
  return null;
}

/** Valida um ficheiro novo para o caso; devolve o motivo da recusa ou null. */
export function attachmentRejection(
  c: AttachmentCaseState,
  file: { type: string; size: number; name: string },
): string | null {
  const locked = attachmentsLocked(c);
  if (locked) return locked;
  if (!ATTACHMENT_TYPES[file.type]) return "Só imagens JPG, PNG, WEBP ou PDF.";
  if (file.size <= 0) return "O ficheiro está vazio.";
  if (file.size > MAX_ATTACHMENT_BYTES) return "O ficheiro tem mais de 4 MB.";
  if (c.attachments.length >= MAX_ATTACHMENTS_PER_CASE) {
    return `No máximo ${MAX_ATTACHMENTS_PER_CASE} anexos por resposta.`;
  }
  const total = c.attachments.reduce((s, a) => s + (a.size ?? 0), 0) + file.size;
  if (total > MAX_ATTACHMENTS_TOTAL_BYTES) return "Os anexos juntos passam de 10 MB.";
  return null;
}

/** Nome seguro para o anexo, com a extensão certa para o tipo. */
export function attachmentName(name: string, type: string): string {
  const ext = ATTACHMENT_TYPES[type] ?? "bin";
  const base = (name || "anexo")
    .replace(/\.[^.]*$/, "")
    .normalize("NFKD")
    .replace(/[^\w\- ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80);
  return `${base || "anexo"}.${ext}`;
}
