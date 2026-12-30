import "server-only";
import mongoose from "mongoose";
import { LAURA_ENTRY } from "@/lib/cs-laura";
import { launchIssues, launchSeen } from "@/lib/automation-launch";
import { launchPause } from "@/lib/automation-launch-core";
import { recordRun } from "@/lib/automation-log";
import { loadPauses } from "@/lib/automation-pause";
import { connectToDatabase } from "@/lib/db";
import { plainText } from "@/lib/cs-case-search";
import { loadAsked } from "@/lib/mia-asked";
import { loadRules } from "@/lib/mia-rules";
import { miaAfterQuestions, QUESTION_FIELDS } from "@/lib/mia-review";
import {
  askedFindings,
  caseFindings,
  CHECKS,
  disputeFindings,
  emptyReport,
  handoffFindings,
  invoiceFindings,
  mergeReport,
  miaFindings,
  orderFindings,
  outboxFindings,
  reshipFindings,
  reviewFindings,
  routineFindings,
  ruleFindings,
  SENT_ENTRY,
  staleQuestionFindings,
  summarize,
  type CaseFact,
  type CheckSource,
  type FailureReport,
  type FailureSummary,
  type Finding,
  type OrderFact,
  launchFindings,
} from "@/lib/failure-checks-core";
import { AgentHandoff } from "@/models/AgentHandoff";
import { CsCase } from "@/models/CsCase";
import { CsInvoice } from "@/models/CsInvoice";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { CsMiaMessage } from "@/models/CsMiaMessage";
import { CsReviewItem } from "@/models/CsReviewItem";
import { FailureControl } from "@/models/FailureControl";
import { onlyShippingProtection } from "@/lib/shipping-protection";
import { Order } from "@/models/Order";
import { Store } from "@/models/Store";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

/** Leitura dos dados do controlo de falhas. Só escreve em failure_control: nunca toca em casos, mensagens ou encomendas. */

type Wid = mongoose.Types.ObjectId;

const entryText = (v: string) => ({ $ifNull: [`${v}.summary`, { $ifNull: [`${v}.text`, ""] }] });

/** Resumo de cada caso feito na base, para não trazer as cronologias inteiras. */
async function readCases(wid: Wid, now: Date): Promise<Finding[]> {
  const rows = await CsCase.aggregate<CaseFact & { _id: Wid }>([
    { $match: { workspaceId: wid, deletedAt: null } },
    {
      $project: {
        orderNumber: { $ifNull: ["$orderNumber", ""] },
        store: { $ifNull: ["$store", ""] },
        status: 1,
        decision: { $ifNull: ["$decision", ""] },
        decidedAt: 1,
        // Envios anteriores a 18/12/2026 só ficaram escritos na cronologia, sem sendState.
        sentAt: {
          $max: [
            "$sendState.at",
            {
              $max: {
                $map: {
                  input: { $filter: { input: { $ifNull: ["$timeline", []] }, as: "t", cond: { $regexMatch: { input: entryText("$$t"), regex: SENT_ENTRY, options: "is" } } } },
                  as: "t",
                  in: "$$t.at",
                },
              },
            },
          ],
        },
        customerAt: {
          $max: [
            "$lastCustomerEmailAt",
            { $max: { $map: { input: { $filter: { input: { $ifNull: ["$timeline", []] }, as: "t", cond: { $eq: ["$$t.role", "cliente"] } } }, as: "t", in: "$$t.at" } } },
          ],
        },
        tail: { $map: { input: { $slice: [{ $ifNull: ["$timeline", []] }, -4] }, as: "t", in: entryText("$$t") } },
        laura: {
          $map: {
            input: { $filter: { input: { $ifNull: ["$timeline", []] }, as: "t", cond: { $regexMatch: { input: entryText("$$t"), regex: LAURA_ENTRY, options: "i" } } } },
            as: "t",
            in: entryText("$$t"),
          },
        },
        question: { $ifNull: ["$decisionQuestion", ""] },
        followReason: { $ifNull: ["$followUp.reason", ""] },
        followDoneAt: "$followUp.doneAt",
        compensation: { $ifNull: ["$compensation.status", ""] },
        cancelSecondDueAt: 1,
      },
    },
  ]);
  return rows.flatMap((r) => caseFindings({ ...r, id: String(r._id) }, now));
}

async function readMia(wid: Wid, now: Date): Promise<Finding[]> {
  // orderNumber não está no esquema do modelo: lê-se com aggregate, que não o corta.
  const rows = await CsMiaMessage.aggregate<{ _id: Wid; orderNumber?: string; status: string; createdAt?: Date }>([
    { $match: { workspaceId: wid, deletedAt: null, status: { $in: ["rascunho", "enviada"] } } },
    { $project: { orderNumber: 1, status: 1, createdAt: 1 } },
  ]);
  return rows.flatMap((r) => miaFindings({ id: String(r._id), orderNumber: r.orderNumber ?? "", status: r.status, createdAt: r.createdAt }, now));
}

async function readOutbox(wid: Wid, now: Date): Promise<Finding[]> {
  const rows = await WhatsAppOutbox.find({
    workspaceId: wid,
    status: { $ne: "cancelada" },
    $or: [{ status: { $ne: "enviada" } }, { sentAt: { $gt: new Date(now.getTime() - 7 * 86_400_000) } }],
  })
    .select("status category kind createdAt approvedAt sentAt miaMessageIds error")
    .lean<{ _id: Wid; status: string; category: string; kind?: string; createdAt?: Date; approvedAt?: Date | null; sentAt?: Date | null; miaMessageIds?: Wid[]; error?: string }[]>();
  const ids = rows.flatMap((r) => r.miaMessageIds ?? []);
  const open = new Set(
    ids.length ? (await CsMiaMessage.find({ _id: { $in: ids }, deletedAt: null, status: { $ne: "respondida" } }).select("_id").lean()).map((m) => String(m._id)) : [],
  );
  return rows.flatMap((r) =>
    outboxFindings(
      {
        id: String(r._id),
        status: r.status,
        category: r.category,
        kind: r.kind ?? "",
        error: r.error ?? "",
        createdAt: r.createdAt,
        approvedAt: r.approvedAt,
        sentAt: r.sentAt,
        openMiaMessages: r.miaMessageIds?.length ? r.miaMessageIds.filter((id) => open.has(String(id))).length : null,
      },
      now,
    ),
  );
}

async function readOrders(wid: Wid, now: Date): Promise<Finding[]> {
  const [rows, stores] = await Promise.all([
    Order.find({ workspaceId: wid, cancelledAt: null, orderDate: { $gt: new Date(now.getTime() - 21 * 86_400_000), $lt: new Date(now.getTime() - 3 * 86_400_000) } })
      .select("name storeId orderDate financialStatus fulfillmentStatus lineItems.title lineItems.quantity lineItems.unitPrice lineItems.unitCost")
      .lean(),
    Store.find({ workspaceId: wid }).select("name").lean(),
  ]);
  const storeName = new Map(stores.map((s) => [String(s._id), s.name]));
  return rows.flatMap((o) => {
    const fact: OrderFact = {
      id: String(o._id),
      name: o.name || "Encomenda sem número",
      store: storeName.get(String(o.storeId)) ?? "",
      orderDate: o.orderDate,
      financialStatus: o.financialStatus ?? "",
      fulfillmentStatus: onlyShippingProtection(o.lineItems ?? []) ? "fulfilled" : (o.fulfillmentStatus ?? ""),
      // Até 10 na moeda da loja são portes, seguros e ofertas, que não têm custo de produto.
      missingCost: (o.lineItems ?? []).some((l) => (l.unitPrice ?? 0) > 10 && !((l.unitCost ?? 0) > 0)),
    };
    return orderFindings(fact, now);
  });
}

async function readRoutines(wid: Wid, now: Date): Promise<Finding[]> {
  // inboxRun é gravado pelas rotinas e não está no esquema do modelo: lê-se com aggregate.
  type Run = { startedAt?: Date; finishedAt?: Date; rulesReadAt?: Date; note?: string };
  const [doc] = await CsMiaCoverage.aggregate<{ inboxRun?: Record<string, Run> }>([{ $match: { workspaceId: wid } }, { $project: { inboxRun: 1 } }, { $limit: 1 }]);
  const [pauses, seen] = await Promise.all([loadPauses(), launchSeen()]);
  return Object.entries(doc?.inboxRun ?? {}).flatMap(([store, r]) => {
    const found = routineFindings({ store, startedAt: r.startedAt, finishedAt: r.finishedAt, rulesReadAt: r.rulesReadAt, note: r.note ?? "", ...seen.get(`caixa_${store}`) }, now);
    // Parada de propósito, ou retomada há pouco, não falhou: dizer que não correu levava alguém a lançá-la de novo.
    const p = launchPause(pauses.all, pauses.of(`caixa_${store}`));
    const finished = r.startedAt && r.finishedAt && r.finishedAt >= r.startedAt;
    const waiting = finished && p.resumedAt && r.startedAt! < p.resumedAt && now.getTime() - p.resumedAt.getTime() < 17 * 3_600_000;
    return p.paused || waiting ? found.filter((f) => f.check !== "rotina_parada") : found;
  });
}

async function readReviewItems(wid: Wid, now: Date): Promise<Finding[]> {
  const rows = await CsReviewItem.find({ workspaceId: wid, deletedAt: null, status: "por_avaliar" })
    .select("title createdAt")
    .lean<{ _id: Wid; title: string; createdAt?: Date }[]>();
  return rows.flatMap((r) => reviewFindings({ id: String(r._id), title: r.title, createdAt: r.createdAt }, now));
}

async function readHandoffs(wid: Wid, now: Date): Promise<Finding[]> {
  const rows = await AgentHandoff.find({ workspaceId: wid, doneAt: null, dueAt: { $lt: now } }).select("from to ref dueAt seenAt").lean();
  return rows.flatMap((r) => handoffFindings({ id: String(r._id), from: r.from, to: r.to, ref: r.ref, dueAt: r.dueAt, seenAt: r.seenAt }, now));
}

/** Uma leitura da PrimeFlow parada há mais do que isto não prova nada: diz-se que não se leu. */
const PRIMEFLOW_STALE_MS = 24 * 3_600_000;

async function readInvoices(wid: Wid, now: Date): Promise<Finding[]> {
  const rows = await CsInvoice.find({ workspaceId: wid, kind: "mia_imposto", deletedAt: null, issueDate: { $gt: new Date(now.getTime() - 30 * 86_400_000) } })
    .select("number label amount issueDate")
    .lean();
  return rows.flatMap((f) => invoiceFindings({ id: String(f._id), number: f.number, label: f.label ?? "", amount: f.amount, issueDate: f.issueDate }, now));
}

async function readReships(wid: Wid, now: Date): Promise<Finding[]> {
  const r = (await CsMiaCoverage.findOne({ workspaceId: wid }).select("reships").lean())?.reships;
  if (!r?.at || now.getTime() - r.at.getTime() > PRIMEFLOW_STALE_MS) throw new Error("Os reenvios não se leem na PrimeFlow há mais de 24 h.");
  if (!r.complete) throw new Error("A leitura dos reenvios na PrimeFlow ficou a meio.");
  return r.items.flatMap((i) => reshipFindings({ store: i.store ?? "", order: i.order ?? "", number: i.number ?? "", amount: i.amount ?? 0, paid: Boolean(i.paid), at: i.at ?? "" }));
}

async function readDisputes(wid: Wid, now: Date): Promise<Finding[]> {
  const r = (await CsMiaCoverage.findOne({ workspaceId: wid }).select("disputes").lean())?.disputes;
  if (!r?.at || now.getTime() - r.at.getTime() > PRIMEFLOW_STALE_MS) throw new Error("As disputas não se leem na PrimeFlow há mais de 24 h.");
  return r.items.flatMap((i) => disputeFindings({ id: i.id ?? "", number: i.number ?? "", store: i.store ?? "", since: i.since ?? "" }));
}

async function readAsked(wid: Wid, now: Date): Promise<Finding[]> {
  const cases = await CsCase.find({ workspaceId: wid, deletedAt: null, status: { $ne: "resolvido" }, $or: [{ decisionQuestion: /\S/ }, { status: { $in: ["para_aprovar", "escalar", "reembolso"] }, proposedReply: /\S/ }], decision: null }).select(`${QUESTION_FIELDS} store`).lean();
  const news = await miaAfterQuestions(wid, cases);
  return [
    ...(await loadAsked(wid, now)).items.flatMap((i) => askedFindings({ key: i.key, text: i.text, since: i.since }, now)),
    ...cases.flatMap((c) => staleQuestionFindings({ id: String(c._id), orderNumber: plainText(c.orderNumber), store: c.store, miaAt: news.has(String(c._id)) ? new Date(news.get(String(c._id))!.readAt) : null }, now)),
  ];
}

const readRules = async (wid: Wid, now: Date): Promise<Finding[]> => ruleFindings(await loadRules(wid, now));

const READERS: Record<CheckSource, (wid: Wid, now: Date) => Promise<Finding[]>> = {
  regras: readRules,
  casos: readCases,
  mia: readMia,
  fila: readOutbox,
  conferir: readAsked,
  encomendas: readOrders,
  custos: readReships,
  disputas: readDisputes,
  faturas: readInvoices,
  rotinas: readRoutines,
  arranques: async (_wid, now) => (await launchIssues(now)).flatMap(launchFindings),
  recados: readHandoffs,
  pontos: readReviewItems,
};

export async function loadFailureReport(workspaceId: string): Promise<FailureReport> {
  await connectToDatabase();
  const d = await FailureControl.findOne({ workspaceId }).lean();
  if (!d) return emptyReport();
  return {
    ranAt: d.ranAt ?? null,
    items: d.items as FailureReport["items"],
    resolved: d.resolved as FailureReport["resolved"],
    dismissed: d.dismissed as FailureReport["dismissed"],
    errors: d.readErrors as FailureReport["errors"],
    gaps: d.gaps as FailureReport["gaps"],
  };
}

/** Corre as verificações e guarda o resultado. Cada fonte falha sozinha e fica dito que não se leu. */
export async function runFailureChecks(workspaceId: string, now = new Date()): Promise<FailureReport> {
  const prev = await loadFailureReport(workspaceId);
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const errors: FailureReport["errors"] = [];
  const found: Finding[] = [];
  await Promise.all(
    (Object.keys(READERS) as CheckSource[]).map(async (source) => {
      try {
        found.push(...(await READERS[source](wid, now)));
      } catch (e) {
        console.error(`[controlo de falhas] ${source}:`, e);
        errors.push({ source, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) });
      }
    }),
  );
  const next = mergeReport(prev, found, errors, now);
  // "dismissed" não se grava aqui: pode ter mudado enquanto as verificações corriam.
  await FailureControl.updateOne(
    { workspaceId: wid },
    { $set: { ranAt: next.ranAt, items: next.items, resolved: next.resolved, readErrors: next.errors, gaps: next.gaps } },
    { upsert: true },
  );
  return next;
}

/** Chamado a cada leitura da ponte, depois da resposta. */
export async function runFailureChecksForBridge(): Promise<void> {
  const pauses = await loadPauses();
  if (pauses.of("controlo_falhas").paused) return;
  const b = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  if (!b) return;
  const at = new Date();
  const log = (error: string) => recordRun("controlo_falhas", { runId: at.toISOString(), at, ok: error ? 0 : 1, failed: error ? 1 : 0, error });
  try {
    const report = await runFailureChecks(String(b.workspaceId), at);
    // Com a consulta da PrimeFlow parada de propósito, a falta desses dados não é um erro desta verificação.
    const unread: CheckSource[] = pauses.of("primeflow_leitura").paused || pauses.of("ponte").paused ? ["custos", "disputas"] : [];
    const errors = report.errors.filter((e) => !unread.includes(e.source));
    await log(errors.length ? `Não leu: ${errors.map((e) => e.source).join(", ")}.` : "");
  } catch (e) {
    await log(e instanceof Error ? e.message : "erro");
    throw e;
  }
}

type Json = Record<string, unknown>;
const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });

export const FAILURE_TOOLS = [
  {
    name: "failure_checks",
    description:
      "Controlo de falhas silenciosas: promessas a clientes sem notícias, perguntas escondidas, respostas aprovadas que não saíram, mensagens à Mia por enviar, sem fecho ou seguradas por conferir, mensagens da Mia por comparar com as nossas regras ou que as contradizem, " +
      "compensações presas, reenvios que apareceram na PrimeFlow (com o preço, se nos cobraram), disputas à espera de resposta nossa, taxas fora do normal nas faturas da Mia, vendas com custo zero, encomendas por expedir, rotinas paradas ou sem prova de terem lido as regras, recados entre agentes fora do prazo e pontos por avaliar. A app corre-o a cada leitura da ponte (15 em 15 minutos), sem Claude. " +
      "Devolve a frase para o resumo das 18:00, os avisos (incluindo quando o próprio controlo não correu ou não leu uma parte) e a lista com o que fazer. " +
      "Se estiver parado, corre-o agora e avisa na mesma. Só leitura dos dados. É para o Chefe: não é o quadro «Para decidir» do Emanuel.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "failure_check_dismiss",
    description:
      "Põe de lado uma falha que o Chefe verificou e que não é falha. Só muda a lista do controlo, não o caso. 'key': a chave devolvida por failure_checks. 'reason': o que se verificou. " +
      "Volta a aparecer ao fim de 14 dias, ou antes se houver um facto novo no mesmo caso.",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string" }, reason: { type: "string" } },
      required: ["key", "reason"],
      additionalProperties: false,
    },
  },
];

const publicSummary = (s: FailureSummary) => ({
  frase: s.headline,
  avisos: s.warnings,
  falhas: s.groups.map((g) => ({
    tipo: g.label,
    o_que_fazer: g.action,
    casos: g.items.map((i) => ({ ref: i.ref, loja: i.store || undefined, desde: i.since, vista_desde: i.firstSeenAt, key: i.key })),
  })),
  postas_de_lado: s.dismissed.map((i) => ({ ref: i.ref, motivo: i.reason, key: i.key })),
});

export async function callFailureTool(name: string, args: Json) {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  if (!b) return text("A ponte WhatsApp ainda não foi ligada na app: o controlo não corre sozinho.", true);
  const wid = String(b.workspaceId);

  if (name === "failure_check_dismiss") {
    const key = String(args.key ?? "");
    const reason = String(args.reason ?? "").trim().slice(0, 300);
    if (!reason) return text("Falta o motivo.", true);
    const report = await loadFailureReport(wid);
    const item = report.items.find((i) => i.key === key);
    if (!item) return text("Essa falha já não está na lista.", true);
    if (CHECKS[item.check]?.source === "regras") return text("Esta falha não se põe de lado: resolve-se com whatsapp_mia_rules_save.", true);
    await FailureControl.updateOne({ workspaceId: wid }, { $pull: { dismissed: { key } } });
    await FailureControl.updateOne({ workspaceId: wid }, { $push: { dismissed: { key, reason, at: new Date() } } });
    return text(`${item.ref} posta de lado: ${reason}`);
  }

  const now = new Date();
  const saved = await loadFailureReport(wid);
  if (!summarize(saved, now).stale) return text(JSON.stringify(publicSummary(summarize(saved, now)), null, 2));
  // Parado: a execução de agora regista o intervalo em falta (gaps), que segue nos avisos.
  const s = summarize(await runFailureChecks(wid, now), now);
  if (!saved.ranAt) s.warnings.unshift("O controlo nunca tinha corrido sozinho: esta foi a primeira execução.");
  return text(JSON.stringify(publicSummary(s), null, 2));
}
