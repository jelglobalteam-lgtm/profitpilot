"use client";

import { CostBox, PromiseBox, TypedAmount } from "@/components/cost-confirm";
import { costInCase, eur, scanReplyPromises } from "@/lib/cost-guard-core";
import { parseLocaleNumber } from "@/lib/parse-number";
import { HelpTip } from "@/components/help-tip";
import { TRIAL_RESULT_LABEL, TRIAL_STEP_LABEL } from "@/lib/cs-auto-trial-core";
import { MailReadLine } from "./mail-read-line";
import type { MailboxReadSummary } from "@/lib/mailbox-read-summary";
import { approvalLabel, compensationKey, compensationLabel, confirmationText, needsNegotiation, outOfFunnel } from "@/lib/cs-compensation";
import { useRouter, useSearchParams, unstable_rethrow } from "next/navigation";
import {
  ArrowUpRight,
  BellOff,
  Bot,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  Clock,
  Flag,
  Inbox,
  MailCheck,
  MapPin,
  PenLine,
  Search,
  SearchCheck,
  Send,
  ShieldAlert,
  Store,
  Truck,
  TriangleAlert,
  Undo2,
  X,
  XCircle,
  LoaderCircle,
  type LucideIcon,
} from "lucide-react";
import { useContext, useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { PageTabs } from "@/components/page-tabs";
import { leaveUnsaved, useUnsavedText } from "@/components/unsaved-text";
import { PENDING_CHANGED_EVENT, REOPEN_TAB_EVENT, showArrival } from "@/lib/reopen-tab";
import { TAP_PRESS } from "@/lib/ui-press";
import { cn } from "@/lib/utils";
import { HISTORY_LABEL, decisionPoints, headline, highlightParts, historyKind, threadEmails, type HistoryKind } from "@/lib/cs-card-format";
import {
  CS_DECISION_LABEL,
  CS_ISSUE_LABEL,
  CS_STATUSES,
  CS_STATUS_LABEL,
  CS_STORES,
  CS_STORE_LABEL,
  ageLabel,
  ageTone,
  sinceLabel,
  type CsCaseView,
  type CsDecision,
  type CsMiaMessageView,
  type CsStoreKey,
  type CsTemplateView,
} from "@/lib/cs-types";
import type { CsData } from "@/lib/cs-data";
import type { Outreach } from "@/lib/cs-outreach";
import type { QuoteProductView } from "@/lib/cs-quote-data";
import { AttentionBang } from "@/components/attention-bang";
import { PricesTab } from "./prices-tab";
import type { CogsChangeView } from "@/lib/cs-cogs-data";
import { ShipmentsTab } from "./shipments-tab";
import { InvoicesTab } from "./invoices-tab";
import { invoiceActions } from "@/lib/cs-invoices";
import { ReviewTab } from "./review-tab";
import { ChangesTab, CaseChanges } from "./changes-tab";
import type { ChangeView } from "@/lib/cs-change-data";
import { HelpFunnels } from "./help-funnels";
import { PhotoViewer } from "./photo-viewer";
import { PhotoCheckLine, PhotoCompare, type CompareStart } from "./photo-compare";
import { useEmailPhotos } from "./use-email-photos";
import { needsPhotoCheck, photoCount, type PhotoCheck } from "@/lib/photo-check-core";
import { ProductsTab } from "./products-tab";
import { ReplyText, TablePreview } from "./reply-text";
import { addressProven } from "@/lib/cs-address";
import type { ProductSalesData } from "@/lib/cs-product-complaints";
import type { ReviewItemView } from "@/lib/cs-review-data";
import { MiaSendGuard, type MiaCoverageView } from "./mia-send-guard";
import { MIA_APPROVAL_HREF, PENDING_CASE_LISTS, isPendingCaseList } from "@/lib/cs-pending-items";
import type { InvoiceData } from "@/lib/cs-invoice-data";
import { shipmentAlert, type ShipmentView } from "@/lib/parcelpanel-csv";
import { computeCsAlerts } from "@/lib/cs-rules";
import { DeadlinesTab } from "./deadlines-tab";
import { noteWaiting, rejectionOf } from "@/lib/cs-escalation";
import { groupOf, isAddress, isCancellation, isEscalated, isPending, isThreat, needsDecision, shownClass, type CaseGroup } from "@/lib/cs-case-groups";
import { DECISION_DONE, afterDecision, withDecisions, type DecisionInput, type LocalDecision } from "@/lib/cs-decision-view";
import { CaseTextState, useCaseTexts } from "./use-case-texts";
import { useOlderCases } from "./use-older-cases";
import { buildCaseSearch, searchCases, searchWords, type CaseSearchHit } from "@/lib/cs-case-search";
import { AUTONOMY_THRESHOLD } from "@/lib/cs-template-count";
import {
  closeCsCaseAction,
  type decideCsCaseAction,
  revertCsDecisionAction,
  unescalateCsOrderAction,
  saveCsTemplateAction,
  setCsTemplateAutoAction,
} from "./actions";

const TONE_CLASS = {
  verde: "bg-positive/10 text-positive",
  amarelo: "bg-warning/10 text-warning",
  vermelho: "bg-negative/10 text-negative",
} as const;

/** Classificação da rotina (matriz de autonomia) dita por palavras, em vez de «verde», «amarelo», «vermelho». */
const CLASS_LABEL = { verde: "Simples", amarelo: "Com regra", vermelho: "Precisa de decisão" } as const;
const CLASS_HINT = {
  verde: "Caso simples: candidato a seguir sozinho depois de validado.",
  amarelo: "Segue uma regra clara ou precisa de uma pergunta sua.",
  vermelho: "Não segue sem uma decisão: reembolsos, casos graves ou uma escolha por fazer.",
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
          title={active === d ? "Mostrar todos" : `Mostrar só os emails cujo cliente escreveu ${ageLabel(d)}`}
          aria-pressed={active === d}
          className={cn(
            "shrink-0 whitespace-nowrap rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            active === d && "ring-2 ring-accent",
            active !== null && active !== d && "opacity-40 hover:opacity-100",
          )}
        >
          <Pill tone={ageTone(d)}>
            {n} {ageLabel(d)}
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

type ListCut = "cliente" | "nos" | "escalados";

/**
 * Recortes da lista aberta: o cliente espera resposta, somos nós a escrever sem email novo dele, ou a encomenda foi escalada.
 * Nos pendentes, os escalados contam-se sempre, mesmo a zero, para se saber se há algum (Emanuel, 30/12/2026).
 */
function OriginSwitch({ client, us, escalated, active, onPick }: { client: number; us: number; /** null: não se mostra neste filtro. */ escalated: number | null; active: ListCut | null; onPick: (o: ListCut | null) => void }) {
  const items = [
    ...(us > 0
      ? [
          { key: "cliente" as const, label: "Cliente à espera", short: "À espera", count: client, Icon: Inbox },
          { key: "nos" as const, label: "Escrevemos nós", short: "Escrevemos", count: us, Icon: Send },
        ]
      : []),
    ...(escalated !== null ? [{ key: "escalados" as const, label: "Escalados", short: "Escalados", count: escalated, Icon: Flag }] : []),
  ];
  return (
    <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
      {items.map(({ key, label, short, count, Icon }) => (
        <button
          key={key}
          type="button"
          onClick={() => onPick(active === key ? null : key)}
          aria-pressed={active === key}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[13px] font-medium transition-colors sm:px-3",
            FOCUS_RING,
            active === key ? "border-accent bg-accent/10 text-accent" : "border-border bg-surface hover:bg-muted",
          )}
        >
          <Icon aria-hidden className="hidden h-3.5 w-3.5 sm:block" />
          <span aria-hidden className="sm:hidden">{short}</span>
          <span className="sr-only sm:not-sr-only">{label}</span>
          <span className={cn("tabular-nums", key === "escalados" && count > 0 ? "rounded-full bg-foreground px-1.5 text-xs font-semibold text-background" : "text-muted-foreground")}>{count}</span>
        </button>
      ))}
      {us > 0 && (
        <HelpTip label="Escrevemos nós" align="end">
          O último email do cliente já foi respondido. Voltamos a escrever por outro motivo: rastreio prometido, entrega falhada, 2.ª resposta. Cada caso diz qual é.
        </HelpTip>
      )}
    </div>
  );
}

const TONE_DOT = { verde: "bg-positive", amarelo: "bg-warning", vermelho: "bg-negative" } as const;

function Pill({ tone, children, title }: { tone: keyof typeof TONE_CLASS; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", TONE_CLASS[tone])}>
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

/**
 * A classificação da rotina. O que ela gravou como «escalar» espera uma decisão, mas não é um caso escalado: isso é só o que se
 * escala no botão (Emanuel, 30/12/2026). Num caso escalado, a etiqueta vermelha confundia-se com a marca e não se mostra.
 */
function ClassPill({ c }: { c: CsCaseView }) {
  const tone = shownClass(c);
  if (c.escalated && tone === "vermelho") return null;
  return <Pill tone={tone} title={CLASS_HINT[tone]}>{CLASS_LABEL[tone]}</Pill>;
}

/** A encomenda foi escalada na app, no botão «Escalar»: aparece em todos os casos dela, em qualquer lista. */
function EscalatedBadge({ c }: { c: CsCaseView }) {
  const rejected = rejectionOf(c);
  return (
    <span title={c.escalated?.note || rejected?.note || undefined} className="inline-flex shrink-0 items-center gap-1 rounded-full bg-foreground px-2 py-0.5 text-xs font-semibold text-background">
      <Flag aria-hidden className="h-3 w-3" />
      {rejected ? "Rejeitado e escalado" : "Escalado"}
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

/** Quanto tempo um botão espera pela página depois de gravar. A releitura às vezes nunca acaba (visto a 30/12/2026). */
const MAX_WAIT_MS = 5_000;
/** Decisões seguidas: a página, que é pesada, lê-se uma só vez, depois da última. Até lá mostra-se a decisão gravada. */
const REREAD_AFTER_MS = 6_000;
/** Sem leitura nova ao fim deste tempo, tenta-se outra vez e depois avisa-se. */
const STALE_AFTER_MS = 20_000;

type Saved = { error?: string; at?: string };

/** Grava a decisão por um pedido próprio: não depende do router do Next e funciona numa página aberta antes de uma publicação. */
async function postDecision({ caseId, ...input }: DecideInput): Promise<Saved> {
  const r = await fetch(`/api/cs-cases/${caseId}/decidir`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(45_000),
  });
  const j = (await r.json()) as Saved;
  if (!r.ok && !j.error) throw new Error(String(r.status));
  return j;
}

/** `page`: quem relê a página e a versão que está à vista; sem isso, relê-se aqui e espera-se por essa leitura. */
function useRun(page?: { reread: () => void; version: unknown }) {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const [saving, setSaving] = useState(false);
  /** Gravado, à espera da página atualizada, com limite. */
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(page?.version);
  if (version !== page?.version) {
    setVersion(page?.version);
    setWaiting(false);
  }
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setWaiting(false), MAX_WAIT_MS);
    return () => clearTimeout(t);
  }, [waiting]);
  /** Devolve o erro a mostrar, ou o que o servidor respondeu. */
  async function save(fn: () => Promise<Saved>): Promise<Saved> {
    try {
      return await fn();
    } catch (e) {
      unstable_rethrow(e);
      return { error: "Não foi possível confirmar se ficou gravado. Veja a ligação à internet e atualize a página antes de tentar de novo." };
    }
  }
  /** Os botões esperam pela página já atualizada, até ao limite. */
  async function run(fn: () => Promise<Saved>, onSaved?: () => void) {
    setError(null);
    setSaving(true);
    const r = await save(fn).finally(() => setSaving(false));
    if (r.error) return setError(r.error);
    onSaved?.();
    setWaiting(true);
    if (page) page.reread();
    else start(() => router.refresh());
  }
  /** Os botões esperam só pela gravação: quem chama mostra logo o resultado em `onSaved`. */
  async function runNow(fn: () => Promise<Saved>, onSaved: (at: string) => void, onFailed: (message: string) => void) {
    setError(null);
    setSaving(true);
    const r = await save(fn).finally(() => setSaving(false));
    if (r.error) {
      setError(r.error);
      onFailed(r.error);
      return;
    }
    onSaved(r.at ?? new Date().toISOString());
  }
  return { run, runNow, pending: saving || (waiting && (!!page || refreshing)), error };
}

/**
 * Relê a página pouco depois da última decisão. Se não chegar uma leitura que já a traga (`pending`: ainda há decisões só
 * locais), tenta outra vez; à segunda, avisa (`stale`).
 */
function useReread(loaded: unknown, pending: boolean) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [stale, setStale] = useState(false);
  const [seen, setSeen] = useState(loaded);
  if (seen !== loaded) {
    setSeen(loaded);
    setStale(false);
  }
  const waitingFor = useRef<unknown>(null);
  const latest = useRef({ loaded, pending });
  useEffect(() => {
    latest.current = { loaded, pending };
  }, [loaded, pending]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);
  const reread = (wait = REREAD_AFTER_MS) => {
    // Já noutra página: relê-se ao voltar, porque a página pode vir da memória do browser (staleTimes).
    if (!mounted.current) {
      rereadOnReturn = true;
      return;
    }
    const read = (tries: number) => {
      waitingFor.current = latest.current.loaded;
      router.refresh();
      timer.current = setTimeout(() => {
        if (latest.current.loaded !== waitingFor.current && !latest.current.pending) return;
        if (tries < 2) read(tries + 1);
        else setStale(true);
      }, STALE_AFTER_MS);
    };
    clearTimeout(timer.current);
    timer.current = setTimeout(() => read(1), wait);
  };
  return { reread, stale };
}

const TABS = ["casos", "templates", "produtos", "precos", "envios", "faturas", "prazos", "alteracoes", "avaliar", "geral"];

/** Gravou-se alguma coisa já depois de sair do Atendimento. */
let rereadOnReturn = false;
/** O quadro «Para decidir» conta de novo, sem esperar que a página se releia. */
const recount = () => window.dispatchEvent(new Event(PENDING_CHANGED_EVENT));

/** Decisões gravadas nesta sessão do browser: ficam até a página as trazer, mesmo saindo e voltando ao Atendimento. */
const recentDecisions = new Map<string, LocalDecision>();

export function AtendimentoClient({ productSales, data: loaded, quotes, cogsChanges, shipments, invoices, reviewItems, changes, attentionTabs, pendingLists, canEdit, miaCoverage, miaCount, mailReads, isOwner }: { isOwner: boolean; /** Os casos de cada linha do «Para decidir» (nas que não são de casos, só a contagem). */ pendingLists: Record<string, string[]>; productSales: ProductSalesData; miaCount: number; mailReads: MailboxReadSummary; data: CsData; quotes: QuoteProductView[]; cogsChanges: CogsChangeView[]; shipments: ShipmentView[]; invoices: InvoiceData; reviewItems: ReviewItemView[]; changes: ChangeView[]; attentionTabs: string[]; canEdit: boolean; miaCoverage: MiaCoverageView }) {
  const router = useRouter();
  /** A página WhatsApp pode demorar segundos: o separador diz logo que está a abrir. */
  const [openingMia, openMia] = useTransition();
  // As decisões acabadas de gravar contam logo na lista e nos números, enquanto a página volta a ser lida.
  const [decided, setDecided] = useState<ReadonlyMap<string, LocalDecision>>(() => new Map(recentDecisions));
  // Os resolvidos há dias chegam depois de a página abrir.
  const { cases: listed, olderMissing, olderFailed, retryOlder } = useOlderCases(loaded);
  const older: OlderCases = { missing: olderMissing, failed: olderFailed, retry: retryOlder };
  const { cases, active: justDecided } = useMemo(() => withDecisions(listed, decided), [listed, decided]);
  const data = useMemo(() => ({ ...loaded, cases }), [loaded, cases]);
  // Saem da lista do «Para decidir»; um escalado continua à espera dele, por isso fica.
  const settled = new Set(cases.filter((c) => justDecided.has(c.id) && !isPending(c)).map((c) => c.id));
  const { reread, stale } = useReread(loaded, justDecided.size > 0);
  // Voltou à página (também com «Retroceder», que mostra a leitura antiga) antes de se reler o que decidiu.
  const missing = useEffectEvent(() => {
    if (justDecided.size || rereadOnReturn) reread(0);
    rereadOnReturn = false;
  });
  useEffect(() => missing(), []);
  /** Desfez-se no servidor: a decisão local já não vale. */
  const onUndone: OnUndone = (id) => {
    recentDecisions.delete(id);
    recount();
    setDecided((m) => new Map([...m].filter(([k]) => k !== id)));
  };
  const showNow = (view: CsCaseView, at: string) => {
    recentDecisions.set(view.id, { at, view });
    recount();
    setDecided((m) => new Map(m).set(view.id, { at, view }));
    reread();
  };
  const onDecided: OnDecided = (c, input, at) => {
    showNow(afterDecision(c, input), at);
    setMissed((m) => (m.has(c.id) ? new Map([...m].filter(([id]) => id !== c.id)) : m));
  };
  const onChecked: OnChecked = (c, photoCheck, at) => showNow({ ...c, photoCheck }, at);
  /** Decisões que falharam depois de ele passar a outro caso, por caso. */
  const [missed, setMissed] = useState<ReadonlyMap<string, string>>(() => new Map());
  const onMissed: OnMissed = (c, message) =>
    setMissed((m) => new Map(m).set(c.id, `${[c.customerName || c.customerEmail, c.orderNumber].filter(Boolean).join(", ")}: ${message}`));
  // O separador aberto é o do endereço (?tab=): assim o endereço nunca diz um separador diferente do que se vê.
  const address = useSearchParams();
  const asked = address.get("tab");
  /** Linha do «Para decidir» que abriu a página (?so=): a lista mostra só o que essa linha conta. */
  const only = address.get("so");
  const tab = asked && TABS.includes(asked) ? asked : "casos";
  const setTab = (id: string) => {
    const params = new URLSearchParams(window.location.search);
    params.set("tab", id);
    params.delete("so");
    window.history.replaceState(null, "", `${window.location.pathname}?${params}`);
  };
  // Toque no «Para decidir» já dentro do Atendimento: a lista volta ao início (só o que espera por si), o ecrã vai até lá e realça-a.
  const [reopened, setReopened] = useState(0);
  const tabsRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onReopen = () => {
      setReopened((n) => n + 1);
      router.refresh();
    };
    window.addEventListener(REOPEN_TAB_EVENT, onReopen);
    return () => window.removeEventListener(REOPEN_TAB_EVENT, onReopen);
  }, [router]);
  useEffect(() => {
    if (reopened) showArrival(tabsRef.current, contentRef.current);
  }, [reopened]);
  // Depois de uma decisão nesta página, a faixa «Para decidir» conta de novo: o número dela é sempre o da lista.
  const listsKey = JSON.stringify(pendingLists);
  const shownKey = useRef(listsKey);
  useEffect(() => {
    if (shownKey.current === listsKey) return;
    shownKey.current = listsKey;
    window.dispatchEvent(new Event(PENDING_CHANGED_EVENT));
  }, [listsKey]);
  // Caso aberto a partir de «Prazos e alertas»; ao mudar de separador volta-se à lista.
  const [openedCase, setOpenedCase] = useState<string | null>(null);
  const openCase = (id: string) => {
    setOpenedCase(id);
    setTab("casos");
  };
  // O número do separador é o mesmo do «Para decidir» e do filtro «Pendentes de si»: só o que espera uma decisão.
  const pendingCount = data.cases.filter(isPending).length;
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
  return (
    <MiaSendGuard coverage={miaCoverage}>
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Atendimento</h1>
        <MailReadLine reads={mailReads} />
      </div>
      {/* Fica à vista mesmo com a página descida, por baixo do cabeçalho. */}
      {missed.size > 0 && (
        <div role="alert" className="sticky top-28 z-30 flex items-start justify-between gap-3 rounded-lg border border-negative bg-surface p-3 text-sm shadow-lg lg:top-20">
          <div className="min-w-0 space-y-1 break-words">
            <p className="font-medium text-negative">{missed.size === 1 ? "Uma decisão pode não ter ficado gravada" : "Há decisões que podem não ter ficado gravadas"}</p>
            {[...missed].map(([id, text]) => (
              <p key={id}>{text}</p>
            ))}
          </div>
          <button type="button" onClick={() => setMissed(new Map())} className={cn("min-h-10 shrink-0 rounded-lg border border-border bg-surface px-3 font-medium hover:bg-muted", FOCUS_RING)}>
            Fechar
          </button>
        </div>
      )}
      {stale && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">
          <p>As suas decisões estão gravadas, mas esta página não conseguiu atualizar-se.</p>
          <button type="button" onClick={() => leaveUnsaved(() => window.location.reload())} className={cn("min-h-10 shrink-0 rounded-lg border border-border bg-surface px-3 font-medium hover:bg-muted", FOCUS_RING)}>
            Abrir de novo
          </button>
        </div>
      )}
      <div ref={tabsRef} className="scroll-mt-28 lg:scroll-mt-20">
      <PageTabs
        active={tab}
        // A Mia aprova-se na página WhatsApp: o separador continua aqui, com o contador, mas leva para lá.
        onChange={(id) => id !== tab && leaveUnsaved(() => (id === "mia" ? openMia(() => router.push(MIA_APPROVAL_HREF)) : (setOpenedCase(null), setTab(id))))}
        opening={openingMia ? "mia" : null}
        mobilePrimary={["casos", "mia"]}
        tabs={[
          { id: "casos", label: "Casos", badge: withBang("casos", pill(pendingCount)) },
          { id: "templates", label: "Templates", badge: pill(data.templates.filter(readyForAuto).length) },
          { id: "mia", label: "Mia", badge: withBang("mia", pill(miaCount)) },
          { id: "produtos", label: "Produtos" },
          { id: "precos", label: "Preços", badge: withBang("precos", pill(quotes.filter((q) => q.status === "por_pedir").length)) },
          { id: "envios", label: "Envios", badge: withBang("envios", pill(shipments.filter((s) => shipmentAlert({ status: s.status, lastEventAt: s.lastEventAt ? new Date(s.lastEventAt) : null, orderedAt: s.orderedAt ? new Date(s.orderedAt) : null })).length)) },
          { id: "faturas", label: "Faturas", badge: withBang("faturas", pill(invoiceActions(invoices.issues).pay.filter((i) => /venceu há/.test(i.message)).length)) },
          { id: "prazos", label: "Prazos e alertas", badge: withBang("prazos", pill(alerts.yours.length), alerts.yours.length > 0) },
          { id: "alteracoes", label: "Alterações", badge: withBang("alteracoes", pill(changes.filter((c) => c.status === "problema").length)) },
          { id: "avaliar", label: "Por avaliar", badge: pill(reviewItems.filter((i) => i.status === "por_avaliar").length) },
          { id: "geral", label: "Visão geral" },
        ].map((t) => ({ ...t, attention: attentionTabs.includes(t.id) || (t.id === "prazos" && alerts.yours.length > 0) }))}
      />
      </div>
      <div ref={contentRef}>
      {tab === "casos" && <CasesTab key={`${reopened}-${openedCase ?? "lista"}`} initialCase={openedCase} only={isPendingCaseList(only) ? { label: PENDING_CASE_LISTS[only], ids: (pendingLists[only] ?? []).filter((id) => !settled.has(id)) } : null} onDecided={onDecided} onChecked={onChecked} onChanged={() => reread(0)} onUndone={onUndone} onMissed={onMissed} onLeaveOnly={() => setTab("casos")} cases={data.cases} older={older} mia={data.mia} changes={changes} canEdit={canEdit} isOwner={isOwner} />}
      {tab === "templates" && <TemplatesTab templates={data.templates} canEdit={canEdit} />}
      {(tab === "produtos" || tab === "geral" || tab === "alteracoes") && olderMissing > 0 && <OlderCasesLine older={older} />}
      {tab === "produtos" && olderMissing === 0 && <ProductsTab cases={data.cases} sales={productSales} />}
      {tab === "precos" && <PricesTab key={reopened} initialFilter={only === "contrapropostas" ? "a_negociar" : undefined} products={quotes} cogsChanges={cogsChanges} canEdit={canEdit} />}
      {tab === "envios" && <ShipmentsTab shipments={shipments} canEdit={canEdit} />}
      {tab === "faturas" && <InvoicesTab only={only === "confirmar" || only === "pagamentos" ? only : null} onLeaveOnly={() => setTab("faturas")} data={invoices} canEdit={canEdit} />}
      {tab === "prazos" && <DeadlinesTab alerts={alerts} onOpenCase={openCase} />}
      {tab === "alteracoes" && (
        <ChangesTab
          changes={changes}
          caseNames={Object.fromEntries(data.cases.map((c) => [c.id, `${c.customerName}${c.orderNumber ? ` (${c.orderNumber})` : ""}`]))}
          canEdit={canEdit}
        />
      )}
      {tab === "avaliar" && <ReviewTab items={reviewItems} canEdit={canEdit} />}
      {tab === "geral" && olderMissing === 0 && <OverviewTab cases={data.cases} />}
      </div>
    </div>
    </MiaSendGuard>
  );
}

/* ---------------------------------- Casos --------------------------------- */

/** Os resolvidos há dias que ainda não chegaram: quantos faltam e se a leitura falhou. */
type OlderCases = { missing: number; failed: boolean; retry: () => void };

function OlderCasesLine({ older }: { older: OlderCases }) {
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      {older.failed ? (
        <>
          Não foi possível carregar os casos resolvidos.
          <button type="button" onClick={older.retry} className={cn("min-h-10 font-medium text-accent underline", FOCUS_RING)}>
            Tentar de novo
          </button>
        </>
      ) : (
        <>
          <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> A carregar os casos resolvidos…
        </>
      )}
    </p>
  );
}


const GROUPS: { key: CaseGroup; label: string }[] = [
  { key: "pendente", label: "Pendentes de si" },
  { key: "escalados", label: "Escalados" },
  { key: "moradas", label: "Moradas" },
  { key: "cancelamentos", label: "Cancelamentos" },
  { key: "ameaca", label: "Ameaças de chargeback" },
  { key: "para_aprovar", label: CS_STATUS_LABEL.para_aprovar },
  { key: "aprovado", label: "Aprovados, a enviar" },
  { key: "rejeitado", label: "Rejeitados, a rever" },
  { key: "conferir", label: "A conferir" },
  { key: "rotina", label: "Com a rotina (sem proposta)" },
  ...CS_STATUSES.filter((s) => s !== "para_aprovar").map((s) => ({ key: s as CaseGroup, label: CS_STATUS_LABEL[s] })),
];

const GROUP_LABEL = Object.fromEntries(GROUPS.map((g) => [g.key, g.label])) as Record<CaseGroup, string>;

/** Nomes curtos para o telemóvel: os filtros quebram a linha em vez de ficarem cortados ou a deslizar para o lado. */
const GROUP_SHORT: Partial<Record<CaseGroup, string>> = {
  ameaca: "Ameaças",
  aprovado: "A enviar",
  rejeitado: "A rever",
  rotina: "Sem proposta",
  a_aguardar_cliente: "Cliente",
  a_aguardar_fornecedor: "Fornecedor",
};

const GROUP_ICON: Record<CaseGroup, LucideIcon> = {
  pendente: Inbox,
  escalados: Flag,
  para_aprovar: CircleCheck,
  escalar: ArrowUpRight,
  reembolso: Undo2,
  moradas: MapPin,
  cancelamentos: XCircle,
  ameaca: ShieldAlert,
  aprovado: Send,
  rejeitado: PenLine,
  conferir: SearchCheck,
  rotina: Bot,
  a_aguardar_cliente: Clock,
  a_aguardar_fornecedor: Truck,
  respondido: MailCheck,
  resolvido: CheckCheck,
};

/** Os filtros arrumados por pergunta: o que é meu, de que tema, quem está a tratar, o que já fechou. Só aspeto: os filtros são os mesmos. */
const GROUP_SECTIONS: { title: string; short?: string; keys: CaseGroup[] }[] = [
  { title: "Precisa de si", keys: ["pendente", "escalados", "para_aprovar", "escalar", "reembolso"] },
  { title: "Por tema", keys: ["ameaca", "moradas", "cancelamentos"] },
  { title: "Com a rotina ou à espera", short: "Rotina ou à espera", keys: ["conferir", "aprovado", "rejeitado", "rotina", "a_aguardar_cliente", "a_aguardar_fornecedor"] },
  { title: "Fechados", keys: ["respondido", "resolvido"] },
];

const CLOSED_KEYS = GROUP_SECTIONS.find((s) => s.title === "Fechados")?.keys ?? [];

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** Filtro em forma de comprimido compacto: nome e contagem; vazio fica esbatido mas continua a funcionar. */
function GroupChip({ group, count, active, fullName, onClick }: { group: CaseGroup; count: number; active: boolean; fullName?: boolean; onClick: () => void }) {
  const Icon = GROUP_ICON[group];
  const danger = group === "ameaca" && count > 0;
  const mine = YOURS.has(group) && count > 0;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border pl-3 pr-1 text-[13px] font-medium sm:h-8",
        TAP_PRESS,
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
      {GROUP_SHORT[group] && !fullName ? (
        <>
          <span className="sm:hidden">{GROUP_SHORT[group]}</span>
          <span className="hidden sm:inline">{GROUP_LABEL[group]}</span>
        </>
      ) : (
        GROUP_LABEL[group]
      )}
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

/** Procura por encomenda, cliente, rastreio, artigo ou texto dos emails. Letra de 16px: abaixo disso o iPhone amplia a página. */
function CaseSearchBox({ inputRef, value, onChange }: { inputRef: React.RefObject<HTMLInputElement | null>; value: string; onChange: (v: string) => void }) {
  return (
    <div role="search" className="relative">
      <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <input
        ref={inputRef}
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onChange("");
          // Enter só fecha o teclado do telemóvel: os resultados já lá estão.
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        aria-label="Procurar por encomenda, cliente, rastreio, artigo ou texto do email"
        placeholder="Encomenda, cliente, rastreio…"
        className={cn("h-11 w-full rounded-xl border border-border bg-surface pl-10 pr-11 text-base placeholder:text-muted-foreground", FOCUS_RING)}
      />
      {value && (
        <button
          type="button"
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
          aria-label="Limpar a procura"
          className={cn("absolute right-0 top-0 inline-flex h-11 w-11 items-center justify-center rounded-xl text-muted-foreground hover:text-foreground", FOCUS_RING)}
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

/** Num resultado da procura: em que grupo está o caso e, se não se vê logo na linha, onde apareceu o que se procurou. */
function SearchPlace({ c, found }: { c: CsCaseView; found: CaseSearchHit["found"] }) {
  const mine = isPending(c);
  const group = mine ? "pendente" : groupOf(c);
  const Icon = GROUP_ICON[group] ?? Inbox;
  return (
    <>
      <span className={cn("mt-1.5 flex items-center gap-1.5 text-sm font-medium", mine ? "text-warning" : "text-foreground")}>
        <Icon aria-hidden className="h-4 w-4 shrink-0" />
        {mine ? "Espera por si" : (GROUP_LABEL[group] ?? "Fechado")}
      </span>
      {found && (
        <span className="mt-1 line-clamp-2 text-sm text-muted-foreground">
          {found.label}: {found.before}
          <mark className="rounded-sm bg-accent/20 px-0.5 text-foreground">{found.match}</mark>
          {found.after}
        </span>
      )}
    </>
  );
}

/** Grupos que esperam uma ação do Emanuel. */
const YOURS = new Set<CaseGroup>(["pendente", "escalados", "para_aprovar", "escalar", "reembolso"]);

/** O caso pertence a este filtro? */
function inGroup(c: CsCaseView, group: CaseGroup): boolean {
  if (group === "pendente") return isPending(c);
  if (group === "escalados") return isEscalated(c);
  if (group === "escalar") return needsDecision(c);
  if (group === "moradas") return isAddress(c);
  if (group === "cancelamentos") return isCancellation(c);
  if (group === "ameaca") return isThreat(c);
  return groupOf(c) === group;
}

function CasesTab({ cases: listed, older, mia, changes, canEdit, isOwner, initialCase, only, onLeaveOnly, onDecided, onChecked, onChanged, onUndone, onMissed }: { onUndone: OnUndone; onDecided: OnDecided; onChecked: OnChecked; onChanged: () => void; onMissed: OnMissed; isOwner: boolean; /** Lista aberta por uma linha do «Para decidir»: só estes casos. */ only: { label: string; ids: string[] } | null; onLeaveOnly: () => void; initialCase?: string | null; cases: CsCaseView[]; older: OlderCases; mia: CsMiaMessageView[]; changes: ChangeView[]; canEdit: boolean }) {
  const [status, setStatus] = useState<CaseGroup>(() => {
    const c = listed.find((x) => x.id === initialCase);
    return c && !isPending(c) ? groupOf(c) : "pendente";
  });
  const [store, setStore] = useState<CsStoreKey | "all">("all");
  const [ageFilter, setAgeFilter] = useState<number | null>(null);
  /** Recorte da lista: quem escreveu por último (o cliente ou nós), ou só as encomendas escaladas. */
  const [origin, setOrigin] = useState<ListCut | null>(null);
  const [selected, setSelected] = useState<string | null>(initialCase ?? null);
  const detailRef = useRef<HTMLDivElement>(null);
  // Ao abrir outro caso: o painel volta ao início; no telemóvel salta para o caso.
  useEffect(() => {
    const el = detailRef.current;
    if (!selected || !el) return;
    el.scrollTop = 0;
    // Telemóvel: o caso abre em ecrã inteiro (a lista esconde-se), a começar no topo.
    if (window.matchMedia("(max-width: 1023px)").matches) window.scrollTo({ top: 0 });
  }, [selected]);
  const [help, setHelp] = useState(false);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const searchRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const searching = searchWords(query).length > 0;
  /** A procura fica no filtro escolhido; só vê todos os casos quando o Emanuel o pede, e só para o que está escrito nesse momento. */
  const [everywhere, setEverywhere] = useState(false);
  // Um número de encomenda procura-se logo no que já cá está; por palavras ou números compridos (telefone, rastreio), ou em todos os casos, lê-se também o texto dos emails.
  const inTexts = searching && (everywhere || searchWords(deferredQuery).some((w) => (/^\d+$/.test(w) ? w.length > 5 : w.length > 2)));
  const { cases, missing: textsMissing, readingAll, failedAll, failedOne, retry } = useCaseTexts(listed, selected, inTexts);
  // Só se prepara o texto dos emails quando há mesmo uma procura.
  const searchIndex = useMemo(() => (searching ? buildCaseSearch(cases) : []), [searching, cases]);
  const allHits = useMemo(() => searchCases(searchIndex, deferredQuery), [searchIndex, deferredQuery]);
  const ownHits = useMemo(() => searchCases(searchIndex, deferredQuery, { ownOrder: true }), [searchIndex, deferredQuery]);
  const changeQuery = (v: string) => {
    setQuery(v);
    setEverywhere(false);
  };
  // Mudar de filtro mantém o que está escrito: procura-se o mesmo no novo filtro.
  const pick = (g: CaseGroup) => {
    if (only) onLeaveOnly();
    setEverywhere(false);
    setStatus(g);
    setAgeFilter(null);
    setOrigin(null);
    setSelected(null);
  };

  const counts = useMemo(() => {
    const m = new Map<CaseGroup, number>();
    for (const c of cases) {
      const g = groupOf(c);
      if (g !== "escalar") m.set(g, (m.get(g) ?? 0) + 1);
      if (isEscalated(c)) m.set("escalados", (m.get("escalados") ?? 0) + 1);
      if (needsDecision(c)) m.set("escalar", (m.get("escalar") ?? 0) + 1);
      if (isPending(c)) m.set("pendente", (m.get("pendente") ?? 0) + 1);
      if (isAddress(c)) m.set("moradas", (m.get("moradas") ?? 0) + 1);
      if (isCancellation(c)) m.set("cancelamentos", (m.get("cancelamentos") ?? 0) + 1);
      if (isThreat(c)) m.set("ameaca", (m.get("ameaca") ?? 0) + 1);
    }
    // Os que ainda não chegaram são todos resolvidos: o número está certo desde o início.
    if (older.missing) m.set("resolvido", (m.get("resolvido") ?? 0) + older.missing);
    return m;
  }, [cases, older.missing]);

  const scopeLabel = only ? only.label : GROUP_LABEL[status];
  const inScope = (c: CsCaseView) => (only ? only.ids.includes(c.id) : inGroup(c, status)) && (store === "all" || c.store === store);
  const byStatus = cases.filter(inScope);
  const fromClient = byStatus.filter((c) => !c.outreach);
  const fromUs = byStatus.filter((c) => c.outreach);
  const escalatedHere = byStatus.filter(isEscalated);
  const showEscalated = !!only || status === "pendente";
  const byOrigin = origin === "nos" ? fromUs : origin === "cliente" ? fromClient : origin === "escalados" ? escalatedHere : byStatus;
  // Os dias contam desde o último email do cliente: só fazem sentido nos casos em que ele espera resposta.
  const filtered = ageFilter === null ? byOrigin : fromClient.filter((c) => daysAgoLisbon(c.lastCustomerAt) === ageFilter);
  const hits = everywhere ? allHits : ownHits.filter((h) => inScope(h.c));
  /** Nada neste filtro: em que outros filtros está, para nunca parecer que o caso não existe. */
  const elsewhere = new Map<CaseGroup, number>();
  if (searching && !everywhere && hits.length === 0) {
    for (const { c } of ownHits) {
      const g = isPending(c) ? "pendente" : groupOf(c);
      elsewhere.set(g, (elsewhere.get(g) ?? 0) + 1);
    }
  }
  const list = searching ? hits.map((h) => h.c) : filtered;
  const foundIn = new Map(searching ? hits.map((h) => [h.c.id, h.found]) : []);
  const current = cases.find((c) => c.id === selected) ?? null;
  /** O que se está a ver pode ter mais casos, ainda a chegar. */
  const waitsOlder = older.missing > 0 && (searching || (only ? only.ids.some((id) => !cases.some((c) => c.id === id)) : status === "resolvido"));

  // No telemóvel, com um caso aberto, só se vê o caso (com "Voltar à lista"); no computador, lista à esquerda e caso à direita.
  const hideOnPhone = current ? "hidden lg:block" : "";
  return (
    <div className="space-y-3">
      <div className={cn("space-y-3", hideOnPhone)}>
      {/* Os grupos ficam sempre à vista (o que é de si, o que é da rotina), mas em linhas compactas: a lista de emails aparece logo no primeiro ecrã. */}
      <CaseSearchBox inputRef={searchRef} value={query} onChange={changeQuery} />
      {/* No telemóvel, durante a procura, os filtros dão lugar aos resultados (o teclado já ocupa meio ecrã). */}
      <div className={cn("space-y-1 rounded-xl border border-border bg-surface/60 p-2 sm:space-y-1.5 sm:p-3", searching && "hidden sm:block")}>
        {GROUP_SECTIONS.map((sec) => (
          // Telemóvel: «Fechados» desliza no fim da linha da rotina, para a lista de casos caber no primeiro ecrã (24/12/2026).
          <section key={sec.title} aria-label={sec.title} className={cn("flex items-center gap-2", sec.title === "Fechados" && "hidden sm:flex")}>
            <h2 className="w-[4.5rem] shrink-0 text-[10px] font-semibold uppercase leading-tight tracking-wide text-muted-foreground sm:w-44 sm:text-xs">
              <span className="sm:hidden">{sec.title === "Com a rotina ou à espera" ? "Rotina e fechados" : (sec.short ?? sec.title)}</span>
              <span className="hidden sm:inline">{sec.title}</span>
            </h2>
            {/* Telemóvel: uma linha por grupo, a deslizar, com a ponta esbatida a mostrar que há mais (decisão de 20/12: lista no 1.º ecrã). */}
            <div className="-my-0.5 flex min-w-0 flex-1 gap-1.5 overflow-x-auto py-0.5 pr-6 [mask-image:linear-gradient(to_right,black_85%,transparent)] [scrollbar-width:none] sm:flex-wrap sm:overflow-visible sm:pr-0 sm:[mask-image:none]">
              {sec.keys.map((g) => (
                <GroupChip key={g} group={g} count={counts.get(g) ?? 0} active={!only && !(searching && everywhere) && status === g} onClick={() => leaveUnsaved(() => pick(g))} />
              ))}
              {sec.title === "Com a rotina ou à espera" && (
                <span className="contents sm:hidden">
                  {CLOSED_KEYS.map((g) => (
                    <GroupChip key={g} group={g} count={counts.get(g) ?? 0} active={!only && !(searching && everywhere) && status === g} onClick={() => leaveUnsaved(() => pick(g))} />
                  ))}
                </span>
              )}
            </div>
          </section>
        ))}
      </div>
      {/* Telemóvel, durante a procura ou numa lista do «Para decidir»: o nome do filtro lê-se inteiro (a loja só aparece se houver uma escolhida, noutra linha). */}
      <div className={cn("flex items-center gap-2", (searching || only) && store !== "all" && "flex-wrap sm:flex-nowrap")}>
        <h2 ref={titleRef} tabIndex={-1} className={cn("flex min-w-0 flex-1 items-baseline gap-2 text-base font-semibold sm:text-lg", FOCUS_RING, (searching || only) && store !== "all" && "basis-full sm:basis-0")}>
          <span className="truncate">{searching && everywhere ? "Todos os casos" : scopeLabel}</span>
          <span role="status" className={cn("shrink-0 text-sm font-normal text-muted-foreground tabular-nums sm:inline", !searching && !only && "hidden")}>
            {list.length} {list.length === 1 ? "caso" : "casos"}
          </span>
        </h2>
        <label className={cn("relative inline-flex shrink-0 items-center", searching && everywhere ? "hidden" : (searching || only) && store === "all" && "hidden sm:inline-flex")}>
          <span className="sr-only">Loja</span>
          <Store aria-hidden className="pointer-events-none absolute left-2.5 h-4 w-4 text-muted-foreground" />
          <select
            value={store}
            onChange={(e) => {
              setStore(e.target.value as CsStoreKey | "all");
              setAgeFilter(null);
              setOrigin(null);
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
      {only && !searching && (
        <button
          type="button"
          onClick={() =>
            leaveUnsaved(() => {
              pick("pendente");
              titleRef.current?.focus();
            })
          }
          className={cn("inline-flex min-h-10 items-center gap-1.5 rounded-full border border-accent bg-accent/10 px-3.5 text-left text-[13px] font-medium text-accent hover:bg-accent/15", TAP_PRESS, FOCUS_RING)}
        >
          <X aria-hidden className="h-4 w-4 shrink-0" />
          Ver todos os pendentes ({counts.get("pendente") ?? 0})
        </button>
      )}
      {searching && (everywhere || allHits.length > hits.length || textsMissing) && (
        <button
          type="button"
          onClick={() => setEverywhere((v) => !v)}
          className={cn("inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 text-left text-[13px] font-medium hover:bg-muted", TAP_PRESS, FOCUS_RING)}
        >
          {everywhere ? <ChevronLeft aria-hidden className="h-4 w-4 shrink-0" /> : <Search aria-hidden className="h-4 w-4 shrink-0" />}
          {everywhere ? `Procurar só em ${scopeLabel}` : textsMissing ? "Ver em todos os casos, também no texto dos emails" : `Ver em todos os casos (${allHits.length})`}
        </button>
      )}
      {inTexts && (readingAll || failedAll) && (
        <p role="status" className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {readingAll ? (
            <>
              <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> A procurar também no texto dos emails…
            </>
          ) : (
            <>
              Não foi possível procurar no texto dos emails.
              <button type="button" onClick={retry} className={cn("font-medium text-accent underline", FOCUS_RING)}>
                Tentar de novo
              </button>
            </>
          )}
        </p>
      )}
      {waitsOlder && <OlderCasesLine older={older} />}
      {help && <HelpFunnels onClose={() => setHelp(false)} />}
      {!searching && (fromUs.length > 0 || showEscalated) && (
        <OriginSwitch
          client={fromClient.length}
          us={fromUs.length}
          escalated={showEscalated ? escalatedHere.length : null}
          active={origin}
          onPick={(o) =>
            leaveUnsaved(() => {
              setOrigin(o);
              setAgeFilter(null);
              setSelected(null);
            })
          }
        />
      )}
      {!searching && fromClient.length > 0 && origin !== "nos" && origin !== "escalados" && status !== "respondido" && status !== "resolvido" && (
        <AgeSummary
          days={fromClient.map((c) => daysAgoLisbon(c.lastCustomerAt))}
          active={ageFilter}
          onPick={(d) =>
            leaveUnsaved(() => {
              setAgeFilter(d);
              setSelected(null);
            })
          }
        />
      )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className={cn("space-y-2", hideOnPhone)}>
          {list.length === 0 && (
            <div className="rounded-xl border border-dashed border-border bg-surface p-6 text-center text-sm text-muted-foreground">
              <p role="status">
                {waitsOlder
                  ? older.failed ? "Faltam os casos resolvidos." : "Ainda a carregar…"
                  : !searching
                  ? origin === "escalados" || (!only && status === "escalados")
                    ? "Nenhum escalado nesta lista. Para escalar, abra um caso e carregue em «Escalar»: fica com a marca «Escalado»."
                    : only ? "Já não há casos à espera nesta lista." : "Sem casos neste estado."
                  : elsewhere.size > 0
                    ? `Nada em ${scopeLabel}${store === "all" ? "" : `, ${CS_STORE_LABEL[store]}`}. Está em:`
                    : allHits.length > 0
                      ? `Nenhum caso com este número de encomenda. ${allHits.length === 1 ? "Há 1 caso que o menciona" : `Há ${allHits.length} casos que o mencionam`}.`
                      : readingAll ? "Ainda a procurar…" : textsMissing && !failedAll ? "Nada encontrado sem abrir os emails. Para procurar também no texto deles, carregue em «Ver em todos os casos»." : "Nada encontrado. Experimente só o número da encomenda, ou o nome ou email do cliente."}
              </p>
              {elsewhere.size > 0 && (
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  {[...elsewhere].map(([g, n]) => (
                    <GroupChip
                      key={g}
                      group={g}
                      count={n}
                      active={false}
                      fullName
                      onClick={() =>
                        leaveUnsaved(() => {
                          setStore("all");
                          pick(g);
                          // O botão tocado desaparece: o foco passa para o título da nova lista.
                          titleRef.current?.focus();
                        })
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          )}
          {list.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => c.id !== selected && leaveUnsaved(() => setSelected(c.id))}
              aria-current={selected === c.id ? "true" : undefined}
              className={cn(
                "group flex w-full items-center gap-3 rounded-xl border bg-surface p-3 text-left transition-colors sm:p-4",
                FOCUS_RING,
                selected === c.id ? "border-accent ring-1 ring-accent" : "border-border hover:bg-muted",
                c.escalated && "border-l-4 border-l-foreground",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate text-base font-semibold">
                    {c.customerName || c.customerEmail || "Sem nome"}
                  </span>
                  <ClassPill c={c} />
                </span>
                <span className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
                  {c.escalated && <EscalatedBadge c={c} />}
                  <span className="min-w-0 truncate">
                    {CS_STORE_LABEL[c.store]} · {c.orderNumber || "sem encomenda"} · {CS_ISSUE_LABEL[c.issueType]}
                  </span>
                </span>
                {c.compensation?.hold && (
                  <span className="mt-1.5 flex items-start gap-1.5 text-sm font-medium text-warning">
                    <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="min-w-0">Compensação parada: {eur(c.compensation.amount)}, a confirmar de novo</span>
                  </span>
                )}
                {searching && <SearchPlace c={c} found={foundIn.get(c.id) ?? null} />}
                {c.outreach && (
                  <span className="mt-1.5 flex items-start gap-1.5 text-sm font-medium text-accent">
                    <Send aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="min-w-0">Escrevemos nós: {c.outreach.title}</span>
                  </span>
                )}
                <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  {c.threat && <ThreatBadge at={c.threat.at} text={c.threat.text} />}
                  {/* Se escrevemos nós, conta há quanto tempo o email espera aprovação: o cliente já teve resposta. */}
                  {c.outreach?.at ? (
                    <Pill tone={ageTone(daysAgoLisbon(c.outreach.at))}>{c.outreach.reopenedAt ? "Reaberto" : "Preparado"} {dayWord(c.outreach.at)}</Pill>
                  ) : (
                    <Pill tone={ageTone(c.ageDays)}>{c.ageDays} d em aberto</Pill>
                  )}
                  {c.decision === "nao_responder" && <NoReplyBadge />}
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <Send aria-hidden className="h-3.5 w-3.5" />
                    {c.lastSentHours === null ? "Sem envios" : `Último envio ${sinceLabel(c.lastSentHours)}`}
                  </span>
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <Inbox aria-hidden className="h-3.5 w-3.5" />
                    {c.customerWrote ? `Cliente escreveu ${fmtDay(c.lastCustomerAt)}${c.outreach?.answeredAt && !c.outreach.courtesy ? ", já respondido" : ""}` : "Cliente ainda não escreveu"}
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
          {current && (
            <div className="mb-3 flex items-center justify-between gap-2 lg:hidden">
              <button
                type="button"
                onClick={() => leaveUnsaved(() => setSelected(null))}
                className={cn("inline-flex h-10 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-sm font-medium hover:bg-muted", FOCUS_RING)}
              >
                <ChevronLeft aria-hidden className="h-4 w-4" />
                {searching ? "Voltar aos resultados" : "Voltar à lista"}
              </button>
              <button
                type="button"
                onClick={() =>
                  leaveUnsaved(() => {
                    // Mostra a lista antes de focar, ainda dentro do toque: só assim o iPhone abre o teclado.
                    flushSync(() => setSelected(null));
                    window.scrollTo({ top: 0 });
                    searchRef.current?.focus();
                    searchRef.current?.select();
                  })
                }
                className={cn("inline-flex h-10 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-sm font-medium hover:bg-muted", FOCUS_RING)}
              >
                <Search aria-hidden className="h-4 w-4" />
                Procurar
              </button>
            </div>
          )}
          {current ? (
            <CaseTextState value={{ failed: failedOne, retry }}>
            <CaseCard key={current.id} c={current} mia={mia.filter((m) => m.caseId === current.id)} changes={changes.filter((ch) => ch.caseId === current.id)} canEdit={canEdit} isOwner={isOwner} onDecided={onDecided} onChecked={onChecked} onChanged={onChanged} onUndone={onUndone} onMissed={onMissed} />
            </CaseTextState>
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
      <div className="mt-1">{role === "nos" ? <ReplyText text={main} /> : <p className="whitespace-pre-wrap break-words">{main}</p>}</div>
      {pt && original && pt !== original ? (
        <details className="mt-2 text-xs opacity-80">
          <summary className="cursor-pointer">Texto original</summary>
          <div className="mt-1">{role === "nos" ? <ReplyText text={original} /> : <p className="whitespace-pre-wrap break-words">{original}</p>}</div>
        </details>
      ) : null}
    </div>
  );
}

/** Mostra as fotografias do email do cliente já em JPG (a app converte as HEIC do iPhone), à medida que chegam. */
function EmailPhotos({ caseId, url }: { caseId: string; url: string }) {
  const { photos, done, error } = useEmailPhotos(caseId, url);
  const [open, setOpen] = useState<number | null>(null);
  if (!photos.length) return <p className="mt-1 text-xs opacity-70">{!done ? "A carregar as fotografias do email…" : error || "O email não tem fotografias anexadas."}</p>;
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
      {(!done || error) && <p className="w-full text-xs opacity-70">{error || "A carregar as restantes…"}</p>}
      {open !== null && viewable.length > 0 ? (
        <PhotoViewer photos={viewable.map((p) => ({ src: p.dataUrl as string, name: p.name }))} start={open} onClose={() => setOpen(null)} />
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
function DecisionBox({ question, held, value, onChange, disabled }: { question: string; /** Falta conferir o que a Mia escreveu: ainda não se pede nada. */ held: boolean; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const { ask, points } = decisionPoints(question);
  return (
    <div className="space-y-2 rounded-lg border border-warning/60 bg-warning/10 p-3">
      <p className="text-[13px] font-semibold text-warning">{held ? "Pergunta ainda por conferir" : "Preciso da sua decisão"}</p>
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
    [c.outreach ? "Tinha pedido" : "Pede agora", c.requests],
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

function AnsweredTag({ children }: { children: React.ReactNode }) {
  return (
    <p className="inline-flex items-center gap-1 rounded-full bg-positive/10 px-2 py-0.5 text-xs font-medium text-positive">
      <CheckCheck aria-hidden className="h-3.5 w-3.5" />
      {children}
    </p>
  );
}

/**
 * Separação entre o que já ficou tratado com o cliente e o email novo que lhe vamos mandar por nossa iniciativa:
 * a resposta que já seguiu (recolhida) e o motivo do email novo, para se poder aprovar sem conhecer o caso.
 */
function OutreachBreak({ o, customerWrote, customerAt }: { o: Outreach; customerWrote: boolean; customerAt: string }) {
  const text = o.answer ? o.answer.pt || o.answer.original : "";
  return (
    <>
      {o.answer && (
        <details className="ml-auto w-full max-w-[85%] rounded-lg border border-accent/40 bg-accent/10 p-3 text-sm">
          <summary className="cursor-pointer text-[13px] font-medium">O nosso último email · {fmtWhen(o.answeredAt)}</summary>
          <p className="mt-2 whitespace-pre-wrap">{text || o.answer.summary}</p>
          {!text && <p className="mt-1 text-xs text-muted-foreground">Resumo da rotina: o texto deste email não ficou guardado.</p>}
        </details>
      )}
      <div role="note" aria-label="Porque escrevemos" className="space-y-1.5 rounded-lg border-l-4 border-accent bg-accent/10 p-3 text-sm">
        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-accent">
          <Send aria-hidden className="h-4 w-4 shrink-0" />
          Escrevemos nós, sem email novo do cliente
        </p>
        <p className="text-base font-semibold">{o.title}</p>
        <p>
          {!customerWrote
            ? "O cliente ainda não nos escreveu sobre esta encomenda."
            : o.courtesy
              ? `O último email do cliente, de ${fmtDay(customerAt)}, era só de cortesia.`
              : `O último email do cliente, de ${fmtDay(customerAt)}, já foi respondido a ${fmtDay(o.answeredAt ?? customerAt)}.`}
          {o.promised && " Tínhamos ficado de lhe voltar a escrever."}
          {o.reopenedAt && ` O caso estava arquivado e reabriu ${dayWord(o.reopenedAt)}.`}
        </p>
        {o.note && (
          <p className="text-xs text-muted-foreground">
            Nota da rotina{o.at ? `, ${fmtWhen(o.at)}` : ""}: {o.note}
          </p>
        )}
      </div>
    </>
  );
}

/**
 * O essencial como numa conversa: o último email do cliente em cima, à esquerda, e a resposta que propomos por baixo, à direita.
 * O texto que segue para o cliente (na língua dele) abre-se e edita-se aqui, sem ir ao "Ver mais".
 */
function Latest({ c, reply, setReply, canEdit }: { c: CsCaseView; reply: string; setReply: (v: string) => void; canEdit: boolean }) {
  const open = c.status === "para_aprovar" || c.status === "reembolso" || c.status === "escalar";
  const edited = !c.lite && reply !== c.proposedReply;
  const hasClient = !!(c.lite || c.lastCustomerEmailNewerSummary || c.lastCustomerEmailPt || c.lastCustomerEmailOriginal);
  const hasReply = !!(c.lite || c.proposedReplyPt || c.proposedReply);
  const hasPhotos = c.images.length > 0 || !!c.photosLink;
  if (!hasClient && !hasReply && !hasPhotos) return null;
  return (
    <div className="flex flex-col gap-3">
      {(!c.outreach || c.customerWrote) && (
      <div className="mr-auto w-full max-w-[85%] space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-sm">
        <SectionLabel at={c.lastInAt ?? c.lastCustomerAt}>Último email do cliente</SectionLabel>
        {c.outreach?.courtesy ? (
          <AnsweredTag>Só cortesia, não precisava de resposta</AnsweredTag>
        ) : (
          c.outreach?.answeredAt && <AnsweredTag>Já respondido a {fmtDay(c.outreach.answeredAt)}</AnsweredTag>
        )}
        {c.lite ? (
          <TextOnTheWay />
        ) : c.lastCustomerEmailNewerSummary ? (
          <>
            <p className="whitespace-pre-wrap">{c.lastCustomerEmailNewerSummary}</p>
            <p className="text-xs text-warning">Resumo da rotina: o texto deste email não foi guardado. Leia o email original antes de decidir.</p>
          </>
        ) : hasClient ? (
          <>
            <p className="whitespace-pre-wrap break-words">{c.lastCustomerEmailPt || c.lastCustomerEmailOriginal}</p>
            {!c.lastCustomerEmailPt && c.language.toUpperCase() !== "PT" && (
              <p className="text-xs text-warning">Texto original ({c.language}): a rotina não gravou a tradução deste email.</p>
            )}
          </>
        ) : (
          <p className="text-muted-foreground">Sem texto do email.</p>
        )}
        {!c.lite && !c.lastCustomerEmailNewerSummary && c.lastCustomerEmailPt && c.lastCustomerEmailOriginal && c.lastCustomerEmailOriginal !== c.lastCustomerEmailPt && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Texto original ({c.language})</summary>
            <p className="mt-1 whitespace-pre-wrap">{c.lastCustomerEmailOriginal}</p>
          </details>
        )}
        <CustomerPhotos c={c} />
      </div>
      )}
      {c.outreach && <OutreachBreak o={c.outreach} customerWrote={c.customerWrote} customerAt={c.lastInAt ?? c.lastCustomerAt} />}
      <div className={`ml-auto w-full max-w-[85%] space-y-2 rounded-lg border p-3 text-sm ${open ? "border-dashed border-accent bg-accent/5" : "border-accent/40 bg-accent/10"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <SectionLabel>{open ? (c.outreach ? "Novo email nosso (por aprovar)" : "Resposta proposta (por aprovar)") : "Última resposta guardada (já tratada)"}</SectionLabel>
          {edited && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">Editada</span>}
        </div>
        {c.lite ? (
          <TextOnTheWay />
        ) : hasReply ? (
          <ReplyText text={c.proposedReplyPt || c.proposedReply} />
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
            <TablePreview text={reply} />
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

/** "hoje", "ontem" ou "há 3 dias". */
function dayWord(iso: string): string {
  const d = daysAgoLisbon(iso);
  return d === 0 ? "hoje" : d === 1 ? "ontem" : `há ${d} dias`;
}

function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });
}

function fmtWhen(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
}

/** Ponto de situação de um pedido de alteração de morada: PrimeFlow e Mia. */
function AddressStatus({ c, mia }: { c: CsCaseView; mia: CsMiaMessageView[] }) {
  const adj = addressProven(c.addressAdjusted) ? c.addressAdjusted : null;
  const unproven = !!c.addressAdjusted?.done && !adj;
  const sorted = [...mia].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const last = sorted[0];
  let primeTone = "border-warning/60 bg-warning/10";
  let prime = "Ainda não alterada na PrimeFlow.";
  if (adj) {
    primeTone = "border-accent/40 bg-accent/10";
    prime = `Alterada na PrimeFlow${adj.at ? ` a ${fmtWhen(adj.at)}` : ""}${adj.orderName ? ` (${adj.orderName})` : ""}: ${adj.address}.`;
  }
  if (unproven) prime = "Marcada como alterada, mas sem a morada que ficou na PrimeFlow. Por confirmar.";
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
  return threadEmails(c.timeline, { original: c.lastCustomerEmailOriginal, pt: c.lastCustomerEmailPt, at: c.lastCustomerAt, fieldsAt: c.lastCustomerEmailAt });
}

/** O texto dos emails deste caso ainda vem a caminho, ou não chegou. */
function TextOnTheWay() {
  const { failed, retry } = useContext(CaseTextState);
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      {failed ? (
        <>
          Não foi possível abrir os emails deste caso.
          <button type="button" onClick={retry} className={cn("font-medium text-accent underline", FOCUS_RING)}>
            Tentar de novo
          </button>
        </>
      ) : (
        <>
          <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> A abrir os emails…
        </>
      )}
    </p>
  );
}

function EmailThread({ c }: { c: CsCaseView }) {
  if (c.lite) return <TextOnTheWay />;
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
  if (c.lite) return <TextOnTheWay />;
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
    ["emails", c.lite ? "Emails" : `Emails (${emailCount})`],
    ["historico", `Histórico (${c.timelineCount})`],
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

/** Casos em que ele fechou a comparação sem responder: não volta a abrir sozinha até recarregar a página. */
const compareLater = new Set<string>();

type DecideInput = Parameters<typeof decideCsCaseAction>[0];
type OnDecided = (c: CsCaseView, input: DecisionInput, at: string) => void;
type OnChecked = (c: CsCaseView, check: PhotoCheck, at: string) => void;
type OnUndone = (id: string) => void;
type OnMissed = (c: CsCaseView, message: string) => void;

function CaseCard({ c, mia, changes, canEdit, isOwner, onDecided, onChecked, onChanged, onUndone, onMissed }: { onUndone: OnUndone; onDecided: OnDecided; onChecked: OnChecked; onChanged: () => void; onMissed: OnMissed; isOwner: boolean; c: CsCaseView; mia: CsMiaMessageView[]; changes: ChangeView[]; canEdit: boolean }) {
  const { run, runNow, pending, error } = useRun({ reread: onChanged, version: c });
  /** Decisão gravada agora neste cartão: confirma-se à vista, junto dos botões. */
  const [done, setDone] = useState<CsDecision | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [dialog, setDialog] = useState<"rejeitado" | "escalado" | null>(null);
  /** A marca que já se retirou no servidor: diz-se logo, porque a página pode demorar a voltar a ser lida. */
  const [removedMark, setRemovedMark] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [reply, setReplyText] = useState(c.proposedReply);
  // Num caso leve a resposta chega depois de ele abrir.
  const [wasLite, setWasLite] = useState(!!c.lite);
  if (wasLite !== !!c.lite) {
    setWasLite(!!c.lite);
    if (!c.lite) setReplyText(c.proposedReply);
  }
  const [decisionText, setDecisionNote] = useState("");
  // Depois de uma decisão gravada, o que está escrito já não conta como «por guardar», até se voltar a escrever.
  const [saved, setSaved] = useState(false);
  const typing = (set: (v: string) => void) => (v: string) => {
    setSaved(false);
    set(v);
  };
  const setReply = typing(setReplyText);
  const setDecisionText = typing(setDecisionNote);
  const [decideNow, setDecideNow] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [negotiated, setNegotiated] = useState(false);
  const [promiseMax, setPromiseMax] = useState("");
  const [skipping, setSkipping] = useState(false);
  // Com fotografias e a queixa de não ser o anunciado, a comparação abre com o caso e responde-se antes de aprovar.
  const needsCheck = canEdit && needsPhotoCheck(c);
  const [comparing, setComparing] = useState<CompareStart | null>(() => (needsCheck && !compareLater.has(c.id) ? "comparar" : null));
  // Disse que não é o mesmo artigo e não abriu disputa: o texto por aprovar pode dizer ao cliente o contrário.
  const wrongUnresolved = !c.pfDispute && !!c.photoCheck?.items.some((i) => i.verdict === "diferente");
  const [askingWrong, setAskingWrong] = useState(false);
  const comp = c.compensation;
  const hold = comp?.hold ?? null;
  const needsConfirm = comp?.status === "proposta" || !!hold;
  // O que a resposta promete e nos pode custar dinheiro mostra-se antes de aprovar (cost-guard-core.ts).
  // Com o máximo já escrito no caso, usa-se esse, à vista, sem lho perguntar.
  const promises = scanReplyPromises(reply, needsConfirm ? "confirmada" : (comp?.status ?? null));
  const promiseCost = promises.length ? costInCase(c.decisionQuestion) : null;
  const edited = !c.lite && reply !== c.proposedReply;
  // Lê em português, se a tradução tiver as mesmas frases.
  const promisesPt = edited ? [] : scanReplyPromises(c.proposedReplyPt, needsConfirm ? "confirmada" : (comp?.status ?? null));
  useUnsavedText(canEdit && !saved && (edited || !!decisionText.trim() || !!reason.trim()));
  const decide = (input: DecideInput) => {
    setDone(null);
    return runNow(
      () => postDecision(input),
      (at) => {
        setSaved(true);
        setDone(input.decision);
        onDecided(c, input, at);
      },
      (message) => {
        // Pode ter ficado gravado sem a resposta chegar: relê-se, para o ecrã dizer a verdade.
        onChanged();
        // Já noutro caso: o erro deste cartão não se veria, por isso mostra-se no topo da página.
        if (!mounted.current) onMissed(c, message);
      },
    );
  };
  const approve = (confirmCompensation: boolean) =>
    decide({
      caseId: c.id,
      decision: edited ? "aprovado_com_edicao" : "aprovado",
      // Só a nota escrita nesta decisão: reaproveitar a nota antiga fazia a rotina reter o envio por "não bater com a nota".
      note: decisionText.trim(),
      editedReply: edited ? reply : undefined,
      confirmCompensation,
      negotiatedCompensation: confirmCompensation && negotiated,
      // O valor que estava no ecrã: se o do caso mudou entretanto, o servidor recusa.
      compensationAmount: confirmCompensation && comp ? comp.amount.toFixed(2) : undefined,
      compensationSeen: confirmCompensation && comp ? compensationKey(comp) : undefined,
      promiseMax: !promises.length ? undefined : promiseCost !== null ? String(promiseCost) : promiseMax.trim() || "0",
    });
  const rejected = rejectionOf(c);
  const markNote = c.escalated?.note ?? "";
  // A mesma nota nas duas ações mostra-se uma só vez.
  const marks =
    rejected && rejected.note !== markNote
      ? [{ label: "Ao rejeitar", note: rejected.note }, { label: "Ao escalar", note: markNote }].filter((m) => m.note)
      : markNote ? [{ label: "", note: markNote }] : [];
  const mustNegotiate = !!comp && needsNegotiation(comp);
  // Um toque chega quando o valor está à vista. Só há janela para cancelar uma encomenda, sair do funil ou uma promessa sem valor no caso.
  const asksFirst = (promises.length > 0 && promiseCost === null) || (needsConfirm && !!comp && (comp.kind === "cancelamento" || mustNegotiate));
  const goApprove = () => (asksFirst ? setConfirming(true) : approve(needsConfirm));
  const refundLocked = c.status === "reembolso" || c.classification === "vermelho";
  // Falta conferir o que a Mia escreveu: os botões só aparecem se ele quiser decidir já.
  const toCheck = groupOf(c) === "conferir" && !decideNow;
  const canDecide = (c.status === "para_aprovar" || c.status === "reembolso" || c.status === "escalar") && groupOf(c) !== "aprovado" && !toCheck;
  // Reverter: aprovação ainda por enviar, ou "não responder"; nunca com a compensação já em execução ou executada.
  const compBusy = comp?.status === "em_execucao" || comp?.status === "executada";
  // Aprovado mas parado pela compensação: só se confirma de novo ou se reverte.
  const heldApproval = !!hold && (c.decision === "aprovado" || c.decision === "aprovado_com_edicao");
  const typedMax = parseLocaleNumber(promiseMax);
  const typedMaxOk = !promiseMax.trim() || (typedMax !== null && typedMax >= 0);
  const verb = edited ? "Aprovar com edição" : heldApproval ? "Confirmar" : "Aprovar";
  const approveLabel = approvalLabel(verb, needsConfirm ? comp : null, promiseCost);
  const canRevert = (groupOf(c) === "aprovado" || heldApproval || c.decision === "nao_responder") && !compBusy;

  return (
    <div className="space-y-4 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{c.customerName || c.customerEmail}</h2>
        {c.escalated && <EscalatedBadge c={c} />}
        <ClassPill c={c} />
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
      {c.escalated && (
        <div className="space-y-2 rounded-lg border border-l-4 border-border border-l-foreground p-3 text-sm">
          <p className="flex items-center gap-1.5 font-medium">
            <Flag aria-hidden className="h-4 w-4 shrink-0" />
            {rejected ? "Rejeitado e escalado" : `Escalado a ${fmtWhen(c.escalated.at)}`}
          </p>
          {rejected && (
            <p className="text-muted-foreground">
              {rejected.at && <span className="block">Rejeitado a {fmtWhen(rejected.at)}</span>}
              <span className="block">Escalado a {fmtWhen(c.escalated.at)}</span>
            </p>
          )}
          {marks.map((m) => (
            <p key={m.label} className="whitespace-pre-wrap break-words">
              {m.label && <span className="text-muted-foreground">{m.label}: </span>}
              {m.note}
            </p>
          ))}
          {noteWaiting(c) && marks.length > 0 && removedMark !== c.escalated.at && (
            <p className="text-muted-foreground">A rotina vai tratar a sua nota. O caso continua escalado até o retirar.</p>
          )}
          {removedMark === c.escalated.at && (
            <p role="status" className="text-muted-foreground">
              Retirado de escalados. A lista atualiza-se dentro de segundos.
            </p>
          )}
          {canEdit && removedMark !== c.escalated.at && (
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                const mark = c.escalated!.at;
                run(() => unescalateCsOrderAction({ caseId: c.id }), () => {
                  setRemovedMark(mark);
                  setDone(null);
                  onUndone(c.id);
                });
              }}
              className={cn("inline-flex min-h-10 items-center rounded-full border border-border bg-surface px-3.5 text-[13px] font-medium hover:bg-muted disabled:opacity-50", TAP_PRESS, FOCUS_RING)}
            >
              Retirar de escalados
            </button>
          )}
        </div>
      )}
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
          <p className="font-medium">{c.pfDispute.status === "aberta" && !c.pfDispute.supplierReply ? `${{ reenviar: "Reenvio pedido", reembolso: "Reembolso pedido", "": "Disputa aberta" }[c.pfDispute.solution]} na PrimeFlow, à espera da resposta da Mia` : `Disputa pendente do nosso lado no PrimeFlow (${c.pfDispute.status.replace(/_/g, " ")})`}</p>
          {c.pfDispute.solution === "reenviar" && c.pfDispute.status === "aberta" && !c.pfDispute.supplierReply && (
            <p className="mt-1 text-muted-foreground">Quando ela confirmar, propõe-se o email ao cliente: segue o artigo certo e fica com o que recebeu.</p>
          )}
          {c.pfDispute.supplierReply && (
            <p className="mt-1 whitespace-pre-wrap text-muted-foreground">
              Resposta do fornecedor ({c.pfDispute.inOurInterest === false ? "não nos serve" : c.pfDispute.inOurInterest ? "serve-nos" : "por avaliar"}): {c.pfDispute.supplierReply}
            </p>
          )}
        </div>
      )}
      {comp && (
        <div className={cn("rounded-lg border p-3 text-sm", hold ? "border-warning/60 bg-warning/10" : "border-border")}>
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
            {comp.status === "proposta" && "Por confirmar: só é executada depois de aprovar."}
            {hold && `Parada à espera de si. ${hold} A app não a executa e o email ao cliente não sai. ${canDecide ? "Confirme-a no botão em baixo." : toCheck ? "Falta conferir o que a Mia escreveu." : "O caso já está fechado, por isso não se confirma aqui."}`}
            {comp.status === "confirmada" && !hold && "Confirmado: a rotina executa no Shopify na próxima execução."}
            {comp.status === "em_execucao" && "A executar."}
            {comp.status === "executada" && `Executado${comp.transactionId ? ` (${comp.transactionId})` : ""}.`}
            {comp.status === "falhada" && `Falhou: ${comp.error || "ver cronologia"}. Trate manualmente.`}
          </p>
        </div>
      )}
      {c.issueType === "alteracao_morada" && <AddressStatus c={c} mia={mia} />}
      <CaseChanges changes={changes} />
      <Latest c={c} reply={reply} setReply={setReply} canEdit={canEdit} />
      {photoCount(c) > 0 && /\d{3,}/.test(c.orderNumber) && <PhotoCheckLine c={c} needed={needsCheck} canEdit={canEdit} onOpen={setComparing} />}
      {c.miaNews && (
        <div tabIndex={-1} className="rounded-lg border border-negative/40 bg-negative/5 p-3 text-sm outline-none">
          <p className="font-medium text-negative">
            A Mia escreveu sobre isto a {fmtWhen(c.miaNews.at)}, depois de {c.decisionQuestion ? "esta pergunta ser feita" : "esta resposta ser escrita"}.{" "}
            {groupOf(c) === "conferir" ? "Está fora dos seus pendentes até conferirmos se continua certa. Não precisa de fazer nada." : "Pode já não estar certa."}
          </p>
          <p className="mt-1 whitespace-pre-line break-words">{c.miaNews.text}</p>
          {toCheck && canEdit && (
            <button type="button" onClick={(e) => { e.currentTarget.parentElement?.focus(); setDecideNow(true); }} className={cn("mt-2 inline-flex min-h-11 items-center rounded-full border border-border bg-surface px-3.5 text-[13px] font-medium hover:bg-muted", TAP_PRESS, FOCUS_RING)}>
              Decidir mesmo assim
            </button>
          )}
        </div>
      )}
      {c.decisionQuestion && (
        <DecisionBox question={c.decisionQuestion} held={toCheck} value={decisionText} onChange={setDecisionText} disabled={!canEdit || toCheck} />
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
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      <div role="status">
        {pending ? (
          <p className="flex items-center gap-2 text-sm font-medium">
            <LoaderCircle aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />
            A gravar…
          </p>
        ) : (
          done &&
          c.decision === done && (
            <p className="flex items-start gap-2 rounded-lg border border-positive/50 bg-positive/10 p-3 text-sm font-medium">
              <CircleCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-positive" />
              {DECISION_DONE[done]}
            </p>
          )
        )}
      </div>

      {canEdit && canDecide && needsConfirm && comp && !asksFirst && (
        <CostBox amount={comp.amount} title={comp.kind === "credito" ? "Crédito de loja para o cliente" : "Sai da sua conta"}>
          <p className="text-sm">Ao aprovar, a rotina executa no Shopify uma única vez.</p>
        </CostBox>
      )}
      {canEdit && canDecide && !asksFirst && promiseCost !== null && (
        <PromiseBox sentences={promisesPt.length === promises.length ? promisesPt : promises}>
          <p className="text-sm font-medium">Custo indicado no caso: {promiseCost ? `até ${eur(promiseCost)}` : "nenhum"}. Ao aprovar, autoriza só isto.</p>
        </PromiseBox>
      )}
      {askingWrong && (needsCheck || wrongUnresolved) && canEdit && canDecide && (
        <div role="alert" className="space-y-2 rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">
          <p>
            {needsCheck
              ? "Ainda não respondeu se é o mesmo artigo. Este email pode dizer ao cliente que o artigo está certo."
              : "Respondeu que não é o mesmo artigo e ainda não há disputa. Este email pode dizer ao cliente que o artigo está certo."}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setComparing(needsCheck ? "comparar" : "reenviar")} className="min-h-11 rounded-lg border border-accent bg-surface px-3 font-medium text-accent hover:bg-muted">
              {needsCheck ? "Comparar fotografias" : "Assumir reenvio"}
            </button>
            {!needsCheck && (
              <button type="button" onClick={() => setComparing("reembolso")} className="min-h-11 rounded-lg border border-border bg-surface px-3 font-medium hover:bg-muted">
                Pedir reembolso à Mia
              </button>
            )}
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setAskingWrong(false);
                goApprove();
              }}
              className="min-h-11 rounded-lg border border-border bg-surface px-3 font-medium hover:bg-muted disabled:opacity-50"
            >
              {needsCheck ? "Aprovar sem comparar" : "Aprovar mesmo assim"}
            </button>
          </div>
        </div>
      )}
      {canEdit && !toCheck && (canDecide || c.status === "escalar" || c.status === "reembolso") && (
        <div className="flex flex-wrap gap-2">
          {canDecide && (<>
          <button
            type="button"
            disabled={pending}
            onClick={() => (needsCheck && !compareLater.has(c.id) ? setComparing("comparar") : needsCheck || wrongUnresolved ? setAskingWrong(true) : goApprove())}
            className={cn("inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-accent px-4 text-sm font-medium text-accent-foreground disabled:opacity-60", TAP_PRESS, FOCUS_RING)}
          >
            {pending && <LoaderCircle aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />}
            {pending ? "A gravar…" : approveLabel}
          </button>
          {!heldApproval && (<>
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
          {!c.escalated && (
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
          )}
          <button
            type="button"
            disabled={pending}
            onClick={() => setSkipping(true)}
            className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
          >
            🔕 Não responder
          </button>
          </>)}
          </>)}
          {(c.status === "escalar" || c.status === "reembolso") && (
            <button
              type="button"
              disabled={pending}
              onClick={() => run(() => closeCsCaseAction({ caseId: c.id }), () => onUndone(c.id))}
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
            onClick={() => run(() => revertCsDecisionAction({ caseId: c.id }), () => onUndone(c.id))}
            className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
          >
            {c.decision === "nao_responder" ? "Reverter «não responder»" : "Reverter aprovação"}
          </button>
        </div>
      )}
      <MoreDetails c={c} />
      {comparing && (
        <PhotoCompare
          c={c}
          isOwner={isOwner}
          canRewrite={canDecide && !c.decision && !!c.proposedReply.trim()}
          approvedWaiting={groupOf(c) === "aprovado"}
          startAt={comparing}
          onChecked={(check, at) => onChecked(c, check, at)}
          onChanged={onChanged}
          onClose={() => {
            compareLater.add(c.id);
            setComparing(null);
          }}
        />
      )}
      {skipping && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90dvh] w-full max-w-md space-y-3 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface p-4">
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
                  decide({ caseId: c.id, decision: "nao_responder", note: decisionText.trim() });
                }}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
              >
                Sim, não responder
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Se a rotina mudar o caso com a janela aberta, a janela fecha: já não há nada para aprovar. */}
      {confirming && canDecide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90dvh] w-full max-w-md space-y-3 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface p-4">
            <h3 className="text-base font-semibold">{needsConfirm ? "Confirmar compensação" : "Esta resposta pode custar dinheiro"}</h3>
            {needsConfirm && comp && (<>
            <CostBox amount={comp.amount} title="Sai da sua conta">
              <p className="text-sm">{confirmationText(comp, c.orderNumber)}</p>
            </CostBox>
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
            </>)}
            {promises.length > 0 && (
              <PromiseBox sentences={promisesPt.length === promises.length ? promisesPt : promises}>
                {promiseCost !== null ? (
                  <p className="text-sm font-medium">Custo indicado no caso: {promiseCost ? `até ${eur(promiseCost)}` : "nenhum"}.</p>
                ) : (
                  <TypedAmount label="Só se tiver um custo para nós: até quanto? (€)" value={promiseMax} onChange={setPromiseMax} />
                )}
              </PromiseBox>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirming(false)} className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted">
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  pending ||
                  (needsConfirm && mustNegotiate && !negotiated) ||
                  (promises.length > 0 && promiseCost === null && !typedMaxOk)
                }
                onClick={() => {
                  setConfirming(false);
                  approve(needsConfirm);
                }}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
              >
                {approvalLabel(verb, needsConfirm ? comp : null, !promises.length ? null : (promiseCost ?? typedMax ?? 0))}
              </button>
            </div>
          </div>
        </div>
      )}
      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90dvh] w-full max-w-md space-y-3 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface p-4">
            <h3 className="text-base font-semibold">
              {dialog === "rejeitado" ? "Porque rejeita esta resposta?" : "Porque escala?"}
            </h3>
            {dialog === "escalado" && (
              <p className="text-sm text-muted-foreground">
                Fica em «Escalados» enquanto não decidir, com {c.orderNumber ? `toda a troca de emails sobre ${c.orderNumber}, também os que chegarem depois` : "os emails deste caso"}. Se a nota disser o que mudar, a rotina escreve outra resposta.
              </p>
            )}
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={4}
              autoFocus
              aria-label="Motivo"
              placeholder={
                dialog === "rejeitado"
                  ? "Diga o que mudar, por exemplo: oferecer 30%."
                  : "Diga o que mudar, ou o que precisa de decidir."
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
                  decide({ caseId: c.id, decision, note });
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

/** Falta só o visto: tem as aprovações e a app sabe conferir este template antes de o enviar. */
const readyForAuto = (t: CsTemplateView) => t.autoState === "desligado";

const AUTO_LABEL: Record<CsTemplateView["autoState"], string> = {
  ativo: "Sai sozinho",
  desligado: "Aprovação obrigatória",
  faltam_aprovacoes: "Aprovação obrigatória: faltam aprovações",
  nao_preparado: "Aprovação obrigatória: a app ainda não envia este sozinha",
  sempre_manual: "Aprovação obrigatória",
};

function TemplatesTab({ templates, canEdit }: { templates: CsTemplateView[]; canEdit: boolean }) {
  return (
    <div className="space-y-3">
      {(() => {
        const ready = templates.filter(readyForAuto).length;
        const auto = templates.filter((t) => t.autoState === "ativo").length;
        return (
          <p className="flex flex-wrap items-center gap-1 text-sm">
            <span className={ready ? "font-medium text-foreground" : "text-muted-foreground"}>
              {ready
                ? `${ready} ${ready === 1 ? "template pode" : "templates podem"} passar a seguir sozinho${ready === 1 ? "" : "s"}: veja o botão a piscar.`
                : "Nenhum template precisa de uma decisão sua."}
            </span>
            <span className="text-muted-foreground">
              {auto ? `${auto} ${auto === 1 ? "segue" : "seguem"} sozinho${auto === 1 ? "" : "s"}.` : ""}
            </span>
            <HelpTip label="Como funcionam os templates">
              Por defeito, todos os templates exigem a sua aprovação. Com {AUTONOMY_THRESHOLD} aprovações sem edição, o
              template fica pronto para seguir sozinho e o botão pisca; só passa a seguir sozinho quando o ativar. Os que
              seguem sozinhos mostram o aviso «Envio automático ativo». Mesmo nesses, ficam para si os casos com ameaça,
              disputa, compensação, pergunta ou texto diferente do template. Uma resposta que rejeitou, ou cujo texto o Chefe mudou
              antes de a aprovar, conta como editada.
            </HelpTip>
          </p>
        );
      })()}
      {templates.map((t) => (
        <TemplateRow key={t.id} t={t} canEdit={canEdit} />
      ))}
    </div>
  );
}

/** Ensaio do envio automático: o que teria saído sozinho, comparado com o que se decidiu. Não envia nada. */
function TrialLine({ trial }: { trial: NonNullable<CsTemplateView["trial"]> }) {
  const sent = trial.sentSame + trial.sentWrong.length;
  const wrong = trial.sentWrong.length;
  return (
    <div className="space-y-1 rounded-md bg-muted px-2.5 py-2 text-sm">
      <p className="flex flex-wrap items-center gap-x-1.5">
        <span className="font-medium">Ensaio</span>
        <HelpTip label="Ensaio">
          A cada decisão, a app faz as verificações do envio automático como se este template estivesse ligado, e compara com
          o que decidiu. Não envia nada. «Erros» são respostas que teriam saído sozinhas e que mudou, rejeitou ou não quis enviar.
        </HelpTip>
        <span className="text-muted-foreground">
          {trial.total} {trial.total === 1 ? "decisão" : "decisões"}: {sent} {sent === 1 ? "teria saído sozinha" : "teriam saído sozinhas"},{" "}
          {trial.heldSame + trial.heldRight} {trial.heldSame + trial.heldRight === 1 ? "ficava" : "ficavam"} para aprovação.
        </span>
      </p>
      {sent > 0 && (
        <p className={wrong ? "text-negative" : "text-positive"}>
          {wrong
            ? `${wrong} ${wrong === 1 ? "erro" : "erros"}: ${trial.sentWrong.slice(0, 5).map((x) => `${x.orderNumber || "sem encomenda"} (${TRIAL_RESULT_LABEL[x.result]})`).join(", ")}${wrong > 5 ? "…" : ""}`
            : `Sem erros: ${sent === 1 ? "a que teria saído foi aprovada" : "as que teriam saído foram aprovadas"} sem mudar.`}
        </p>
      )}
      {trial.heldRight > 0 && (
        <p className="text-muted-foreground">
          {trial.heldRight} {trial.heldRight === 1 ? "ficava retida e foi mudada, rejeitada ou ficou sem resposta" : "ficavam retidas e foram mudadas, rejeitadas ou ficaram sem resposta"}.
        </p>
      )}
      {trial.onlyBlock.length > 0 && (
        <p className="text-muted-foreground">
          Aprovadas sem mudar, mas retidas só por um motivo: {trial.onlyBlock.map((b) => `${TRIAL_STEP_LABEL[b.step].toLowerCase()} (${b.count})`).join(", ")}.
        </p>
      )}
    </div>
  );
}

function TemplateRow({ t, canEdit }: { t: CsTemplateView; canEdit: boolean }) {
  const { run, pending, error } = useRun();
  const [label, setLabel] = useState(t.label);
  const [body, setBody] = useState(t.body);
  const eligible = readyForAuto(t);
  const dirty = label !== t.label || body !== t.body;
  useUnsavedText(canEdit && dirty);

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
        <Pill tone={t.classification} title={CLASS_HINT[t.classification]}>{CLASS_LABEL[t.classification]}</Pill>
        <span className="text-xs tabular-nums text-muted-foreground">
          {t.approvedClean} sem edição · {t.approvedEdited} editado{t.approvedEdited === 1 ? "" : "s"}
          {" "}de {AUTONOMY_THRESHOLD} necessárias
        </span>
        {t.autoState === "ativo" && (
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
            disabled={!canEdit || pending || (!t.autoSend && t.autoState !== "desligado")}
            onChange={(e) => run(() => setCsTemplateAutoAction({ templateId: t.id, autoSend: e.target.checked }))}
          />
          {AUTO_LABEL[t.autoState]}
        </label>
      </div>
      {t.trial && <TrialLine trial={t.trial} />}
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
