import { createContext, useEffect, useMemo, useState } from "react";
import { TEXTS_PER_PAGE, textIsCurrent, withText, type CaseText } from "@/lib/cs-case-lite";
import type { CsCaseView } from "@/lib/cs-types";

/** O que já se leu nesta sessão do browser: voltar a um caso, ou à página, não o pede outra vez. */
const read = new Map<string, CaseText>();

async function fetchPage(query: string): Promise<CaseText[]> {
  const r = await fetch(`/api/cs-cases/textos?${query}`, { cache: "no-store" });
  if (!r.ok) throw new Error(String(r.status));
  const { texts } = (await r.json()) as { texts: CaseText[] };
  for (const t of texts) {
    const had = read.get(t.id);
    if (!had || had.updatedAt <= t.updatedAt) read.set(t.id, t);
  }
  return texts;
}

async function fetchOne(id: string): Promise<void> {
  if (!(await fetchPage(`id=${id}`)).length) throw new Error("O caso já não existe.");
}

async function fetchAll(): Promise<void> {
  for (let page = 0; (await fetchPage(`page=${page}`)).length === TEXTS_PER_PAGE; page++);
}

/**
 * Traz a cronologia, os emails e a resposta que a lista não traz: do caso aberto e, quando se procura no texto (`all`), de todos.
 * `missing`: ainda há casos cujo texto não se pode procurar.
 */
export function useCaseTexts(cases: CsCaseView[], openId: string | null, all: boolean) {
  const [texts, setTexts] = useState<ReadonlyMap<string, CaseText>>(() => new Map(read));
  const [failed, setFailed] = useState<{ one: string | null; all: boolean }>({ one: null, all: false });
  const [attempt, setAttempt] = useState(0);
  const full = useMemo(() => cases.map((c) => withText(c, texts.get(c.id))), [cases, texts]);

  const open = cases.find((c) => c.id === openId);
  /** Muda quando o caso muda: volta a ler-se. */
  const wanted = open?.lite && !textIsCurrent(open, texts.get(open.id)) ? `${open.id}|${open.updatedAt}|${open.timelineCount}` : null;
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    const id = wanted.split("|")[0];
    fetchOne(id).then(
      () => {
        if (!alive) return;
        setTexts(new Map(read));
        setFailed((f) => ({ ...f, one: null }));
      },
      () => alive && setFailed((f) => ({ ...f, one: id })),
    );
    return () => {
      alive = false;
    };
  }, [wanted, attempt]);

  const missing = full.some((c) => c.lite);
  const [readAll, setReadAll] = useState<CsCaseView[] | null>(null);
  // Uma vez por leitura da página: um caso que mude entretanto não obriga a ler tudo sem parar.
  const wantAll = all && missing && readAll !== cases;
  useEffect(() => {
    if (!wantAll) return;
    let alive = true;
    // Espera que se acabe de escrever.
    const t = setTimeout(
      () =>
        fetchAll().then(
          () => {
            if (!alive) return;
            setTexts(new Map(read));
            setReadAll(cases);
            setFailed((f) => ({ ...f, all: false }));
          },
          () => alive && (setReadAll(cases), setFailed((f) => ({ ...f, all: true }))),
        ),
      400,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [wantAll, cases]);

  const retry = () => {
    setFailed({ one: null, all: false });
    setReadAll(null);
    setAttempt((n) => n + 1);
  };
  return { cases: full, missing, readingAll: wantAll, failedAll: failed.all, failedOne: failed.one !== null && failed.one === openId, retry };
}

/** Para o caso aberto dizer que o texto não chegou e deixar tentar de novo. */
export const CaseTextState = createContext<{ failed: boolean; retry: () => void }>({ failed: false, retry: () => {} });
