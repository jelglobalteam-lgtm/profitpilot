import "server-only";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { connectToDatabase } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { CsInvoice } from "@/models/CsInvoice";
import { CsMiaLedgerNote } from "@/models/CsMiaLedgerNote";
import { WhatsAppDocument } from "@/models/WhatsAppDocument";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { AGENCY_WHATSAPP_FROM, MIA_INVOICES_FROM } from "@/lib/cs-invoices";
import { parseAgencyInvoicePdf } from "@/lib/agency-invoice-pdf";
import { parseWhatsAppExport } from "@/lib/cs-whatsapp";
import { parseMiaInvoicePdf, parseMiaLedgerLine } from "@/lib/mia-invoice-pdf";

/**
 * Faturas e saldos da Mia lidos do WhatsApp, sem passos à mão:
 * - cada PDF de fatura (solto ou dentro de uma conversa exportada) passa a uma fatura na app;
 * - cada mensagem de saldo ("All left ...") é guardada com a conta refeita;
 * - cada recarga que a Mia diz ter creditado ("N＄=X€") passa a uma recarga "segundo a Mia".
 * - cada PDF de fatura da agência de Google Ads passa a uma fatura da agência, com conta e período por linha.
 * Nada aqui aceita como certo o que se escreve nos grupos: a conferência compara tudo (cs-invoices.ts).
 */

export type MiaSyncResult = { faturas: number; saldos: number; recargas: number; agencia: number };

const scopeDay = `${MIA_INVOICES_FROM.slice(0, 4)}-${MIA_INVOICES_FROM.slice(4, 6)}-${MIA_INVOICES_FROM.slice(6, 8)}`;
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** Grava uma fatura lida de um PDF. Não muda faturas já registadas (à mão ou antes): só lhes junta o intervalo e a descrição. */
async function saveInvoice(wid: mongoose.Types.ObjectId, text: string): Promise<boolean> {
  const f = parseMiaInvoicePdf(text);
  if (!f || !f.issueDate || f.issueDate < scopeDay) return false;
  const r = await CsInvoice.updateOne(
    { workspaceId: wid, kind: "mia_imposto", number: f.number, deletedAt: null },
    {
      $set: { rangeText: f.rangeText, label: f.label, credits: f.credits, storeName: f.storeName },
      $setOnInsert: {
        issueDate: new Date(`${f.issueDate}T00:00:00Z`),
        currency: "EUR",
        amount: f.amount,
        quantity: f.quantity,
        orderFrom: f.orderFrom,
        orderTo: f.orderTo,
        paid: false,
        source: "whatsapp",
        notes:
          `Lida do PDF enviado no WhatsApp. Intervalo ${f.rangeText || "sem intervalo"}.` +
          (f.credits.length ? ` Créditos na própria fatura: ${f.credits.map((c) => c.toFixed(2)).join(" + ")} €.` : "") +
          (f.arithmeticGap ? ` A conta escrita no PDF não bate certo (${f.arithmeticGap.toFixed(2)} €).` : ""),
      },
    },
    { upsert: true },
  );
  return r.upsertedCount > 0;
}

/** Grava uma fatura da agência lida de um PDF. Fica por pagar até o Emanuel a marcar como paga (confirmada no extrato). */
async function saveAgencyInvoice(wid: mongoose.Types.ObjectId, text: string): Promise<boolean> {
  const f = parseAgencyInvoicePdf(text);
  if (!f || !f.issueDate || f.amount == null || f.issueDate < AGENCY_WHATSAPP_FROM) return false;
  const day = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`) : null);
  const r = await CsInvoice.updateOne(
    { workspaceId: wid, kind: "agencia_google", number: f.number, deletedAt: null },
    {
      $setOnInsert: {
        issueDate: day(f.issueDate),
        dueDate: day(f.dueDate),
        currency: f.currency,
        amount: f.amount,
        periodFrom: day(f.periodFrom),
        periodTo: day(f.periodTo),
        lines: f.lines,
        paid: false,
        source: "whatsapp",
        notes: "Lida do PDF enviado no WhatsApp. Marcar como paga só depois de ver o pagamento no extrato do banco.",
      },
    },
    { upsert: true },
  );
  return r.upsertedCount > 0;
}

/** Grava uma mensagem de saldo e as recargas que traz. Devolve quantos saldos e recargas novos. */
async function saveLedger(wid: mongoose.Types.ObjectId, text: string, at: Date): Promise<{ saldos: number; recargas: number }> {
  const l = parseMiaLedgerLine(text);
  if (!l || dayKey(at) < scopeDay) return { saldos: 0, recargas: 0 };
  // A mesma mensagem pode chegar pela exportação (hora local) e pela ponte (UTC): a chave usa o dia e o texto.
  const sourceKey = `${dayKey(at)}|${hash(text.replace(/\s+/g, " ").trim())}`;
  const r = await CsMiaLedgerNote.updateOne(
    { workspaceId: wid, sourceKey },
    { $setOnInsert: { at, expr: l.expr ?? "", stated: l.stated, computed: l.computed, deposits: l.deposits } },
    { upsert: true },
  );
  let recargas = 0;
  if (r.upsertedCount > 0) {
    for (const [i, d] of l.deposits.entries()) {
      for (let k = 0; k < d.times; k++) {
        const number = `Recarga segundo a Mia ${dayKey(at)} ${d.usd} USD (${sourceKey.slice(11, 19)}-${i}-${k})`;
        const rr = await CsInvoice.updateOne(
          { workspaceId: wid, kind: "mia_recarga", number, deletedAt: null },
          {
            $setOnInsert: {
              issueDate: at,
              currency: "EUR",
              amount: d.eur,
              paid: true,
              source: "whatsapp",
              notes: `A Mia diz ter creditado ${d.eur.toFixed(2)} € por ${d.usd} USD. Confirmar no extrato do banco o valor enviado.`,
            },
          },
          { upsert: true },
        );
        recargas += rr.upsertedCount;
      }
    }
  }
  return { saldos: r.upsertedCount, recargas };
}

const MIA_TEXT = /All\s+left|＄|\$\s*=|Invoice\s+No/i;

/** Texto de um documento acabado de chegar pela ponte (um PDF ou um ficheiro de dentro de um zip). */
export async function importMiaDocumentText(wid: mongoose.Types.ObjectId, part: string, text: string): Promise<MiaSyncResult> {
  const out: MiaSyncResult = { faturas: 0, saldos: 0, recargas: 0, agencia: 0 };
  if (/WIN-WIN\s+FULFILLMENT/i.test(text)) {
    out.faturas += Number(await saveInvoice(wid, text));
  } else if (/\bINF-(?:[A-Z]-)?\d{4}-\d+\b/.test(text) && /Google Ads/i.test(text) && /management fee|FEE \(10%\)|FEE DUE/i.test(text)) {
    out.agencia += Number(await saveAgencyInvoice(wid, text));
  } else if (/\.txt$/i.test(part) && MIA_TEXT.test(text)) {
    for (const m of parseWhatsAppExport(text)) {
      if (!MIA_TEXT.test(m.text)) continue;
      const r = await saveLedger(wid, m.text, m.at);
      out.saldos += r.saldos;
      out.recargas += r.recargas;
    }
  }
  return out;
}

/** Mensagem de texto acabada de chegar pela ponte. */
export async function importMiaMessageText(wid: mongoose.Types.ObjectId, text: string, at: Date): Promise<MiaSyncResult> {
  if (!MIA_TEXT.test(text)) return { faturas: 0, saldos: 0, recargas: 0, agencia: 0 };
  const r = await saveLedger(wid, text, at);
  return { faturas: 0, agencia: 0, ...r };
}

/** Relê tudo o que a ponte já guardou (documentos e mensagens). Idempotente. */
export async function syncMiaFromWhatsApp(workspaceId: string): Promise<MiaSyncResult> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const out: MiaSyncResult = { faturas: 0, saldos: 0, recargas: 0, agencia: 0 };
  const add = (r: MiaSyncResult) => {
    out.faturas += r.faturas;
    out.agencia += r.agencia;
    out.saldos += r.saldos;
    out.recargas += r.recargas;
  };
  const docs = await WhatsAppDocument.find({ workspaceId: wid, status: "lido", $or: [{ part: /WWLLY|INF-|\.txt$/i }, { fileName: /WWLLY|INF-/i }] })
    .select("part fileName text")
    .lean<{ part: string; fileName: string; text: string }[]>();
  for (const d of docs) {
    let text = "";
    try {
      text = decrypt(d.text);
    } catch {
      continue;
    }
    add(await importMiaDocumentText(wid, d.part || d.fileName, text));
  }
  const msgs = await WhatsAppMessage.find({ workspaceId: wid, kind: "texto", text: MIA_TEXT })
    .select("text at")
    .lean<{ text: string; at: Date }[]>();
  for (const m of msgs) add(await importMiaMessageText(wid, m.text, new Date(m.at)));
  return out;
}
