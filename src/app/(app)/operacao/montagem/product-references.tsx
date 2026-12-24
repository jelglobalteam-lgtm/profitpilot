"use client";

/* eslint-disable @next/next/no-img-element */

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Check, Download, ImagePlus, Loader2, MessageSquare, RotateCcw, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  deleteProductReferenceAction,
  setProductReferenceNoteAction,
  setProductReferenceStateAction,
} from "./actions";
import { extFor, fitUnder1MB } from "./shared";

export type ProductRef = {
  id: string;
  storeId: string;
  state: "new" | "used" | "discarded";
  note: string;
  originalName: string;
  width: number;
  height: number;
  createdAt: string;
  usedAt: string | null;
};

type Filter = "new" | "used" | "discarded";
const FILTERS: Array<[Filter, string]> = [
  ["new", "Por usar"],
  ["used", "Já utilizadas"],
  ["discarded", "Descartadas"],
];

/**
 * Referências de produtos: imagens coladas (Ctrl+V) ou arrastadas, por loja.
 * Cada uma fica «por usar» até ser marcada como utilizada ou descartada.
 */
export function ProductReferences({
  refs,
  stores,
  store,
  canEdit,
  paused,
}: {
  refs: ProductRef[];
  stores: Array<{ id: string; name: string }>;
  /** Loja escolhida no topo da página ("" = todas). */
  store: string;
  canEdit: boolean;
  /** Outra janela aberta (nova coleção): não apanhar o Ctrl+V. */
  paused: boolean;
}) {
  const router = useRouter();
  const [items, setItems] = useState(refs);
  const [seen, setSeen] = useState(refs);
  if (seen !== refs) {
    setSeen(refs);
    setItems(refs);
  }
  const [filter, setFilter] = useState<Filter>("new");
  const [target, setTarget] = useState(store || stores[0]?.id || "");
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [viewer, setViewer] = useState<ProductRef | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // A loja escolhida no topo passa a ser a loja onde se guarda.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- acompanha o filtro de loja da página
    if (store) setTarget(store);
  }, [store]);

  const inStore = items.filter((r) => !store || r.storeId === store);
  const count = (f: Filter) => inStore.filter((r) => r.state === f).length;
  const shown = inStore.filter((r) => r.state === filter);
  const storeName = (id: string) => stores.find((s) => s.id === id)?.name ?? "";
  const canUpload = canEdit && !!target;

  async function upload(files: File[]) {
    if (!canUpload || !files.length) return;
    setError(null);
    setUploading({ done: 0, total: files.length });
    const errors: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      try {
        const fitted = await fitUnder1MB(f, f.name);
        const form = new FormData();
        form.append("file", fitted, fitted.name);
        form.append("storeId", target);
        const res = await fetch("/api/product-references", { method: "POST", body: form });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) errors.push(`${f.name}: ${json.error ?? res.status}`);
      } catch (e) {
        errors.push(`${f.name}: ${e instanceof Error ? e.message : "erro"}`);
      }
      setUploading({ done: i + 1, total: files.length });
    }
    setUploading(null);
    if (errors.length) setError(errors.join(" · "));
    setFilter("new");
    router.refresh();
  }

  // Ctrl+V / Cmd+V na página: as imagens coladas entram nas referências.
  useEffect(() => {
    if (!canUpload || paused) return;
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f);
      if (!files.length) return;
      e.preventDefault();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      void upload(
        files.map((f, i) =>
          f.name && f.name !== "image.png" ? f : new File([f], `referencia-${stamp}-${i + 1}.${extFor(f.type)}`, { type: f.type }),
        ),
      );
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- upload lê o estado atual
  }, [canUpload, paused, target]);

  async function setState(r: ProductRef, state: ProductRef["state"]) {
    const before = r.state;
    setItems((cur) => cur.map((x) => (x.id === r.id ? { ...x, state } : x)));
    const res = await setProductReferenceStateAction({ id: r.id, state });
    if ("error" in res && res.error) {
      setItems((cur) => cur.map((x) => (x.id === r.id ? { ...x, state: before } : x)));
      setError(res.error);
    }
  }

  async function remove(r: ProductRef) {
    if (!window.confirm("Apagar esta referência da lista?")) return;
    setItems((cur) => cur.filter((x) => x.id !== r.id));
    const res = await deleteProductReferenceAction(r.id);
    if ("error" in res && res.error) {
      setError(res.error);
      router.refresh();
    }
  }

  async function saveNote(r: ProductRef, note: string) {
    setNoteFor(null);
    if (note.trim() === r.note.trim()) return;
    setItems((cur) => cur.map((x) => (x.id === r.id ? { ...x, note: note.trim() } : x)));
    const res = await setProductReferenceNoteAction({ id: r.id, note: note.trim() });
    if ("error" in res && res.error) setError(res.error);
  }

  function download(r: ProductRef) {
    const link = document.createElement("a");
    link.href = `/api/product-references/${r.id}`;
    link.download = r.originalName || `referencia-${r.id}.jpg`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  return (
    <section className="mt-12 rounded-xl border border-border bg-surface">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <ImagePlus className="h-4 w-4 text-muted-foreground" /> Referências de produtos
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            <span className="hidden lg:inline">Cole aqui (Ctrl+V) ou arraste imagens de produtos. </span>
            <span className="lg:hidden">Escolha fotografias de produtos. </span>
            Marque-as como utilizadas quando as usar, ou descarte-as.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium",
                filter === key ? "border-foreground bg-foreground text-background" : "border-border hover:bg-muted",
              )}
            >
              {label}
              <span className={cn("tabular-nums", filter === key ? "opacity-70" : "text-muted-foreground")}>{count(key)}</span>
            </button>
          ))}
        </div>
      </header>

      <div className="space-y-3 p-4">
        {canEdit && (
          <div
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              e.stopPropagation();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOver(false);
              void upload(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/")));
            }}
            className={cn(
              "flex flex-wrap items-center gap-3 rounded-lg border border-dashed px-4 py-3 text-sm transition-colors",
              over ? "border-accent bg-accent/10" : "border-border",
            )}
          >
            <ImagePlus className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-w-[10rem] flex-1 text-muted-foreground" aria-live="polite">
              {uploading ? (
                <span className="inline-flex items-center gap-2 text-foreground">
                  <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> A guardar {uploading.done}/{uploading.total}…
                </span>
              ) : (
                <>
                  <span className="hidden lg:inline">
                    <b className="text-foreground">Ctrl+V</b> em qualquer ponto da página, ou largue aqui as imagens.
                  </span>
                  <span className="lg:hidden">Escolha as fotografias no botão.</span>
                </>
              )}
            </span>
            {stores.length > 1 && (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                Guardar em
                <select
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                >
                  {stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              disabled={!!uploading || !canUpload}
              onClick={() => input.current?.click()}
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              Escolher ficheiros
            </button>
            <input
              ref={input}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                void upload(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </div>
        )}

        {error && (
          <p role="alert" className="flex items-start gap-2 rounded-lg bg-negative/10 px-3 py-2 text-xs text-negative">
            <span className="min-w-0 flex-1">{error}</span>
            <button type="button" aria-label="Fechar" onClick={() => setError(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </p>
        )}

        {shown.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {filter === "new"
              ? "Nenhuma referência por usar."
              : filter === "used"
                ? "Nenhuma referência utilizada."
                : "Nada descartado."}
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {shown.map((r) => (
              <li
                key={r.id}
                className={cn(
                  "group relative overflow-hidden rounded-lg border bg-background",
                  r.state === "used" ? "border-positive" : "border-border",
                  r.state === "discarded" && "opacity-50",
                )}
              >
                <button type="button" className="block w-full" onClick={() => setViewer(r)} aria-label="Ver em grande">
                  <img
                    src={`/api/product-references/${r.id}?w=400`}
                    alt={r.originalName}
                    loading="lazy"
                    className="aspect-square w-full bg-muted object-cover"
                  />
                </button>
                {r.state === "used" && (
                  <span className="pointer-events-none absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-positive px-2 py-0.5 text-[11px] font-semibold text-white shadow">
                    <Check className="h-3 w-3" /> Utilizada
                  </span>
                )}
                <div className="absolute right-1.5 top-1.5 flex gap-1 transition-opacity focus-within:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-within:opacity-100">
                  <button
                    type="button"
                    title="Descarregar"
                    aria-label={`Descarregar ${r.originalName || "referência"}`}
                    onClick={() => download(r)}
                    className="rounded-full border border-border bg-surface p-1.5"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      title="Apagar da lista"
                      aria-label={`Apagar ${r.originalName || "referência"} da lista`}
                      onClick={() => void remove(r)}
                      className="rounded-full border border-border bg-surface p-1.5 hover:text-negative"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="space-y-1.5 p-2">
                  {canEdit && (
                    <div className="flex flex-wrap gap-1">
                      {r.state === "used" ? (
                        <button
                          type="button"
                          onClick={() => void setState(r, "new")}
                          className="group/u inline-flex items-center gap-1 rounded-md bg-positive px-2 py-1 text-[11px] font-semibold text-white"
                        >
                          <Check className="h-3 w-3" />
                          <span className="group-hover/u:hidden">Utilizada</span>
                          <span className="hidden group-hover/u:inline">Desmarcar</span>
                        </button>
                      ) : r.state === "new" ? (
                        <button
                          type="button"
                          onClick={() => void setState(r, "used")}
                          className="rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted"
                        >
                          Já utilizada
                        </button>
                      ) : null}
                      {r.state === "discarded" ? (
                        <button
                          type="button"
                          onClick={() => void setState(r, "new")}
                          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted"
                        >
                          <RotateCcw className="h-3 w-3" /> Repor
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void setState(r, "discarded")}
                          className="rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted"
                        >
                          Descartar
                        </button>
                      )}
                      <button
                        type="button"
                        title={r.note ? "Editar comentário" : "Comentar"}
                        aria-label={r.note ? "Editar comentário" : "Comentar"}
                        onClick={() => setNoteFor(r.id)}
                        className={cn(
                          "ml-auto rounded-md p-1",
                          r.note ? "text-warning" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  {noteFor === r.id ? (
                    <textarea
                      autoFocus
                      defaultValue={r.note}
                      rows={2}
                      aria-label="Comentário da referência"
                      placeholder="Ex.: usar na pasta de casacos"
                      onBlur={(e) => void saveNote(r, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void saveNote(r, (e.target as HTMLTextAreaElement).value);
                        }
                        if (e.key === "Escape") setNoteFor(null);
                      }}
                      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-xs"
                    />
                  ) : (
                    r.note && <p className="line-clamp-2 text-[11px] text-muted-foreground">{r.note}</p>
                  )}
                  <p className="truncate text-[10px] text-muted-foreground">
                    {!store && `${storeName(r.storeId)} · `}
                    {new Date(r.usedAt ?? r.createdAt).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" })}
                    {r.state === "used" ? " (utilizada)" : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {viewer && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={viewer.originalName || "Referência em grande"}
          onKeyDown={(e) => e.key === "Escape" && setViewer(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6"
          onClick={() => setViewer(null)}
        >
          <img
            src={`/api/product-references/${viewer.id}`}
            alt={viewer.originalName}
            className="max-h-full max-w-full rounded-lg object-contain"
          />
          <button
            type="button"
            autoFocus
            aria-label="Fechar"
            onClick={() => setViewer(null)}
            className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      )}
    </section>
  );
}
