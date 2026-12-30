import type { PipelineStage } from "mongoose";
import { ADDRESS_NOTICE_RE } from "@/lib/cs-address";
import { CITED_DATE_RE, CITED_DATE_WITHIN, CITED_MAX_AFTER_MS, CITED_MAX_BEFORE_MS, CUSTOMER_RE, lastSentAt, lastWrittenAt, MIA_NOTE_RE, NOT_SENT_RE, SENT_RE, type ContactEntry } from "@/lib/cs-contact";

/**
 * O que a lista do Atendimento precisa de saber da cronologia sem a trazer: a cronologia é a maior parte do peso da página e
 * só se lê com o caso aberto. `timelineFacts` tira-o de uma cronologia lida; `timelineFactsStages` faz a mesma conta na base de
 * dados, com as mesmas expressões. Quem mudar uma regra num lado muda-a no outro.
 */
export type TimelineFacts = {
  count: number;
  /** Último email nosso que seguiu (pode vir no futuro: quem usa limita a agora). */
  sentAt: Date | null;
  /** Último email do cliente registado na cronologia. */
  customerAt: Date | null;
  /** Hora da última entrada com o papel «cliente». */
  lastInAt: Date | null;
  /** Último email do cliente arrumado sem resposta. */
  noReplyAt: Date | null;
  /** Primeiro aviso de morada. */
  noticeAt: Date | null;
};

/** Email do cliente que a rotina arrumou sem resposta por não pedir nada (regra R6). */
export const NO_REPLY_NEEDED = /\bR6\b|cortesia|sem pergunta/i;

const date = (ms: number | null) => (ms === null ? null : new Date(ms));

export function timelineFacts(timeline: ContactEntry[]): TimelineFacts {
  const times = (keep: (t: ContactEntry) => boolean) => timeline.filter((t) => t.at && keep(t)).map((t) => Date.parse(t.at!));
  const noReply = times((t) => NO_REPLY_NEEDED.test(t.summary));
  const notice = times((t) => ADDRESS_NOTICE_RE.test(t.summary));
  const lastIn = timeline.findLast((t) => t.role === "cliente");
  return {
    count: timeline.length,
    sentAt: date(lastSentAt(timeline, Infinity)),
    customerAt: date(lastWrittenAt(timeline)),
    lastInAt: lastIn?.at ? new Date(lastIn.at) : null,
    noReplyAt: noReply.length ? new Date(Math.max(...noReply)) : null,
    noticeAt: notice.length ? new Date(Math.min(...notice)) : null,
  };
}

/** Na base de dados `\s` não apanha o espaço que não quebra (e afins), que em JavaScript conta como espaço. */
const inDb = (re: RegExp) => re.source.replaceAll("\\s", "[\\s\\x{a0}\\x{1680}\\x{2000}-\\x{200a}\\x{2028}\\x{2029}\\x{202f}\\x{205f}\\x{3000}\\x{feff}]");
const has = (re: RegExp) => ({ $regexMatch: { input: "$$t.s", regex: inDb(re), options: re.flags } });
const dated = { $ne: ["$$t.at", null] };
const isRole = (role: string) => ({ $eq: ["$$t.role", role] });
const datesOf = (cond: object[], at: unknown = "$$t.at") => ({ $map: { input: { $filter: { input: "$$entries", as: "t", cond: { $and: [dated, ...cond] } } }, as: "t", in: at } });

const part = (i: number, missing: number) => ({ $toInt: { $ifNull: [{ $arrayElemAt: ["$$m.captures", i] }, missing] } });
/** A hora que o texto da entrada cita, se for plausível; senão a hora da entrada (como em lastWrittenAt). */
const citedAt = {
  $let: {
    vars: { m: { $regexFind: { input: { $substrCP: ["$$t.s", 0, CITED_DATE_WITHIN] }, regex: inDb(CITED_DATE_RE) } } },
    in: {
      $let: {
        vars: { cited: { $cond: [{ $eq: ["$$m", null] }, "$$t.at", { $dateFromParts: { year: { $year: "$$t.at" }, month: part(1, 1), day: part(0, 1), hour: part(2, 12), minute: part(3, 0) } }] } },
        in: { $cond: [{ $and: [{ $lte: [{ $subtract: ["$$cited", "$$t.at"] }, CITED_MAX_AFTER_MS] }, { $lte: [{ $subtract: ["$$t.at", "$$cited"] }, CITED_MAX_BEFORE_MS] }] }, "$$cited", "$$t.at"] },
      },
    },
  },
};

const isText = (v: string) => ({ $in: [{ $type: v }, ["string", "missing", "null"]] });
/** Todas as entradas têm a forma esperada. Uma lista dentro da lista, uma data em texto ou um ano sem sentido não se tratam aqui. */
export const wellFormed = {
  $and: [
    { $isArray: "$timeline" },
    { $allElementsTrue: { $map: { input: { $cond: [{ $isArray: "$timeline" }, "$timeline", []] }, as: "t", in: { $and: [{ $eq: [{ $type: "$$t" }, "object"] }, { $or: [{ $in: [{ $type: "$$t.at" }, ["missing", "null"]] }, { $and: [{ $eq: [{ $type: "$$t.at" }, "date"] }, { $gt: ["$$t.at", new Date("1900-01-01")] }, { $lt: ["$$t.at", new Date("9000-01-01")] }] }] }, isText("$$t.summary"), isText("$$t.text")] } } } },
  ],
};
const textOf = { $cond: [{ $gt: ["$$t.summary", ""] }, "$$t.summary", { $ifNull: ["$$t.text", ""] }] };

/** Troca a cronologia pelos seus factos (`facts`). Um caso com uma cronologia mal gravada fica com ela, sem factos: faz-se a conta na app. */
export const timelineFactsStages: PipelineStage[] = [
  {
    $set: {
      facts: {
        $cond: [
          wellFormed,
          {
            $let: {
              vars: { entries: { $map: { input: "$timeline", as: "t", in: { at: { $ifNull: ["$$t.at", null] }, role: "$$t.role", s: textOf } } } },
              in: {
                count: { $size: "$$entries" },
                sentAt: { $max: datesOf([{ $ne: ["$$t.role", "cliente"] }, { $not: [has(MIA_NOTE_RE)] }, has(SENT_RE), { $not: [has(NOT_SENT_RE)] }]) },
                customerAt: { $max: datesOf([{ $or: [isRole("cliente"), { $and: [{ $not: [isRole("nos")] }, has(CUSTOMER_RE)] }] }], citedAt) },
                lastInAt: { $let: { vars: { t: { $arrayElemAt: [{ $filter: { input: "$$entries", as: "t", cond: isRole("cliente") } }, -1] } }, in: { $ifNull: ["$$t.at", null] } } },
                noReplyAt: { $max: datesOf([has(NO_REPLY_NEEDED)]) },
                noticeAt: { $min: datesOf([has(ADDRESS_NOTICE_RE)]) },
              },
            },
          },
          "$$REMOVE",
        ],
      },
      timeline: { $cond: [wellFormed, [], "$timeline"] },
    },
  },
];

