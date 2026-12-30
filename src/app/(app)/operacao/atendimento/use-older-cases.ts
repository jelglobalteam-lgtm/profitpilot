import { useEffect, useMemo, useState } from "react";
import { coversPage, withOlder, type OlderRead } from "@/lib/cs-case-lite";
import type { CsData } from "@/lib/cs-data";
import type { CsCaseView } from "@/lib/cs-types";

type Read = OlderRead<CsCaseView>;

/** A última leitura desta sessão do browser: ao voltar à página, os resolvidos já lá estão. */
let last: { at: number; read: Read } | null = null;

/** Cada decisão relê a página. Os resolvidos há dias quase não mudam, e o que mudar neles já vem na página. */
const READ_AGAIN_MS = 60_000;
const GIVE_UP_MS = 60_000;

async function readOlder(workspaceId: string): Promise<Read> {
  if (last?.read.workspaceId === workspaceId && Date.now() - last.at < READ_AGAIN_MS) return last.read;
  const r = await fetch("/api/cs-cases/resolvidos", { cache: "no-store", signal: AbortSignal.timeout(GIVE_UP_MS) });
  if (!r.ok) throw new Error(String(r.status));
  const read = (await r.json()) as Read;
  // Mudou-se de conta noutro separador do browser: estes casos não são desta página.
  if (read.workspaceId !== workspaceId) throw new Error("outra conta");
  last = { at: Date.now(), read };
  return read;
}

/**
 * Junta à página os casos resolvidos há dias, lidos depois de ela abrir para não a atrasarem.
 * `olderMissing`: quantos faltam enquanto não chegam (0 quando a lista está completa).
 */
export function useOlderCases(page: CsData) {
  const { workspaceId, olderCount } = page;
  const [read, setRead] = useState<Read | null>(last?.read ?? null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!olderCount) return;
    let alive = true;
    readOlder(workspaceId).then(
      (r) => {
        if (!alive) return;
        setRead(r);
        setFailed(false);
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [page, workspaceId, olderCount, attempt]);
  const mine = coversPage(read, page) ? read : null;
  const cases = useMemo(() => withOlder(page.cases, mine?.cases ?? []), [page.cases, mine]);
  const olderMissing = mine ? 0 : olderCount;
  const retryOlder = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };
  return { cases, olderMissing, olderFailed: failed && olderMissing > 0, retryOlder };
}
