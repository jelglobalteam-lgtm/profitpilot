import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { roleRank } from "@/lib/rbac";
import { loadCsData } from "@/lib/cs-data";
import { loadQuotes } from "@/lib/cs-quote-data";
import { loadCogsChanges } from "@/lib/cs-cogs-data";
import { loadShipments } from "@/lib/cs-shipment-data";
import { loadInvoices } from "@/lib/cs-invoice-data";
import { loadCsPending } from "@/lib/cs-pending";
import { loadReviewItems } from "@/lib/cs-review-data";
import { loadChanges } from "@/lib/cs-change-data";
import { loadProductSales } from "@/lib/cs-product-sales";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { CsMiaChat } from "@/models/CsMiaChat";
import { listOutbox } from "@/lib/whatsapp-outbox";
import { AtendimentoClient } from "./atendimento-client";

export const metadata: Metadata = { title: "Atendimento · Operação" };

export default async function AtendimentoPage({
  searchParams,
}: {
  searchParams: Promise<{ store?: string; tab?: string }>;
}) {
  const { store, tab } = await searchParams;
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  const [data, quotes, cogsChanges, shipments, invoices, pending, reviewItems, changes, productSales] = await Promise.all([
    loadCsData(user.workspaceId),
    loadQuotes(user, store),
    loadCogsChanges(user, store),
    loadShipments(user.workspaceId),
    loadInvoices(user.workspaceId),
    loadCsPending(user),
    loadReviewItems(user.workspaceId),
    loadChanges(user.workspaceId),
    loadProductSales(user.workspaceId),
  ]);
  await connectToDatabase();
  const cov = await CsMiaCoverage.findOne({ workspaceId: new mongoose.Types.ObjectId(user.workspaceId) }).lean<{ coveredUntil: Date | null; interpretedUntil?: Date | null; updatedAt?: Date } | null>();
  const miaCoverage = { until: cov?.coveredUntil ? cov.coveredUntil.toISOString() : null, importedAt: cov?.updatedAt ? cov.updatedAt.toISOString() : null, interpretedUntil: cov?.interpretedUntil ? new Date(cov.interpretedUntil).toISOString() : null };
  const canEdit = roleRank(user.role) >= roleRank("editor");
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const bridge = await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("mode miaChatJid sendPolicy").lean();
  const waAvailable = Boolean(bridge?.miaChatJid) && bridge?.mode === "ler";
  const miaWhatsApp = {
    available: waAvailable,
    canApprove: user.role === "owner",
    policy: bridge?.sendPolicy ?? "tudo_com_sim",
    outbox: bridge?.miaChatJid ? await listOutbox(wid, 20, "mia") : [],
    chat: (await CsMiaChat.find({ workspaceId: wid }).sort({ at: -1 }).limit(30).lean())
      .reverse()
      .map((m) => ({ id: String(m._id), at: m.at.toISOString(), from: m.from as "mia" | "emanuel", text: m.text ?? "", textPt: m.textPt ?? "" })),
  };
  return <AtendimentoClient productSales={productSales} miaWhatsApp={miaWhatsApp} data={data} quotes={quotes} cogsChanges={cogsChanges} shipments={shipments} invoices={invoices} reviewItems={reviewItems} changes={changes} attentionTabs={[...new Set(pending.items.map((i) => i.tab))]} canEdit={canEdit} initialTab={tab} miaCoverage={miaCoverage} />;
}
