"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleAlert, CircleCheck, Copy } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import { BackupRestore } from "@/components/settings/backup-restore";
import { ErrorNote, input, message, primary, secondary, when } from "@/components/settings/backup-ui";
import { createRecoveryKey, newRecoveryCode, normalizeRecoveryCode } from "@/lib/db-backup/format";
import type { BackupStatus } from "@/lib/db-backup/service";

async function post(path: string, body?: unknown): Promise<void> {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.ok) return;
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  throw new Error(j.error ?? "Não foi possível concluir. Tente outra vez.");
}

/** Cria o código no navegador, pede para o confirmar e só então liga as cópias. */
function RecoveryCodeSetup({ replacing, onDone, onCancel }: { replacing: boolean; onDone: () => void; onCancel: () => void }) {
  const [code] = useState(newRecoveryCode);
  const [copied, setCopied] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matches = normalizeRecoveryCode(typed) === normalizeRecoveryCode(code);

  async function save() {
    setBusy(true);
    setError("");
    try {
      await post("/api/copias/chave", await createRecoveryKey(code));
      onDone();
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-lg border border-border bg-background p-4">
      <p className="text-sm font-medium">1. Guarde este código em dois sítios seguros</p>
      <p className="mt-1 text-sm text-muted-foreground">
        Por exemplo, na aplicação Palavras-passe do telemóvel e escrito em papel. Só aparece agora. Sem ele, ninguém consegue
        abrir as cópias, nem nós.
      </p>
      <p className="mt-3 select-all break-words rounded-lg border border-border bg-surface p-3 text-center font-mono text-lg leading-relaxed" data-sensitive>
        {code}
      </p>
      <button
        type="button"
        className={`${secondary} mt-2 inline-flex w-full items-center justify-center gap-2 sm:w-auto`}
        onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true), () => setError("Não foi possível copiar. Carregue no código sem largar e escolha Copiar."))}
      >
        <Copy aria-hidden className="h-4 w-4" />
        {copied ? "Copiado" : "Copiar o código"}
      </button>
      <label className="mt-4 block text-sm font-medium" htmlFor="codigo-confirmar">
        2. Cole aqui o código, a partir do sítio onde o guardou
      </label>
      <input
        id="codigo-confirmar"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        className={`${input} mt-1 font-mono`}
      />
      {typed && !matches && <p className="mt-1 text-sm text-muted-foreground">Ainda não é igual ao código de cima.</p>}
      {replacing && (
        <p className="mt-3 text-sm text-muted-foreground">As cópias já feitas continuam a abrir só com o código antigo. Não o apague.</p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={!matches || busy} onClick={() => void save()}>
          {busy ? "Um momento…" : replacing ? "Passar a usar este código" : "Ligar as cópias"}
        </button>
        <button type="button" className={secondary} disabled={busy} onClick={onCancel}>
          Voltar
        </button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

function StatusLine({ status }: { status: BackupStatus }) {
  if (status.running) return <p className="mt-1 text-sm">A fazer uma cópia. Pode sair desta página.</p>;
  const bad = status.stale || status.lastError;
  const Icon = bad ? CircleAlert : CircleCheck;
  return (
    <p className="mt-1 flex items-start gap-2 text-sm">
      <Icon aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 ${bad ? "text-negative" : "text-positive"}`} />
      <span>
        {status.lastSuccessAt ? `Última cópia boa a ${when(status.lastSuccessAt)}.` : "Ainda não há nenhuma cópia."}
        {status.stale && " Passaram mais de oito dias desde a última."}
        {status.lastError && ` A última tentativa falhou: ${status.lastError}`}
      </span>
    </p>
  );
}

/** Definições, Cópias: ligar a cópia semanal, ver as que há e repor o que se perdeu. */
export function BackupPanel() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/copias", { cache: "no-store" });
      if (!r.ok) throw new Error("Não foi possível ver o estado das cópias. Atualize a página.");
      setStatus((await r.json()) as BackupStatus);
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  useEffect(() => {
    if (!status?.running) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [status?.running, load]);

  async function backupNow() {
    setStarting(true);
    try {
      await post("/api/copias/agora");
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setStarting(false);
    }
  }

  if (!status) return error ? <ErrorNote>{error}</ErrorNote> : <div className="h-24 animate-pulse rounded-lg bg-muted" />;

  return (
    <div className="space-y-8">
      <section id="copias">
        <h2 className="flex items-center text-lg font-semibold">
          Cópias da base de dados
          <HelpTip label="O que fica na cópia">
            Tudo o que a app guarda: acessos, encomendas, custos, casos de clientes e mensagens. Fica cifrado num armazém à parte
            e só abre com o seu código de recuperação. Guardam-se as últimas oito. As definições da Vercel não ficam na cópia.
          </HelpTip>
        </h2>

        {!status.storageReady ? (
          <p className="mt-1 text-sm text-muted-foreground">
            Falta criar o armazém na Vercel: Storage, Create Storage, Blob, acesso Private, ligado ao projeto profitpilot. Depois
            de criado, a app só o vê na publicação seguinte.
          </p>
        ) : !status.enabled ? (
          <>
            <p className="mt-1 text-sm text-muted-foreground">
              Desligadas. Depois de ligar, a app faz uma cópia todos os domingos de madrugada.
            </p>
            {!creating && (
              <button type="button" className={`${primary} mt-3 w-full sm:w-auto`} onClick={() => setCreating(true)}>
                Criar o código de recuperação
              </button>
            )}
          </>
        ) : (
          <>
            <StatusLine status={status} />
            {!creating && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={starting || status.running} onClick={() => void backupNow()}>
                  {starting || status.running ? "A copiar…" : "Fazer uma cópia agora"}
                </button>
                <button type="button" className={secondary} onClick={() => setCreating(true)}>
                  Mudar o código
                </button>
              </div>
            )}
          </>
        )}

        {creating && (
          <RecoveryCodeSetup
            replacing={status.enabled}
            onCancel={() => setCreating(false)}
            onDone={() => {
              setCreating(false);
              void load();
            }}
          />
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
      </section>

      {status.backups.length > 0 && <BackupRestore backups={status.backups} />}
    </div>
  );
}
