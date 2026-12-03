"use client";

/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { zipSync } from "fflate";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Download,
  ImagePlus,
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

/** Cor da estrela e do contorno dos criativos best seller. */
const GOLD = "#CA8A04";
const MAX_BYTES = 1024 * 1024;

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

function kb(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${Math.round(n / 1024)} KB`;
}

/** Reduz a imagem no navegador até ficar com no máximo 1 MB. */
async function fitUnder1MB(file: Blob, name: string): Promise<File> {
  const allowed = /^image\/(jpeg|png|webp|gif)$/.test(file.type);
  if (allowed && file.size <= MAX_BYTES) {
    return file instanceof File ? file : new File([file], name, { type: file.type });
  }
  const bitmap = await createImageBitmap(file);
  let scale = 1;
  let quality = 0.92;
  const base = name.replace(/\.[^.]+$/, "") || "imagem";
  for (let attempt = 0; attempt < 14; attempt++) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
    if (quality > 0.7) quality -= 0.08;
    else scale *= 0.85;
  }
  throw new Error(`Não foi possível reduzir ${name} para 1 MB.`);
}

function extFor(type: string) {
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  return "jpg";
}

export function MontagemClient({ view, canEdit }: { view: BuildView; canEdit: boolean }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("produtos");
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
          href="/operacao/colecoes"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Coleções
        </Link>
      </div>

      <Header view={view} canEdit={canEdit} run={run} disabled={disabled} />

      <Legend />

      {error && (
        <p className="rounded-lg border border-negative/40 bg-negative/5 px-3 py-2 text-sm text-negative">{error}</p>
      )}
      {notice && (
        <p className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">{notice}</p>
      )}
      {busy && <p className="text-sm text-muted-foreground">{busy}…</p>}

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
          disabled={disabled}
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
              run("A apagar", () => deleteBuildAction(view.id), () => router.push("/operacao/colecoes"));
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
    <details className="rounded-lg border border-border bg-surface p-4 text-sm" open>
      <summary className="cursor-pointer font-semibold">Legenda: o que significa cada cor e símbolo</summary>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <p className="font-medium">Criativos</p>
          <p className="flex items-center gap-2">
            <Star className="h-4 w-4 shrink-0" style={{ color: GOLD, fill: GOLD }} />
            <span>
              <b>Estrela e contorno dourados</b>: criativo best seller, marcado à mão. Aparece sempre primeiro.
            </span>
          </p>
          <p className="flex items-center gap-2">
            <span className="h-4 w-4 shrink-0 rounded border-2 border-accent" />
            <span>
              <b>Contorno índigo</b>: criativo escolhido. Conta para os {MAX_CHOSEN} e entra no zip.
            </span>
          </p>
          <p className="flex items-center gap-2">
            <span className="h-4 w-4 shrink-0 rounded border border-border" />
            <span>
              <b>Sem contorno</b>: por escolher.
            </span>
          </p>
          <p className="flex items-center gap-2">
            <span className="h-4 w-4 shrink-0 rounded border border-border opacity-40" />
            <span>
              <b>Esbatido</b>: descartado. Fica guardado, mas não conta nem entra no zip.
            </span>
          </p>
          <p>Imagens com mais de 1 MB são reduzidas automaticamente ao carregar e ao exportar.</p>
        </div>
        <div className="space-y-2">
          <p className="font-medium">Produtos</p>
          <p>
            <b>JEL</b>: código único do produto, igual em todas as lojas. Usa-se para pedir aumentos de preço. Um código novo só é
            atribuído se não existir em nenhuma loja.
          </p>
          <p>
            <b>Como foi encontrado</b>: Etiqueta Source, Handle, Título ou Imagem indicam como a app ligou o produto do concorrente ao
            produto importado. «Já tinha a etiqueta» é um produto com a etiqueta da coleção que não vem de nenhum link (fica no fim).
          </p>
          <p>
            <b>Por importar</b>: produto do concorrente que ainda não está na loja principal. Importe-o com o Poky e volte a procurar
            correspondências.
          </p>
          <p>
            <b className="text-warning">Aviso âmbar</b>: os 3 primeiros produtos não são os 3 mais baratos. A app só avisa, não muda a
            ordem.
          </p>
          <p>
            <b>Ordem</b>: primeiro os produtos individuais, depois cada coleção de origem pela ordem dos links e do concorrente.
          </p>
          <p className="font-medium">Lojas</p>
          <p>
            À espera de tradução, Traduzida, A aplicar, Aplicada e Erro. Para traduzir, peça ao Claude: «traduz a {"<etiqueta>"}».
          </p>
        </div>
      </div>
    </details>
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
  const [urls, setUrls] = useState("");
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
          Cole links de coleções ou de produtos do concorrente, um por linha. A ordem dos links conta: os produtos individuais vão
          sempre à frente e as coleções seguem pela ordem em que aparecem aqui.
        </p>
        <textarea
          value={urls}
          onChange={(e) => setUrls(e.target.value)}
          rows={3}
          placeholder={"https://loja.com/collections/loafers\nhttps://loja.com/products/milano-coat"}
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          disabled={disabled}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={disabled || !urls.trim()}
            onClick={() =>
              run("A ler os links", () => addSourcesAction({ id: view.id, urls }), (r) => {
                setUrls("");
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
            Depois de adicionar os links e de importar com o Poky, carregue em «Procurar correspondências».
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

async function uploadFiles(
  buildId: string,
  kind: "creative" | "reference",
  files: Array<{ blob: Blob; name: string }>,
  onProgress: (done: number, total: number) => void,
): Promise<string[]> {
  const errors: string[] = [];
  let done = 0;
  for (const f of files) {
    try {
      const fitted = await fitUnder1MB(f.blob, f.name);
      const form = new FormData();
      form.append("file", fitted, fitted.name);
      form.append("kind", kind);
      const res = await fetch(`/api/collection-builds/${buildId}/assets`, { method: "POST", body: form });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) errors.push(`${f.name}: ${json.error ?? res.status}`);
    } catch (e) {
      errors.push(`${f.name}: ${e instanceof Error ? e.message : "erro"}`);
    }
    done += 1;
    onProgress(done, files.length);
  }
  return errors;
}

function DropZone({
  label,
  disabled,
  onFiles,
}: {
  label: string;
  disabled: boolean;
  onFiles: (files: Array<{ blob: Blob; name: string }>) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const pick = (list: FileList | null) => {
    const files = Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));
    if (files.length) onFiles(files.map((f) => ({ blob: f, name: f.name })));
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) pick(e.dataTransfer.files);
      }}
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground",
        over && "border-accent bg-accent/5",
      )}
    >
      <ImagePlus className="h-5 w-5" />
      <p>{label}</p>
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-60"
      >
        Escolher ficheiros
      </button>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => pick(e.target.files)} />
    </div>
  );
}

function CreativesTab({
  view,
  creatives,
  chosenCount,
  run,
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
  const [showDiscarded, setShowDiscarded] = useState(false);
  const [exporting, setExporting] = useState(false);
  const rank = (a: Asset) => (a.bestSeller ? 0 : a.state === "chosen" ? 1 : a.state === "candidate" ? 2 : 3);
  const visible = useMemo(
    () => creatives.filter((a) => showDiscarded || a.state !== "discarded").sort((a, b) => rank(a) - rank(b)),
    [creatives, showDiscarded],
  );
  const discarded = creatives.filter((a) => a.state === "discarded").length;
  const chosen = creatives.filter((a) => a.state === "chosen").sort((a, b) => rank(a) - rank(b));

  async function exportZip() {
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
    <div className="space-y-4">
      <DropZone
        label="Arraste para aqui os criativos desta coleção (as imagens acima de 1 MB são reduzidas automaticamente)."
        disabled={disabled}
        onFiles={async (files) => {
          setError(null);
          const errs = await uploadFiles(view.id, "creative", files, (d, t) => setBusy(`A carregar ${d}/${t}`));
          setBusy(null);
          if (errs.length) setError(errs.join(" · "));
          onUploaded();
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <span className={cn("text-sm font-semibold tabular-nums", chosenCount === MAX_CHOSEN && "text-positive")}>
          Escolhidos {chosenCount}/{MAX_CHOSEN}
        </span>
        <span className="text-sm text-muted-foreground">{creatives.length} carregados</span>
        <button
          type="button"
          disabled={exporting || chosen.length === 0}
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
      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">Ainda não há criativos.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {visible.map((a) => (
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
              <a href={`/api/collection-builds/assets/${a.id}`} target="_blank" rel="noreferrer">
                <img
                  src={`/api/collection-builds/assets/${a.id}?w=400`}
                  alt={a.originalName}
                  loading="lazy"
                  className="aspect-square w-full bg-muted object-cover"
                />
              </a>
              <button
                type="button"
                title={a.bestSeller ? "Retirar best seller" : "Marcar como best seller"}
                aria-label="Best seller"
                disabled={disabled}
                onClick={() => run("A guardar", () => toggleBestSellerAction(a.id))}
                className="absolute right-1.5 top-1.5 rounded-full border border-border bg-surface p-1.5"
              >
                <Star className="h-4 w-4" style={a.bestSeller ? { color: GOLD, fill: GOLD } : undefined} />
              </button>
              <div className="flex flex-wrap items-center gap-1 p-2">
                {a.state !== "chosen" && (
                  <button
                    type="button"
                    disabled={disabled || chosenCount >= MAX_CHOSEN}
                    onClick={() => run("A guardar", () => setAssetStateAction({ assetId: a.id, state: "chosen" }))}
                    className="rounded-lg border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-40"
                  >
                    Escolher
                  </button>
                )}
                {a.state === "chosen" && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => run("A guardar", () => setAssetStateAction({ assetId: a.id, state: "candidate" }))}
                    className="rounded-lg border border-border px-2 py-1 text-xs font-medium hover:bg-muted"
                  >
                    Retirar
                  </button>
                )}
                {a.state !== "discarded" ? (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => run("A guardar", () => setAssetStateAction({ assetId: a.id, state: "discarded" }))}
                    className="rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted"
                  >
                    Descartar
                  </button>
                ) : (
                  <IconButton label="Repor" disabled={disabled} onClick={() => run("A guardar", () => setAssetStateAction({ assetId: a.id, state: "candidate" }))}>
                    <RotateCcw className="h-3.5 w-3.5" />
                  </IconButton>
                )}
                <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">{kb(a.size)}</span>
              </div>
            </li>
          ))}
        </ul>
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
