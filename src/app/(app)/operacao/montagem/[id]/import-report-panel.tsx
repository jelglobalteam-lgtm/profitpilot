"use client";

/* eslint-disable @next/next/no-img-element */

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AlertCircle, Check, ExternalLink, MessageSquare, RotateCcw } from "lucide-react";
import type { BuildView } from "@/lib/collection-build/views";
import { cn } from "@/lib/utils";
import { planMessage } from "@/lib/collection-build/import-checks";
import {
  confirmImportAction,
  refreshImportReportAction,
  setImportPlanNoteAction,
  setImportReviewAction,
} from "../actions";

type RunFn = (
  label: string,
  fn: () => Promise<{ ok?: boolean; error?: string } & Record<string, unknown>>,
) => void;

const fmtDate = (iso: string) =>
  iso
    ? new Date(iso).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "";

const money = (n: number | null, cur: string) =>
  n == null ? "" : `${n.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;

/**
 * Pedido do WhatsApp, importação a correr no servidor e relatório da
 * importação: o que mudou, a verificação contra as regras e a validação
 * («Está bem» / «Pedir alterações»).
 */
export function ImportReportPanel({ view, run, disabled }: { view: BuildView; run: RunFn; disabled: boolean }) {
  const router = useRouter();
  const { origin, run: bg, report, review, plan, confirmedAt } = view.importInfo;
  const [planNote, setPlanNote] = useState(plan?.note ?? "");
  const [adjusting, setAdjusting] = useState(false);
  const [note, setNote] = useState(review?.status === "changes" ? review.note : "");
  const [asking, setAsking] = useState(false);
  const [showProducts, setShowProducts] = useState(false);

  // A correr no servidor: atualiza sozinha.
  useEffect(() => {
    if (!bg?.running) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [bg?.running, router]);

  if (!origin && !bg && !report && !plan) return null;
  const waitingConfirm = Boolean(plan && !confirmedAt);
  const card = "rounded-xl border border-border bg-surface";
  const errors = report?.checks.filter((c) => c.level === "erro") ?? [];
  const warnings = report?.checks.filter((c) => c.level === "aviso") ?? [];

  return (
    <section className={cn(card, "space-y-3 p-4")}>
      {origin && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <MessageSquare className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            Pedido no WhatsApp (grupo Chefe JEL), {fmtDate(origin.at)}
            {origin.sender ? `, por ${origin.sender}` : ""}.
          </span>
        </p>
      )}

      {waitingConfirm && plan && (
        <div className="space-y-2 rounded-lg border border-accent/40 bg-accent/5 p-3">
          <h3 className="text-sm font-semibold">Antes de importar: o que vai ser feito</h3>
          <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed">
            {planMessage(plan).split("\n").slice(2, -2).join("\n")}
          </pre>
          <p className="text-sm font-medium">Falta alguma coisa ou quer ajustar algo antes de importar?</p>
          {adjusting ? (
            <div className="space-y-2">
              <textarea
                value={planNote}
                onChange={(e) => setPlanNote(e.target.value)}
                rows={3}
                maxLength={2000}
                placeholder="Ex.: não importar para a Marlow; etiqueta AC070; lembrar a tabela de tamanhos."
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={disabled || !planNote.trim()}
                  onClick={() => {
                    run("A guardar o ajuste", () => setImportPlanNoteAction({ id: view.id, note: planNote }));
                    setAdjusting(false);
                  }}
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-50"
                >
                  Enviar ao Chefe
                </button>
                <button type="button" onClick={() => setAdjusting(false)} className="rounded-lg border border-border px-3 py-1.5 text-xs">
                  Cancelar
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={disabled}
                onClick={() => run("A confirmar e a começar a importação", () => confirmImportAction(view.id))}
                className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" /> Confirmar e importar
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setAdjusting(true)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              >
                Pedir ajuste
              </button>
            </div>
          )}
        </div>
      )}

      {bg?.running && (
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
          <b>A importar no servidor</b> ({bg.done}/{bg.total} produtos). {bg.message} Não precisa de deixar a página aberta.
        </p>
      )}
      {!bg?.running && !report && bg?.message && (
        <p className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">{bg.message}</p>
      )}

      {report && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Relatório da importação</h3>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">{fmtDate(report.at)}</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => run("A verificar outra vez as lojas", () => refreshImportReportAction(view.id))}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 hover:bg-muted/40 disabled:opacity-50"
                title="Volta a ler os produtos nas lojas e refaz a verificação"
              >
                <RotateCcw className="h-3 w-3" /> Verificar outra vez
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs">
            <span className="rounded-full bg-muted/50 px-2.5 py-1">
              {report.counts.created} {report.counts.created === 1 ? "criado" : "criados"}
            </span>
            {report.counts.existing > 0 && (
              <span className="rounded-full bg-muted/50 px-2.5 py-1">{report.counts.existing} já existiam</span>
            )}
            <span
              className={cn(
                "rounded-full px-2.5 py-1",
                report.counts.errors ? "bg-negative/10 text-negative" : "bg-positive/10 text-positive",
              )}
            >
              {report.counts.errors} {report.counts.errors === 1 ? "erro" : "erros"}
            </span>
            <span className={cn("rounded-full px-2.5 py-1", report.counts.warnings ? "bg-warning/10 text-warning" : "bg-muted/50")}>
              {report.counts.warnings} {report.counts.warnings === 1 ? "aviso" : "avisos"}
            </span>
          </div>

          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">O que foi alterado</p>
            <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed">
              {report.changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </div>

          {report.stores.some((s) => s.collectionUrl) && (
            <div className="flex flex-wrap gap-1.5">
              {report.stores
                .filter((s) => s.collectionUrl)
                .map((s) => (
                  <a
                    key={s.id}
                    href={s.collectionUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted/40"
                  >
                    {s.name} <ExternalLink className="h-3 w-3" />
                  </a>
                ))}
            </div>
          )}

          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">Verificação contra as regras da app</p>
            {errors.length === 0 && warnings.length === 0 && report.failed.length === 0 ? (
              <p className="flex items-center gap-1.5 text-xs text-positive">
                <Check className="h-3.5 w-3.5" /> Tudo de acordo com as regras.
              </p>
            ) : (
              <ul className="space-y-1 text-xs">
                {report.failed.map((f, i) => (
                  <li key={`f${i}`} className="flex items-start gap-1.5 text-negative">
                    <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" /> Não importado: {f.title} ({f.error})
                  </li>
                ))}
                {[...errors, ...warnings].map((c, i) => (
                  <li key={i} className={cn("flex items-start gap-1.5", c.level === "erro" ? "text-negative" : "text-warning")}>
                    <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" />
                    <span>
                      <b>{c.store}</b>
                      {c.jel ? ` ${c.jel}` : ""}: {c.text}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowProducts((v) => !v)}
              className="text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {showProducts ? "Esconder" : "Ver"} produtos por loja ({report.products.length})
            </button>
            {showProducts && (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[640px] text-xs">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="py-1 pr-2 font-medium">Origem</th>
                      {report.stores.map((s) => (
                        <th key={s.id} className="py-1 pr-2 font-medium">
                          {s.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.products.map((p) => (
                      <tr key={p.jel || p.sourceTitle} className="border-t border-border align-top">
                        <td className="py-1.5 pr-2">
                          <div className="flex gap-2">
                            {p.image && <img src={p.image} alt="" className="h-10 w-10 shrink-0 rounded object-cover" />}
                            <div>
                              <p>{p.sourceTitle}</p>
                              <p className="text-muted-foreground">
                                {money(p.sourcePrice, report.origin.currency)} · {p.jel}
                                {p.created ? "" : " · já existia"}
                              </p>
                            </div>
                          </div>
                        </td>
                        {report.stores.map((s) => {
                          const x = p.stores[s.id];
                          return (
                            <td key={s.id} className="py-1.5 pr-2">
                              {x ? (
                                <>
                                  <p>{x.title}</p>
                                  <p className="text-muted-foreground">
                                    {money(x.price, s.currency)}
                                    {x.compareAt != null && <span className="line-through"> {money(x.compareAt, s.currency)}</span>}
                                  </p>
                                  {x.options && <p className="text-muted-foreground">{x.options}</p>}
                                </>
                              ) : (
                                <span className="text-muted-foreground">sem produto</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-border pt-3">
            <p className="text-sm font-medium">As alterações estão bem feitas? Quer mais alguma alteração?</p>
            {review && !asking && (
              <p className={cn("text-xs", review.status === "ok" ? "text-positive" : "text-warning")}>
                {review.status === "ok" ? "Validada" : "Pediu alterações"} em {fmtDate(review.at)}
                {review.status === "changes" && review.note ? `: ${review.note}` : "."}
              </p>
            )}
            {asking ? (
              <div className="space-y-2">
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  placeholder="Ex.: na Marlow o título deve levar o nome no fim; preços da Monique 5 € abaixo."
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={disabled || !note.trim()}
                    onClick={() => {
                      run("A guardar o pedido de alterações", () =>
                        setImportReviewAction({ id: view.id, status: "changes", note }),
                      );
                      setAsking(false);
                    }}
                    className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-50"
                  >
                    Enviar ao Chefe
                  </button>
                  <button
                    type="button"
                    onClick={() => setAsking(false)}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => run("A guardar a validação", () => setImportReviewAction({ id: view.id, status: "ok" }))}
                  className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" /> Está bem
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setAsking(true)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                >
                  Pedir alterações
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
