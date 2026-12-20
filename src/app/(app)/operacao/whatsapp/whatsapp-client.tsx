"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { BridgeStatus } from "@/lib/whatsapp-bridge-core";
import { requestWhatsAppPairingAction, setMiaChatAction, setSendPolicyAction, stopWhatsAppBridgeAction } from "./actions";

export type WaChatView = { jid: string; name: string; isGroup: boolean };
export type WaMiaView = {
  chatJid: string;
  senderJid: string;
  sendersByChat: Record<string, { jid: string; name: string }[]>;
  coveredUntil: string | null;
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

const STATUS: Record<BridgeStatus, { label: string; tone: string }> = {
  desligado: { label: "Desligado", tone: "text-muted-foreground" },
  a_ligar: { label: "À espera da ligação no telemóvel", tone: "text-accent" },
  ligado: { label: "Ligado: lê de 15 em 15 minutos", tone: "text-positive" },
  parado_sem_noticias: { label: "Sem notícias da ponte há mais de 1 hora", tone: "text-negative" },
  erro: { label: "A última leitura falhou", tone: "text-negative" },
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
  new Date(iso).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export function WhatsAppClient(props: {
  canEdit: boolean;
  status: BridgeStatus;
  phone: string;
  pairingCode: string | null;
  lastRunAt: string | null;
  lastError: string;
  chats: WaChatView[];
  selectedChat: string;
  messages: WaMessageView[];
  mia: WaMiaView;
  /** Regra de envio e se quem vê é o proprietário (o único que a muda). */
  send: { policy: string; isOwner: boolean };
}) {
  const router = useRouter();
  const [phone, setPhone] = useState(props.phone);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const st = STATUS[props.status];
  const [miaChat, setMiaChat] = useState(props.mia.chatJid);
  const [miaSender, setMiaSender] = useState(props.mia.senderJid);
  const [miaNote, setMiaNote] = useState<string | null>(null);
  const groups = props.chats.filter((c) => c.isGroup);
  const miaSenders = miaChat ? (props.mia.sendersByChat[miaChat] ?? []) : [];
  const guardarMia = () =>
    start(async () => {
      setError(null);
      setMiaNote(null);
      const r = await setMiaChatAction({ chatJid: miaChat, senderJid: miaChat ? miaSender : "" });
      if (r.error) setError(r.error);
      else setMiaNote(miaChat ? `Guardado. ${r.added ?? 0} mensagens novas passaram para a conversa do Atendimento.` : "Guardado. A conversa volta a entrar só por importação.");
      router.refresh();
    });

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

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">WhatsApp</h1>
        <Link href="/operacao" className="text-sm text-muted-foreground hover:text-foreground">
          Voltar a Hoje
        </Link>
      </div>

      <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className={`text-sm font-medium ${st.tone}`}>{st.label}</p>
          {props.lastRunAt && <p className="text-xs text-muted-foreground">Última leitura: {fmt(props.lastRunAt)}</p>}
        </div>
        {props.status === "erro" && props.lastError && (
          <p className="text-xs text-muted-foreground">Motivo: {props.lastError}</p>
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

        {props.canEdit ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Número do WhatsApp da JEL, ex. 912345678"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm sm:max-w-xs"
            />
            <button
              type="button"
              onClick={ligar}
              disabled={pending}
              className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60"
            >
              {props.status === "desligado" ? "Ligar o número" : "Pedir novo código"}
            </button>
            {props.status !== "desligado" && (
              <button
                type="button"
                onClick={parar}
                disabled={pending}
                className="rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-60"
              >
                Desligar
              </button>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Só o proprietário ou um administrador liga ou desliga o WhatsApp.</p>
        )}
        {error && <p className="text-sm text-negative">{error}</p>}
        <p className="text-xs text-muted-foreground">
          Só leitura. A app não envia mensagens. Para cortar o acesso no telemóvel: Dispositivos associados, toque em
          &laquo;JEL ProfitPilot&raquo;, Terminar sessão.
        </p>
      </section>

      {groups.length > 0 && (
        <section className="space-y-2 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-medium">Conversa da Mia</h2>
          <p className="text-xs text-muted-foreground">
            As mensagens deste grupo entram sozinhas na conversa do Atendimento (respostas da Mia, pedidos enviados), sem
            exportar à mão.
            {props.mia.bridgeReadAt ? ` Última leitura completa: ${fmt(props.mia.bridgeReadAt)}.` : ""}
            {props.mia.coveredUntil ? ` Conversa lida até ${fmt(props.mia.coveredUntil)}.` : ""}
          </p>
          {props.canEdit ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <select
                value={miaChat}
                onChange={(e) => {
                  setMiaChat(e.target.value);
                  setMiaSender("");
                }}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                aria-label="Grupo da conversa com a Mia"
              >
                <option value="">Nenhum (só importação)</option>
                {groups.map((g) => (
                  <option key={g.jid} value={g.jid}>
                    {g.name}
                  </option>
                ))}
              </select>
              {miaChat && (
                <select
                  value={miaSender}
                  onChange={(e) => setMiaSender(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  aria-label="Quem é a Mia"
                >
                  <option value="">Quem é a Mia?</option>
                  {miaSenders.map((p) => (
                    <option key={p.jid} value={p.jid}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={guardarMia}
                disabled={pending || (Boolean(miaChat) && !miaSender)}
                className="rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-60"
              >
                Guardar
              </button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Só o proprietário ou um administrador escolhe o grupo.</p>
          )}
          {miaChat && miaSenders.length === 0 && (
            <p className="text-xs text-muted-foreground">Ainda não há mensagens de outros participantes neste grupo.</p>
          )}
          {miaNote && <p className="text-xs text-positive">{miaNote}</p>}
          {props.mia.chatJid && (
            <div className="space-y-1 border-t border-border pt-2">
              <p className="text-sm font-medium">Mensagens para a Mia pelo WhatsApp</p>
              <p className="text-xs text-muted-foreground">
                Aprovam-se em Atendimento, separador Mia, e saem na leitura seguinte (até 15 min). Dinheiro, reembolsos,
                reclamações e a 1.ª mensagem no grupo precisam sempre do seu sim.
              </p>
              <label className="flex items-center gap-2 text-sm">
                <span>Precisa do meu sim:</span>
                <select
                  value={props.send.policy}
                  disabled={!props.send.isOwner || pending}
                  onChange={(e) =>
                    start(async () => {
                      const r = await setSendPolicyAction(e.target.value);
                      setError(r.error ?? null);
                      router.refresh();
                    })
                  }
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:opacity-60"
                  aria-label="Regra de envio pelo WhatsApp"
                >
                  <option value="tudo_com_sim">Todas as mensagens</option>
                  <option value="sensiveis_com_sim">Só dinheiro, reembolsos e reclamações</option>
                </select>
              </label>
              {!props.send.isOwner && <p className="text-xs text-muted-foreground">Só o proprietário muda esta regra.</p>}
            </div>
          )}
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
