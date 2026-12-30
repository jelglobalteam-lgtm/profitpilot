import type { CsCaseView, CsStatus } from "@/lib/cs-types";

/**
 * A cronologia e o texto dos emails são a maior parte do peso do Atendimento e só se veem com o caso aberto. Nestes estados nada se decide,
 * por isso a lista vem sem isso. Os casos por aprovar, escalados e de reembolso, e os que têm uma pergunta, vêm inteiros.
 */
const LITE_STATUSES: CsStatus[] = ["a_aguardar_cliente", "a_aguardar_fornecedor", "respondido", "resolvido"];

/** Para a base de dados: os casos que vêm sem o texto (o contrário é `$nor`). */
export const LITE_FILTER = { status: { $in: LITE_STATUSES }, decisionQuestion: { $not: /\S/ } };
export const isLite = (c: { status?: string | null; decisionQuestion?: unknown }): boolean =>
  (LITE_STATUSES as string[]).includes(c.status ?? "") && !(typeof c.decisionQuestion === "string" && /\S/.test(c.decisionQuestion));

/** Textos que ficam na base de dados, além da cronologia. */
export const LITE_LEAVES_OUT = ["lastCustomerEmailOriginal", "lastCustomerEmailPt", "proposedReply", "proposedReplyPt"];

/** Casos por resposta, ao ler o texto de todos. */
export const TEXTS_PER_PAGE = 120;

/** O que falta num caso leve: a cronologia com os emails, o último email do cliente, que sai dela, e a resposta. */
export type CaseText = Pick<
  CsCaseView,
  "id" | "updatedAt" | "timeline" | "lastCustomerEmailOriginal" | "lastCustomerEmailPt" | "lastCustomerEmailNewerSummary" | "lastCustomerEmailAt" | "proposedReply" | "proposedReplyPt"
>;

export function caseTextOf(c: CsCaseView): CaseText {
  const { id, updatedAt, timeline, lastCustomerEmailOriginal, lastCustomerEmailPt, lastCustomerEmailNewerSummary, lastCustomerEmailAt, proposedReply, proposedReplyPt } = c;
  return { id, updatedAt, timeline, lastCustomerEmailOriginal, lastCustomerEmailPt, lastCustomerEmailNewerSummary, lastCustomerEmailAt, proposedReply, proposedReplyPt };
}

/** O texto já lido ainda é deste caso, ou o caso mudou depois? Algumas notas entram na cronologia sem mudar o updatedAt: conta também o número de entradas. */
export const textIsCurrent = (c: CsCaseView, t: CaseText | undefined): t is CaseText => !!t && t.updatedAt >= c.updatedAt && t.timeline.length >= c.timelineCount;

/** Junta o texto a um caso leve. Sem texto, ou com um mais antigo do que o caso, fica como estava. */
export function withText(c: CsCaseView, t: CaseText | undefined): CsCaseView {
  if (!c.lite || !textIsCurrent(c, t)) return c;
  return { ...c, ...t, timelineCount: t.timeline.length, updatedAt: c.updatedAt, lite: false };
}
