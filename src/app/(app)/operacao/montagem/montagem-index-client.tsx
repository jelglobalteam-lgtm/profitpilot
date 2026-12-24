"use client";

/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Check, Copy, ImageIcon, LayoutGrid, List, Package, Plus, Search, X } from "lucide-react";
import type { BuildListRow } from "@/lib/collection-build/views";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import { assetSrc, needsReview } from "@/lib/collection-build/creatives";
import { STATUS_DOT, STATUS_LABEL, buildStatus, isCreativesOnly, productsDone, type BuildStatus } from "@/lib/collection-build/status";
import { cn } from "@/lib/utils";
import { addSourcesAction, createBuildAction } from "./actions";
import { DropZone, LinkRows, PendingList, StorePicker, type PendingFile } from "./shared";
import { startUpload } from "./upload-queue";
import { ProductReferences, type ProductRef } from "./product-references";
import { DuplicateDialog } from "./duplicate-dialog";

const TARGET_SHORT: Record<string, string> = {
  pending: "por preparar",
  awaiting_translation: "à espera de tradução",
  translated: "traduzida",
  applying: "a aplicar",
  applied: "aplicada",
  error: "erro",
};

type Filter = "all" | "review" | BuildStatus;
const FILTERS: Array<[Filter, string]> = [
  ["all", "Todas"],
  ["review", "Por avaliar"],
  ["progress", "Em curso"],
  ["done", "Prontas"],
  ["published", "Publicadas"],
];

function statusOf(r: BuildListRow): BuildStatus {
  return buildStatus({
    sourceCount: r.sourceCount,
    planCount: r.productCount,
    applied: r.applied,
    targets: r.targets,
    creativesOk: !!r.creativesOkAt,
    published: !!r.publishedAt,
  });
}

/** Imagens carregadas à espera de avaliação. */
function toReview(r: BuildListRow): boolean {
  return needsReview({ candidates: r.candidates, creativesOk: !!r.creativesOkAt, published: !!r.publishedAt });
}

function inFilter(r: BuildListRow, f: Filter): boolean {
  if (f === "all") return true;
  return f === "review" ? toReview(r) : statusOf(r) === f;
}

function asInput(r: BuildListRow) {
  return {
    sourceCount: r.sourceCount,
    planCount: r.productCount,
    applied: r.applied,
    targets: r.targets,
    creativesOk: !!r.creativesOkAt,
  };
}

export function MontagemIndexClient({
  rows,
  stores,
  canEdit,
  refs,
}: {
  rows: BuildListRow[];
  stores: Array<{ id: string; name: string }>;
  canEdit: boolean;
  refs: ProductRef[];
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [store, setStore] = useState("");
  const [q, setQ] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [dialog, setDialog] = useState<PendingFile[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const [duplicating, setDuplicating] = useState<BuildListRow | null>(null);
  const router = useRouter();
  const onDuplicate = canEdit ? setDuplicating : undefined;

  useEffect(() => {
    try {
      const saved = localStorage.getItem("montagem:view");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- preferência guardada só existe no navegador
      if (saved === "grid" || saved === "list") setView(saved);
      // A loja e o estado escolhidos ficam ao voltar de uma pasta.
      const savedStore = localStorage.getItem("montagem:store") ?? "";
      if (!savedStore || stores.some((s) => s.id === savedStore)) setStore(savedStore);
      const savedFilter = localStorage.getItem("montagem:filter");
      if (savedFilter && FILTERS.some(([k]) => k === savedFilter)) setFilter(savedFilter as Filter);
    } catch {
      /* sem armazenamento: fica a grelha */
    }
  }, [stores]);
  const remember = (key: string, value: string) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* ignorar */
    }
  };
  const changeStore = (v: string) => {
    setStore(v);
    remember("montagem:store", v);
  };
  const changeFilter = (v: Filter) => {
    setFilter(v);
    remember("montagem:filter", v);
  };
  const changeView = (v: "grid" | "list") => {
    setView(v);
    try {
      localStorage.setItem("montagem:view", v);
    } catch {
      /* ignorar */
    }
  };

  const inStore = store ? rows.filter((r) => r.storeId === store || r.targets.some((t) => t.storeId === store)) : rows;
  const term = q.trim().toLowerCase();
  const shown = inStore.filter(
    (r) => inFilter(r, filter) && (!term || `${r.tag} ${r.title}`.toLowerCase().includes(term)),
  );
  const count = (f: Filter) => inStore.filter((r) => inFilter(r, f)).length;
  const storeName = stores.find((s) => s.id === store)?.name ?? "Todas as lojas";
  const canCreate = canEdit && stores.length > 0;

  return (
    <div
      className="relative mx-auto max-w-7xl"
      onDragOver={(e) => {
        if (!canCreate || dialog || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        if (!canCreate || dialog) return;
        e.preventDefault();
        setDragging(false);
        const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"));
        if (files.length) setDialog(files.map((f) => ({ blob: f, name: f.name })));
      }}
    >
      <h1 className="text-2xl font-semibold tracking-tight">Montagem de coleções</h1>
      <p className="mt-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground/80">{storeName}</span> ›{" "}
        <span className="tabular-nums">
          {shown.length} {shown.length === 1 ? "coleção" : "coleções"}
        </span>
      </p>

      <div className="mt-6 mb-8 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => changeFilter(key)}
              className={cn(
                "inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm font-medium",
                filter === key
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-surface hover:bg-muted",
                key === "review" && filter !== key && count(key) > 0 && "border-warning/50 text-warning",
              )}
            >
              {label}
              <span className={cn("text-xs tabular-nums", filter === key ? "opacity-70" : "text-muted-foreground")}>
                {count(key)}
              </span>
            </button>
          ))}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <label className="relative min-w-0 flex-1 sm:w-60 sm:flex-none">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Procurar coleções…"
              aria-label="Procurar coleções"
              className="h-9 w-full rounded-full border border-border bg-surface pl-9 pr-3 text-sm"
            />
          </label>
          <button
            type="button"
            onClick={() => changeView(view === "grid" ? "list" : "grid")}
            aria-label={view === "grid" ? "Ver em lista" : "Ver em pastas"}
            title={view === "grid" ? "Ver em lista" : "Ver em pastas"}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-surface hover:bg-muted"
          >
            {view === "grid" ? <List className="h-4 w-4" /> : <LayoutGrid className="h-4 w-4" />}
          </button>
          <div className="w-52">
            <StorePicker stores={stores} value={store} onChange={changeStore} allLabel="Todas as lojas" ariaLabel="Filtrar por loja" />
          </div>
          {canCreate && (
            <button
              type="button"
              onClick={() => setDialog([])}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-accent px-4 text-sm font-medium text-accent-foreground"
            >
              <Plus className="h-4 w-4" /> Nova coleção
            </button>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState canCreate={canCreate} onNew={() => setDialog([])} />
      ) : shown.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">Nenhuma coleção encontrada.</p>
      ) : view === "grid" ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-x-6 gap-y-8">
          {shown.map((r) => (
            <FolderCard key={r.id} row={r} onDuplicate={onDuplicate} />
          ))}
          {canCreate && (
            <button
              type="button"
              onClick={() => setDialog([])}
              className="flex aspect-[256/205] flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border p-4 text-center text-sm font-medium text-muted-foreground hover:border-accent hover:text-foreground"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-muted">
                <Plus className="h-4 w-4" />
              </span>
              Nova coleção
              <span className="text-xs font-normal">ou arraste imagens para qualquer sítio da página</span>
            </button>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {shown.map((r) => (
            <ListRow key={r.id} row={r} onDuplicate={onDuplicate} />
          ))}
        </ul>
      )}

      <ProductReferences refs={refs} stores={stores} store={store} canEdit={canEdit} paused={!!dialog || !!duplicating} />

      {duplicating && (
        <DuplicateDialog
          build={duplicating}
          stores={stores}
          onClose={() => setDuplicating(null)}
          onDone={(id, skipped) => {
            setDuplicating(null);
            if (skipped > 0) {
              window.alert(
                `${skipped} ${skipped === 1 ? "imagem ainda não estava pronta e não foi copiada" : "imagens ainda não estavam prontas e não foram copiadas"}.`,
              );
            }
            router.push(`/operacao/montagem/${id}`);
          }}
        />
      )}

      {dragging && (
        <div className="pointer-events-none fixed inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-background/85 text-center">
          <div>
            <p className="text-lg font-semibold">Largue para criar uma coleção com estas imagens</p>
            <p className="text-sm text-muted-foreground">Depois só falta a etiqueta e o nome</p>
          </div>
        </div>
      )}

      {dialog && canCreate && (
        <NewBuildDialog stores={stores} rows={rows} initialFiles={dialog} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

function EmptyState({ canCreate, onNew }: { canCreate: boolean; onNew: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-16 text-center">
      <p className="font-medium">Ainda não há coleções.</p>
      <p className="max-w-sm text-sm text-muted-foreground">
        Crie uma coleção para organizar os criativos e, se quiser, carregar os produtos do concorrente para a loja.
      </p>
      {canCreate && (
        <button
          type="button"
          onClick={onNew}
          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-accent px-4 text-sm font-medium text-accent-foreground"
        >
          <Plus className="h-4 w-4" /> Nova coleção
        </button>
      )}
    </div>
  );
}

/** Tipo da pasta: só criativos, ou criativos + produtos para as lojas. */
function KindBadge({ row, className }: { row: BuildListRow; className?: string }) {
  const only = isCreativesOnly(asInput(row));
  return (
    <span
      title={only ? "Só criativos: nada vai para as lojas" : "Criativos + produtos: também cria produtos nas lojas"}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        only ? "bg-muted text-muted-foreground" : "bg-accent/15 text-accent",
        className,
      )}
    >
      <ImageIcon className="h-3 w-3" />
      {only ? (
        "Criativos"
      ) : (
        <>
          + <Package className="h-3 w-3" /> Produtos
        </>
      )}
    </span>
  );
}

/** Estado, loja, criativos e produtos numa linha curta. */
function Meta({ row }: { row: BuildListRow }) {
  const st = statusOf(row);
  const input = asInput(row);
  const ok = !!row.creativesOkAt;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", STATUS_DOT[st])} />
      <span>{STATUS_LABEL[st]}</span>
      {toReview(row) && (
        <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-[11px] font-semibold text-warning tabular-nums">
          {row.candidates} por avaliar
        </span>
      )}
      <span aria-hidden>·</span>
      <span>{row.storeName}</span>
      <span aria-hidden>·</span>
      {ok ? (
        <span className="inline-flex items-center gap-0.5 text-positive">
          <Check className="h-3 w-3" /> {row.chosen} criativos OK
        </span>
      ) : (
        <span className="tabular-nums">
          {row.chosen}/{MAX_CHOSEN} criativos
        </span>
      )}
      <span aria-hidden>·</span>
      <span>
        {isCreativesOnly(input)
          ? "só criativos"
          : productsDone(input)
            ? `${row.productCount} produtos aplicados`
            : `${row.productCount} produtos por aplicar`}
      </span>
    </span>
  );
}

/** Botão de duplicar sobre o cartão (fora do link da pasta). */
function DuplicateButton({ onClick, className }: { onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      title="Duplicar pasta"
      aria-label="Duplicar pasta"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground",
        className,
      )}
    >
      <Copy className="h-3.5 w-3.5" />
    </button>
  );
}

function FolderCard({ row, onDuplicate }: { row: BuildListRow; onDuplicate?: (row: BuildListRow) => void }) {
  const ok = !!row.creativesOkAt;
  const pct = ok ? 100 : Math.round((Math.min(row.chosen, MAX_CHOSEN) / MAX_CHOSEN) * 100);
  const st = statusOf(row);
  return (
    <div className="group/card relative">
    {onDuplicate && (
      <DuplicateButton
        onClick={() => onDuplicate(row)}
        className="absolute right-2 top-[16%] z-20 transition-opacity pointer-fine:opacity-0 pointer-fine:focus:opacity-100 pointer-fine:group-hover/card:opacity-100"
      />
    )}
    <Link
      href={`/operacao/montagem/${row.id}`}
      className="group relative block aspect-[256/205] rounded-lg transition-transform hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
      aria-label={`Abrir ${row.tag} ${row.title}`}
    >
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 256 205" preserveAspectRatio="none" aria-hidden>
        <path
          d="M0,40 Q0,28 12,28 L104,28 Q112,28 118,20 L128,7 Q134,0 142,0 L244,0 Q256,0 256,12 L256,193 Q256,205 244,205 L12,205 Q0,205 0,193 Z"
          fill="var(--muted)"
          stroke="var(--border)"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <KindBadge row={row} className="absolute left-[5%] top-[20%] z-10 border border-border" />
      <div className="absolute left-[44%] right-[8%] top-[18%] h-[30%]">
        {row.thumbs.map((t, i) => (
          <img
            key={t.id}
            src={assetSrc(t, 200)}
            alt=""
            loading="lazy"
            className={cn(
              "absolute bottom-0 h-full w-[58%] rounded-md border-2 border-surface bg-muted object-cover transition-transform duration-200",
              i === 0 && "left-0 -rotate-6 group-hover:-translate-y-2 group-hover:-rotate-[10deg]",
              i === 1 && "left-[22%] rotate-2 group-hover:-translate-y-3",
              i === 2 && "left-[42%] rotate-[8deg] group-hover:-translate-y-2 group-hover:rotate-12",
            )}
          />
        ))}
      </div>
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 256 205" preserveAspectRatio="none" aria-hidden>
        <path
          d="M0,92 Q0,80 12,80 L96,80 Q104,80 110,87 L118,96 Q124,103 132,103 L244,103 Q256,103 256,115 L256,193 Q256,205 244,205 L12,205 Q0,205 0,193 Z"
          fill="var(--surface)"
          stroke="var(--border)"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="absolute inset-x-0 bottom-0 flex h-[61%] flex-col justify-end gap-1.5 px-4 pb-4">
        <p className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold tabular-nums">{row.tag}</span>
          <span className="truncate font-semibold">{row.title}</span>
        </p>
        <Meta row={row} />
        <span className="h-1 overflow-hidden rounded-full bg-muted">
          <span className={cn("block h-full rounded-full", STATUS_DOT[st])} style={{ width: `${pct}%` }} />
        </span>
      </div>
    </Link>
    </div>
  );
}

function ListRow({ row, onDuplicate }: { row: BuildListRow; onDuplicate?: (row: BuildListRow) => void }) {
  return (
    <li className="relative">
      {onDuplicate && (
        <DuplicateButton onClick={() => onDuplicate(row)} className="absolute right-3 top-3 z-10" />
      )}
      <Link
        href={`/operacao/montagem/${row.id}`}
        className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm hover:bg-muted", onDuplicate && "pr-14")}
      >
        {row.thumbs[0] ? (
          <img
            src={assetSrc(row.thumbs[0], 120)}
            alt=""
            loading="lazy"
            className="h-10 w-14 shrink-0 rounded-md bg-muted object-cover"
          />
        ) : (
          <span className="h-10 w-14 shrink-0 rounded-md bg-muted" />
        )}
        <span className="rounded-full border border-border px-2.5 py-0.5 text-xs font-medium tabular-nums">{row.tag}</span>
        <span className="min-w-0 flex-1 truncate font-medium">{row.title}</span>
        <KindBadge row={row} />
        <Meta row={row} />
        {row.targets.length > 0 && (
          <span className="w-full text-xs text-muted-foreground sm:pl-[4.25rem]">
            {row.targets.map((t) => `${t.storeName}: ${TARGET_SHORT[t.status] ?? t.status}`).join(" · ")}
          </span>
        )}
      </Link>
    </li>
  );
}

type Mode = "creatives" | "products";

/** A etiqueta só aceita letras, números, - e _: tira acentos e troca espaços por _. */
function cleanTag(v: string) {
  return v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, "_")
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 30);
}

function NewBuildDialog({
  stores,
  rows,
  initialFiles,
  onClose,
}: {
  stores: Array<{ id: string; name: string }>;
  rows: BuildListRow[];
  initialFiles: PendingFile[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("creatives");
  const [tag, setTag] = useState("");
  const [title, setTitle] = useState("");
  const [storeId, setStoreId] = useState((stores.find((s) => /riva\s*sylt/i.test(s.name)) ?? stores[0])?.id ?? "");
  const [links, setLinks] = useState<string[]>([""]);
  const [files, setFiles] = useState<PendingFile[]>(initialFiles);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const storeName = stores.find((s) => s.id === storeId)?.name ?? "a loja";
  /** Pastas que já usam esta etiqueta (a nova fica sempre separada). */
  const sameTag = tag ? rows.filter((r) => r.tag === tag) : [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy("A criar a coleção");
    try {
      const r = await createBuildAction({ tag, title, storeId });
      if (!("id" in r)) throw new Error(r.error);
      const id = r.id;
      const urls = mode === "products" ? links.map((l) => l.trim()).filter(Boolean) : [];
      if (urls.length) {
        setBusy("A ler os links do concorrente");
        const src = await addSourcesAction({ id, urls: urls.join("\n") });
        if (!("errors" in src)) {
          setCreatedId(id);
          throw new Error(src.error);
        }
      }
      // As imagens carregam em segundo plano: a janela fecha já e o progresso fica no canto.
      startUpload(id, tag, files);
      onClose();
      router.push(`/operacao/montagem/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao criar.");
      setBusy(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 px-4 py-[6vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="nova-colecao"
    >
      <form onSubmit={create} className="w-full max-w-2xl rounded-xl border border-border bg-surface">
        <div className="flex items-center justify-between px-6 pt-5">
          <h2 id="nova-colecao" className="text-lg font-semibold">
            Nova coleção
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={!!busy}
            aria-label="Fechar"
            className="rounded-full p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 px-6 py-5">
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="O que vai fazer">
            {(
              [
                ["creatives", "Só criativos", "Organizar e aprovar os criativos. Nada é criado na loja."],
                ["products", "Criativos + produtos", "Também importa os produtos do concorrente para a loja."],
              ] as Array<[Mode, string, string]>
            ).map(([key, label, hint]) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={mode === key}
                onClick={() => setMode(key)}
                className={cn(
                  "rounded-lg border px-4 py-3 text-left",
                  mode === key ? "border-accent bg-accent/10" : "border-border hover:bg-muted",
                )}
              >
                <span className="block text-sm font-semibold">{label}</span>
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
            <label className="space-y-1.5 text-xs font-medium text-muted-foreground">
              Etiqueta
              <input
                value={tag}
                onChange={(e) => setTag(cleanTag(e.target.value))}
                placeholder="AC036"
                maxLength={30}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                required
                autoFocus
              />
            </label>
            <label className="space-y-1.5 text-xs font-medium text-muted-foreground">
              Nome da coleção na loja principal
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Loafers de camurça"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                required
              />
            </label>
          </div>
          <p className="-mt-3 text-xs text-muted-foreground">Etiqueta: letras, números, - e _ (os espaços passam a _).</p>

          {sameTag.length > 0 && (
            <div className="rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm">
              <b>
                {sameTag.length === 1 ? "Já há uma pasta" : `Já há ${sameTag.length} pastas`} com a etiqueta {tag}
              </b>{" "}
              <span className="text-muted-foreground">
                ({sameTag.map((r) => `${r.title} · ${r.storeName}`).join("; ")}). Esta vai ser uma pasta nova, separada.
              </span>
              {mode === "products" && (
                <p className="mt-1 text-xs text-warning">
                  Atenção: na loja, a coleção do Shopify é feita pela etiqueta, por isso os produtos das pastas com {tag} ficam
                  na mesma coleção.
                </p>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Loja principal</p>
            <div className="sm:w-72">
              <StorePicker stores={stores} value={storeId} onChange={setStoreId} ariaLabel="Loja principal" />
            </div>
            <p className="text-xs text-muted-foreground">
              {mode === "creatives"
                ? `Os criativos ficam guardados nos Ficheiros de ${storeName}. Não se cria nenhum produto nem coleção na loja.`
                : `O Poky importa os produtos para ${storeName}. Depois pode levar a coleção para outras lojas.`}
            </p>
          </div>

          {mode === "products" && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Links do concorrente</p>
              <p className="text-xs text-muted-foreground">Um por linha (coleção ou produto). Também pode juntar depois.</p>
              <LinkRows links={links} onChange={setLinks} disabled={!!busy} />
            </div>
          )}

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              Criativos <span className="font-normal">· pode carregar já todos; escolhe os {MAX_CHOSEN} depois</span>
            </p>
            <DropZone
              label="Arraste imagens para aqui (acima de 1 MB são reduzidas)"
              buttonLabel="Carregar imagens"
              disabled={!!busy}
              onFiles={(f) => setFiles((cur) => [...cur, ...f])}
            />
            <PendingList files={files} onChange={setFiles} />
          </div>

          {error && (
            <p className="text-sm text-negative">
              {error}{" "}
              {createdId && (
                <Link href={`/operacao/montagem/${createdId}`} className="underline">
                  Abrir a coleção
                </Link>
              )}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-6 py-4">
          {busy && <span className="mr-auto text-sm text-muted-foreground">{busy}…</span>}
          <button
            type="button"
            onClick={onClose}
            disabled={!!busy}
            className="h-9 rounded-full border border-border px-4 text-sm font-medium hover:bg-muted disabled:opacity-60"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={!!busy || tag.length < 2 || !title.trim() || !storeId}
            className="h-9 rounded-full bg-accent px-4 text-sm font-medium text-accent-foreground disabled:opacity-60"
          >
            Criar coleção
          </button>
        </div>
      </form>
    </div>
  );
}
