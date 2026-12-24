"use client";

import { useRef, useState } from "react";
import { Check, ChevronDown, ImagePlus, Plus, Store, X } from "lucide-react";
import { cn } from "@/lib/utils";

export const MAX_BYTES = 1024 * 1024;

/**
 * Reduz a imagem no navegador até ficar com no máximo 1 MB, perdendo o mínimo:
 * primeiro baixa a compressão JPEG aos poucos (0,95 até 0,83, sem diferença visível)
 * mantendo a resolução; só se não chegar é que reduz a resolução 10% de cada vez.
 */
export async function fitUnder1MB(file: Blob, name: string): Promise<File> {
  const allowed = /^image\/(jpeg|png|webp|gif)$/.test(file.type);
  if (allowed && file.size <= MAX_BYTES) {
    return file instanceof File ? file : new File([file], name, { type: file.type });
  }
  const bitmap = await createImageBitmap(file);
  let scale = 1;
  let quality = 0.95;
  const base = name.replace(/\.[^.]+$/, "") || "imagem";
  for (let attempt = 0; attempt < 30; attempt++) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
    if (quality > 0.83) quality = Math.round((quality - 0.03) * 100) / 100;
    else scale *= 0.9;
  }
  throw new Error(`Não foi possível reduzir ${name} para 1 MB.`);
}

export function extFor(type: string) {
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  return "jpg";
}

export function kb(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MB` : `${Math.round(n / 1024)} KB`;
}

export type PendingFile = { blob: Blob; name: string };

/** Envia imagens (uma a uma) para a montagem. Devolve os erros. */
export async function uploadFiles(
  buildId: string,
  kind: "creative" | "reference",
  files: PendingFile[],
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

/** Troca o ficheiro de uma imagem já carregada; as marcações ficam. */
export async function replaceFile(
  assetId: string,
  file: PendingFile,
): Promise<{ version: string; originalName: string; size: number; width: number; height: number }> {
  const fitted = await fitUnder1MB(file.blob, file.name);
  const form = new FormData();
  form.append("file", fitted, fitted.name);
  const res = await fetch(`/api/collection-builds/assets/${assetId}`, { method: "PUT", body: form });
  const json = (await res.json().catch(() => ({}))) as {
    error?: string;
    file?: { version: string; originalName: string; size: number; width: number; height: number };
  };
  if (!res.ok || !json.file) throw new Error(json.error ?? `A substituição falhou (${res.status}).`);
  return json.file;
}

/** Uma linha por link; aparece sempre uma linha vazia no fim. */
export function LinkRows({
  links,
  onChange,
  disabled,
}: {
  links: string[];
  onChange: (links: string[]) => void;
  disabled?: boolean;
}) {
  const rows = links.length && links[links.length - 1].trim() === "" ? links : [...links, ""];
  const set = (i: number, value: string) => {
    // Colar vários links de uma vez reparte-os por linhas.
    const parts = value.split(/\s+/).filter(Boolean);
    const next = [...rows];
    if (parts.length > 1) next.splice(i, 1, ...parts);
    else next[i] = value;
    onChange(next.filter((l, j) => l.trim() !== "" || j === next.length - 1));
  };
  return (
    <div className="space-y-2">
      {rows.map((value, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="w-5 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
          <input
            aria-label={`Link ${i + 1}`}
            value={value}
            onChange={(e) => set(i, e.target.value)}
            disabled={disabled}
            placeholder={i === 0 ? "https://loja.com/collections/loafers" : "Outro link de coleção ou produto"}
            className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm"
          />
          {value.trim() !== "" && (
            <button
              type="button"
              aria-label="Retirar link"
              onClick={() => onChange(rows.filter((_, j) => j !== i))}
              className="rounded-lg border border-border p-2 hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** Zona para arrastar imagens, ou botão compacto quando `compact`. */
export function DropZone({
  label,
  disabled,
  onFiles,
  compact,
  buttonLabel = "Escolher ficheiros",
}: {
  label: string;
  disabled: boolean;
  onFiles: (files: PendingFile[]) => void;
  compact?: boolean;
  buttonLabel?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const pick = (list: FileList | null) => {
    const files = Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));
    if (files.length) onFiles(files.map((f) => ({ blob: f, name: f.name })));
  };
  const hidden = (
    <input
      ref={input}
      type="file"
      accept="image/*"
      multiple
      hidden
      onChange={(e) => {
        pick(e.target.files);
        e.target.value = "";
      }}
    />
  );
  if (compact) {
    return (
      <>
        <button
          type="button"
          disabled={disabled}
          onClick={() => input.current?.click()}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60"
        >
          <Plus className="h-4 w-4" /> {buttonLabel}
        </button>
        {hidden}
      </>
    );
  }
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        // Sem isto, o separador por baixo também recebia o largar e as imagens iam duas vezes.
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        if (!disabled) pick(e.dataTransfer.files);
      }}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      onKeyDown={(e) => {
        if (disabled || e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        input.current?.click();
      }}
      onClick={() => !disabled && input.current?.click()}
      className={cn(
        "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground hover:bg-muted/40",
        over && "border-accent bg-accent/5",
      )}
    >
      <ImagePlus className="h-5 w-5" />
      <p className="font-medium text-foreground">{buttonLabel}</p>
      <p>{label}</p>
      {hidden}
    </div>
  );
}

/** Lista de ficheiros à espera de envio (como no formulário de criação). */
export function PendingList({ files, onChange }: { files: PendingFile[]; onChange: (f: PendingFile[]) => void }) {
  if (!files.length) return null;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">
          {files.length} {files.length === 1 ? "imagem pronta" : "imagens prontas"}
        </span>
        <button type="button" onClick={() => onChange([])} className="text-accent hover:underline">
          Limpar tudo
        </button>
      </div>
      <ul className="max-h-48 space-y-1 overflow-y-auto">
        {files.map((f, i) => (
          <li key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-lg bg-muted px-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{kb(f.blob.size)}</span>
            <button
              type="button"
              aria-label="Retirar"
              onClick={() => onChange(files.filter((_, j) => j !== i))}
              className="p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const AVATAR_COLORS = ["#2563EB", "#1E3A8A", "#111827", "#6366F1", "#312E81", "#57534E", "#0EA5E9", "#7C3AED"];

function StoreAvatar({ name, index }: { name: string; index: number }) {
  return (
    <span
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white"
      style={{ background: AVATAR_COLORS[index % AVATAR_COLORS.length] }}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

/**
 * Seletor de loja com inicial colorida (como na lista de lojas da Prime Flow).
 * Com `allLabel` mostra também a opção «Todas as lojas» (valor "").
 */
export function StorePicker({
  stores,
  value,
  onChange,
  allLabel,
  ariaLabel,
}: {
  stores: Array<{ id: string; name: string }>;
  value: string;
  onChange: (id: string) => void;
  allLabel?: string;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selectedIndex = stores.findIndex((s) => s.id === value);
  const selected = selectedIndex >= 0 ? stores[selectedIndex] : null;
  const options: Array<{ id: string; name: string; index: number }> = [
    ...(allLabel ? [{ id: "", name: allLabel, index: -1 }] : []),
    ...stores.map((s, i) => ({ ...s, index: i })),
  ];
  return (
    <div
      ref={ref}
      className="relative"
      onBlur={(e) => {
        if (!ref.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-left text-sm"
      >
        {selected ? (
          <StoreAvatar name={selected.name} index={selectedIndex} />
        ) : (
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted">
            <Store className="h-3.5 w-3.5" />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">{selected?.name ?? allLabel ?? "Escolher loja"}</span>
        <ChevronDown className="h-4 w-4 text-muted-foreground" />
      </button>
      {open && (
        <ul className="absolute right-0 z-30 mt-1 max-h-80 w-full min-w-56 overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-lg">
          {options.map((o) => (
            <li key={o.id || "all"}>
              <button
                type="button"
                onClick={() => {
                  onChange(o.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-muted",
                  o.id === value && "bg-muted",
                )}
              >
                {o.index < 0 ? (
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted">
                    <Store className="h-3.5 w-3.5" />
                  </span>
                ) : (
                  <StoreAvatar name={o.name} index={o.index} />
                )}
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                {o.id === value && <Check className="h-4 w-4 text-accent" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
