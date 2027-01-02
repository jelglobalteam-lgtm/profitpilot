"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ExternalLink, Loader2, Radar, X } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { Country } from "@/components/country-flag";
import { FILTER_KEYS, LINK_KIND_LABEL, METHOD_KEYS, RADAR_FILTERS, RADAR_METHODS, STRONG_COPIES, isFoundByAi, type LinkKind } from "@/lib/radar/core";
import { REJECT_REASONS, youngerThan, type ApproveMode } from "@/lib/radar/decision-core";
import type { ApprovedView } from "@/lib/radar/approved";
import type { RadarView, SuggestionView } from "@/lib/radar/suggestions";
import type { CompetitorStoreView } from "@/lib/competitor-stores-types";
import type { ResearchKeywordView } from "@/lib/research-keywords";
import { cn } from "@/lib/utils";
import { importApprovedAction } from "../operacao/montagem/flow-actions";
import { fitUnder1MB } from "../operacao/montagem/shared";
import { approveSuggestionAction, keepSuggestionAction, rejectSuggestionAction, reuseImageAction, saveIgnoredAction, saveRadarSettingsAction, setStoreLinkAction } from "./radar-actions";
import { RadarFilters } from "./radar-filters";
import { TagList } from "./tag-list";

const input = "w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent";
const primary = "inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-50";
const secondary = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
const num = (n: number) => n.toLocaleString("pt-PT", { maximumFractionDigits: 0 });
const CHECK: Record<string, string> = { por_conferir: "Ainda não conferida", passa: "Conferida", rever: "Conferência: é preciso rever" };
const RUN_STATUS: Record<string, string> = { a_correr: "A pesquisar…", feita: "Pesquisa feita", incompleta: "Pesquisa incompleta", falhou: "A pesquisa falhou" };

function ErrorLine({ text }: { text: string }) {
  return text ? <p role="alert" className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{text}</p> : null;
}

function SearchNow({ view, keywords, competitors }: { view: RadarView; keywords: ResearchKeywordView[]; competitors: CompetitorStoreView[] }) {
  const router = useRouter();
  const [scope, setScope] = useState("tudo|");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = view.lastRun;
  const running = Boolean(run?.running);

  // Enquanto corre, vai ver se já acabou.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [running, router]);

  async function start() {
    setBusy(true);
    setError("");
    const [kind, value] = scope.split("|");
    const label = kind === "palavra" ? keywords.find((k) => k.id === value)?.text : kind === "concorrente" ? competitors.find((c) => c.id === value)?.name : kind === "metodo" ? METHOD_KEYS.filter((m) => m === value).map((m) => RADAR_METHODS[m].label)[0] : value;
    try {
      const r = await fetch("/api/radar/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, value, label: (label ?? "").slice(0, 120) }) });
      if (!r.ok) setError(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "Não foi possível começar.");
    } catch {
      setError("Sem ligação. Tente outra vez.");
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex-1 text-xs font-medium text-muted-foreground">
          O que pesquisar
          <select className={cn(input, "mt-1")} value={scope} onChange={(e) => setScope(e.target.value)} disabled={running}>
            <option value="tudo|">Tudo</option>
            <optgroup label="Só um país">{view.settings.countries.map((c) => <option key={c} value={`pais|${c}`}>{c}</option>)}</optgroup>
            <optgroup label="Só um método">{METHOD_KEYS.map((m) => <option key={m} value={`metodo|${m}`}>{RADAR_METHODS[m].label}</option>)}</optgroup>
            <optgroup label="Só um concorrente">{competitors.filter((c) => c.facebookPageId).map((c) => <option key={c.id} value={`concorrente|${c.id}`}>{c.name || c.competitorLink}</option>)}</optgroup>
            <optgroup label="Só uma palavra">{keywords.map((k) => <option key={k.id} value={`palavra|${k.id}`}>{k.text}</option>)}</optgroup>
          </select>
        </label>
        <button type="button" className={primary} onClick={start} disabled={!view.canApprove || !view.ready || running || busy}>
          {running || busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Radar className="h-4 w-4" />}
          {running ? "A pesquisar…" : "Pesquisar agora"}
        </button>
      </div>
      {!view.ready && <p className="text-sm text-muted-foreground">Falta ligar a chave da Meta na Vercel (META_AD_LIBRARY_TOKEN).</p>}
      {view.ready && !view.autoMaterial && <p className="text-sm text-muted-foreground">Sem a chave do ScrapeCreators na Vercel (SCRAPECREATORS_API_KEY), a imagem e a ligação da loja juntam-se à mão.</p>}
      {!view.canApprove && <p className="text-sm text-muted-foreground">Só consulta: precisa da permissão «Aprovar coleções».</p>}
      {view.warning && <p className="text-sm font-medium text-warning">{view.warning}</p>}
      <ErrorLine text={error} />
      {run && (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {RUN_STATUS[run.status] ?? run.status}
          {run.label && ` (${run.label})`} · {new Date(run.at).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} ·{" "}
          {run.trigger === "botao" ? `pedida por ${run.by || "alguém"}` : "no horário"}
          {!run.running && ` · ${run.found} ${run.found === 1 ? "sugestão nova" : "sugestões novas"} em ${run.searched} de ${run.targets} procuras`}
          {run.error && `. ${run.error}`}
        </p>
      )}
      {run && !run.running && run.leftOutTotal > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">{run.leftOutTotal} {run.leftOutTotal === 1 ? "anúncio ficou de fora: não parece" : "anúncios ficaram de fora: não parecem"} roupa</summary>
          <p className="mt-2 text-xs text-muted-foreground">Se algum for de roupa, abra-o na Meta.{run.leftOutTotal > run.leftOut.length && ` Estes são os ${run.leftOut.length} com mais gasto.`}</p>
          <ul className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {run.leftOut.map((x) => (
              <li key={x.url} className="flex justify-between gap-2">
                <a href={x.url} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate underline-offset-2 hover:underline">{x.name || "Sem nome"}</a>
                <span className="shrink-0 tabular-nums text-muted-foreground">{num(x.spendEur)} €</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const APPROVE_HELP: Record<ApproveMode, string> = {
  refazer: "A coleção fica na Montagem com a imagem como referência. Os criativos novos pedem-se lá. Nada vai para a loja nem para a agência agora.",
  tal_como_esta: "A coleção fica na Montagem com esta imagem já escolhida como criativo. Nada vai para a loja nem para a agência agora.",
};

/** Porque é que está na lista: cada regra ligada agora e o valor desta sugestão. */
function Rules({ s }: { s: SuggestionView }) {
  if (!s.rules.length) return null;
  const failed = s.rules.filter((r) => !r.ok).length;
  return (
    <div className="rounded-lg border border-border bg-background p-3 text-sm">
      <p className="text-xs font-medium text-muted-foreground">{failed ? `Não cumpre ${failed} ${failed === 1 ? "regra" : "regras"} de agora` : "Cumpre as regras de agora"}</p>
      <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
        {s.rules.map((r) => (
          <li key={r.key} className="flex items-start gap-1.5">
            {r.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-label="Cumpre" /> : <X className="mt-0.5 h-4 w-4 shrink-0 text-negative" aria-label="Não cumpre" />}
            <span className="tabular-nums">{r.label}: {r.value} <span className="text-muted-foreground">({r.rule})</span></span>
          </li>
        ))}
      </ul>
      {failed > 0 && <p className="mt-2 text-xs text-muted-foreground">Foi encontrada com outros filtros, ou os números mudaram. Hoje não entrava na lista.</p>}
    </div>
  );
}

/** As regras que decidem o que entra na lista, em palavras. */
function RulesSummary({ view }: { view: RadarView }) {
  const { filters, onlyClothes, limit, ignored, cpmEur } = view.settings;
  const mine = FILTER_KEYS.filter((k) => filters[k] && RADAR_FILTERS[k].where === "anuncios");
  return (
    <details className="rounded-lg border border-border bg-surface p-4">
      <summary className="cursor-pointer text-sm font-medium">Como é que uma sugestão entra nesta lista</summary>
      <div className="mt-3 space-y-2 text-sm">
        <p>Um anúncio da Meta tem de cumprir todas estas regras:</p>
        <ul className="list-disc space-y-1 pl-5">
          {mine.map((k) => <li key={k} className="tabular-nums">{RADAR_FILTERS[k].label}: {num(filters[k]!)} {RADAR_FILTERS[k].unit}</li>)}
          {onlyClothes && <li>Parecer roupa, calçado, malas ou lenços</li>}
          {ignored.length > 0 && <li>Não ser de uma das {ignored.length} lojas ou marcas a ignorar</li>}
          <li>Não ter sido já sugerido, mesmo que tenha sido rejeitado</li>
        </ul>
        <p>Dos que passam, entram no máximo {limit} por pesquisa, a começar pelos que têm maior gasto estimado.</p>
        <p className="text-muted-foreground">O gasto é o alcance na UE a {cpmEur.toLocaleString("pt-PT")} € por mil pessoas. As cópias e os países são só informação, a menos que se junte um filtro. Não sabemos as vendas nem o lucro da outra loja.</p>
      </div>
    </details>
  );
}

/** Já aprovada: os mesmos botões, para quando for altura de fazer os criativos ou de importar. */
function Approved({ a }: { a: ApprovedView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  // A importação corre no servidor: o cartão atualiza-se sozinho até se ver o que ela fez.
  const [startedFrom, setStartedFrom] = useState<string | null>(null);
  const importing = a.running || startedFrom === a.state;
  useEffect(() => {
    if (!importing) return;
    const every = setInterval(() => router.refresh(), 5_000);
    const stop = setTimeout(() => setStartedFrom(null), 120_000);
    return () => { clearInterval(every); clearTimeout(stop); };
  }, [importing, router]);
  const href = `/operacao/montagem/${a.buildId}`;
  const act = (work: () => Promise<{ ok?: boolean; error?: string }>, open: boolean) =>
    start(async () => {
      const r = await work();
      setError(r.error ?? "");
      if (!r.error && open) router.push(href);
      else router.refresh();
    });
  return (
    <li className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex gap-3">
        {a.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={a.imageUrl} alt="Imagem do anúncio" loading="lazy" className="h-20 w-20 shrink-0 rounded-lg border border-border object-cover" />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="font-medium">{a.title}</h3>
          <p className="text-sm text-muted-foreground">
            {[a.pageName, a.domain].filter(Boolean).join(" · ")}
            {a.country && <>{(a.pageName || a.domain) && " · "}<Country code={a.country} /></>}
          </p>
          <p className="text-sm">{a.build && <>{a.build} · </>}{importing ? "A criar os rascunhos…" : a.state}</p>
          <p className="text-xs text-muted-foreground">
            Aprovada{a.at && ` a ${new Date(a.at).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" })}`}{a.by && ` por ${a.by}`}
            {a.hasReference && " · imagem como referência"}{a.hasCreative && " · imagem como criativo"}
          </p>
        </div>
      </div>
      {a.buildId && (
        <div className="flex flex-wrap gap-2">
          {a.canAct && (
            <>
              <button type="button" className={primary} disabled={pending || Boolean(a.creativesProblem)} onClick={() => act(() => reuseImageAction(a.id, "refazer", false), true)}>Refazer os criativos</button>
              <button type="button" className={secondary} disabled={pending || Boolean(a.creativesProblem) || a.hasCreative} onClick={() => { if (window.confirm("A imagem é de outra marca. Usar tal como está?")) act(() => reuseImageAction(a.id, "tal_como_esta", true), false); }}>{a.hasCreative ? "Já está nos criativos" : "Usar tal como está"}</button>
              <button type="button" className={secondary} disabled={pending || importing || Boolean(a.importProblem)} onClick={() => { if (window.confirm("Criar os produtos desta coleção na loja, em rascunho?\n\nEntram todas as peças da ligação, ou só as que já escolheu na Montagem. Onde não houver fotografias do fornecedor, ficam as da loja de origem. Ninguém os vê até ao sim final.")) act(async () => { const r = await importApprovedAction(a.id); if (!r.error) setStartedFrom(a.state); return r; }, false); }}>{importing ? "A importar…" : pending ? "Um momento…" : "Importar a coleção"}</button>
            </>
          )}
          <Link href={href} className={secondary}>Abrir na Montagem</Link>
          {a.canAct && a.canCopy && <Link href={`${href}/pormenores`} className="self-center px-1 text-sm text-muted-foreground hover:text-foreground hover:underline">Copiar pormenores da página</Link>}
        </div>
      )}
      {a.canAct && a.importProblem && a.importProblem !== a.creativesProblem && <p className="text-xs text-muted-foreground">Importar: {a.importProblem}</p>}
      {a.canAct && a.creativesProblem && <p className="text-xs text-muted-foreground">{a.creativesProblem}</p>}
      <ErrorLine text={error} />
    </li>
  );
}

const AGES = [14, 30, 40, 60, 90];

function Card({ s, view }: { s: SuggestionView; view: RadarView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [link, setLink] = useState(s.storeLink);
  // A ligação pode chegar sozinha com o cartão já aberto: sem isto, sair do campo gravava-o vazio por cima.
  const [savedLink, setSavedLink] = useState(s.storeLink);
  if (savedLink !== s.storeLink) {
    setSavedLink(s.storeLink);
    setLink(s.storeLink);
  }
  const [store, setStore] = useState(s.storeId || view.stores[0]?.id || "");
  const [uploading, setUploading] = useState(false);
  const [step, setStep] = useState<"" | ApproveMode | "rejeitar">("");
  const [sure, setSure] = useState(false);
  const builds = view.builds.filter((b) => b.storeId === (s.hasImage ? s.storeId : store));
  const [build, setBuild] = useState("");
  const [tag, setTag] = useState("");
  const [title, setTitle] = useState(s.title.includes("{{") ? "" : s.title.slice(0, 120));
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");

  const act = (work: () => Promise<{ ok?: boolean; error?: string }>) =>
    start(async () => {
      setError("");
      const r = await work();
      if (r.error) setError(r.error);
      else router.refresh();
    });

  async function upload(file: File) {
    setUploading(true);
    setError("");
    try {
      const small = await fitUnder1MB(file, file.name);
      const form = new FormData();
      form.set("file", small);
      form.set("storeId", store);
      const r = await fetch(`/api/radar/suggestions/${s.id}/image`, { method: "POST", body: form });
      if (!r.ok) setError(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "A imagem não foi guardada.");
      else router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "A imagem não foi guardada.");
    }
    setUploading(false);
  }

  const complete = (s.hasImage || (s.autoImage && Boolean(store))) && Boolean(s.storeLink);
  return (
    <li className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-medium">{s.title && !s.title.includes("{{") ? s.title : s.pageName || "Sem título"}</h3>
          <p className="text-sm text-muted-foreground">
            {[s.pageName, s.domain].filter(Boolean).join(" · ")}
            {s.country && <>{(s.pageName || s.domain) && " · "}<Country code={s.country} /></>}
          </p>
        </div>
        {s.adUrl && (
          <a href={s.adUrl} target="_blank" rel="noopener noreferrer" className={secondary}>
            Ver na Meta <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
      <TagList tags={s.tags} />
      {(s.method || s.countries.length > 1 || s.visits != null) && (
        <p className="text-xs text-muted-foreground">
          {[s.method, s.visits != null && `${num(s.visits)} visitas por mês`].filter(Boolean).join(" · ")}
          {s.countries.length > 1 && (
            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">Visto em {s.countries.length} países: {s.countries.map((c) => <Country key={c} code={c} />)}</span>
          )}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        {[
          ["Gasto estimado", s.spendEur == null ? "—" : `${num(s.spendEur)} €`],
          ["Alcance por dia", s.perDay ? num(s.perDay) : "—"],
          ["Dias ativo", s.days ? num(s.days) : "—"],
          ["Cópias do anúncio", s.versions >= STRONG_COPIES ? `${num(s.versions)} · sinal forte` : num(s.versions)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-muted-foreground">{k}</dt>
            <dd className="font-medium tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <Rules s={s} />
      {s.body && <p className="line-clamp-2 text-sm text-muted-foreground">{s.body}</p>}
      <p className={cn("text-xs", s.check.status === "rever" ? "font-medium text-warning" : "text-muted-foreground")}>
        {CHECK[s.check.status] ?? s.check.status}
        {s.check.note && `: ${s.check.note}`}
      </p>

      {view.canApprove && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-muted-foreground">
                Loja nossa
                <select className={cn(input, "mt-1")} value={store} onChange={(e) => { setStore(e.target.value); setBuild(""); }} disabled={s.hasImage}>
                  {view.stores.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-muted-foreground">
                {s.autoImage ? "Trocar a imagem do anúncio" : "Imagem do anúncio"}
                <input type="file" accept="image/*" className="mt-1 block w-full text-sm" disabled={uploading || !store} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
              </label>
              {uploading && <p className="text-sm text-muted-foreground">A guardar a imagem…</p>}
              {s.imageWarning && <p className="text-xs text-warning">{s.imageWarning}</p>}
            </div>
            <div className="space-y-2">
              <label className="block text-xs font-medium text-muted-foreground">
                Ligação da loja {s.kind && `(${LINK_KIND_LABEL[s.kind as LinkKind]})`}
                <input className={cn(input, "mt-1")} type="url" value={link} placeholder="https://…/products/…" onChange={(e) => setLink(e.target.value)} onBlur={() => { if (link.trim() !== s.storeLink) act(() => setStoreLinkAction(s.id, link)); }} />
              </label>
              {s.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={s.imageUrl} alt="Imagem do anúncio" loading="lazy" decoding="async" className="h-32 w-32 rounded-lg border border-border object-cover" />
              )}
              {s.autoImage && <p className="text-xs text-muted-foreground">Imagem tirada do anúncio. Vai para a loja escolhida quando aprovar.</p>}
              {s.autoLink && <p className="text-xs text-muted-foreground">Ligação tirada do anúncio. Confirme que abre a peça certa.</p>}
              {!complete && s.autoNote && <p className="text-xs text-warning">{s.autoNote}</p>}
              {s.hasImage && !s.imageUrl && <p className="text-xs text-muted-foreground">Imagem guardada.</p>}
            </div>
          </div>

          {!step && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primary} disabled={!complete || pending} onClick={() => setStep("refazer")}>Aprovar e refazer os criativos</button>
              <button type="button" className={secondary} disabled={!complete || pending} onClick={() => setStep("tal_como_esta")}>Aprovar tal como está</button>
              <button type="button" className={secondary} disabled={pending} onClick={() => act(() => keepSuggestionAction(s.id, !s.saved))}>{s.saved ? "Voltar a pôr à espera" : "Guardar para depois"}</button>
              <button type="button" className={secondary} disabled={pending} onClick={() => setStep("rejeitar")}>Rejeitar</button>
              {!complete && <p className="w-full text-xs text-muted-foreground">Para aprovar, junte a imagem e a ligação da loja.</p>}
            </div>
          )}

          {(step === "refazer" || step === "tal_como_esta") && (
            <div className="space-y-3 rounded-lg border border-border bg-background p-3">
              <label className="block text-xs font-medium text-muted-foreground">
                Coleção
                <select className={cn(input, "mt-1")} value={build} onChange={(e) => setBuild(e.target.value)}>
                  <option value="">Criar uma nova</option>
                  {builds.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
              </label>
              {!build && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="text-xs font-medium text-muted-foreground">Etiqueta<input className={cn(input, "mt-1")} value={tag} placeholder="AC040" onChange={(e) => setTag(e.target.value)} /></label>
                  <label className="text-xs font-medium text-muted-foreground">Nome<input className={cn(input, "mt-1")} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
                </div>
              )}
              <p className="text-sm text-muted-foreground">{APPROVE_HELP[step]}</p>
              {step === "tal_como_esta" && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={sure} onChange={(e) => setSure(e.target.checked)} />
                  Sei que a imagem é de outra marca e quero usá-la tal como está.
                </label>
              )}
              <div className="flex gap-2">
                <button type="button" className={primary} disabled={pending || (!build && (!tag.trim() || !title.trim())) || (step === "tal_como_esta" && !sure)} onClick={() => act(() => approveSuggestionAction({ id: s.id, mode: step, confirmed: sure, storeId: store, to: build ? { buildId: build } : { tag, title } }))}>
                  {pending ? "A aprovar…" : "Aprovar"}
                </button>
                <button type="button" className={secondary} disabled={pending} onClick={() => setStep("")}>Cancelar</button>
              </div>
            </div>
          )}

          {step === "rejeitar" && (
            <div className="space-y-3 rounded-lg border border-border bg-background p-3">
              <label className="block text-xs font-medium text-muted-foreground">
                Motivo
                <select className={cn(input, "mt-1")} value={reason} onChange={(e) => setReason(e.target.value)}>
                  <option value="">Escolher…</option>
                  {Object.entries(REJECT_REASONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <p className="text-sm text-muted-foreground">Sai da lista e não volta a ser sugerida. Para decidir noutra altura, use «Guardar para depois».</p>
              <input aria-label="Nota" className={input} value={note} placeholder={reason === "outro" ? "Escreva o motivo" : "Nota (opcional)"} onChange={(e) => setNote(e.target.value)} />
              <div className="flex gap-2">
                <button type="button" className={primary} disabled={pending || !reason || (reason === "outro" && !note.trim())} onClick={() => act(() => rejectSuggestionAction(s.id, reason, note))}>{pending ? "A rejeitar…" : "Rejeitar"}</button>
                <button type="button" className={secondary} disabled={pending} onClick={() => setStep("")}>Cancelar</button>
              </div>
            </div>
          )}
        </>
      )}
      <ErrorLine text={error} />
    </li>
  );
}

function Settings({ view }: { view: RadarView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [ignored, setIgnored] = useState(view.settings.ignored.join("\n"));
  const [enabled, setEnabled] = useState(view.settings.enabled);
  const [countries, setCountries] = useState(view.settings.countries.join(", "));
  const [cpm, setCpm] = useState(String(view.settings.cpmEur));
  const save = (work: () => Promise<{ ok?: boolean; error?: string }>) =>
    start(async () => {
      const r = await work();
      setError(r.error ?? "");
      setMessage(r.error ? "" : "Guardado.");
      router.refresh();
    });
  return (
    <details className="rounded-lg border border-border bg-surface p-4">
      <summary className="cursor-pointer text-sm font-medium">Definições do radar</summary>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <label className="block text-xs font-medium text-muted-foreground">
            Ignorar (um nome ou domínio por linha)
            <textarea className={cn(input, "mt-1 min-h-32")} value={ignored} onChange={(e) => setIgnored(e.target.value)} />
          </label>
          <button type="button" className={secondary} disabled={pending} onClick={() => save(() => saveIgnoredAction(ignored))}>Guardar lista</button>
        </div>
        {view.isOwner && (
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />Pesquisar às segundas e quintas</label>
            <label className="block text-xs font-medium text-muted-foreground">Países<input className={cn(input, "mt-1")} value={countries} onChange={(e) => setCountries(e.target.value)} /></label>
            <label className="block text-xs font-medium text-muted-foreground">Custo por mil pessoas (€)<input className={cn(input, "mt-1")} inputMode="decimal" value={cpm} onChange={(e) => setCpm(e.target.value)} /></label>
            <button type="button" className={secondary} disabled={pending} onClick={() => save(() => saveRadarSettingsAction({ enabled, countries, cpmEur: Number(cpm.replace(",", ".")) }))}>Guardar definições</button>
          </div>
        )}
      </div>
      {message && <p className="mt-3 text-sm text-positive">{message}</p>}
      <div className="mt-3"><ErrorLine text={error} /></div>
    </details>
  );
}

export function RadarPanel({ view, keywords, competitors, onlyAi }: { view: RadarView; keywords: ResearchKeywordView[]; competitors: CompetitorStoreView[]; onlyAi: boolean }) {
  const [list, setList] = useState<"suggestions" | "saved" | "approved">("suggestions");
  const [age, setAge] = useState(0);
  const shown = list === "saved" ? view.saved : view.suggestions;
  const all = onlyAi ? shown.filter((s) => isFoundByAi(s.tags)) : shown;
  const approved = onlyAi ? view.approved.filter((a) => isFoundByAi(a.tags)) : view.approved;
  const rows = youngerThan(all, age);
  return (
    <div className="space-y-4">
      <SearchNow view={view} keywords={keywords} competitors={competitors} />
      {view.canApprove && <RadarFilters view={view} />}
      {view.canApprove && <Settings view={view} />}
      <RulesSummary view={view} />
      <div className="flex flex-wrap items-center gap-2">
        {([["suggestions", "À espera"], ["saved", "Guardadas para depois"], ["approved", "Aprovadas"]] as const).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={list === k} className={cn(secondary, list === k && "border-accent bg-accent/10 text-accent")} onClick={() => setList(k)}>{label} ({view[k].length})</button>
        ))}
        {list !== "approved" && <label className="flex items-center gap-2 text-sm sm:ml-auto">
          Dias ativos
          <select className={cn(input, "w-auto")} value={age} onChange={(e) => setAge(Number(e.target.value))}>
            <option value={0}>Todos</option>
            {AGES.map((d) => <option key={d} value={d}>Menos de {d}</option>)}
          </select>
        </label>}
        {age > 0 && list !== "approved" && <p className="w-full text-sm text-muted-foreground" aria-live="polite">{rows.length} de {all.length} {all.length === 1 ? "sugestão" : "sugestões"}</p>}
      </div>
      {list === "approved" ? (
        approved.length ? <ul className="space-y-3">{approved.map((a) => <Approved key={a.id} a={a} />)}</ul> : <p className="rounded-lg border border-border bg-surface px-4 py-8 text-center text-sm text-muted-foreground">Ainda não há sugestões aprovadas.</p>
      ) : rows.length ? (
        <ul className="space-y-3">{rows.map((s) => <Card key={s.id} s={s} view={view} />)}</ul>
      ) : (
        <p className="rounded-lg border border-border bg-surface px-4 py-8 text-center text-sm text-muted-foreground">
          {age && all.length ? `Nenhuma tem menos de ${age} dias.` : list === "saved" ? "Ainda não guardou nenhuma sugestão." : "Não há sugestões por aprovar."}
        </p>
      )}
      <p className="text-xs text-muted-foreground">O gasto é sempre estimado pelo alcance na UE. A Meta não mostra o gasto real destes anúncios.</p>
    </div>
  );
}
