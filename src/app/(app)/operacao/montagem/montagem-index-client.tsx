"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { BuildListRow } from "@/lib/collection-build/views";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import { addSourcesAction, createBuildAction } from "./actions";
import { DropZone, LinkRows, PendingList, StorePicker, uploadFiles, type PendingFile } from "./shared";

const TARGET_SHORT: Record<string, string> = {
  pending: "por preparar",
  awaiting_translation: "à espera de tradução",
  translated: "traduzida",
  applying: "a aplicar",
  applied: "aplicada",
  error: "erro",
};

export function MontagemIndexClient({
  rows,
  stores,
  canEdit,
}: {
  rows: BuildListRow[];
  stores: Array<{ id: string; name: string }>;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [tag, setTag] = useState("");
  const [title, setTitle] = useState("");
  const [storeId, setStoreId] = useState(
    (stores.find((s) => /riva\s*sylt/i.test(s.name)) ?? stores[0])?.id ?? "",
  );
  const [links, setLinks] = useState<string[]>([""]);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const shown = filter
    ? rows.filter((r) => r.storeId === filter || r.targets.some((t) => t.storeId === filter))
    : rows;

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy("A criar a montagem");
    try {
      const r = await createBuildAction({ tag, title, storeId });
      if (!("id" in r)) throw new Error(r.error);
      const urls = links.map((l) => l.trim()).filter(Boolean);
      if (urls.length) {
        setBusy("A ler os links do concorrente");
        await addSourcesAction({ id: r.id, urls: urls.join("\n") });
      }
      if (files.length) {
        const errs = await uploadFiles(r.id, "creative", files, (d, t) => setBusy(`A carregar criativos ${d}/${t}`));
        if (errs.length) {
          setBusy(null);
          setCreatedId(r.id);
          setError(`A coleção foi criada, mas algumas imagens não carregaram: ${errs.join(" · ")}`);
          return;
        }
      }
      router.push(`/operacao/montagem/${r.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao criar.");
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Montagem de coleções</h1>

      {canEdit && stores.length > 0 && (
        <form onSubmit={create} className="space-y-4 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-semibold">Nova coleção</h2>
          <div className="grid gap-3 sm:grid-cols-[9rem_1fr_12rem]">
            <input
              value={tag}
              onChange={(e) => setTag(e.target.value.toUpperCase())}
              placeholder="Etiqueta (AC036)"
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              required
            />
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Nome da coleção na loja principal"
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
              required
            />
            <StorePicker stores={stores} value={storeId} onChange={setStoreId} ariaLabel="Loja principal" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <p className="text-sm font-medium">Links do concorrente</p>
              <p className="text-xs text-muted-foreground">
                Um link por linha. Se a coleção já existe na loja e só precisa dos criativos, deixe em branco.
              </p>
              <LinkRows links={links} onChange={setLinks} disabled={!!busy} />
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium">Criativos</p>
              <p className="text-xs text-muted-foreground">Pode carregar já todos; escolhe os {MAX_CHOSEN} depois.</p>
              <DropZone
                label="Arraste imagens para aqui"
                buttonLabel="Carregar imagens"
                disabled={!!busy}
                onFiles={(f) => setFiles((cur) => [...cur, ...f])}
              />
              <PendingList files={files} onChange={setFiles} />
            </div>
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
          <div className="flex items-center justify-end gap-3">
            {busy && <span className="text-sm text-muted-foreground">{busy}…</span>}
            <button
              type="submit"
              disabled={!!busy || !tag.trim() || !title.trim()}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
            >
              Criar
            </button>
          </div>
        </form>
      )}

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">Coleções ({shown.length})</h2>
          <div className="w-64">
            <StorePicker
              stores={stores}
              value={filter}
              onChange={setFilter}
              allLabel="Todas as lojas"
              ariaLabel="Filtrar por loja"
            />
          </div>
        </div>
      )}
      {shown.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {shown.map((r) => (
            <li key={r.id}>
              <Link
                href={`/operacao/montagem/${r.id}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm hover:bg-muted"
              >
                <span className="rounded-full border border-border px-2.5 py-0.5 text-xs font-medium tabular-nums">{r.tag}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
                <span className="text-xs text-muted-foreground">{r.storeName}</span>
                <span className="text-xs tabular-nums text-muted-foreground">{r.productCount} produtos</span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  criativos {r.chosen}/{MAX_CHOSEN}
                </span>
                <span className="text-xs text-muted-foreground">{r.applied ? "aplicada" : "por aplicar"}</span>
                {r.targets.length > 0 && (
                  <span className="w-full text-xs text-muted-foreground">
                    {r.targets.map((t) => `${t.storeName}: ${TARGET_SHORT[t.status] ?? t.status}`).join(" · ")}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
