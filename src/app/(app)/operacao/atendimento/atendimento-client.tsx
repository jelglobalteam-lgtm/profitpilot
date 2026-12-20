"use client";

import { compensationLabel, confirmationText, needsNegotiation, outOfFunnel } from "@/lib/cs-compensation";
import { miaBatchMessage, miaBatchMessagePt } from "@/lib/cs-quotes";
import { jpegFileName } from "@/lib/mail/photo-name";
import { planMiaBatch, reminderText } from "@/lib/cs-mia-batch";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight,
  BellOff,
  Bot,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  Clock,
  Inbox,
  MailCheck,
  MapPin,
  PenLine,
  Send,
  ShieldAlert,
  Store,
  Truck,
  TriangleAlert,
  Undo2,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { PageTabs } from "@/components/page-tabs";
import { cn } from "@/lib/utils";
import { HISTORY_LABEL, decisionPoints, headline, highlightParts, historyKind, threadEmails, type HistoryKind } from "@/lib/cs-card-format";
import {
  CS_DECISION_LABEL,
  CS_ISSUE_LABEL,
  CS_STATUSES,
  CS_STATUS_LABEL,
  CS_STORES,
  CS_STORE_LABEL,
  ageTone,
  sinceLabel,
  type CsCaseView,
  type CsMiaMessageView,
  type CsStatus,
  type CsStoreKey,
  type CsTemplateView,
} from "@/lib/cs-types";
import type { CsData } from "@/lib/cs-data";
import type { QuoteProductView } from "@/lib/cs-quote-data";
import { AttentionBang } from "@/components/attention-bang";
import { PricesTab } from "./prices-tab";
import type { CogsChangeView } from "@/lib/cs-cogs-data";
import { ShipmentsTab } from "./shipments-tab";
import { InvoicesTab } from "./invoices-tab";
import { ReviewTab } from "./review-tab";
import { ChangesTab, CaseChanges } from "./changes-tab";
import type { ChangeView } from "@/lib/cs-change-data";
import { HelpFunnels } from "./help-funnels";
import type { ReviewItemView } from "@/lib/cs-review-data";
import { MiaChatView, MiaWhatsAppApprove, MiaWhatsAppQueue, OriginalText, type MiaWhatsAppSend } from "./mia-whatsapp-send";
import { MIA_ROUTINE_HINT, MiaSendGuard, miaUninterpreted, useConfirmMiaSend, useMiaCoverage, type MiaCoverageView } from "./mia-send-guard";
import type { InvoiceData } from "@/lib/cs-invoice-data";
import { shipmentAlert, type ShipmentView } from "@/lib/parcelpanel-csv";
import { CS_PHASES, CS_RULES, computeCsAlerts, type CsAlertLevel } from "@/lib/cs-rules";
import { AUTONOMY_THRESHOLD } from "@/lib/cs-template-count";
import {
  importMiaChatAction,
  sendMiaBatchAction,
  closeCsCaseAction,
  decideCsCaseAction,
  revertCsDecisionAction,
  saveCsTemplateAction,
  setCsTemplateAutoAction,
} from "./actions";

const TONE_CLASS = {
  verde: "bg-positive/10 text-positive",
  amarelo: "bg-warning/10 text-warning",
  vermelho: "bg-negative/10 text-negative",
} as const;

/** Dias de calendário (Europe/Lisbon) entre a data indicada e hoje. */
function daysAgoLisbon(iso: string): number {
  const key = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" });
  const toUtc = (k: string) => Date.UTC(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, Number(k.slice(8, 10)));
  return Math.max(0, Math.round((toUtc(key(new Date())) - toUtc(key(new Date(iso)))) / 86_400_000));
}

/** Resumo da lista visível pela data do último email do cliente: "65 emails em aberto · último email do cliente: 15 há 18 dias · …" (mais antigos primeiro). */
function AgeSummary({
  days,
  active,
  onPick,
}: {
  days: number[];
  active: number | null;
  onPick: (d: number | null) => void;
}) {
  const byDay = new Map<number, number>();
  for (const d of days) byDay.set(d, (byDay.get(d) ?? 0) + 1);
  const rows = [...byDay.entries()].sort((a, b) => b[0] - a[0]);
  const dayLabel = (d: number) => (d === 0 ? "hoje" : d === 1 ? "há 1 dia" : `há ${d} dias`);
  return (
    <div className="-mx-4 flex items-center gap-1.5 overflow-x-auto px-4 pb-1 text-sm text-muted-foreground [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-foreground sm:text-sm">
        <Clock aria-hidden className="h-4 w-4 text-muted-foreground" />
        <span className="sm:hidden">Cliente escreveu:</span>
        <span className="hidden sm:inline">{days.length} {days.length === 1 ? "email em aberto" : "emails em aberto"} · último email do cliente:</span>
      </span>
      {rows.map(([d, n]) => (
        <button
          key={d}
          type="button"
          onClick={() => onPick(active === d ? null : d)}
          title={active === d ? "Mostrar todos" : `Mostrar só os emails cujo cliente escreveu ${dayLabel(d)}`}
          aria-pressed={active === d}
          className={cn(
            "shrink-0 whitespace-nowrap rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            active === d && "ring-2 ring-accent",
            active !== null && active !== d && "opacity-40 hover:opacity-100",
          )}
        >
          <Pill tone={ageTone(d)}>
            {n} {dayLabel(d)}
          </Pill>
        </button>
      ))}
      {active !== null && (
        <button type="button" onClick={() => onPick(null)} className="shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium text-accent underline-offset-2 hover:underline">
          Ver todos
        </button>
      )}
    </div>
  );
}

const TONE_DOT = { verde: "bg-positive", amarelo: "bg-warning", vermelho: "bg-negative" } as const;

function Pill({ tone, children }: { tone: keyof typeof TONE_CLASS; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", TONE_CLASS[tone])}>
      <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[tone])} />
      {children}
    </span>
  );
}

/** Sinal de perigo: o cliente ameaçou chargeback ou contestar o pagamento (banco, cartão, PayPal). */
function ThreatBadge({ at, text }: { at: string; text: string }) {
  const day = new Date(at).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });
  return (
    <span title={text || "Ameaça de chargeback ou de contestar o pagamento"} className="inline-flex items-center gap-1 rounded-full bg-negative px-2.5 py-0.5 text-xs font-medium text-white">
      <ShieldAlert aria-hidden className="h-3.5 w-3.5" />
      Ameaça de chargeback {day}
    </span>
  );
}

/** Sinal para a equipa: o Emanuel decidiu não responder a este cliente. */
function NoReplyBadge() {
  return (
    <span
      title="Não responder a este email: decisão do Emanuel"
      className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-foreground"
    >
      <BellOff aria-hidden className="h-3.5 w-3.5" />
      Não responder
    </span>
  );
}

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function run(fn: () => Promise<{ error?: string }>) {
    setError(null);
    start(async () => {
      const r = await fn();
      if (r.error) setError(r.error);
      else router.refresh();
    });
  }
  return { run, pending, error };
}

export function AtendimentoClient({ data, quotes, cogsChanges, shipments, invoices, reviewItems, changes, attentionTabs, canEdit, initialTab, miaCoverage, miaWhatsApp }: { miaWhatsApp: MiaWhatsAppSend; data: CsData; quotes: QuoteProductView[]; cogsChanges: CogsChangeView[]; shipments: ShipmentView[]; invoices: InvoiceData; reviewItems: ReviewItemView[]; changes: ChangeView[]; attentionTabs: string[]; canEdit: boolean; initialTab?: string; miaCoverage: MiaCoverageView }) {
  const [tab, setTab] = useState(
    ["casos", "templates", "mia", "produtos", "precos", "envios", "faturas", "prazos", "alteracoes", "avaliar", "geral"].includes(initialTab ?? "") ? (initialTab as string) : "casos",
  );
  // Ao carregar na faixa de pendentes já dentro do Atendimento, o endereço muda (?tab=) mas o componente mantém-se: seguir o separador pedido.
  useEffect(() => {
    if (initialTab && ["casos", "templates", "mia", "produtos", "precos", "envios", "faturas", "prazos", "alteracoes", "avaliar", "geral"].includes(initialTab)) setTab(initialTab);
  }, [initialTab]);
  const open = data.cases.filter((c) => c.status !== "resolvido" && c.status !== "respondido");
  const alerts = useMemo(() => computeCsAlerts(data.cases, data.mia), [data.cases, data.mia]);
  const pill = (n: number) =>
    n ? (
      <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">{n}</span>
    ) : undefined;
  const bang = (id: string, extra?: boolean) =>
    attentionTabs.includes(id) || extra ? <AttentionBang /> : undefined;
  const withBang = (id: string, badge: React.ReactNode, extra?: boolean) => (
    <>
      {badge}
      {bang(id, extra)}
    </>
  );
  const lastRead = data.cases.reduce((m, c) => (c.createdAt > m ? c.createdAt : m), "");
  const lastReadLabel = lastRead
    ? new Date(lastRead).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "sem registo";
  return (
    <MiaSendGuard coverage={miaCoverage}>
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Atendimento</h1>
        <p className="text-xs text-muted-foreground">Emails lidos pela última vez: {lastReadLabel}</p>
      </div>
      <PageTabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: "casos", label: "Casos", badge: withBang("casos", pill(open.length)) },
          { id: "templates", label: "Templates", badge: pill(data.templates.filter((t) => t.approvedClean >= AUTONOMY_THRESHOLD && !t.autoSend && !t.alwaysManual).length) },
          { id: "mia", label: "Mia", badge: bang("mia") },
          { id: "produtos", label: "Produtos" },
          { id: "precos", label: "Preços", badge: withBang("precos", pill(quotes.filter((q) => q.status === "por_pedir").length)) },
          { id: "envios", label: "Envios", badge: withBang("envios", pill(shipments.filter((s) => shipmentAlert({ status: s.status, lastEventAt: s.lastEventAt ? new Date(s.lastEventAt) : null, orderedAt: s.orderedAt ? new Date(s.orderedAt) : null })).length)) },
          { id: "faturas", label: "Faturas", badge: withBang("faturas", pill(invoices.issues.filter((i) => i.level === "alto").length)) },
          { id: "prazos", label: "Prazos e alertas", badge: withBang("prazos", pill(alerts.length), alerts.some((a) => a.level === "critico")) },
          { id: "alteracoes", label: "Alterações", badge: withBang("alteracoes", pill(changes.filter((c) => c.status === "problema").length)) },
          { id: "avaliar", label: "Por avaliar", badge: pill(reviewItems.filter((i) => i.status === "por_avaliar").length) },
          { id: "geral", label: "Visão geral" },
        ]}
      />
      {tab === "casos" && <CasesTab cases={data.cases} mia={data.mia} changes={changes} canEdit={canEdit} />}
      {tab === "templates" && <TemplatesTab templates={data.templates} canEdit={canEdit} />}
      {tab === "mia" && <MiaTab messages={data.mia} canEdit={canEdit} whatsapp={miaWhatsApp} />}
      {tab === "produtos" && <ProductsTab cases={data.cases} />}
      {tab === "precos" && <PricesTab products={quotes} cogsChanges={cogsChanges} canEdit={canEdit} />}
      {tab === "envios" && <ShipmentsTab shipments={shipments} canEdit={canEdit} />}
      {tab === "faturas" && <InvoicesTab data={invoices} canEdit={canEdit} />}
      {tab === "prazos" && <DeadlinesTab alerts={alerts} />}
      {tab === "alteracoes" && (
        <ChangesTab
          changes={changes}
          caseNames={Object.fromEntries(data.cases.map((c) => [c.id, `${c.customerName}${c.orderNumber ? ` (${c.orderNumber})` : ""}`]))}
          canEdit={canEdit}
        />
      )}
      {tab === "avaliar" && <ReviewTab items={reviewItems} canEdit={canEdit} />}
      {tab === "geral" && <OverviewTab cases={data.cases} />}
    </div>
    </MiaSendGuard>
  );
}

/* ---------------------------------- Casos --------------------------------- */

type CaseGroup = CsStatus | "aprovado" | "rejeitado" | "rotina" | "pendente" | "moradas" | "cancelamentos" | "ameaca";

const GROUPS: { key: CaseGroup; label: string }[] = [
  { key: "pendente", label: "Pendentes de si" },
  { key: "moradas", label: "Moradas" },
  { key: "cancelamentos", label: "Cancelamentos" },
  { key: "ameaca", label: "Ameaças de chargeback" },
  { key: "para_aprovar", label: CS_STATUS_LABEL.para_aprovar },
  { key: "aprovado", label: "Aprovados, a enviar" },
  { key: "rejeitado", label: "Rejeitados, a rever" },
  { key: "rotina", label: "Com a rotina (sem proposta)" },
  ...CS_STATUSES.filter((s) => s !== "para_aprovar").map((s) => ({ key: s as CaseGroup, label: CS_STATUS_LABEL[s] })),
];

const GROUP_LABEL = Object.fromEntries(GROUPS.map((g) => [g.key, g.label])) as Record<CaseGroup, string>;

const GROUP_ICON: Record<CaseGroup, LucideIcon> = {
  pendente: Inbox,
  para_aprovar: CircleCheck,
  escalar: ArrowUpRight,
  reembolso: Undo2,
  moradas: MapPin,
  cancelamentos: XCircle,
  ameaca: ShieldAlert,
  aprovado: Send,
  rejeitado: PenLine,
  rotina: Bot,
  a_aguardar_cliente: Clock,
  a_aguardar_fornecedor: Truck,
  respondido: MailCheck,
  resolvido: CheckCheck,
};

/** Os filtros arrumados por pergunta: o que é meu, de que tema, quem está a tratar, o que já fechou. Só aspeto: os filtros são os mesmos. */
const GROUP_SECTIONS: { title: string; short?: string; keys: CaseGroup[] }[] = [
  { title: "Precisa de si", keys: ["pendente", "para_aprovar", "escalar", "reembolso"] },
  { title: "Por tema", keys: ["ameaca", "moradas", "cancelamentos"] },
  { title: "Com a rotina ou à espera", short: "Rotina ou à espera", keys: ["aprovado", "rejeitado", "rotina", "a_aguardar_cliente", "a_aguardar_fornecedor"] },
  { title: "Fechados", keys: ["respondido", "resolvido"] },
];

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** Filtro em forma de comprimido compacto: nome e contagem; vazio fica esbatido mas continua a funcionar. */
function GroupChip({ group, count, active, onClick }: { group: CaseGroup; count: number; active: boolean; onClick: () => void }) {
  const Icon = GROUP_ICON[group];
  const danger = group === "ameaca" && count > 0;
  const mine = YOURS.has(group) && count > 0;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border pl-3 pr-1 text-[13px] font-medium transition-colors sm:h-8",
        FOCUS_RING,
        active
          ? "border-accent bg-accent/15 text-accent"
          : danger
            ? "border-negative/50 bg-negative/10 text-negative hover:bg-negative/15"
            : mine
              ? "border-warning/50 bg-surface text-foreground hover:bg-muted"
              : "border-border bg-surface text-foreground hover:bg-muted",
        !active && count === 0 && "text-muted-foreground opacity-60",
      )}
    >
      <Icon aria-hidden className="hidden h-3.5 w-3.5 shrink-0 sm:block" />
      {GROUP_LABEL[group]}
      <span
        className={cn(
          "min-w-6 rounded-full px-1.5 py-0.5 text-center text-xs font-semibold leading-none tabular-nums",
          active ? "bg-accent text-accent-foreground" : danger ? "bg-negative text-white" : mine ? "bg-warning text-white" : "bg-muted text-muted-foreground",
        )}
      >
        {count}
      </span>
    </button>
  );
}

/** Grupos que esperam uma ação do Emanuel. */
const YOURS = new Set<CaseGroup>(["pendente", "para_aprovar", "escalar", "reembolso"]);

/** Um caso com decisão do Emanuel mas ainda por tratar deixa de contar como "para aprovar". */
function groupOf(c: CsCaseView): CaseGroup {
  const decidable = c.status === "para_aprovar" || c.status === "reembolso";
  if (decidable && (c.decision === "aprovado" || c.decision === "aprovado_com_edicao")) {
    return "aprovado";
  }
  if (decidable && c.decision === "rejeitado") return "rejeitado";
  if ((decidable || c.status === "escalar") && !c.decision && isPlaceholder(c)) return "rotina";
  return c.status;
}

/**
 * Caso sem proposta: a rotina deixou o texto de aviso no lugar da resposta. O trabalho é da rotina, não do Emanuel
 * (decisão de 15/12/2026: nunca fica pendente dele um tema que está pendente da rotina).
 */
function isPlaceholder(c: CsCaseView): boolean {
  return /^\s*\[Sem resposta proposta/i.test(c.proposedReply);
}

/** Pedidos de confirmação ou alteração de morada ainda em aberto (a corrigir antes do envio). */
function isAddress(c: CsCaseView): boolean {
  return c.issueType === "alteracao_morada" && c.status !== "resolvido" && c.status !== "respondido";
}

/** Pedidos de cancelamento em aberto e ainda sem decisão do Emanuel (1.ª e 2.ª resposta do 3b). */
function isCancellation(c: CsCaseView): boolean {
  return c.issueType === "cancelamento" && c.status !== "resolvido" && c.status !== "respondido" && !c.decision;
}

/** Casos em aberto em que o cliente ameaçou chargeback ou contestar o pagamento. */
function isThreat(c: CsCaseView): boolean {
  return !!c.threat && c.status !== "resolvido";
}

/** Casos que esperam uma ação do Emanuel: para aprovar, escalados, reembolsos e moradas por ajustar na PrimeFlow. */
function isPending(c: CsCaseView): boolean {
  const g = groupOf(c);
  // Rejeitados (a rotina reescreve), aprovados (a rotina envia) e casos sem proposta estão com a rotina.
  if (g === "aprovado" || g === "rejeitado" || g === "rotina") return false;
  // Moradas: só com proposta para aprovar ou escaladas (já incluídas acima); à espera do cliente são das rotinas (19/12/2026).
  return g === "para_aprovar" || g === "escalar" || g === "reembolso";
}

function CasesTab({ cases, mia, changes, canEdit }: { cases: CsCaseView[]; mia: CsMiaMessageView[]; changes: ChangeView[]; canEdit: boolean }) {
  const [status, setStatus] = useState<CaseGroup>("pendente");
  const [store, setStore] = useState<CsStoreKey | "all">("all");
  const [ageFilter, setAgeFilter] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  // Ao abrir outro caso: o painel volta ao início; no telemóvel salta para o caso.
  useEffect(() => {
    const el = detailRef.current;
    if (!selected || !el) return;
    el.scrollTop = 0;
    if (window.matchMedia("(max-width: 1023px)").matches) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selected]);
  const [help, setHelp] = useState(false);
  const pick = (g: CaseGroup) => {
    setStatus(g);
    setAgeFilter(null);
    setSelected(null);
  };

  const counts = useMemo(() => {
    const m = new Map<CaseGroup, number>();
    for (const c of cases) {
      m.set(groupOf(c), (m.get(groupOf(c)) ?? 0) + 1);
      if (isPending(c)) m.set("pendente", (m.get("pendente") ?? 0) + 1);
      if (isAddress(c)) m.set("moradas", (m.get("moradas") ?? 0) + 1);
      if (isCancellation(c)) m.set("cancelamentos", (m.get("cancelamentos") ?? 0) + 1);
      if (isThreat(c)) m.set("ameaca", (m.get("ameaca") ?? 0) + 1);
    }
    return m;
  }, [cases]);

  const byStatus = cases.filter(
    (c) =>
      (status === "pendente"
        ? isPending(c)
        : status === "moradas"
          ? isAddress(c)
          : status === "cancelamentos"
            ? isCancellation(c)
            : status === "ameaca"
              ? isThreat(c)
              : groupOf(c) === status) && (store === "all" || c.store === store),
  );
  const list = ageFilter === null ? byStatus : byStatus.filter((c) => daysAgoLisbon(c.lastCustomerAt) === ageFilter);
  const current = cases.find((c) => c.id === selected) ?? null;

  return (
    <div className="space-y-3">
      {/* Os grupos ficam sempre à vista (o que é de si, o que é da rotina), mas em linhas compactas: a lista de emails aparece logo no primeiro ecrã. */}
      <div className="space-y-1 rounded-xl border border-border bg-surface/60 p-2 sm:space-y-1.5 sm:p-3">
        {GROUP_SECTIONS.map((sec) => (
          <section key={sec.title} aria-label={sec.title} className="flex items-center gap-2">
            <h2 className="w-[4.5rem] shrink-0 text-[10px] font-semibold uppercase leading-tight tracking-wide text-muted-foreground sm:w-44 sm:text-xs">
              <span className="sm:hidden">{sec.short ?? sec.title}</span>
              <span className="hidden sm:inline">{sec.title}</span>
            </h2>
            <div className="-my-0.5 flex min-w-0 flex-1 gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none] sm:flex-wrap sm:overflow-visible">
              {sec.keys.map((g) => (
                <GroupChip key={g} group={g} count={counts.get(g) ?? 0} active={status === g} onClick={() => pick(g)} />
              ))}
            </div>
          </section>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <h2 className="flex min-w-0 flex-1 items-baseline gap-2 text-base font-semibold sm:text-lg">
          <span className="truncate">{GROUP_LABEL[status]}</span>
          <span className="hidden shrink-0 text-sm font-normal text-muted-foreground tabular-nums sm:inline">
            {list.length} {list.length === 1 ? "caso" : "casos"}
          </span>
        </h2>
        <label className="relative inline-flex shrink-0 items-center">
          <span className="sr-only">Loja</span>
          <Store aria-hidden className="pointer-events-none absolute left-2.5 h-4 w-4 text-muted-foreground" />
          <select
            value={store}
            onChange={(e) => {
              setStore(e.target.value as CsStoreKey | "all");
              setAgeFilter(null);
            }}
            className={cn("h-9 max-w-[10.5rem] appearance-none truncate rounded-full border border-border bg-surface pl-8 pr-7 text-[13px] font-medium sm:max-w-none", FOCUS_RING)}
          >
            <option value="all">Todas as lojas</option>
            {CS_STORES.map((s) => (
              <option key={s} value={s}>
                {CS_STORE_LABEL[s]}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden className="pointer-events-none absolute right-2 h-4 w-4 text-muted-foreground" />
        </label>
        <button
          type="button"
          onClick={() => setHelp((h) => !h)}
          aria-expanded={help}
          aria-label="Ajuda"
          title="Ajuda"
          className={cn(
            "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[13px] font-medium transition-colors",
            FOCUS_RING,
            help ? "border-accent bg-accent/10 text-accent" : "border-border bg-surface text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <CircleHelp aria-hidden className="h-4 w-4" />
          <span className="hidden sm:inline">Ajuda</span>
        </button>
      </div>
      {help && <HelpFunnels onClose={() => setHelp(false)} />}
      {byStatus.length > 0 && status !== "respondido" && status !== "resolvido" && (
        <AgeSummary
          days={byStatus.map((c) => daysAgoLisbon(c.lastCustomerAt))}
          active={ageFilter}
          onPick={(d) => {
            setAgeFilter(d);
            setSelected(null);
          }}
        />
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="space-y-2">
          {list.length === 0 && (
            <p className="rounded-xl border border-dashed border-border bg-surface p-6 text-center text-sm text-muted-foreground">
              Sem casos neste estado.
            </p>
          )}
          {list.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setSelected(c.id)}
              aria-current={selected === c.id ? "true" : undefined}
              className={cn(
                "group flex w-full items-center gap-3 rounded-xl border bg-surface p-3 text-left transition-colors sm:p-4",
                FOCUS_RING,
                selected === c.id ? "border-accent ring-1 ring-accent" : "border-border hover:bg-muted",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate text-base font-semibold">
                    {c.customerName || c.customerEmail || "Sem nome"}
                  </span>
                  <Pill tone={c.classification}>{c.classification}</Pill>
                </span>
                <span className="mt-1 block truncate text-sm text-muted-foreground">
                  {CS_STORE_LABEL[c.store]} · {c.orderNumber || "sem encomenda"} · {CS_ISSUE_LABEL[c.issueType]}
                </span>
                <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  {c.threat && <ThreatBadge at={c.threat.at} text={c.threat.text} />}
                  <Pill tone={ageTone(c.ageDays)}>{c.ageDays} d em aberto</Pill>
                  {c.decision === "nao_responder" && <NoReplyBadge />}
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <Send aria-hidden className="h-3.5 w-3.5" />
                    {c.lastSentHours === null ? "Sem envios" : `Último envio ${sinceLabel(c.lastSentHours)}`}
                  </span>
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <Inbox aria-hidden className="h-3.5 w-3.5" />
                    {c.customerWrote ? `Cliente escreveu ${fmtDay(c.lastCustomerAt)}` : "Cliente ainda não escreveu"}
                  </span>
                </span>
              </span>
              <ChevronRight aria-hidden className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </button>
          ))}
        </div>
        {/* Fixo ao rolar a lista (computador): o caso aberto fica sempre à vista, com scroll próprio. */}
        <div
          ref={detailRef}
          className="scroll-mt-20 lg:sticky lg:top-16 lg:self-start lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto lg:overscroll-contain"
        >
          {current ? (
            <CaseCard key={current.id} c={current} mia={mia.filter((m) => m.caseId === current.id)} changes={changes.filter((ch) => ch.caseId === current.id)} canEdit={canEdit} />
          ) : (
            <p className="hidden rounded-xl border border-dashed border-border bg-surface p-6 text-center text-sm text-muted-foreground lg:block">
              Selecione um caso para ver o resumo e a resposta proposta.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
      <div className="mt-0.5 whitespace-pre-wrap text-sm">{children || "—"}</div>
    </div>
  );
}


function EmailBubble({ role, at, pt, original }: { role: "cliente" | "nos"; at: string | null; pt: string; original: string }) {
  const side = role === "cliente" ? "mr-auto" : "ml-auto";
  const tone = role === "cliente" ? "border-border bg-muted/40" : "border-accent/40 bg-accent/15";
  const when = at ? new Date(at).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  const main = pt || original;
  return (
    <div className={`${side} max-w-[80%] rounded-lg border p-2.5 text-sm ${tone}`}>
      <p className="text-[11px] font-semibold uppercase tracking-wide opacity-70">
        {role === "cliente" ? "Email do cliente" : "Email enviado por nós"}
        {when ? ` · ${when}` : ""}
      </p>
      <p className="mt-1 whitespace-pre-wrap">{main}</p>
      {pt && original && pt !== original ? (
        <details className="mt-2 text-xs opacity-80">
          <summary className="cursor-pointer">Texto original</summary>
          <p className="mt-1 whitespace-pre-wrap">{original}</p>
        </details>
      ) : null}
    </div>
  );
}

type EmailPhoto = { index: number; name: string; converted: boolean; dataUrl: string | null };

/** Mostra as fotografias do email do cliente já em JPG (a app converte as HEIC do iPhone). */
function EmailPhotos({ caseId, url }: { caseId: string; url: string }) {
  const [state, setState] = useState<{ key: string; photos?: EmailPhoto[]; error?: string } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const key = `${caseId}|${url}`;
  useEffect(() => {
    let alive = true;
    fetch(`/api/cs-cases/${caseId}/photos`)
      .then(async (r) => {
        const j = (await r.json().catch(() => ({}))) as { photos?: EmailPhoto[]; error?: string };
        if (!alive) return;
        setState(r.ok ? { key, photos: j.photos ?? [] } : { key, error: j.error || "Não foi possível carregar as fotografias." });
      })
      .catch(() => alive && setState({ key, error: "Não foi possível carregar as fotografias." }));
    return () => {
      alive = false;
    };
  }, [caseId, key]);
  if (!state || state.key !== key) return <p className="mt-1 text-xs opacity-70">A carregar as fotografias do email…</p>;
  if (state.error) return <p className="mt-1 text-xs opacity-70">{state.error}</p>;
  const photos = state.photos ?? [];
  if (!photos.length) return <p className="mt-1 text-xs opacity-70">O email não tem fotografias anexadas.</p>;
  const viewable = photos.filter((p) => p.dataUrl);
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {photos.map((p) =>
        p.dataUrl ? (
          <button
            key={p.index}
            type="button"
            onClick={() => setOpen(viewable.indexOf(p))}
            title={p.converted ? `${p.name} (convertida para JPG)` : p.name}
            className="rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.dataUrl} alt={p.name} className="h-36 w-auto max-w-[240px] rounded-md border border-border object-cover" />
          </button>
        ) : (
          <span key={p.index} className="text-xs opacity-70">{p.name}: não foi possível converter</span>
        ),
      )}
      {open !== null && viewable.length > 0 ? (
        <PhotoViewer photos={viewable.map((p) => ({ src: p.dataUrl as string, name: p.name }))} start={open} onClose={() => setOpen(null)} />
      ) : null}
    </div>
  );
}

type ViewerPhoto = { src: string; name: string };

/**
 * Fotografia em tamanho grande dentro da app. Não abre a imagem numa página nova
 * (o Safari do iPhone pergunta se quer descarregar e depois não a consegue abrir):
 * mostra-a aqui, com "Anterior"/"Seguinte" (setas do teclado ou deslizar no telemóvel)
 * e, para guardar, usa um URL blob com o nome certo.
 */
function PhotoViewer({ photos, start, onClose }: { photos: ViewerPhoto[]; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(() => Math.min(Math.max(start, 0), photos.length - 1));
  const [blob, setBlob] = useState<{ src: string; url: string } | null>(null);
  const touchX = useRef<number | null>(null);
  const total = photos.length;
  const photo = photos[index];
  const go = (step: number) => setIndex((i) => (i + step + total) % total);
  const keys = useRef({ onClose, go });
  useEffect(() => {
    keys.current = { onClose, go };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") keys.current.onClose();
      else if (e.key === "ArrowRight") keys.current.go(1);
      else if (e.key === "ArrowLeft") keys.current.go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!photo) return;
    let url: string | null = null;
    let alive = true;
    fetch(photo.src)
      .then((r) => r.blob())
      .then((b) => {
        url = URL.createObjectURL(b);
        if (alive) setBlob({ src: photo.src, url });
        else URL.revokeObjectURL(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photo]);
  if (!photo) return null;
  const fileName = jpegFileName(photo.name, `fotografia-${index + 1}`);
  const blobUrl = blob && blob.src === photo.src ? blob.url : null;
  const navBtn = "rounded-md border border-white/40 px-3 py-1.5 disabled:opacity-40";
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/90"
      onClick={onClose}
      onTouchStart={(e) => (touchX.current = e.touches[0]?.clientX ?? null)}
      onTouchEnd={(e) => {
        const x0 = touchX.current;
        const x1 = e.changedTouches[0]?.clientX;
        touchX.current = null;
        if (total > 1 && x0 != null && x1 != null && Math.abs(x1 - x0) > 50) go(x1 < x0 ? 1 : -1);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={photo.name}
        className="flex items-center justify-between gap-2 p-3 text-sm text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="truncate opacity-80">
          {total > 1 ? `${index + 1} de ${total} · ` : ""}
          {fileName}
        </span>
        <div className="flex shrink-0 gap-2">
          {blobUrl ? (
            <a href={blobUrl} download={fileName} className="rounded-md border border-white/40 px-3 py-1.5">
              Guardar
            </a>
          ) : null}
          <button type="button" onClick={onClose} className="rounded-md bg-white px-3 py-1.5 font-medium text-black">
            Fechar
          </button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={photo.src}
          src={photo.src}
          alt={photo.name}
          className="max-h-full max-w-full object-contain"
          onClick={(e) => e.stopPropagation()}
        />
      </div>
      {total > 1 ? (
        <div className="flex items-center justify-center gap-3 p-3 text-sm text-white" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => go(-1)} className={navBtn} aria-label="Fotografia anterior">
            Anterior
          </button>
          <button type="button" onClick={() => go(1)} className={navBtn} aria-label="Fotografia seguinte">
            Seguinte
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Texto com valores (€, %, n.º de encomenda) a negrito, para se lerem à primeira. */
function Highlighted({ text }: { text: string }) {
  return (
    <>
      {highlightParts(text).map((p, i) =>
        p.strong ? (
          <strong key={i} className="font-semibold tabular-nums">
            {p.text}
          </strong>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** Caixa "Preciso da sua decisão": o que se pede em cima, o contexto em tópicos e o campo da resposta. */
function DecisionBox({ question, value, onChange, disabled }: { question: string; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const { ask, points } = decisionPoints(question);
  return (
    <div className="space-y-2 rounded-lg border border-warning/60 bg-warning/10 p-3">
      <p className="text-[13px] font-semibold text-warning">Preciso da sua decisão</p>
      {ask.length > 0 && (
        <div className="space-y-1 text-sm font-medium">
          {ask.map((s, i) => (
            <p key={i}>
              <Highlighted text={s} />
            </p>
          ))}
        </div>
      )}
      {points.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {points.map((s, i) => (
            <li key={i}>
              <Highlighted text={s} />
            </li>
          ))}
        </ul>
      )}
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        rows={2}
        placeholder="A sua decisão (fica registada e eu ajusto a resposta)"
        className="w-full rounded-lg border border-border bg-background p-2 text-sm"
      />
    </div>
  );
}

/** Resumo do caso em quatro linhas: porquê, o que pede agora, o que já oferecemos e a entrega. */
function CaseSummary({ c }: { c: CsCaseView }) {
  const rows: [string, string][] = [
    ["Motivo", c.complaintReason],
    ["Pede agora", c.requests],
    ["Já oferecido", c.offered],
    ["Entrega", c.trackingStatus],
  ];
  const shown = rows.filter(([, v]) => v && v.trim());
  if (!shown.length) return null;
  return (
    <dl className="grid gap-x-4 gap-y-1.5 rounded-lg border border-border p-3 text-sm sm:grid-cols-[max-content_1fr]">
      {shown.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-[13px] font-medium text-muted-foreground">{k}</dt>
          <dd className="line-clamp-2" title={v}>
            <Highlighted text={v} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SectionLabel({ children, at }: { children: React.ReactNode; at?: string | null }) {
  return (
    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
      {at ? ` · ${fmtWhen(at)}` : ""}
    </p>
  );
}

/** Fotografias do cliente (guardadas na app ou lidas do email original). */
function CustomerPhotos({ c }: { c: CsCaseView }) {
  const [open, setOpen] = useState<number | null>(null);
  if (c.images.length > 0) {
    const viewable = c.images.map((im, i) => ({ src: `/api/cs-images/${im.id}`, name: im.name || `fotografia-${i + 1}` }));
    return (
      <div>
        <SectionLabel>Fotografias do cliente ({c.images.length})</SectionLabel>
        <div className="mt-2 flex flex-wrap gap-2">
          {c.images.map((im, i) => (
            <button
              key={im.id}
              type="button"
              onClick={() => setOpen(i)}
              title={im.name}
              className="rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/cs-images/${im.id}`} alt={im.name || "Fotografia do cliente"} className="h-28 w-auto max-w-[200px] rounded-md border border-border object-cover" />
            </button>
          ))}
        </div>
        {open !== null ? <PhotoViewer photos={viewable} start={open} onClose={() => setOpen(null)} /> : null}
      </div>
    );
  }
  if (!c.photosLink) return null;
  return (
    <div className="text-sm">
      <SectionLabel>Fotografias do cliente</SectionLabel>
      <EmailPhotos caseId={c.id} url={c.photosLink.url} />
      <a href={c.photosLink.url} target="_blank" rel="noreferrer" className="mt-1 inline-block font-medium text-accent underline">
        {c.photosLink.count > 0 ? `Ver as ${c.photosLink.count} fotografias no email original` : "Ver as fotografias no email original"}
      </a>
      <p className="text-xs text-muted-foreground">Abre no webmail do Hostinger (é preciso ter a sessão iniciada).</p>
    </div>
  );
}

/**
 * O essencial como numa conversa: o último email do cliente em cima, à esquerda, e a resposta que propomos por baixo, à direita.
 * O texto que segue para o cliente (na língua dele) abre-se e edita-se aqui, sem ir ao "Ver mais".
 */
function Latest({ c, reply, setReply, canEdit }: { c: CsCaseView; reply: string; setReply: (v: string) => void; canEdit: boolean }) {
  const open = c.status === "para_aprovar" || c.status === "reembolso" || c.status === "escalar";
  const edited = reply !== c.proposedReply;
  const hasClient = !!(c.lastCustomerEmailPt || c.lastCustomerEmailOriginal);
  const hasReply = !!(c.proposedReplyPt || c.proposedReply);
  const hasPhotos = c.images.length > 0 || !!c.photosLink;
  if (!hasClient && !hasReply && !hasPhotos) return null;
  const lastIn = [...c.timeline].reverse().find((t) => t.role === "cliente");
  return (
    <div className="flex flex-col gap-3">
      <div className="mr-auto w-full max-w-[85%] space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-sm">
        <SectionLabel at={lastIn?.at ?? c.lastCustomerAt}>Último email do cliente</SectionLabel>
        {hasClient ? (
          <>
            <p className="whitespace-pre-wrap">{c.lastCustomerEmailPt || c.lastCustomerEmailOriginal}</p>
            {!c.lastCustomerEmailPt && c.language.toUpperCase() !== "PT" && (
              <p className="text-xs text-warning">Texto original ({c.language}): a rotina não gravou a tradução deste email.</p>
            )}
          </>
        ) : (
          <p className="text-muted-foreground">Sem texto do email.</p>
        )}
        {c.lastCustomerEmailPt && c.lastCustomerEmailOriginal && c.lastCustomerEmailOriginal !== c.lastCustomerEmailPt && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Texto original ({c.language})</summary>
            <p className="mt-1 whitespace-pre-wrap">{c.lastCustomerEmailOriginal}</p>
          </details>
        )}
        <CustomerPhotos c={c} />
      </div>
      <div className={`ml-auto w-full max-w-[85%] space-y-2 rounded-lg border p-3 text-sm ${open ? "border-dashed border-accent bg-accent/5" : "border-accent/40 bg-accent/10"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <SectionLabel>{open ? "Resposta proposta (por aprovar)" : "Última resposta guardada (já tratada)"}</SectionLabel>
          {edited && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">Editada</span>}
        </div>
        {hasReply ? (
          <p className="whitespace-pre-wrap">{c.proposedReplyPt || c.proposedReply}</p>
        ) : (
          <p className="text-muted-foreground">Sem resposta proposta.</p>
        )}
        {c.proposedReply && (
          <details className="text-xs" open={edited}>
            <summary className="cursor-pointer text-muted-foreground">
              {canEdit && open ? `Ver e editar o texto que segue (${c.language})` : `Texto que segue (${c.language})`}
            </summary>
            <textarea
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              disabled={!canEdit || !open}
              rows={8}
              className="mt-1 w-full rounded-lg border border-border bg-background p-2 text-sm"
            />
            {edited && (
              <button type="button" onClick={() => setReply(c.proposedReply)} className="text-xs text-muted-foreground underline">
                Repor o texto proposto
              </button>
            )}
          </details>
        )}
        <ReplyAttachments c={c} canEdit={canEdit && open} />
        {c.templateLabel && <p className="text-xs text-muted-foreground">Modelo: {c.templateLabel}</p>}
      </div>
    </div>
  );
}

function fmtSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Anexos que seguem com a resposta: vê-se o que sai antes de aprovar e junta-se ou retira-se enquanto está por aprovar. */
function ReplyAttachments({ c, canEdit }: { c: CsCaseView; canEdit: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  if (!canEdit && c.attachments.length === 0) return null;

  async function call(init: RequestInit, query = "") {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/cs-cases/${c.id}/attachments${query}`, init);
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) setError(j.error || "Não foi possível guardar.");
      else router.refresh();
    } catch {
      setError("Sem ligação ao servidor.");
    } finally {
      setBusy(false);
    }
  }

  async function add(files: FileList | null) {
    for (const f of Array.from(files ?? [])) {
      const form = new FormData();
      form.append("file", f);
      await call({ method: "POST", body: form });
    }
    if (input.current) input.current.value = "";
  }

  return (
    <div className="space-y-1 text-xs">
      {c.attachments.length > 0 && (
        <>
          <p className="font-medium text-muted-foreground">Anexos que seguem com a resposta ({c.attachments.length})</p>
          <ul className="space-y-1">
            {c.attachments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <a href={`/api/cs-images/${a.id}`} target="_blank" rel="noreferrer" className="text-accent underline">
                  {a.name || "anexo"}
                </a>
                <span className="text-muted-foreground">{fmtSize(a.size)}</span>
                {canEdit && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => call({ method: "DELETE" }, `?imageId=${a.id}`)}
                    className="text-muted-foreground underline disabled:opacity-50"
                  >
                    Retirar
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {canEdit && (
        <label className={cn("inline-flex cursor-pointer items-center gap-1 text-muted-foreground underline", busy && "pointer-events-none opacity-50")}>
          {busy ? "A guardar…" : "Juntar anexo (imagem ou PDF, até 4 MB)"}
          <input
            ref={input}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,application/pdf"
            className="sr-only"
            onChange={(e) => add(e.target.files)}
          />
        </label>
      )}
      {error && <p className="text-negative">{error}</p>}
    </div>
  );
}

function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });
}

function fmtWhen(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
}

/** Ponto de situação de um pedido de alteração de morada: PrimeFlow e Mia. */
function AddressStatus({ c, mia }: { c: CsCaseView; mia: CsMiaMessageView[] }) {
  const adj = c.addressAdjusted?.done ? c.addressAdjusted : null;
  const sorted = [...mia].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const last = sorted[0];
  let primeTone = "border-warning/60 bg-warning/10";
  let prime = "Ainda não alterada na PrimeFlow.";
  if (adj) {
    primeTone = "border-accent/40 bg-accent/10";
    prime = `Alterada na PrimeFlow${adj.at ? ` a ${fmtWhen(adj.at)}` : ""}${adj.orderName ? ` (${adj.orderName})` : ""}: ${adj.address}.`;
  }
  let miaTone = "border-border";
  let miaText = adj ? "Pedido à Mia não necessário, a morada já foi alterada." : "Sem pedido à Mia preparado.";
  if (last) {
    if (last.status === "respondida" && last.replyReviewed === false) {
      miaTone = "border-warning/60 bg-warning/10";
      miaText = `Resposta da Mia por rever (pode ser só "vamos verificar")${last.reply ? `: ${last.reply}` : "."}`;
    } else if (last.status === "respondida") {
      miaTone = "border-accent/40 bg-accent/10";
      miaText = `Mia respondeu${last.reply ? `: ${last.reply}` : "."}`;
    } else if (last.status === "enviada") {
      miaTone = "border-warning/60 bg-warning/10";
      miaText = `Pedido enviado à Mia a ${fmtWhen(last.updatedAt)}, sem resposta registada.`;
    } else if (adj) {
      miaText = "Rascunho para a Mia por enviar, mas já não é preciso (morada alterada na PrimeFlow).";
    } else {
      miaTone = "border-warning/60 bg-warning/10";
      miaText = "Pedido à Mia preparado, ainda por enviar. Copie-o na secção Mia.";
    }
  } else if (!adj) {
    miaTone = "border-warning/60 bg-warning/10";
  }
  // Só conta como confirmado depois de alguém ler a resposta (a importação liga-a só pelo número da encomenda).
  const miaConfirmed = last?.status === "respondida" && last.replyReviewed !== false;
  const mustInform = !!adj || miaConfirmed;
  const informed = !!adj?.customerNotifiedAt;
  let clientTone = "border-border";
  let clientText = "Cliente: ainda sem alteração a comunicar.";
  if (mustInform && informed) {
    clientTone = "border-accent/40 bg-accent/10";
    clientText = `Cliente: já avisado da alteração a ${fmtWhen(adj?.customerNotifiedAt)}.`;
  } else if (mustInform) {
    clientTone = "border-warning/60 bg-warning/10";
    clientText = "Cliente: falta avisar que a morada foi atualizada. O cliente não vai escrever outra vez, por isso a rotina prepara a confirmação e fica em Para aprovar.";
  }
  // Aviso de morada enviado por nós e o cliente ainda não respondeu: nada a fazer pelo Emanuel (ficheiro 09, 19/12/2026).
  const waiting = !adj && !last && !!c.addressNotice && c.status === "a_aguardar_cliente";
  if (waiting) {
    primeTone = "border-border";
    prime = "Por alterar: à espera da morada do cliente.";
    miaTone = "border-border";
    miaText = "Não é preciso pedido à Mia (encomenda por expedir).";
  }
  const nextStep = waiting && c.addressNotice
    ? `Aviso de morada enviado a ${fmtWhen(c.addressNotice.sentAt)}. À espera do cliente. Se não responder até ${fmtWhen(c.addressNotice.deadline)}, a rotina confirma a morada atual no Shopify e na PrimeFlow.`
    : adj
    ? informed
      ? "Tratado: nada a fazer."
      : "Nada a fazer na PrimeFlow (já alterada pela rotina). Só falta aprovar a confirmação ao cliente."
    : last?.status === "enviada"
      ? "À espera da resposta da Mia."
      : last?.status === "rascunho"
        ? "Envie o pedido à Mia (secção Mia)."
        : "A morada ainda não foi alterada. A alteração é da rotina.";
  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <p className="text-[13px] font-medium">Ponto de situação da morada</p>
      <p className="text-xs text-muted-foreground">{nextStep}</p>
      <p className={`rounded-md border p-2 ${primeTone}`}><span className="font-medium">PrimeFlow:</span> {prime}</p>
      <p className={`rounded-md border p-2 ${miaTone}`}><span className="font-medium">Mia:</span> {miaText}</p>
      <p className={`rounded-md border p-2 ${clientTone}`}>{clientText}</p>
    </div>
  );
}

const KIND_TONE: Record<HistoryKind, string> = {
  cliente: "bg-muted text-foreground",
  nos: "bg-accent/15 text-accent",
  decisao: "bg-warning/15 text-warning",
  chefe: "bg-muted text-muted-foreground",
  retido: "bg-negative/10 text-negative",
  rotina: "bg-muted text-muted-foreground",
};

function sortedTimeline(c: CsCaseView) {
  return [...c.timeline].sort((a, b) => (a.n || 999) - (b.n || 999));
}

/** Só os emails trocados, por ordem: cliente à esquerda, nós à direita. */
function caseEmails(c: CsCaseView) {
  return threadEmails(c.timeline, { original: c.lastCustomerEmailOriginal, pt: c.lastCustomerEmailPt, at: c.lastCustomerAt });
}

function EmailThread({ c }: { c: CsCaseView }) {
  const emails = caseEmails(c);
  if (!emails.length) return <p className="text-sm text-muted-foreground">Ainda não há emails guardados neste caso. O que a rotina registou está no Histórico.</p>;
  const missing = c.timeline.some((t) => !t.emailOriginal && !t.emailPt && /resposta\s+(aprovada\s+)?enviada/i.test(t.summary));
  return (
    <div className="flex flex-col gap-2">
      {emails.map((e, i) => (
        <div key={i} className="flex flex-col">
          {e.summaryOnly ? (
            <div className="mr-auto max-w-[80%] rounded-lg border border-dashed border-border bg-muted/20 p-2.5 text-sm">
              <p className="text-[11px] font-semibold uppercase tracking-wide opacity-70">
                Email do cliente{e.at ? ` · ${fmtWhen(e.at)}` : ""}
              </p>
              <p className="mt-1 whitespace-pre-wrap">{e.pt}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">Resumo da rotina: o texto deste email não ficou guardado.</p>
            </div>
          ) : (
            <EmailBubble role={e.role} at={e.at} pt={e.pt} original={e.original} />
          )}
          {e.fromCase && <p className="mr-auto mt-0.5 text-[11px] text-muted-foreground">Texto guardado só nos dados do caso (a rotina não o pôs na cronologia).</p>}
        </div>
      ))}
      {missing && (
        <p className="text-xs text-muted-foreground">Há respostas nossas enviadas sem o texto guardado; estão no Histórico, só com o resumo.</p>
      )}
    </div>
  );
}

/** Uma linha por passo (mais recente primeiro): data, tipo e a primeira frase; o resto abre ao carregar. */
function HistoryList({ c }: { c: CsCaseView }) {
  const items = sortedTimeline(c).reverse();
  if (!items.length) return <p className="text-sm text-muted-foreground">Sem histórico.</p>;
  return (
    <ol className="divide-y divide-border rounded-lg border border-border">
      {items.map((t, i) => {
        const kind = historyKind(t);
        const { head, rest } = headline(t.summary);
        const row = (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">{fmtWhen(t.at) || "—"}</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${KIND_TONE[kind]}`}>{HISTORY_LABEL[kind]}</span>
            <span className="min-w-0 flex-1">
              <Highlighted text={head || "(sem nota)"} />
            </span>
          </div>
        );
        return (
          <li key={i} className="p-2 text-sm">
            {rest ? (
              <details>
                <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  {row}
                  <span className="ml-[5.5rem] text-xs text-muted-foreground underline">ver tudo</span>
                </summary>
                <p className="mt-1 whitespace-pre-wrap pl-[5.5rem] text-muted-foreground">
                  <Highlighted text={t.summary} />
                </p>
              </details>
            ) : (
              row
            )}
          </li>
        );
      })}
    </ol>
  );
}

type MoreTab = "emails" | "historico" | "dados";

/** "Ver mais" arrumado em três separadores: emails, histórico da rotina e dados do caso. */
function MoreDetails({ c }: { c: CsCaseView }) {
  const [tab, setTab] = useState<MoreTab>("emails");
  const emailCount = caseEmails(c).length;
  const tabs: [MoreTab, string][] = [
    ["emails", `Emails (${emailCount})`],
    ["historico", `Histórico (${c.timeline.length})`],
    ["dados", "Dados do caso"],
  ];
  return (
    <details className="rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium text-muted-foreground">Ver mais: emails, histórico e dados do caso</summary>
      <div className="mt-3 space-y-3">
        <div role="tablist" className="flex flex-wrap gap-1 border-b border-border">
          {tabs.map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={cn(
                "-mb-px border-b-2 px-3 py-1.5 text-sm font-medium",
                tab === k ? "border-accent text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === "emails" && (
          <>
            <p className="text-xs text-muted-foreground">Todos os emails, do mais antigo ao mais recente. Cliente à esquerda, nós à direita.</p>
            <EmailThread c={c} />
          </>
        )}
        {tab === "historico" && (
          <>
            <p className="text-xs text-muted-foreground">O que a rotina, o Chefe e as decisões registaram, do mais recente ao mais antigo.</p>
            <HistoryList c={c} />
          </>
        )}
        {tab === "dados" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Email">{c.customerEmail}</Field>
            <Field label="Valor">{c.orderValue}</Field>
            <Field label="Tipo de caso">{CS_ISSUE_LABEL[c.issueType]}</Field>
            <Field label="Modelo de resposta">{c.templateLabel}</Field>
            <Field label="Estado e rastreio">{c.trackingStatus}</Field>
            <Field label="Motivo">{c.complaintReason}</Field>
            <Field label="Ofertas feitas e recusadas">{c.offered}</Field>
            <Field label="O que o cliente pede agora">{c.requests}</Field>
            <Field label="A sua última nota">{c.managerNote}</Field>
            <Field label="Caso aberto a">{fmtWhen(c.openedAt)}</Field>
          </div>
        )}
      </div>
    </details>
  );
}

function CaseCard({ c, mia, changes, canEdit }: { c: CsCaseView; mia: CsMiaMessageView[]; changes: ChangeView[]; canEdit: boolean }) {
  const { run, pending, error } = useRun();
  const [dialog, setDialog] = useState<"rejeitado" | "escalado" | null>(null);
  const [reason, setReason] = useState("");
  const [reply, setReply] = useState(c.proposedReply);
  const [decisionText, setDecisionText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [negotiated, setNegotiated] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const comp = c.compensation;
  const needsConfirm = comp?.status === "proposta";
  const edited = reply !== c.proposedReply;
  const approve = (confirmCompensation: boolean) =>
    run(() =>
      decideCsCaseAction({
        caseId: c.id,
        decision: edited ? "aprovado_com_edicao" : "aprovado",
        // Só a nota escrita nesta decisão: reaproveitar a nota antiga fazia a rotina reter o envio por "não bater com a nota".
        note: decisionText.trim(),
        editedReply: edited ? reply : undefined,
        confirmCompensation,
        negotiatedCompensation: confirmCompensation && negotiated,
      }),
    );
  const mustNegotiate = !!comp && needsNegotiation(comp);
  const refundLocked = c.status === "reembolso" || c.classification === "vermelho";
  const canDecide = (c.status === "para_aprovar" || c.status === "reembolso" || c.status === "escalar") && groupOf(c) !== "aprovado";
  // Reverter: aprovação ainda por enviar, ou "não responder"; nunca com a compensação já em execução ou executada.
  const compBusy = comp?.status === "em_execucao" || comp?.status === "executada";
  const canRevert = (groupOf(c) === "aprovado" || c.decision === "nao_responder") && !compBusy;

  return (
    <div className="space-y-4 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{c.customerName || c.customerEmail}</h2>
        <Pill tone={c.classification}>{c.classification}</Pill>
        {c.decision === "nao_responder" && <NoReplyBadge />}
        <span className="rounded-full border border-border px-2 py-0.5 text-xs">{CS_ISSUE_LABEL[c.issueType]}</span>
        <span className="text-xs text-muted-foreground">
          {CS_STORE_LABEL[c.store]} · {c.language}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">
        {c.orderNumber} · {c.items}
      </p>
      <p className="text-xs text-muted-foreground">
        {c.lastSentHours === null
          ? "Ainda não enviámos nenhum email a este cliente."
          : `Último email enviado ao cliente ${sinceLabel(c.lastSentHours)}.`}{" "}
        {c.customerWrote ? `Último email do cliente a ${fmtDay(c.lastCustomerAt)}.` : "O cliente ainda não escreveu."}
      </p>
      <CaseSummary c={c} />
      {c.threat && (
        <div className="rounded-lg border border-negative/60 bg-negative/10 p-3 text-sm">
          <p className="flex items-center gap-1.5 text-[13px] font-medium text-negative"><TriangleAlert className="h-4 w-4" aria-hidden /> O cliente ameaçou chargeback ou contestar o pagamento</p>
          {c.threat.text && <p className="mt-1 whitespace-pre-wrap">{c.threat.text}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            Registar tudo com datas, não reembolsar por fora e ver se já há disputa aberta.
          </p>
        </div>
      )}
      {c.pfDispute && c.pfDispute.status !== "resolvida" && (
        <div className="rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">
          <p className="font-medium">Disputa pendente do nosso lado no PrimeFlow ({c.pfDispute.status.replace(/_/g, " ")})</p>
          {c.pfDispute.supplierReply && (
            <p className="mt-1 whitespace-pre-wrap text-muted-foreground">
              Resposta do fornecedor ({c.pfDispute.inOurInterest === false ? "não nos serve" : c.pfDispute.inOurInterest ? "serve-nos" : "por avaliar"}): {c.pfDispute.supplierReply}
            </p>
          )}
        </div>
      )}
      {comp && (
        <div className="rounded-lg border border-border p-3 text-sm">
          <p className="font-medium">
            {compensationLabel(comp)}: {comp.percent}%
            {comp.baseAmount ? ` de ${comp.baseAmount.toLocaleString("pt-PT", { style: "currency", currency: "EUR" })}${comp.baseNote ? ` (${comp.baseNote})` : ""}` : ""} (
            {comp.amount.toLocaleString("pt-PT", { style: "currency", currency: "EUR" })})
          </p>
          {comp.negotiatedAt ? (
            <p className="mt-1 inline-block rounded-full border border-accent/60 bg-accent/10 px-2 py-0.5 text-xs font-medium">
              Negociada pelo Emanuel, fora do funil ({fmtDay(comp.negotiatedAt)})
            </p>
          ) : (
            mustNegotiate && (
              <p className="mt-1 rounded-md bg-warning/10 px-2 py-1 text-xs font-medium text-warning">
                Fora do funil{comp.baseAmount ? " e só sobre parte dos artigos" : ""}: só avança se a aprovar com a marca «Negociada por mim».
              </p>
            )
          )}
          <p className="text-muted-foreground">
            {comp.status === "proposta" && "Por confirmar: só é executado depois de aprovar e confirmar."}
            {comp.status === "confirmada" && "Confirmado: a rotina executa no Shopify na próxima execução."}
            {comp.status === "em_execucao" && "A executar."}
            {comp.status === "executada" && `Executado${comp.transactionId ? ` (${comp.transactionId})` : ""}.`}
            {comp.status === "falhada" && `Falhou: ${comp.error || "ver cronologia"}. Trate manualmente.`}
          </p>
        </div>
      )}
      {c.issueType === "alteracao_morada" && <AddressStatus c={c} mia={mia} />}
      <CaseChanges changes={changes} />
      <Latest c={c} reply={reply} setReply={setReply} canEdit={canEdit} />
      {c.decisionQuestion && (
        <DecisionBox question={c.decisionQuestion} value={decisionText} onChange={setDecisionText} disabled={!canEdit} />
      )}

      {refundLocked && (
        <p className="text-xs text-warning">
          Reembolsos e casos vermelhos são sempre decididos por si. Sem compensação confirmada, aprovar não executa nada no Shopify.
        </p>
      )}
      {c.decision && (
        <p className="text-xs text-muted-foreground">
          Última decisão: {CS_DECISION_LABEL[c.decision] ?? c.decision}
          {groupOf(c) === "aprovado" && ". Já aprovado, a aguardar envio pela rotina da caixa."}
          {c.decision === "nao_responder" &&
            (c.emailFiledAt
              ? ". Nada foi enviado ao cliente; o Claude arrumou o email."
              : ". Nada é enviado ao cliente; o Claude arruma o email na próxima execução da rotina.")}
        </p>
      )}
      {error && <p className="text-sm text-negative">{error}</p>}

      {canEdit && (canDecide || c.status === "escalar" || c.status === "reembolso") && (
        <div className="flex flex-wrap gap-2">
          {canDecide && (<>
          <button
            type="button"
            disabled={pending}
            onClick={() => (needsConfirm ? setConfirming(true) : approve(false))}
            className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
          >
            {edited ? "Aprovar com edição" : "Aprovar"}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              if (decisionText.trim() && !reason) setReason(decisionText.trim());
              setDialog("rejeitado");
            }}
            className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
          >
            Rejeitar
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              if (decisionText.trim() && !reason) setReason(decisionText.trim());
              setDialog("escalado");
            }}
            className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
          >
            Escalar
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => setSkipping(true)}
            className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
          >
            🔕 Não responder
          </button>
          </>)}
          {(c.status === "escalar" || c.status === "reembolso") && (
            <button
              type="button"
              disabled={pending}
              onClick={() => run(() => closeCsCaseAction({ caseId: c.id }))}
              className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
            >
              Marcar como tratado
            </button>
          )}
        </div>
      )}
      {canEdit && canRevert && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => revertCsDecisionAction({ caseId: c.id }))}
            className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
          >
            {c.decision === "nao_responder" ? "Reverter «não responder»" : "Reverter aprovação"}
          </button>
        </div>
      )}
      <MoreDetails c={c} />
      {skipping && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md space-y-3 rounded-lg border border-border bg-surface p-4">
            <h3 className="text-base font-semibold">Não responder a este cliente?</h3>
            <p className="text-sm">
              Nada é enviado. Na próxima execução, o Claude arruma o email em Respondidos e o caso fica resolvido, com o
              sinal 🔕 para a equipa não responder. Pode reverter enquanto quiser.
            </p>
            {comp?.status === "proposta" && (
              <p className="text-xs text-muted-foreground">A compensação proposta fica por confirmar e não é executada.</p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSkipping(false)} className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted">
                Cancelar
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setSkipping(false);
                  run(() => decideCsCaseAction({ caseId: c.id, decision: "nao_responder", note: decisionText.trim() }));
                }}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
              >
                Sim, não responder
              </button>
            </div>
          </div>
        </div>
      )}
      {confirming && comp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md space-y-3 rounded-lg border border-border bg-surface p-4">
            <h3 className="text-base font-semibold">Confirmar compensação</h3>
            <p className="text-sm">{confirmationText(comp, c.orderNumber)}</p>
            {outOfFunnel(comp.kind, comp.percent) && (
              <p className="rounded-md bg-warning/10 px-2 py-1 text-xs font-medium text-warning">{outOfFunnel(comp.kind, comp.percent)}</p>
            )}
            {mustNegotiate && (
              <label className="flex items-start gap-2 rounded-md border border-border p-2 text-sm">
                <input type="checkbox" checked={negotiated} onChange={(e) => setNegotiated(e.target.checked)} className="mt-0.5" />
                <span>
                  <span className="font-medium">Negociada por mim.</span> Sei que está fora do funil e autorizo este valor. Fica registado na cronologia.
                </span>
              </label>
            )}
            <p className="text-xs text-muted-foreground">Depois de confirmar, a rotina executa no Shopify uma única vez.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirming(false)} className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted">
                Cancelar
              </button>
              <button
                type="button"
                disabled={pending || (mustNegotiate && !negotiated)}
                onClick={() => {
                  setConfirming(false);
                  approve(true);
                }}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
              >
                Sim, confirmo
              </button>
            </div>
          </div>
        </div>
      )}
      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md space-y-3 rounded-lg border border-border bg-surface p-4">
            <h3 className="text-base font-semibold">
              {dialog === "rejeitado" ? "Porque rejeita esta resposta?" : "Porque escala este caso?"}
            </h3>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={4}
              autoFocus
              placeholder={
                dialog === "rejeitado"
                  ? "Diga o que mudar, por exemplo: oferecer 30%."
                  : "Diga o que precisa de decidir."
              }
              className="w-full rounded-lg border border-border bg-background p-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDialog(null);
                  setReason("");
                }}
                className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={pending || !reason.trim()}
                onClick={() => {
                  const decision = dialog;
                  const note = reason.trim();
                  setDialog(null);
                  setReason("");
                  run(() => decideCsCaseAction({ caseId: c.id, decision, note }));
                }}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
              >
                {dialog === "rejeitado" ? "Rejeitar" : "Escalar"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------- Templates -------------------------------- */

/** Aprovações seguidas sem edição necessárias para um template poder seguir sem aprovação. */


function TemplatesTab({ templates, canEdit }: { templates: CsTemplateView[]; canEdit: boolean }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Por defeito, todos os templates exigem a sua aprovação. Com {AUTONOMY_THRESHOLD} aprovações sem edição,
        o template fica pronto para autonomia e o botão pisca; só passa a seguir sozinho quando o ativar. Os que
        seguem sozinhos mostram o aviso «Envio automático ativo». Uma resposta que rejeitou ou que o Chefe reviu
        antes de a aprovar conta como editada, não como aprovação sem edição.
      </p>
      {templates.map((t) => (
        <TemplateRow key={t.id} t={t} canEdit={canEdit} />
      ))}
    </div>
  );
}

function TemplateRow({ t, canEdit }: { t: CsTemplateView; canEdit: boolean }) {
  const { run, pending, error } = useRun();
  const [label, setLabel] = useState(t.label);
  const [body, setBody] = useState(t.body);
  const eligible = t.approvedClean >= AUTONOMY_THRESHOLD && !t.autoSend && !t.alwaysManual;
  const dirty = label !== t.label || body !== t.body;

  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs tabular-nums text-muted-foreground">#{t.number}</span>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          disabled={!canEdit}
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm"
        />
        <Pill tone={t.classification}>{t.classification}</Pill>
        <span className="text-xs tabular-nums text-muted-foreground">
          {t.approvedClean} sem edição · {t.approvedEdited} editado{t.approvedEdited === 1 ? "" : "s"}
          {" "}de {AUTONOMY_THRESHOLD} necessárias
        </span>
        {t.autoSend && !t.alwaysManual && (
          <span className="animate-pulse rounded-md bg-positive/15 px-2 py-1 text-xs font-medium text-positive">
            Envio automático ativo
          </span>
        )}
        {eligible && canEdit && (
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => setCsTemplateAutoAction({ templateId: t.id, autoSend: true }))}
            className="animate-pulse rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-foreground disabled:opacity-50"
          >
            Pronto: ativar envio automático
          </button>
        )}
        <label className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={t.autoSend}
            disabled={!canEdit || pending || t.alwaysManual}
            onChange={(e) => run(() => setCsTemplateAutoAction({ templateId: t.id, autoSend: e.target.checked }))}
          />
          {t.alwaysManual ? "Aprovação obrigatória" : t.autoSend ? "Pode seguir sozinho" : "Aprovação obrigatória"}
        </label>
      </div>
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        disabled={!canEdit}
        rows={3}
        placeholder="Texto do template, com variáveis entre parêntesis retos, ex.: [Nome], [#], [rastreio]"
        className="w-full rounded-md border border-border bg-background p-2 text-sm"
      />
      {error && <p className="text-sm text-negative">{error}</p>}
      {canEdit && dirty && (
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => saveCsTemplateAction({ templateId: t.id, label, body }))}
          className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
        >
          Guardar template
        </button>
      )}
    </div>
  );
}

/* ----------------------------------- Mia ----------------------------------- */

function MiaTab({ messages, canEdit, whatsapp }: { messages: CsMiaMessageView[]; canEdit: boolean; whatsapp: MiaWhatsAppSend }) {
  const { run, pending, error } = useRun();
  const [copied, setCopied] = useState(false);
  const confirmSend = useConfirmMiaSend();
  const uninterpreted = miaUninterpreted(useMiaCoverage());
  const { fresh, reminders, held, waiting } = planMiaBatch(messages, Date.now());
  const toSend = [...fresh, ...reminders];
  // Depois de uma resposta intermédia da Mia, o lembrete usa o texto de seguimento escrito pela rotina, não a pergunta original.
  const text = miaBatchMessage(fresh.map((m) => m.textEn), reminders.map(reminderText));
  // Em português para o Emanuel ver o que aprova; à Mia segue sempre o texto em inglês.
  const textPt = miaBatchMessagePt(fresh.map((m) => m.textPt), reminders.map((m) => m.textPt));

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Mensagem para a Mia</h2>
        {uninterpreted && (
          <p className="rounded-lg border border-negative/40 bg-surface p-3 text-sm font-medium text-negative">{MIA_ROUTINE_HINT}</p>
        )}
        {toSend.length === 0 ? (
          <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">Nada por enviar à Mia.</p>
        ) : (
          <div className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
            {textPt ? (
              <>
                <p className="whitespace-pre-wrap">{textPt}</p>
                <OriginalText text={text} />
              </>
            ) : (
              <p className="whitespace-pre-wrap">{text}</p>
            )}
            {canEdit && (
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  confirmSend(() => {
                    void navigator.clipboard.writeText(text);
                    setCopied(true);
                    run(() => sendMiaBatchAction({ ids: toSend.map((m) => m.id) }));
                  })
                }
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
              >
                {copied ? "Copiado e marcado como enviado" : "Copiar e marcar como enviado"}
              </button>
            )}
            <MiaWhatsAppApprove send={whatsapp} ids={toSend.map((m) => m.id)} text={text} textPt={textPt} />
          </div>
        )}
        {held.length > 0 && (
          <div className="space-y-1 rounded-lg border border-negative/40 bg-surface p-3 text-sm">
            <p className="font-medium">Lembretes parados (não entram na mensagem)</p>
            {held.map(({ message: m, why }) => (
              <p key={m.id} className="text-muted-foreground">
                {m.textPt} <span className="font-medium text-negative">({why})</span>
              </p>
            ))}
          </div>
        )}
        <MiaWhatsAppQueue send={whatsapp} />
        {waiting.length > 0 && (
          <div className="space-y-1 rounded-lg border border-border bg-surface p-3 text-sm">
            <p className="font-medium">À espera da resposta da Mia</p>
            {waiting.map((m) => (
              <p key={m.id} className="text-muted-foreground">{m.textPt}</p>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Conversa da Mia</h2>
        <MiaChatView chat={whatsapp.chat} />
        {canEdit && <MiaChatImport />}
      </section>
      {error && <p className="text-sm text-negative lg:col-span-2">{error}</p>}
    </div>
  );
}

/** Lê um .txt ou o .zip que o WhatsApp gera ao exportar (extrai o primeiro .txt). */
async function readChatFile(f: File): Promise<string> {
  const buf = await f.arrayBuffer();
  const b = new DataView(buf);
  if (b.byteLength < 4 || b.getUint32(0, true) !== 0x04034b50) return new TextDecoder().decode(buf);
  let o = 0;
  while (o + 30 <= b.byteLength && b.getUint32(o, true) === 0x04034b50) {
    const flags = b.getUint16(o + 6, true);
    const method = b.getUint16(o + 8, true);
    const csize = b.getUint32(o + 18, true);
    const nlen = b.getUint16(o + 26, true);
    const xlen = b.getUint16(o + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, o + 30, nlen));
    const start = o + 30 + nlen + xlen;
    if (flags & 8) throw new Error("zip");
    if (name.toLowerCase().endsWith(".txt")) {
      const data = new Uint8Array(buf, start, csize);
      if (method === 0) return new TextDecoder().decode(data);
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new TextDecoder().decode(await new Response(stream).arrayBuffer());
    }
    o = start + csize;
  }
  throw new Error("zip");
}

function MiaChatImport() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [text, setText] = useState("");
  const [senders, setSenders] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const send = (body: string, name: string) =>
    start(async () => {
      const r = await importMiaChatAction({ text: body, miaName: name });
      if (r.error) setMsg(r.error);
      else if (r.senders) { setSenders(r.senders); setMsg("Quem é a Mia nesta conversa?"); }
      else { setSenders([]); setText(""); setMsg(`Importado: ${r.imported ?? 0} mensagens da Mia. Conversa guardada com as suas mensagens (${r.saved ?? 0} novas). ${r.markedSent ? `${r.markedSent} rascunho(s) passaram a enviados, porque a conversa mostra que já os enviou. ` : ""}Reveja as respostas e as perguntas pendentes. Conversa lida até ${new Date(r.until as string).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon" })}.${r.missingInvoices?.length ? ` Há ${r.missingInvoices.length} faturas anunciadas pela Mia por importar; veja o separador Faturas.` : ""}`); router.refresh(); }
    });
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="font-medium">Importar a conversa da Mia</p>
      <p className="text-muted-foreground">No WhatsApp: abrir a conversa, Exportar conversa, sem multimédia, e escolher aqui o ficheiro (.zip ou .txt). Importa logo ao escolher.</p>
      <label className={cn("inline-block cursor-pointer rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground", pending && "opacity-50")}>
        {pending ? "A importar..." : "Importar conversa"}
        <input
          type="file"
          className="sr-only"
          disabled={pending}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            try {
              const t = await readChatFile(f);
              if (!t.trim()) return setMsg("O ficheiro está vazio.");
              setText(t);
              setSenders([]);
              send(t, "");
            } catch {
              setMsg("Não consegui ler este ficheiro. Exporte a conversa sem multimédia, em .txt ou .zip.");
            }
          }}
        />
      </label>
      {senders.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {senders.map((n) => (
            <button key={n} type="button" disabled={pending} onClick={() => send(text, n)} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted">{n}</button>
          ))}
        </div>
      )}
      {msg && <p className="text-xs text-muted-foreground">{msg}</p>}
    </div>
  );
}

/* ------------------------------- Visão geral ------------------------------- */

function OverviewTab({ cases }: { cases: CsCaseView[] }) {
  const open = cases.filter((c) => c.status !== "resolvido" && c.status !== "respondido");
  const stalled = open.filter((c) => c.ageDays > 7);
  const oldest = open.reduce((m, c) => Math.max(m, c.ageDays), 0);
  const byType = new Map<string, number>();
  for (const c of cases) byType.set(c.issueType, (byType.get(c.issueType) ?? 0) + 1);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Casos abertos", String(open.length)],
          ["Parados (mais de 7 dias)", String(stalled.length)],
          ["Mais antigo", `${oldest} d`],
          ["Reembolsos pendentes", String(cases.filter((c) => c.status === "reembolso").length)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border bg-surface p-4">
            <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {CS_STORES.map((s) => {
          const mine = open.filter((c) => c.store === s);
          return (
            <div key={s} className="rounded-lg border border-border bg-surface p-4">
              <p className="text-sm font-semibold">{CS_STORE_LABEL[s]}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {mine.length} abertos · {mine.filter((c) => c.ageDays > 7).length} parados
              </p>
            </div>
          );
        })}
      </div>
      <div className="rounded-lg border border-border bg-surface p-4">
        <p className="text-sm font-semibold">Queixas por tipo</p>
        <ul className="mt-2 space-y-1 text-sm">
          {[...byType.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => (
            <li key={k} className="flex justify-between">
              <span>{CS_ISSUE_LABEL[k as keyof typeof CS_ISSUE_LABEL] ?? k}</span>
              <span className="tabular-nums">{n}</span>
            </li>
          ))}
          {byType.size === 0 && <li className="text-muted-foreground">Sem dados ainda.</li>}
        </ul>
      </div>
    </div>
  );
}

/* ---------------------------- Prazos e alertas ---------------------------- */

const ALERT_LABEL: Record<CsAlertLevel, string> = {
  critico: "Crítico",
  aviso: "Aviso",
  info: "Info",
};
const ALERT_CLASS: Record<CsAlertLevel, string> = {
  critico: "text-negative",
  aviso: "text-warning",
  info: "text-muted-foreground",
};

function DeadlinesTab({ alerts }: { alerts: ReturnType<typeof computeCsAlerts> }) {
  const R = CS_RULES;
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4">
        <p className="text-sm font-semibold">Alertas ({alerts.length})</p>
        {alerts.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Sem encomendas em atraso nem respostas pendentes.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {alerts.map((a) => (
              <li key={a.id} className="flex flex-col gap-0.5 py-2 text-sm">
                <div className="flex items-center gap-2">
                  <span className={cn("text-xs font-semibold uppercase", ALERT_CLASS[a.level])}>
                    {ALERT_LABEL[a.level]}
                  </span>
                  <span className="font-medium">{a.title}</span>
                </div>
                <p className="text-muted-foreground">{a.detail}</p>
                <p>{a.action}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="rounded-lg border border-border bg-surface p-4">
        <p className="text-sm font-semibold">Regras de seguimento</p>
        <ul className="mt-2 space-y-1 text-sm">
          <li>Resposta ao cliente: ideal {R.respostaIdealH} h, limite {R.respostaLimiteH} h.</li>
          <li>Ciclo de emails: dias {R.recontactoDias.join(", ")}; ao dia {R.propostaReembolsoDia} prepara-se o reembolso e ao dia {R.reembolsoAgoraDia} reembolsa-se agora (decide o Emanuel).</li>
          <li>Mia: seguir após {R.miaSeguirH} h sem resposta; escalar ao Emanuel após {R.miaEscalarH} h.</li>
          <li>Reembolsos e escalados parados mais de {R.decisaoEmanuelH} h aparecem como críticos.</li>
          <li>Casos abertos há {R.riscoDisputaDia} dias ou mais têm risco de disputa.</li>
        </ul>
      </div>
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-[13px] text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Fase</th>
              <th className="px-4 py-2 font-medium">Prazo</th>
              <th className="px-4 py-2 font-medium">O que fazer</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {CS_PHASES.map((p) => (
              <tr key={p.fase} className="align-top">
                <td className="px-4 py-2 font-medium">{p.fase}</td>
                <td className="px-4 py-2">{p.prazo}</td>
                <td className="px-4 py-2">{p.acao}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}


/* -------------------------------- Produtos -------------------------------- */

const COMPLAINT_TYPES = new Set(["qualidade", "troca_tamanho", "devolucao", "reembolso", "disputa"]);

const GENERIC_SUEDE = "Casaco de camurça (modelo não identificado)";

/** Nome do produto sem variante, quantidade, nº de encomenda nem segundo artigo. */
function productName(items: string): string {
  const first = items.split(",")[0];
  const name = first
    .replace(/\([^)]*\)/g, " ") // variantes e notas entre parênteses
    .split(/;|\.\s/)[0] // notas e segundos artigos separados por ; ou ponto
    .split(/\s\+\s/)[0] // "A + B": fica só o primeiro artigo
    .replace(/^\s*\d+\s*x\s+/i, "") // "2x "
    .replace(/^\s*#\d+\s+/, "") // "#1066 "
    .replace(/\s+x\d+$/i, "") // " x2" no fim
    .replace(/\s+/g, " ")
    .trim();
  if (!name || /^sem (encomenda|produto)/i.test(name)) return "Sem produto";
  // Descrições vagas do casaco de camurça (sem nome de modelo) ficam numa só linha.
  if (/^giacca (in|di) (camoscio|pelle scamosciata)( marrone)?$/i.test(name)) return GENERIC_SUEDE;
  return name;
}

/** Chave para juntar o mesmo produto escrito de formas ligeiramente diferentes. */
function productKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function ProductsTab({ cases }: { cases: CsCaseView[] }) {
  const rows = useMemo(() => {
    const complaints = cases.filter((c) => COMPLAINT_TYPES.has(c.issueType));
    // Nomes limpos e respetivas chaves; um nome com pelo menos 3 palavras absorve os que
    // começam por ele (ex.: "... Scamosciata Brown L" fica junto de "... Scamosciata").
    const keys = [
      ...new Set(
        complaints.map((c) => productName(c.items)).filter((n) => n !== GENERIC_SUEDE).map(productKey),
      ),
    ].sort((a, b) => a.length - b.length);
    const canonical = (key: string) =>
      keys.find((k) => k.split(" ").length >= 3 && (key === k || key.startsWith(k + " "))) ?? key;
    const map = new Map<string, { name: string; total: number; week: number; reasons: Map<string, number> }>();
    for (const c of complaints) {
      const name = productName(c.items);
      const key = canonical(productKey(name));
      const row = map.get(key) ?? { name, total: 0, week: 0, reasons: new Map() };
      if (name.length < row.name.length) row.name = name;
      row.total += 1;
      if (c.ageDays <= 7) row.week += 1;
      const reason = c.complaintReason.trim() || CS_ISSUE_LABEL[c.issueType];
      row.reasons.set(reason, (row.reasons.get(reason) ?? 0) + 1);
      map.set(key, row);
    }
    return [...map.values()]
      .map((r) => ({
        name: r.name,
        total: r.total,
        week: r.week,
        reasons: [...r.reasons.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t),
      }))
      .sort((a, b) => b.total - a.total || b.week - a.week);
  }, [cases]);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Produtos com mais reclamações (qualidade, tamanho, devolução, reembolso e disputa). 3 ou mais numa semana
        marcam o produto como de risco, para avisar a cadeia de abastecimento.
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Ainda não há reclamações registadas.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-[13px] text-muted-foreground">
              <tr>
                <th className="p-3">#</th>
                <th className="p-3">Produto</th>
                <th className="p-3">Reclamações</th>
                <th className="p-3">Últimos 7 dias</th>
                <th className="p-3">Porque reclamam</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.name} className="border-t border-border align-top">
                  <td className="p-3">{i + 1}</td>
                  <td className="p-3 font-medium">
                    {r.name}
                    {r.week >= 3 && <span className="ml-2 text-xs text-negative">Produto de risco</span>}
                  </td>
                  <td className="p-3">{r.total}</td>
                  <td className="p-3">{r.week}</td>
                  <td className="p-3">{r.reasons.slice(0, 3).join("; ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
