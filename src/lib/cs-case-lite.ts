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

/** Casos por leitura, dos mais recentes para trás. */
export const MAX_CASES = 500;
const DAY_MS = 86_400_000;
/** Há quantos dias mudou um caso resolvido para vir à parte, depois de a página abrir. */
const OLDER_DAYS = 2;
/**
 * Resolvidos há mais de dois dias: são metade da lista e só se veem no filtro «Resolvidos», na procura e nas contas por produto.
 * Um que tenha qualquer coisa escrita na pergunta, mesmo mal gravada, vem com a página.
 * A leitura à parte começa um dia mais cedo do que a da página acaba: um caso que mude de idade entre as duas vem numa delas.
 */
export const olderFilter = (now: number, days = OLDER_DAYS) => ({ status: "resolvido" as const, decisionQuestion: { $in: [null, ""] }, updatedAt: { $lt: new Date(now - days * DAY_MS) } });
export const olderReadFilter = (now: number) => olderFilter(now, OLDER_DAYS - 1);

/** O que a página recebe da leitura à parte: `before` é a data até onde ela vai. */
export type OlderRead<T> = { workspaceId: string; before: string; cases: T[] };

/** A leitura à parte serve esta página: é da mesma conta e não deixa um intervalo de dias por ler entre as duas. */
export const coversPage = (read: OlderRead<unknown> | null, page: { workspaceId: string; olderBefore: string }): boolean =>
  !!read && read.workspaceId === page.workspaceId && read.before >= page.olderBefore;

/** A lista inteira, como se viesse toda junta. Um caso que esteja nas duas leituras fica com a mais recente; em empate manda a página. */
export function withOlder<T extends { id: string; updatedAt: string }>(page: T[], older: T[]): T[] {
  if (!older.length) return page;
  const byId = new Map(older.map((c) => [c.id, c]));
  for (const c of page) {
    const had = byId.get(c.id);
    if (!had || c.updatedAt >= had.updatedAt) byId.set(c.id, c);
  }
  return [...byId.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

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
