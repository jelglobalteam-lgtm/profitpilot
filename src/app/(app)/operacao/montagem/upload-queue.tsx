"use client";

/**
 * Carregamentos de criativos em segundo plano: continuam enquanto se navega
 * na app (só param se fechar ou recarregar o separador). O quadro no canto
 * mostra o progresso em qualquer página.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Check, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { creativesUploadedAction } from "./actions";
import { uploadFiles, type PendingFile } from "./shared";

export type UploadJob = {
  id: string;
  buildId: string;
  tag: string;
  done: number;
  total: number;
  errors: string[];
  finished: boolean;
};

let jobs: UploadJob[] = [];
const listeners = new Set<() => void>();
const EMPTY: UploadJob[] = [];

function emit() {
  for (const l of listeners) l();
}

function update(id: string, change: Partial<UploadJob>) {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...change } : j));
  emit();
}

function running() {
  return jobs.some((j) => !j.finished);
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!running()) return;
  e.preventDefault();
  e.returnValue = "";
}

/** Começa a carregar e volta logo; o progresso aparece no quadro. */
export function startUpload(buildId: string, tag: string, files: PendingFile[]) {
  if (!files.length) return;
  const id = `${buildId}-${Date.now()}`;
  jobs = [...jobs, { id, buildId, tag, done: 0, total: files.length, errors: [], finished: false }];
  emit();
  window.addEventListener("beforeunload", onBeforeUnload);
  void uploadFiles(buildId, "creative", files, (done) => update(id, { done }))
    .then((errors) => {
      update(id, { errors, finished: true });
      // Já há imagens para avaliar: fica a tarefa (se falhar, a pasta mostra «Por avaliar» na mesma).
      if (errors.length < files.length) void creativesUploadedAction(buildId).catch(() => undefined);
      // Sem erros: o aviso sai sozinho ao fim de alguns segundos.
      if (!errors.length) setTimeout(() => dismiss(id), 6000);
    })
    .catch((e) => update(id, { errors: [e instanceof Error ? e.message : "erro"], finished: true }))
    .finally(() => {
      if (!running()) window.removeEventListener("beforeunload", onBeforeUnload);
    });
}

function dismiss(id: string) {
  jobs = jobs.filter((j) => j.id !== id || !j.finished);
  emit();
}

/** Fecha todos os avisos dos carregamentos que já terminaram. */
function dismissAll() {
  jobs = jobs.filter((j) => !j.finished);
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useUploadJobs() {
  return useSyncExternalStore(
    subscribe,
    () => jobs,
    () => EMPTY,
  );
}

export function UploadTray() {
  const router = useRouter();
  const list = useUploadJobs();
  // Atualiza a página a cada 5 imagens e no fim, para os criativos irem aparecendo.
  const done = list.reduce((n, j) => n + j.done, 0);
  const finished = list.filter((j) => j.finished).length;
  const last = useRef({ done, finished });
  useEffect(() => {
    if (done - last.current.done >= 5 || finished !== last.current.finished) {
      last.current = { done, finished };
      router.refresh();
    }
  }, [done, finished, router]);

  if (!list.length) return null;
  return (
    <div className="fixed bottom-24 right-4 z-40 flex max-h-[70vh] w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 lg:bottom-4">
      {finished > 1 && (
        <button
          type="button"
          onClick={dismissAll}
          className="self-end rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium shadow-lg hover:bg-muted"
        >
          Limpar todas ({finished})
        </button>
      )}
      <div className="space-y-2 overflow-y-auto">
      {list.map((j) => {
        const ok = j.total - j.errors.length;
        return (
          <div key={j.id} className="rounded-xl border border-border bg-surface p-3 text-sm shadow-lg">
            <div className="flex items-center gap-2">
              {j.finished ? (
                <Check className={cn("h-4 w-4 shrink-0", j.errors.length ? "text-warning" : "text-positive")} />
              ) : (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none text-muted-foreground" />
              )}
              <p className="min-w-0 flex-1 truncate">
                <b>{j.tag}</b>{" "}
                <span className="text-muted-foreground tabular-nums">
                  {j.finished
                    ? `${ok} ${ok === 1 ? "criativo carregado" : "criativos carregados"}`
                    : `a carregar ${j.done}/${j.total}…`}
                </span>
              </p>
              <Link href={`/operacao/montagem/${j.buildId}`} className="text-xs font-medium text-accent hover:underline">
                Abrir
              </Link>
              {j.finished && (
                <button
                  type="button"
                  aria-label="Fechar"
                  onClick={() => dismiss(j.id)}
                  className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {!j.finished && (
              <>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-accent" style={{ width: `${Math.round((j.done / j.total) * 100)}%` }} />
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">Pode continuar a trabalhar. Não feche este separador.</p>
              </>
            )}
            {j.errors.length > 0 && (
              <p className="mt-1.5 line-clamp-3 text-xs text-negative" title={j.errors.join("\n")}>
                {j.errors.length} não carregaram: {j.errors.join(" · ")}
              </p>
            )}
          </div>
        );
      })}
      </div>
    </div>
  );
}
