"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Com a página aberta, mostra de novo o que já está na base de dados. */
const REFRESH_MS = 30 * 60_000;
const ORDERS_MAX_AGE_MS = 30 * 60_000;
/** Uma sincronização normal fecha em poucos passos; isto só evita um ciclo sem fim. */
const MAX_STEPS = 60;

type StepResult = { continue?: boolean; error?: string | null };

async function post(url: string, body: unknown): Promise<StepResult> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as StepResult;
  if (!res.ok || json.error) throw new Error(json.error || "Não foi possível atualizar.");
  return json;
}

async function syncOrders(storeId: string) {
  const url = `/api/stores/${storeId}/sync`;
  let step = await post(url, { action: "start" });
  for (let i = 0; step.continue && i < MAX_STEPS; i++) step = await post(url, { action: "step" });
}

/**
 * O gasto em anúncios lê-se à 1:00 e só volta a pedir-se no botão (Emanuel, 23/12/2026 22:35).
 * As encomendas só se pedem quando a loja não as recebe sozinha, ou no botão.
 */
export function useFreshStoreData(opts: {
  storeId: string;
  adsUrl: string;
  /** undefined enquanto a página ainda não leu os dados. */
  orders: { live: boolean; readAt: string | null } | undefined;
  onFresh: () => Promise<unknown> | void;
}) {
  const { storeId, adsUrl, orders, onFresh } = opts;
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const latest = useRef({ orders, onFresh });
  useEffect(() => {
    latest.current = { orders, onFresh };
  }, [orders, onFresh]);

  const run = useCallback(
    async (manual: boolean) => {
      if (running.current) return;
      running.current = true;
      const o = latest.current.orders;
      const age = o?.readAt ? Date.now() - Date.parse(o.readAt) : Infinity;
      const needOrders = manual || (o != null && !o.live && age > ORDERS_MAX_AGE_MS);
      if (!manual && !needOrders) {
        await latest.current.onFresh();
        running.current = false;
        return;
      }
      setRefreshing(true);
      setError(null);
      const results = await Promise.allSettled([
        manual ? post(adsUrl, { store: storeId, force: true }) : null,
        needOrders ? syncOrders(storeId) : null,
      ]);
      const failed = results.find((r) => r.status === "rejected");
      // Sozinho falha em silêncio (por exemplo, quem só pode ver): a hora da leitura fica à vista.
      if (manual && failed) {
        setError(failed.reason instanceof Error ? failed.reason.message : "Não foi possível atualizar.");
      }
      await latest.current.onFresh();
      running.current = false;
      setRefreshing(false);
    },
    [adsUrl, storeId],
  );

  const ready = orders !== undefined;
  useEffect(() => {
    if (!ready) return;
    const first = setTimeout(() => {
      const o = latest.current.orders;
      if (o && !o.live) void run(false);
    }, 0);
    const again = setInterval(() => {
      if (document.visibilityState === "visible") void run(false);
    }, REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(again);
    };
  }, [ready, run]);

  return { refresh: () => void run(true), refreshing, error };
}
