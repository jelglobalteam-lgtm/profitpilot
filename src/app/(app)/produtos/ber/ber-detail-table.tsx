import { Sensitive } from "@/components/privacy-mode";
import { cn, formatCurrency } from "@/lib/utils";
import type { StoreBerAnalysis } from "@/lib/ber-analysis";
import type { BerAnalysisRow } from "@/lib/ber-analysis-core";
import { fmtPct, fmtRatio, fmtRowBer } from "./ber-format";

type Tone = "cost" | "prime" | "real" | "listed" | "agency";

const TONE: Record<Tone, { cell: string; head: string; text: string; dot: string }> = {
  cost: {
    cell: "bg-muted/60",
    head: "bg-muted text-muted-foreground",
    text: "text-foreground",
    dot: "bg-muted-foreground",
  },
  prime: {
    cell: "bg-emerald-500/[0.07]",
    head: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    text: "text-emerald-700 dark:text-emerald-300",
    dot: "bg-emerald-600 dark:bg-emerald-400",
  },
  real: {
    cell: "bg-sky-500/[0.07]",
    head: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
    text: "text-sky-700 dark:text-sky-300",
    dot: "bg-sky-600 dark:bg-sky-400",
  },
  listed: {
    cell: "bg-amber-500/[0.08]",
    head: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    text: "text-amber-700 dark:text-amber-300",
    dot: "bg-amber-600 dark:bg-amber-400",
  },
  agency: {
    cell: "bg-violet-500/[0.07]",
    head: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
    text: "text-violet-700 dark:text-violet-300",
    dot: "bg-violet-600 dark:bg-violet-400",
  },
};

function Dots({ tones }: { tones: Tone[] }) {
  return (
    <span className="mt-1 flex justify-end gap-1" aria-hidden="true">
      {tones.map((t) => (
        <span key={t} className={cn("h-2 w-2 rounded-full", TONE[t].dot)} />
      ))}
    </span>
  );
}

type Column = {
  label: string;
  tone: Tone;
  uses?: Tone[];
  value: (r: BerAnalysisRow) => string;
  total: string;
  source: string;
  strong?: boolean;
};

/** As contas todas, coluna a coluna: serve para conferir, não para o dia a dia. */
export function BerDetailTable({ data, rows }: { data: StoreBerAnalysis; rows: BerAnalysisRow[] }) {
  const t = data.totals;
  const money = (v: number) => formatCurrency(v, data.currency);

  const columns: Column[] = [
    {
      label: "Custo produto",
      tone: "cost",
      uses: ["prime", "real", "listed", "agency"],
      value: (r) => money(r.unitCost),
      total: money(t.productCost),
      source: "Fornecedor",
    },
    {
      label: "Taxa UE",
      tone: "cost",
      uses: ["real", "listed", "agency"],
      value: (r) => money(r.unitEuFee),
      total: money(t.euFees),
      source: "Por pacote",
    },
    {
      label: "Preço de hoje",
      tone: "prime",
      uses: ["prime", "listed"],
      value: (r) => money(r.productUe.price),
      total: money(t.currentListRevenue),
      source: "Shopify (hoje)",
    },
    {
      label: "Taxa UE inteira",
      tone: "prime",
      uses: ["prime"],
      value: () => money(t.priceEuFee),
      total: money(t.priceEuFee * t.units),
      source: "Por artigo",
    },
    {
      label: "Margem un.",
      tone: "prime",
      uses: ["prime"],
      value: (r) => money(r.productUe.margin),
      total: money(t.productUeMargin),
      source: "Cálculo",
    },
    {
      label: "BER produto + UE",
      tone: "prime",
      value: (r) => fmtRowBer(r, r.productUe.ber),
      total: fmtRatio(t.berProductUe),
      source: "Cálculo",
      strong: true,
    },
    {
      label: "Preço médio pago",
      tone: "real",
      uses: ["real", "agency"],
      value: (r) => money(r.real.price),
      total: money(t.revenue),
      source: "Shopify",
    },
    {
      label: "Taxas pagamento",
      tone: "real",
      uses: ["real", "agency"],
      value: (r) => money(r.real.fees),
      total: money(t.paymentFees),
      source: "Shopify Payments",
    },
    {
      label: "Margem un.",
      tone: "real",
      uses: ["real"],
      value: (r) => money(r.real.margin),
      total: money(t.grossMargin),
      source: "Cálculo",
    },
    {
      label: "Margem %",
      tone: "real",
      value: (r) => fmtPct(r.real.marginPct),
      total: fmtPct(t.grossMarginPct, 1),
      source: "Cálculo",
    },
    {
      label: "BER real",
      tone: "real",
      value: (r) => fmtRowBer(r, r.real.ber),
      total: fmtRatio(t.berReal),
      source: "Cálculo",
      strong: true,
    },
    {
      label: "Taxas pagamento",
      tone: "listed",
      uses: ["listed"],
      value: (r) => money(r.listed.fees),
      total: money(t.listedFees),
      source: "% do produto",
    },
    {
      label: "Margem un.",
      tone: "listed",
      uses: ["listed"],
      value: (r) => money(r.listed.margin),
      total: money(t.listedMargin),
      source: "Cálculo",
    },
    {
      label: "Margem %",
      tone: "listed",
      value: (r) => fmtPct(r.listed.marginPct),
      total: fmtPct(t.listedMarginPct, 1),
      source: "Cálculo",
    },
    {
      label: "BER ao preço de hoje",
      tone: "listed",
      value: (r) => fmtRowBer(r, r.listed.ber),
      total: fmtRatio(t.berListed),
      source: "Cálculo",
      strong: true,
    },
    {
      label: "Comissão agência",
      tone: "agency",
      uses: ["agency"],
      value: (r) => money(r.realWithAgency.agencyFee),
      total: money(t.agencyFee),
      source: "Conta de anúncios",
    },
    {
      label: "Margem un.",
      tone: "agency",
      uses: ["agency"],
      value: (r) => money(r.realWithAgency.margin),
      total: money(t.realWithAgencyMargin),
      source: "Cálculo",
    },
    {
      label: "Margem %",
      tone: "agency",
      value: (r) => fmtPct(r.realWithAgency.marginPct),
      total: fmtPct(t.realWithAgencyMarginPct, 1),
      source: "Cálculo",
    },
    {
      label: "BER real + agência",
      tone: "agency",
      value: (r) => fmtRowBer(r, r.realWithAgency.ber),
      total: fmtRatio(t.berRealWithAgency),
      source: "Cálculo",
      strong: true,
    },
  ];

  const groups: { tone: Tone; label: string }[] = [
    { tone: "cost", label: "Custos" },
    { tone: "prime", label: "BER só produto + taxa UE" },
    { tone: "real", label: "BER real · preço pago" },
    { tone: "listed", label: "BER ao preço de hoje" },
    { tone: "agency", label: "BER real + comissão agência" },
  ];
  const span = (tone: Tone) => columns.filter((c) => c.tone === tone).length;

  return (
    <div className="mt-2 space-y-4">
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full min-w-[1800px] border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 bg-surface" colSpan={2} />
                {groups.map((g) => (
                  <th
                    key={g.tone}
                    colSpan={span(g.tone)}
                    className={cn(
                      "border-l-4 border-surface px-3 py-2 text-center text-xs font-semibold",
                      TONE[g.tone].head,
                    )}
                  >
                    {g.label}
                  </th>
                ))}
              </tr>
              <tr className="text-xs font-medium text-muted-foreground">
                <th className="sticky left-0 z-10 border-b border-border bg-surface px-4 py-2 text-left">
                  Produto
                </th>
                <th className="border-b border-border px-3 py-2 text-right">Un.</th>
                {columns.map((c, i) => (
                  <th
                    key={`${c.tone}-${i}`}
                    className={cn(
                      "whitespace-nowrap border-b border-border px-3 py-2 text-right align-bottom",
                      TONE[c.tone].cell,
                    )}
                  >
                    {c.label}
                    {c.uses && <Dots tones={c.uses} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="hover:bg-muted">
                  <td className="sticky left-0 z-10 max-w-[260px] truncate border-b border-border bg-surface px-4 py-2 font-medium">
                    <Sensitive>{r.title}</Sensitive>
                  </td>
                  <td className="border-b border-border px-3 py-2 text-right tabular-nums">
                    {r.units}
                  </td>
                  {columns.map((c, i) => (
                    <td
                      key={`${c.tone}-${i}`}
                      className={cn(
                        "whitespace-nowrap border-b border-border px-3 py-2 text-right tabular-nums",
                        TONE[c.tone].cell,
                        c.strong && cn("font-semibold", TONE[c.tone].text),
                      )}
                    >
                      <Sensitive>{c.value(r)}</Sensitive>
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="sticky left-0 z-10 border-b border-border bg-surface px-4 py-2">
                  Total
                </td>
                <td className="border-b border-border px-3 py-2 text-right tabular-nums">
                  {t.units}
                </td>
                {columns.map((c, i) => (
                  <td
                    key={`${c.tone}-${i}`}
                    className={cn(
                      "whitespace-nowrap border-b border-border px-3 py-2 text-right tabular-nums",
                      TONE[c.tone].cell,
                      c.strong && TONE[c.tone].text,
                    )}
                  >
                    <Sensitive>{c.total}</Sensitive>
                  </td>
                ))}
              </tr>
              <tr className="text-xs text-muted-foreground">
                <td className="sticky left-0 z-10 bg-surface px-4 py-2">Fonte</td>
                <td className="px-3 py-2 text-right">Shopify</td>
                {columns.map((c, i) => (
                  <td
                    key={`${c.tone}-${i}`}
                    className={cn("whitespace-nowrap px-3 py-2 text-right", TONE[c.tone].cell)}
                  >
                    {c.source}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
      </div>

      <div className="space-y-1.5 text-xs text-muted-foreground">
        {(
          [
            ["prime", "BER produto + UE", "Preço de hoje ÷ (preço de hoje − custo − taxa UE inteira)"],
            ["real", "BER real", "Preço pago ÷ (preço pago − custo − taxa UE − taxas pagamento)"],
            ["listed", "BER ao preço de hoje", "Preço de hoje ÷ (preço de hoje − custo − taxa UE − taxas pagamento)"],
            ["agency", "BER real + agência", "Preço pago ÷ (preço pago − custo − taxa UE − taxas − comissão agência)"],
          ] as [Tone, string, string][]
        ).map(([tone, name, formula]) => (
          <p key={tone} className="flex flex-wrap items-center gap-2">
            <span className={cn("rounded-md px-2 py-0.5 font-semibold", TONE[tone].head)}>
              {name}
            </span>
            = {formula}
          </p>
        ))}
        <p>
          Os pontos em cada coluna mostram em que BER esse valor entra. O preço pago já tem os descontos. As taxas de
          pagamento e a comissão da agência repartem-se pela faturação; a taxa da UE é por pacote e reparte-se pelos
          artigos da encomenda. Só no BER produto + UE conta inteira em cada artigo, porque a encomenda pode levar só um.
          {t.unassignedOrders > 0 &&
            ` Os totais incluem os custos de ${t.unassignedOrders} encomenda(s) devolvida(s) por inteiro, que não têm linha.`}
          {t.protectionRevenue > 0 && (
            <>
              {" "}
              Os totais incluem <Sensitive>{money(t.protectionRevenue)}</Sensitive> de proteção de envio, que não tem linha.
            </>
          )}
          {data.ordersWithEstimatedFees > 0 &&
            ` Em ${data.ordersWithEstimatedFees} encomenda(s) a taxa de pagamento ainda é uma estimativa.`}
        </p>
      </div>
    </div>
  );
}
