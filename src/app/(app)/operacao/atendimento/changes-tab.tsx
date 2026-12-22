"use client";

import { useUnsavedText } from "@/components/unsaved-text";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { cn } from "@/lib/utils";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import type { ChangeStatus, ChangeView } from "@/lib/cs-change-data";
import { setChangeStatusAction } from "./change-actions";

const KIND_LABEL: Record<string, string> = {
  artigo: "Troca de artigo",
  morada: "Morada",
  encomenda_provisoria: "Encomenda provisória",
  outro: "Outra",
};

const STATUS: Record<ChangeStatus, { label: string; cls: string }> = {
  em_curso: { label: "A ser feita", cls: "border-warning/40 bg-warning/10 text-warning" },
  por_validar: { label: "Por validar", cls: "border-warning/40 bg-warning/10 text-warning" },
  em_espera: { label: "Em espera", cls: "border-warning/40 bg-warning/10 text-warning" },
  validada: { label: "Validada pelo chefe", cls: "border-positive/30 bg-positive/10 text-positive" },
  problema: { label: "Com problema", cls: "border-negative/30 bg-negative/10 text-negative" },
  resolvida: { label: "Resolvida", cls: "border-border bg-muted text-muted-foreground" },
};

type Filter = "problema" | "pendentes" | "validada" | "resolvida" | "todas";
const FILTERS: { key: Filter; label: string; match: (s: ChangeStatus) => boolean }[] = [
  { key: "problema", label: "Com problema", match: (s) => s === "problema" },
  { key: "pendentes", label: "Por validar", match: (s) => s === "em_curso" || s === "por_validar" || s === "em_espera" },
  { key: "validada", label: "Validadas", match: (s) => s === "validada" },
  { key: "resolvida", label: "Resolvidas", match: (s) => s === "resolvida" },
  { key: "todas", label: "Todas", match: () => true },
];

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "";

const storeLabel = (s: string) => CS_STORE_LABEL[s as CsStoreKey] ?? s;

function StatusBadge({ status }: { status: ChangeStatus }) {
  return <span className={cn("rounded border px-2 py-0.5 text-xs font-medium", STATUS[status].cls)}>{STATUS[status].label}</span>;
}

function List({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="min-w-0">
      {title && <p className="text-xs font-medium text-muted-foreground">{title}</p>}
      <ul className="mt-1 space-y-0.5 text-xs leading-relaxed">
        {items.map((t, i) => (
          <li key={i} className="whitespace-pre-wrap break-words">
            {t}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Validation({ ch }: { ch: ChangeView }) {
  const v = ch.validation;
  if (!v.checkedAt && v.checks.length === 0 && !v.note) {
    return <p className="text-xs text-muted-foreground">O chefe ainda não conferiu esta alteração (confere de hora a hora).</p>;
  }
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">
        Validação do chefe{v.checkedAt ? ` · ${when(v.checkedAt)}` : ""}
        {v.attempts > 1 ? ` · ${v.attempts} verificações` : ""}
      </p>
      {v.note && <p className={cn("whitespace-pre-wrap text-xs", ch.status === "problema" && "font-medium text-negative")}>{v.note}</p>}
      {v.checks.length > 0 && (
        <ul className="space-y-0.5 text-xs leading-relaxed text-muted-foreground">
          {v.checks.map((t, i) => (
            <li key={i} className="whitespace-pre-wrap break-words">
              {t}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ChangeItem({ ch, caseName, canEdit }: { ch: ChangeView; caseName?: string; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  useUnsavedText(!!note.trim());

  function run(status: "resolvida" | "por_validar") {
    start(async () => {
      const r = await setChangeStatusAction(ch.id, status, note);
      setMsg(r.error ?? null);
      if (r.ok) {
        setNote("");
        router.refresh();
      }
    });
  }

  return (
    <li className={cn("space-y-3 rounded-lg border p-3 text-sm", ch.status === "problema" && "border-negative/40")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">
            <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs">{KIND_LABEL[ch.kind] ?? ch.kind}</span>
            {ch.orderName || "Sem encomenda"}
            {ch.store && <span className="ml-2 text-xs font-normal text-muted-foreground">{storeLabel(ch.store)}</span>}
          </p>
          {ch.summary && <p className="mt-1">{ch.summary}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            {ch.doneBy || "?"}
            {ch.doneAt ? ` · ${when(ch.doneAt)}` : ""}
            {caseName ? ` · caso de ${caseName}` : ""}
          </p>
        </div>
        <StatusBadge status={ch.status} />
      </div>

      {(ch.before.length > 0 || ch.after.length > 0) && (
        <div className="grid gap-3 sm:grid-cols-2">
          <List title="Antes" items={ch.before} />
          <List title="Depois" items={ch.after} />
        </div>
      )}

      <Validation ch={ch} />

      {ch.steps.length > 0 && (
        <div>
          <button type="button" onClick={() => setShowSteps((s) => !s)} className="text-xs text-muted-foreground underline">
            {showSteps ? "Esconder os passos" : `Ver os passos (${ch.steps.length})`}
          </button>
          {showSteps && <List title="" items={ch.steps} />}
        </div>
      )}

      {ch.status === "resolvida" && (
        <p className="text-xs text-muted-foreground">
          Resolvida{ch.resolvedAt ? ` a ${when(ch.resolvedAt)}` : ""}
          {ch.resolvedNote ? `: ${ch.resolvedNote}` : ""}
        </p>
      )}

      {canEdit && (ch.status === "problema" || ch.status === "validada" || ch.status === "resolvida" || ch.status === "em_espera") && (
        <div className="space-y-2">
          {ch.status === "problema" && (
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="O que foi feito para resolver (opcional)"
              rows={2}
              className="w-full rounded-md border bg-background px-2 py-1 text-sm"
            />
          )}
          <div className="flex flex-wrap gap-2">
            {ch.status === "problema" && (
              <button type="button" disabled={pending} onClick={() => run("resolvida")} className="rounded-md border px-3 py-1 hover:bg-muted disabled:opacity-50">
                Marcar como resolvida
              </button>
            )}
            <button type="button" disabled={pending} onClick={() => run("por_validar")} className="rounded-md border px-3 py-1 hover:bg-muted disabled:opacity-50">
              Voltar a validar
            </button>
          </div>
        </div>
      )}
      {msg && <p className="text-xs text-negative">{msg}</p>}
    </li>
  );
}

export function ChangesTab({ changes, caseNames, canEdit }: { changes: ChangeView[]; caseNames: Record<string, string>; canEdit: boolean }) {
  const problems = changes.filter((c) => c.status === "problema").length;
  const [filter, setFilter] = useState<Filter>(problems > 0 ? "problema" : "todas");
  const current = FILTERS.find((f) => f.key === filter) ?? FILTERS[FILTERS.length - 1];
  const shown = changes.filter((c) => current.match(c.status));

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Alterações que as rotinas (ou o Claude) fizeram no Shopify e na PrimeFlow: trocas de artigo em encomendas ainda por pagar,
        moradas e encomendas provisórias. A rotina chefe confere cada uma de hora a hora e marca-a como validada, em espera ou com
        problema, e avisa-o quando algo não ficou bem. Depois de resolver um problema, marque-o como resolvido; «Voltar a validar» pede
        ao chefe que confira outra vez.
      </p>
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={cn("rounded-md border px-3 py-1 text-sm", filter === f.key ? "bg-foreground text-background" : "hover:bg-muted")}
          >
            {f.label} ({changes.filter((c) => f.match(c.status)).length})
          </button>
        ))}
      </div>
      {shown.length === 0 && <p className="text-sm text-muted-foreground">Sem alterações neste estado.</p>}
      <ul className="space-y-3">
        {shown.map((ch) => (
          <ChangeItem key={ch.id} ch={ch} caseName={ch.caseId ? caseNames[ch.caseId] : undefined} canEdit={canEdit} />
        ))}
      </ul>
    </div>
  );
}

/** Resumo no cartão do caso: o que foi alterado no Shopify e na PrimeFlow e se o chefe já validou. */
export function CaseChanges({ changes }: { changes: ChangeView[] }) {
  if (changes.length === 0) return null;
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="text-xs font-medium text-muted-foreground">Alterações no Shopify e na PrimeFlow</p>
      {changes.map((ch) => (
        <div key={ch.id} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={ch.status} />
            <span>{ch.summary || KIND_LABEL[ch.kind] || ch.kind}</span>
          </div>
          {ch.status === "problema" && ch.validation.note && <p className="text-xs text-negative">{ch.validation.note}</p>}
          {(ch.status === "por_validar" || ch.status === "em_curso") && (
            <p className="text-xs text-muted-foreground">Antes de aprovar a resposta ao cliente, convém esperar pela validação do chefe.</p>
          )}
          {ch.status === "em_espera" && ch.validation.note && <p className="text-xs text-muted-foreground">{ch.validation.note}</p>}
        </div>
      ))}
    </div>
  );
}
