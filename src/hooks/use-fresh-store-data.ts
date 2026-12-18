"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const MAX_AGE_MS = 10 * 60_000;
/** Uma sincronização normal fecha em poucos passos; isto só evita um ciclo sem fim. */
const MAX_STEPS = 60;

type SyncStatus = { continue?: boolean; error?: string | null };

async function post(url: string, body: unknown): Promise<SyncStatus> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as SyncStatus;
  if (!res.ok) throw new Error(json.error ?? "Não foi possível atualizar.");
  return json;
}

/**
 * Traz as encomendas e o gasto em anúncios de hoje quando os dados da app têm
 * mais de 10 minutos. Corre ao abrir a página e no botão «Atualizar agora».
 */
export function useFreshStoreData(opts: {
  storeId: string;
  lastSyncAt: string | null | undefined;
  adsUrl: string;
  onFresh: () => Promise<unknown> | void;
}) {
  const { storeId, lastSyncAt, adsUrl, onFresh } = opts;
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const autoFor = useRef<string | null>(null);
  const onFreshRef = useRef(onFresh);
  useEffect(() => {
    onFreshRef.current = onFresh;
  }, [onFresh]);

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setRefreshing(true);
    setError(null);
    try {
      const ads = post(adsUrl, { store: storeId }).catch(() => ({}));
      let status = await post(`/api/stores/${storeId}/sync`, { action: "start" });
      for (let i = 0; status.continue && i < MAX_STEPS; i++) {
        status = await post(`/api/stores/${storeId}/sync`, { action: "step" });
      }
      if (status.error) throw new Error(status.error);
      await ads;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível atualizar.");
    } finally {
      await onFreshRef.current();
      running.current = false;
      setRefreshing(false);
    }
  }, [adsUrl, storeId]);

  useEffect(() => {
    if (lastSyncAt === undefined || autoFor.current === storeId) return;
    autoFor.current = storeId;
    const age = lastSyncAt ? Date.now() - Date.parse(lastSyncAt) : Infinity;
    if (age <= MAX_AGE_MS) return;
    const t = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(t);
  }, [lastSyncAt, refresh, storeId]);

  return { refresh, refreshing, error };
}
