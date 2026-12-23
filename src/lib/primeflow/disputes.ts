/**
 * Disputas na PrimeFlow: abrir (reembolso ou novo envio) e saber quais esperam resposta nossa. Funções puras.
 * Pela API só se abrem e se leem: responder, juntar fotografias depois ou cancelar faz-se no site.
 */
import { PrimeFlowError, request, type Part, type PfCall } from "@/lib/primeflow/core";

type Json = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** Sem data, a PrimeFlow só devolve os últimos 90 dias. */
export const HISTORY_FROM = "2020-01-01";
const MAX_PAGES = 10;

export const DISPUTE_TYPES = ["open", "action-required", "declined", "approved"] as const;

export const DISPUTE_ISSUE: Record<string, number> = {
  produto_errado: 1,
  danificado: 2,
  atraso: 3,
  outro: 4,
  medidas_erradas: 5,
  ma_qualidade: 6,
  perdido: 7,
  sem_stock: 8,
};
export const DISPUTE_SOLUTION: Record<string, number> = { reembolso: 1, reenviar: 2, enviar_ja: 3 };
/** O fornecedor avalia estes motivos pela fotografia: sem ela a disputa perde-se. */
const NEEDS_PHOTO = new Set(["produto_errado", "danificado", "medidas_erradas", "ma_qualidade"]);

/** Encomenda com as suas disputas (ou solicitações especiais), como a PrimeFlow a devolve. */
export type Thread = Json;
type ThreadKind = "disputes" | "special_requests";

/** Lista completa, desde sempre. Uma lista a meio é um erro: por ela decide-se se já há uma disputa aberta. */
export async function fetchThreads(call: PfCall, kind: ThreadKind, type: string, wait: (ms: number) => Promise<void>, minDate = HISTORY_FROM): Promise<Thread[]> {
  const [path, param] = kind === "disputes" ? ["get-disputes", "dispute_type"] : ["get-special-requests", "request_type"];
  const out: Thread[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const d = await request(call, path, { [param]: type, page, min_date: minDate }, wait);
    const rows = list(d[kind]);
    out.push(...rows);
    if (!rows.length || page >= (Number(d.pageCount) || 1)) return out;
  }
  throw new PrimeFlowError("A PrimeFlow tem mais páginas do que as que se leem de uma vez: apertar com min_date.");
}

/** Junta listas de vários estados sem repetir: a mesma disputa pode vir em «open» e em «action-required». */
export function mergeDisputes(lists: Thread[][]): Thread[] {
  const seen = new Set<string>();
  return lists.flat().flatMap((o) => {
    // Sem a lista de dentro, a linha fica: para saber se já há uma aberta, conta na mesma.
    if (!list(o.disputes).length) return [o];
    const disputes = list(o.disputes).filter((x) => {
      const id = str(x.dispute_id);
      if (id && seen.has(id)) return false;
      if (id) seen.add(id);
      return true;
    });
    return disputes.length ? [{ ...o, disputes }] : [];
  });
}

/** Última mensagem pela data: a PrimeFlow manda a conversa da mais recente para a mais antiga. */
export function latestMessage(talk: unknown): Json | null {
  return list(talk).reduce<Json | null>((best, m) => (best && str(best.created_at) >= str(m.created_at) ? best : m), null);
}

/** Desde quando a disputa espera por nós: o fornecedor escreveu por último, ou recusou e ainda não respondemos. */
export function waitingSince(x: Json): string {
  const status = str(x.resolution_status).toLowerCase();
  const last = latestMessage(x.dispute_conversation);
  const lastAt = str(last?.created_at) || str(x.dispute_created_at);
  if (status === "declined") return x.client_accepted === false ? str(x.resolution_updated_at) || lastAt : "";
  if (status && status !== "pending") return "";
  const role = str(last?.sender_role).toLowerCase();
  return role && role !== "client" ? lastAt : "";
}

export type WaitingDispute = { id: string; number: string; store: string; since: string };

export function waitingDisputes(rows: Thread[]): WaitingDispute[] {
  return mergeDisputes([rows]).flatMap((o) =>
    list(o.disputes).flatMap((x) => {
      const since = waitingSince(x);
      return since ? [{ id: str(x.dispute_id), number: str(o.app_order_detail_number), store: str(o.store_name), since }] : [];
    }),
  );
}

const norm = (s: string) => s.trim().replace(/^#/, "").toUpperCase();
/** «1454-A» é o conjunto de «1454-A-1», «1454-A-2»...: as listas mostram o primeiro, as encomendas o segundo. */
const covers = (a: string, b: string) => Boolean(a && b) && (a === b || b.startsWith(`${a}-`));

/** «1147-A-1» -> «1147-A»: as listas da PrimeFlow não mostram mais do que a letra. */
const letterOf = (n: string) => /^\d+-[A-Z]+/.exec(norm(n))?.[0] ?? "";
const sameOrder = (o: Thread, p: Part) => Boolean(p.orderId) && str(o.order_id) === String(p.orderId);

/**
 * A linha da lista é a desta parte? Só pelo número não chega: duas lojas podem ter a mesma #1259. Só pelo id da
 * encomenda também não: a 1147-A e a 1147-B têm o mesmo. Sem as duas letras para comparar, vale o id.
 */
function samePart(o: Thread, p: Part): boolean {
  if (sameOrder(o, p)) {
    const [x, y] = [letterOf(str(o.app_order_detail_number)), letterOf(p.number)];
    return !x || !y || x === y;
  }
  const a = norm(str(o.app_order_detail_number));
  const b = norm(p.number);
  return norm(str(o.store_name)) === norm(p.store) && (covers(a, b) || covers(b, a));
}

const threadsOf = (rows: Thread[], parts: Part[]) => rows.filter((o) => parts.some((p) => samePart(o, p)));
const numbers = (rows: Thread[]) => [...new Set(rows.map((o) => str(o.app_order_detail_number) || `encomenda ${str(o.order_id)}`))].join(", ");

/** Nunca duas disputas abertas para a mesma parte. */
export function openDisputeBlocker(parts: Part[], disputes: Thread[]): string {
  const d = threadsOf(disputes, parts);
  return d.length ? `Já há uma disputa aberta para ${numbers(d)}. Responde-se nessa, no site da PrimeFlow. Nada foi aberto.` : "";
}

/** Disputa aberta noutra letra da mesma encomenda: não trava, mas quem lê a pré-visualização tem de ver que não é a mesma. */
export function siblingDisputes(parts: Part[], disputes: Thread[]): string {
  const others = disputes.filter((o) => parts.some((p) => sameOrder(o, p)) && !parts.some((p) => samePart(o, p)));
  return others.length ? `Na mesma encomenda já há uma disputa aberta para ${numbers(others)}: confirme que não inclui esta parte.` : "";
}

export const REPLACES_SPECIAL = "This dispute replaces our special request(s) for this part. Please disregard them.";
const saysItReplaces = (message: string) => /special requests?/i.test(message.replace(/\(s\)/gi, "s")) && /\b(?:replaces|supersedes)\b/i.test(message);

/**
 * Uma solicitação especial aberta não se consegue cancelar, nem no site: a disputa abre-se na mesma, desde que diga ao
 * fornecedor que a substitui. Sem isso ficavam dois pedidos e podiam sair dois envios.
 */
export function openSpecials(parts: Part[], specials: Thread[], message: string): { error: string; note: string } {
  const s = threadsOf(specials, parts);
  if (!s.length) return { error: "", note: "" };
  const head = `Há solicitação especial aberta para ${numbers(s)}`;
  if (saysItReplaces(message)) return { error: "", note: `${head}: a mensagem diz que esta disputa a substitui.` };
  return { error: `${head}, e não se consegue cancelar. Para não haver dois pedidos, a mensagem tem de dizer que a disputa a substitui, por exemplo: «${REPLACES_SPECIAL}» Nada foi aberto.`, note: "" };
}

/** Disputas já decididas destas partes, para quem lê a pré-visualização não pedir o que já teve resposta. */
export function pastDisputes(parts: Part[], closed: Thread[]): string {
  return threadsOf(mergeDisputes([closed]), parts)
    .flatMap((o) => list(o.disputes).map((x) => `${str(o.app_order_detail_number)}: ${str(x.requested_dispute_solution)}, ${str(x.resolution_status) || str(x.dispute_status)} (${str(x.dispute_created_at).slice(0, 10)})`))
    .join("; ");
}

export type DisputeInput = { parts: string[]; issue: string; solution: string; message: string; otherReason: string; photos: number };

/** Corpo do create-dispute, sem a imagem. As partes dizem-se sempre: uma disputa nunca apanha a encomenda toda por engano. */
export function planDispute(parts: Part[], input: DisputeInput): { body: Json | null; chosen: Part[]; error: string } {
  const fail = (error: string) => ({ body: null, chosen: [] as Part[], error });
  const has = parts.map((p) => p.number).join(", ");
  if (!parts.length) return fail("A encomenda não está na PrimeFlow.");
  if (!Object.hasOwn(DISPUTE_ISSUE, input.issue)) return fail(`Motivo inválido: ${input.issue}. Usar ${Object.keys(DISPUTE_ISSUE).join(", ")}.`);
  if (!Object.hasOwn(DISPUTE_SOLUTION, input.solution)) return fail(`Solução inválida: ${input.solution}. Usar ${Object.keys(DISPUTE_SOLUTION).join(", ")}.`);
  const wanted = [...new Set(input.parts.map(norm).filter(Boolean))];
  if (!wanted.length) return fail(`Indique as partes em 'parts' (há ${has}).`);
  // «1454» sem letra seria a encomenda toda: não se aceita.
  const missing = wanted.filter((w) => !w.includes("-") || !parts.some((p) => covers(w, norm(p.number))));
  if (missing.length) return fail(`Não há a parte ${missing.join(", ")} nesta encomenda (há ${has}).`);
  const chosen = parts.filter((p) => wanted.some((w) => covers(w, norm(p.number))));
  const unpaid = chosen.filter((p) => !p.paid);
  if (unpaid.length) return fail(`${unpaid.map((p) => p.number).join(", ")}: ainda não está paga por nós, não há nada a disputar.`);
  const gone = chosen.filter((p) => /cancel|refund/i.test(p.status));
  if (gone.length) return fail(`${gone.map((p) => `${p.number} (${p.status})`).join(", ")}: já está cancelada ou reembolsada.`);
  if (chosen.some((p) => !p.id)) return fail("A PrimeFlow não deu o id de uma das partes.");
  if (input.message.trim().length < 10) return fail("Escreva a mensagem ao fornecedor em 'message' (pelo menos 10 caracteres).");
  if (input.issue === "outro" && !input.otherReason.trim()) return fail("Com o motivo «outro», escreva-o em 'other_reason' (ex. Returned to sender, Missing items).");
  if (input.issue !== "outro" && input.otherReason.trim()) return fail("'other_reason' só se usa com o motivo «outro».");
  if (NEEDS_PHOTO.has(input.issue) && !input.photos) return fail("Este motivo precisa de fotografias: indique 'mailbox' e 'photos' (email do cliente). A API não deixa juntá-las depois.");
  const body: Json = {
    mapping_ids: chosen.map((p) => p.id).join(","),
    dispute_issue: DISPUTE_ISSUE[input.issue],
    dispute_solution: DISPUTE_SOLUTION[input.solution],
    // O nome do campo é mesmo este na API da PrimeFlow.
    dispute_conversion: input.message.trim(),
  };
  if (input.issue === "outro") body.others_reason = input.otherReason.trim();
  return { body, chosen, error: "" };
}

/** Uma disputa por linha, com a última mensagem e o aviso quando espera por nós. */
export function disputesReport(rows: Thread[]): string {
  const lines = rows.flatMap((o) =>
    list(o.disputes).map((x) => {
      const last = latestMessage(x.dispute_conversation);
      const since = waitingSince(x);
      const amount = Number(x.dispute_amount);
      return [
        since ? `ESPERA RESPOSTA NOSSA desde ${since.slice(0, 10)}` : "",
        `${str(o.app_order_detail_number) || `encomenda ${str(o.order_id)}`} (${str(o.store_name)})`,
        str(o.product_title),
        `aberta ${str(x.dispute_created_at).slice(0, 10)}`,
        [str(x.dispute_issue), str(x.dispute_other_reason)].filter(Boolean).join(": "),
        str(x.requested_dispute_solution) ? `pedido: ${str(x.requested_dispute_solution)}` : "",
        str(x.dispute_status),
        str(x.resolution_status) ? `resolução: ${str(x.resolution_status)}` : "",
        str(x.resolution_reason) ? `motivo da recusa: ${str(x.resolution_reason).slice(0, 300)}` : "",
        amount ? `${amount} ${[str(x.currency), str(x.amount_type)].filter(Boolean).join(" ")}` : "",
        last ? `última mensagem (${str(last.sender_role)}, ${str(last.created_at).slice(0, 16)}): ${str(last.message).replace(/\s+/g, " ").slice(0, 300) || "(sem texto)"}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
    }),
  );
  if (!lines.length) return "Nenhuma disputa nesse estado.";
  const waiting = lines.filter((l) => l.startsWith("ESPERA")).length;
  return `${lines.length} disputa(s)${waiting ? `, ${waiting} à espera de resposta nossa (responde-se no site da PrimeFlow)` : ""}:\n${lines.join("\n")}`;
}
