"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { BridgeStatus } from "@/lib/whatsapp-bridge-core";
import { HelpTip } from "@/components/help-tip";
import {
  requestWhatsAppPairingAction,
  setSendPolicyAction,
  setTeamRemindersAutoAction,
  stopWhatsAppBridgeAction,
} from "./actions";

export type WaChatView = { jid: string; name: string; isGroup: boolean; messages: number };
export type WaMiaView = {
  /** Nome do grupo da Mia, escolhido sozinho pela ponte ("" enquanto não escolheu). */
  groupName: string;
  /** Nome do grupo da equipa ("Chefe JEL"). */
  teamGroupName: string;
  bridgeReadAt: string | null;
};
export type WaMessageView = {
  id: string;
  chat: string;
  sender: string;
  at: string;
  kind: string;
  text: string;
  fileName: string;
  docStatus: string;
  docParts: { name: string; text: string }[];
};

const DOC_STATUS: Record<string, string> = {
  "": "por ler",
  lido: "texto lido",
  sem_texto: "sem texto legível",
  erro: "não foi possível ler",
};

const STATUS: Record<BridgeStatus, { label: string; tone: string; dot: string }> = {
  desligado: { label: "Desligado", tone: "text-muted-foreground", dot: "bg-muted-foreground" },
  a_ligar: { label: "À espera da ligação no telemóvel", tone: "text-accent", dot: "bg-accent" },
  ligado: { label: "Ligado", tone: "text-positive", dot: "bg-positive" },
  parado_sem_noticias: { label: "Parado há mais de 1 hora", tone: "text-negative", dot: "bg-negative" },
  erro: { label: "A última leitura falhou", tone: "text-negative", dot: "bg-negative" },
};

const KIND: Record<string, string> = {
  imagem: "Imagem",
  video: "Vídeo",
  audio: "Áudio",
  documento: "Documento",
  autocolante: "Autocolante",
  contacto: "Contacto",
  localizacao: "Localização",
  sondagem: "Sondagem",
  outro: "Mensagem",
};

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** "há 5 minutos", "às 14:30 de 19/12"... em linguagem simples. */
function ago(iso: string, now: number) {
  const min = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "agora mesmo";
  if (min < 60) return `há ${min} ${min === 1 ? "minuto" : "minutos"}`;
  return fmt(iso);
}

export function WhatsAppClient(props: {
  canEdit: boolean;
  status: BridgeStatus;
  phone: string;
  pairingCode: string | null;
  lastRunAt: string | null;
  /** Hora do servidor ao montar a página (para "há 5 minutos"). */
  now: string;
  lastError: string;
  chats: WaChatView[];
  selectedChat: string;
  messages: WaMessageView[];
  mia: WaMiaView;
  /** Regras de envio e se quem vê é o proprietário (o único que as muda). */
  send: { policy: string; teamRemindersAuto: boolean; isOwner: boolean };
}) {
  const router = useRouter();
  const [phone, setPhone] = useState(props.phone);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const st = STATUS[props.status];
  const groups = props.chats.filter((c) => c.isGroup);

  // Enquanto espera pelo código, atualiza a página sozinha.
  useEffect(() => {
    if (props.status !== "a_ligar") return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [props.status, router]);

  const ligar = () =>
    start(async () => {
      setError(null);
      const r = await requestWhatsAppPairingAction(phone);
      if (r.error) setError(r.error);
      router.refresh();
    });
  const parar = () =>
    start(async () => {
      setError(null);
      const r = await stopWhatsAppBridgeAction();
      if (r.error) setError(r.error);
      router.refresh();
    });
  const run = (fn: () => Promise<{ error?: string }>) =>
    start(async () => {
      const r = await fn();
      setError(r.error ?? null);
      router.refresh();
    });

  const lastRead = props.lastRunAt ? ago(props.lastRunAt, new Date(props.now).getTime()) : null;
  const connected = props.status !== "desligado" && props.status !== "a_ligar";

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">WhatsApp</h1>
        <Link href="/operacao" className="text-sm text-muted-foreground hover:text-foreground">
          Voltar a Hoje
        </Link>
      </div>

      <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${st.dot}`} aria-hidden />
          <p className={`text-base font-medium ${st.tone}`}>{st.label}</p>
        </div>

        {connected && (
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-muted-foreground">
              Última leitura
              <HelpTip label="Última leitura">
                A app vai buscar as mensagens novas dos grupos de 15 em 15 minutos, sem precisar de nenhum computador ligado.
                Uma mensagem escrita agora aparece aqui e é tratada na leitura seguinte.
              </HelpTip>
            </dt>
            <dd>{lastRead ?? "ainda nenhuma"} · lê sozinho de 15 em 15 minutos</dd>
            <dt className="text-muted-foreground">
              Grupo da Mia
              <HelpTip label="Grupo da Mia">
                O grupo com o fornecedor. Lê-se inteiro e entra sozinho na conversa do Atendimento, separador Mia, já em
                português. Foi escolhido pelo nome do grupo; não é preciso fazer nada.
              </HelpTip>
            </dt>
            <dd>{props.mia.groupName || "escolhe-se sozinho na próxima leitura"}</dd>
            <dt className="text-muted-foreground">
              Grupo da equipa
              <HelpTip label="Grupo da equipa">
                O grupo interno da JEL. É aqui que a equipa pede tarefas e importações de coleções, e onde saem os lembretes.
                Quem escreve aqui conta como o nosso lado nas conversas com a Mia.
              </HelpTip>
            </dt>
            <dd>{props.mia.teamGroupName || "escolhe-se sozinho na próxima leitura"}</dd>
            <dt className="text-muted-foreground">
              Grupos lidos
              <HelpTip label="Grupos lidos">
                Todos os grupos onde o número da JEL está e que já têm mensagens. Toque no nome em baixo para ver só esse
                grupo.
              </HelpTip>
            </dt>
            <dd>{groups.length > 0 ? groups.map((g) => g.name).join(", ") : "nenhum ainda"}</dd>
          </dl>
        )}
        {props.status === "erro" && (
          <p className="text-sm text-muted-foreground">Volta a tentar sozinho dentro de 15 minutos.</p>
        )}

        {props.status === "a_ligar" && (
          <div className="space-y-2 rounded-md border border-border p-3 text-sm">
            {props.pairingCode ? (
              <>
                <p>Escreva este código no iPhone:</p>
                <p className="font-mono text-2xl font-semibold tracking-widest">{props.pairingCode}</p>
              </>
            ) : (
              <p>O código aparece aqui dentro de 15 minutos, no máximo. Pode deixar esta página aberta.</p>
            )}
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>No WhatsApp Business: Definições, Dispositivos associados, Associar um dispositivo.</li>
              <li>Em baixo, toque em &laquo;Associar com número de telefone&raquo; (em vez de ler o código QR).</li>
              <li>Escreva o código. Vale cerca de 3 minutos; se passar, aparece outro.</li>
            </ol>
          </div>
        )}

        {props.canEdit && !connected && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {props.status === "desligado" && (
              <input
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Número do WhatsApp da JEL"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm sm:max-w-xs"
              />
            )}
            {props.status === "desligado" ? (
              <button
                type="button"
                onClick={ligar}
                disabled={pending}
                className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
              >
                Ligar o número
              </button>
            ) : (
              <button
                type="button"
                onClick={parar}
                disabled={pending}
                className="rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-60"
              >
                Cancelar
              </button>
            )}
          </div>
        )}
        {error && <p className="text-sm text-negative">{error}</p>}

        {connected && (
          <details className="border-t border-border pt-2 text-sm">
            <summary className="cursor-pointer text-muted-foreground">Mais opções</summary>
            <div className="mt-2 space-y-2 text-muted-foreground">
              {props.status === "erro" && props.lastError && <p className="text-xs">Detalhe da falha: {props.lastError}</p>}
              <p className="text-xs">
                Para cortar o acesso no telemóvel: Dispositivos associados, toque em &laquo;JEL ProfitPilot&raquo;, Terminar
                sessão.
              </p>
              {props.canEdit && (
                <button
                  type="button"
                  onClick={parar}
                  disabled={pending}
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground disabled:opacity-60"
                >
                  Desligar o WhatsApp da app
                </button>
              )}
            </div>
          </details>
        )}
      </section>

      {connected && (
        <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-medium">
            Mensagens que a app envia
            <HelpTip label="Mensagens que a app envia">
              A app só escreve em dois grupos: o da Mia e o da equipa. Cada mensagem fica numa fila em Atendimento, separador
              Mia, onde vê em português o que vai sair, porque precisa do seu sim, e a pré-visualização como aparece no
              WhatsApp.
            </HelpTip>
          </h2>
          <p className="text-sm text-muted-foreground">
            Saem na leitura seguinte (até 15 minutos) e só depois do seu sim, que se dá em Atendimento, separador Mia.
            Dinheiro, reembolsos, reclamações e a 1.ª mensagem num grupo precisam sempre do sim.
          </p>
          <label className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:gap-2">
            <span>
              Para a Mia, precisa do meu sim:
              <HelpTip label="Regra de envio para a Mia">
                &laquo;Todas as mensagens&raquo;: nada sai sem o seu sim. &laquo;Só dinheiro, reembolsos e
                reclamações&raquo;: as mensagens do dia a dia (por exemplo pedir um rastreio) saem sozinhas, até 3 por dia; o
                resto espera pelo seu sim.
              </HelpTip>
            </span>
            <select
              value={props.send.policy}
              disabled={!props.send.isOwner || pending}
              onChange={(e) => run(() => setSendPolicyAction(e.target.value))}
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:opacity-60"
              aria-label="Regra de envio para a Mia"
            >
              <option value="tudo_com_sim">Todas as mensagens</option>
              <option value="sensiveis_com_sim">Só dinheiro, reembolsos e reclamações</option>
            </select>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={props.send.teamRemindersAuto}
              disabled={!props.send.isOwner || pending}
              onChange={(e) => run(() => setTeamRemindersAutoAction(e.target.checked))}
              className="mt-1 h-4 w-4"
            />
            <span>
              Lembretes de tarefas e contagem da nova coleção saem sozinhos no grupo da equipa
              <HelpTip label="Lembretes automáticos" align="end">
                Uma vez por dia, a partir das 9h, a app lembra no grupo da equipa as tarefas em atraso, as que acabam hoje ou
                amanhã e as que não têm data, mencionando a pessoa com @ e o link. Também avisa quantos dias faltam para a
                nova coleção de cada loja. A primeira mensagem no grupo precisa sempre do seu sim.
              </HelpTip>
              <span className="block text-xs text-muted-foreground">
                Uma vez por dia, a partir das 9h. Desligado: cada lembrete espera pelo seu sim.
              </span>
            </span>
          </label>
          {!props.send.isOwner && <p className="text-xs text-muted-foreground">Só o proprietário muda estas regras.</p>}
        </section>
      )}

      {props.chats.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Link
            href="/operacao/whatsapp"
            className={`rounded-full border px-3 py-1 text-xs ${props.selectedChat ? "border-border" : "border-accent text-accent"}`}
          >
            Todas
          </Link>
          {props.chats.map((c) => (
            <Link
              key={c.jid}
              href={`/operacao/whatsapp?chat=${encodeURIComponent(c.jid)}`}
              className={`rounded-full border px-3 py-1 text-xs ${props.selectedChat === c.jid ? "border-accent text-accent" : "border-border"}`}
            >
              {c.name}
            </Link>
          ))}
        </div>
      )}

      <section className="space-y-2">
        {props.messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ainda não há mensagens lidas.</p>
        ) : (
          props.messages.map((m) => (
            <article key={m.id} className="rounded-lg border border-border bg-surface p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  <span className="font-medium text-foreground">{m.sender}</span> em {m.chat}
                </span>
                <time dateTime={m.at}>{fmt(m.at)}</time>
              </div>
              {m.kind !== "texto" && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {KIND[m.kind] ?? "Mensagem"}
                  {m.fileName ? `: ${m.fileName}` : ""}
                </p>
              )}
              {m.text && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{m.text}</p>}
              {(m.kind === "documento" || m.kind === "imagem") && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {m.kind === "imagem" ? "Texto da imagem" : "Documento"}: {DOC_STATUS[m.docStatus] ?? m.docStatus}
                </p>
              )}
              {m.docParts.map((d, i) => (
                <details key={`${m.id}-${i}`} className="mt-1">
                  <summary className="cursor-pointer text-xs text-accent">Ver texto: {d.name || "documento"}</summary>
                  <pre className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border p-2 text-xs">
                    {d.text}
                  </pre>
                </details>
              ))}
            </article>
          ))
        )}
      </section>
    </div>
  );
}
