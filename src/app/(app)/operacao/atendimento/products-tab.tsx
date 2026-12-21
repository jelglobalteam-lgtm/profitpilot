"use client";

import { useMemo, useState } from "react";
import { ChevronDown, Image as ImageIcon, Lightbulb, TriangleAlert } from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import { CS_STATUS_LABEL, CS_STORE_LABEL, type CsCaseView, type CsStoreKey } from "@/lib/cs-types";
import {
  CAUSES,
  CAUSE_ACTION,
  CAUSE_LABEL,
  PRODUCT_CAUSES,
  RATE_BAD,
  RATE_WARN,
  RISK_WEEK_THRESHOLD,
  TREND_WEEKS,
  buildProductComplaints,
  rateTone,
  type ComplaintCause,
  type ProductComplaintRow,
  type ProductSalesData,
} from "@/lib/cs-product-complaints";
import { PhotoViewer } from "./photo-viewer";
import { HelpTip } from "@/components/help-tip";

/** Cor de cada causa na barra: o que aponta para o produto em tons do accent, o resto a cinza. */
const CAUSE_COLOR: Record<ComplaintCause, string> = {
  material: "bg-accent",
  fotos: "bg-accent/70",
  tamanho: "bg-accent/45",
  defeito: "bg-accent/25",
  nao_gostou: "bg-chart-neutral/70",
  sem_motivo: "bg-chart-neutral/40",
  nao_produto: "bg-muted-foreground/20",
};

const TONE_TEXT = { bad: "text-negative", warn: "text-warning", ok: "text-foreground", none: "text-muted-foreground" } as const;

const storeLabel = (s: string) => CS_STORE_LABEL[s as CsStoreKey] ?? s;
const pct = (n: number) => `${n.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%`;
/** Euros sem cêntimos, para caber nos cartões do telemóvel. */
const eur = (n: number) => `${Math.round(n).toLocaleString("pt-PT")} €`;
const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });

export function ProductsTab({ cases, sales }: { cases: CsCaseView[]; sales: ProductSalesData }) {
  const rows = useMemo(
    () =>
      buildProductComplaints(
        cases.map((c) => ({
          id: c.id,
          store: c.store,
          issueType: c.issueType,
          items: c.items,
          complaintReason: c.complaintReason ?? "",
          orderNumber: c.orderNumber,
          status: c.status,
          ageDays: c.ageDays,
          openedAt: c.openedAt,
          images: c.images,
          paidAmount: c.compensation?.status === "executada" ? c.compensation.amount : 0,
        })),
        sales.products,
      ),
    [cases, sales.products],
  );
  const [help, setHelp] = useState(false);

  const summary = useMemo(() => {
    const risk = rows.filter((r) => r.risk).length;
    const paid = rows.reduce((s, r) => s + r.paid, 0);
    const byCause = new Map<ComplaintCause, number>();
    let total = 0;
    for (const r of rows)
      for (const c of r.causes) {
        total += c.count;
        byCause.set(c.cause, (byCause.get(c.cause) ?? 0) + c.count);
      }
    const top = [...byCause.entries()].filter(([k]) => PRODUCT_CAUSES.has(k)).sort((a, b) => b[1] - a[1])[0];
    return { risk, paid, total, top: top ? { cause: top[0], share: Math.round((top[1] / Math.max(total, 1)) * 100) } : null };
  }, [rows]);

  if (rows.length === 0) return <p className="text-sm text-muted-foreground">Ainda não há reclamações registadas.</p>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <SummaryTile
          label="De risco esta semana"
          value={String(summary.risk)}
          tone={summary.risk ? "bad" : "ok"}
          tip={`Produtos com ${RISK_WEEK_THRESHOLD} ou mais reclamações nos últimos 7 dias. É o sinal para avisar a cadeia de abastecimento.`}
        />
        <SummaryTile
          label="Queixa n.º 1"
          value={summary.top ? `${summary.top.share}%` : "—"}
          caption={summary.top ? CAUSE_LABEL[summary.top.cause] : undefined}
          tip="A queixa que mais se repete em todos os produtos, em percentagem de todas as reclamações. Sai do motivo que a rotina escreve em cada caso."
        />
        <SummaryTile
          label="Compensações dadas"
          value={eur(summary.paid)}
          caption="já executadas"
          tipAlign="right"
          tip="Reembolsos parciais, créditos e cancelamentos já feitos no Shopify nestes casos. Não inclui devoluções reembolsadas por inteiro fora da app."
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {rows.length} {rows.length === 1 ? "produto com reclamações" : "produtos com reclamações"}
        </h2>
        <button
          type="button"
          onClick={() => setHelp((v) => !v)}
          aria-expanded={help}
          className="h-10 shrink-0 rounded-lg px-3 text-sm text-accent hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent"
        >
          Como se calcula
        </button>
      </div>
      {help ? (
        <div className="space-y-1.5 rounded-xl border border-border bg-surface p-4 text-sm text-muted-foreground">
          <p>
            Contam como reclamação os casos de qualidade, tamanho, devolução, reembolso e disputa. {RISK_WEEK_THRESHOLD} ou
            mais numa semana marcam o produto como de risco, para avisar a cadeia de abastecimento.
          </p>
          <p>
            A causa sai do motivo que a rotina escreveu em cada caso. Enganos do cliente e problemas de entrega ficam a
            cinza e não entram na taxa.
          </p>
          <p>
            Taxa = reclamações sobre o produto em cada 100 unidades vendidas
            {sales.since ? `, com as encomendas pagas desde ${new Date(sales.since).toLocaleDateString("pt-PT")}` : ""}, em
            todas as lojas. A partir de {RATE_WARN}% fica a âmbar e a partir de {RATE_BAD}% a vermelho.
          </p>
        </div>
      ) : null}

      <ul className="grid gap-3 lg:grid-cols-2 lg:items-start">
        {rows.map((r, i) => (
          <ProductCard key={r.key} row={r} rank={i + 1} />
        ))}
      </ul>
    </div>
  );
}

function SummaryTile({ label, value, caption, tone, tip, tipAlign }: { label: string; value: string; caption?: string; tone?: "bad" | "ok"; tip: React.ReactNode; tipAlign?: "left" | "right" }) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-surface p-3 sm:p-4">
      <p className="text-[12px] font-medium leading-tight text-muted-foreground sm:text-[13px]">
        {label} <HelpTip label={label} align={tipAlign === "right" ? "end" : "start"}>{tip}</HelpTip>
      </p>
      <p className={cn("mt-1 text-xl font-semibold tabular-nums sm:text-2xl", tone === "bad" && "text-negative")}>{value}</p>
      {caption ? <p className="mt-0.5 line-clamp-2 text-[11px] leading-tight text-muted-foreground sm:text-xs">{caption}</p> : null}
    </div>
  );
}

function CauseBar({ row }: { row: ProductComplaintRow }) {
  return (
    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
      {row.causes.map((c) => (
        <span key={c.cause} className={CAUSE_COLOR[c.cause]} style={{ width: `${(c.count / row.total) * 100}%` }} />
      ))}
    </div>
  );
}

function ProductCard({ row, rank }: { row: ProductComplaintRow; rank: number }) {
  const [open, setOpen] = useState(false);
  const [photo, setPhoto] = useState<number | null>(null);
  const tone = rateTone(row.rate);
  const top = row.causes.filter((c) => PRODUCT_CAUSES.has(c.cause)).sort((a, b) => b.count - a.count).slice(0, 2);
  const action = row.mainCause ? CAUSE_ACTION[row.mainCause] : CAUSE_ACTION.nao_produto;
  const highRate = row.rate !== null && row.rate >= RATE_BAD;
  const max = Math.max(...row.weekly, 1);

  return (
    <li className="rounded-xl border border-border bg-surface p-4">
      <div>
        <div>
          <div className="flex items-start justify-between gap-2">
            <h3 className="font-semibold leading-snug">
              <span className="mr-1.5 tabular-nums text-muted-foreground">{rank}.</span>
              {row.name}
            </h3>
            {row.risk ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-negative/10 px-2.5 py-0.5 text-xs font-medium text-negative">
                <TriangleAlert className="h-3.5 w-3.5" aria-hidden />
                De risco
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{row.stores.map(storeLabel).join(" · ")}</p>

          <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-2">
            <div>
              <p className={cn("text-3xl font-semibold leading-none tabular-nums", TONE_TEXT[tone])}>
                {row.rate !== null ? pct(row.rate) : "—"}
                <HelpTip className="ml-1">
                  Em cada 100 peças vendidas, quantas voltaram com uma queixa sobre o próprio produto. Enganos do cliente e
                  problemas de entrega não contam. Até {RATE_WARN}% é normal, de {RATE_WARN}% a {RATE_BAD}% pede atenção e acima de {RATE_BAD}% o produto
                  precisa de ser corrigido.
                </HelpTip>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {row.sold !== null
                  ? `${row.productComplaints} queixas do produto em ${row.sold} vendidas`
                  : "vendas não encontradas"}
              </p>
            </div>
            <dl className="flex gap-5 text-xs">
              <div>
                <dt className="text-muted-foreground">
                  Total
                  <HelpTip>Todas as reclamações deste produto desde que há registo, incluindo as que não são culpa da peça.</HelpTip>
                </dt>
                <dd className="text-base font-semibold tabular-nums">{row.total}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">
                  7 dias
                  <HelpTip>Reclamações abertas nos últimos 7 dias. A partir de {RISK_WEEK_THRESHOLD} o produto fica marcado como de risco.</HelpTip>
                </dt>
                <dd className={cn("text-base font-semibold tabular-nums", row.risk && "text-negative")}>{row.week}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">
                  Compensado
                  <HelpTip align="end">Dinheiro ou crédito já dado aos clientes nos casos deste produto (compensações executadas).</HelpTip>
                </dt>
                <dd className="text-base font-semibold tabular-nums">{eur(row.paid)}</dd>
              </div>
            </dl>
          </div>

          <div className="mt-3 space-y-1.5">
            <CauseBar row={row} />
            <p className="text-sm">
              {top.length
                ? top.map((c, i) => (
                    <span key={c.cause}>
                      {i > 0 ? <span className="text-muted-foreground"> · </span> : null}
                      <span className="font-medium">{CAUSE_LABEL[c.cause]}</span>{" "}
                      <span className="tabular-nums text-muted-foreground">{c.count}</span>
                    </span>
                  ))
                : <span className="text-muted-foreground">Nenhuma queixa aponta para o produto.</span>}
            </p>
          </div>

          <div className="mt-3 flex gap-2 rounded-lg bg-muted/60 p-3 text-sm">
            <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden />
            <div className="space-y-1">
              <p>
                {action}
                <HelpTip align="end" className="ml-1">
                  Sugestão automática a partir da queixa principal. Não envia nada nem muda o produto: quem decide é o Emanuel ou o Chefe.
                </HelpTip>
              </p>
              {highRate ? (
                <p className="font-medium text-negative">Taxa acima de {RATE_BAD}%: rever se compensa anunciar este produto até corrigir.</p>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="mt-2 inline-flex h-10 items-center gap-1 rounded-lg px-2 text-sm font-medium text-accent hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent"
          >
            {open ? "Fechar detalhe" : `Ver detalhe (${row.total} ${row.total === 1 ? "caso" : "casos"}${row.photos.length ? `, ${row.photos.length} ${row.photos.length === 1 ? "foto" : "fotos"}` : ""})`}
            <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
          </button>

          {open ? (
            <div className="mt-2 space-y-4 border-t border-border pt-3">
              <section>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Reclamações por semana
                </p>
                <div className="mt-2 flex h-20 items-end gap-1.5" role="img" aria-label={`Reclamações nas últimas ${TREND_WEEKS} semanas: ${row.weekly.join(", ")}`}>
                  {row.weekly.map((n, i) => (
                    <div key={i} className="flex flex-1 flex-col items-center gap-1">
                      <span className="text-[11px] tabular-nums text-muted-foreground">{n || ""}</span>
                      <span
                        className={cn("w-full rounded-sm", i === TREND_WEEKS - 1 ? "bg-accent" : "bg-chart-neutral/60")}
                        style={{ height: `${Math.max((n / max) * 48, n ? 4 : 2)}px` }}
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
                  <span>há {TREND_WEEKS - 1} semanas</span>
                  <span>esta semana</span>
                </div>
              </section>

              <section>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">De que se queixam</p>
                <ul className="mt-2 space-y-1.5">
                  {CAUSES.filter((k) => row.causes.some((c) => c.cause === k)).map((k) => {
                    const n = row.causes.find((c) => c.cause === k)?.count ?? 0;
                    return (
                      <li key={k} className="flex items-center gap-2 text-sm">
                        <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", CAUSE_COLOR[k])} aria-hidden />
                        <span className="flex-1">{CAUSE_LABEL[k]}</span>
                        <span className="tabular-nums text-muted-foreground">{n}</span>
                      </li>
                    );
                  })}
                </ul>
              </section>

              {row.photos.length ? (
                <section>
                  <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <ImageIcon className="h-3.5 w-3.5" aria-hidden />
                    Fotografias dos clientes ({row.photos.length})
                  </p>
                  <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
                    {row.photos.map((p, i) => (
                      <button
                        key={`${p.caseId}-${p.id}-${i}`}
                        type="button"
                        onClick={() => setPhoto(i)}
                        className="shrink-0 rounded-md focus-visible:outline-2 focus-visible:outline-accent"
                        aria-label={`Abrir fotografia ${i + 1}`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`/api/cs-images/${p.id}`} alt="" loading="lazy" className="h-20 w-20 rounded-md border border-border object-cover" />
                      </button>
                    ))}
                  </div>
                  {photo !== null ? (
                    <PhotoViewer
                      photos={row.photos.map((p, i) => ({ src: `/api/cs-images/${p.id}`, name: p.name || `fotografia-${i + 1}` }))}
                      start={photo}
                      onClose={() => setPhoto(null)}
                    />
                  ) : null}
                </section>
              ) : null}

              <section>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Casos</p>
                <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
                  {row.cases.map((c) => (
                    <li key={c.id} className="space-y-0.5 p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">{c.orderNumber || "Sem encomenda"}</span>
                        <span>{fmtDate(c.openedAt)}</span>
                        <span>{CS_STATUS_LABEL[c.status as keyof typeof CS_STATUS_LABEL] ?? c.status}</span>
                        {c.paidAmount ? <span className="tabular-nums">{formatCurrency(c.paidAmount)} dados</span> : null}
                      </div>
                      <p>{c.complaintReason || "Sem motivo registado"}</p>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}
