"use client";

import type { ReactNode } from "react";
import { HelpTip } from "@/components/help-tip";
import { orderNums, planMiaBatch, queuedMiaIds, reminderText, sharedOrders } from "@/lib/cs-mia-batch";
import type { CsMiaMessageView } from "@/lib/cs-types";
import { miaUninterpreted } from "@/lib/mia-coverage";
import { buildJoint, costHeld, isJoinable, isMoneyAsk, jointGroups, jointItems, type OpenPoint } from "@/lib/mia-joint-message";
import { isJoined, isServerWritten } from "@/lib/whatsapp-outbox-limits";
import type { AskedPanel } from "@/lib/mia-panel-data";
import { MiaAskedHeld, MiaRemovedCard } from "../atendimento/mia-asked-cards";
import { MiaJointCard, MiaOutboxCard, MiaPolicySelect, when, type MiaChange, type MiaMessageKind, type MiaWhatsAppSend } from "../atendimento/mia-whatsapp-send";
import { MiaCostCard } from "../atendimento/mia-cost-card";
import { MiaSendGuard, type MiaCoverageView } from "../atendimento/mia-send-guard";

type PanelProps = { messages: CsMiaMessageView[]; whatsapp: MiaWhatsAppSend; coverage: MiaCoverageView; unanswered: OpenPoint[]; asked: AskedPanel; now: string };

/**
 * "Mensagens por aprovar": o único sítio da app onde se aprova o que segue para a Mia (Emanuel e Chefe, 21/12/2026).
 * Fora da app, só por palavras na conversa (whatsapp_mia_approve_spoken, 22/12/2026).
 * O separador Mia do Atendimento e a linha "mensagem à Mia" do Para decidir trazem para aqui (#mensagens).
 */
export function MiaPanel({ messages, whatsapp, coverage, unanswered, asked, now }: PanelProps) {
  return (
    <MiaSendGuard coverage={coverage}>
      <MiaPanelBody messages={messages} whatsapp={whatsapp} coverage={coverage} unanswered={unanswered} asked={asked} now={now} />
    </MiaSendGuard>
  );
}

/** Bloco fechado por baixo da lista: só informação, sem nada por aprovar. */
export function Closed({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <details className="rounded-lg border border-border bg-surface p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        {title}
        {count != null ? ` (${count})` : ""}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function MiaPanelBody({ messages, whatsapp, coverage, unanswered, asked, now }: PanelProps) {
  const { outbox } = whatsapp;
  const plan = planMiaBatch(messages, new Date(now).getTime(), queuedMiaIds(outbox));
  // Tudo o que está por enviar, venha das rotinas ou da fila, em duas mensagens: dinheiro e perguntas (Emanuel, 23/12/2026).
  // O que está a ser comparado com o grupo não entra na mensagem nem se aprova até lá.
  const held = new Set(asked.held.map((h) => h.key));
  const removed = new Set(asked.removed.map((r) => r.key));
  const changes: MiaChange[] = asked.removed.filter((r) => r.part && r.canRestore).map((r) => ({ key: r.key, orders: orderNums(r.textPt), reason: r.reason, at: r.at }));
  const changesOf = (key: string) => changes.filter((c) => c.key === key);
  const items = jointItems(plan, outbox).filter((i) => !held.has(i.key));
  const costly = costHeld(plan);
  const forUser = plan.held.filter((h) => h.forUser);
  // Uma mensagem da fila sozinha no seu grupo mostra-se como está, com o seu «Cancelar».
  const groups = jointGroups(items);
  const single = new Set(groups.flatMap((g) => (g.items.length === 1 && g.items[0].from === "fila" ? [g.items[0].id] : [])));
  const joints = groups.filter((g) => !single.has(g.items[0].id)).map((g) => ({ ...g, text: buildJoint(g.items).text }));
  const toApprove = outbox.filter((o) => o.status === "por_aprovar" && !held.has(`f:${o.id}`) && (single.has(o.id) || !isJoinable(o)));
  const problems = outbox.filter((o) => (o.status === "falhou" && !held.has(`f:${o.id}`)) || o.status === "por_confirmar");
  const onTheWay = outbox.filter((o) => (o.status === "aprovada" && !held.has(`f:${o.id}`)) || o.status === "a_enviar");
  const done = outbox.filter((o) => (o.status === "enviada" && !removed.has(`f:${o.id}`)) || (o.status === "cancelada" && !isJoined(o) && !removed.has(`f:${o.id}`))).slice(0, 10);
  // Pontos já enviados sem resposta que não têm um pedido das rotinas a acompanhá-los.
  const tracked = new Set([...plan.waiting, ...plan.reminders, ...plan.fresh, ...plan.held.map((h) => h.message)].flatMap((m) => orderNums(m.textEn)));
  const loose = unanswered.filter((p) => p.orders.some((n) => !tracked.has(n)));
  const unsent = [...toApprove, ...problems, ...onTheWay];
  const othersOf = (id: string) => [...joints.map((j) => j.text), ...unsent.filter((o) => o.id !== id).map((o) => o.text)];
  const empty = joints.length === 0 && toApprove.length === 0 && problems.length === 0;
  const kindOf = (o: (typeof outbox)[number]): MiaMessageKind =>
    o.cost ? "dinheiro" : isServerWritten(o.kind) ? "envio" : isMoneyAsk(o.text, o.textPt, o.category) ? "dinheiro" : "perguntas";
  const RANK: MiaMessageKind[] = ["dinheiro", "perguntas", "envio"];
  const cards = [
    ...joints.map((j) => ({ kind: (j.money ? "dinheiro" : "perguntas") as MiaMessageKind, joint: j, row: null })),
    ...toApprove.map((o) => ({ kind: kindOf(o), joint: null, row: o })),
  ].sort((a, b) => RANK.indexOf(a.kind) - RANK.indexOf(b.kind));

  return (
    <section id="mensagens" className="min-w-0 scroll-mt-20 space-y-3 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-1.5">
        <h2 className="text-lg font-semibold">Mensagens por aprovar</h2>
        <HelpTip label="Mensagens por aprovar">
          Tudo o que espera o seu sim para seguir para o grupo da Mia está aqui: o que fala de dinheiro numa mensagem e as perguntas do dia a dia noutra. Cada uma é um envio separado, com o seu sim. Lê em português; à Mia segue sempre o
          texto em inglês, que pode abrir em «Texto original». Aprova-se aqui ou por palavras, na conversa com o Chefe. Depois do
          sim, sai na leitura seguinte (até 15 minutos) ou, se faltar
          comparar mensagens da Mia com as nossas regras, no máximo 2 horas depois. Se entretanto alguém escrever no grupo sobre a mesma encomenda, é revista
          primeiro. As mensagens para o grupo da equipa não precisam de aprovação.
        </HelpTip>
      </div>
      {asked.readAt && (
        <p className="text-xs text-muted-foreground">
          Grupo da Mia lido até {when(asked.readAt)}.{asked.trackingAt ? ` Rastreios vistos a ${when(asked.trackingAt)}.` : ""}
          {asked.trackingFailed.length > 0 ? ` Sem leitura do rastreio: ${asked.trackingFailed.map((n) => `#${n}`).join(", ")}.` : ""}
        </p>
      )}
      {!whatsapp.available && (
        <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">
          O envio para a Mia está desligado: falta ligar o WhatsApp ou escolher o grupo dela.
        </p>
      )}
      {!empty && miaUninterpreted(coverage) && (
        <p className="rounded-lg border border-negative/40 bg-surface p-3 text-sm text-negative">
          A Mia escreveu no grupo e a rotina ainda não leu. Se aprovar já, pode repetir um pedido a que ela respondeu. A rotina
          corre de hora a hora, ao minuto 05.
        </p>
      )}
      {empty ? (
        <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">Nada por aprovar.</p>
      ) : (
        <ul className="space-y-6">
          {cards.map(({ kind, joint, row }, i) => {
            const place = { kind, n: i + 1, total: cards.length };
            return joint ? (
              <MiaJointCard key={kind} send={whatsapp} items={joint.items} unsent={[...joints.filter((j) => j !== joint).map((j) => j.text), ...unsent.map((o) => o.text)]} place={place} changes={changes} proofs={asked.proofs} />
            ) : (
              <MiaOutboxCard key={row.id} send={whatsapp} message={row} shared={sharedOrders(row.text, othersOf(row.id))} place={place} changes={changesOf(`f:${row.id}`)} proofs={asked.proofs.filter((p) => p.key === `f:${row.id}`)} />
            );
          })}
          {problems.map((o) => (
            <MiaOutboxCard key={o.id} send={whatsapp} message={o} shared={sharedOrders(o.text, othersOf(o.id))} />
          ))}
        </ul>
      )}
      <MiaAskedHeld asked={asked} canRelease={whatsapp.canApprove} />
      {costly.length > 0 && (
        <div id="custos" className="scroll-mt-20 space-y-2 rounded-lg border-2 border-negative p-3 text-sm">
          <h3 className="text-base font-semibold text-negative">Retidos: aceitam um custo por autorizar</h3>
          <p className="text-muted-foreground">Não seguem para a Mia sem autorização. Um novo envio que o cliente já pagou autoriza-se aqui; os outros custos, só o Emanuel.</p>
          <ul className="space-y-3">
            {costly.map((m) => (
              <MiaCostCard key={m.id} id={m.id} text={plan.reminders.includes(m) ? reminderText(m) : m.textEn} textPt={m.textPt} available={whatsapp.available} held={held.has(`m:${m.id}`)} />
            ))}
          </ul>
        </div>
      )}
      {/* Só os que precisam de uma decisão sua; os que a rotina tem de reescrever ficam com a rotina. */}
      {forUser.length > 0 && (
        <div className="space-y-1 rounded-lg border border-warning/40 bg-surface p-3 text-sm">
          <p className="font-medium">Lembretes à espera da sua decisão</p>
          {forUser.map(({ message: m, why }) => (
            <p key={m.id} className="break-words text-muted-foreground [overflow-wrap:anywhere]">
              {m.textPt} <span className="font-medium text-foreground">({why})</span>
            </p>
          ))}
        </div>
      )}
      {onTheWay.length > 0 && (
        <Closed title="Aprovadas, por enviar" count={onTheWay.length}>
          <ul className="space-y-3">
            {onTheWay.map((o) => (
              <MiaOutboxCard key={o.id} send={whatsapp} message={o} />
            ))}
          </ul>
        </Closed>
      )}
      {plan.waiting.length + loose.length > 0 && (
        <Closed title="À espera da resposta da Mia" count={plan.waiting.length + loose.length}>
          <div className="space-y-1">
            {plan.waiting.map((m) => (
              <p key={m.id} className="text-muted-foreground">{m.textPt}</p>
            ))}
            {loose.map((p) => (
              <p key={`${p.messageId}-${p.n}`} className="line-clamp-3 whitespace-pre-line text-muted-foreground">{p.text}</p>
            ))}
          </div>
        </Closed>
      )}
      {asked.removed.length > 0 && (
        <Closed title="Corrigidas e retiradas antes de seguir" count={asked.removed.length}>
          <ul className="space-y-3">
            {asked.removed.map((r) => (
              <MiaRemovedCard key={r.key} ask={r} canRestore={whatsapp.canApprove} />
            ))}
          </ul>
        </Closed>
      )}
      {done.length > 0 && (
        <Closed title="Últimas enviadas e canceladas" count={done.length}>
          <ul className="space-y-3">
            {done.map((o) => (
              <MiaOutboxCard key={o.id} send={whatsapp} message={o} open={unanswered.filter((p) => p.messageId === o.id)} />
            ))}
          </ul>
        </Closed>
      )}
      {whatsapp.available && (
        <Closed title="Regra de envio">
          <MiaPolicySelect send={whatsapp} />
        </Closed>
      )}
    </section>
  );
}
