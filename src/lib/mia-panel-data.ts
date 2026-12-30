import "server-only";
import mongoose from "mongoose";
import { plainText } from "@/lib/cs-case-search";
import { connectToDatabase } from "@/lib/db";
import { toMiaView } from "@/lib/cs-data";
import { forViewer, listOutbox } from "@/lib/whatsapp-outbox";
import { MIA_ASKS, planMiaBatch, queuedMiaIds } from "@/lib/cs-mia-batch";
import type { MiaCoverageData } from "@/lib/mia-coverage";
import { loadAsked, removedAsks, type AskedState } from "@/lib/mia-asked";
import { heldReason } from "@/lib/mia-review-core";
import { blockedProofs, missingProof } from "@/lib/mia-proof-core";
import { subjects } from "@/lib/mia-asked-core";
import { openPoints } from "@/lib/mia-joint-message";
import { CsMiaChat } from "@/models/CsMiaChat";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import type { CsMiaMessageView } from "@/lib/cs-types";

/** Até onde a conversa da Mia já foi lida e interpretada pela rotina (para não pedir o que já foi respondido). */
export async function loadMiaCoverage(workspaceId: string): Promise<MiaCoverageData> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const lastMia = await CsMiaChat.findOne({ workspaceId: wid, from: "mia" }).sort({ at: -1 }).select("at").lean<{ at: Date } | null>();
  const cov = await CsMiaCoverage.findOne({ workspaceId: wid }).lean<{
    coveredUntil: Date | null;
    interpretedUntil?: Date | null;
    updatedAt?: Date;
  } | null>();
  return {
    until: cov?.coveredUntil ? cov.coveredUntil.toISOString() : null,
    importedAt: cov?.updatedAt ? cov.updatedAt.toISOString() : null,
    miaUntil: lastMia ? lastMia.at.toISOString() : null,
    interpretedUntil: cov?.interpretedUntil ? new Date(cov.interpretedUntil).toISOString() : null,
  };
}

/** Um ponto sem resposta há mais tempo do que isto já não se mostra: os pedidos das rotinas têm os seus lembretes. */
const OPEN_POINT_DAYS = 7;

/**
 * Tudo o que a secção "Mensagens por aprovar" da página WhatsApp precisa: os pedidos à Mia escritos
 * pelas rotinas, a fila do WhatsApp e quem pode aprovar (só o dono).
 * `askedRead`: a mesma leitura, se quem mostra a página já a está a fazer.
 */
export async function loadMiaPanel(user: { workspaceId: string; role: string }, askedRead?: Promise<AskedState>) {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const [docs, coverage, bridge, said, asked, removed] = await Promise.all([
    // Sem a resposta dela nem o registo das comparações: pesam mais do que o resto e aqui não se usam (`reply` vem vazio).
    CsMiaMessage.find({ workspaceId: wid, deletedAt: null, ...MIA_ASKS })
      .select("-reply -asked -reviewNote")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean<CsMiaMessageDoc[]>(),
    loadMiaCoverage(user.workspaceId),
    WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("mode miaChatJid sendPolicy").lean(),
    // O que a Mia escreveu nos últimos dias, para ver que pontos ficaram sem resposta.
    CsMiaChat.find({ workspaceId: wid, from: "mia", at: { $gt: new Date(Date.now() - OPEN_POINT_DAYS * 86_400_000) } }).select("at text").lean<{ at: Date; text: string }[]>(),
    askedRead ?? loadAsked(wid),
    removedAsks(wid),
  ]);
  const whatsapp = {
    available: Boolean(bridge?.miaChatJid) && bridge?.mode === "ler",
    canApprove: user.role === "owner",
    policy: bridge?.sendPolicy ?? "tudo_com_sim",
    // Todas as que ainda não saíram (nenhuma por aprovar pode ficar de fora) e as últimas já tratadas.
    outbox: bridge?.miaChatJid ? forViewer((await Promise.all([listOutbox(wid, 100, "mia", "abertas"), listOutbox(wid, 60, "mia", "fechadas")])).flat(), user.role) : [],
  };
  const since = Date.now() - OPEN_POINT_DAYS * 86_400_000;
  const unanswered = openPoints(
    whatsapp.outbox.filter((o) => o.status === "enviada" && o.sentAt && Date.parse(o.sentAt) > since),
    said.map((r) => ({ at: r.at.toISOString(), text: plainText(r.text) })),
  );
  return {
    messages: docs.map(toMiaView),
    coverage,
    whatsapp,
    unanswered,
    asked: {
      readAt: asked.readAt?.toISOString() ?? null,
      trackingAt: asked.tracking.at?.toISOString() ?? null,
      trackingFailed: asked.tracking.failed,
      held: asked.items.filter((i) => i.blocking.length).map((i) => ({ key: i.key, text: i.textPt || i.text, approved: i.status === "aprovada", why: heldReason(i.blocking), brake: blockedProofs(i.blocking).length > 0 })),
      // Passaram o travão: quem aprova vê porquê.
      proofs: asked.items.flatMap((i) => (i.check?.proof?.note && i.status !== "aprovada" && !i.blocking.length && !missingProof(i, i.check.proof).length ? [{ key: i.key, orders: subjects(i.text).orders, note: i.check.proof.note }] : [])),
      removed,
    },
  };
}

export type AskedPanel = Awaited<ReturnType<typeof loadMiaPanel>>["asked"];

/** Número do contador do separador Mia: o que espera o seu sim (pedidos da mensagem junta e mensagens da fila por aprovar). */
export function miaToApprove(messages: CsMiaMessageView[], outbox: { id: string; status: string; miaMessageIds: string[] }[], held: ReadonlySet<string>, now = Date.now()): number {
  const { fresh, reminders } = planMiaBatch(messages, now, queuedMiaIds(outbox));
  return [...fresh, ...reminders].filter((m) => !held.has(`m:${m.id}`)).length + outbox.filter((o) => o.status === "por_aprovar" && !held.has(`f:${o.id}`)).length;
}

/** Só o número para o contador do separador Mia no Atendimento. */
export async function loadMiaPanelCount(user: { workspaceId: string; role: string }, askedRead?: Promise<AskedState>): Promise<number> {
  const { messages, whatsapp, asked } = await loadMiaPanel(user, askedRead);
  return miaToApprove(messages, whatsapp.outbox, new Set(asked.held.map((h) => h.key)));
}
