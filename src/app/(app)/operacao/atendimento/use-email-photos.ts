"use client";

import { useCallback, useSyncExternalStore } from "react";
import { PHOTOS_LOADING, applyLine, takeLines, type EmailPhotosState } from "@/lib/email-photos-core";

/**
 * As fotografias do email de um caso, pedidas uma só vez para o cartão e para a janela de comparar.
 * Ficam só na memória desta página, para reabrir um caso ser imediato: não se guardam em lado nenhum.
 */
type Entry = { state: EmailPhotosState; subs: Set<() => void>; run: number; stale?: boolean };
const entries = new Map<string, Entry>();
const KEEP = 8;
const NO_LINK: EmailPhotosState = { ...PHOTOS_LOADING, done: true };
const FAILED = "Não foi possível carregar as fotografias.";

async function read(entry: Entry, caseId: string) {
  const run = ++entry.run;
  entry.stale = false;
  const set = (s: EmailPhotosState) => {
    if (run !== entry.run) return;
    entry.state = s;
    entry.subs.forEach((f) => f());
  };
  set(PHOTOS_LOADING);
  let state = PHOTOS_LOADING;
  try {
    const r = await fetch(`/api/cs-cases/${caseId}/photos`);
    if (!r.ok || !r.body) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      return set({ ...state, done: true, error: j.error || FAILED });
    }
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const { lines, rest } = takeLines(buffer + value);
      buffer = rest;
      if (!lines.length) continue;
      state = lines.reduce(applyLine, state);
      set(state);
    }
    // Cortado a meio, sem a linha final: as que chegaram ficam à vista.
    if (!state.done) set({ ...state, done: true, error: FAILED });
  } catch {
    set({ ...state, done: true, error: FAILED });
  }
}

function open(key: string, caseId: string): Entry {
  let entry = entries.get(key);
  const fresh = !entry;
  entry ??= { state: PHOTOS_LOADING, subs: new Set(), run: 0 };
  entries.delete(key);
  entries.set(key, entry);
  // Uma leitura que falhou repete-se da próxima vez que alguém a pede.
  if (fresh || entry.stale || (entry.state.done && entry.state.error)) void read(entry, caseId);
  for (const [k, e] of entries) {
    if (entries.size <= KEEP) break;
    if (!e.subs.size && k !== key) entries.delete(k);
  }
  return entry;
}

/** O email pode ter mudado: a próxima vez que se abrir, lê-se de novo. */
export function rereadEmailPhotos(caseId: string) {
  for (const [key, entry] of entries) if (key.startsWith(`${caseId}|`)) entry.stale = true;
}

export function useEmailPhotos(caseId: string, url: string | null): EmailPhotosState {
  const key = url ? `${caseId}|${url}` : null;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!key) return () => {};
      const entry = open(key, caseId);
      entry.subs.add(onChange);
      return () => void entry.subs.delete(onChange);
    },
    [key, caseId],
  );
  const get = () => (key ? (entries.get(key)?.state ?? PHOTOS_LOADING) : NO_LINK);
  return useSyncExternalStore(subscribe, get, () => (key ? PHOTOS_LOADING : NO_LINK));
}
