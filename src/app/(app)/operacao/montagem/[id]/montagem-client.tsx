"use client";

/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { zipSync } from "fflate";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  CheckSquare,
  Copy,
  Download,
  ExternalLink,
  ImageUp,
  Info,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Package,
  RotateCcw,
  Star,
  Store,
  Trash2,
  X,
} from "lucide-react";
import type { BuildView } from "@/lib/collection-build/views";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import { assetSrc, isNotSquare } from "@/lib/collection-build/creatives";
import { STATUS_DOT, STATUS_LABEL, buildStatus, isCreativesOnly } from "@/lib/collection-build/status";
import { cn } from "@/lib/utils";
import {
  addSourcesAction,
  deleteAssetAction,
  deleteBuildAction,
  moveSourceAction,
  productTemplatesAction,
  removeDuplicatesAction,
  refreshSourcesAction,
  removeSourceAction,
  setAssetNoteAction,
  setImportSettingsAction,
  setAssetStateAction,
  setCreativesOkAction,
  setPublishedAction,
  toggleBestSellerAction,
  toggleWinningHunterAction,
  updateBuildAction,
} from "../actions";
import { DropZone, LinkRows, MAX_BYTES, extFor, fitUnder1MB, kb, replaceFile, uploadFiles, type PendingFile } from "../shared";
import { startUpload } from "../upload-queue";
import { DuplicateDialog } from "../duplicate-dialog";
import { ImportReportPanel } from "./import-report-panel";
import { FlowTab } from "./flow-tab";
import { AgencyTab } from "./agency-tab";
import { PublishTab } from "./publish-tab";
import type { FlowView } from "@/lib/collection-flow/view";

/** Cor da estrela e do contorno dos criativos best seller. */
/** Ícone do WinningHunter (o mesmo do site deles). */
const WH_ICON = "https://framerusercontent.com/images/tR8GyqcqJrpXjNecc4i33lBFYo.png?width=64";
const WH_TITLE = "Validado pelo WinningHunter: o criativo teve um gasto superior a 1000 €";

/** Antes de descarregar: avisa se há imagens fora de 1:1. true = continuar. */
function confirmSquare(list: Array<{ width: number; height: number; originalName: string }>): boolean {
  const bad = list.filter((a) => !("generated" in a && a.generated) && isNotSquare(a));
  if (!bad.length) return true;
  const NL = String.fromCharCode(10);
  const names = bad
    .slice(0, 8)
    .map((a) => `• ${a.originalName || "imagem"} (${a.width}×${a.height})`)
    .join(NL);
  const more = bad.length > 8 ? `${NL}… e mais ${bad.length - 8}` : "";
  const head = bad.length === 1 ? "1 imagem não está" : `${bad.length} imagens não estão`;
  return window.confirm(`Atenção: ${head} em 1:1.${NL}${NL}${names}${more}${NL}${NL}Descarregar na mesma?`);
}

/** Descarrega uma imagem no tamanho original, com o nome com que foi carregada. */
function downloadOne(a: { id: string; version: string; originalName: string; width: number; height: number }) {
  if (!confirmSquare([a])) return;
  const link = document.createElement("a");
  link.href = assetSrc(a);
  link.download = a.originalName || `criativo-${a.id}.jpg`;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

const GOLD = "#CA8A04";

type Tab = "fluxo" | "publicar" | "agencia" | "produtos" | "criativos" | "referencias";
type Asset = BuildView["assets"][number];

const METHOD_LABEL: Record<string, string> = {
  source_tag: "Etiqueta Source",
  handle: "Handle",
  title: "Título",
  image: "Imagem",
  tag: "Já tinha a etiqueta",
  import: "Importado pela app",
  existing: "Já existia na loja",
};

function money(n: number) {
  return n.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Best seller primeiro, depois escolhidos, candidatos e descartados. */
/**
 * Ordem dos criativos (grelha e zip): best seller + WinningHunter primeiro, depois
 * WinningHunter, best seller, escolhidos, candidatos e por fim descartados.
 */
/** Só as marcas (sem mexer pelo «Escolher»): para a grelha «Todos» não saltar ao escolher. */
const topRank = (a: Asset) => (a.bestSeller && a.winningHunter ? 0 : a.winningHunter ? 1 : a.bestSeller ? 2 : 3);
const rankAsset = (a: Asset) => {
  if (a.state === "discarded") return 9;
  if (a.bestSeller && a.winningHunter) return 0;
  if (a.winningHunter) return 1;
  if (a.bestSeller) return 2;
  return a.state === "chosen" ? 3 : 4;
};

/**
 * Descarrega os escolhidos num zip, pela ordem (best seller primeiro), com o nome
 * ETIQUETA_01.jpg… Cada imagem acima de 1 MB é ajustada para ficar abaixo.
 */
async function downloadChosenZip(
  tag: string,
  chosen: Asset[],
  onProgress: (done: number, total: number) => void,
  zipName = `${tag}-criativos.zip`,
) {
  const ordered = [...chosen].sort((a, b) => rankAsset(a) - rankAsset(b));
  const files: Record<string, Uint8Array> = {};
  const notes: string[] = [];
  let reduced = 0;
  let i = 0;
  for (const a of ordered) {
    i += 1;
    onProgress(i, ordered.length);
    const res = await fetch(assetSrc(a));
    if (!res.ok) throw new Error(`Não foi possível obter ${a.originalName || a.id}.`);
    let blob = await res.blob();
    if (blob.size > MAX_BYTES) {
      blob = await fitUnder1MB(blob, a.originalName || "criativo");
      reduced += 1;
    }
    const name = `${tag}_${String(i).padStart(2, "0")}${a.bestSeller ? "_bestseller" : ""}.${extFor(blob.type)}`;
    files[name] = new Uint8Array(await blob.arrayBuffer());
    if (a.note.trim()) notes.push(`${name}: ${a.note.trim()}`);
  }
  if (notes.length) files["comentarios.txt"] = new TextEncoder().encode(`${notes.join("\r\n")}\r\n`);
  const zipped = zipSync(files, { level: 0 });
  const url = URL.createObjectURL(new Blob([zipped.slice().buffer], { type: "application/zip" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = zipName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { count: ordered.length, reduced };
}

function downloadMessage(r: { count: number; reduced: number }) {
  const head = r.count === 1 ? "1 criativo descarregado" : `${r.count} criativos descarregados`;
  if (!r.reduced) return `${head}, ${r.count === 1 ? "já tinha" : "todos já tinham"} menos de 1 MB.`;
  return `${head}, ${r.reduced} ${r.reduced === 1 ? "ajustado" : "ajustados"} para menos de 1 MB.`;
}

export function MontagemClient({ view, flow, canEdit }: { view: BuildView; flow: FlowView | null; canEdit: boolean }) {
  const router = useRouter();
  const creativesOnly = isCreativesOnly({ sourceCount: view.sources.length, planCount: view.plan.length });
  const [tab, setTab] = useState<Tab>(
    flow ? "fluxo" : !creativesOnly && !view.assets.some((a) => a.kind === "creative") ? "produtos" : "criativos",
  );
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const creatives = view.assets.filter((a) => a.kind === "creative");
  const references = view.assets.filter((a) => a.kind === "reference");
  const [chosenCount, setChosenCount] = useState(() => creatives.filter((a) => a.state === "chosen").length);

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

      <Header
        view={view}
        flow={Boolean(flow)}
        canEdit={canEdit}
        run={run}
        disabled={disabled}
        chosenCount={chosenCount}
        creativesOnly={creativesOnly}
        setBusy={setBusy}
        setError={setError}
        setNotice={setNotice}
      />

      <Legend />

      <Toasts error={error} notice={notice} busy={busy} onClose={() => { setError(null); setNotice(null); }} />

      <div className="flex gap-1 overflow-x-auto border-b border-border">
        {(
          [
            ...(flow ? ([["fluxo", "Peças e pedidos"], ["publicar", "Publicar"], ["agencia", "Agência"]] as Array<[Tab, string]>) : []),
            ["criativos", `Criativos ${chosenCount}/${MAX_CHOSEN}`],
            ["referencias", `Referências (${references.length})`],
            ["produtos", creativesOnly ? "Produtos (opcional)" : `Produtos (${view.plan.length})`],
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

      {tab === "fluxo" && flow && <FlowTab view={view} flow={flow} />}
      {tab === "agencia" && flow && <AgencyTab key={flow.agency.sent?.at ?? ""} buildId={view.id} flow={flow} />}
      {tab === "publicar" && flow && <PublishTab buildId={view.id} flow={flow} />}
      {tab === "produtos" && (
        <ProductsTab
          view={view}
          run={run}
          disabled={disabled}
          setNotice={setNotice}
          setError={setError}
          setBusy={setBusy}
          creativesOnly={creativesOnly}
        />
      )}
      {tab === "criativos" && (
        <CreativesTab
          view={view}
          creatives={creatives}
          run={run}
          disabled={!canEdit}
          setError={setError}
          setBusy={setBusy}
          setNotice={setNotice}
          onChosen={setChosenCount}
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
    </div>
  );
}

type RunFn = (
  label: string,
  fn: () => Promise<{ ok?: boolean; error?: string } & Record<string, unknown>>,
  done?: (r: Record<string, unknown>) => void,
) => void;

function Header({
  view,
  flow,
  canEdit,
  run,
  disabled,
  chosenCount,
  creativesOnly,
  setBusy,
  setError,
  setNotice,
}: {
  view: BuildView;
  /** Coleção com aprovação: publica-se no separador «Publicar», e não à mão. */
  flow: boolean;
  canEdit: boolean;
  run: RunFn;
  disabled: boolean;
  chosenCount: number;
  creativesOnly: boolean;
  setBusy: (s: string | null) => void;
  setError: (s: string | null) => void;
  setNotice: (s: string | null) => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(view.title);
  const [downloading, setDownloading] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const ok = !!view.creativesOkAt;
  const status = buildStatus({
    sourceCount: view.sources.length,
    planCount: view.plan.length,
    applied: !!view.appliedAt,
    targets: view.targets,
    creativesOk: ok,
    published: !!view.publishedAt,
  });

  async function download() {
    if (!confirmSquare(view.assets.filter((a) => a.kind === "creative" && a.state === "chosen"))) return;
    setError(null);
    setDownloading(true);
    try {
      const chosen = view.assets.filter((a) => a.kind === "creative" && a.state === "chosen");
      const r = await downloadChosenZip(view.tag, chosen, (d, t) => setBusy(`A preparar o zip (${d}/${t})`));
      setNotice(downloadMessage(r));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao descarregar.");
    } finally {
      setBusy(null);
      setDownloading(false);
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <TagEditor view={view} canEdit={canEdit} disabled={disabled} run={run} />
        <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium">
          <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[status])} />
          {STATUS_LABEL[status]}
          {view.publishedAt && ` em ${new Date(view.publishedAt).toLocaleDateString("pt-PT")}`}
        </span>
        {creativesOnly && (
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium">Só criativos · nada vai para a loja</span>
        )}
        {ok && (
          <span className="inline-flex items-center gap-1 rounded-full bg-positive/10 px-2.5 py-0.5 text-xs font-medium text-positive">
            <Check className="h-3 w-3" /> Criativos OK
          </span>
        )}
        {view.appliedAt && (
          <span className="rounded-full bg-positive/10 px-2.5 py-0.5 text-xs font-medium text-positive">
            Produtos aplicados em {new Date(view.appliedAt).toLocaleString("pt-PT")}
          </span>
        )}
        <span className="text-xs text-muted-foreground">Loja principal: {view.storeName}</span>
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
        {canEdit && (
          <button
            type="button"
            disabled={disabled}
            title="Criar uma cópia desta pasta (links, criativos e referências) para outra loja"
            onClick={() => setDuplicating(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-60"
          >
            <Copy className="h-4 w-4" /> Duplicar
          </button>
        )}
        {duplicating && (
          <DuplicateDialog
            build={view}
            stores={[{ id: view.storeId, name: view.storeName }, ...view.otherStores]}
            onClose={() => setDuplicating(false)}
            onDone={(id, skipped) => {
              setDuplicating(false);
              if (skipped > 0) {
                window.alert(
                  `${skipped} ${skipped === 1 ? "imagem ainda não estava pronta e não foi copiada" : "imagens ainda não estavam prontas e não foram copiadas"}.`,
                );
              }
              router.push(`/operacao/montagem/${id}`);
            }}
          />
        )}
        {/* Basta os criativos estarem OK: pode publicar anúncios sem importar produtos. */}
        {canEdit && !flow && ok && status !== "published" && (
          <button
            type="button"
            disabled={disabled}
            title="Depois de publicar os anúncios, marque aqui"
            onClick={() =>
              run("A marcar como publicada", () => setPublishedAction({ id: view.id, published: true }), () =>
                setNotice("Coleção marcada como publicada."),
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-accent/60 px-3 py-2 text-sm font-medium text-accent hover:bg-accent/10 disabled:opacity-60"
          >
            <Check className="h-4 w-4" /> Marcar como publicada
          </button>
        )}
        {canEdit && !flow && status === "published" && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => run("A voltar a pronta", () => setPublishedAction({ id: view.id, published: false }))}
            className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-60"
          >
            Ainda não está publicada
          </button>
        )}
        {ok ? (
          <button
            type="button"
            disabled={downloading || chosenCount === 0}
            onClick={() => void download()}
            className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
          >
            <Download className="h-4 w-4" /> Descarregar {chosenCount} {chosenCount === 1 ? "criativo" : "criativos"}
          </button>
        ) : (
          canEdit && (
            <button
              type="button"
              disabled={disabled || chosenCount === 0}
              title={chosenCount === 0 ? "Escolha pelo menos um criativo" : undefined}
              onClick={() => {
                if (
                  chosenCount < MAX_CHOSEN &&
                  !window.confirm(`Só tem ${chosenCount} de ${MAX_CHOSEN} criativos escolhidos. Marcar como OK na mesma?`)
                )
                  return;
                run("A marcar os criativos como OK", () => setCreativesOkAction({ id: view.id, ok: true }), () =>
                  setNotice("Criativos marcados como OK, prontos a carregar."),
                );
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
            >
              <Check className="h-4 w-4" /> Criativos OK
            </button>
          )
        )}
      </div>
      <OwnCollection view={view} flow={flow} run={run} disabled={disabled || !canEdit} setNotice={setNotice} />
    </div>
  );
}

/** Link da coleção que já existe numa das lojas (opcional): os produtos importados entram nela. */
/** Etiqueta da coleção: clicar para alterar (só antes de importar produtos). */
function TagEditor({ view, canEdit, disabled, run }: { view: BuildView; canEdit: boolean; disabled: boolean; run: RunFn }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(view.tag);
  const clean = (v: string) =>
    v
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase()
      .replace(/\s+/g, "_")
      .replace(/[^A-Z0-9_-]/g, "")
      .slice(0, 30);
  const chip = "rounded-full border border-border px-2.5 py-0.5 text-xs font-medium tabular-nums";
  if (!canEdit) return <span className={chip}>{view.tag}</span>;
  if (view.tagLocked) {
    return (
      <span className={chip} title="Já há produtos importados com esta etiqueta: não pode ser alterada.">
        {view.tag}
      </span>
    );
  }
  if (!editing) {
    return (
      <button
        type="button"
        disabled={disabled}
        title="Alterar a etiqueta da coleção"
        onClick={() => {
          setValue(view.tag);
          setEditing(true);
        }}
        className={cn(chip, "hover:border-foreground hover:bg-muted")}
      >
        {view.tag}
      </button>
    );
  }
  const save = () => {
    setEditing(false);
    if (value.length < 2 || value === view.tag) return;
    run("A guardar a etiqueta", () => updateBuildAction({ id: view.id, tag: value }));
  };
  return (
    <input
      autoFocus
      value={value}
      onChange={(e) => setValue(clean(e.target.value))}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") save();
        if (e.key === "Escape") setEditing(false);
      }}
      aria-label="Etiqueta da coleção"
      className="w-32 rounded-full border border-foreground bg-background px-2.5 py-0.5 text-xs font-medium tabular-nums"
    />
  );
}

/** Etiqueta extra (opcional) para todos os produtos importados. */
function ProductTagField({ view, run, disabled }: { view: BuildView; run: RunFn; disabled: boolean }) {
  const [value, setValue] = useState(view.productTag);
  const changed = value.trim() !== view.productTag;
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <label htmlFor="product-tag" className="text-sm font-medium">
        Etiqueta dos produtos
      </label>
      <input
        id="product-tag"
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/,/g, ""))}
        disabled={disabled}
        placeholder="Opcional, ex.: inverno2026"
        maxLength={40}
        className="w-64 min-w-0 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
      />
      <button
        type="button"
        disabled={disabled || !changed}
        onClick={() => run("A guardar", () => updateBuildAction({ id: view.id, productTag: value }))}
        className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60"
      >
        {value.trim() || !view.productTag ? "Guardar" : "Retirar"}
      </button>
      <span className="text-xs text-muted-foreground">
        Fica em todos os produtos importados, além de {view.tag}.
      </span>
    </div>
  );
}

function OwnCollection({
  view,
  flow,
  run,
  disabled,
  setNotice,
}: {
  view: BuildView;
  flow: boolean;
  run: RunFn;
  disabled: boolean;
  setNotice: (s: string | null) => void;
}) {
  const info = view.importInfo;
  const [ownUrl, setOwnUrl] = useState(info.ownCollectionUrl);
  const changed = ownUrl.trim() !== info.ownCollectionUrl;
  return (
    <div className="space-y-1.5 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="own-collection" className="text-sm font-medium">
          Link da minha coleção
        </label>
        <input
          id="own-collection"
          value={ownUrl}
          onChange={(e) => setOwnUrl(e.target.value)}
          disabled={disabled}
          placeholder="Link da coleção ou de um produto dela (opcional)"
          className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
        />
        <button
          type="button"
          disabled={disabled || !changed}
          onClick={() =>
            run("A ler o link", () => setImportSettingsAction({ id: view.id, ownCollectionUrl: ownUrl }), (r) => {
              if (r.addedSource) {
                setOwnUrl(info.ownCollectionUrl);
                setNotice(`Este produto é de outra loja (${r.addedSource}): ficou nos links de origem, no separador Produtos.`);
                return;
              }
              setNotice(
                r.collectionTitle
                  ? `Coleção «${r.collectionTitle}» (etiqueta ${r.collectionTag}): os produtos vão entrar nela.`
                  : "Sem coleção própria: a app cria uma nova.",
              );
            })
          }
          className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60"
        >
          {ownUrl.trim() || !info.ownCollectionUrl ? "Guardar" : "Retirar"}
        </button>
      </div>
      <p className="text-xs text-muted-foreground">
        {info.collectionTag ? (
          <>
            <Check className="mr-1 inline h-3.5 w-3.5 text-positive" />
            Os produtos importados entram em <b className="text-foreground">«{info.collectionTitle}»</b> (etiqueta{" "}
            {info.collectionTag}) e os que já lá estão não são importados outra vez.
          </>
        ) : (
          <>
            Se a coleção já existe numa das suas lojas, cole aqui o link dela ou de um dos seus produtos. Sem link, a importação cria{" "}
            {flow ? "a coleção, sem o nome da loja de origem," : `«${view.sources.find((s) => s.kind === "collection" && s.title)?.title || view.title}»`} com a etiqueta {view.tag}.
          </>
        )}
      </p>
      <ProductTagField view={view} run={run} disabled={disabled} />
      {info.collectionUrls.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-xs font-medium">Coleção nas lojas:</span>
          {info.collectionUrls.map((c) => (
            <span
              key={c.storeId}
              className="inline-flex items-center overflow-hidden rounded-full border border-border text-xs"
            >
              <a
                href={c.url}
                target="_blank"
                rel="noreferrer"
                title={c.url}
                className="inline-flex items-center gap-1 px-2.5 py-1 hover:bg-muted"
              >
                {c.storeName || c.url} <ExternalLink className="h-3 w-3" />
              </a>
              <button
                type="button"
                title="Copiar link"
                aria-label={`Copiar link de ${c.storeName || "loja"}`}
                onClick={() => {
                  void navigator.clipboard.writeText(c.url);
                  setNotice(`Link de ${c.storeName} copiado.`);
                }}
                className="border-l border-border px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Copy className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Aviso para quando a montagem só trata dos criativos. */
function CreativesOnlyNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-border bg-surface px-4 py-3 text-sm">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      <span>{children}</span>
    </p>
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
        <p><b>Por importar</b> = ainda não está na loja; carregue em «Importar»</p>
        <p className="flex items-center gap-2">
          <span className="h-4 w-4 shrink-0 rounded border border-border opacity-40" />
          <span><b>Esbatido</b> = descartado (fica guardado)</span>
        </p>
        <p><b className="text-warning">Âmbar</b> = os 3 primeiros não são os mais baratos</p>
        <p><b>Imagens</b> acima de 1 MB são reduzidas</p>
        <p><b>Ordem</b> = individuais primeiro, depois coleções pela ordem dos links</p>
        <p className="md:col-start-2"><b>Publicada</b> = marcada à mão depois de publicar</p>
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
  // Acima do visualizador (z-50): um erro ao substituir a imagem tem de se ver ali.
  // No telemóvel fica em cima, para não tapar a lista de carregamentos nem a barra de baixo.
  return (
    <div aria-live="polite" className="fixed right-4 top-40 z-[60] w-[min(26rem,calc(100vw-2rem))] space-y-2 lg:bottom-4 lg:top-auto">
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
  setError,
  setBusy,
  creativesOnly,
}: {
  view: BuildView;
  run: RunFn;
  disabled: boolean;
  setNotice: (s: string | null) => void;
  setError: (s: string | null) => void;
  setBusy: (s: string | null) => void;
  creativesOnly: boolean;
}) {
  const router = useRouter();
  const [links, setLinks] = useState<string[]>([""]);
  const urls = links.map((l) => l.trim()).filter(Boolean).join("\n");
  const info = view.importInfo;
  const [picked, setPicked] = useState<string[]>(() =>
    info.chosen ? info.storeIds.filter((id) => view.otherStores.some((s) => s.id === id)) : view.otherStores.map((s) => s.id),
  );
  const [importing, setImporting] = useState(false);
  const [tplMissing, setTplMissing] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number; message: string } | null>(null);
  const cheapest = view.warnings.find((w) => w.kind === "cheapest");
  const locked = disabled || importing;

  // Produtos de origem pela ordem final (individuais primeiro, depois coleções).
  const products: Array<{ key: string; title: string; imageUrl: string; domain: string }> = [];
  const seen = new Set<string>();
  for (const s of [...view.sources.filter((x) => x.kind === "product"), ...view.sources.filter((x) => x.kind === "collection")]) {
    for (const p of s.products) {
      if (seen.has(p.key)) continue;
      seen.add(p.key);
      products.push({ key: p.key, title: p.title, imageUrl: p.imageUrl, domain: s.domain });
    }
  }
  const itemBy = new Map(info.items.map((i) => [i.sourceKey, i]));
  const doneCount = products.filter((p) => itemBy.get(p.key)?.status === "done").length;
  const todo = products.length - doneCount;
  const waitingCount = products.filter((p) => itemBy.get(p.key)?.status === "awaiting_copy").length;
  const stores = [{ id: view.storeId, name: view.storeName }, ...view.otherStores.filter((s) => picked.includes(s.id))];
  const unread = view.sources.some((s) => !s.fetchedAt);

  function toggleStore(id: string, on: boolean) {
    const next = on ? [...picked, id] : picked.filter((x) => x !== id);
    setPicked(next);
    run("A guardar as lojas", () => setImportSettingsAction({ id: view.id, storeIds: next }));
  }

  async function runImport() {
    if (
      !window.confirm(
        `Importar ${todo || products.length} produtos para ${stores.map((s) => s.name).join(", ")}?\n\n` +
          `Os produtos que já existem só recebem as etiquetas. Se faltarem textos, a app diz o que pedir ao Claude no chat ` +
          `(depois a importação continua sozinha). No fim fica um relatório das alterações para validar. ` +
          `Não feche esta página durante a importação.`,
      )
    )
      return;
    const runId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : String(Date.now());
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", guard);
    setImporting(true);
    setError(null);
    setNotice(null);
    setBusy("A ler os links e a ver o que já existe nas lojas");
    try {
      for (let step = 0; step < 300; step++) {
        const res = await fetch(`/api/collection-builds/${view.id}/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId }),
        });
        const r = (await res.json().catch(() => null)) as
          | (ImportProgressView & { error?: string })
          | null;
        if (!res.ok || !r || r.error) {
          throw new Error(
            r?.error ??
              (res.status === 504
                ? "Um passo demorou demasiado. Carregue outra vez em Importar: continua onde ficou."
                : `A importação parou (erro ${res.status}). Carregue outra vez em Importar para continuar.`),
          );
        }
        setProgress({ done: r.done, total: r.total, message: r.message });
        setBusy(`${r.message} ${r.done}/${r.total} produtos`);
        router.refresh();
        if (!r.more) {
          if (r.awaiting > 0 && !r.errors.length) {
            setNotice(r.message);
          } else if (r.errors.length) {
            setError(
              `${r.errors.length} ${r.errors.length === 1 ? "produto falhou" : "produtos falharam"}: ` +
                r.errors.map((e) => `${e.title}: ${e.error}`).join(" · ") +
                ". Carregue outra vez em Importar para tentar de novo.",
            );
          } else setNotice(r.message);
          break;
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro na importação.");
    } finally {
      window.removeEventListener("beforeunload", guard);
      setImporting(false);
      setBusy(null);
      router.refresh();
    }
  }

  const errorCount = products.filter((p) => itemBy.get(p.key)?.status === "error").length;
  const pct = products.length ? Math.round((doneCount / products.length) * 100) : 0;
  const initials = (name: string) => {
    const words = name.trim().split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
    return (words.length > 1 ? words.map((w) => w[0]).join("") : name.slice(0, 2)).slice(0, 2).toUpperCase();
  };
  const card = "rounded-xl border border-border bg-surface";
  const newTitle = view.sources.find((s) => s.kind === "collection" && s.title)?.title || view.title;

  return (
    <div className="space-y-4">
      <ImportReportPanel view={view} run={run} disabled={disabled || importing} />
      {creativesOnly && (
        <CreativesOnlyNote>
          <b>Esta coleção é só de criativos: nada é criado nas lojas.</b> Só precisa de mexer aqui se quiser importar os
          produtos do concorrente. Nesse caso, cole os links em baixo.
        </CreativesOnlyNote>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          {/* Links do concorrente */}
          <section className={card}>
            <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <Link2 className="h-4 w-4 text-muted-foreground" /> Links do concorrente
                  {view.sources.length > 0 && (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums">{view.sources.length}</span>
                  )}
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Produtos ou coleções, um por linha. Os produtos individuais ficam à frente; as coleções seguem a ordem dos links.
                </p>
              </div>
              {view.sources.length > 0 && (
                <button
                  type="button"
                  disabled={locked}
                  title="Volta a ir buscar os produtos a todos os links da lista"
                  onClick={() => run("A ler outra vez os links", () => refreshSourcesAction(view.id))}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Ler de novo
                </button>
              )}
            </header>

            <div className="space-y-2 px-4 py-3">
              <LinkRows links={links} onChange={setLinks} disabled={locked} />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={locked || !urls.trim()}
                  onClick={() =>
                    run("A ler os links", () => addSourcesAction({ id: view.id, urls }), (r) => {
                      setLinks([""]);
                      const errs = (r.errors as string[]) ?? [];
                      if (errs.length) setNotice(`Links ignorados: ${errs.join(" · ")}`);
                    })
                  }
                  className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
                >
                  Adicionar links
                </button>
              </div>
            </div>

            {view.sources.length > 0 && (
              <ul className="divide-y divide-border border-t border-border">
                {view.sources.map((s, i) => (
                  <li key={s.id} className="group px-4 py-2.5">
                    <div className="flex items-center gap-3 text-sm">
                      <span className="w-4 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                      <span
                        className={cn(
                          "shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                          s.kind === "product" ? "bg-accent/10 text-accent" : "bg-muted text-foreground",
                        )}
                      >
                        {s.kind === "product" ? "Produto" : "Coleção"}
                      </span>
                      <a
                        href={s.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-w-0 flex-1 items-center gap-1 hover:underline"
                        title={s.url}
                      >
                        <span className="truncate">
                          <span className="text-muted-foreground">{s.domain}/</span>
                          {s.handle}
                          {s.title && <span className="text-muted-foreground"> · «{s.title}»</span>}
                        </span>
                        <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
                      </a>
                      <span
                        className={cn(
                          "shrink-0 text-xs tabular-nums",
                          s.error ? "text-negative" : s.fetchedAt ? "text-muted-foreground" : "text-warning",
                        )}
                      >
                        {s.error ? "Erro" : s.fetchedAt ? `${s.products.length} produtos` : "por ler"}
                      </span>
                      <div className="flex shrink-0 gap-0.5">
                        <IconButton
                          label="Subir"
                          className="border-transparent"
                          disabled={locked || i === 0}
                          onClick={() => run("A mover", () => moveSourceAction({ id: view.id, linkId: s.id, dir: -1 }))}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </IconButton>
                        <IconButton
                          label="Descer"
                          className="border-transparent"
                          disabled={locked || i === view.sources.length - 1}
                          onClick={() => run("A mover", () => moveSourceAction({ id: view.id, linkId: s.id, dir: 1 }))}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </IconButton>
                        <IconButton
                          label="Retirar"
                          className="border-transparent hover:text-negative"
                          disabled={locked}
                          onClick={() => run("A retirar", () => removeSourceAction({ id: view.id, linkId: s.id }))}
                        >
                          <X className="h-3.5 w-3.5" />
                        </IconButton>
                      </div>
                    </div>
                    {s.error && (
                      <p className="ml-7 mt-1.5 flex items-start gap-1.5 rounded-md bg-negative/10 px-2 py-1 text-xs text-negative">
                        <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" /> {s.error}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Produtos a importar */}
          <section className={card}>
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Package className="h-4 w-4 text-muted-foreground" /> Produtos
                {products.length > 0 && (
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums">{products.length}</span>
                )}
              </h2>
              {products.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  {stores.map((s) => (
                    <span key={s.id} className="inline-flex items-center gap-1">
                      <span className="rounded bg-muted px-1 font-semibold text-foreground">{initials(s.name)}</span>
                      {s.name}
                    </span>
                  ))}
                </div>
              )}
            </header>
            {products.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                {unread ? "Os links ainda não foram lidos." : "Adicione links para ver aqui os produtos."}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {products.map((p, i) => {
                  const it = itemBy.get(p.key);
                  const status = !it
                    ? "Por importar"
                    : it.status === "done"
                      ? it.existing
                        ? "Já existia"
                        : "Importado"
                      : it.status === "error"
                        ? "Erro"
                        : it.status === "awaiting_copy"
                          ? "À espera do texto"
                          : "Em curso";
                  return (
                    <li key={p.key} className="px-4 py-2">
                      <div className="flex items-center gap-3 text-sm">
                        <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                        {p.imageUrl ? (
                          <img
                            src={`${p.imageUrl}${p.imageUrl.includes("?") ? "&" : "?"}width=96`}
                            alt=""
                            className="h-10 w-10 shrink-0 rounded-md object-cover"
                          />
                        ) : (
                          <span className="h-10 w-10 shrink-0 rounded-md bg-muted" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{it?.title || p.title}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {p.domain}
                            {it?.jel ? ` · ${it.jel}` : ""}
                          </p>
                        </div>
                        <div className="hidden shrink-0 gap-1 sm:flex">
                          {stores.map((s) => {
                            const ok = it?.storeIds.includes(s.id);
                            return (
                              <span
                                key={s.id}
                                title={ok ? `Está em ${s.name}` : `Ainda não está em ${s.name}`}
                                className={cn(
                                  "inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1 text-[10px] font-semibold",
                                  ok ? "bg-positive/15 text-positive" : "bg-muted text-muted-foreground",
                                )}
                              >
                                {initials(s.name)}
                              </span>
                            );
                          })}
                        </div>
                        <span
                          className={cn(
                            "w-[7.5rem] shrink-0 rounded-full px-2 py-0.5 text-center text-[11px] font-medium",
                            status === "Erro"
                              ? "bg-negative/10 text-negative"
                              : status === "Por importar"
                                ? "bg-muted text-muted-foreground"
                                : status === "À espera do texto"
                                  ? "bg-warning/10 text-warning"
                                  : status === "Em curso"
                                    ? "bg-accent/10 text-accent"
                                    : "bg-positive/10 text-positive",
                          )}
                        >
                          {status}
                        </span>
                      </div>
                      {it?.status === "error" && it.error && (
                        <p className="ml-[4.25rem] mt-1 flex items-start gap-1.5 text-xs text-negative">
                          <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" /> {it.error}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {view.plan.length > 0 && (
            <section className={card}>
              <header className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold">Ordem na coleção em {view.storeName}</h2>
              </header>
              {cheapest && cheapest.kind === "cheapest" && (
                <p className="mx-4 mt-3 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-sm text-warning">
                  Os 3 primeiros não são os 3 mais baratos. Mais baratos fora do topo nas posições {cheapest.positions.join(", ")}.
                </p>
              )}
              <ol className="divide-y divide-border">
                {view.plan.map((p, i) => (
                  <li key={p.productId} className="flex items-center gap-3 px-4 py-2 text-sm">
                    <span className="w-5 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                    {p.imageUrl ? (
                      <img
                        src={`${p.imageUrl}${p.imageUrl.includes("?") ? "&" : "?"}width=96`}
                        alt=""
                        className="h-10 w-10 rounded-md object-cover"
                      />
                    ) : (
                      <span className="h-10 w-10 rounded-md bg-muted" />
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
            </section>
          )}
        </div>

        {/* Painel de importação */}
        <aside className={cn(card, "space-y-4 p-4 lg:sticky lg:top-4")}>
          <div>
            <h2 className="text-sm font-semibold">Importação</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {info.collectionTag ? (
                <>
                  Entra em <b className="text-foreground">«{info.collectionTitle}»</b> ({info.collectionTag})
                </>
              ) : (
                <>
                  Cria a coleção <b className="text-foreground">«{newTitle}»</b> ({view.tag}), com o nome da coleção de origem
                </>
              )}
              . Para usar uma coleção que já tem, cole o link no cabeçalho.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              ["Produtos", products.length, ""],
              ["Importados", doneCount, doneCount > 0 ? "text-positive" : ""],
              ["Faltam", todo, ""],
            ].map(([label, n, tone]) => (
              <div key={label as string} className="rounded-lg bg-muted/60 px-2 py-2">
                <p className={cn("text-lg font-semibold tabular-nums", tone as string)}>{n}</p>
                <p className="text-[11px] text-muted-foreground">{label}</p>
              </div>
            ))}
          </div>
          {products.length > 0 && (
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-positive transition-all" style={{ width: `${pct}%` }} />
            </div>
          )}

          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Store className="h-3.5 w-3.5" /> Lojas
            </p>
            <div className="flex flex-wrap gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent/10 px-2.5 py-1 text-xs font-medium">
                <Check className="h-3 w-3 text-accent" /> {view.storeName}
                <span className="text-[10px] font-normal text-muted-foreground">base</span>
              </span>
              {view.otherStores.map((s) => {
                const on = picked.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={on}
                    disabled={locked}
                    onClick={() => toggleStore(s.id, !on)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60",
                      on
                        ? "border-accent bg-accent/10 text-foreground"
                        : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                    )}
                  >
                    {on && <Check className="h-3 w-3 text-accent" />}
                    {s.name}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              O produto é criado primeiro em {view.storeName} e as outras lojas usam as imagens dela. Para outra loja base, crie a
              pasta com essa loja como principal.
            </p>
          </div>

          <TemplatePicker
            view={view}
            stores={stores}
            disabled={locked}
            run={run}
            setError={setError}
            onMissing={setTplMissing}
          />

          {!importing && tplMissing.length > 0 && (
            <p className="flex items-start gap-1.5 rounded-lg bg-negative/10 px-3 py-2 text-xs text-negative">
              <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" />
              Falta escolher a product page em {tplMissing.join(", ")}.
            </p>
          )}
          {!importing && waitingCount > 0 && (
            <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              <b>
                Faltam os textos de {waitingCount} {waitingCount === 1 ? "produto" : "produtos"}.
              </b>{" "}
              No chat do Claude, peça: <b>«escreve os textos da {view.tag}»</b>. Quando ele acabar, a importação continua sozinha no servidor.
            </p>
          )}
          {!importing && errorCount > 0 && (
            <p className="flex items-start gap-1.5 rounded-lg bg-negative/10 px-3 py-2 text-xs text-negative">
              <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" />
              {errorCount} {errorCount === 1 ? "produto com erro" : "produtos com erro"}. Carregue outra vez em Importar para tentar de
              novo.
            </p>
          )}
          {importing && (
            <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              A importar. Não feche esta página: se fechar, carregue outra vez em Importar e continua onde ficou.
            </p>
          )}

          <button
            type="button"
            disabled={locked || view.sources.length === 0 || tplMissing.length > 0}
            onClick={() => void runImport()}
            className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-accent-foreground disabled:opacity-50"
          >
            {importing
              ? `A importar… ${progress ? `${progress.done}/${progress.total}` : ""}`
              : todo === 0 && products.length > 0
                ? "Importar de novo (atualizar coleções)"
                : `Importar ${todo || ""} produtos para ${stores.length} ${stores.length === 1 ? "loja" : "lojas"}`}
          </button>

          <details className="group text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none font-medium hover:text-foreground">O que acontece ao importar</summary>
            <p className="mt-2 leading-relaxed">
              Para cada produto: o Claude do chat escreve título, descrição, SEO e opções na língua de cada loja (sem custos); a app
              cria o produto com preços em x4,95/x9,95, cada cor ligada à sua imagem, código JEL, etiquetas 10DESCONTO e{" "}
              {info.collectionTag || view.tag}, ativo em todos os canais. No fim põe tudo na coleção pela ordem dos links. Os
              produtos que já existem só recebem as etiquetas. No fim, a app lê os produtos de volta, verifica-os contra estas
              regras e mostra o relatório para validar. Também se pode pedir no grupo Chefe JEL do WhatsApp, enviando o link da
              coleção.
            </p>
          </details>
        </aside>
      </div>
    </div>
  );
}

type TemplatesData = Array<{
  storeId: string;
  storeName: string;
  templates: Array<{ suffix: string; name: string; count: number }>;
  error: string;
}>;

/**
 * Product page dos produtos novos, por loja. Lista como no editor do tema
 * (nome e quantos produtos tem atribuídos). Escolher na loja principal aplica a
 * mesma nas outras lojas onde existe; onde não existe, escolhe-se outra.
 */
function TemplatePicker({
  view,
  stores,
  disabled,
  run,
  setError,
  onMissing,
}: {
  view: BuildView;
  stores: Array<{ id: string; name: string }>;
  disabled: boolean;
  run: RunFn;
  setError: (s: string | null) => void;
  onMissing: (names: string[]) => void;
}) {
  const baseId = view.storeId;
  const [sel, setSel] = useState<Record<string, string | null>>(() => ({ ...view.importInfo.templates }));
  const [data, setData] = useState<TemplatesData | null>(null);
  const [loading, setLoading] = useState(false);
  const [same, setSame] = useState(true);
  const [open, setOpen] = useState(false);
  const listOf = (id: string) => data?.find((d) => d.storeId === id)?.templates ?? [];
  const nameOf = (suffix: string | null | undefined) => (suffix === "" ? "Default product" : suffix ?? "");

  // Lojas sem product page válida, quando já há escolha na loja principal.
  const missing =
    data && typeof sel[baseId] === "string"
      ? stores.filter((s) => {
          const v = sel[s.id];
          return typeof v !== "string" || !listOf(s.id).some((t) => t.suffix === v);
        })
      : [];
  const missingKey = missing.map((s) => s.name).join("|");
  useEffect(() => onMissing(missingKey ? missingKey.split("|") : []), [missingKey, onMissing]);

  async function load() {
    setOpen(true);
    if (data || loading) return;
    setLoading(true);
    setError(null);
    try {
      const r = await productTemplatesAction(view.id);
      if ("error" in r && r.error) throw new Error(r.error);
      setData((r as { stores: TemplatesData }).stores);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível ler as product pages.");
    } finally {
      setLoading(false);
    }
  }

  function save(next: Record<string, string | null>) {
    setSel(next);
    run("A guardar a product page", () => setImportSettingsAction({ id: view.id, templates: next }));
  }

  function pickBase(suffix: string) {
    const next: Record<string, string | null> = { ...sel, [baseId]: suffix };
    if (same) {
      for (const s of stores) {
        if (s.id === baseId) continue;
        next[s.id] = listOf(s.id).some((t) => t.suffix === suffix) ? suffix : null;
      }
    }
    save(next);
  }

  const chosenSummary = stores
    .filter((s) => typeof sel[s.id] === "string")
    .map((s) => `${s.name}: ${nameOf(sel[s.id])}`);
  const others = stores.filter((s) => s.id !== baseId);
  const base = data?.find((d) => d.storeId === baseId);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Package className="h-3.5 w-3.5" /> Product page
        </p>
        <button
          type="button"
          onClick={() => (open ? setOpen(false) : void load())}
          className="text-xs font-medium text-accent hover:underline"
        >
          {open ? "Fechar" : chosenSummary.length ? "Alterar" : "Escolher"}
        </button>
      </div>

      {!open && (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {chosenSummary.length
            ? chosenSummary.join(" · ")
            : "Automática: a da última product page usada num produto 10DESCONTO de cada loja."}
        </p>
      )}

      {open && loading && <p className="text-xs text-muted-foreground">A ler as product pages das lojas…</p>}

      {open && data && (
        <div className="space-y-3">
          <div className="space-y-1">
            <p className="text-[11px] text-muted-foreground">
              {view.storeName} <span className="opacity-70">(base)</span>
            </p>
            {base?.error && <p className="text-[11px] text-warning">{base.error}</p>}
            <ul className="max-h-64 space-y-1 overflow-y-auto pr-1">
              {(base?.templates ?? []).map((t) => {
                const on = sel[baseId] === t.suffix;
                return (
                  <li key={t.suffix || "_default"}>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => pickBase(t.suffix)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors disabled:opacity-60",
                        on ? "border-accent bg-accent/10" : "border-border hover:bg-muted",
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border",
                          on ? "border-accent bg-accent" : "border-muted-foreground/50",
                        )}
                      >
                        {on && <Check className="h-2.5 w-2.5 text-accent-foreground" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium">{t.name}</span>
                        <span className="block text-[11px] text-muted-foreground">
                          Atribuída a {t.count} {t.count === 1 ? "produto" : "produtos"}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {others.length > 0 && (
            <>
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={same} disabled={disabled} onChange={(e) => setSame(e.target.checked)} />
                Usar a mesma nas outras lojas
              </label>
              <div className="space-y-2">
                {others.map((s) => {
                  const list = listOf(s.id);
                  const err = data.find((d) => d.storeId === s.id)?.error ?? "";
                  const v = sel[s.id];
                  const valid = typeof v === "string" && list.some((t) => t.suffix === v);
                  const wanted = sel[baseId];
                  return (
                    <div key={s.id} className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="w-24 shrink-0 truncate text-xs" title={s.name}>
                          {s.name}
                        </span>
                        <select
                          aria-label={`Product page de ${s.name}`}
                          value={valid ? (v as string) : ""}
                          disabled={disabled || list.length === 0}
                          onChange={(e) => save({ ...sel, [s.id]: e.target.value === "__none" ? null : e.target.value })}
                          className={cn(
                            "min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-xs",
                            !valid && typeof wanted === "string" ? "border-negative" : "border-border",
                          )}
                        >
                          {!valid && <option value="">Escolher…</option>}
                          {list.map((t) => (
                            <option key={t.suffix || "_default"} value={t.suffix}>
                              {t.name} · {t.count} {t.count === 1 ? "produto" : "produtos"}
                            </option>
                          ))}
                        </select>
                      </div>
                      {err && <p className="pl-[6.5rem] text-[11px] text-warning">{err}</p>}
                      {!valid && typeof wanted === "string" && !err && (
                        <p className="pl-[6.5rem] text-[11px] text-negative">
                          «{nameOf(wanted)}» não existe nesta loja. Escolha outra.
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
          {chosenSummary.length > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => save(Object.fromEntries(stores.map((s) => [s.id, null])))}
              className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
            >
              Voltar ao automático
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type ImportProgressView = {
  more: boolean;
  done: number;
  total: number;
  message: string;
  awaiting: number;
  errors: Array<{ title: string; error: string }>;
};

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
type Show = "all" | "chosen" | "best" | "notes" | "square" | "discarded";

/** Nome do zip quando se descarregam só as imagens de um filtro. */
const ZIP_SUFFIX: Record<Show, string> = {
  all: "todos-os-criativos",
  chosen: "criativos",
  best: "best-seller",
  notes: "com-comentario",
  square: "nao-1x1",
  discarded: "descartados",
};

function CreativesTab({
  view,
  creatives,
  run,
  disabled: readOnly,
  setError,
  setBusy,
  setNotice,
  onChosen,
  onUploaded,
}: {
  view: BuildView;
  creatives: Asset[];
  run: RunFn;
  disabled: boolean;
  setError: (s: string | null) => void;
  setBusy: (s: string | null) => void;
  setNotice: (s: string | null) => void;
  onChosen: (n: number) => void;
  onUploaded: () => void;
}) {
  /** Com os criativos marcados como OK, a escolha fica bloqueada até reabrir. */
  const locked = !!view.creativesOkAt;
  const disabled = readOnly || locked;
  const [items, setItems] = useState<LocalAsset[]>(() => [...creatives].sort((a, b) => rankAsset(a) - rankAsset(b)));
  const [show, setShow] = useState<Show>("all");
  const [exporting, setExporting] = useState(false);
  /**
   * Visualizador aberto. `held`: imagens que passaram a 1:1 com ele aberto; continuam
   * na lista até fechar, para o visualizador não saltar para outra imagem.
   */
  const [viewer, setViewer] = useState<{ index: number; held: string[] } | null>(null);
  /** Imagens selecionadas para descarregar; null = fora do modo de seleção. */
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [replacing, setReplacing] = useState<ReadonlySet<string>>(new Set());
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);
  /** Abre o visualizador já no campo do comentário. */
  const [focusNote, setFocusNote] = useState(false);
  const openViewer = (i: number, note = false) => {
    setFocusNote(note);
    setViewer((cur) => ({ index: i, held: cur?.held ?? [] }));
  };

  // Imagens novas vindas do servidor entram no fim, sem mexer na ordem atual.
  // Se um ficheiro foi substituído (noutro separador ou por outra pessoa), entra só o ficheiro novo.
  const idsKey = creatives.map((a) => `${a.id}:${a.version}:${a.width}x${a.height}`).join(",");
  const [seenKey, setSeenKey] = useState(idsKey);
  if (idsKey !== seenKey) {
    setSeenKey(idsKey);
    const known = new Set(items.map((a) => a.id));
    const server = new Map(creatives.map((a) => [a.id, a]));
    setItems([
      ...items.flatMap((a) => {
        const s = server.get(a.id);
        if (!s) return [];
        const { version, originalName, size, width, height } = s;
        return [{ ...a, version, originalName, size, width, height }];
      }),
      ...creatives.filter((a) => !known.has(a.id)),
    ]);
  }

  const live = items.filter((a) => a.state !== "discarded");
  const chosenCount = items.filter((a) => a.state === "chosen").length;
  const discarded = items.length - live.length;
  const bestCount = live.filter((a) => a.bestSeller).length;
  const noteCount = items.filter((a) => a.note.trim()).length;
  /** Cópias a mais da mesma imagem (mesmo nome e tamanho). */
  const dupCount = items.length - new Set(items.map((a) => `${a.originalName}|${a.size}`)).size;
  /** Criativos que não estão em 1:1 (mais de 1% de diferença entre largura e altura). */
  // As dos pedidos já vêm num dos formatos pedidos.
  const notSquare = (a: LocalAsset) => !a.generated && isNotSquare(a);
  const wrongRatio = live.filter(notSquare);
  const wrongChosen = wrongRatio.filter((a) => a.state === "chosen").length;
  const filter: Show = locked ? "chosen" : show;
  const visible =
    filter === "chosen"
      ? items.filter((a) => a.state === "chosen").sort((a, b) => rankAsset(a) - rankAsset(b))
      : filter === "best"
        ? live.filter((a) => a.bestSeller)
        : filter === "notes"
          ? items.filter((a) => a.note.trim())
          : filter === "square"
            ? live.filter((a) => notSquare(a) || viewer?.held.includes(a.id)).sort((a, b) => topRank(a) - topRank(b))
            : filter === "discarded"
              ? items.filter((a) => a.state === "discarded")
              : [...live].sort((a, b) => topRank(a) - topRank(b));
  /** Com a escolha bloqueada: os que não foram escolhidos (e não descartados) aparecem à parte. */
  const outside = locked ? live.filter((a) => a.state !== "chosen") : [];
  const viewList = [...visible, ...outside];
  // A imagem aberta saiu da lista (por exemplo, a última foi descartada): fecha mesmo, e larga as retidas.
  if (viewer && !viewList[viewer.index]) setViewer(null);
  useEffect(() => onChosen(chosenCount), [chosenCount, onChosen]);
  const pickedList = picked ? items.filter((a) => picked.has(a.id)) : [];
  const allPicked = viewList.length > 0 && viewList.every((a) => picked?.has(a.id));
  const togglePick = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur ?? []);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  /** Seleciona tudo o que está à vista, ou retira-o se já estiver tudo selecionado. */
  const togglePickAll = () =>
    setPicked((cur) => {
      const next = new Set(cur ?? []);
      for (const a of viewList) {
        if (allPicked) next.delete(a.id);
        else next.add(a.id);
      }
      return next;
    });
  const renderCard = (a: LocalAsset, i: number) => (
            <li
              key={a.id}
              className={cn(
                "relative overflow-hidden rounded-lg border bg-surface",
                a.state === "chosen" && !a.bestSeller && "border-2 border-accent",
                a.state === "candidate" && !a.bestSeller && "border-border",
                a.state === "discarded" && "border-border opacity-40",
                picked?.has(a.id) && "opacity-100 ring-2 ring-foreground ring-offset-2 ring-offset-background",
              )}
              style={a.bestSeller ? { borderWidth: 3, borderColor: GOLD } : undefined}
            >
              <button
                type="button"
                className="relative block w-full"
                onClick={() => (picked ? togglePick(a.id) : openViewer(i))}
                aria-label={picked ? `Selecionar ${a.originalName || "imagem"} para descarregar` : `Ver em grande: ${a.originalName || "imagem"}`}
                aria-pressed={picked ? picked.has(a.id) : undefined}
              >
                <img
                  src={assetSrc(a, 400)}
                  alt={a.originalName}
                  loading="lazy"
                  className="aspect-square w-full bg-muted object-cover"
                />
                {(a.check === "passa" || a.check === "rever") && (
                  <span title={a.checkNote || undefined} className={cn("absolute left-1.5 top-1.5 rounded-full border bg-surface px-2 py-0.5 text-xs font-medium", a.check === "rever" ? "border-warning/50 text-warning" : "border-border text-muted-foreground")}>
                    {a.check === "rever" ? "Rever" : "Passa"}
                  </span>
                )}
                {picked && (
                  <span
                    aria-hidden
                    className={cn(
                      "absolute bottom-2 left-2 flex h-6 w-6 items-center justify-center rounded-md border-2",
                      picked.has(a.id) ? "border-foreground bg-foreground text-background" : "border-border bg-surface",
                    )}
                  >
                    {picked.has(a.id) && <Check className="h-4 w-4" />}
                  </span>
                )}
                {replacing.has(a.id) && (
                  <span className="absolute inset-0 flex items-center justify-center gap-1.5 bg-background/75 text-xs font-medium">
                    <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> A substituir…
                  </span>
                )}
              </button>
              <button
                type="button"
                title={a.bestSeller ? "Retirar best seller" : "Marcar como best seller"}
                aria-label="Best seller"
                aria-pressed={a.bestSeller}
                disabled={disabled}
                onClick={(e) => {
                  e.preventDefault();
                  void toggleStar(a);
                }}
                className="absolute right-1.5 top-1.5 rounded-full border border-border bg-surface p-1.5"
              >
                <Star className="h-4 w-4" style={a.bestSeller ? { color: GOLD, fill: GOLD } : undefined} />
              </button>
              <button
                type="button"
                title={a.winningHunter ? `${WH_TITLE} (clique para retirar)` : "Marcar como validado pelo WinningHunter (gasto > 1000 €)"}
                aria-label="WinningHunter"
                aria-pressed={a.winningHunter}
                disabled={readOnly}
                onClick={(e) => {
                  e.preventDefault();
                  void toggleWinning(a);
                }}
                className={cn(
                  "absolute right-10 top-1.5 rounded-full border bg-surface p-1 transition",
                  a.winningHunter ? "border-positive ring-2 ring-positive/40" : "border-border opacity-50 grayscale hover:opacity-100 hover:grayscale-0",
                )}
              >
                <img src={WH_ICON} alt="" className="h-5 w-5 rounded-full" />
              </button>
              <button
                type="button"
                title={a.note ? "Editar comentário" : "Comentar (o que fazer a esta imagem)"}
                aria-label="Comentário"
                disabled={readOnly}
                onClick={() => openViewer(i, true)}
                className={cn(
                  "absolute left-1.5 top-1.5 rounded-full border p-1.5",
                  a.note ? "border-warning bg-warning text-white" : "border-border bg-surface",
                )}
              >
                <MessageSquare className="h-4 w-4" />
              </button>
              <div className="flex flex-wrap items-center gap-1 p-2">
                <StateButtons a={a} chosenFull={chosenCount >= MAX_CHOSEN} disabled={disabled} onState={setState} />
                <button
                  type="button"
                  title="Descarregar esta imagem"
                  aria-label="Descarregar"
                  onClick={() => downloadOne(a)}
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    title="Substituir esta imagem (mantém a escolha, o best seller, o WinningHunter e o comentário)"
                    aria-label="Substituir imagem"
                    disabled={replacing.has(a.id)}
                    onClick={() => askReplace(a)}
                    className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                  >
                    <ImageUp className="h-3.5 w-3.5" />
                  </button>
                )}
                {notSquare(a) && (
                  <span
                    title={`Não está em 1:1 (${a.width}×${a.height})`}
                    className="ml-auto rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-semibold text-warning tabular-nums"
                  >
                    {a.width}×{a.height}
                  </span>
                )}
                <span className={cn("text-[11px] text-muted-foreground tabular-nums", !notSquare(a) && "ml-auto")}>
                  {kb(a.size)}
                </span>
              </div>
              {a.note && (
                <button
                  type="button"
                  onClick={() => openViewer(i, true)}
                  title={a.note}
                  className="mx-2 mb-2 flex w-[calc(100%-1rem)] items-start gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-left text-xs"
                >
                  <MessageSquare className="mt-0.5 h-3 w-3 shrink-0 text-warning" />
                  <span className="line-clamp-2">{a.note}</span>
                </button>
              )}
            </li>
  );
  const emptyMsg: Record<Show, string> = {
    all: "Todos os criativos estão descartados.",
    chosen: "Ainda não escolheu nenhum criativo.",
    best: "Nenhum criativo marcado como best seller.",
    notes: "Nenhum criativo com comentário.",
    square: "Todos os criativos estão em 1:1.",
    discarded: "Nada descartado.",
  };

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

  async function toggleWinning(a: LocalAsset) {
    patch(a.id, { winningHunter: !a.winningHunter });
    const r = await toggleWinningHunterAction(a.id);
    if ("error" in r && r.error) {
      patch(a.id, { winningHunter: a.winningHunter });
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

  /** O comentário pode ser escrito mesmo com os criativos OK (é para quem trabalha a imagem). */
  async function saveNote(a: LocalAsset, note: string) {
    const value = note.trim();
    if (value === a.note.trim()) return;
    const before = a.note;
    patch(a.id, { note: value });
    const r = await setAssetNoteAction({ assetId: a.id, note: value });
    if ("error" in r && r.error) {
      patch(a.id, { note: before });
      setError(r.error);
    }
  }

  function askReplace(a: LocalAsset) {
    replaceTarget.current = a.id;
    replaceInput.current?.click();
  }

  /** Troca só o ficheiro: a escolha e as marcações ficam como estão, mesmo com os criativos OK. */
  async function replaceWith(id: string, file: File) {
    setError(null);
    setNotice(null);
    setReplacing((cur) => new Set(cur).add(id));
    try {
      const next = await replaceFile(id, { blob: file, name: file.name });
      patch(id, next);
      setViewer((cur) => cur && { ...cur, held: [...cur.held, id] });
      setNotice("Imagem substituída. As marcações ficaram iguais.");
      onUploaded();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível substituir a imagem.");
    } finally {
      setReplacing((cur) => {
        const next = new Set(cur);
        next.delete(id);
        return next;
      });
    }
  }

  /** Carrega em segundo plano (progresso no canto); pode continuar a escolher entretanto. */
  function upload(files: PendingFile[]) {
    setError(null);
    startUpload(view.id, view.tag, files);
  }

  // Ctrl+V / Cmd+V em qualquer ponto do separador: cola imagens como criativos.
  useEffect(() => {
    if (disabled) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f);
      if (!files.length) return;
      e.preventDefault();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      setError(null);
      startUpload(
        view.id,
        view.tag,
        files.map((f, i) => ({
          blob: f,
          name: f.name && f.name !== "image.png" ? f.name : `colado-${stamp}-${i + 1}.${extFor(f.type)}`,
        })),
      );
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [disabled, view.id, view.tag, setError]);

  /** Descarrega num zip as imagens dadas. */
  async function exportZip(list: LocalAsset[], suffix = "criativos") {
    // Só imagens fora de 1:1: foram pedidas de propósito (para as trabalhar), não é preciso avisar.
    const onlyWrong = suffix === ZIP_SUFFIX.square && list.every(notSquare);
    if (!onlyWrong && !confirmSquare(list)) return;
    setError(null);
    setExporting(true);
    try {
      const r = await downloadChosenZip(
        view.tag,
        list,
        (d, t) => setBusy(`A preparar o zip (${d}/${t})`),
        `${view.tag}-${suffix}.zip`,
      );
      setNotice(downloadMessage(r));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao exportar.");
    } finally {
      setBusy(null);
      setExporting(false);
    }
  }

  const selectButton = !picked && items.length > 0 && (
    <button
      type="button"
      onClick={() => setPicked(new Set())}
      title="Escolher à mão que imagens descarregar"
      className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium hover:bg-muted"
    >
      <CheckSquare className="h-4 w-4" /> Selecionar
    </button>
  );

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
      <input
        ref={replaceInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          const id = replaceTarget.current;
          e.target.value = "";
          if (file && id) void replaceWith(id, file);
        }}
      />
      {locked && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-positive/40 bg-positive/5 px-4 py-3 text-sm">
          <Lock className="h-4 w-4 shrink-0 text-positive" />
          <p className="min-w-0 flex-1">
            <b>{chosenCount} criativos OK, prontos a carregar.</b>{" "}
            <span className="text-muted-foreground">
              Marcados em {new Date(view.creativesOkAt!).toLocaleString("pt-PT")}. A escolha fica bloqueada; para mudar, reabra.
            </span>
          </p>
          {!readOnly && (
            <button
              type="button"
              onClick={() => run("A reabrir os criativos", () => setCreativesOkAction({ id: view.id, ok: false }))}
              className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-medium hover:bg-muted"
            >
              Reabrir
            </button>
          )}
          {selectButton}
          <button
            type="button"
            disabled={exporting || live.length === 0}
            onClick={() => void exportZip(live, "todos-os-criativos")}
            title="Todos os criativos menos os descartados (escolhidos primeiro)"
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60"
          >
            <Download className="h-4 w-4" /> Todos ({live.length})
          </button>
          <button
            type="button"
            disabled={exporting || chosenCount === 0}
            onClick={() => void exportZip(items.filter((a) => a.state === "chosen"))}
            className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-60"
          >
            <Download className="h-4 w-4" /> Descarregar {chosenCount} (máx. 1 MB cada)
          </button>
        </div>
      )}
      {items.length === 0 && !locked ? (
        <DropZone
          label="Arraste para aqui os criativos desta coleção, ou cole com Ctrl+V (acima de 1 MB são reduzidos)."
          buttonLabel="Carregar criativos"
          disabled={disabled}
          onFiles={(f) => void upload(f)}
        />
      ) : null}
      {!locked && items.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ["all", "Todos", live.length],
                ["chosen", "Escolhidos", `${chosenCount}/${MAX_CHOSEN}`],
                ["best", "Best seller", bestCount],
                ["notes", "Com comentário", noteCount],
                ["square", "Não 1:1", wrongRatio.length],
                ["discarded", "Descartados", discarded],
              ] as Array<[Show, string, number | string]>
            ).map(([key, label, n]) => (
              <button
                key={key}
                type="button"
                aria-pressed={show === key}
                onClick={() => {
                  setShow(key);
                  setViewer(null);
                }}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-medium",
                  show === key ? "border-foreground bg-foreground text-background" : "border-border bg-surface hover:bg-muted",
                  key === "chosen" && chosenCount === MAX_CHOSEN && show !== key && "text-positive",
                  key === "square" && wrongRatio.length > 0 && show !== key && "border-warning/50 text-warning",
                )}
              >
                {label}
                <span className={cn("text-xs tabular-nums", show === key ? "opacity-70" : "text-muted-foreground")}>{n}</span>
              </button>
            ))}
            <span className="flex-1" />
            <DropZone compact label="" buttonLabel="Adicionar criativos" disabled={disabled} onFiles={(f) => void upload(f)} />
            {selectButton}
            {show !== "all" && show !== "chosen" && visible.length > 0 && (
              <button
                type="button"
                disabled={exporting}
                onClick={() => void exportZip(visible, ZIP_SUFFIX[show])}
                title="Só as imagens deste filtro; cada uma fica com menos de 1 MB"
                className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
              >
                <Download className="h-4 w-4" /> Descarregar só {visible.length === 1 ? "esta" : "estas"} ({visible.length})
              </button>
            )}
            <button
              type="button"
              disabled={exporting || live.length === 0}
              onClick={() => void exportZip(live, "todos-os-criativos")}
              title="Todos os criativos menos os descartados (escolhidos primeiro); cada imagem fica com menos de 1 MB"
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60"
            >
              <Download className="h-4 w-4" /> Descarregar todos ({live.length})
            </button>
            <button
              type="button"
              disabled={exporting || chosenCount === 0}
              onClick={() => void exportZip(items.filter((a) => a.state === "chosen"))}
              title="Pela ordem, best seller primeiro; cada imagem fica com menos de 1 MB"
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60"
            >
              <Download className="h-4 w-4" /> Descarregar {chosenCount} escolhidos
            </button>
          </div>
          {dupCount > 0 && !readOnly && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-2.5 text-sm">
              <p className="min-w-0 flex-1">
                <b>
                  {dupCount} {dupCount === 1 ? "imagem repetida" : "imagens repetidas"}
                </b>{" "}
                <span className="text-muted-foreground">
                  (mesmo ficheiro carregado mais de uma vez). Fica uma de cada, com o que já marcou.
                </span>
              </p>
              <button
                type="button"
                onClick={() =>
                  run(
                    "A remover duplicados",
                    () => removeDuplicatesAction(view.id),
                    (r) => {
                      const n = Number(r.removed ?? 0);
                      setNotice(`${n} ${n === 1 ? "duplicado removido" : "duplicados removidos"}.`);
                    },
                  )
                }
                className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-medium hover:bg-muted"
              >
                Remover duplicados
              </button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Clique numa imagem para a ver em grande. No visualizador: Espaço escolhe, S marca best seller, D descarta, C comenta, ← → muda de imagem.
            Para trocar uma imagem sem perder as marcações, use o botão de substituir.
            Use o balão para deixar um comentário quando a imagem precisa de ser trabalhada (por exemplo, «pôr em 1:1»).
          </p>
        </>
      )}
      {picked && (
        <div className="sticky top-24 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2.5 text-sm shadow-lg lg:top-16">
          <p className="min-w-0 flex-1 basis-40" aria-live="polite">
            <b className="tabular-nums">
              {pickedList.length} {pickedList.length === 1 ? "imagem selecionada" : "imagens selecionadas"}
            </b>{" "}
            <span className="hidden text-muted-foreground sm:inline">Clique nas imagens que quer descarregar.</span>
          </p>
          <button
            type="button"
            disabled={viewList.length === 0}
            onClick={togglePickAll}
            className="rounded-lg border border-border px-3 py-1.5 font-medium hover:bg-muted disabled:opacity-60"
          >
            {allPicked ? "Limpar seleção" : `Selecionar todas (${viewList.length})`}
          </button>
          <button
            type="button"
            onClick={() => setPicked(null)}
            className="rounded-lg border border-border px-3 py-1.5 font-medium hover:bg-muted"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={exporting || pickedList.length === 0}
            onClick={() => void exportZip(pickedList, "selecionados")}
            className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 font-medium text-accent-foreground disabled:opacity-60"
          >
            <Download className="h-4 w-4" /> Descarregar {pickedList.length}
          </button>
        </div>
      )}
      {wrongRatio.length > 0 && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-4 py-2.5 text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>
            <b>
              {wrongRatio.length} {wrongRatio.length === 1 ? "criativo não está" : "criativos não estão"} em 1:1
            </b>
            {wrongChosen > 0 && ` (${wrongChosen} ${wrongChosen === 1 ? "escolhido" : "escolhidos"})`}.{" "}
            <span className="text-muted-foreground">
              Estão marcados com o tamanho a amarelo. Corte-os para quadrado antes de carregar nos anúncios.
            </span>
          </span>
          {!locked && show !== "square" && (
            <button
              type="button"
              onClick={() => {
                setShow("square");
                setViewer(null);
              }}
              className="ml-auto shrink-0 rounded-md border border-warning/50 px-2.5 py-1 text-xs font-medium text-warning hover:bg-warning/10"
            >
              Ver só estes
            </button>
          )}
        </p>
      )}
      {items.length > 0 && visible.length === 0 && (
        <p className="py-10 text-center text-sm text-muted-foreground">{emptyMsg[filter]}</p>
      )}
      {visible.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {visible.map((a, i) => renderCard(a, i))}
        </ul>
      )}
      {outside.length > 0 && (
        <div className="space-y-2 pt-2">
          <p className="text-sm font-semibold">
            Não escolhidos ({outside.length}){" "}
            <span className="font-normal text-muted-foreground">Não entram nos 20, mas vão no «Todos ({live.length})».</span>
          </p>
          <ul className="grid grid-cols-2 gap-3 opacity-70 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {outside.map((a, j) => renderCard(a, visible.length + j))}
          </ul>
        </div>
      )}
      {viewer && viewList[viewer.index] && (
        <Lightbox
          items={viewList}
          index={viewer.index}
          onIndex={(n) => openViewer(n)}
          onClose={() => setViewer(null)}
          focusNote={focusNote}
          noteDisabled={readOnly}
          onNote={saveNote}
          chosenFull={chosenCount >= MAX_CHOSEN}
          chosenCount={chosenCount}
          disabled={disabled}
          onState={setState}
          onStar={toggleStar}
          onWinning={toggleWinning}
          onReplace={askReplace}
          replacing={replacing}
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
        <button
          type="button"
          disabled={disabled}
          title="Está escolhido. Clique para retirar da escolha."
          onClick={() => onState(a, "candidate")}
          className="group/chosen inline-flex items-center gap-1 rounded-lg border border-accent bg-accent px-2 py-1 text-xs font-semibold text-accent-foreground hover:bg-accent/80 disabled:opacity-60"
        >
          <Check className="h-3.5 w-3.5" />
          <span className="group-hover/chosen:hidden">Escolhido</span>
          <span className="hidden group-hover/chosen:inline">Retirar</span>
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
  onWinning,
  onReplace,
  replacing,
  focusNote,
  noteDisabled,
  onNote,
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
  onWinning?: (a: Asset) => void;
  onReplace: (a: Asset) => void;
  replacing: ReadonlySet<string>;
  focusNote: boolean;
  noteDisabled: boolean;
  onNote: (a: Asset, note: string) => void;
}) {
  const a = items[index];
  const prev = useCallback(() => onIndex((index - 1 + items.length) % items.length), [index, items.length, onIndex]);
  const next = useCallback(() => onIndex((index + 1) % items.length), [index, items.length, onIndex]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A escrever o comentário: as teclas são texto; Esc só sai do campo (e guarda).
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT")) {
        if (e.key === "Escape") el.blur();
        return;
      }
      if (e.key.toLowerCase() === "c" && !noteDisabled && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        document.getElementById("creative-note")?.focus();
        return;
      }
      if (e.key === "ArrowLeft") prev();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "Escape") onClose();
      else if (disabled || !a || e.metaKey || e.ctrlKey || e.altKey) return;
      else if (e.key === " ") {
        e.preventDefault();
        if (a.state === "chosen") onState(a, "candidate");
        else if (a.state !== "discarded" && !chosenFull) onState(a, "chosen");
      } else if (e.key.toLowerCase() === "s") onStar(a);
      else if (e.key.toLowerCase() === "d") onState(a, a.state === "discarded" ? "candidate" : "discarded");
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [prev, next, onClose, a, disabled, noteDisabled, chosenFull, onState, onStar]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col overscroll-contain bg-black/95" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Criativo ${index + 1} de ${items.length}: ${a.originalName || "imagem"}`}>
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
          src={assetSrc(a, 1200)}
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
      <div className="flex flex-wrap items-center justify-center gap-2 bg-surface px-4 py-3" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onStar(a)}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"
        >
          <Star className="h-4 w-4" style={a.bestSeller ? { color: GOLD, fill: GOLD } : undefined} />
          {a.bestSeller ? "Best seller" : "Marcar best seller"}
        </button>
        {onWinning && (
          <button
            type="button"
            disabled={noteDisabled}
            title={WH_TITLE}
            onClick={() => onWinning(a)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium hover:bg-muted",
              a.winningHunter ? "border-positive text-positive" : "border-border",
            )}
          >
            <img src={WH_ICON} alt="" className={cn("h-4 w-4 rounded-full", !a.winningHunter && "grayscale")} />
            {a.winningHunter ? "Validado WinningHunter" : "WinningHunter"}
          </button>
        )}
        <button
          type="button"
          onClick={() => downloadOne(a)}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"
        >
          <Download className="h-4 w-4" /> Descarregar
        </button>
        {!noteDisabled && (
          <button
            type="button"
            disabled={replacing.has(a.id)}
            title="Troca o ficheiro e mantém a escolha, o best seller, o WinningHunter e o comentário"
            onClick={() => onReplace(a)}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60"
          >
            {replacing.has(a.id) ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <ImageUp className="h-4 w-4" />}
            {replacing.has(a.id) ? "A substituir…" : "Substituir"}
          </button>
        )}
        <StateButtons a={a} chosenFull={chosenFull} disabled={disabled} onState={onState} />
        <span className="ml-2 hidden text-xs text-muted-foreground sm:inline">
          {disabled ? "C comentar · ← → mudar de imagem · Esc fechar" : "Espaço escolher · S best seller · D descartar · C comentar · ← → mudar · Esc fechar"}
        </span>
      </div>
      <div className="bg-surface px-4 pb-3" onClick={(e) => e.stopPropagation()}>
        <CreativeNote key={a.id} asset={a} autoFocus={focusNote} disabled={noteDisabled} onSave={(note) => onNote(a, note)} />
      </div>
    </div>
  );
}

/** Pedidos frequentes para quem vai trabalhar a imagem: um clique junta ao comentário. */
const NOTE_PRESETS = ["Pôr em 1:1", "Pôr em 4:5", "Pôr em 9:16", "Tirar texto", "Tirar logótipo", "Melhorar qualidade", "Cortar / recentrar"];

function CreativeNote({
  asset,
  autoFocus,
  disabled,
  onSave,
}: {
  asset: Asset;
  autoFocus: boolean;
  disabled: boolean;
  onSave: (note: string) => void;
}) {
  const [value, setValue] = useState(asset.note);
  const add = (text: string) => {
    const next = value.trim() ? `${value.trim()}\n${text}` : text;
    setValue(next);
    onSave(next);
  };
  return (
    <div className="mx-auto max-w-3xl space-y-2">
      <label htmlFor="creative-note" className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <MessageSquare className="h-3.5 w-3.5" /> Comentário: o que é preciso fazer a esta imagem
      </label>
      <textarea
        id="creative-note"
        value={value}
        autoFocus={autoFocus}
        disabled={disabled}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => onSave(value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) (e.target as HTMLTextAreaElement).blur();
        }}
        rows={2}
        maxLength={1000}
        placeholder="Ex.: devo meter a imagem 1:1"
        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
      />
      {!disabled && (
        <div className="flex flex-wrap items-center gap-1.5">
          {NOTE_PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => add(p)}
              className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted"
            >
              + {p}
            </button>
          ))}
          {value.trim() && (
            <button
              type="button"
              onClick={() => {
                setValue("");
                onSave("");
              }}
              className="ml-auto text-xs text-muted-foreground hover:text-foreground"
            >
              Apagar comentário
            </button>
          )}
          <span className="text-[11px] text-muted-foreground">Guarda ao sair do campo (ou Ctrl+Enter).</span>
        </div>
      )}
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
              <a href={assetSrc(a)} target="_blank" rel="noreferrer">
                <img src={assetSrc(a, 600)} alt={a.originalName || "Referência"} loading="lazy" className="max-h-80 w-full bg-muted object-contain" />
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
      aria-label="Nota da referência"
      placeholder="Nota (o que procurar a partir desta imagem)"
      className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-sm"
    />
  );
}
