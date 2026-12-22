import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { assertNotPaused, loadPause } from "@/lib/automation-pause";
import { resolveMailbox } from "@/lib/mailbox";
import { MailError, fail, ok, type MailboxCred, type McpResult } from "@/lib/mail/imap-tools";
import {
  buildRaw,
  readThread,
  sentByMessageId,
  smtpSend,
  tidyMailbox,
  type FileAttachment,
} from "@/lib/mail/case-mail";
import {
  AFTER_SEND,
  SENDABLE_STATUSES,
  SEND_CHECKS,
  caseBlocker,
  sendCaseReply,
  senderOf,
  storesOfMailbox,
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
    cancelSecondDueAt: date(d.cancelSecondDueAt),
    addressAdjusted: (d.addressAdjusted as SendCase["addressAdjusted"]) ?? null,
    attachments: Array.isArray(d.attachments) ? (d.attachments as SendCase["attachments"]) : [],
    sendState: (d.sendState as SendCase["sendState"]) ?? null,
    resumedAt,
  };
}

async function cases() {
  await connectToDatabase();
  return mongoose.connection.db!.collection("cs_cases");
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
      return d ? toSendCase(d as Json, (await loadPause()).resumedAt) : null;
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
          decision: c.decision,
          decidedAt: c.decidedAt,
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
        await assertNotPaused();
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
    async tidy(c, mail, received, folder) {
      const { notes, path } = await tidyMailbox(await cred(senderOf(c.store)!.mailbox), mail ? raw : null, received, folder);
      if (path) {
        const col = await cases();
        const _id = new mongoose.Types.ObjectId(c.id);
        const doc = await col.findOne({ _id }, { projection: { emailLink: 1, photosLink: 1 } });
        const move = (url: string) => url.replace(/^(https:\/\/mail\.hostinger\.com\/\d+\/).*$/, `$1${path}`);
        const set: Json = {};
        if (str(doc?.emailLink)) set.emailLink = move(str(doc?.emailLink));
        const photos = doc?.photosLink as { url?: string } | null | undefined;
        // As fotografias podem estar noutro email: só se atualiza quando apontavam para o mesmo.
        if (photos?.url && photos.url === doc?.emailLink) set["photosLink.url"] = move(photos.url);
        if (Object.keys(set).length) await col.updateOne({ _id }, { $set: set });
      }
      return notes;
    },
  };
}

async function pending(args: Json): Promise<McpResult> {
  const mailbox = str(args.mailbox).trim();
  const stores = mailbox.includes("@") ? storesOfMailbox(mailbox) : mailbox ? [mailbox] : Object.keys(SHOP_BY_STORE);
  if (!stores.length || stores.some((s) => !SHOP_BY_STORE[s])) return fail(`Caixa ou loja desconhecida: ${mailbox}.`);
  const docs = await (await cases())
    .find({
      store: { $in: stores },
      decision: { $in: ["aprovado", "aprovado_com_edicao"] },
      status: { $in: SENDABLE_STATUSES },
      deletedAt: null,
    })
    .sort({ decidedAt: 1 })
    .limit(100)
    .toArray();
  const now = new Date();
  const { resumedAt } = await loadPause();
  if (!docs.length) return ok("Nenhuma resposta aprovada por enviar.");
  const lines = docs.map((d) => {
    const c = toSendCase(d as Json, resumedAt);
    const hours = c.decidedAt ? Math.floor((now.getTime() - c.decidedAt.getTime()) / 3_600_000) : "?";
    const why = caseBlocker(c, now);
    return `[${c.id}] ${c.orderNumber || "sem encomenda"} · ${c.customerName} · ${c.store} · aprovada há ${hours} h · ${why ? `RETIDA: ${why}` : "pronta a enviar"}`;
  });
  return ok(`${docs.length} resposta(s) aprovada(s) por enviar, mais antigas primeiro:\n${lines.join("\n")}`);
}

export const CASE_TOOLS = [
  {
    name: "case_replies_pending",
    description:
      "Respostas a clientes já aprovadas pelo Emanuel na app e ainda por enviar, mais antigas primeiro, com o motivo das que estão retidas. " +
      "'mailbox' opcional: endereço da caixa (ex. info@rivasylt.it) ou chave da loja (ex. essenza-vera). Só leitura.",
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
      "'after': a_aguardar_cliente (omissão), a_aguardar_fornecedor, respondido ou disputas_e_reembolsos. " +
      "'checked': confirmações feitas por quem chama, só depois de as fazer: «shopify» (aprovação com mais de 48 h ou texto com data de expedição), " +
      "«anexo» (o texto fala de um anexo do cliente), «emails» (o email por ler está coberto pela resposta), «enviados» (o outro email enviado não substitui esta resposta), " +
      "«endereco» (o cliente nunca escreveu e o endereço do caso, diferente do da encomenda, foi conferido). " +
      "Sem confirm=true só mostra o que sairia.",
    inputSchema: {
      type: "object",
      properties: {
        case_id: { type: "string" },
        after: { type: "string", enum: Object.keys(AFTER_SEND) },
        checked: { type: "array", items: { type: "string", enum: [...SEND_CHECKS] } },
        confirm: { type: "boolean" },
      },
      required: ["case_id"],
    },
  },
];

export async function callCaseTool(name: string, args: Json, gql: StoreGql): Promise<McpResult> {
  try {
    if (name === "case_replies_pending") return await pending(args);
    if (name === "case_reply_send") {
      const r = await sendCaseReply(liveDeps(gql), {
        caseId: str(args.case_id),
        after: str(args.after) || undefined,
        checked: Array.isArray(args.checked) ? args.checked.map(String) : [],
        confirm: args.confirm === true,
      });
      return r.sent || r.preview ? ok(r.message) : fail(r.message);
    }
    return fail(`Ferramenta desconhecida: ${name}`);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Erro no envio.");
  }
}
