"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { BuildListRow } from "@/lib/collection-build/views";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import { createBuildAction } from "./actions";

const TARGET_SHORT: Record<string, string> = {
  pending: "por preparar",
  awaiting_translation: "à espera de tradução",
  translated: "traduzida",
  applying: "a aplicar",
  applied: "aplicada",
  error: "erro",
};

export function MontagensSection({
  rows,
  stores,
  canEdit,
}: {
  rows: BuildListRow[];
  stores: Array<{ id: string; name: string }>;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [tag, setTag] = useState("");
  const [title, setTitle] = useState("");
  const [storeId, setStoreId] = useState(
    (stores.find((s) => /riva\s*sylt/i.test(s.name)) ?? stores[0])?.id ?? "",
  );
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div>
        <h2 className="text-lg font-semibold">Montagem de coleções</h2>
        <p className="text-sm text-muted-foreground">
          Links do concorrente, ordem final, criativos ({MAX_CHOSEN} por coleção), referências e réplica para as outras lojas.
        </p>
      </div>

      {canEdit && stores.length > 0 && (
        <form
          className="grid gap-3 sm:grid-cols-[8rem_1fr_12rem_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            startTransition(async () => {
              const r = await createBuildAction({ tag, title, storeId });
              if ("error" in r && r.error) setError(r.error);
              else if ("id" in r) router.push(`/operacao/colecoes/montagem/${r.id}`);
            });
          }}
        >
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
          <select
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
            aria-label="Loja principal"
          >
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={pending || !tag.trim() || !title.trim()}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
          >
            Nova montagem
          </button>
        </form>
      )}
      {error && <p className="text-sm text-negative">{error}</p>}

      {rows.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rows.map((r) => (
            <li key={r.id}>
              <Link
                href={`/operacao/colecoes/montagem/${r.id}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm hover:bg-muted"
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
    </section>
  );
}
