import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { AdAccount } from "@/models/AdAccount";
import { CsBankLine } from "@/models/CsBankLine";
import { type BankLine } from "@/lib/bank-statement";
import { spendBetween, type SpendDay } from "@/lib/ad-spend-days";
import { AdCampaignDay } from "@/models/AdCampaignDay";
import { CsInvoice, type CsInvoiceDoc } from "@/models/CsInvoice";
import { CsMiaInvoiceNote } from "@/models/CsMiaInvoiceNote";
import { CsMiaLedgerNote } from "@/models/CsMiaLedgerNote";
import { Store } from "@/models/Store";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { miaWeeklyTimeline } from "@/lib/cs-mia-weekly";
import { extraTax, sameDaySplitIssues, splitStatus, taxPerPackage, type SplitOrder } from "@/lib/cs-mia-parcels";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { isInvoiceInScope, checkInvoices, miaAskStatus, bankRechargeIssues, ledgerIssues, estimateMiaBalance, miaLedgerBalance, miaBalanceIssues, rechargeBankCheck, MIA_STORES_NOT_CHECKED, type RechargeView, missingInvoiceAlerts, type InvoiceIssue, type InvoiceKind, type InvoiceView } from "@/lib/cs-invoices";

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const key = (d: Date) => d.toISOString().slice(0, 10);

export async function loadInvoices(workspaceId: string) {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  // As leituras independentes vão juntas: esta função corre em todas as páginas, no quadro «Para decidir».
  const [docs, notes, ledger, bank, lastBankLine, cov, stores, bridge] = await Promise.all([
    CsInvoice.find({ workspaceId: wid, deletedAt: null }).sort({ issueDate: -1 }).lean<CsInvoiceDoc[]>(),
    CsMiaInvoiceNote.find({ workspaceId: wid }).lean<{ number: string; amount: number | null; announcedAt: Date }[]>(),
    CsMiaLedgerNote.find({ workspaceId: wid, stated: { $ne: null }, computed: { $ne: null } })
      .sort({ at: 1 })
      .lean<{ at: Date; expr: string; stated: number; computed: number }[]>(),
    // Saídas do extrato do banco, para as recargas anunciadas pela Mia (só no período que o extrato cobre).
    CsBankLine.find({ workspaceId: wid, amount: { $lt: 0 } }).select("date amount currency description").lean<BankLine[]>(),
    // Até que dia os extratos recebidos chegam: antes disso não se pode dizer que uma fatura da agência não foi paga.
    CsBankLine.findOne({ workspaceId: wid }).sort({ date: -1 }).select("date").lean<{ date: string }>(),
    CsMiaCoverage.findOne({ workspaceId: wid })
      .select("invoiceAsks parcels")
      .lean<{
        invoiceAsks?: { message: string; outboxId: mongoose.Types.ObjectId }[];
        parcels?: { at?: Date | null; from?: string; complete?: boolean; orders?: number; packages?: number; split?: SplitOrder[] };
      }>(),
    Store.find({ workspaceId: wid }).select("name shopDomain").lean<{ name: string; shopDomain?: string }[]>(),
    WhatsAppBridge.findOne({ workspaceId: wid }).select("invoiceSyncAt miaChatJid").lean<{ invoiceSyncAt?: Date | null; miaChatJid?: string }>(),
  ]);
  const invoices: InvoiceView[] = [];
  const dismissed = new Map(docs.map((d) => [String(d._id), d.dismissed ?? []]));
  // Contas Google Ads da app por número externo (só dígitos), para conferir cada linha da fatura da agência.
  const googleAccounts = new Map<string, string[]>();
  const agency = docs.filter((d) => d.kind === "agencia_google");
  const periods = agency.flatMap((d) => [
    ...(d.periodFrom && d.periodTo ? [[key(new Date(d.periodFrom)), key(new Date(d.periodTo))]] : []),
    ...(d.lines ?? []).flatMap((l) => (l.account && l.from && l.to ? [[l.from, l.to]] : [])),
  ]);
  // O gasto lê-se uma vez para todas as faturas (antes, uma leitura por fatura e por linha, umas atrás das outras).
  const [accs, spendDays] = periods.length
    ? await Promise.all([
        AdAccount.find({ workspaceId: wid, platform: "google" }).select("_id externalAccountId").lean<{ _id: mongoose.Types.ObjectId; externalAccountId: string }[]>(),
        AdCampaignDay.aggregate<{ _id: { a: mongoose.Types.ObjectId; d: string }; s: number }>([
          { $match: { workspaceId: wid, platform: "google", dateKey: { $gte: periods.map((p) => p[0]).sort()[0], $lte: periods.map((p) => p[1]).sort().at(-1) } } },
          { $group: { _id: { a: "$adAccountId", d: "$dateKey" }, s: { $sum: "$spend" } } },
        ]).then((rows) => rows.map((r): SpendDay => ({ account: String(r._id.a), day: r._id.d, spend: r.s }))),
      ])
    : [[], []];
  for (const a of accs) {
    const k = a.externalAccountId.replace(/\D/g, "");
    googleAccounts.set(k, [...(googleAccounts.get(k) ?? []), String(a._id)]);
  }
  const lineSpend = (account: string, from: string, to: string): number | null => {
    const ids = googleAccounts.get(account);
    return ids?.length ? spendBetween(spendDays, from, to, ids) : null;
  };
  for (const d of docs) {
    const appSpend = d.kind === "agencia_google" && d.periodFrom && d.periodTo ? spendBetween(spendDays, key(new Date(d.periodFrom)), key(new Date(d.periodTo))) : null;
    invoices.push({
      id: String(d._id),
      kind: d.kind as InvoiceKind,
      number: d.number,
      issueDate: new Date(d.issueDate).toISOString(),
      dueDate: iso(d.dueDate),
      currency: d.currency ?? "EUR",
      amount: d.amount,
      paid: !!d.paid,
      quantity: d.quantity ?? null,
      orderFrom: d.orderFrom ?? null,
      orderTo: d.orderTo ?? null,
      miaBalance: d.miaBalance ?? null,
      periodFrom: iso(d.periodFrom),
      periodTo: iso(d.periodTo),
      lines: (d.lines ?? []).map((l) => ({
        label: l.label ?? "",
        spend: l.spend ?? 0,
        fee: l.fee ?? 0,
        account: l.account ?? "",
        from: l.from ?? null,
        to: l.to ?? null,
        appSpend: d.kind === "agencia_google" && l.account && l.from && l.to ? lineSpend(l.account, l.from, l.to) : null,
      })),
      notes: d.notes ?? "",
      appSpend,
      storeName: d.storeName ?? "",
      rangeText: d.rangeText ?? "",
      label: d.label ?? "",
    });
  }
  const announced = notes
    .filter((n) => isInvoiceInScope(n.number))
    .filter((n) => !invoices.some((i) => i.kind === "mia_imposto" && i.number.toUpperCase().startsWith(n.number.toUpperCase())))
    .map((n): InvoiceIssue => ({
      invoiceId: "",
      level: "alto",
      // As faturas entram sozinhas pela ponte; se uma anunciada não entrou, o PDF não chegou ao WhatsApp da JEL.
      message: `A Mia anunciou na conversa a fatura ${n.number}${n.amount != null ? ` (${n.amount} €)` : ""} e o PDF ainda não chegou ao WhatsApp da JEL. Pedir à Mia que o envie no grupo.`,
    }));
  const ledgerViews = ledger.map((n) => ({ at: new Date(n.at).toISOString(), expr: n.expr, stated: n.stated, computed: n.computed }));
  // Recargas anunciadas pela Mia contra as saídas do extrato do banco.
  const recharges: RechargeView[] = invoices
    .filter((i) => i.kind === "mia_recarga")
    .map((i) => ({ id: i.id, date: i.issueDate.slice(0, 10), usd: Number(i.number.match(/(\d+(?:\.\d+)?)\s*USD/)?.[1] ?? NaN), eur: i.amount }))
    .filter((r) => Number.isFinite(r.usd));
  const { matches: rechargeMatches, uncredited, payments: bankPayments } = rechargeBankCheck(recharges, bank, Date.now());
  const balance = miaLedgerBalance(ledgerViews);
  const estimate = estimateMiaBalance(ledgerViews, invoices);
  // Pedidos à Mia que já estão numa mensagem da fila do WhatsApp: por aprovar (o Emanuel aprova no separador Mia)
  // ou já aprovados/enviados (deixam de aparecer). Mensagens canceladas ou falhadas voltam a ser pedidos por enviar.
  const links = cov?.invoiceAsks ?? [];
  const outbox = links.length
    ? await WhatsAppOutbox.find({ _id: { $in: links.map((l) => l.outboxId) } })
        .select("_id status sentAt approvedAt")
        .lean<{ _id: mongoose.Types.ObjectId; status: string; sentAt?: Date | null; approvedAt?: Date | null }[]>()
    : [];
  const outById = new Map(outbox.map((o) => [String(o._id), o]));
  // Para cada pedido à Mia, a mensagem mais recente da fila que o leva (uma cancelada ou falhada volta a «por reportar»).
  const linkOf = new Map<string, { status: string; sentAt: string | null; approvedAt: string | null; id: string }>();
  for (const l of links) {
    const o = outById.get(String(l.outboxId));
    if (o) linkOf.set(l.message, { status: o.status, sentAt: iso(o.sentAt), approvedAt: iso(o.approvedAt), id: String(o._id) });
  }
  // Nome de cada loja (as faturas da Mia trazem só o identificador da loja Shopify).
  const storeNames: Record<string, string> = {};
  for (const s of stores) if (s.shopDomain) storeNames[s.shopDomain.replace(/\.myshopify\.com$/, "")] = s.name;
  // Taxas a dobrar (encomendas em mais de um pacote), com a taxa por pacote de cada loja.
  const customs = invoices.filter((i) => i.kind === "mia_imposto" && /^EU Customs Duty$/i.test((i.label || "EU Customs Duty").trim()));
  const perPackage = taxPerPackage(customs.map((i) => ({ storeName: i.storeName ?? "", amount: i.amount, quantity: i.quantity })));
  const p = cov?.parcels;
  const split = (p?.split ?? []).map((x) => ({ order: x.order, store: x.store, packages: x.packages, avoidable: !!x.avoidable, paidDays: [...(x.paidDays ?? [])] }));
  const splitAsks = new Map(sameDaySplitIssues(split, perPackage, storeNames).map((x) => [`${x.store}|${x.order}`, x.issue]));
  const issues: InvoiceIssue[] = [
    ...announced,
    // Saldo negativo com uma recarga enviada e ainda não creditada: é a Mia que tem de a creditar (vai no pedido a ela).
    ...(uncredited.length ? [] : miaBalanceIssues(balance, estimate)),
    ...missingInvoiceAlerts(invoices),
    ...checkInvoices(invoices, Date.now(), lastBankLine?.date.slice(0, 10) ?? null),
    ...ledgerIssues(ledgerViews),
    ...bankRechargeIssues(recharges, rechargeMatches),
    ...uncredited,
    ...splitAsks.values(),
  ].filter((i) => !i.invoiceId || !(dismissed.get(i.invoiceId) ?? []).includes(i.message));
  // Estado da conversa com a Mia em cada pedido: da fila do WhatsApp e das mensagens dela no grupo depois do envio.
  const firstSent = [...linkOf.values()].map((l) => l.sentAt).filter((x): x is string => !!x).sort()[0];
  const replies =
    firstSent && bridge?.miaChatJid
      ? (
          await WhatsAppMessage.find({ workspaceId: wid, chatJid: bridge.miaChatJid, fromMe: false, kind: "texto", at: { $gt: new Date(firstSent) } })
            .sort({ at: 1 })
            .limit(300)
            .select("at text")
            .lean<{ at: Date; text: string }[]>()
        ).map((m) => ({ at: new Date(m.at).toISOString(), text: m.text ?? "" }))
      : [];
  for (const i of issues) if (i.to === "Mia" && i.ask) i.mia = miaAskStatus(linkOf.get(i.message) ?? null, replies);
  // Acompanhamento semanal (só leitura): lojas acompanhadas, faturas, recargas enviadas e creditadas, saldo.
  const rechargeById = new Map(invoices.filter((i) => i.kind === "mia_recarga").map((i) => [i.id, i]));
  const weeks = miaWeeklyTimeline({
    invoices: invoices
      .filter((i) => i.kind === "mia_imposto")
      .map((i) => ({ number: i.number, issueDate: i.issueDate, storeName: i.storeName ?? "", amount: i.amount, quantity: i.quantity })),
    announced: notes.filter((n) => isInvoiceInScope(n.number)).map((n) => ({ number: n.number, at: new Date(n.announcedAt).toISOString() })),
    payments: bankPayments.map((p) => {
      const r = p.rechargeId ? rechargeById.get(p.rechargeId) : null;
      return { date: p.date, usd: p.usd, credited: r ? { at: r.issueDate, eur: r.amount } : null };
    }),
    ledger: ledgerViews.map((l) => ({ at: l.at, stated: l.stated })),
    stores: Object.entries(storeNames)
      .filter(([id]) => !MIA_STORES_NOT_CHECKED.includes(id))
      .map(([id, name]) => ({ id, name })),
    weeks: 6,
    now: Date.now(),
  });
  // A semana em curso mostra o mesmo saldo que o topo do ecrã.
  if (estimate && weeks[0]?.balance) weeks[0].balance = { ...weeks[0].balance, stated: estimate.value, estimated: true };
  // Pedido à Mia à espera do sim do Emanuel (a mensagem que os leva), para o botão do topo.
  const waiting = issues.filter((i) => i.mia?.state === "por_aprovar");
  const miaApproval = waiting.length ? { count: waiting.length, outboxId: linkOf.get(waiting[0].message)?.id as string, items: waiting.map((i) => i.message) } : null;
  // Resumo do topo: saldo atual, encomendas enviadas, taxas pagas e taxas a dobrar (encomendas em mais de um pacote).
  const creditAsk = issues.find((i) => i.to === "Mia" && /ainda não aparece no saldo da Mia/.test(i.message))?.mia ?? null;
  const summary = {
    balance: balance ? { at: balance.at, stated: balance.stated, estimate } : null,
    // Recargas do banco depois da última que a Mia creditou e que ela ainda não registou.
    pendingCredit: bankPayments
      .filter((x) => !x.rechargeId && x.date > bankPayments.filter((y) => y.rechargeId).reduce((m, y) => (y.date > m ? y.date : m), ""))
      .map((x) => ({ date: x.date, usd: x.usd })),
    pendingCreditMia: creditAsk,
    from: weeks.length ? weeks[weeks.length - 1].start : null,
    taxes: weeks.reduce((t, w) => t + w.orders, 0),
    taxEur: Math.round(weeks.reduce((t, w) => t + w.tax, 0) * 100) / 100,
    parcels: p?.at
      ? {
          at: new Date(p.at).toISOString(),
          from: p.from ?? "",
          complete: p.complete !== false,
          orders: p.orders ?? 0,
          packages: p.packages ?? 0,
          split: split.map((x) => ({
            ...x,
            extra: Math.round((x.packages - 1) * (perPackage[x.store] ?? 0) * 100) / 100,
            mia: splitStatus(x, issues.find((i) => i === splitAsks.get(`${x.store}|${x.order}`))?.mia ?? null),
          })),
          extra: extraTax(split, perPackage),
          avoidableExtra: extraTax(split, perPackage, true),
        }
      : null,
  };
  return { invoices, issues, balance, storeNames, syncedAt: iso(bridge?.invoiceSyncAt), miaApproval, weeks, summary };
}
export type InvoiceData = Awaited<ReturnType<typeof loadInvoices>>;
