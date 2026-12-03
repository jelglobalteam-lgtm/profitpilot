"use client";

import { useRef, useState } from "react";
import { ImagePlus, Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";

export const MAX_BYTES = 1024 * 1024;

/** Reduz a imagem no navegador até ficar com no máximo 1 MB. */
export async function fitUnder1MB(file: Blob, name: string): Promise<File> {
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

export function extFor(type: string) {
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  return "jpg";
}

export function kb(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${Math.round(n / 1024)} KB`;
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
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) pick(e.dataTransfer.files);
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
