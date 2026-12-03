"use client";

/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { zipSync } from "fflate";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  RotateCcw,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { BuildView } from "@/lib/collection-build/views";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import { cn } from "@/lib/utils";
import {
  addSourcesAction,
  applyMainAction,
  applyTargetStepAction,
  deleteAssetAction,
  deleteBuildAction,
  matchAction,
  moveSourceAction,
  prepareTargetsAction,
  refreshSourcesAction,
  removeSourceAction,
  removeTargetAction,
  setAssetNoteAction,
  setAssetStateAction,
  toggleBestSellerAction,
  updateBuildAction,
} from "../actions";
import { DropZone, LinkRows, MAX_BYTES, extFor, fitUnder1MB, kb, uploadFiles, type PendingFile } from "../shared";

/** Cor da estrela e do contorno dos criativos best seller. */
const GOLD = "#CA8A04";

type Tab = "produtos" | "criativos" | "referencias" | "lojas";
type Asset = BuildView["assets"][number];

const METHOD_LABEL: Record<string, string> = {
  source_tag: "Etiqueta Source",
  handle: "Handle",
  title: "Título",
  image: "Imagem",
  tag: "Já tinha a etiqueta",
};

const TARGET_LABEL: Record<string, string> = {
  pending: "Por preparar",
  awaiting_translation: "À espera de tradução",
  translated: "Traduzida, pronta a aplicar",
  applying: "A aplicar",
  applied: "Aplicada",
  error: "Erro",
};

function money(n: number) {
  return n.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function MontagemClient({ view, canEdit }: { view: BuildView; canEdit: boolean }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(
    view.sources.length === 0 && view.assets.some((a) => a.kind === "creative") ? "criativos" : "produtos",
  );
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const creatives = view.assets.filter((a) => a.kind === "creative");
  const references = view.assets.filter((a) => a.kind === "reference");
  const chosenCount = creatives.filter((a) => a.state === "chosen").length;

  const run = useCallback(
    (label: string, fn: () => Promise<{ ok?: boolean; error?: string } & Record<string, unknown>>, done?: (r: Record<string, unknown>) => void) => {
      setError(null);
      setNotice(null);
      setBusy(label);
      startTransition(async () => {
        try {
          const r = await fn();
          if (r.error) setError(r.error);
          else done?.(r);
          router.refresh();
        } catch (e) {
          setError(e instanceof Error ? e.message : "Erro inesperado.");
        } finally {
          setBusy(null);
        }
      });
    },
    [router],
  );

  const disabled = pending || !!busy || !canEdit;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/operacao/montagem"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Montagem
        </Link>
      </div>

      <Header view={view} canEdit={canEdit} run={run} disabled={disabled} />

      <Legend />

      <Toasts error={error} notice={notice} busy={busy} onClose={() => { setError(null); setNotice(null); }} />

      <div className="flex gap-1 overflow-x-auto border-b border-border">
        {(
          [
            ["produtos", `Produtos (${view.plan.length})`],
            ["criativos", `Criativos ${chosenCount}/${MAX_CHOSEN}`],
            ["referencias", `Referências (${references.length})`],
            ["lojas", `Lojas (${view.targets.length})`],
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={cn(
              "whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium",
              tab === key ? "border-accent text-accent" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "produtos" && (
        <ProductsTab view={view} run={run} disabled={disabled} setNotice={setNotice} />
      )}
      {tab === "criativos" && (
        <CreativesTab
          view={view}
          creatives={creatives}
          chosenCount={chosenCount}
          run={run}
          disabled={!canEdit}
          setError={setError}
          setBusy={setBusy}
          onUploaded={() => router.refresh()}
        />
      )}
      {tab === "referencias" && (
        <ReferencesTab
          view={view}
          references={references}
          run={run}
          disabled={disabled}
          setError={setError}
          setBusy={setBusy}
          onUploaded={() => router.refresh()}
        />
      )}
      {tab === "lojas" && (
        <StoresTab view={view} run={run} disabled={disabled} setError={setError} setBusy={setBusy} setNotice={setNotice} />
      )}
    </div>
  );
}

type RunFn = (
  label: string,
  fn: () => Promise<{ ok?: boolean; error?: string } & Record<string, unknown>>,
  done?: (r: Record<string, unknown>) => void,
) => void;

function Header({ view, canEdit, run, disabled }: { view: BuildView; canEdit: boolean; run: RunFn; disabled: boolean }) {
  const router = useRouter();
  const [title, setTitle] = useState(view.title);
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-border px-2.5 py-0.5 text-xs font-medium tabular-nums">{view.tag}</span>
        <span className="text-xs text-muted-foreground">Loja principal: {view.storeName}</span>
        {view.appliedAt && (
          <span className="rounded-full bg-positive/10 px-2.5 py-0.5 text-xs font-medium text-positive">
            Aplicada em {new Date(view.appliedAt).toLocaleString("pt-PT")}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title !== view.title && run("A guardar", () => updateBuildAction({ id: view.id, title }))}
          disabled={!canEdit}
          className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 py-1 text-2xl font-semibold hover:border-border focus:border-border"
          aria-label="Nome da coleção"
        />
        {canEdit && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (!window.confirm(`Apagar a montagem ${view.tag}? Na Shopify nada é apagado.`)) return;
              run("A apagar", () => deleteBuildAction(view.id), () => router.push("/operacao/montagem"));
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
          >
            <Trash2 className="h-4 w-4" /> Apagar
          </button>
        )}
      </div>
    </div>
  );
}

function Legend() {
  return (
    <details className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
      <summary className="cursor-pointer font-semibold">Legenda</summary>
      <div className="mt-3 grid gap-x-8 gap-y-2 md:grid-cols-2">
        <p className="flex items-center gap-2">
          <Star className="h-4 w-4 shrink-0" style={{ color: GOLD, fill: GOLD }} />
          <span><b>Dourado</b> = best seller</span>
        </p>
        <p><b>JEL</b> = código único do produto em todas as lojas</p>
        <p className="flex items-center gap-2">
          <span className="h-4 w-4 shrink-0 rounded border-2 border-accent" />
          <span><b>Contorno azul</b> = escolhido (entra no zip)</span>
        </p>
        <p><b>Por importar</b> = ainda não está na loja; importar com o Poky</p>
        <p className="flex items-center gap-2">
          <span className="h-4 w-4 shrink-0 rounded border border-border opacity-40" />
          <span><b>Esbatido</b> = descartado (fica guardado)</span>
        </p>
        <p><b className="text-warning">Âmbar</b> = os 3 primeiros não são os mais baratos</p>
        <p><b>Imagens</b> acima de 1 MB são reduzidas</p>
        <p><b>Ordem</b> = individuais primeiro, depois coleções pela ordem dos links</p>
        <p className="md:col-start-2"><b>Traduzir</b> = pedir ao Claude «traduz a etiqueta»</p>
      </div>
    </details>
  );
}

function Toasts({
  error,
  notice,
  busy,
  onClose,
}: {
  error: string | null;
  notice: string | null;
  busy: string | null;
  onClose: () => void;
}) {
  if (!error && !notice && !busy) return null;
  return (
    <div className="fixed bottom-4 right-4 z-40 w-[min(26rem,calc(100vw-2rem))] space-y-2">
      {busy && <p className="rounded-lg border border-border bg-surface px-3 py-2 text-sm shadow-lg">{busy}…</p>}
      {(error || notice) && (
        <div
          className={cn(
            "flex items-start gap-2 rounded-lg border bg-surface px-3 py-2 text-sm shadow-lg",
            error ? "border-negative/50 text-negative" : "border-border",
          )}
        >
          <p className="flex-1">{error ?? notice}</p>
          <button type="button" aria-label="Fechar" onClick={onClose} className="p-0.5">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}

function ProductsTab({
  view,
  run,
  disabled,
  setNotice,
}: {
  view: BuildView;
  run: RunFn;
  disabled: boolean;
  setNotice: (s: string | null) => void;
}) {
  const [links, setLinks] = useState<string[]>([""]);
  const urls = links.map((l) => l.trim()).filter(Boolean).join("\n");
  const unmatched = view.sources.flatMap((s) =>
    s.products.filter((p) => !p.matchedTo).map((p) => ({ ...p, domain: s.domain })),
  );
  const seenUnmatched = new Set<string>();
  const unmatchedUnique = unmatched.filter((p) => (seenUnmatched.has(p.key) ? false : (seenUnmatched.add(p.key), true)));
  const cheapest = view.warnings.find((w) => w.kind === "cheapest");

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold">Links de origem</h2>
        <p className="text-sm text-muted-foreground">
          Um link por linha (coleção ou produto). Os produtos individuais vão à frente; as coleções seguem a ordem dos links.
        </p>
        <LinkRows links={links} onChange={setLinks} disabled={disabled} />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={disabled || !urls.trim()}
            onClick={() =>
              run("A ler os links", () => addSourcesAction({ id: view.id, urls }), (r) => {
                setLinks([""]);
                const errs = (r.errors as string[]) ?? [];
                if (errs.length) setNotice(`Links ignorados: ${errs.join(" · ")}`);
              })
            }
            className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
          >
            Adicionar links
          </button>
          {view.sources.length > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => run("A ler outra vez as origens", () => refreshSourcesAction(view.id))}
              className="rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60"
            >
              Ler origens de novo
            </button>
          )}
        </div>

        {view.sources.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {view.sources.map((s, i) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span className="w-6 text-muted-foreground tabular-nums">{i + 1}</span>
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-xs font-medium",
                    s.kind === "product" ? "bg-accent/10 text-accent" : "bg-muted text-foreground",
                  )}
                >
                  {s.kind === "product" ? "Produto" : "Coleção"}
                </span>
                <a href={s.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:underline">
                  {s.domain}/{s.handle}
                </a>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {s.fetchedAt ? `${s.products.length} produtos` : "por ler"}
                </span>
                {s.error && <span className="w-full text-xs text-negative">{s.error}</span>}
                <div className="flex gap-1">
                  <IconButton label="Subir" disabled={disabled || i === 0} onClick={() => run("A mover", () => moveSourceAction({ id: view.id, linkId: s.id, dir: -1 }))}>
                    <ArrowUp className="h-4 w-4" />
                  </IconButton>
                  <IconButton
                    label="Descer"
                    disabled={disabled || i === view.sources.length - 1}
                    onClick={() => run("A mover", () => moveSourceAction({ id: view.id, linkId: s.id, dir: 1 }))}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </IconButton>
                  <IconButton label="Retirar" disabled={disabled} onClick={() => run("A retirar", () => removeSourceAction({ id: view.id, linkId: s.id }))}>
                    <X className="h-4 w-4" />
                  </IconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Ordem final em {view.storeName}</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={disabled || view.sources.length === 0}
              onClick={() =>
                run("A procurar os produtos importados", () => matchAction(view.id), (r) =>
                  setNotice(`${r.matched} de ${r.total} produtos de origem encontrados na loja.`),
                )
              }
              className="rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60"
            >
              Procurar correspondências
            </button>
            <button
              type="button"
              disabled={disabled || view.plan.length === 0}
              onClick={() => {
                if (
                  !window.confirm(
                    `Aplicar em ${view.storeName}: etiqueta ${view.tag} e código JEL em ${view.plan.length} produtos, coleção inteligente «${view.title}» ativa em todos os canais e esta ordem. Continuar?`,
                  )
                )
                  return;
                run(`A aplicar em ${view.storeName}`, () => applyMainAction(view.id), (r) => {
                  const res = r.result as {
                    tagged: number;
                    newCodes: string[];
                    notYetOrdered: number;
                    skippedStores: string[];
                  };
                  const parts = [`${res.tagged} produtos com a etiqueta ${view.tag} e a coleção ordenada.`];
                  if (res.newCodes.length) parts.push(`Códigos novos: ${res.newCodes.join(", ")}.`);
                  if (res.notYetOrdered)
                    parts.push(`${res.notYetOrdered} produtos ainda não tinham entrado na coleção; aplique de novo daqui a 1 minuto.`);
                  if (res.skippedStores.length)
                    parts.push(`Não foi possível verificar os códigos em: ${res.skippedStores.join(", ")}.`);
                  setNotice(parts.join(" "));
                });
              }}
              className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
            >
              Aplicar em {view.storeName}
            </button>
          </div>
        </div>
        {cheapest && cheapest.kind === "cheapest" && (
          <p className="rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-sm text-warning">
            Os 3 primeiros não são os 3 mais baratos. Mais baratos fora do topo nas posições {cheapest.positions.join(", ")}.
          </p>
        )}
        {view.plan.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Depois de adicionar os links e de importar com o Poky, carregue em «Procurar correspondências». Se a coleção já existe
            na loja e só está a tratar dos criativos, não precisa de fazer nada aqui.
          </p>
        ) : (
          <ol className="divide-y divide-border rounded-lg border border-border">
            {view.plan.map((p, i) => (
              <li key={p.productId} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="w-6 text-right text-muted-foreground tabular-nums">{i + 1}</span>
                {p.imageUrl ? (
                  <img src={`${p.imageUrl}${p.imageUrl.includes("?") ? "&" : "?"}width=96`} alt="" className="h-12 w-12 rounded object-cover" />
                ) : (
                  <span className="h-12 w-12 rounded bg-muted" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{p.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {METHOD_LABEL[p.method] ?? p.method}
                    {p.sourceKey ? ` · ${p.sourceKey.split(":")[0]}` : ""}
                  </p>
                </div>
                <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">{p.jel || "sem JEL"}</span>
                <span className="w-20 text-right tabular-nums">{money(p.price)}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {unmatchedUnique.length > 0 && (
        <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-semibold">Por importar ({unmatchedUnique.length})</h2>
          <p className="text-sm text-muted-foreground">
            Produtos do concorrente que ainda não foram encontrados em {view.storeName}.
          </p>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {unmatchedUnique.map((p) => (
              <li key={p.key} className="flex items-center gap-2 rounded-lg border border-border p-2 text-sm">
                {p.imageUrl ? (
                  <img src={`${p.imageUrl}${p.imageUrl.includes("?") ? "&" : "?"}width=96`} alt="" className="h-10 w-10 rounded object-cover" />
                ) : (
                  <span className="h-10 w-10 rounded bg-muted" />
                )}
                <div className="min-w-0">
                  <p className="truncate">{p.title}</p>
                  <p className="text-xs text-muted-foreground">{p.domain}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  children,
  className,
  style,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      style={style}
      className={cn("rounded-lg border border-border p-1.5 hover:bg-muted disabled:opacity-40", className)}
    >
      {children}
    </button>
  );
}

type LocalAsset = Asset;

/**
 * Criativos: estado local (otimista) para escolher, descartar e marcar
 * best seller sem recarregar a página, e com ordem estável durante a sessão.
 */
function CreativesTab({
  view,
  creatives,
  disabled,
  setError,
  setBusy,
  onUploaded,
}: {
  view: BuildView;
  creatives: Asset[];
  chosenCount: number;
  run: RunFn;
  disabled: boolean;
  setError: (s: string | null) => void;
  setBusy: (s: string | null) => void;
  onUploaded: () => void;
}) {
  const rank = (a: Asset) => (a.bestSeller ? 0 : a.state === "chosen" ? 1 : a.state === "candidate" ? 2 : 3);
  const [items, setItems] = useState<LocalAsset[]>(() => [...creatives].sort((a, b) => rank(a) - rank(b)));
  const [showDiscarded, setShowDiscarded] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [viewer, setViewer] = useState<number | null>(null);

  // Imagens novas vindas do servidor entram no fim, sem mexer na ordem atual.
  const idsKey = creatives.map((a) => a.id).join(",");
  const [seenKey, setSeenKey] = useState(idsKey);
  if (idsKey !== seenKey) {
    setSeenKey(idsKey);
    const known = new Set(items.map((a) => a.id));
    const alive = new Set(creatives.map((a) => a.id));
    setItems([...items.filter((a) => alive.has(a.id)), ...creatives.filter((a) => !known.has(a.id))]);
  }

  const visible = items.filter((a) => showDiscarded || a.state !== "discarded");
  const chosenCount = items.filter((a) => a.state === "chosen").length;
  const discarded = items.filter((a) => a.state === "discarded").length;

  const patch = (id: string, change: Partial<LocalAsset>) =>
    setItems((cur) => cur.map((a) => (a.id === id ? { ...a, ...change } : a)));

  async function setState(a: LocalAsset, state: LocalAsset["state"]) {
    if (state === "chosen" && a.state !== "chosen" && chosenCount >= MAX_CHOSEN) {
      setError(`Já tem ${MAX_CHOSEN} criativos escolhidos. Retire um primeiro.`);
      return;
    }
    const before = a.state;
    patch(a.id, { state });
    const r = await setAssetStateAction({ assetId: a.id, state });
    if ("error" in r && r.error) {
      patch(a.id, { state: before });
      setError(r.error);
    }
  }

  async function toggleStar(a: LocalAsset) {
    patch(a.id, { bestSeller: !a.bestSeller });
    const r = await toggleBestSellerAction(a.id);
    if ("error" in r && r.error) {
      patch(a.id, { bestSeller: a.bestSeller });
      setError(r.error);
    }
  }

  async function upload(files: PendingFile[]) {
    setError(null);
    const errs = await uploadFiles(view.id, "creative", files, (d, t) => setBusy(`A carregar ${d}/${t}`));
    setBusy(null);
    if (errs.length) setError(errs.join(" · "));
    onUploaded();
  }

  async function exportZip() {
    const chosen = items.filter((a) => a.state === "chosen").sort((a, b) => rank(a) - rank(b));
    setError(null);
    setExporting(true);
    try {
      const files: Record<string, Uint8Array> = {};
      let i = 0;
      for (const a of chosen) {
        i += 1;
        setBusy(`A preparar o zip (${i}/${chosen.length})`);
        const res = await fetch(`/api/collection-builds/assets/${a.id}`);
        if (!res.ok) throw new Error(`Não foi possível obter ${a.originalName || a.id}.`);
        let blob = await res.blob();
        if (blob.size > MAX_BYTES) blob = await fitUnder1MB(blob, a.originalName || "criativo");
        const name = `${view.tag}_${String(i).padStart(2, "0")}${a.bestSeller ? "_bestseller" : ""}.${extFor(blob.type)}`;
        files[name] = new Uint8Array(await blob.arrayBuffer());
      }
      const zipped = zipSync(files, { level: 0 });
      const url = URL.createObjectURL(new Blob([zipped.slice().buffer], { type: "application/zip" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${view.tag}-criativos.zip`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao exportar.");
    } finally {
      setBusy(null);
      setExporting(false);
    }
  }

  return (
    <div
      className="space-y-4"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (disabled) return;
        const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"));
        if (files.length) void upload(files.map((f) => ({ blob: f, name: f.name })));
      }}
    >
      {items.length === 0 ? (
        <DropZone
          label="Arraste para aqui os criativos desta coleção (acima de 1 MB são reduzidos)."
          buttonLabel="Carregar criativos"
          disabled={disabled}
          onFiles={(f) => void upload(f)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <span className={cn("text-sm font-semibold tabular-nums", chosenCount === MAX_CHOSEN && "text-positive")}>
          Escolhidos {chosenCount}/{MAX_CHOSEN}
        </span>
        <span className="text-sm text-muted-foreground">{items.length} carregados</span>
        {items.length > 0 && (
          <DropZone compact label="" buttonLabel="Adicionar criativos" disabled={disabled} onFiles={(f) => void upload(f)} />
        )}
        <button
          type="button"
          disabled={exporting || chosenCount === 0}
          onClick={exportZip}
          className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
        >
          <Download className="h-4 w-4" /> Exportar escolhidos (zip)
        </button>
        {discarded > 0 && (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input type="checkbox" checked={showDiscarded} onChange={(e) => setShowDiscarded(e.target.checked)} />
            Mostrar descartados ({discarded})
          </label>
        )}
      </div>
      {visible.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {visible.map((a, i) => (
            <li
              key={a.id}
              className={cn(
                "relative overflow-hidden rounded-lg border bg-surface",
                a.state === "chosen" && !a.bestSeller && "border-2 border-accent",
                a.state === "candidate" && !a.bestSeller && "border-border",
                a.state === "discarded" && "border-border opacity-40",
              )}
              style={a.bestSeller ? { borderWidth: 3, borderColor: GOLD } : undefined}
            >
              <button type="button" className="block w-full" onClick={() => setViewer(i)} aria-label="Ver em grande">
                <img
                  src={`/api/collection-builds/assets/${a.id}?w=400`}
                  alt={a.originalName}
                  loading="lazy"
                  className="aspect-square w-full bg-muted object-cover"
                />
              </button>
              <button
                type="button"
                title={a.bestSeller ? "Retirar best seller" : "Marcar como best seller"}
                aria-label="Best seller"
                disabled={disabled}
                onClick={(e) => {
                  e.preventDefault();
                  void toggleStar(a);
                }}
                className="absolute right-1.5 top-1.5 rounded-full border border-border bg-surface p-1.5"
              >
                <Star className="h-4 w-4" style={a.bestSeller ? { color: GOLD, fill: GOLD } : undefined} />
              </button>
              <div className="flex flex-wrap items-center gap-1 p-2">
                <StateButtons a={a} chosenFull={chosenCount >= MAX_CHOSEN} disabled={disabled} onState={setState} />
                <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">{kb(a.size)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {viewer != null && visible[viewer] && (
        <Lightbox
          items={visible}
          index={viewer}
          onIndex={setViewer}
          onClose={() => setViewer(null)}
          chosenFull={chosenCount >= MAX_CHOSEN}
          chosenCount={chosenCount}
          disabled={disabled}
          onState={setState}
          onStar={toggleStar}
        />
      )}
    </div>
  );
}

function StateButtons({
  a,
  chosenFull,
  disabled,
  onState,
}: {
  a: Asset;
  chosenFull: boolean;
  disabled: boolean;
  onState: (a: Asset, s: Asset["state"]) => void;
}) {
  const btn = "rounded-lg border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-40";
  return (
    <>
      {a.state === "chosen" ? (
        <button type="button" disabled={disabled} onClick={() => onState(a, "candidate")} className={btn}>
          Retirar
        </button>
      ) : (
        <button type="button" disabled={disabled || chosenFull} onClick={() => onState(a, "chosen")} className={btn}>
          Escolher
        </button>
      )}
      {a.state === "discarded" ? (
        <button type="button" disabled={disabled} onClick={() => onState(a, "candidate")} className={cn(btn, "inline-flex items-center gap-1")}>
          <RotateCcw className="h-3.5 w-3.5" /> Repor
        </button>
      ) : (
        <button type="button" disabled={disabled} onClick={() => onState(a, "discarded")} className={btn}>
          Descartar
        </button>
      )}
    </>
  );
}

function Lightbox({
  items,
  index,
  onIndex,
  onClose,
  chosenFull,
  chosenCount,
  disabled,
  onState,
  onStar,
}: {
  items: Asset[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  chosenFull: boolean;
  chosenCount: number;
  disabled: boolean;
  onState: (a: Asset, s: Asset["state"]) => void;
  onStar: (a: Asset) => void;
}) {
  const a = items[index];
  const prev = useCallback(() => onIndex((index - 1 + items.length) % items.length), [index, items.length, onIndex]);
  const next = useCallback(() => onIndex((index + 1) % items.length), [index, items.length, onIndex]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") prev();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [prev, next, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/85" onClick={onClose} role="dialog" aria-modal="true">
      <div className="flex items-center gap-3 px-4 py-3 text-sm text-white" onClick={(e) => e.stopPropagation()}>
        <span className="tabular-nums">
          {index + 1} / {items.length}
        </span>
        <span className="tabular-nums text-white/70">
          Escolhidos {chosenCount}/{MAX_CHOSEN}
        </span>
        <button type="button" onClick={onClose} aria-label="Fechar" className="ml-auto rounded-lg p-2 hover:bg-white/10">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-14">
        <button
          type="button"
          aria-label="Anterior"
          onClick={(e) => {
            e.stopPropagation();
            prev();
          }}
          className="absolute left-2 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
        >
          <ChevronLeft className="h-6 w-6" />
        </button>
        <img
          src={`/api/collection-builds/assets/${a.id}?w=1200`}
          alt={a.originalName}
          onClick={(e) => e.stopPropagation()}
          className="max-h-full max-w-full rounded object-contain"
          style={a.bestSeller ? { outline: `3px solid ${GOLD}` } : a.state === "chosen" ? { outline: "3px solid var(--color-accent, #6366f1)" } : undefined}
        />
        <button
          type="button"
          aria-label="Seguinte"
          onClick={(e) => {
            e.stopPropagation();
            next();
          }}
          className="absolute right-2 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
        >
          <ChevronRight className="h-6 w-6" />
        </button>
      </div>
      <div className="flex items-center justify-center gap-2 bg-surface px-4 py-3" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onStar(a)}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"
        >
          <Star className="h-4 w-4" style={a.bestSeller ? { color: GOLD, fill: GOLD } : undefined} />
          {a.bestSeller ? "Best seller" : "Marcar best seller"}
        </button>
        <StateButtons a={a} chosenFull={chosenFull} disabled={disabled} onState={onState} />
        <span className="ml-2 text-xs text-muted-foreground">← → para mudar de imagem · Esc para fechar</span>
      </div>
    </div>
  );
}

function ReferencesTab({
  view,
  references,
  run,
  disabled,
  setError,
  setBusy,
  onUploaded,
}: {
  view: BuildView;
  references: Asset[];
  run: RunFn;
  disabled: boolean;
  setError: (s: string | null) => void;
  setBusy: (s: string | null) => void;
  onUploaded: () => void;
}) {
  const upload = useCallback(
    async (files: Array<{ blob: Blob; name: string }>) => {
      setError(null);
      const errs = await uploadFiles(view.id, "reference", files, (d, t) => setBusy(`A guardar ${d}/${t}`));
      setBusy(null);
      if (errs.length) setError(errs.join(" · "));
      onUploaded();
    },
    [view.id, setError, setBusy, onUploaded],
  );

  useEffect(() => {
    if (disabled) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = Array.from(e.clipboardData?.items ?? []).filter((it) => it.type.startsWith("image/"));
      if (!items.length) return;
      e.preventDefault();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const files = items
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f)
        .map((f, i) => ({ blob: f, name: `print-${stamp}-${i + 1}.${extFor(f.type)}` }));
      void upload(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [disabled, upload]);

  return (
    <div className="space-y-4">
      <DropZone
        label="Cole aqui os seus prints (Ctrl+V ou Cmd+V em qualquer ponto deste separador) ou arraste imagens."
        disabled={disabled}
        onFiles={(files) => void upload(files)}
      />
      {references.length === 0 ? (
        <p className="text-sm text-muted-foreground">Ainda não há referências.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {references.map((a) => (
            <li key={a.id} className="overflow-hidden rounded-lg border border-border bg-surface">
              <a href={`/api/collection-builds/assets/${a.id}`} target="_blank" rel="noreferrer">
                <img src={`/api/collection-builds/assets/${a.id}?w=600`} alt="" loading="lazy" className="max-h-80 w-full bg-muted object-contain" />
              </a>
              <div className="space-y-2 p-2">
                <NoteField
                  initial={a.note}
                  disabled={disabled}
                  onSave={(note) => run("A guardar a nota", () => setAssetNoteAction({ assetId: a.id, note }))}
                />
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => run("A retirar", () => deleteAssetAction(a.id))}
                  className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Retirar
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NoteField({ initial, disabled, onSave }: { initial: string; disabled: boolean; onSave: (s: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <textarea
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => value !== initial && onSave(value)}
      rows={2}
      disabled={disabled}
      placeholder="Nota (o que procurar a partir desta imagem)"
      className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-sm"
    />
  );
}

function StoresTab({
  view,
  run,
  disabled,
  setError,
  setBusy,
  setNotice,
}: {
  view: BuildView;
  run: RunFn;
  disabled: boolean;
  setError: (s: string | null) => void;
  setBusy: (s: string | null) => void;
  setNotice: (s: string | null) => void;
}) {
  const router = useRouter();
  const chosenIds = new Set(view.targets.map((t) => t.storeId));
  const available = view.otherStores.filter((s) => !chosenIds.has(s.id));
  const [picked, setPicked] = useState<string[]>([]);
  const [applying, setApplying] = useState(false);

  async function applyTarget(storeId: string, storeName: string) {
    setError(null);
    setApplying(true);
    let created = 0;
    try {
      for (let step = 0; step < 40; step++) {
        setBusy(`A aplicar em ${storeName} (${created} produtos criados)`);
        const r = await applyTargetStepAction({ id: view.id, storeId });
        if ("error" in r && r.error) throw new Error(r.error);
        if (!("more" in r)) break;
        created += r.created;
        if (!r.more) break;
      }
      setNotice(`${storeName}: coleção aplicada${created ? `, ${created} produtos criados` : ""}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao aplicar.");
    } finally {
      setBusy(null);
      setApplying(false);
      router.refresh();
    }
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-lg border border-border bg-surface p-4 text-sm">
        <h2 className="font-semibold">Levar a coleção para outras lojas</h2>
        <p className="text-muted-foreground">
          A app copia os produtos de {view.storeName} (traduzidos, com o nome adaptado ao mercado, preços convertidos e terminados em
          x4,95 ou x9,95, tamanhos UK na loja inglesa), cria a coleção inteligente {view.tag} traduzida e aplica a mesma ordem. Tudo
          fica ativo em todos os canais de venda.
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>Escolha as lojas e carregue em «Preparar».</li>
          <li>
            Peça ao Claude: «traduz a {view.tag}». A loja passa a «Traduzida, pronta a aplicar».
          </li>
          <li>Carregue em «Aplicar» em cada loja.</li>
        </ol>
        {!view.appliedAt && (
          <p className="text-warning">Aplique primeiro a coleção em {view.storeName} (separador Produtos).</p>
        )}
        {available.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            {available.map((s) => (
              <label key={s.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={picked.includes(s.id)}
                  onChange={(e) =>
                    setPicked((cur) => (e.target.checked ? [...cur, s.id] : cur.filter((x) => x !== s.id)))
                  }
                />
                {s.name}
              </label>
            ))}
            <button
              type="button"
              disabled={disabled || picked.length === 0 || !view.appliedAt}
              onClick={() =>
                run("A preparar", () => prepareTargetsAction({ id: view.id, storeIds: picked }), () => setPicked([]))
              }
              className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
            >
              Preparar
            </button>
          </div>
        )}
      </section>

      {view.targets.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {view.targets.map((t) => (
            <li key={t.storeId} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
              <span className="min-w-0 flex-1 font-medium">{t.storeName}</span>
              <span
                className={cn(
                  "rounded-full px-2.5 py-0.5 text-xs font-medium",
                  t.status === "applied" && "bg-positive/10 text-positive",
                  t.status === "error" && "bg-negative/10 text-negative",
                  (t.status === "awaiting_translation" || t.status === "applying") && "bg-warning/10 text-warning",
                  (t.status === "translated" || t.status === "pending") && "bg-muted text-foreground",
                )}
              >
                {TARGET_LABEL[t.status] ?? t.status}
              </span>
              {["translated", "error", "applied", "applying"].includes(t.status) && (
                <button
                  type="button"
                  disabled={disabled || applying}
                  onClick={() => void applyTarget(t.storeId, t.storeName)}
                  className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60"
                >
                  {t.status === "applied" ? "Aplicar de novo" : "Aplicar"}
                </button>
              )}
              {t.status !== "applied" && (
                <IconButton label="Retirar loja" disabled={disabled} onClick={() => run("A retirar", () => removeTargetAction({ id: view.id, storeId: t.storeId }))}>
                  <X className="h-4 w-4" />
                </IconButton>
              )}
              {t.lastError && <p className="w-full text-xs text-negative">{t.lastError}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
