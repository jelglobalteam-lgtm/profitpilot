"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, X } from "lucide-react";
import { Sensitive } from "@/components/privacy-mode";
import { useWorkspace } from "@/components/workspace-context";
import type { PricingCell } from "@/lib/ber-pricing";
import {
  DEFAULT_MIN_MARGIN_EUR,
  DEFAULT_TARGET_BER,
  TOP3_MAX_BER,
  checkPoints,
  priceByRule,
  refusePrice,
  reprice,
  type PriceRule,
} from "@/lib/ber-pricing-core";
import type { BerAnalysisRow } from "@/lib/ber-analysis-core";
import { cn, formatCurrency } from "@/lib/utils";
import { fmtRatio } from "./ber-format";

const PRODUCT_ID = /^gid:\/\/shopify\/Product\/\d+$/;
const action =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent";

async function fetchProduct(storeId: string, productId: string, periodKey: string): Promise<PricingCell> {
  const q = new URLSearchParams(periodKey);
  q.set("store", storeId);
  q.set("product", productId);
  const res = await fetch(`/api/products/ber-pricing?${q}`, { cache: "no-store" });
  const json = (await res.json().catch(() => null)) as (PricingCell & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "Não foi possível ler o produto.");
  return json;
}

/** Detalhe de um produto da Análise BER: contas ao preço de hoje, preço sugerido pelas duas regras e ligações. */
export function BerProductDetail({ storeId, periodKey, row, onClose }: { storeId: string; periodKey: string; row: BerAnalysisRow; onClose: () => void }) {
  const { workspaceId } = useWorkspace();
  const box = useRef<HTMLDialogElement>(null);
  const known = PRODUCT_ID.test(row.key);
  const { data, error } = useQuery({
    queryKey: ["ber-product", workspaceId, storeId, row.key, periodKey],
    queryFn: () => fetchProduct(storeId, row.key, periodKey),
    enabled: known,
    staleTime: 60_000,
    retry: 1,
  });

  useEffect(() => {
    box.current?.showModal();
  }, []);

  return (
    <dialog
      ref={box}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && box.current?.close()}
      aria-labelledby="detalhe-produto"
      className="m-auto w-[min(100vw-1.5rem,32rem)] rounded-xl border border-border bg-surface p-0 text-foreground backdrop:bg-black/50"
    >
      <div className="max-h-[85dvh] overflow-y-auto overscroll-contain p-4">
        <div className="flex items-start gap-3">
          {data?.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`${data.imageUrl}${data.imageUrl.includes("?") ? "&" : "?"}width=160`} alt="" width={64} height={80} className="h-20 w-16 shrink-0 rounded-lg object-cover" />
          )}
          <div className="min-w-0 flex-1">
            <h2 id="detalhe-produto" className="text-pretty text-lg font-semibold leading-snug">
              <Sensitive>{data?.title ?? row.title}</Sensitive>
            </h2>
            <p className="text-sm text-muted-foreground">
              {row.units} {row.units === 1 ? "vendido" : "vendidos"} no período{data && !data.active ? " · produto inativo" : ""}
            </p>
          </div>
          <button type="button" aria-label="Fechar" onClick={() => box.current?.close()} className="-mr-2 -mt-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent">
            <X className="h-5 w-5" />
          </button>
        </div>

        {!known || error ? (
          <p className="mt-4 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
            {error?.message ?? "Este artigo foi vendido sem ligação a um produto da loja."}
          </p>
        ) : !data ? (
          <div className="mt-4 h-72 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" role="status" aria-label="A ler o produto na Shopify…" />
        ) : (
          <Numbers cell={data} storeId={storeId} periodKey={periodKey} />
        )}
      </div>
    </dialog>
  );
}

function Numbers({ cell: c, storeId, periodKey }: { cell: PricingCell; storeId: string; periodKey: string }) {
  const money = (n: number) => formatCurrency(n, c.currency);
  const top = c.topIn.length > 0;
  const byBer: PriceRule = { mode: "ber", ber: DEFAULT_TARGET_BER, marginEur: DEFAULT_MIN_MARGIN_EUR };
  const byMargin: PriceRule = { ...byBer, mode: "margem" };
  const now = checkPoints(c.points, c.euFee, byBer, c.currency, c.rates);
  const costs = c.points.map((p) => p.cost).filter((n): n is number => Boolean(n));
  const cost = costs.length ? Math.max(...costs) : null;
  const price = Math.min(...c.points.map((p) => p.price));
  const compare = c.points.find((p) => p.price === price)?.compareAt ?? null;
  const mixed = c.points.length > 1;

  const lines: [string, string, string?][] = [
    ["Preço de hoje", money(price)],
    ["Preço riscado", compare != null ? money(compare) : "sem preço riscado"],
    ["Custo do produto", cost != null ? `− ${money(cost)}` : "sem custo na Shopify", cost == null ? "text-warning" : undefined],
    ["Taxa da UE, inteira", c.euFee > 0 ? `− ${money(c.euFee)}` : "não paga"],
    ["Margem da regra de preço", now ? money(now.margin) : "por saber", now && now.margin <= 0 ? "text-negative" : undefined],
    ["BER", now ? (now.ber != null ? fmtRatio(now.ber) : "sem margem") : "por saber", now ? (now.okBer ? "text-positive" : "text-negative") : undefined],
    ["ROAS mínimo, com taxas, agência e taxa da UE repartida", now?.roas != null ? fmtRatio(now.roas) : "—"],
  ];

  const suggestions = [byBer, byMargin].map((rule) => {
    const target = priceByRule(c.points, c.euFee, rule, c.currency);
    return {
      rule,
      target,
      after: target != null ? checkPoints(reprice(c.points, target), c.euFee, rule, c.currency, c.rates) : null,
      ok: checkPoints(c.points, c.euFee, rule, c.currency, c.rates)?.ok ?? false,
      problem: target != null && target > price ? refusePrice(c.points, target, c.euFee) : null,
      label: rule.mode === "ber" ? `BER até ${fmtRatio(rule.ber)}` : `Margem de ${formatCurrency(rule.marginEur)}`,
    };
  });

  const table = `/produtos/ber/precos?store=${encodeURIComponent(storeId)}${periodKey ? `&${periodKey}` : ""}&regra=ambas&produto=${encodeURIComponent(c.productId)}`;

  return (
    <>
      <dl className="mt-4 divide-y divide-border text-sm">
        {lines.map(([label, value, tone]) => (
          <div key={label} className="flex justify-between gap-3 py-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className={cn("shrink-0 font-medium tabular-nums", tone)}>
              <Sensitive>{value}</Sensitive>
            </dd>
          </div>
        ))}
      </dl>
      {mixed && (
        <p className="mt-1 text-xs text-muted-foreground">As variantes têm preços ou custos diferentes: o BER e a margem são os da que está pior.</p>
      )}
      {top && (
        <p className="mt-1 text-xs text-muted-foreground">
          Está nos 3 primeiros de {c.topIn.slice(0, 2).join(" e ")}, onde se aceita BER até {fmtRatio(TOP3_MAX_BER)}.
        </p>
      )}

      {cost != null && (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-semibold">Preços sugeridos</h3>
          <div className="grid grid-cols-2 gap-2">
            {suggestions.map((s) => {
              const body = (
                <>
                  <span className="block text-xs text-muted-foreground">{s.label}</span>
                  <Sensitive className="block text-lg font-semibold tabular-nums">{s.ok ? "Já cumpre" : s.target != null ? money(s.target) : "—"}</Sensitive>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {s.ok ? "Fica o preço de hoje." : s.after && `BER ${fmtRatio(s.after.ber)}, margem ${money(s.after.margin)}, ROAS mínimo ${fmtRatio(s.after.roas)}`}
                  </span>
                  {!s.ok && s.problem && <span className="mt-0.5 block text-xs text-warning">{s.problem}</span>}
                </>
              );
              const box = "min-w-0 rounded-lg border border-border p-3 text-sm";
              return s.ok || s.target == null || s.problem ? (
                <div key={s.rule.mode} className={box}>{body}</div>
              ) : (
                <Link key={s.rule.mode} href={`${table}&preco=${s.target.toFixed(2)}`} className={cn(box, "hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent")}>
                  {body}
                  <span className="mt-1 block text-xs font-medium text-accent">Escolher este preço</span>
                </Link>
              );
            })}
          </div>
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Link
          href={table}
          className="col-span-2 inline-flex min-h-10 items-center justify-center rounded-lg bg-accent sm:col-span-1 px-3 text-sm font-medium text-accent-foreground hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Mudar o preço
        </Link>
        {c.siteUrl && (
          <a href={c.siteUrl} target="_blank" rel="noreferrer" className={action}>
            Ver no site <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
        <a href={c.adminUrl} target="_blank" rel="noreferrer" className={action}>
          Abrir na Shopify <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
    </>
  );
}
