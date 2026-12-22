"use client";

import { useMemo, useState } from "react";
import { ErrorNote, backupDate, input, message, primary, secondary, when } from "@/components/settings/backup-ui";
import { openBackupKey, openCollection, type BackupManifest } from "@/lib/db-backup/format";
import { MAX_BROWSER_BYTES, collectionLabel, fieldLabel, isRestorable } from "@/lib/db-backup/policy";
import type { CopyRecord } from "@/lib/db-backup/browse";
import type { Comparison } from "@/lib/db-backup/restore";

type Opened = { manifest: BackupManifest; key: CryptoKey };
type Loaded = { name: string; records: CopyRecord[] };

const SHOWN = 30;

async function download(path: string): Promise<Response> {
  const r = await fetch(path, { cache: "no-store" });
  if (r.ok) return r;
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  throw new Error(j.error ?? "Não foi possível abrir a cópia. Tente outra vez.");
}

/** Mostra o que muda num registo e pede confirmação antes de o repor. */
function RecordView({ backupId, collection, record, onClose }: { backupId: string; collection: string; record: CopyRecord; onClose: () => void }) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const canRestore = isRestorable(collection);

  async function run(action: "comparar" | "repor") {
    setBusy(true);
    setError("");
    try {
      const { askRestore } = await import("@/lib/db-backup/browse");
      const ask = { action, backupId, collection, records: [record.raw] };
      if (action === "comparar") setComparison(await askRestore<Comparison>(ask));
      else {
        const r = await askRestore<{ created: boolean }>(ask);
        setDone(r.created ? "Reposto: o registo voltou a existir." : "Reposto: o registo ficou como estava na cópia.");
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const identical = comparison?.exists && comparison.changes.length === 0;
  return (
    <div className="mt-3 rounded-lg border border-border bg-background p-4">
      <p className="break-words text-sm font-medium" data-sensitive>{record.label}</p>
      {record.detail && <p className="text-xs text-muted-foreground" data-sensitive>{record.detail}</p>}

      {comparison && !done && (
        <div className="mt-3 text-sm">
          {!comparison.exists && <p>Este registo já não existe na app.</p>}
          {identical && <p>Está igual ao que há na app. Não é preciso repor.</p>}
          {comparison.changes.length > 0 && (
            <ul className="space-y-2">
              {comparison.changes.map((c) => (
                <li key={c.field} className="rounded-lg border border-border p-2">
                  <p className="text-xs font-medium text-muted-foreground">{fieldLabel(c.field)}</p>
                  <p className="break-words" data-sensitive>Na cópia: {c.copy}</p>
                  <p className="break-words text-muted-foreground" data-sensitive>Agora: {c.now}</p>
                </li>
              ))}
            </ul>
          )}
          {!canRestore && !identical && (
            <p className="mt-2 text-muted-foreground">
              Aqui só se consulta. Repor este tipo de registo podia repetir um envio ou devolver um acesso: peça ao Chefe.
            </p>
          )}
        </div>
      )}
      {done && <p role="status" className="mt-3 text-sm text-positive">{done}</p>}
      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="mt-3 flex flex-wrap gap-2">
        {!comparison && (
          <button type="button" className={primary} disabled={busy} onClick={() => void run("comparar")}>
            {busy ? "A comparar…" : "Comparar com o que há agora"}
          </button>
        )}
        {comparison && !identical && canRestore && !done && (
          <button type="button" className={primary} disabled={busy} onClick={() => void run("repor")}>
            {busy ? "A repor…" : comparison.exists ? "Substituir pelo que está na cópia" : "Repor este registo"}
          </button>
        )}
        <button type="button" className={secondary} disabled={busy} onClick={onClose}>
          {done ? "Fechar" : "Voltar"}
        </button>
      </div>
    </div>
  );
}

/** Volta a criar o que desapareceu de uma coleção, sem tocar no que existe. */
function MissingRecords({ backupId, loaded }: { backupId: string; loaded: Loaded }) {
  const [missing, setMissing] = useState<CopyRecord[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  async function check() {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const { askRestore, inBatches } = await import("@/lib/db-backup/browse");
      const gone = new Set<string>();
      for (const part of inBatches(loaded.records, () => 60)) {
        const r = await askRestore<{ missing: string[] }>({ action: "faltam", backupId, collection: loaded.name, ids: part.map((x) => x.id) });
        r.missing.forEach((id) => gone.add(id));
      }
      const list = loaded.records.filter((r) => gone.has(String(r.id)));
      setMissing(list);
      if (!list.length) setNote("Não falta nenhum: todos os registos da cópia ainda existem na app.");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function restore() {
    if (!missing) return;
    setBusy(true);
    setError("");
    let created = 0;
    try {
      const { askRestore, inBatches } = await import("@/lib/db-backup/browse");
      for (const part of inBatches(missing, (r) => r.raw.length + 20)) {
        const r = await askRestore<{ created: number }>({ action: "repor-em-falta", backupId, collection: loaded.name, records: part.map((x) => x.raw) });
        created += r.created;
      }
      setNote(created === 1 ? "Foi reposto 1 registo." : `Foram repostos ${created} registos.`);
      setMissing(null);
    } catch (e) {
      setError(`${message(e)}${created ? ` Antes disso foram repostos ${created}.` : ""}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 border-t border-border pt-4">
      {missing?.length ? (
        <>
          <p className="text-sm">
            {missing.length === 1 ? "Falta 1 registo na app." : `Faltam ${missing.length} registos na app.`} Alguns podem ter sido
            apagados de propósito. Os que existem não mudam.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={busy} onClick={() => void restore()}>
              {busy ? "A repor…" : missing.length === 1 ? "Repor o que falta" : `Repor os ${missing.length} que faltam`}
            </button>
            <button type="button" className={secondary} disabled={busy} onClick={() => setMissing(null)}>
              Voltar
            </button>
          </div>
        </>
      ) : (
        <button type="button" className={`${secondary} w-full sm:w-auto`} disabled={busy} onClick={() => void check()}>
          {busy ? "A verificar…" : "Ver o que falta na app"}
        </button>
      )}
      {note && <p role="status" className="mt-3 text-sm">{note}</p>}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

export function BackupRestore({ backups }: { backups: { id: string; size: number }[] }) {
  const [backupId, setBackupId] = useState(backups[0]?.id ?? "");
  const [code, setCode] = useState("");
  const [opened, setOpened] = useState<Opened | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<CopyRecord | null>(null);
  const [found, setFound] = useState<CopyRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const groups = useMemo(() => {
    const list = (opened?.manifest.collections ?? [])
      .filter((c) => c.count > 0)
      .map((c) => ({ ...c, label: collectionLabel(c.name) }))
      .sort((a, b) => a.label.localeCompare(b.label, "pt"));
    return [
      { label: "Pode repor", list: list.filter((c) => isRestorable(c.name)) },
      { label: "Só para consultar", list: list.filter((c) => !isRestorable(c.name)) },
    ];
  }, [opened]);

  async function attempt(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const open = () =>
    attempt(async () => {
      const manifest = (await (await download(`/api/copias/${backupId}`)).json()) as BackupManifest;
      const key = await openBackupKey(manifest, code);
      setCode("");
      setOpened({ manifest, key });
    });

  const choose = (name: string) =>
    attempt(async () => {
      setLoaded(null);
      setPicked(null);
      setQuery("");
      if (!opened || !name) return;
      const file = await (await download(`/api/copias/${backupId}/${name}`)).arrayBuffer();
      const { toRecord } = await import("@/lib/db-backup/browse");
      const records = (await openCollection(opened.manifest, opened.key, name, file)).map(toRecord);
      setLoaded({ name, records });
      setFound(records);
    });

  async function search(text: string) {
    setQuery(text);
    const { searchRecords } = await import("@/lib/db-backup/browse");
    if (loaded) setFound(searchRecords(loaded.records, text));
  }

  function close() {
    setOpened(null);
    setLoaded(null);
    setPicked(null);
    setError("");
  }

  return (
    <section id="repor-copia">
      <h2 className="text-lg font-semibold">Ver ou repor uma cópia</h2>
      {!opened ? (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void open();
          }}
        >
          <div>
            <label className="mb-1 block text-sm font-medium" htmlFor="copia-data">Cópia</label>
            <select id="copia-data" className={input} value={backupId} onChange={(e) => setBackupId(e.target.value)}>
              {backups.map((b) => (
                <option key={b.id} value={b.id}>
                  {when(backupDate(b.id))} ({(b.size / 1e6).toLocaleString("pt-PT", { maximumFractionDigits: 1 })} MB)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium" htmlFor="copia-codigo">Código de recuperação</label>
            <input
              id="copia-codigo"
              className={`${input} font-mono`}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              data-sensitive
            />
            <p className="mt-1 text-xs text-muted-foreground">A cópia abre-se neste aparelho. O código não é enviado.</p>
          </div>
          <button type="submit" className={`${primary} w-full sm:w-auto`} disabled={busy || !code.trim()}>
            {busy ? "A abrir…" : "Abrir a cópia"}
          </button>
        </form>
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-sm">
            Cópia de {when(opened.manifest.createdAt)}, aberta.{" "}
            <button type="button" className="font-medium text-accent hover:underline" onClick={close}>Fechar</button>
          </p>
          <div>
            <label className="mb-1 block text-sm font-medium" htmlFor="copia-colecao">O que procura</label>
            <select
              id="copia-colecao"
              className={input}
              value={loaded?.name ?? ""}
              disabled={busy}
              onChange={(e) => void choose(e.target.value)}
            >
              <option value="">Escolher…</option>
              {groups.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.list.map((c) => (
                    <option key={c.name} value={c.name} disabled={c.bytes > MAX_BROWSER_BYTES}>
                      {c.label} ({c.count.toLocaleString("pt-PT")}){c.bytes > MAX_BROWSER_BYTES ? ", grande demais para abrir aqui" : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {busy && <p className="mt-2 text-sm text-muted-foreground">A abrir…</p>}
          </div>

          {loaded && picked && (
            <RecordView key={String(picked.id)} backupId={backupId} collection={loaded.name} record={picked} onClose={() => setPicked(null)} />
          )}
          {loaded && !picked && (
            <>
              <input
                className={input}
                value={query}
                onChange={(e) => void search(e.target.value)}
                placeholder="Procurar por nome, número ou texto"
                aria-label="Procurar na cópia"
              />
              <ul className="divide-y divide-border rounded-lg border border-border">
                {found.slice(0, SHOWN).map((r) => (
                  <li key={String(r.id)}>
                    <button type="button" className="w-full px-3 py-2.5 text-left hover:bg-muted" onClick={() => setPicked(r)}>
                      <span className="block truncate text-sm font-medium" data-sensitive>{r.label}</span>
                      {r.detail && <span className="block truncate text-xs text-muted-foreground" data-sensitive>{r.detail}</span>}
                    </button>
                  </li>
                ))}
                {found.length === 0 && <li className="px-3 py-2.5 text-sm text-muted-foreground">Nada encontrado.</li>}
              </ul>
              {found.length > SHOWN && (
                <p className="text-xs text-muted-foreground">A mostrar {SHOWN} de {found.length.toLocaleString("pt-PT")}. Procure para encurtar a lista.</p>
              )}
              {isRestorable(loaded.name) && <MissingRecords key={loaded.name} backupId={backupId} loaded={loaded} />}
            </>
          )}
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </section>
  );
}
