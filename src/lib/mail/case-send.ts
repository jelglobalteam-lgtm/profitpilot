import "server-only";
import { promiseSealOk } from "@/lib/approval-seal";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { recordMailCheck } from "@/lib/automation-log";
import { assertNotPaused, loadPause } from "@/lib/automation-pause";
import { PROMISE_HOURS, openPromise, promiseQuery, promisesNews } from "@/lib/cs-promise";
import { resolveMailbox } from "@/lib/mailbox";
import { parsePhotosLink } from "@/lib/mail/case-photos";
import { MailError, fail, ok, webmailPath, type MailboxCred, type McpResult } from "@/lib/mail/imap-tools";
import { goodsParts, isProtectionFulfillment, shippedFulfillmentStatus } from "@/lib/shipping-protection";
import {
  buildRaw,
  readCustomerMail,
  readThread,
  sentByMessageId,
  smtpSend,
  tidyMailbox,
  type FileAttachment,
} from "@/lib/mail/case-mail";
import { AUTO_TEMPLATE_NUMBERS } from "@/lib/cs-auto-templates";
import { caseStep, type TrialBlock, type TrialStep } from "@/lib/cs-auto-trial-core";
import { AUTONOMY_THRESHOLD } from "@/lib/cs-template-count";
import {
  SECOND_REPLY_WAIT,
  isReplyTemplate,
  replyCaseBlocker,
  replyMailBlocker,
  replyOrderBlocker,
  replyTextBlocker,
} from "@/lib/mail/case-auto-replies";
import {
  autoCaseBlocker,
  autoMailBlocker,
  autoOrderBlocker,
  autoTextBlocker,
  autoTransitBlocker,
  escalatedBlocker,
  type AutoCaseText,
  type AutoContext,
  type AutoOrder,
  type AutoPart,
} from "@/lib/mail/case-auto-core";
import { isEscalatedAt, sameOrder, type Escalation, type EscalationSource } from "@/lib/cs-escalation";
import { offTopic, topicOf } from "@/lib/mail/case-auto-topic";
import {
  AFTER_SEND,
  SENDABLE_STATUSES,
  SEND_CHECKS,
  caseBlocker,
  sendCaseReply,
  senderOf,
  storesOfMailbox,
  threadBlocker,
  type SendCase,
  type SendDeps,
} from "@/lib/mail/case-send-core";

/** Ferramentas case_* do conector MCP: enviar as respostas aprovadas na app, sem abrir o webmail. */

type Json = Record<string, unknown>;
export type StoreGql = (shopDomain: string, query: string, variables: Json) => Promise<unknown>;

export const SHOP_BY_STORE: Record<string, string> = {
  "rivasylt-it": "7ff85d-50.myshopify.com",
  "rivasylt-de": "7ff85d-50.myshopify.com",
  "essenza-vera": "cvdjph-i1.myshopify.com",
  "marlow-and-co": "yx8sb5-0j.myshopify.com",
  "monique-amsterdam": "sgbnis-xr.myshopify.com",
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const date = (v: unknown) => (v instanceof Date ? v : null);

function toSendCase(d: Json, resumedAt: Date | null): SendCase {
  const comp = d.compensation as { status?: string } | null | undefined;
  const promise = d.costPromise as Json | null | undefined;
  return {
    id: String(d._id),
    store: str(d.store),
    status: str(d.status),
    decision: typeof d.decision === "string" ? d.decision : null,
    decidedAt: date(d.decidedAt),
    deletedAt: date(d.deletedAt),
    customerName: str(d.customerName),
    customerEmail: str(d.customerEmail),
    language: str(d.language),
    orderNumber: str(d.orderNumber),
    templateLabel: str(d.templateLabel),
    proposedReply: str(d.proposedReply),
    proposedReplyPt: str(d.proposedReplyPt),
    timeline: Array.isArray(d.timeline) ? (d.timeline as SendCase["timeline"]) : [],
    openedAt: date(d.openedAt),
    lastCustomerEmailAt: date(d.lastCustomerEmailAt),
    compensationStatus: comp?.status ?? null,
    promiseAuthorized: promise
      ? promiseSealOk({ caseId: String(d._id), reply: str(d.proposedReply), maxEur: Number(promise.maxEur), at: date(promise.at) }, str(promise.seal))
      : false,
    cancelSecondDueAt: date(d.cancelSecondDueAt),
    addressAdjusted: (d.addressAdjusted as SendCase["addressAdjusted"]) ?? null,
    attachments: Array.isArray(d.attachments) ? (d.attachments as SendCase["attachments"]) : [],
    sendState: (d.sendState as SendCase["sendState"]) ?? null,
    resumedAt,
    updatedAt: date(d.updatedAt),
  };
}

async function cases() {
  await connectToDatabase();
  return mongoose.connection.db!.collection("cs_cases");
}

function toAutoText(d: Json): AutoCaseText {
  const timeline = Array.isArray(d.timeline) ? (d.timeline as Json[]) : [];
  const words = (e: Json) => `${str(e.emailOriginal)}\n${str(e.emailPt)}`;
  const last = `${str(d.lastCustomerEmailOriginal)}\n${str(d.lastCustomerEmailPt)}`;
  return {
    id: String(d._id),
    orderNumber: str(d.orderNumber),
    issueType: str(d.issueType),
    templateLabel: str(d.templateLabel),
    threat: Boolean(d.threatAt) || Boolean(str(d.threatText)) || d.classification === "vermelho",
    customerText: [last, ...timeline.filter((e) => e.role === "cliente").map(words)].join("\n"),
    allText: [
      ...["complaintReason", "requests", "offered", "decisionQuestion", "managerNote", "proposedReply", "proposedReplyPt"].map((k) => str(d[k])),
      ...timeline.map((e) => `${str(e.summary)}\n${str(e.text)}\n${words(e)}`),
    ].join("\n"),
  };
}

const source = (d: Json): EscalationSource => ({ id: String(d._id), store: str(d.store), orderNumber: str(d.orderNumber) });

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** O que se vê só pela base de dados, com as verificações do template do caso. */
const databaseBlocker = (c: SendCase, ctx: AutoContext, now: Date) =>
  escalatedBlocker(ctx) ?? (isReplyTemplate(ctx.template?.number ?? 0) ? replyCaseBlocker(c, ctx, now) : autoCaseBlocker(c, ctx));

/** Este caso, o template e todos os outros casos do mesmo email ou da mesma encomenda, também apagados. */
async function loadAutoContext(id: string, snapshot?: Json): Promise<AutoContext | null> {
  const col = await cases();
  const d = snapshot ?? ((await col.findOne({ _id: new mongoose.Types.ObjectId(id) })) as Json | null);
  if (!d) return null;
  const templateId = str(d.templateId);
  const t = mongoose.isValidObjectId(templateId)
    ? await mongoose.connection.db!.collection("cs_templates").findOne({
        _id: new mongoose.Types.ObjectId(templateId),
        workspaceId: d.workspaceId as mongoose.Types.ObjectId,
      })
    : null;
  const same: Json[] = [];
  const email = str(d.customerEmail).trim();
  if (email) same.push({ customerEmail: { $regex: `^\\s*${escapeRegex(email)}\\s*$`, $options: "i" } });
  // A numeração repete-se entre lojas: a mesma encomenda só conta na mesma loja Shopify.
  const stores = Object.keys(SHOP_BY_STORE).filter((s) => SHOP_BY_STORE[s] === SHOP_BY_STORE[str(d.store)]);
  for (const n of str(d.orderNumber).match(/\d{3,}/g) ?? []) {
    same.push({ store: { $in: stores }, orderNumber: { $regex: `(^|\\D)${n}(\\D|$)` } });
  }
  const related = same.length
    ? await col.find({ workspaceId: d.workspaceId as mongoose.Types.ObjectId, _id: { $ne: d._id as mongoose.Types.ObjectId }, $or: same }).toArray()
    : [];
  const photos = await mongoose.connection.db!.collection("cs_case_images").countDocuments({
    caseId: d._id as mongoose.Types.ObjectId,
    purpose: { $ne: "resposta" },
  });
  const followUp = d.followUp as { doneAt?: unknown } | null | undefined;
  return {
    template: t
      ? {
          number: Number(t.number),
          autoSend: t.autoSend === true,
          alwaysManual: t.alwaysManual === true,
          deleted: Boolean(t.deletedAt),
          approvedClean: Number(t.approvedClean) || 0,
        }
      : null,
    classification: str(d.classification),
    decisionQuestion: str(d.decisionQuestion),
    managerNote: str(d.managerNote),
    hasCompensation: Boolean(d.compensation),
    hasPfDispute: Boolean(d.pfDispute),
    followUpOpen: (Boolean(followUp) && !followUp!.doneAt) || openPromise(d, new Date()) !== null,
    discountGiven: [d, ...related].some((x) =>
      (Array.isArray(x.timeline) ? (x.timeline as Json[]) : []).some((e) => /20RIVA/i.test(`${str(e.emailOriginal)} ${str(e.summary)} ${str(e.text)}`)),
    ),
    lastEmail: `${str(d.lastCustomerEmailOriginal)}\n${str(d.lastCustomerEmailPt)}`,
    lastOriginal: str(d.lastCustomerEmailOriginal),
    hasPhotos: Boolean(d.photosLink) || photos > 0,
    escalated: [d, ...(related as Json[])].some((x) => !x.deletedAt && isEscalatedAt(x.escalation as Escalation) && sameOrder(source(d), source(x))),
    own: toAutoText(d),
    related: related.map((x) => toAutoText(x as Json)),
  };
}

const AUTO_ORDER_QUERY = `query($q: String!, $address: Boolean!) { orders(first: 5, query: $q) { nodes {
  name email createdAt cancelledAt displayFulfillmentStatus
  refunds(first: 1) { id }
  disputes { status }
  fulfillments(first: 20) { createdAt status displayStatus trackingInfo { number } fulfillmentLineItems(first: 5) { nodes { lineItem { title } } } }
  lineItems(first: 100) { nodes { title unfulfilledQuantity } }
  shippingAddress @include(if: $address) { validationResultSummary }
  events(first: 100, reverse: true) @include(if: $address) { nodes { message } }
} } }`;

/** A encomenda para o envio sem aprovação; null se algo falhar, e então nada sai. `strict` (ensaio): uma ligação falhada lança. */
async function readAutoOrder(gql: StoreGql, store: string, orderNumber: string, address = false, strict = false): Promise<AutoOrder | null> {
  const n = /\d{3,}/.exec(orderNumber)?.[0];
  if (!n || !SHOP_BY_STORE[store]) return null;
  try {
    const res = (await gql(SHOP_BY_STORE[store], AUTO_ORDER_QUERY, { q: `name:#${n}`, address })) as {
      errors?: unknown[];
      data?: {
        orders?: {
          nodes?: Array<{
            name: string;
            email: string | null;
            createdAt: string;
            cancelledAt: string | null;
            displayFulfillmentStatus: string;
            refunds: unknown[];
            disputes: unknown[];
            fulfillments: Array<{ createdAt: string; status: string; displayStatus: string | null; trackingInfo: Array<{ number: string | null }>; fulfillmentLineItems: { nodes: Array<{ lineItem: { title: string } }> } }>;
            lineItems: { nodes: Array<{ title: string; unfulfilledQuantity: number }> };
            shippingAddress?: { validationResultSummary: string | null } | null;
            events?: { nodes: Array<{ message: string }> };
          }>;
        };
      };
    };
    if (strict && res.errors?.length) throw new Error("o Shopify devolveu um erro");
    const o = res.errors?.length ? null : res.data?.orders?.nodes?.find((x) => x.name === `#${n}`);
    if (!o) return null;
    return {
      name: o.name,
      email: o.email ?? "",
      createdAt: new Date(o.createdAt),
      cancelled: Boolean(o.cancelledAt),
      refunded: o.refunds.length > 0,
      anyDispute: o.disputes.length > 0,
      fulfillmentStatus: shippedFulfillmentStatus(o.displayFulfillmentStatus, o.lineItems.nodes),
      fulfillments: o.fulfillments
        .filter((f) => f.status !== "CANCELLED" && !isProtectionFulfillment(f.fulfillmentLineItems.nodes.map((x) => x.lineItem.title)))
        .map((f) => ({
          createdAt: new Date(f.createdAt),
          displayStatus: f.displayStatus ?? "",
          tracking: f.trackingInfo.map((x) => (x.number ?? "").trim()).filter(Boolean),
        })),
      address:
        o.shippingAddress?.validationResultSummary && o.events
          ? {
              warning: o.shippingAddress.validationResultSummary !== "NO_ISSUES",
              asked: o.events.nodes.some((e) => /address confirmation email/i.test(e.message)),
            }
          : undefined,
    };
  } catch (e) {
    if (strict) throw e;
    return null;
  }
}

/** Estado da entrega de cada parte na PrimeFlow; null se não se conseguiu ler tudo. `strict` (ensaio): uma ligação falhada lança. */
async function readAutoParts(gql: StoreGql, store: string, orderNumber: string, strict = false): Promise<AutoPart[] | null> {
  try {
    // Só aqui: o módulo da PrimeFlow já importa este.
    const { orderParts } = await import("@/lib/primeflow");
    const { parts, complete } = await orderParts(store, orderNumber, gql);
    if (!complete || !parts.length) return null;
    return goodsParts(parts)
      .filter((p) => !/cancel/i.test(p.status))
      .map((p) => {
        // «22-12-2026 08:24 : Shipment ... · 2026-12-22 07:24:09» (a segunda hora é UTC).
        const utc = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\s*$/.exec(p.lastUpdate);
        const local = /^\s*(\d{2})-(\d{2})-\d{4}/.exec(p.lastUpdate);
        return {
          status: p.status,
          tracking: p.tracking,
          localTracking: p.localTracking,
          event: utc ? new Date(`${utc[1]}T${utc[2]}Z`) : null,
          eventText: p.lastUpdate,
          day: local ? { day: Number(local[1]), month: Number(local[2]) } : null,
        };
      });
  } catch (e) {
    if (strict) throw e;
    return null;
  }
}

async function loadAttachments(caseId: string, list: SendCase["attachments"]): Promise<FileAttachment[]> {
  if (!list.length) return [];
  const col = mongoose.connection.db!.collection("cs_case_images");
  const out: FileAttachment[] = [];
  for (const a of list) {
    const doc = await col.findOne({
      _id: new mongoose.Types.ObjectId(String(a.imageId)),
      caseId: new mongoose.Types.ObjectId(caseId),
    });
    const data = doc?.data as { buffer?: Uint8Array } | Buffer | undefined;
    const content = data ? Buffer.from(Buffer.isBuffer(data) ? data : (data.buffer ?? [])) : Buffer.alloc(0);
    if (!content.length) throw new MailError(`O anexo «${a.name || "sem nome"}» não está guardado na app.`);
    out.push({ filename: a.name || str(doc?.name) || "anexo.jpg", content, contentType: str(doc?.contentType) || undefined });
  }
  return out;
}

function liveDeps(gql: StoreGql): SendDeps {
  const creds = new Map<string, Promise<MailboxCred>>();
  const cred = (mailbox: string) => {
    if (!creds.has(mailbox)) creds.set(mailbox, resolveMailbox(mailbox));
    return creds.get(mailbox)!;
  };
  let raw: Buffer | null = null;

  return {
    async loadCase(id) {
      if (!mongoose.isValidObjectId(id)) return null;
      const d = await (await cases()).findOne({ _id: new mongoose.Types.ObjectId(id) });
      return d ? toSendCase(d as Json, (await loadPause("emails_envio")).resumedAt) : null;
    },
    async autoGate(c, now) {
      const ctx = await loadAutoContext(c.id);
      let order: AutoOrder | null = null;
      return {
        templateNumber: ctx?.template?.number ?? 0,
        async beforeMailbox() {
          if (!ctx) return "não foi possível ler o caso.";
          const why = databaseBlocker(c, ctx, now);
          if (why) return why;
          const number = ctx.template!.number;
          if (isReplyTemplate(number)) {
            order = await readAutoOrder(gql, c.store, c.orderNumber, number === 49);
            const parts = order?.fulfillments.length ? await readAutoParts(gql, c.store, c.orderNumber) : null;
            return replyOrderBlocker(c, number, order, parts, now) ?? replyTextBlocker(c, number);
          }
          order = await readAutoOrder(gql, c.store, c.orderNumber);
          const n = ctx.template!.number;
          const bad = autoOrderBlocker(c, order, now, n);
          if (bad) return bad;
          const parts = await readAutoParts(gql, c.store, c.orderNumber);
          return (
            autoTransitBlocker(order!, parts, now) ??
            autoTextBlocker(c, order!, n === 13 ? { parts: parts!, discountGiven: ctx.discountGiven, now } : undefined)
          );
        },
        async withThread(t) {
          const mail = await readCustomerMail(await cred(senderOf(c.store)!.mailbox), c.customerEmail.trim());
          const number = ctx!.template!.number;
          if (isReplyTemplate(number)) return replyMailBlocker(c, number, t, mail, now);
          return autoMailBlocker(c, ctx!, t, mail, order!);
        },
      };
    },
    readThread: async (mailbox, email) => readThread(await cred(mailbox), email),
    sentByMessageId: async (mailbox, id) => sentByMessageId(await cred(mailbox), id),
    async readOrder(store, orderNumber) {
      const name = /#?\d{3,}/.exec(orderNumber)?.[0];
      if (!name || !SHOP_BY_STORE[store]) return null;
      const wanted = `#${name.replace("#", "")}`;
      try {
        const res = (await gql(
          SHOP_BY_STORE[store],
          `query($q: String!) { orders(first: 5, query: $q) { nodes { name email cancelledAt disputes { status } } } }`,
          { q: `name:${wanted}` },
        )) as {
          data?: { orders?: { nodes?: Array<{ name: string; email?: string | null; cancelledAt: string | null; disputes?: Array<{ status: string }> }> } };
          errors?: Array<{ message: string }>;
        };
        const order = res.data?.orders?.nodes?.find((o) => o.name === wanted);
        if (!order) {
          return { openDispute: false, note: `Aviso: ${wanted} não foi lida no Shopify${res.errors?.[0] ? ` (${res.errors[0].message})` : ""}.` };
        }
        return {
          openDispute: (order.disputes ?? []).some((x) => /NEEDS_RESPONSE|UNDER_REVIEW/i.test(x.status)),
          note: order.cancelledAt ? `Aviso: ${wanted} está cancelada no Shopify.` : undefined,
          email: order.email ?? null,
        };
      } catch (e) {
        return { openDispute: false, note: `Aviso: não foi possível ler ${wanted} no Shopify (${e instanceof Error ? e.message : "erro"}).` };
      }
    },
    async reserve(c, messageId, now, allowUncertain) {
      const free: Json[] = [
        { "sendState.messageId": { $ne: messageId } },
        { "sendState.stage": "falhou" },
        ...(allowUncertain
          ? [{ "sendState.stage": "a_enviar", "sendState.at": { $lte: new Date(now.getTime() - 10 * 60_000) } }]
          : []),
      ];
      const r = await (await cases()).updateOne(
        {
          _id: new mongoose.Types.ObjectId(c.id),
          // Sem aprovação, o caso tem de estar tal como foi lido e o template ainda ligado (visto há instantes).
          ...(c.auto ? { decision: null, updatedAt: c.updatedAt ?? null, deletedAt: null } : { decision: c.decision, decidedAt: c.decidedAt }),
          status: c.status,
          proposedReply: c.proposedReply,
          $or: free,
        },
        { $set: { sendState: { stage: "a_enviar", messageId, at: now, error: "" } } },
      );
      return r.modifiedCount === 1;
    },
    async release(id, messageId, error, now) {
      await (await cases()).updateOne(
        { _id: new mongoose.Types.ObjectId(id), "sendState.messageId": messageId, "sendState.stage": "a_enviar" },
        { $set: { sendState: { stage: "falhou", messageId, at: now, error } } },
      );
    },
    async send(mail, attachments, caseId) {
      try {
        const files = await loadAttachments(caseId, attachments);
        raw = await buildRaw(mail, files);
        const box = await cred(mail.from.address);
        await assertNotPaused("emails_envio");
        return await smtpSend(box, raw, mail.to);
      } catch (e) {
        // smtpSend nunca lança: um erro aqui é anterior ao envio.
        return { ok: false, certain: true, error: e instanceof Error ? e.message : "erro" };
      }
    },
    async finish(c, messageId, after, summary, now) {
      const set: Json = {
        status: AFTER_SEND[after].status,
        updatedAt: now,
        decisionQuestion: "",
        sendState: { $literal: { stage: "enviado", messageId, at: now, error: "" } },
        timeline: {
          $concatArrays: [
            { $ifNull: ["$timeline", []] },
            [
              {
                at: now,
                n: { $add: [{ $size: { $ifNull: ["$timeline", []] } }, 1] },
                role: "nos",
                summary: { $literal: summary },
                emailOriginal: { $literal: c.proposedReply.trim() },
                emailPt: { $literal: c.proposedReplyPt.trim() },
              },
            ],
          ],
        },
      };
      // Os anexos seguiram com esta resposta: não voltam a sair com a próxima (os ficheiros ficam em cs_case_images).
      if (c.attachments.length) set.attachments = { $literal: [] };
      if (c.addressAdjusted?.done && !c.addressAdjusted.customerNotifiedAt && /morada/i.test(c.templateLabel)) {
        set["addressAdjusted.customerNotifiedAt"] = now;
      }
      if (c.auto && !promisesNews(c.proposedReply)) {
        // O seguimento prometido fica feito; sem isto a rotina voltava a propor o mesmo.
        set.followUp = { $cond: [{ $eq: [{ $type: "$followUp" }, "object"] }, { $mergeObjects: ["$followUp", { doneAt: now }] }, "$$REMOVE"] };
      }
      if (c.autoTemplate === 18) {
        // A 2.ª resposta fica marcada logo no envio da 1.ª (ficheiro 22, ponto 3b).
        const dueAt = new Date(now.getTime() + SECOND_REPLY_WAIT);
        set.cancelSecondDueAt = dueAt;
        set.followUp = {
          $literal: {
            theme: `cancelamento ${c.orderNumber}`,
            reason: "1.ª resposta de cancelamento; 2.ª resposta 2 h 30 depois do envio da 1.ª (3b)",
            known: true,
            proposedAt: now,
            dueAt,
            doneAt: null,
          },
        };
      }
      const col = await cases();
      let last: unknown;
      for (let i = 0; i < 3; i++) {
        try {
          await col.updateOne({ _id: new mongoose.Types.ObjectId(c.id), "sendState.messageId": messageId }, [{ $set: set }]);
          return;
        } catch (e) {
          last = e;
          await new Promise((r) => setTimeout(r, 400 * (i + 1)));
        }
      }
      throw new MailError(
        `O email SAIU, mas não foi possível registá-lo no caso (${last instanceof Error ? last.message : "erro"}). Não repetir o envio: a execução seguinte confirma em Enviados e regista.`,
      );
    },
    async hasOpenMiaRequest(caseId) {
      const open = await mongoose.connection.db!
        .collection("cs_mia_messages")
        .findOne({ caseId: { $in: [new mongoose.Types.ObjectId(caseId), caseId] }, status: "enviada", deletedAt: null }, { projection: { _id: 1 } });
      return Boolean(open);
    },
    async tidy(c, mail, received, folder) {
      const { notes, path, moved } = await tidyMailbox(await cred(senderOf(c.store)!.mailbox), mail ? raw : null, received, folder);
      if (path || moved.size) {
        const col = await cases();
        const _id = new mongoose.Types.ObjectId(c.id);
        const doc = await col.findOne({ _id }, { projection: { emailLink: 1, photosLink: 1 } });
        const move = (url: string, to: string) => url.replace(/^(https:\/\/mail\.hostinger\.com\/\d+\/).*$/, (_, box: string) => box + to);
        const set: Json = {};
        if (path && str(doc?.emailLink)) set.emailLink = move(str(doc?.emailLink), path);
        const photos = doc?.photosLink as { url?: string } | null | undefined;
        // As fotografias podem estar noutro email: segue-se esse, que também pode ter mudado de pasta agora.
        const at = parsePhotosLink(photos?.url);
        const to = (at && moved.get(webmailPath(at.folder, at.uid))) ?? (photos?.url === doc?.emailLink ? path : null);
        if (photos?.url && to) set["photosLink.url"] = move(photos.url, to);
        if (Object.keys(set).length) await col.updateOne({ _id }, { $set: set });
      }
      return notes;
    },
  };
}

/** Os cancelamentos esperam 4 h e 2 h 30 antes de sair: no ensaio conta o que sairia passada essa espera. */
const TRIAL_WAIT_MS = 4 * 3_600_000;

/**
 * Ensaio: esta proposta teria saído sozinha, com o envio automático do template ligado? Faz as mesmas verificações do
 * envio, sem parar na primeira que retém, e nunca envia nem grava. `d` é o caso como estava antes da decisão.
 * null: o template não tem verificações preparadas. Lança se uma ligação falhar.
 */
export async function trialCase(d: Json, gql: StoreGql, now: Date): Promise<{ templateNumber: number; blocks: TrialBlock[] } | null> {
  await connectToDatabase();
  const id = String(d._id);
  const loaded = await loadAutoContext(id, d);
  const template = loaded?.template;
  if (!loaded || !template || template.deleted || template.alwaysManual || !AUTO_TEMPLATE_NUMBERS.includes(template.number)) return null;
  const n = template.number;
  const ctx: AutoContext = { ...loaded, template: { ...template, autoSend: true, approvedClean: Math.max(template.approvedClean, AUTONOMY_THRESHOLD) } };
  const c = toSendCase({ ...d, decision: null }, null);
  const blocks: TrialBlock[] = [];
  const add = (step: TrialStep, why: string | null) => {
    if (why && !blocks.some((b) => b.why === why)) blocks.push({ step, why });
  };
  const isReply = isReplyTemplate(n);
  const later = isReply ? new Date(now.getTime() + TRIAL_WAIT_MS) : now;

  const topic = n !== 49 && (isReply || !ctx.followUpOpen) && ctx.lastOriginal.trim() ? offTopic(ctx.lastOriginal, topicOf(n), c) : null;
  add("cliente", topic);
  const why = databaseBlocker(c, ctx, later);
  if (why) add(caseStep(why), why);

  const hasOrder = /\d{3,}/.test(c.orderNumber);
  const order = hasOrder ? await readAutoOrder(gql, c.store, c.orderNumber, n === 49, true) : null;
  // O n.º 49 só sai com a encomenda por expedir: não precisa da entrega.
  const parts = order?.fulfillments.length && n !== 49 ? await readAutoParts(gql, c.store, c.orderNumber, true) : null;
  if (isReply) {
    add("encomenda", replyOrderBlocker(c, n, order, parts, later));
    add("texto", replyTextBlocker(c, n));
  } else {
    add("encomenda", autoOrderBlocker(c, order, now, n));
    if (order) {
      if (order.fulfillments.length) add("encomenda", autoTransitBlocker(order, parts, now));
      add("texto", autoTextBlocker(c, order, n === 13 ? { parts: parts ?? [], discountGiven: ctx.discountGiven, now } : undefined));
    }
  }

  const sending: SendCase = { ...c, auto: true, decision: "aprovado", decidedAt: c.updatedAt ?? null };
  const checked = new Set(["shopify"]);
  add("caso", caseBlocker(sending, later, checked));
  const sender = senderOf(c.store);
  if (sender) {
    const cred = await resolveMailbox(sender.mailbox);
    const email = c.customerEmail.trim();
    const thread = await readThread(cred, email);
    add("caixa", threadBlocker(sending, thread, checked));
    const mail = await readCustomerMail(cred, email);
    if (isReply) add("caixa", replyMailBlocker(c, n, thread, mail, later));
    else if (order) add("caixa", autoMailBlocker(c, ctx, thread, mail, order));
  }
  return { templateNumber: n, blocks };
}

/** Propostas por aprovar de um template com envio automático ligado, mais antigas primeiro. */
async function autoCases(stores: string[]): Promise<Json[]> {
  const templates = await mongoose.connection.db!
    .collection("cs_templates")
    .find({ number: { $in: [...AUTO_TEMPLATE_NUMBERS] }, autoSend: true, alwaysManual: { $ne: true }, deletedAt: null })
    .toArray();
  if (!templates.length) return [];
  return (await cases())
    .find({
      store: { $in: stores },
      templateId: { $in: templates.map((t) => String(t._id)) },
      decision: null,
      status: "para_aprovar",
      deletedAt: null,
    })
    .sort({ updatedAt: 1 })
    .limit(30)
    .toArray();
}

const approvedCases = async (stores: string[]) =>
  (await cases())
    .find({ store: { $in: stores }, decision: { $in: ["aprovado", "aprovado_com_edicao"] }, status: { $in: SENDABLE_STATUSES }, deletedAt: null })
    .sort({ decidedAt: 1 })
    .limit(100)
    .toArray();

/** O que a tarefa dos envios confirma sozinha antes de enviar: não é razão para esperar. */
const CONFIRMED_BY_TASK = new Set(["shopify", "anexo"]);

/** Um pouco menos de 3 horas: a tarefa grava a prova uns minutos depois da hora marcada. */
const RETRY_MS = 2.75 * 3_600_000;

/**
 * Há trabalho para a tarefa dos envios? O que a tarefa já viu e deixou ficar (`lastRunAt`, última execução com
 * prova) espera por outra coisa, como um email novo do cliente: as aprovadas voltam a contar de 3 em 3 horas, as propostas sem aprovação e
 * as promessas vencidas não. Só lê.
 */
export async function sendWork(lastRunAt: Date, now: Date): Promise<string[]> {
  const stores = Object.keys(SHOP_BY_STORE);
  const col = await cases();
  const { resumedAt } = await loadPause("emails_envio");
  const [approved, auto, promised] = await Promise.all([approvedCases(stores), autoCases(stores), col.find({ ...promiseQuery(now), store: { $in: stores } }).toArray()]);
  const out: string[] = [];
  const ready = approved.map((d) => toSendCase(d as Json, resumedAt)).filter((c) => caseBlocker(c, now, CONFIRMED_BY_TASK) === null);
  const seen = (c: SendCase) => c.decidedAt! <= lastRunAt && now.getTime() - lastRunAt.getTime() < RETRY_MS && caseBlocker(c, lastRunAt, CONFIRMED_BY_TASK) === null;
  if (ready.some((c) => !seen(c))) out.push("respostas aprovadas por enviar");
  for (const d of auto) {
    const c = toSendCase(d, resumedAt);
    const ctx = await loadAutoContext(c.id);
    if (!ctx) throw new Error("não foi possível ler um caso");
    if (databaseBlocker(c, ctx, now) !== null) continue;
    const isNew = !(c.updatedAt && c.updatedAt <= lastRunAt);
    // Também conta a que só agora chegou à hora mínima.
    if (isNew || databaseBlocker(c, ctx, lastRunAt) !== null) {
      out.push("respostas que podem sair sem aprovação");
      break;
    }
  }
  const late = promised.map((d) => openPromise(d as Json, now)).filter((p) => p && p.state !== "em_dia" && !p.prepared);
  if (late.some((p) => p!.dueAt > lastRunAt)) out.push("promessa a um cliente com o prazo passado");
  return out;
}

/** As que podem sair e as que ficam, com o motivo. */
async function autoPending(stores: string[]): Promise<string> {
  const docs = await autoCases(stores);
  if (!docs.length) return "";
  const lines: string[] = [];
  for (const d of docs) {
    const c = toSendCase(d as Json, (await loadPause("emails_envio")).resumedAt);
    const ctx = await loadAutoContext(c.id);
    const why = ctx ? databaseBlocker(c, ctx, new Date()) : "não foi possível ler o caso.";
    lines.push(`[${c.id}] ${c.orderNumber || "sem encomenda"} · ${c.customerName} · ${c.store} · ${why ? `FICA PARA APROVAÇÃO: ${why}` : "pode sair sozinha: case_reply_send com auto=true"}`);
  }
  return `\n\nSem aprovação (template com envio automático ligado):\n${lines.join("\n")}`;
}

const DELIVERED = /^(fulfilled|delivered)$/i;

/**
 * Promessas de notícias com o prazo passado, para a rotina da loja escrever ao cliente. A que já foi entregue
 * (todas as partes, na PrimeFlow) fecha-se aqui; as outras só se fecham com um novo email nosso.
 */
async function promisesPending(stores: string[], gql: StoreGql, now: Date): Promise<string> {
  const col = await cases();
  const docs = await col.find({ ...promiseQuery(now), store: { $in: stores } }).toArray();
  const late = docs
    .map((d) => ({ d: d as Json, p: openPromise(d as Json, now) }))
    .filter((x) => x.p && x.p.state !== "em_dia")
    .sort((a, b) => a.p!.dueAt.getTime() - b.p!.dueAt.getTime());
  if (!late.length) return "";
  const lines: string[] = [];
  let reads = 0;
  for (const { d, p } of late) {
    const order = str(d.orderNumber);
    // No máximo 8 leituras da PrimeFlow por chamada; as que sobram continuam na lista.
    if (!p!.prepared && (order.match(/\d{3,}/g) ?? []).length === 1 && reads < 8) {
      reads++;
      const parts = await readAutoParts(gql, str(d.store), order);
      if (parts?.length && parts.every((x) => DELIVERED.test(x.status.trim()))) {
        await col.updateOne({ _id: d._id as mongoose.Types.ObjectId }, { $set: { promiseClosed: { at: now, reason: "entrega confirmada na PrimeFlow" } } });
        continue;
      }
    }
    const hours = Math.floor((now.getTime() - p!.at.getTime()) / 3_600_000);
    const what = p!.prepared ? "resposta já preparada, por aprovar ou enviar" : "SEM RESPOSTA PREPARADA: a rotina da loja lê o estado e escreve a proposta";
    lines.push(`[${String(d._id)}] ${order || "sem encomenda"} · ${str(d.customerName)} · ${str(d.store)} · prometemos notícias há ${hours} h · ${what}`);
  }
  return lines.length ? `\n\nPromessas de notícias com mais de ${PROMISE_HOURS} h (só um novo email ao cliente ou a entrega as fecha):\n${lines.join("\n")}` : "";
}

async function pending(args: Json, gql: StoreGql): Promise<McpResult> {
  const mailbox = str(args.mailbox).trim();
  const stores = mailbox.includes("@") ? storesOfMailbox(mailbox) : mailbox ? [mailbox] : Object.keys(SHOP_BY_STORE);
  if (!stores.length || stores.some((s) => !SHOP_BY_STORE[s])) return fail(`Caixa ou loja desconhecida: ${mailbox}.`);
  const docs = await approvedCases(stores);
  const now = new Date();
  const { resumedAt } = await loadPause("emails_envio");
  // As tarefas das lojas pedem só a caixa delas: isso não prova que os envios correram.
  if (!mailbox) await recordMailCheck(now);
  const auto = (await autoPending(stores)) + (await promisesPending(stores, gql, now));
  if (!docs.length) return ok(`Nenhuma resposta aprovada por enviar.${auto}`);
  const lines = docs.map((d) => {
    const c = toSendCase(d as Json, resumedAt);
    const hours = c.decidedAt ? Math.floor((now.getTime() - c.decidedAt.getTime()) / 3_600_000) : "?";
    const why = caseBlocker(c, now);
    return `[${c.id}] ${c.orderNumber || "sem encomenda"} · ${c.customerName} · ${c.store} · aprovada há ${hours} h · ${why ? `RETIDA: ${why}` : "pronta a enviar"}`;
  });
  return ok(`${docs.length} resposta(s) aprovada(s) por enviar, mais antigas primeiro:\n${lines.join("\n")}${auto}`);
}

export const CASE_TOOLS = [
  {
    name: "case_replies_pending",
    description:
      "Respostas a clientes já aprovadas pelo Emanuel na app e ainda por enviar, mais antigas primeiro, com o motivo das que estão retidas. " +
      "'mailbox' opcional: endereço da caixa (ex. info@rivasylt.it) ou chave da loja (ex. essenza-vera). " +
      "No fim lista à parte as que podem sair sem aprovação (auto=true), por o template ter o envio automático ligado, " +
      "e as promessas de voltar a escrever ao cliente com o prazo passado. Não envia nada.",
    inputSchema: { type: "object", properties: { mailbox: { type: "string" } } },
  },
  {
    name: "case_reply_send",
    description:
      "Envia a resposta aprovada de um caso, no fio do último email do cliente, sem abrir o webmail. Se o cliente nunca escreveu para a caixa, sai um " +
      "email novo (assunto com o número da encomenda), só para o email da encomenda no Shopify ou com checked «endereco». Só sai o texto guardado no caso, só com a " +
      "aprovação do Emanuel e só para o cliente do caso: não aceita texto nem destinatário. Retém, com o motivo, se o cliente escreveu depois da " +
      "aprovação, se há um email por ler, compensação por executar, disputa aberta, marcador por preencher, anexo em falta, texto cortado ou já enviado. " +
      "Depois regista na cronologia, muda o estado, guarda a cópia em Enviados e arruma o email. " +
      "'after': a_aguardar_cliente (omissão), a_aguardar_fornecedor, respondido ou disputas_e_reembolsos. Com um pedido à Mia deste caso ainda sem resposta, a_aguardar_cliente passa a a_aguardar_fornecedor. " +
      "'checked': confirmações feitas por quem chama, só depois de as fazer: «shopify» (aprovação com mais de 48 h ou texto com data de expedição), " +
      "«anexo» (o texto fala de um anexo do cliente), «emails» (o email por ler está coberto pela resposta), «enviados» (o outro email enviado não substitui esta resposta), " +
      "«endereco» (o cliente nunca escreveu e o endereço do caso, diferente do da encomenda, foi conferido). " +
      "'auto' true: resposta sem aprovação de um template com envio automático ligado na app; o código confere tudo (nunca sai a quem pediu cancelamento, " +
      "com ameaça, reembolso, disputa, compensação ou texto fora do template) e, na dúvida, fica para aprovação; 'checked' não conta. " +
      "Sem confirm=true só mostra o que sairia.",
    inputSchema: {
      type: "object",
      properties: {
        case_id: { type: "string" },
        after: { type: "string", enum: Object.keys(AFTER_SEND) },
        checked: { type: "array", items: { type: "string", enum: [...SEND_CHECKS] } },
        auto: { type: "boolean" },
        confirm: { type: "boolean" },
      },
      required: ["case_id"],
    },
  },
];

export async function callCaseTool(name: string, args: Json, gql: StoreGql): Promise<McpResult> {
  try {
    if (name === "case_replies_pending") return await pending(args, gql);
    if (name === "case_reply_send") {
      const r = await sendCaseReply(liveDeps(gql), {
        caseId: str(args.case_id),
        after: str(args.after) || undefined,
        checked: Array.isArray(args.checked) ? args.checked.map(String) : [],
        auto: args.auto === true,
        confirm: args.confirm === true,
      });
      return r.sent || r.preview ? ok(r.message) : fail(r.message);
    }
    return fail(`Ferramenta desconhecida: ${name}`);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Erro no envio.");
  }
}
