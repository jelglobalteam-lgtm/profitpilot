"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { AskStatus } from "@/lib/team-asks-core";
import type { BridgeStatus } from "@/lib/whatsapp-bridge-core";
import { HelpTip } from "@/components/help-tip";
import { WaText } from "../atendimento/mia-whatsapp-send";
import { MiaImport } from "./mia-import";
import { requestWhatsAppPairingAction, setTeamHeardAction, stopWhatsAppBridgeAction, setAgencyChatAction } from "./actions";

export type WaChatView = { jid: string; name: string; messages: number; role: "" | "mia" | "equipa" | "primeflow" | "agencia" };
export type WaSentView = { id: string; text: string; at: string | null };

export type WaAskView = { id: string; who: string; status: AskStatus; since: string; late: boolean; note: string; text: string };

export type WaPersonView = { jid: string; name: string; heard: boolean };

const ASK_LABEL: Record<AskStatus, string> = {
  aberto: "Ainda sem resposta",
  a_avaliar: "A avaliar",
  espera_emanuel: "Depende do Emanuel",
  espera_pessoa: "À espera de quem pediu",
  respondido: "Respondido",
  fechado: "Fechado",
};

const STATUS: Record<BridgeStatus, { label: string; tone: string; dot: string }> = {
  desligado: { label: "Desligado", tone: "text-muted-foreground", dot: "bg-muted-foreground" },
  a_ligar: { label: "À espera da ligação no telemóvel", tone: "text-accent", dot: "bg-accent" },
  ligado: { label: "Ligado", tone: "text-positive", dot: "bg-positive" },
  parado_sem_noticias: { label: "Parado há mais de 1 hora", tone: "text-negative", dot: "bg-negative" },
  erro: { label: "A última leitura falhou", tone: "text-negative", dot: "bg-negative" },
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
  groups: WaChatView[];
  sent: WaSentView[];
  asks: WaAskView[];
  people: WaPersonView[];
  /** Respostas a quem escreve no grupo da equipa: ligadas quando a chave está no cofre de acessos. */
  replies: { on: boolean; error: string };
  /** A leitura automática parou (desligada ou há mais de 2 horas sem ler): mostra a importação manual. */
  readingStopped: boolean;
  mia?: ReactNode;
}) {
  const router = useRouter();
  const [phone, setPhone] = useState(props.phone);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const st = STATUS[props.status];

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

  const ouvir = (jid: string, on: boolean) =>
    start(async () => {
      setError(null);
      const r = await setTeamHeardAction(jid, on);
      if (r.error) setError(r.error);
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

      {props.readingStopped && (
        <div role="status" className="rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">
          <p className="font-medium">A app não está a ler o grupo da Mia</p>
          <p className="mt-0.5 text-muted-foreground">
            {props.status === "desligado" ? "O WhatsApp está desligado." : props.status === "a_ligar" ? "O WhatsApp está a ligar-se." : "Há mais de 2 horas que não entra nenhuma leitura."}{" "}
            O que a Mia escreveu depois da última leitura automática pode ainda não estar na app, a não ser que já tenha importado a conversa.{" "}
            {props.canEdit && (
              <a href="#importar-mia" className="font-medium text-foreground underline underline-offset-2 hover:no-underline">
                Importar a conversa à mão
              </a>
            )}
          </p>
        </div>
      )}

      {props.mia}

      {props.canEdit && props.readingStopped && (
        <section id="importar-mia" className="scroll-mt-20 space-y-2 rounded-lg border border-warning/60 bg-surface p-4">
          <h2 className="text-sm font-medium">Importar a conversa da Mia à mão</h2>
          <p className="text-sm text-muted-foreground">
            {props.status === "desligado" ? "O WhatsApp está desligado." : "Há mais de 2 horas que não entra nenhuma leitura."} Até voltar, pode importar a
            conversa à mão.
          </p>
          <MiaImport />
        </section>
      )}

      <h2 className="pt-2 text-lg font-semibold">Estado da ligação</h2>
      <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${st.dot}`} aria-hidden />
          <p className={`text-base font-medium ${st.tone}`}>{st.label}</p>
        </div>

        {connected && (
          <dl className="space-y-1 text-sm">
            <dt className="text-muted-foreground">
              Última leitura
              <HelpTip label="Última leitura">
                A app vai buscar as mensagens novas dos grupos de 15 em 15 minutos, sem precisar de nenhum computador ligado.
                Uma mensagem escrita agora é tratada na leitura seguinte.
              </HelpTip>
            </dt>
            <dd>{lastRead ?? "ainda nenhuma"} · lê sozinho de 15 em 15 minutos</dd>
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
              {props.canEdit && !props.readingStopped && (
                <details>
                  <summary className="cursor-pointer text-xs">Importar a conversa da Mia à mão (só se a leitura automática falhar)</summary>
                  <div className="mt-2 text-foreground">
                    <MiaImport />
                  </div>
                </details>
              )}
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
        <section className="space-y-2 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-medium">
            Grupos lidos
            <HelpTip label="Grupos lidos">
              Os grupos onde o número da JEL está, com as mensagens já lidas. O que as rotinas querem dizer à Mia aprova-se
              no topo desta página, em «Mensagens por aprovar». No grupo da equipa a equipa pede tarefas e coleções, e é
              lá que saem os lembretes, sem precisar de aprovação. As mensagens ficam guardadas para as rotinas.
            </HelpTip>
          </h2>
          {props.groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ainda nenhum grupo com mensagens.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {props.groups.map((g) => (
                <li key={g.jid} className="flex items-baseline justify-between gap-3 py-1.5">
                  <span className="min-w-0 break-words">
                    {g.name}
                    {g.role && (
                      <span className="ml-2 inline-block whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                        {{ mia: "grupo da Mia", equipa: "grupo da equipa", primeflow: "grupo da PrimeFlow", agencia: "grupo da agência" }[g.role]}
                      </span>
                    )}
                    {props.canEdit && (g.role === "" || g.role === "agencia") && (
                      <button
                        type="button"
                        disabled={pending}
                        className="ml-2 text-xs font-medium text-accent hover:underline disabled:opacity-50"
                        onClick={() => {
                          if (g.role === "" && !window.confirm(`Mandar os pacotes da agência para o grupo «${g.name}»?`)) return;
                          start(async () => setError((await setAgencyChatAction(g.role === "" ? g.jid : "")).error ?? null));
                        }}
                      >
                        {g.role === "" ? "Usar para a agência" : "Deixar de usar"}
                      </button>
                    )}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {g.messages} {g.messages === 1 ? "mensagem" : "mensagens"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {connected && (props.replies.on || props.asks.length > 0) && (
        <section className="space-y-2 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-medium">
            Pedidos da equipa em aberto
            <HelpTip label="Pedidos da equipa em aberto">
              O que a equipa pediu ao Chefe no grupo e ainda não tem resposta final. Sai desta lista quando a resposta
              seguir no grupo, ou quando já não for preciso.
            </HelpTip>
          </h2>
          {props.replies.error && <p className="text-sm text-negative">{props.replies.error}</p>}
          {!props.replies.on && <p className="text-sm text-muted-foreground">As respostas no grupo estão desligadas.</p>}
          {props.asks.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum pedido em aberto.</p>
          ) : (
            <ul className="space-y-3">
              {props.asks.map((a) => (
                <li key={a.id} className="space-y-1">
                  <p className="text-xs text-muted-foreground">
                    {a.who} · {ASK_LABEL[a.status]} desde {fmt(a.since)}
                    {a.late && <span className="text-negative"> · há tempo demais</span>}
                  </p>
                  <p className="line-clamp-4 whitespace-pre-wrap break-words text-sm">{a.text}</p>
                  {a.note && <p className="break-words text-xs text-muted-foreground">{a.note}</p>}
                </li>
              ))}
            </ul>
          )}
          {props.canEdit && props.replies.on && props.people.length > 0 && (
            <fieldset className="border-t border-border pt-3" disabled={pending}>
              <legend className="sr-only">Sempre atento a</legend>
              <p className="text-sm" aria-hidden>
                Sempre atento a
                <HelpTip label="Sempre atento a">
                  O Chefe lê todas as mensagens destas pessoas no grupo e responde quando faz falta, mesmo que não o chamem.
                  Aos outros só responde se o chamarem pelo nome, o mencionarem ou responderem a uma mensagem dele.
                </HelpTip>
              </p>
              <div className="mt-1 flex flex-wrap gap-x-5">
                {props.people.map((p) => (
                  <label key={p.jid} className="flex min-h-10 items-center gap-2 text-sm">
                    <input type="checkbox" checked={p.heard} onChange={(e) => ouvir(p.jid, e.target.checked)} className="h-4 w-4 accent-accent" />
                    {p.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </section>
      )}

      {connected && (
        <section className="space-y-2 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-medium">Últimas mensagens enviadas para a equipa</h2>
          {props.sent.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ainda nada enviado.</p>
          ) : (
            <ul className="space-y-3">
              {props.sent.map((m) => (
                <li key={m.id} className="space-y-1">
                  {m.at && <p className="text-xs text-muted-foreground">{fmt(m.at)}</p>}
                  <WaText text={m.text} className="line-clamp-4 text-sm" />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
