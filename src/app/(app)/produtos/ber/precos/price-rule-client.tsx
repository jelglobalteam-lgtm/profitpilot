"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ExternalLink, ImageOff, RefreshCw } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import { Sensitive } from "@/components/privacy-mode";
import { useWorkspace } from "@/components/workspace-context";
import {
  DEFAULT_MIN_MARGIN_EUR,
  DEFAULT_TARGET_BER,
  TOP3_MAX_BER,
  checkPoints,
  eurToStore,
  isValidRule,
  priceChoices,
  priceGoal,
  priceOptions,
  refusePrice,
  reprice,
  type PriceCheck,
  type PriceOption,
  type PriceRule,
  type PriceRuleMode,
} from "@/lib/ber-pricing-core";
import type { PriceChangeResult, PriceChangeView, PricingCell, PricingTable } from "@/lib/ber-pricing";
import { periodQueryFromSearchParams } from "@/lib/period";
import { cn, formatCurrency } from "@/lib/utils";
import { fmtRatio } from "../ber-format";

type Data = PricingTable & { changes: PriceChangeView[]; canEdit: boolean };
type Show = PriceRuleMode | "todos";
type RuleText = { mode: Show; ber: string; margin: string };

const MODES: { id: Show; label: string }[] = [
  { id: "ber", label: "BER" },
  { id: "margem", label: "Margem" },
  { id: "ambas", label: "As duas" },
  { id: "todos", label: "Todos" },
];
const DEFAULT_RULE: RuleText = {
  mode: "ambas",
  ber: String(DEFAULT_TARGET_BER).replace(".", ","),
  margin: String(DEFAULT_MIN_MARGIN_EUR),
};
const RULE_KEY = "pp-filtro-de-precos";
/** Envio em grupos pequenos: se a ligação cair, sabe-se o que ficou feito. */
const SEND_CHUNK = 5;

const toNumber = (s: string) => (/^\d+([.,]\d+)?$/.test(s.trim()) ? Number(s.trim().replace(",", ".")) : NaN);
const toText = (n: number) => n.toFixed(2).replace(".", ",");
const keyOf = (c: Pick<PricingCell, "storeId" | "productId">) => `${c.storeId}|${c.productId}`;
const priceOf = (c: PricingCell) => Math.min(...c.points.map((p) => p.price));
/** Um dos 3 primeiros da coleção, ainda dentro do BER que aí se aceita. */
const cheapOnPurpose = (c: PricingCell, check: PriceCheck | null) =>
  c.topIn.length > 0 && check?.ber != null && Math.round(check.ber * 100) / 100 <= TOP3_MAX_BER;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const button =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50";
const primary =
  "inline-flex min-h-10 items-center justify-center rounded-lg bg-accent px-3 text-sm font-medium text-accent-foreground hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50";
const input =
  "h-10 rounded-lg border border-border bg-background px-2 text-base tabular-nums focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:text-sm";
const COLUMNS = "min-[1440px]:grid min-[1440px]:grid-cols-[minmax(0,1fr)_60px_76px_84px_52px_84px_68px_166px_172px] min-[1440px]:items-center min-[1440px]:gap-3";

/** Uma ligação (do aviso no grupo ou do detalhe do produto) pode trazer o filtro: vale só para essa visita. */
function initialRule(fromLink: string | null, ber: string | null): RuleText {
  const mode = MODES.find((m) => m.id === fromLink)?.id;
  if (!mode) return readSavedRule();
  return { ...DEFAULT_RULE, mode, ber: ber && Number.isFinite(toNumber(ber)) ? ber.replace(".", ",") : DEFAULT_RULE.ber };
}

function readSavedRule(): RuleText {
  try {
    const saved = JSON.parse(localStorage.getItem(RULE_KEY) ?? "null") as Partial<RuleText> | null;
    if (saved && MODES.some((m) => m.id === saved.mode)) {
      return {
        mode: saved.mode as Show,
        ber: typeof saved.ber === "string" ? saved.ber : DEFAULT_RULE.ber,
        margin: typeof saved.margin === "string" ? saved.margin : DEFAULT_RULE.margin,
      };
    }
  } catch {
    // Sem regra guardada neste aparelho: fica a normal.
  }
  return DEFAULT_RULE;
}

async function fetchPrices(storeId: string, periodKey: string): Promise<Data> {
  const q = new URLSearchParams(periodKey);
  q.set("store", storeId);
  const res = await fetch(`/api/products/ber-pricing?${q}`, { cache: "no-store" });
  const json = (await res.json().catch(() => null)) as (Data & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "Não foi possível ler os preços.");
  return json;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "Não foi possível concluir.");
  return json;
}

export function PriceRuleClient({ storeId }: { storeId: string }) {
  const { workspaceId } = useWorkspace();
  const queryClient = useQueryClient();
  const params = useSearchParams();
  const periodKey = periodQueryFromSearchParams(params);
  const linkRule = params.get("regra");
  const linkBer = params.get("ber");
  const onlyProduct = params.get("produto");
  // Preço escolhido no detalhe do produto: chega preenchido, mas só muda depois de rever.
  const linkPrice = onlyProduct ? toNumber(params.get("preco") ?? "") : NaN;
  const linkKey = `${storeId}|${onlyProduct}`;

  const [text, setText] = useState<RuleText>(DEFAULT_RULE);
  const [typed, setTyped] = useState<Record<string, string>>(Number.isFinite(linkPrice) ? { [linkKey]: toText(linkPrice) } : {});
  const [picked, setPicked] = useState<Record<string, boolean>>(Number.isFinite(linkPrice) ? { [linkKey]: true } : {});
  /** Botão usado em cada produto: dois botões podem dar o mesmo preço. */
  const [via, setVia] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, PriceChangeResult>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showUnsold, setShowUnsold] = useState(false);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- a regra guardada só existe no navegador
  useEffect(() => setText(initialRule(linkRule, linkBer)), [linkRule, linkBer]);

  function changeRule(patch: Partial<RuleText>) {
    const next = { ...text, ...patch };
    setText(next);
    // O filtro de uma ligação não fica para as visitas seguintes, nem um valor a meio de escrever.
    if (linkRule || !isValidRule({ mode: "ambas", ber: toNumber(next.ber), marginEur: toNumber(next.margin) })) return;
    try {
      localStorage.setItem(RULE_KEY, JSON.stringify(next));
    } catch {
      // Navegador sem armazenamento: a regra vale só até sair da página.
    }
  }

  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["ber-pricing", workspaceId, storeId, periodKey],
    queryFn: () => fetchPrices(storeId, periodKey),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  // Os dois valores servem sempre: cada um filtra e dá um botão de preço novo.
  const rule: PriceRule = { mode: "ambas", ber: toNumber(text.ber), marginEur: toNumber(text.margin) };
  const valid = isValidRule(rule);
  const goal = priceGoal(rule);

  const view = (c: PricingCell) => {
    const check = valid ? checkPoints(c.points, c.euFee, rule, c.currency, c.rates) : null;
    const k = keyOf(c);
    const raw = typed[k];
    const next = raw != null ? toNumber(raw) : null;
    const price = next != null && Number.isFinite(next) ? Math.round(next * 100) / 100 : null;
    const invalid = raw != null && raw.trim() !== "" && price == null;
    const changes = price != null && price !== priceOf(c);
    return {
      key: k,
      check,
      options: valid ? priceOptions(c.points, c.euFee, rule, c.currency) : [],
      price,
      text: raw ?? "",
      after: changes ? checkPoints(reprice(c.points, price), c.euFee, goal, c.currency, c.rates) : null,
      changes,
      problem: invalid ? "Preço inválido." : changes ? refusePrice(c.points, price, c.euFee) : null,
    };
  };
  type View = ReturnType<typeof view>;

  const cells = useMemo(() => (data?.rows ?? []).flatMap((r) => [r as PricingCell, ...r.others]), [data]);

  if (!data) {
    return (
      <div className="space-y-4">
        <Header storeId={storeId} storeName={null} />
        {error ? (
          <p role="alert" className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{error.message}</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">A ler os preços e os custos na Shopify…</p>
            <div className="h-96 animate-pulse motion-reduce:animate-none rounded-lg border border-border bg-muted" />
          </>
        )}
      </div>
    );
  }

  const selection = cells
    .map((c) => ({ cell: c, view: view(c) }))
    .filter((x) => data.canEdit && valid && picked[x.view.key] && x.view.changes && !x.view.problem);
  const rows = onlyProduct ? data.rows.filter((r) => r.productId === onlyProduct) : data.rows;
  const ownViews = rows.map((r) => ({ row: r, view: view(r) }));
  // Um produto inativo não se vende: só aparece em «Todos».
  const onSale = ownViews.filter((x) => x.row.active);
  const highBer = onSale.filter((x) => x.view.check?.highBer).length;
  const lowMargin = onSale.filter((x) => x.view.check?.lowMargin).length;
  const noCost = rows.filter((r) => r.points.every((p) => !p.cost)).length;
  const mode: Show = onlyProduct ? "todos" : text.mode;
  const matches = (c: PricingCell, v: View) =>
    mode === "todos" ||
    (c.active && ((mode !== "margem" && v.check?.highBer === true) || (mode !== "ber" && v.check?.lowMargin === true)));
  // As lojas onde o produto não vendeu ficam escondidas, menos as que têm um preço por rever ou uma resposta por ler.
  const quiet = (c: PricingCell) => c.units === 0 && typed[keyOf(c)] == null && !results[keyOf(c)];
  const shown = ownViews
    .filter((x) => matches(x.row, x.view))
    .map((x) => ({ ...x, others: showUnsold ? x.row.others : x.row.others.filter((c) => !quiet(c)) }));
  const unsold = shown.reduce((n, x) => n + x.row.others.filter(quiet).length, 0);
  // O mesmo BER exige um ROAS mais alto, porque a regra não conta taxas de pagamento nem agência.
  const ruleRoas = (() => {
    const { rates } = data;
    if (!valid || !rates) return null;
    const left = 1 / rule.ber - rates.feeRate;
    return left > 0 ? (1 + rates.agencyRate) / left : null;
  })();
  const marginLocal = data.currency !== "EUR" && valid ? eurToStore(rule.marginEur, data.currency) : null;

  const setPrice = (key: string, value: string, label = "") => {
    setVia((x) => ({ ...x, [key]: label }));
    setTyped((t) => ({ ...t, [key]: value }));
    setPicked((p) => ({ ...p, [key]: value.trim() !== "" }));
  };
  /**
   * Preenche os produtos à vista com o mesmo botão. Quem já cumpre fica como está, e no BER também
   * ficam os 3 primeiros de cada coleção até 1,85, que são mais baratos de propósito.
   */
  const fillAll = (label: string, byBer: boolean) => {
    const seen = shown
      .flatMap(({ row, others }) => [row as PricingCell, ...others])
      .map((c) => ({ c, v: view(c) }))
      .filter(({ c, v }) => c.active && matches(c, v))
      .map(({ c, v }) => {
        const o = v.options.find((x) => x.label === label);
        const below = o != null && !o.ok;
        const kept = below && byBer && cheapOnPurpose(c, v.check);
        return { key: v.key, price: below && !kept ? o.price : null, kept, refused: below && refusePrice(c.points, o.price, c.euFee) != null };
      });
    const raise = seen.filter((x) => x.price != null);
    const refused = raise.filter((x) => x.refused).length;
    const kept = seen.filter((x) => x.kept).length;
    // O que outro botão tinha preenchido sai, mesmo fora da vista; o que foi escrito à mão num produto que não sobe fica.
    const drop = new Set(Object.keys(via).filter((k) => via[k]));
    const without = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([k]) => !drop.has(k)));
    setTyped((t) => ({ ...without(t), ...Object.fromEntries(raise.map((x) => [x.key, toText(x.price!)])) }));
    setPicked((p) => ({ ...without(p), ...Object.fromEntries(raise.map((x) => [x.key, !x.refused])) }));
    setVia((x) => ({ ...without(x), ...Object.fromEntries(raise.map((y) => [y.key, label])) }));
    setNotice(
      [
        raise.length === 0 && kept === 0 && `Todos os que estão à vista já cumprem ${label}.`,
        kept > 0 &&
          `${plural(kept, "produto fica", "produtos ficam")} como ${kept === 1 ? "está" : "estão"}, por ${kept === 1 ? "ser um dos" : "serem dos"} 3 primeiros da coleção com BER até ${fmtRatio(TOP3_MAX_BER)}.`,
        refused > 0 && `${plural(refused, "produto fica por escolher", "produtos ficam por escolher")}: veja o motivo a vermelho em cada um.`,
      ]
        .filter(Boolean)
        .join(" ") || null,
    );
  };
  const pick = (key: string, on: boolean) => setPicked((p) => ({ ...p, [key]: on }));

  // O preço de hoje também aparece na Análise BER e no detalhe do produto.
  const refreshPrices = () =>
    Promise.all(["ber-pricing", "ber-analysis", "ber-product"].map((k) => queryClient.invalidateQueries({ queryKey: [k] })));

  async function apply() {
    setBusy(true);
    setNotice(null);
    const done: Record<string, PriceChangeResult> = {};
    let failure: string | null = null;
    try {
      for (let i = 0; i < selection.length; i += SEND_CHUNK) {
        const { results: part } = await postJson<{ results: PriceChangeResult[] }>("/api/products/ber-pricing", {
          changes: selection.slice(i, i + SEND_CHUNK).map(({ cell, view: v }) => ({
            storeId: cell.storeId,
            productId: cell.productId,
            price: v.price,
            expected: priceOf(cell),
          })),
        });
        for (const r of part) done[keyOf(r)] = r;
      }
    } catch (e) {
      failure = e instanceof Error ? e.message : "Não foi possível concluir.";
    }
    const list = Object.values(done);
    const ok = list.filter((r) => r.ok).length;
    // Sem resposta do servidor não se sabe se o preço mudou: o produto fica à vista com esse aviso.
    for (const { cell } of selection) {
      const { storeId: store, productId } = cell;
      done[keyOf(cell)] ??= { storeId: store, productId, ok: false, message: "Sem confirmação. Veja nas últimas alterações se o preço mudou." };
    }
    setResults(done);
    setNotice(
      [
        list.length > 0 && `${ok} de ${plural(selection.length, "preço alterado", "preços alterados")}.`,
        ok < list.length && "Veja o motivo em cada produto.",
        failure && `${failure} Confirme nas últimas alterações o que ficou feito.`,
      ]
        .filter(Boolean)
        .join(" "),
    );
    // Os que falharam continuam na lista, com o motivo.
    if (ok < selection.length) setText((t) => ({ ...t, mode: "todos" }));
    setPicked({});
    setTyped({});
    setVia({});
    setReviewing(false);
    setBusy(false);
    await refreshPrices();
  }

  async function revert(id: string) {
    setBusy(true);
    try {
      const r = await postJson<{ message: string }>("/api/products/ber-pricing/revert", { id });
      setNotice(r.message);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Não foi possível repor o preço.");
    }
    setBusy(false);
    await refreshPrices();
  }

  return (
    <div className={cn("space-y-4", selection.length > 0 && "pb-28")}>
      <Header storeId={storeId} storeName={data.storeName}>
        <button type="button" className={button} disabled={isFetching} onClick={() => void refetch()}>
          <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin motion-reduce:animate-none")} />
          {isFetching ? "A ler…" : "Ler de novo"}
        </button>
      </Header>

      <section className="space-y-4 rounded-lg border border-border bg-surface p-4">
        {!onlyProduct && (
          <div className="flex flex-wrap items-end gap-4">
            <div className="w-full sm:w-auto">
              <p className="mb-1 text-[13px] font-medium text-muted-foreground">Mostrar produtos por</p>
              <div className="grid grid-cols-4 overflow-hidden rounded-lg border border-border" role="group" aria-label="Mostrar produtos por">
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={text.mode === m.id}
                    onClick={() => changeRule({ mode: m.id })}
                    className={cn(
                      "min-h-10 px-3 text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground",
                      text.mode === m.id ? "bg-accent text-accent-foreground" : "hover:bg-muted",
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="text-[13px] font-medium text-muted-foreground">
              BER a partir de
              <input
                className={cn(input, "mt-1 block w-24 text-foreground")}
                inputMode="decimal"
                name="ber"
                autoComplete="off"
                value={text.ber}
                onChange={(e) => changeRule({ ber: e.target.value })}
              />
            </label>
            <label className="text-[13px] font-medium text-muted-foreground">
              Margem até (€)
              <input
                className={cn(input, "mt-1 block w-28 text-foreground")}
                inputMode="decimal"
                name="margem"
                autoComplete="off"
                value={text.margin}
                onChange={(e) => changeRule({ margin: e.target.value })}
              />
            </label>
          </div>
        )}

        {valid ? (
          <div className="space-y-1 text-sm">
            <p>
              <span className="font-semibold">{plural(highBer, "produto tem", "produtos têm")}</span> BER de {fmtRatio(rule.ber)} ou mais e{" "}
              <span className="font-semibold">{plural(lowMargin, "tem", "têm")}</span> margem de {formatCurrency(rule.marginEur)} ou menos, em{" "}
              {plural(rows.length, "vendido", "vendidos")} ({data.periodLabel.toLowerCase()}).
              {mode === "ambas" && " A tabela mostra os que estão em pelo menos um dos casos."}
              {noCost > 0 && ` ${plural(noCost, "não tem", "não têm")} custo na Shopify: ${noCost === 1 ? "aparece" : "aparecem"} só em «Todos».`}
            </p>
            {ruleRoas != null && (
              <p className="text-muted-foreground">
                Com BER {fmtRatio(rule.ber)}, os anúncios desta loja precisam de um ROAS de {fmtRatio(ruleRoas)} para não dar prejuízo.
                <HelpTip label="Porque não é igual ao BER" align="end">
                  A regra conta só o custo do produto e a taxa da UE. O ROAS mínimo conta também as taxas de pagamento e a comissão
                  da agência dos últimos 30 dias. Não conta descontos, Shopify, aplicações, reenvios nem chargebacks.
                </HelpTip>
              </p>
            )}
            {marginLocal != null && (
              <p className="text-muted-foreground">
                Nesta loja, {formatCurrency(rule.marginEur)} são {formatCurrency(marginLocal, data.currency)} (câmbio fixo da operação).
              </p>
            )}
          </div>
        ) : (
          <p role="alert" className="text-sm text-negative">
            Escreva um BER acima de 1 e até 10, e uma margem entre 0 e 500 €.
          </p>
        )}
      </section>

      {onlyProduct && (
        <p className="rounded-lg border border-border bg-surface px-3 text-sm">
          A mostrar um só produto.{" "}
          <Link
            href={`/produtos/ber/precos?store=${encodeURIComponent(storeId)}${periodKey ? `&${periodKey}` : ""}`}
            className="inline-flex min-h-10 items-center font-medium text-accent hover:underline"
          >
            Ver todos
          </Link>
        </p>
      )}

      {data.errors.map((e) => (
        <p key={e} className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">{e}</p>
      ))}
      {notice && <p role="status" className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">{notice}</p>}

      {((data.canEdit && valid && shown.length > 1) || unsold > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {data.canEdit && valid && shown.length > 1 && (
            <>
              <span className="text-muted-foreground">Subir todos os que estão à vista para</span>
              {priceChoices(rule).map((o) => (
                <button key={o.label} type="button" className={button} onClick={() => fillAll(o.label, o.rule.mode === "ber")}>
                  {o.label}
                </button>
              ))}
            </>
          )}
          {unsold > 0 && (
            <button
              type="button"
              className="inline-flex min-h-10 items-center rounded-lg px-2 font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent sm:ml-auto"
              onClick={() => setShowUnsold((x) => !x)}
            >
              {showUnsold ? "Ocultar" : "Mostrar"} {plural(unsold, "linha", "linhas")} sem vendas
            </button>
          )}
        </div>
      )}

      <div className="space-y-2 min-[1440px]:space-y-0 min-[1440px]:rounded-lg min-[1440px]:border min-[1440px]:border-border min-[1440px]:bg-surface">
        <div className={cn("hidden border-b border-border px-4 py-2 text-right text-xs font-medium text-muted-foreground", COLUMNS)}>
          <span className="text-left">Produto</span>
          <span>Vendidos</span>
          <span>Custo + UE</span>
          <span>Preço de hoje</span>
          <span>BER</span>
          <span>
            Margem
            <HelpTip label="Margem" align="end">
              Preço de hoje menos o custo e a taxa da UE inteira. É a margem da regra de preço: não desconta taxas de pagamento,
              anúncios nem agência, por isso é diferente da margem da Análise BER.
            </HelpTip>
          </span>
          <span>ROAS mín.</span>
          <span>
            Passar para
            <HelpTip label="Passar para" align="end">
              O preço mais baixo que chega a esse BER ou a essa margem, acertado para cima até acabar em 4,95 ou 9,95. Um clique
              preenche o preço novo; outro clique tira-o.
            </HelpTip>
          </span>
          <span>Preço novo</span>
        </div>
        {shown.length === 0 && (
          <p className="rounded-lg border border-border bg-surface px-5 py-8 text-center text-sm text-muted-foreground min-[1440px]:border-0">
            {rows.length === 0 ? "Sem vendas neste período." : "Nenhum produto vendido está nestes valores."}
          </p>
        )}
        {shown.map(({ row, view: v, others }) => (
          <div key={v.key} className="rounded-xl border border-border bg-surface [contain-intrinsic-size:auto_220px] [content-visibility:auto] min-[1440px]:rounded-none min-[1440px]:border-x-0 min-[1440px]:border-t-0 min-[1440px]:last:border-b-0 min-[1440px]:[contain-intrinsic-size:auto_80px]">
            <Cell cell={row} view={v} mode={mode} canEdit={data.canEdit} picked={Boolean(picked[v.key])} via={via[v.key]} result={results[v.key]} onPick={pick} onPrice={setPrice} />
            {others.map((c) => {
              const ov: View = view(c);
              return (
                <div key={ov.key} className="border-t border-border/60 bg-muted/40">
                  <Cell cell={c} view={ov} mode={mode} linked canEdit={data.canEdit} picked={Boolean(picked[ov.key])} via={via[ov.key]} result={results[ov.key]} onPick={pick} onPrice={setPrice} />
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        <p>
          BER = preço ÷ (preço − custo − taxa da UE).{" "}
          {data.euFee > 0
            ? `No BER, na margem e nos preços sugeridos contam-se ${formatCurrency(data.euFee, data.currency)} de taxa da UE inteiros em cada artigo, porque a encomenda pode levar só um. O ROAS mínimo usa a taxa repartida pelos artigos de cada encomenda, que é a que foi mesmo cobrada.`
            : "Esta loja não paga a taxa da UE."}
        </p>
        <p>Preços e custos lidos na Shopify às {new Date(data.readAt).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" })}. O mesmo produto noutra loja aparece por baixo quando tem o mesmo código JEL e vendeu neste período; sem vendas, fica escondido.</p>
        {data.truncated > 0 && <p>Mostra os 150 produtos mais vendidos. {plural(data.truncated, "ficou", "ficaram")} de fora.</p>}
        {data.gone > 0 && <p>{plural(data.gone, "produto vendido já não existe", "produtos vendidos já não existem")} na loja.</p>}
      </div>

      {data.changes.length > 0 && (
        <details className="rounded-lg border border-border bg-surface p-4">
          <summary className="cursor-pointer text-sm font-medium">Últimas alterações de preço ({data.changes.length})</summary>
          <ul className="mt-3 divide-y divide-border text-sm">
            {data.changes.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="font-medium">{h.storeName}</span> · {h.title}
                  <span className="block text-xs tabular-nums text-muted-foreground">
                    {formatCurrency(h.from, h.currency)} para {formatCurrency(h.to, h.currency)} ·{" "}
                    {new Date(h.at).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" })}
                  </span>
                </span>
                {h.reverted ? (
                  <span className="text-xs text-muted-foreground">Reposto</span>
                ) : (
                  data.canEdit && (
                    <button type="button" className={button} disabled={busy} onClick={() => void revert(h.id)}>
                      Repor preço anterior
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {selection.length > 0 && !reviewing && (
        <div className="fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 mx-auto flex w-[min(94vw,640px)] items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3 shadow-sm lg:bottom-4">
          <span className="text-sm font-medium">{plural(selection.length, "preço escolhido", "preços escolhidos")}</span>
          <span className="flex gap-2">
            <button type="button" className={button} onClick={() => { setPicked({}); setTyped({}); setVia({}); }}>Limpar</button>
            <button type="button" className={primary} onClick={() => setReviewing(true)}>Rever</button>
          </span>
        </div>
      )}

      {reviewing && (
        <ReviewDialog busy={busy} onClose={() => setReviewing(false)}>
          <div className="flex max-h-[85dvh] flex-col p-4">
            <h2 id="rever-precos" className="text-lg font-semibold">
              Alterar {plural(selection.length, "preço", "preços")} na loja?
            </h2>
            <ul className="mt-3 min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain text-sm">
              {selection.map(({ cell, view: v }) => {
                const money = (n: number) => formatCurrency(n, cell.currency);
                const cheapest = cell.points.find((p) => p.price === priceOf(cell));
                return (
                  <li key={v.key} className="py-2">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate"><span className="font-medium">{cell.storeName}</span> · {cell.title}</span>
                      <span className="shrink-0 font-medium tabular-nums">{money(priceOf(cell))} → {money(v.price!)}</span>
                    </span>
                    <span className="block text-xs tabular-nums text-muted-foreground">
                      BER {fmtRatio(v.check?.ber ?? null)} → {fmtRatio(v.after?.ber ?? null)} · margem {v.check ? money(v.check.margin) : "—"} →{" "}
                      {v.after ? money(v.after.margin) : "—"}
                      {cheapest?.compareAt != null && ` · riscado fica em ${money(cheapest.compareAt)}`}
                    </span>
                    {new Set(cell.points.map((p) => p.price)).size > 1 && (
                      <span className="block text-xs text-warning">As variantes têm preços diferentes: todas mudam e mantêm a diferença entre si.</span>
                    )}
                    {v.price! < priceOf(cell) && <span className="block text-xs text-warning">Este preço é mais baixo do que o de hoje.</span>}
                    {v.after && !v.after.okBer && <span className="block text-xs text-warning">O BER fica acima de {fmtRatio(goal.ber)}.</span>}
                    {v.after && !v.after.okMargin && (
                      <span className="block text-xs text-warning">A margem fica abaixo de {money(eurToStore(goal.marginEur, cell.currency))}.</span>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">
              O preço muda logo na loja e o preço riscado fica igual. O anterior fica guardado e pode repô-lo em «Últimas alterações de preço».
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => setReviewing(false)}>Voltar</button>
              <button type="button" className={primary} disabled={busy} onClick={() => void apply()}>
                {busy ? "A alterar…" : "Alterar na loja"}
              </button>
            </div>
          </div>
        </ReviewDialog>
      )}
    </div>
  );
}

/** Janela nativa: prende o foco, fecha com Escape e devolve o foco ao botão. Durante o envio não fecha. */
function ReviewDialog({ busy, onClose, children }: { busy: boolean; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    box.current?.showModal();
  }, []);
  return (
    <dialog
      ref={box}
      aria-labelledby="rever-precos"
      onCancel={(e) => busy && e.preventDefault()}
      onClose={onClose}
      className="m-auto w-[min(100vw-1.5rem,36rem)] rounded-lg border border-border bg-surface p-0 text-foreground backdrop:bg-black/50"
    >
      {children}
    </dialog>
  );
}

function Header({ storeId, storeName, children }: { storeId: string; storeName: string | null; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <Link
          href={`/produtos/ber?store=${encodeURIComponent(storeId)}`}
          className="mb-1 inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Análise BER
        </Link>
        <h1 className="text-balance text-2xl font-semibold tracking-tight">
          Preços pela regra{storeName && <> · <Sensitive as="span">{storeName}</Sensitive></>}
        </h1>
      </div>
      {children}
    </div>
  );
}

type CellProps = {
  cell: PricingCell;
  view: {
    key: string;
    check: PriceCheck | null;
    options: PriceOption[];
    price: number | null;
    text: string;
    after: PriceCheck | null;
    problem: string | null;
  };
  mode: Show;
  linked?: boolean;
  canEdit: boolean;
  picked: boolean;
  via?: string;
  result?: PriceChangeResult;
  onPick: (key: string, on: boolean) => void;
  onPrice: (key: string, value: string, label?: string) => void;
};

function Stat({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("block min-w-0 min-[1440px]:text-right", className)}>
      <span className="block text-xs text-muted-foreground min-[1440px]:hidden">{label}</span>
      <Sensitive className="text-sm font-medium tabular-nums">{children}</Sensitive>
    </span>
  );
}

function Cell({ cell: c, view: v, mode, linked, canEdit, picked, via, result, onPick, onPrice }: CellProps) {
  const money = (n: number) => formatCurrency(n, c.currency);
  const costs = c.points.map((p) => p.cost).filter((n): n is number => Boolean(n));
  const cost = costs.length ? Math.max(...costs) : null;
  const max = Math.max(...c.points.map((p) => p.price));
  const bad = (yes?: boolean) => (yes ? "text-negative" : undefined);
  const { check } = v;
  // Dois botões podem dar o mesmo preço: marca-se o que foi usado ou, num preço escrito, o primeiro.
  const same = v.options.filter((o) => !o.ok && o.price === v.price);
  const marked = same.find((o) => o.label === via) ?? same[0];
  return (
    <div className={cn("p-4 min-[1440px]:py-3", COLUMNS)}>
      <div className="flex min-w-0 items-start gap-3">
        {c.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`${c.imageUrl}${c.imageUrl.includes("?") ? "&" : "?"}width=96`} alt="" width={40} height={48} loading="lazy" className="h-12 w-10 shrink-0 rounded object-cover" />
        ) : (
          <span className="flex h-12 w-10 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground" title="Sem imagem na Shopify">
            <ImageOff className="h-4 w-4" aria-label="Sem imagem na Shopify" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          {linked && <span className="block text-xs font-medium text-muted-foreground">Também em {c.storeName}</span>}
          <a href={c.adminUrl} target="_blank" rel="noreferrer" title={c.title} className="flex items-center gap-1 rounded text-sm font-medium hover:underline focus-visible:outline-2 focus-visible:outline-accent">
            <Sensitive className="line-clamp-2">{c.title}</Sensitive>
            <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
          </a>
          <span className="block text-xs text-muted-foreground">
            {cost == null && <span className="text-warning">Sem custo na Shopify</span>}
            {!c.active && `${cost == null ? " · " : ""}produto inativo`}
          </span>
          {cost != null && c.variantsWithoutCost > 0 && (
            <span className="block text-xs text-warning">Falta o custo de {plural(c.variantsWithoutCost, "variante", "variantes")}</span>
          )}
          {c.topIn.length > 0 && (
            <span className="block text-xs text-muted-foreground">
              Nos 3 primeiros de {c.topIn.slice(0, 2).join(" e ")}: pode ficar com BER até {fmtRatio(TOP3_MAX_BER)}
            </span>
          )}
          {result && <span className={cn("block text-xs", result.ok ? "text-positive" : "text-negative")}>{result.message}</span>}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-x-2 gap-y-3 min-[1440px]:contents">
        <Stat label="Vendidos">{c.units}</Stat>
        <Stat label="Custo + UE">{cost != null ? money(cost + c.euFee) : "—"}</Stat>
        <Stat label="Preço de hoje">
          {money(Math.min(...c.points.map((p) => p.price)))}
          {max > Math.min(...c.points.map((p) => p.price)) && (
            <span className="block text-xs font-normal text-muted-foreground">até {money(max)}</span>
          )}
        </Stat>
        <Stat label="BER" className={bad(mode !== "margem" && check?.highBer && !cheapOnPurpose(c, check))}>{check ? (check.ber != null ? fmtRatio(check.ber) : "sem margem") : "—"}</Stat>
        <Stat label="Margem" className={bad(mode !== "ber" && check?.lowMargin)}>{check ? money(check.margin) : "—"}</Stat>
        <Stat label="ROAS mínimo">{fmtRatio(check?.roas ?? null)}</Stat>
        <div className="col-span-3 flex flex-wrap gap-1.5 min-[1440px]:col-span-1 min-[1440px]:flex-col">
          {canEdit &&
            v.options.map((o) => {
              const chosen = o === marked;
              return (
                <button
                  key={o.label}
                  type="button"
                  aria-pressed={chosen}
                  aria-label={`Passar ${c.title} em ${c.storeName} para ${o.label}: ${o.ok ? "já cumpre" : money(o.price)}`}
                  disabled={o.ok}
                  onClick={() => onPrice(v.key, chosen ? "" : toText(o.price), chosen ? "" : o.label)}
                  className={cn(
                    "flex min-h-10 flex-1 items-center justify-between gap-2 rounded-lg border border-border px-2 text-xs tabular-nums focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 min-[1440px]:min-h-8 min-[1440px]:flex-none",
                    chosen ? "bg-accent text-accent-foreground" : "bg-surface hover:bg-muted",
                  )}
                >
                  <span className="whitespace-nowrap">{o.label}</span>
                  {o.ok ? (
                    <span className="whitespace-nowrap">já cumpre</span>
                  ) : (
                    <Sensitive as="span" className="whitespace-nowrap font-semibold">{money(o.price)}</Sensitive>
                  )}
                </button>
              );
            })}
        </div>

        <div className="col-span-3 min-[1440px]:col-span-1 min-[1440px]:text-right">
          {canEdit && cost != null ? (
            <>
              <span className="flex items-center gap-2 min-[1440px]:justify-end">
                <input
                  type="checkbox"
                  className="h-5 w-5 shrink-0"
                  aria-label={`Alterar o preço de ${c.title} em ${c.storeName}`}
                  checked={picked && Boolean(v.after) && !v.problem}
                  disabled={!v.after || Boolean(v.problem)}
                  onChange={(e) => onPick(v.key, e.target.checked)}
                />
                <input
                  className={cn(input, "w-36 text-right")}
                  inputMode="decimal"
                  name="preco-novo"
                  autoComplete="off"
                  aria-label={`Preço novo de ${c.title} em ${c.storeName}`}
                  placeholder="Escrever…"
                  value={v.text}
                  onChange={(e) => onPrice(v.key, e.target.value)}
                />
              </span>
              {v.problem ? (
                <span className="mt-1 block text-xs text-negative">{v.problem}</span>
              ) : (
                v.after && (
                  <Sensitive className="mt-1 block text-xs tabular-nums text-muted-foreground">
                    <span className={v.after.okBer ? "text-positive" : "text-negative"}>BER {fmtRatio(v.after.ber)}</span> ·{" "}
                    <span className={v.after.okMargin ? "text-positive" : "text-negative"}>{money(v.after.margin)}</span> ·{" "}
                    <span className="whitespace-nowrap">ROAS {fmtRatio(v.after.roas)}</span>
                  </Sensitive>
                )
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
