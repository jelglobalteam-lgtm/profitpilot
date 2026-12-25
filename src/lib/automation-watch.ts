import "server-only";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { recordRun } from "@/lib/automation-log";
import { launchDue } from "@/lib/automation-launch";
import { loadPauses } from "@/lib/automation-pause";
import {
  BRIDGE,
  BRIDGE_DEAD_MS,
  MIN_GAP_MS,
  markTold,
  noticeText,
  pendingNotices,
  updateBreakdowns,
  type Breakdown,
  type Watched,
} from "@/lib/automation-watch-core";
import { loadAutomations, type RoutineView } from "@/lib/automations";
import { routineOf } from "@/lib/automations-core";
import { connectToDatabase } from "@/lib/db";
import { runFailureChecksForBridge } from "@/lib/failure-checks";
import { buildRaw, smtpSend } from "@/lib/mail/case-mail";
import { senderOf } from "@/lib/mail/case-send-core";
import { resolveMailbox } from "@/lib/mailbox";
import { appPublicBaseUrl } from "@/lib/shopify-webhook";
import { DEFAULT_APP_URL } from "@/lib/team-reminders";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { AutomationRun } from "@/models/AutomationRun";
import { AutomationWatch } from "@/models/AutomationWatch";
import { User } from "@/models/User";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { Workspace } from "@/models/Workspace";

/** O próprio vigia, e o que só recebe dados: não se vigiam. */
const NOT_WATCHED = new Set(["vigia", "encomendas_webhook"]);
/** A procura de falhas corre com a leitura do WhatsApp; se ela parou, corre com o vigia. */
const CHECKS_STALE_MS = 20 * 60_000;

const page = () => `${appPublicBaseUrl() ?? DEFAULT_APP_URL}/operacao/automacoes`;

function watched(r: RoutineView): Watched {
  const state = r.state === "atrasada" || r.state === "sem_arranque" ? "parou" : r.state === "ligada" ? "bem" : "calado";
  const detail = r.state === "sem_arranque" && r.launch?.problem ? r.launch.problem : `Última vez: ${r.last}. Devia correr: ${r.every.charAt(0).toLowerCase()}${r.every.slice(1)}.`;
  return { key: r.key, label: r.label, state, detail, needsBridge: routineOf(r.key)?.schedule.kind === "ponte" };
}

/** A leitura do WhatsApp pode acordar e falhar sempre: o que conta é a última que correu bem. */
async function bridgeReads(w: Watched, resumedAt: Date | null, now: Date): Promise<Watched> {
  if (w.state !== "bem") return w;
  const good = await AutomationRun.findOne({ key: BRIDGE, ok: { $gt: 0 } }).sort({ at: -1 }).select("at").lean();
  if (!good) return w;
  const from = resumedAt && resumedAt > good.at ? resumedAt : good.at;
  return now.getTime() - from.getTime() > BRIDGE_DEAD_MS ? { ...w, state: "parou", detail: "Acorda, mas há mais de uma hora que não consegue ler o WhatsApp. Pode ser preciso ligar outra vez o telemóvel." } : w;
}

/** Falso: o grupo já recebeu hoje o máximo de avisos, e a mensagem não vai sair por lá. */
async function sendGroup(workspaceId: mongoose.Types.ObjectId, text: string): Promise<boolean> {
  const r = await requestOutbox({ workspaceId, destino: "equipa", text, requestedBy: "vigia", reason: "Aviso do vigia das automações", kind: "vigia" });
  // O mesmo texto ainda por sair já diz tudo: não é uma falha.
  if (!r.ok && !r.error.startsWith("Já existe a mesma mensagem")) throw new Error(r.error);
  if (r.ok && r.status === "aprovada") return true;
  // Por aprovar nunca sai sozinha, seja a de agora ou uma que ficou de uma tentativa que falhou a meio.
  const stuck = await WhatsAppOutbox.updateMany({ workspaceId, kind: "vigia", status: "por_aprovar" }, { $set: { status: "cancelada", error: "Seguiu por email." } });
  return !r.ok && !stuck.modifiedCount;
}

async function sendOwner(workspaceId: mongoose.Types.ObjectId, subject: string, text: string): Promise<void> {
  const ws = await Workspace.findById(workspaceId).select("ownerId").lean();
  const owner = ws && (await User.findById(ws.ownerId).select("email").lean());
  if (!owner?.email) throw new Error("O proprietário não tem email.");
  const from = senderOf("rivasylt-it")!.mailbox;
  const cred = await resolveMailbox(from);
  const plain = text.replace(/\*/g, "");
  const html = plain.split("\n\n").map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}</p>`).join("");
  const raw = await buildRaw(
    { from: { name: "ProfitPilot", address: cred.address }, to: owner.email, subject, text: plain, html, messageId: `<vigia-${randomUUID()}@${cred.address.split("@")[1]}>`, inReplyTo: "", references: [] },
    [],
  );
  const sent = await smtpSend(cred, raw, owner.email);
  // Sem certeza de que não saiu, não se repete.
  if (!sent.ok && sent.certain) throw new Error(sent.error);
}

/** De 15 em 15 minutos, chamado pela Vercel: não depende da ponte do WhatsApp nem do Claude. */
export async function runWatch(now = new Date()): Promise<{ skipped?: string; open: number; told: number; errors: string[] }> {
  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId teamChatJid").lean();
  if (!bridge) return { skipped: "sem ligação", open: 0, told: 0, errors: [] };

  // Uma chamada repetida não avisa duas vezes: só segue quem conseguir marcar a hora.
  await AutomationWatch.updateOne({ key: "default" }, { $setOnInsert: { open: [] } }, { upsert: true });
  const row = await AutomationWatch.findOneAndUpdate(
    { key: "default", $or: [{ lastRunAt: null }, { lastRunAt: { $lt: new Date(now.getTime() - MIN_GAP_MS) } }] },
    { $set: { lastRunAt: now } },
  ).lean();
  if (!row) return { skipped: "já correu", open: 0, told: 0, errors: [] };

  // O que a ponte lança continua a ser lançado, mesmo com os avisos parados. Cada um respeita o seu «Parar».
  await launchDue(now);
  const checks = await AutomationRun.findOne({ key: "controlo_falhas" }).sort({ at: -1 }).select("at").lean();
  const errors: string[] = [];
  if (!checks || now.getTime() - checks.at.getTime() > CHECKS_STALE_MS) await runFailureChecksForBridge().catch((e) => errors.push(`procura de falhas: ${message(e)}`));

  const pauses = await loadPauses();
  if (pauses.of("vigia").paused) return { skipped: "parado", open: row.open.length, told: 0, errors };

  const { routines } = await loadAutomations(String(bridge.workspaceId), now);
  const seen = await Promise.all(
    routines
      .filter((r) => !NOT_WATCHED.has(r.key))
      .map(watched)
      .map((w) => (w.key === BRIDGE ? bridgeReads(w, pauses.of(BRIDGE).resumedAt, now) : w)),
  );
  const groupWorks = Boolean(bridge.teamChatJid) && seen.some((w) => w.key === BRIDGE && w.state === "bem");
  let open = updateBreakdowns(row.open as Breakdown[], seen, now);
  // Guarda-se já o que se viu, para uma falha a avisar não perder a hora em que começou.
  const save = () => AutomationWatch.updateOne({ key: "default", lastRunAt: now }, { $set: { open } });
  await save();

  let told = 0;
  for (const notice of pendingNotices(open, groupWorks, now)) {
    const mine = new Set([...notice.down, ...notice.back].map((b) => b.key));
    const { subject, text } = noticeText(notice, open.filter((b) => b.via && !b.back && !mine.has(b.key)), page());
    try {
      if (notice.via === "email" || !(await sendGroup(bridge.workspaceId, text))) await sendOwner(bridge.workspaceId, subject, text);
      open = markTold(open, notice);
      told += mine.size;
      await save();
    } catch (e) {
      // Fica por avisar e tenta outra vez daqui a 15 minutos.
      errors.push(`aviso por ${notice.via}: ${message(e)}`);
    }
  }
  await recordRun("vigia", {
    runId: now.toISOString(),
    at: now,
    ok: errors.length ? 0 : 1,
    failed: errors.length ? 1 : 0,
    note: open.length ? `${open.length} por correr` : "Tudo a correr",
    error: errors.join(" | "),
  });
  return { open: open.length, told, errors };
}

const message = (e: unknown) => (e instanceof Error ? e.message : "erro");

/** Ensaio pedido pelo proprietário: um aviso por cada caminho, a dizer que é um ensaio. */
export async function testWatch(workspaceId: string): Promise<{ via: string; error: string }[]> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const at = new Date().toLocaleTimeString("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit" });
  const text = `*Vigia das automações*\n\nEnsaio das ${at}: este caminho funciona. Não parou nada.`;
  const attempt = async (via: string, run: () => Promise<void>) => ({ via, error: await run().then(() => "", message) });
  return Promise.all([attempt("grupo", async () => {
      if (!(await sendGroup(wid, text))) throw new Error("o grupo já recebeu hoje o máximo de avisos.");
    }), attempt("email", () => sendOwner(wid, "Ensaio do vigia das automações", text))]);
}
