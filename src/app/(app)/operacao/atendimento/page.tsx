import type { Metadata } from "next";
import { redirect } from "next/navigation";
import mongoose from "mongoose";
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
import { loadCosts } from "@/lib/cogs-points";
import { loadMiaAsks } from "@/lib/mia-asks-read";
import { loadAsked } from "@/lib/mia-asked";
import { loadMiaCoverage, loadMiaPanelCount } from "@/lib/mia-panel-data";
import { MIA_APPROVAL_HREF } from "@/lib/cs-pending-items";
import { loadMailboxReads } from "@/lib/mailbox-reads";
import { AtendimentoClient } from "./atendimento-client";

/** O ensaio do envio automático lê o Shopify, a PrimeFlow e a caixa depois de cada decisão (after()). */
export const maxDuration = 120;

export const metadata: Metadata = { title: "Atendimento · Operação" };

export default async function AtendimentoPage({
  searchParams,
}: {
  searchParams: Promise<{ store?: string; tab?: string }>;
}) {
  const { store, tab } = await searchParams;
  // As mensagens para a Mia aprovam-se na página WhatsApp (21/12/2026): o separador Mia leva para lá.
  if (tab === "mia") redirect(MIA_APPROVAL_HREF);
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  // O quadro «Para decidir» usa as mesmas leituras: sem isto, faziam-se duas vezes.
  const costsRead = loadCosts(user, store);
  const quotesRead = loadQuotes(user, store, costsRead);
  const cogsRead = loadCogsChanges(user, store, costsRead);
  const invoicesRead = loadInvoices(user.workspaceId);
  const asksRead = loadMiaAsks(user.workspaceId);
  const askedRead = loadAsked(new mongoose.Types.ObjectId(user.workspaceId));
  // Quem a usa trata do erro; sem isto, uma falha na ligação antes disso ficava sem dono.
  for (const read of [askedRead, asksRead, costsRead]) read.catch(() => {});
  const [data, quotes, cogsChanges, shipments, invoices, pending, reviewItems, changes, productSales, miaCoverage, miaCount, mailReads] = await Promise.all([
    loadCsData(user.workspaceId, askedRead, asksRead),
    quotesRead,
    cogsRead,
    loadShipments(user.workspaceId),
    invoicesRead,
    // Com uma loja escolhida, o quadro continua a contar todas.
    loadCsPending(user, store ? { invoices: invoicesRead, asked: askedRead, asks: asksRead } : { quotes: quotesRead, cogs: cogsRead, invoices: invoicesRead, asked: askedRead, asks: asksRead }),
    loadReviewItems(user.workspaceId),
    loadChanges(user.workspaceId),
    loadProductSales(user.workspaceId),
    loadMiaCoverage(user.workspaceId),
    loadMiaPanelCount(user, askedRead, asksRead),
    loadMailboxReads(user.workspaceId),
  ]);
  const canEdit = roleRank(user.role) >= roleRank("editor");
  return <AtendimentoClient mailReads={mailReads} productSales={productSales} miaCount={miaCount} data={data} quotes={quotes} cogsChanges={cogsChanges} shipments={shipments} invoices={invoices} reviewItems={reviewItems} changes={changes} attentionTabs={[...new Set(pending.items.map((i) => i.tab))]} pendingLists={Object.fromEntries(pending.items.map((i) => [i.key, i.caseIds ?? [String(i.count)]]))} canEdit={canEdit} isOwner={user.role === "owner"} miaCoverage={miaCoverage} />;
}
