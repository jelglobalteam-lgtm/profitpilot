"use client";

import { useState, useTransition } from "react";
import { AGENT_SCOPES, type AgentScope } from "@/lib/agents/core";
import type { AgentKeyView } from "@/lib/agents/keys";
import { createAgentKeyAction, revokeAgentKeyAction } from "./agent-keys-actions";

const button = "rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60";
const date = (iso: string) => new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" });

/** Chaves do Claude e do Gemini. Cada uma só dá acesso ao que tiver marcado. */
export function AgentKeys({ keys }: { keys: AgentKeyView[] }) {
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<AgentScope[]>([]);
  const [fresh, setFresh] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const create = () =>
    start(async () => {
      const r = await createAgentKeyAction({ name, scopes });
      setError(r.error ?? "");
      if (!r.key) return;
      setFresh(r.key);
      setCopied(false);
      setName("");
      setScopes([]);
    });

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold">Chaves dos agentes</h3>
        <p className="mt-1 text-sm text-muted-foreground">Ligam o Claude e o Gemini à app em /api/agents. Nenhuma aprova, publica, envia mensagens ou vê clientes.</p>
      </div>
      {keys.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div>
                <p className="font-medium">{k.name} <span className="font-normal text-muted-foreground">…{k.ending}</span></p>
                <p className="text-xs text-muted-foreground">
                  {k.scopes.map((s) => AGENT_SCOPES[s]).join(" · ")} · {k.lastUsedAt ? `usada a ${date(k.lastUsedAt)}` : "nunca usada"}
                </p>
              </div>
              <button
                type="button"
                className={button}
                disabled={pending}
                onClick={() => {
                  if (window.confirm(`Anular a chave «${k.name}»? O agente deixa logo de entrar.`)) start(async () => setError((await revokeAgentKeyAction(k.id)).error ?? ""));
                }}
              >
                Anular
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-3 rounded-lg border border-border p-3">
        <label className="block text-xs font-medium text-muted-foreground">
          Nome do agente
          <input className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" value={name} maxLength={60} placeholder="Claude pesquisa" onChange={(e) => setName(e.target.value)} />
        </label>
        <fieldset className="space-y-1 text-sm">
          <legend className="text-xs font-medium text-muted-foreground">Acessos</legend>
          {(Object.keys(AGENT_SCOPES) as AgentScope[]).map((s) => (
            <label key={s} className="flex items-center gap-2">
              <input type="checkbox" checked={scopes.includes(s)} onChange={() => setScopes((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]))} />
              {AGENT_SCOPES[s]}
            </label>
          ))}
        </fieldset>
        <button type="button" className={button} disabled={pending || !name.trim() || !scopes.length} onClick={create}>Criar chave</button>
      </div>
      {fresh && (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <p className="font-medium">Copie a chave agora. Não volta a aparecer.</p>
          <code className="block break-all">{fresh}</code>
          <div className="flex gap-2">
            <button type="button" className={button} onClick={() => navigator.clipboard.writeText(fresh).then(() => setCopied(true), () => setError("Não foi possível copiar. Selecione o texto."))}>{copied ? "Copiada" : "Copiar"}</button>
            <button type="button" className={button} onClick={() => setFresh("")}>Já guardei</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
    </div>
  );
}
