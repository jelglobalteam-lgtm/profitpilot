import { historyKind } from "@/lib/cs-card-format";
import { wellFormed } from "@/lib/cs-timeline-facts";

/**
 * «Voltaremos a entrar em contacto»: garantia de que o cliente recebe mesmo o segundo email sem ter de o pedir
 * (pedido do Emanuel, 22/12/2026). A promessa lê-se no próprio email enviado, por isso não depende de a rotina
 * se lembrar de a registar, nem uma rotina a pode dar por cumprida: só a fecha outro email nosso ou a entrega.
 */

/** Prazo da promessa: as mesmas 48 h do seguimento do «vamos verificar» (ficheiro 22, ponto 3e). */
export const PROMISE_HOURS = 48;
/** Passado mais este tempo sem nenhuma resposta preparada, o caso aparece ao Emanuel. */
export const PROMISE_ESCALATE_HOURS = 24;
const HOUR = 3_600_000;

/** Também usado como filtro no MongoDB: só alternativas simples, sem distinguir maiúsculas. */
export const PROMISE_SOURCE = [
  "(la|vi|ti) (aggiorneremo|aggiorniamo appena|ricontatteremo|contatteremo|informeremo|terremo)",
  "le (scriveremo|comunicheremo|faremo sapere|daremo)",
  "torneremo a (scriver|contattar)",
  "(melden|kommen) (wir )?uns (wieder|erneut|bei ihnen|umgehend|sobald)|wir melden uns|(informieren|benachrichtigen) (wir )?sie(,)? sobald|halten (wir )?sie auf dem laufenden|wieder auf sie zu",
  "(nemen|komen) (we|wij) (weer |opnieuw )?(contact|bij u terug)|houden (we|wij) u op de hoogte|laten (we|wij) (het )?u weten|(we|wij) (nemen|houden|laten) (u |het u |weer |opnieuw )?(contact|op de hoogte|weten)",
  "(we will|we'll|we’ll) (contact|update|write|be in touch|get back|let you know|email|keep you)",
  "voltaremos a|entraremos em contacto|escrever-lhe-emos|atualiz[aá]-l[oa]-emos",
].join("|");
const PROMISE = new RegExp(PROMISE_SOURCE, "i");

/** Frases que dependem do cliente («quando recebermos as fotografias, dizemos como proceder») ou de uma devolução. */
const CONDITIONAL =
  /appena (le |li |lo |la )?ricev\w+.*(come procedere|indicazioni|istruzioni)|sar(à|anno) stat[oaie] ricevut|\bse ci (saranno|fossero) novit/i;

export const promisesNews = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?]) /)
    .some((s) => PROMISE.test(s) && !CONDITIONAL.test(s));

type Entry = {
  at?: Date | string | null;
  role?: string | null;
  summary?: string | null;
  text?: string | null;
  emailOriginal?: string | null;
  emailPt?: string | null;
};

export type PromiseCase = {
  timeline?: Entry[] | null;
  /** Fechada pela app por a entrega estar confirmada na PrimeFlow. */
  promiseClosed?: { at?: Date | string | null } | null;
  decision?: string | null;
  status?: string | null;
  proposedReply?: string | null;
};

export type OpenPromise = {
  at: Date;
  dueAt: Date;
  /** em_dia; vencida (a rotina tem de escrever); escalada (mais 24 h sem resposta preparada: aparece ao Emanuel). */
  state: "em_dia" | "vencida" | "escalada";
  /** Já há uma resposta escrita, à espera de aprovação ou de envio. */
  prepared: boolean;
};

const time = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() : NaN);

/** A promessa por cumprir deste caso, ou null. Conta o nosso último email: se promete notícias, está em aberto. */
export function openPromise(c: PromiseCase, now: Date): OpenPromise | null {
  if (c.decision === "nao_responder") return null;
  let last: { at: number; text: string } | null = null;
  for (const e of c.timeline ?? []) {
    if (historyKind({ role: e.role ?? undefined, summary: `${e.summary ?? ""}${e.text ?? ""}` }) !== "nos") continue;
    const at = time(e.at);
    if (!Number.isNaN(at) && (!last || at >= last.at)) last = { at, text: e.emailOriginal || e.emailPt || "" };
  }
  if (!last || !promisesNews(last.text)) return null;
  if (time(c.promiseClosed?.at) >= last.at) return null;
  const due = last.at + PROMISE_HOURS * HOUR;
  const reply = (c.proposedReply ?? "").trim();
  const prepared =
    ["para_aprovar", "escalar", "reembolso"].includes(c.status ?? "") &&
    c.decision !== "rejeitado" &&
    reply.length > 0 &&
    !/^\[Sem resposta proposta/i.test(reply);
  const late = now.getTime() - due;
  return {
    at: new Date(last.at),
    dueAt: new Date(due),
    state: late <= 0 ? "em_dia" : late > PROMISE_ESCALATE_HOURS * HOUR && !prepared ? "escalada" : "vencida",
    prepared,
  };
}

/**
 * Para a base de dados: da cronologia, só as entradas que openPromise pode escolher como o nosso último email. As mais antigas do que a
 * última com o papel «nos», e as do cliente, nunca são. Uma cronologia mal gravada vem inteira.
 */
export const promiseTimeline = {
  $let: {
    vars: { last: { $max: { $map: { input: { $filter: { input: { $cond: [{ $isArray: "$timeline" }, "$timeline", []] }, as: "t", cond: { $eq: ["$$t.role", "nos"] } } }, as: "t", in: "$$t.at" } } } },
    in: { $cond: [wellFormed, { $filter: { input: "$timeline", as: "t", cond: { $and: [{ $gte: ["$$t.at", "$$last"] }, { $ne: ["$$t.role", "cliente"] }] } } }, "$timeline"] },
  },
};

/** Casos que podem ter uma promessa em aberto: algum email nosso dos últimos 60 dias promete notícias. */
export function promiseQuery(now: Date) {
  return {
    deletedAt: null,
    timeline: {
      $elemMatch: {
        role: "nos",
        at: { $gte: new Date(now.getTime() - 60 * 24 * HOUR) },
        emailOriginal: { $regex: PROMISE_SOURCE.replace(/ /g, "\\s+"), $options: "i" },
      },
    },
  };
}
