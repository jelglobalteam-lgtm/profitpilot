"use client";

import { useUnsavedText } from "@/components/unsaved-text";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { ReviewItemView, ReviewStatus } from "@/lib/cs-review-data";
import { addReviewItemAction, setReviewStatusAction } from "./review-actions";

const AREA_LABEL: Record<string, string> = { rotina: "Rotina", app: "App", regra: "Regra", outro: "Outro" };
const STATUS_LABEL: Record<ReviewStatus, string> = { por_avaliar: "Por avaliar", decidido: "Decidido", descartado: "Descartado" };

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "";

/** Texto para colar numa conversa com o Claude e avaliar ponto a ponto. */
function toText(items: ReviewItemView[]) {
  return [
    `Pontos a avaliar (${items.length}):`,
    ...items.map((it, i) =>
      [
        `${i + 1}. [${AREA_LABEL[it.area] ?? it.area}] ${it.title}`,
        it.detail && `   O que aconteceu: ${it.detail}`,
        it.proposal && `   Proposta: ${it.proposal}`,
        (it.source || it.store) && `   Origem: ${[it.store, it.source].filter(Boolean).join(", ")}`,
        `   Registado por ${it.createdBy || "?"} em ${when(it.createdAt)} (id ${it.id})`,
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  ].join("\n\n");
}

export function ReviewTab({ items, canEdit }: { items: ReviewItemView[]; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [filter, setFilter] = useState<ReviewStatus>("por_avaliar");
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({ area: "rotina", title: "", detail: "" });
  const [decisions, setDecisions] = useState<Record<string, string>>({});

  const shown = items.filter((i) => i.status === filter);
  const open = items.filter((i) => i.status === "por_avaliar");
  useUnsavedText(!!form.title.trim() || !!form.detail.trim() || open.some((i) => decisions[i.id]?.trim()));

  function run(fn: () => Promise<{ ok?: boolean; error?: string }>, done?: string) {
    start(async () => {
      const r = await fn();
      setMsg(r.error ?? done ?? null);
      if (r.ok) router.refresh();
    });
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(toText(open));
      setMsg(`${open.length} pontos copiados.`);
    } catch {
      setMsg("Não foi possível copiar.");
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Alterações às rotinas ou à app que precisam de ser avaliadas antes de mudar alguma coisa (por exemplo, a Mia pede
        que sejamos nós a alterar na PrimeFlow). As rotinas e o Claude registam aqui o que encontram. Copie a lista e
        avalie-a com o Claude ponto a ponto; depois marque cada ponto como decidido ou descartado.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(STATUS_LABEL) as ReviewStatus[]).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilter(s)}
            className={`rounded-md border px-3 py-1 text-sm ${filter === s ? "bg-foreground text-background" : "hover:bg-muted"}`}
          >
            {STATUS_LABEL[s]} ({items.filter((i) => i.status === s).length})
          </button>
        ))}
        <button
          type="button"
          onClick={copy}
          disabled={open.length === 0}
          className="ml-auto rounded-md border px-3 py-1 text-sm hover:bg-muted disabled:opacity-50"
        >
          Copiar os pontos por avaliar
        </button>
      </div>
      {msg && <p className="text-sm">{msg}</p>}

      {shown.length === 0 && <p className="text-sm text-muted-foreground">Sem pontos neste estado.</p>}
      <ul className="space-y-3">
        {shown.map((it) => (
          <li key={it.id} className="rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-medium">
                <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs">{AREA_LABEL[it.area] ?? it.area}</span>
                {it.title}
              </p>
              <span className="text-xs text-muted-foreground">
                {it.createdBy || "?"} · {when(it.createdAt)}
              </span>
            </div>
            {it.detail && <p className="mt-2 whitespace-pre-wrap">{it.detail}</p>}
            {it.proposal && (
              <p className="mt-2 whitespace-pre-wrap">
                <span className="font-medium">Proposta: </span>
                {it.proposal}
              </p>
            )}
            {(it.source || it.store) && (
              <p className="mt-1 text-xs text-muted-foreground">Origem: {[it.store, it.source].filter(Boolean).join(", ")}</p>
            )}
            {it.status !== "por_avaliar" && it.decision && (
              <p className="mt-2 whitespace-pre-wrap">
                <span className="font-medium">Decisão ({when(it.decidedAt)}): </span>
                {it.decision}
              </p>
            )}
            {canEdit &&
              (it.status === "por_avaliar" ? (
                <div className="mt-3 space-y-2">
                  <textarea
                    value={decisions[it.id] ?? ""}
                    onChange={(e) => setDecisions((d) => ({ ...d, [it.id]: e.target.value }))}
                    placeholder="Decisão (opcional)"
                    rows={2}
                    className="w-full rounded-md border bg-background px-2 py-1"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => run(() => setReviewStatusAction(it.id, "decidido", decisions[it.id] ?? ""))}
                      className="rounded-md border px-3 py-1 hover:bg-muted"
                    >
                      Decidido
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => run(() => setReviewStatusAction(it.id, "descartado", decisions[it.id] ?? ""))}
                      className="rounded-md border px-3 py-1 hover:bg-muted"
                    >
                      Descartar
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(() => setReviewStatusAction(it.id, "por_avaliar", it.decision))}
                  className="mt-3 rounded-md border px-3 py-1 hover:bg-muted"
                >
                  Voltar a avaliar
                </button>
              ))}
          </li>
        ))}
      </ul>

      {canEdit && (
        <div className="space-y-2 rounded-lg border p-3 text-sm">
          <p className="font-medium">Acrescentar um ponto</p>
          <div className="flex gap-2">
            <select
              value={form.area}
              onChange={(e) => setForm((f) => ({ ...f, area: e.target.value }))}
              className="rounded-md border bg-background px-2 py-1"
            >
              {Object.entries(AREA_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <input
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="O que deve ser avaliado"
              className="flex-1 rounded-md border bg-background px-2 py-1"
            />
          </div>
          <textarea
            value={form.detail}
            onChange={(e) => setForm((f) => ({ ...f, detail: e.target.value }))}
            placeholder="Contexto (opcional)"
            rows={2}
            className="w-full rounded-md border bg-background px-2 py-1"
          />
          <button
            type="button"
            disabled={pending || !form.title.trim()}
            onClick={() =>
              run(async () => {
                const r = await addReviewItemAction(form);
                if (r.ok) setForm({ area: form.area, title: "", detail: "" });
                return r;
              }, "Ponto acrescentado.")
            }
            className="rounded-md border px-3 py-1 hover:bg-muted disabled:opacity-50"
          >
            Acrescentar
          </button>
        </div>
      )}
    </div>
  );
}
