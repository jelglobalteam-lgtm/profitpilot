"use client";

import { useOptimistic, useState, useTransition } from "react";
import { AGENT_SCOPES, ASSISTANTS, ASSISTANT_SHORT, canDo, type AgentScope, type Assignment, type Assistant } from "@/lib/agents/core";
import type { AgentKeyView } from "@/lib/agents/keys";
import { assignTaskAction, createAgentKeyAction, revokeAgentKeyAction } from "./agent-keys-actions";

const button = "rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-60";
const date = (iso: string) => new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" });
const everyone = Object.keys(ASSISTANTS) as Assistant[];

/** Assistentes ligados e quem faz cada tarefa. Cada um só entra nas tarefas que lhe estão entregues. */
export function AgentKeys({ keys, tasks }: { keys: AgentKeyView[]; tasks: Assignment }) {
  const [pending, start] = useTransition();
  const [shown, show] = useOptimistic(tasks, (now, change: Partial<Assignment>) => ({ ...now, ...change }));
  const [fresh, setFresh] = useState<{ key: string; assistant: Assistant } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const connected = (a: Assistant) => keys.some((k) => k.assistant === a);

  const connect = (assistant: Assistant) =>
    start(async () => {
      const r = await createAgentKeyAction(assistant);
      setError(r.error ?? "");
      if (!r.key) return;
      setFresh({ key: r.key, assistant });
      setCopied(false);
    });

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold">Assistentes de IA</h3>
        <p className="mt-1 text-sm text-muted-foreground">Escolha quem faz cada tarefa. A mudança vale logo. Nenhum aprova, publica, envia mensagens ou vê clientes.</p>
      </div>

      <ul className="divide-y divide-border rounded-lg border border-border">
        {(Object.keys(AGENT_SCOPES) as AgentScope[]).map((task) => {
          const who = shown[task];
          return (
            <li key={task} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <label htmlFor={`tarefa-${task}`} className="font-medium">{AGENT_SCOPES[task]}</label>
              <div className="flex items-center gap-2">
                {who && !connected(who) && <span className="text-xs text-warning">Por ligar</span>}
                <select
                  id={`tarefa-${task}`}
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm"
                  value={who}
                  disabled={pending}
                  onChange={(e) => {
                    const to = e.target.value as Assistant | "";
                    start(async () => {
                      show({ [task]: to });
                      setError((await assignTaskAction(task, to)).error ?? "");
                    });
                  }}
                >
                  {everyone.filter((a) => canDo(a, task)).map((a) => <option key={a} value={a}>{ASSISTANTS[a]}</option>)}
                  <option value="">Ninguém (à mão)</option>
                </select>
              </div>
            </li>
          );
        })}
      </ul>
      {shown.criativos && shown.criativos === shown.conferencia && <p className="text-xs text-muted-foreground">O mesmo assistente faz e confere os criativos. Com outro a conferir, apanham-se mais erros.</p>}

      <ul className="divide-y divide-border rounded-lg border border-border">
        {everyone.map((a) => (
          <li key={a} className="space-y-2 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{ASSISTANTS[a]} <span className="font-normal text-muted-foreground">{connected(a) ? "ligado" : "por ligar"}</span></p>
              <button type="button" className={button} disabled={pending} onClick={() => connect(a)}>{connected(a) ? "Criar outra chave" : "Ligar"}</button>
            </div>
            {keys.filter((k) => k.assistant === a).map((k) => (
              <div key={k.id} className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>Chave …{k.ending} · {k.lastUsedAt ? `usada a ${date(k.lastUsedAt)}` : "nunca usada"}</span>
                <button
                  type="button"
                  className={button}
                  disabled={pending}
                  onClick={() => {
                    if (window.confirm(`Anular a chave …${k.ending} do ${ASSISTANT_SHORT[a]}? Quem a usa deixa logo de entrar.`)) start(async () => setError((await revokeAgentKeyAction(k.id)).error ?? ""));
                  }}
                >
                  Anular
                </button>
              </div>
            ))}
          </li>
        ))}
      </ul>

      {fresh && (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <p className="font-medium">Chave do {ASSISTANT_SHORT[fresh.assistant]}. Copie-a agora: não volta a aparecer.</p>
          <code className="block break-all">{fresh.key}</code>
          <div className="flex gap-2">
            <button type="button" className={button} onClick={() => navigator.clipboard.writeText(fresh.key).then(() => setCopied(true), () => setError("Não foi possível copiar. Selecione o texto."))}>{copied ? "Copiada" : "Copiar"}</button>
            <button type="button" className={button} onClick={() => setFresh(null)}>Já guardei</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
    </div>
  );
}
