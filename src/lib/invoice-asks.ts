import "server-only";
import mongoose from "mongoose";
import { loadInvoices } from "@/lib/cs-invoice-data";
import { invoiceActions, miaAskMessage } from "@/lib/cs-invoices";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";

/**
 * Pedidos à Mia que a conferência de faturas encontrou e que ainda não estão em nenhuma mensagem da fila:
 * juntos numa só mensagem (inglês, com o português ao lado), que fica por aprovar no separador Mia.
 * Nada sai sem o sim do Emanuel (ou da política dele). Corre no fim de cada execução da ponte.
 */
export async function queueInvoiceAsks(workspaceId: string): Promise<{ queued: number; error?: string }> {
  const data = await loadInvoices(workspaceId);
  const awaiting = new Set(data.miaApproval?.items ?? []);
  // loadInvoices já tira os pedidos que seguiram; os que estão à espera de aprovação não se repetem.
  const asks = invoiceActions(data.issues).miaAsks.filter((i) => !awaiting.has(i.message));
  const msg = miaAskMessage(asks);
  if (!msg) return { queued: 0 };
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const r = await requestOutbox({
    workspaceId: wid,
    text: msg.text,
    textPt: msg.textPt,
    requestedBy: "conferência de faturas",
    reason: `A conferência de faturas encontrou ${asks.length === 1 ? "1 diferença" : `${asks.length} diferenças`} a nosso desfavor.`,
    category: "dinheiro",
  });
  if (!r.ok) return { queued: 0, error: r.error };
  await CsMiaCoverage.updateOne(
    { workspaceId: wid },
    { $push: { invoiceAsks: { $each: asks.map((i) => ({ message: i.message, outboxId: new mongoose.Types.ObjectId(r.id) })) } } },
    { upsert: true },
  );
  return { queued: asks.length };
}
