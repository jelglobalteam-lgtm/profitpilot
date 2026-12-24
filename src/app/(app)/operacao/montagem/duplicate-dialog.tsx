"use client";

import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { duplicateBuildAction } from "./actions";

/** Duplicar uma pasta: escolher a loja (e o nome) da cópia. */
export function DuplicateDialog({
  build,
  stores,
  onClose,
  onDone,
}: {
  build: { id: string; tag: string; title: string; storeId: string; storeName: string };
  /** Lojas a que o utilizador tem acesso (inclui a da pasta). */
  stores: Array<{ id: string; name: string }>;
  onClose: () => void;
  onDone: (id: string, skipped: number) => void;
}) {
  const options = [
    ...stores.filter((s) => s.id !== build.storeId),
    { id: build.storeId, name: `${build.storeName} (a mesma loja)` },
  ];
  const [storeId, setStoreId] = useState(options[0].id);
  const [title, setTitle] = useState(build.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Na janela, para fechar mesmo quando o foco já não está dentro do diálogo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, onClose]);

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      const r = await duplicateBuildAction({ id: build.id, storeId, title });
      if ("error" in r && r.error) setError(r.error);
      else if ("id" in r) onDone(r.id, r.skipped);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro inesperado.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="duplicar-pasta"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={() => !saving && onClose()}
    >
      <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5" onClick={(e) => e.stopPropagation()}>
        <div>
          <h2 id="duplicar-pasta" className="text-lg font-semibold">Duplicar pasta {build.tag}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            A cópia leva os links de origem e todas as imagens (com escolhidos, best seller, WinningHunter e comentários).
            Os produtos importados não são copiados.
          </p>
        </div>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Loja da cópia</span>
          <select
            autoFocus
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
            disabled={saving}
            className="w-full rounded-lg border border-border bg-background px-3 py-2"
          >
            {options.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Nome da coleção</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={saving}
            className="w-full rounded-lg border border-border bg-background px-3 py-2"
          />
        </label>
        {storeId !== build.storeId && (
          <p className="text-xs text-muted-foreground">As imagens são copiadas para os Ficheiros da loja escolhida.</p>
        )}
        {error && <p role="alert" className="rounded-lg bg-negative/10 px-3 py-2 text-sm text-negative">{error}</p>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={saving || !title.trim()}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
          >
            <Copy className="h-4 w-4" /> {saving ? "A duplicar…" : "Duplicar"}
          </button>
        </div>
      </div>
    </div>
  );
}
