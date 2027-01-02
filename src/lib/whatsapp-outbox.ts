import "server-only";
import mongoose from "mongoose";
import { appCostSealOk, messageSealOk, sealAppCost, sealMessage } from "@/lib/approval-seal";
import { checkCostAuthorization, miaApprovalBlocker, scanMiaCost, spokenAmount, type CostAuthorization, type MiaConfirmation } from "@/lib/cost-guard-core";
import { markCaseAskedMia } from "@/lib/cs-mia-sent";
import { packageText } from "@/lib/collection-flow/agency-link";
import { connectToDatabase } from "@/lib/db";
import { loadPauses } from "@/lib/automation-pause";
import { outboxRoutine } from "@/lib/automations-core";
import { heldKeys, loadAsked, loadItemChoices, seenUntil, type AskedState } from "@/lib/mia-asked";
import { ASKED_WAIT, askedHash } from "@/lib/mia-asked-core";
import { proofNeeds } from "@/lib/mia-proof-core";
import { loadRules } from "@/lib/mia-rules";
import { onlyWaitForRules, RULES_WAIT } from "@/lib/mia-rules-core";
import { checkBeforeSend, orderOfKey, waitingAlert } from "@/lib/mia-daily-list";
import { NO_CHOICES, type ItemChoices } from "@/lib/mia-item-choice";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import {
  canApproveSpoken,
  canAutoApprove,
  canAutoSendTeam,
  canWithdraw,
  categoryLabel,
  cleanOutboxText,
  effectiveCategory,
  isUnread,
  lisbonDay,
  matchSentEcho,
  outboxFingerprint,
  pickForRun,
  staleClaims,
  textHash,
  type OutboxCategory,
  type OutboxRow,
  type OutboxStatus,
  type SpokenApproval,
} from "@/lib/whatsapp-outbox-core";
import type { ReplyType } from "@/lib/team-asks-core";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { primeflowPeople } from "@/lib/primeflow-group";
import { isServerWritten, joinedInto } from "@/lib/whatsapp-outbox-limits";
import { internalNotes, withoutGreeting } from "@/lib/mia-message-format";
import { MiaCostAuthorization } from "@/models/MiaCostAuthorization";
import { CsMiaMessage } from "@/models/CsMiaMessage";

/** Lógica de servidor da fila de envio pela ponte WhatsApp. */

type Wid = mongoose.Types.ObjectId;

/** Ainda não saíram nem foram canceladas: esperam o sim, a ponte ou uma verificação. */
const OPEN_STATUSES: OutboxStatus[] = ["por_aprovar", "aprovada", "a_enviar", "por_confirmar", "falhou"];

/** mia = grupo do agente; equipa = grupo interno; primeflow = grupo da PrimeFlow, onde se pede ajuda (sempre com o sim). */
/** agencia = grupo da agência de anúncios: só leva pacotes aprovados na Montagem (collection-flow/agency.ts). */
export type OutboxDestino = "mia" | "equipa" | "primeflow" | "agencia";

type BridgeChats = { miaChatJid?: string | null; teamChatJid?: string | null; primeflowChatJid?: string | null; agencyChatJid?: string | null };

const GROUP_LABEL: Record<OutboxDestino, string> = { mia: "da Mia", equipa: "da equipa (Chefe JEL)", primeflow: "da PrimeFlow", agencia: "da agência" };

/**
 * Grupos para onde a ponte pode enviar: o do agente ("PF x Win Win"), o interno da equipa ("Chefe JEL")
 * e o da PrimeFlow. Mais nenhum.
 */
export function allowedSendChats(b: BridgeChats | null): string[] {
  return [b?.miaChatJid ?? "", b?.teamChatJid ?? "", b?.primeflowChatJid ?? "", b?.agencyChatJid ?? ""].filter(Boolean);
}

function chatFor(b: BridgeChats | null, destino: OutboxDestino): string {
  return (destino === "equipa" ? b?.teamChatJid : destino === "primeflow" ? b?.primeflowChatJid : destino === "agencia" ? b?.agencyChatJid : b?.miaChatJid) ?? "";
}

export function destinoOf(b: BridgeChats | null, chatJid: string): OutboxDestino {
  if (b?.teamChatJid && chatJid === b.teamChatJid) return "equipa";
  if (b?.agencyChatJid && chatJid === b.agencyChatJid) return "agencia";
  return b?.primeflowChatJid && chatJid === b.primeflowChatJid ? "primeflow" : "mia";
}

/** Custo autorizado na app: o valor, o que se paga e a encomenda em que o cliente o pagou. */
export type AppCost = { maxEur: number; what: string; orders: string[]; app: { authId: string; at: Date; payment: string } };

/**
 * Pede uma mensagem para um dos grupos. Para a PrimeFlow fica sempre "por aprovar". Para a Mia fica "por aprovar", exceto com a política do Emanuel
 * "sensiveis_com_sim" para mensagens operacionais (limite diário). Devolve o estado e o porquê.
 */
export async function requestOutbox(input: {
  workspaceId: Wid;
  text: string;
  /** Tradução em português do que se envia (obrigatória para a Mia, que recebe em inglês). */
  textPt?: string;
  /** Grupo de destino (por defeito o da Mia). */
  destino?: OutboxDestino;
  requestedBy: string;
  reason?: string;
  category?: string | null;
  miaMessageIds?: string[];
  /** Lembrete, tarefa criada ou contagem da coleção (só no grupo da equipa). */
  kind?: "" | "lembrete" | "tarefa" | "colecao" | "casos" | "envio_junto" | "lista_diaria" | "resposta" | "ber" | "por_aprovar" | "custo" | "resumo";
  /** Só com kind "resposta": o tipo, até onde o grupo foi lido e a mensagem a citar. */
  reply?: { type: ReplyType; seenAt: Date; quote: { msgId: string; participant: string; text: string } };
  /**
   * Só para requestShipTogether e requestDailyList, que escrevem o texto e o confirmam na PrimeFlow: a mensagem pode sair sem o sim (canAutoApprove).
   * Nunca passar aqui nada que venha de quem pede.
   */
  verifiedOrderKeys?: string[];
  /** Só com kind "por_aprovar" ou "custo": as mensagens de que o aviso fala, para não avisar duas vezes. */
  noticeKeys?: string[];
  ref?: string;
  mentions?: string[];
  /** Texto livre para o grupo da equipa: até onde o grupo tinha sido lido. Se alguém escrever depois, espera por nova conferência. */
  seenAt?: Date;
  /** Só para approveJoint: fica por aprovar e pode levar pedidos que estão nestas mensagens da fila. */
  joins?: mongoose.Types.ObjectId[];
  /** Custo que o texto aceita, com a autorização do Emanuel. Sem ele, um texto que aceite um custo é recusado. */
  cost?: CostAuthorization | null;
  /** Só para authorizeMiaCost, que confirmou o pagamento do cliente. Nunca passar aqui nada que venha de quem pede. */
  appCost?: AppCost;
}): Promise<{ ok: true; id: string; status: OutboxStatus; category: OutboxCategory; why: string } | { ok: false; error: string }> {
  await connectToDatabase();
  const destino: OutboxDestino = input.destino ?? "mia";
  if (destino === "agencia") return { ok: false, error: "Para o grupo da agência só seguem os pacotes enviados na Montagem." };
  const toMia = destino === "mia";
  // Fora da equipa: sem notas internas e com o travão dos custos.
  const outside = destino !== "equipa";
  const clean = cleanOutboxText(toMia ? withoutGreeting(String(input.text ?? "")) : input.text);
  if (!clean.ok) return clean;
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId: input.workspaceId }).select("-authState").lean<
    (BridgeChats & { sendPolicy?: string }) | null
  >();
  const textPt = (toMia ? withoutGreeting(String(input.textPt ?? "")) : String(input.textPt ?? "")).trim().slice(0, 6000);
  if (destino === "mia" && !textPt) return { ok: false, error: "Falta a tradução em português (text_pt): o Emanuel aprova a ler em português." };
  if (destino === "primeflow" && !input.mentions?.length)
    return { ok: false, error: "No grupo da PrimeFlow identifica-se sempre a pessoa: escreva \"@Nome\" no texto e indique o nome em 'mentions'." };
  if (outside) {
    // Notas internas das rotinas nunca seguem para fora (Chefe, 21/12/2026).
    const notes = [...internalNotes(clean.text), ...internalNotes(textPt)];
    if (notes.length) return { ok: false, error: `A mensagem leva notas internas, que não podem sair da empresa: ${notes.slice(0, 3).join(" | ")}` };
  }
  const chatJid = chatFor(b, destino);
  if (!b || !chatJid)
    return { ok: false, error: `O grupo ${GROUP_LABEL[destino]} ainda não está ligado em Operação > WhatsApp.` };
  const written = destino === "mia" && isServerWritten(input.kind) && Boolean(input.verifiedOrderKeys?.length);
  const dailyList = written && input.kind === "lista_diaria" ? (orderOfKey(input.verifiedOrderKeys?.[0] ?? "")?.store ?? "?") : undefined;
  const shipTogether = written && !dailyList;
  const appCost = toMia ? input.appCost : undefined;
  const cost = outside ? (appCost ?? input.cost ?? null) : null;
  if (outside && !written && !appCost) {
    const bad = await costBlocker(input.workspaceId, clean.text, textPt, input.cost ?? null);
    if (bad) return { ok: false, error: bad };
  }
  // O texto do pedido de juntar partes fala de pagamento ("once B is paid"), mas é do servidor e operacional.
  const doubt = !written && outside && scanMiaCost(clean.text, textPt).maybe.length > 0;
  const category = written ? "operacional" : effectiveCategory(clean.text, cost || doubt ? "dinheiro" : input.category);
  const hash = textHash(clean.text);
  // Dois avisos com o mesmo número de mensagens têm o mesmo texto e falam de outras: quem os escreve é que evita repetições.
  const dup = input.kind !== "por_aprovar" && await WhatsAppOutbox.findOne({
    workspaceId: input.workspaceId,
    chatJid,
    hash,
    status: { $in: ["por_aprovar", "aprovada", "a_enviar", "por_confirmar"] },
  })
    .select("_id status")
    .lean();
  if (dup) return { ok: false, error: `Já existe a mesma mensagem na fila (${dup.status}).` };

  const now = new Date();
  const miaIds = (input.miaMessageIds ?? []).filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(id));
  if (miaIds.length) {
    // O mesmo pedido não pode ir em duas mensagens, mesmo com textos diferentes.
    const carried = await WhatsAppOutbox.findOne({ workspaceId: input.workspaceId, chatJid, miaMessageIds: { $in: miaIds }, status: { $in: OPEN_STATUSES }, _id: { $nin: input.joins ?? [] } })
      .select("_id status")
      .lean();
    if (carried)
      return { ok: false, error: `Um destes pedidos já vai noutra mensagem da fila (${String(carried._id)}, ${carried.status}). Para a substituir, retire primeiro essa mensagem.` };
  }
  let status: OutboxStatus = "por_aprovar";
  let why = "à espera do sim";
  const set: Record<string, unknown> = {};
  if (input.joins) {
    why = "junta os pedidos por enviar";
  } else if (destino === "primeflow") {
    // Nunca sai sozinha, seja qual for a política de envio para a Mia (Emanuel, 23/12/2026).
    why = "tudo o que vai para o grupo da PrimeFlow precisa dele";
  } else if (destino === "equipa") {
    // Grupo da equipa: sem aprovação (Emanuel, 20/12/2026 23:47), com travão diário.
    const day = lisbonDay(now);
    const sentToday = await WhatsAppOutbox.countDocuments({ workspaceId: input.workspaceId, chatJid, autoDay: day });
    const auto = canAutoSendTeam({ destino, sentToday });
    why = auto.why;
    if (auto.ok) {
      status = "aprovada";
      Object.assign(set, { approvedHow: "politica", approvedAt: now, autoDay: day });
    }
  } else {
    const day = lisbonDay(now);
    const [autoApprovedToday, sentBefore] = await Promise.all([
      WhatsAppOutbox.countDocuments({ workspaceId: input.workspaceId, chatJid, approvedHow: "politica", autoDay: day, kind: { $ne: "lista_diaria" } }),
      WhatsAppOutbox.countDocuments({ workspaceId: input.workspaceId, chatJid, status: "enviada" }),
    ]);
    const auto = canAutoApprove({ policy: b.sendPolicy, category, autoApprovedToday, firstInChat: sentBefore === 0, shipTogether, dailyList });
    // Um pedido com travão nunca segue sozinho, seja qual for a política: fica por aprovar e segurado até haver prova.
    const braked = !written && proofNeeds({ text: clean.text, textPt }).length > 0;
    why = braked ? "precisa de prova antes de poder ser aprovada" : auto.why;
    if (auto.ok && !braked) {
      status = "aprovada";
      Object.assign(set, { approvedHow: "politica", approvedAt: now, autoDay: day });
    }
  }
  const _id = new mongoose.Types.ObjectId();
  if (destino === "mia" && status === "aprovada")
    set.approvalSeal = sealMessage({ id: String(_id), chatJid, text: clean.text, textPt, maxEur: cost?.maxEur, approvedAt: now });
  const doc = await WhatsAppOutbox.create({
    _id,
    cost: appCost
      ? { maxEur: appCost.maxEur, what: appCost.what, orders: appCost.orders, app: { ...appCost.app, seal: sealAppCost({ id: String(_id), authId: appCost.app.authId, text: clean.text, textPt, maxEur: appCost.maxEur }) } }
      : input.cost && cost
        ? { ...input.cost, quote: input.cost.quote.trim().slice(0, 500), what: input.cost.what.trim().slice(0, 200), saidAt: new Date(input.cost.saidAt) }
        : null,
    workspaceId: input.workspaceId,
    chatJid,
    text: clean.text,
    textPt,
    hash,
    category,
    status,
    requestedBy: input.requestedBy.slice(0, 60),
    reason: (input.reason ?? "").slice(0, 500),
    miaMessageIds: miaIds,
    kind: input.kind ?? "",
    ref: (input.ref ?? "").slice(0, 100),
    orderKeys: input.verifiedOrderKeys ?? input.noticeKeys ?? [],
    mentions: (input.mentions ?? []).filter(Boolean).slice(0, 10),
    why: why.slice(0, 200),
    ...(input.seenAt ? { seenAt: input.seenAt } : {}),
    ...(input.reply ? { replyType: input.reply.type, seenAt: input.reply.seenAt, quote: input.reply.quote } : {}),
    ...set,
  });
  return { ok: true, id: String(doc._id), status, category, why };
}

/**
 * Mensagem de um pacote para a agência. Quem a aprova é quem tem «Aprovar coleções», ao carregar em «Enviar para a agência».
 * Na fila fica sem a ligação; `realText` serve só para a reconhecer quando a ponte a lê de volta no grupo.
 */
export async function queuePackageMessage(input: { workspaceId: Wid; packageId: string; text: string; realText: string; userId: string }): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId: input.workspaceId }).select("-authState").lean<BridgeChats | null>();
  const chatJid = chatFor(b, "agencia");
  if (!chatJid) return { ok: false, error: `O grupo ${GROUP_LABEL.agencia} ainda não está escolhido em Operação > WhatsApp.` };
  const _id = new mongoose.Types.ObjectId();
  const approvedAt = new Date();
  await WhatsAppOutbox.create({
    _id, workspaceId: input.workspaceId, chatJid, text: input.text, hash: textHash(input.realText), category: "operacional", kind: "agencia", ref: input.packageId, requestedBy: "montagem", reason: "Pacote para a agência",
    status: "aprovada", approvedHow: "pacote", approvedBy: new mongoose.Types.ObjectId(input.userId), approvedAt, approvalSeal: sealRow(String(_id), { chatJid, text: input.text }, approvedAt),
  });
  return { ok: true, id: String(_id) };
}

/** Tira da fila a mensagem de um pacote anulado, se ainda não saiu. */
export async function cancelPackageMessage(workspaceId: Wid, packageId: string, userId: string): Promise<void> {
  await WhatsAppOutbox.updateMany(
    { workspaceId, kind: "agencia", ref: packageId, status: { $in: ["por_aprovar", "aprovada", "falhou"] } },
    { $set: { status: "cancelada", error: "A ligação do pacote foi anulada.", cancelledBy: new mongoose.Types.ObjectId(userId) } },
  );
}

/** Um texto que aceita um custo só entra na fila com a autorização dele, e cada autorização serve uma vez por encomenda. */
async function costBlocker(workspaceId: Wid, text: string, textPt: string, cost: CostAuthorization | null): Promise<string | null> {
  const { accepts } = scanMiaCost(text, textPt);
  if (!cost) {
    if (!accepts.length) return null;
    return (
      `O texto aceita um custo: «${accepts[0].slice(0, 160)}». Só entra na fila com 'cost': o máximo e as palavras do Emanuel a autorizar esse custo para essas encomendas. ` +
      "Sem elas, tire a frase do texto e pergunte-lhe primeiro."
    );
  }
  const bad = checkCostAuthorization({ text, textPt, cost, now: new Date() });
  if (bad) return bad;
  const used = await WhatsAppOutbox.findOne({
    workspaceId,
    status: { $nin: ["cancelada", "falhou"] },
    "cost.messageId": cost.messageId,
    "cost.orders": { $in: cost.orders },
  })
    .select("_id")
    .lean();
  return used ? `Essa autorização já serviu para outra mensagem sobre a mesma encomenda (${String(used._id)}).` : null;
}

/** O Emanuel aprova (ou cancela) uma mensagem por aprovar. Com um custo, só com a confirmação própria (confirm). */
export async function decideOutbox(
  workspaceId: Wid,
  id: string,
  userId: string,
  approve: boolean,
  confirm: MiaConfirmation = {},
  how: "emanuel" | "custo_app" = "emanuel",
): Promise<{ ok?: boolean; error?: string }> {
  if (!mongoose.isValidObjectId(id)) return { error: "Mensagem inválida." };
  await connectToDatabase();
  const uid = new mongoose.Types.ObjectId(userId);
  const changed = { error: "A mensagem já mudou de estado. Atualize a página." };
  if (!approve) {
    const r = await WhatsAppOutbox.updateOne(
      { _id: id, workspaceId, status: { $in: ["por_aprovar", "aprovada", "por_confirmar", "falhou"] } },
      { $set: { status: "cancelada", cancelledBy: uid } },
    );
    await WhatsAppOutbox.updateOne({ _id: id, workspaceId, status: "cancelada", error: RULES_WAIT }, { $set: { error: "" } });
    // Cancelar a mensagem única devolve à lista as mensagens da fila que ela juntou: nenhum pedido se perde.
    if (r.modifiedCount) await releaseJoined(workspaceId, id);
    return r.modifiedCount ? { ok: true } : changed;
  }
  const [row, b] = await Promise.all([
    WhatsAppOutbox.findOne({ _id: id, workspaceId, status: { $in: ["por_aprovar", "falhou"] } }).select("chatJid kind text textPt cost").lean(),
    WhatsAppBridge.findOne({ key: "default", workspaceId }).select("-authState").lean<BridgeChats | null>(),
  ]);
  if (!row) return changed;
  const outside = destinoOf(b, row.chatJid) !== "equipa";
  const blocked = outside ? miaApprovalBlocker({ ...row, cost: storedCost(row.cost) }, confirm) : null;
  if (blocked) return { error: blocked };
  if (!(await appCostValid(id, row))) return { error: APP_COST_CHANGED };
  if (outside && (await heldKeys(workspaceId)).has(`f:${id}`)) return { error: `${ASKED_WAIT} Não precisa de fazer nada.` };
  const approvedAt = new Date();
  const r = await WhatsAppOutbox.updateOne(
    // O texto e o custo entram no filtro: se mudarem entre a leitura e a gravação, não aprova.
    { _id: id, workspaceId, status: { $in: ["por_aprovar", "falhou"] }, text: row.text, textPt: row.textPt, ...costFilter(row.cost) },
    { $set: { status: "aprovada", approvedBy: uid, approvedHow: how, approvedAt, approvalSeal: sealRow(id, row, approvedAt), error: "" } },
  );
  return r.modifiedCount ? { ok: true } : changed;
}

type StoredCost = { maxEur?: number | null; app?: { authId?: string | null; seal?: string | null } | null } | null | undefined;
const APP_COST_CHANGED = "A autorização do custo já não vale para esta mensagem (mudou, ou o pagamento serviu para outra), e nada foi enviado. Cancele esta mensagem: o pedido volta à lista.";
/** Um custo autorizado na app só vale para o texto e o valor de então. Os autorizados por palavras não passam por aqui. */
async function appCostValid(id: string, r: { text: string; textPt?: string | null; cost?: StoredCost }): Promise<boolean> {
  const app = r.cost?.app;
  if (!app) return true;
  const authId = app.authId ?? "";
  if (!appCostSealOk({ id, authId, text: r.text, textPt: r.textPt, maxEur: r.cost?.maxEur }, app.seal)) return false;
  // Uma mensagem cancelada e depois reposta pode ter perdido o pagamento para outra.
  return Boolean(await MiaCostAuthorization.exists({ _id: authId, paymentKey: { $type: "string" } }));
}
const storedCost = (c: StoredCost) => (c ? { maxEur: Number(c.maxEur) } : null);
const costFilter = (c: StoredCost) => (c ? { "cost.maxEur": c.maxEur } : { cost: null });
const sealRow = (id: string, r: { chatJid: string; text: string; textPt?: string | null; cost?: StoredCost }, approvedAt: Date) =>
  sealMessage({ id, chatJid: r.chatJid, text: r.text, textPt: r.textPt, maxEur: r.cost?.maxEur, approvedAt });

/** A mensagem `id` fica conferida com o que já se conferiu dos pedidos que leva (`parts`). Só para pedidos que não estão segurados. */
export async function carryChecks(asked: AskedState, parts: ReadonlySet<string>, id: string) {
  const own = await WhatsAppOutbox.findById(id).select("text textPt").lean();
  if (!own) return;
  const hash = askedHash(own);
  const at = new Date();
  // As provas de cada pedido passam para a mensagem que os leva; nenhum chega aqui segurado.
  const note = asked.items.flatMap((i) => (parts.has(i.key) && i.check?.proof?.note ? [i.check.proof.note] : [])).join("\n");
  const proof = { hash, kinds: proofNeeds(own), note, by: "app", at };
  await WhatsAppOutbox.updateOne({ _id: id }, { $set: { asked: { until: seenUntil(asked), at, by: "app", hash, proof } } });
}

/** Desfaz a mensagem única `id`: o que ela juntou da fila volta à lista. */
export async function releaseJoined(workspaceId: Wid, id: string) {
  await WhatsAppOutbox.updateMany({ workspaceId, status: "cancelada", error: joinedInto(id) }, { $set: { status: "por_aprovar", error: "", cancelledBy: null } });
}

/**
 * Aprova a mensagem única, que junta rascunhos e mensagens da fila. Primeiro cria-a por aprovar, depois retira as que
 * junta e só no fim a aprova: se falhar a meio, fica tudo à vista na lista e nada segue duas vezes nem se perde.
 */
export async function approveJoint(
  workspaceId: Wid,
  userId: string,
  input: { text: string; textPt: string; miaIds: string[]; outboxIds: string[] },
  confirm: MiaConfirmation = {},
): Promise<{ ok?: boolean; error?: string }> {
  const changed = { error: "Um dos pedidos mudou entretanto, e nada foi enviado. Atualize a página e veja o texto antes de aprovar." };
  if (input.outboxIds.some((id) => !mongoose.isValidObjectId(id))) return changed;
  // Antes de mexer na fila: sem a confirmação do custo nada muda.
  const blocked = miaApprovalBlocker(input, confirm);
  if (blocked) return { error: blocked };
  const joins = input.outboxIds.map((id) => new mongoose.Types.ObjectId(id));
  const asked = await loadAsked(workspaceId);
  const parts = new Set([...input.outboxIds.map((id) => `f:${id}`), ...input.miaIds.map((id) => `m:${id}`)]);
  if (asked.items.some((i) => i.blocking.length && parts.has(i.key))) return { error: `${ASKED_WAIT} Atualize a página: o que já está conferido pode seguir.` };
  const made = await requestOutbox({
    workspaceId,
    text: input.text,
    textPt: input.textPt,
    requestedBy: "emanuel",
    reason: "Uma só mensagem com os pedidos por enviar",
    miaMessageIds: input.miaIds,
    joins,
  });
  if (!made.ok) return { error: made.error };
  // Cada pedido que leva está conferido: a mensagem única só volta a esperar pelo que se escrever a partir daqui.
  await carryChecks(asked, parts, made.id);
  const taken = await WhatsAppOutbox.updateMany(
    { _id: { $in: joins }, workspaceId, status: "por_aprovar" },
    { $set: { status: "cancelada", error: joinedInto(made.id) } },
  );
  const done: { ok?: boolean; error?: string } = taken.modifiedCount === joins.length ? await decideOutbox(workspaceId, made.id, userId, true, confirm) : changed;
  if (done.ok) return done;
  await decideOutbox(workspaceId, made.id, userId, false);
  return done;
}

/**
 * Aprova uma mensagem para a Mia com o sim que o Emanuel escreveu na conversa do projeto. Guarda a citação, a hora e o
 * id da mensagem dele, que a app mostra. As regras estão em canApproveSpoken.
 */
export async function approveSpoken(
  workspaceId: Wid,
  id: string,
  approval: SpokenApproval,
  by: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!mongoose.isValidObjectId(id)) return { ok: false, error: "Id inválido: usar o id que whatsapp_outbox mostra." };
  await connectToDatabase();
  const [row, b] = await Promise.all([
    WhatsAppOutbox.findOne({ _id: id, workspaceId }).select("status chatJid kind text textPt cost createdAt").lean(),
    WhatsAppBridge.findOne({ key: "default", workspaceId }).select("-authState").lean<BridgeChats | null>(),
  ]);
  if (!row) return { ok: false, error: "Mensagem não encontrada na fila." };
  const now = new Date();
  const day = lisbonDay(now);
  const [spokenToday, used] = await Promise.all([
    WhatsAppOutbox.countDocuments({ workspaceId, approvedHow: "conversa", autoDay: day }),
    WhatsAppOutbox.exists({ workspaceId, approvalMessageId: approval.messageId }),
  ]);
  const can = canApproveSpoken({
    row: { ...row, destino: destinoOf(b, row.chatJid) },
    approval,
    spokenToday,
    messageUsed: Boolean(used),
    now,
  });
  if (!can.ok) return can;
  // Com um custo, as palavras dele têm de trazer o valor; se só pode haver um custo, vê-se e confirma-se na app.
  const blocked = miaApprovalBlocker({ ...row, cost: storedCost(row.cost) }, { amount: spokenAmount(approval.quote, row.cost?.maxEur) });
  if (!(await appCostValid(id, row))) return { ok: false, error: APP_COST_CHANGED };
  if (blocked) return { ok: false, error: `${blocked} Por palavras, só com o valor escrito por ele; o resto aprova-se na app.` };
  if ((await heldKeys(workspaceId)).has(`f:${id}`))
    return { ok: false, error: `${ASKED_WAIT} Correr whatsapp_mia_check_pending, comparar e gravar com whatsapp_mia_check_save; se continuar a fazer sentido, aprovar a seguir.` };
  // O texto entra no filtro: se mudar entre a leitura e a gravação, não aprova.
  const r = await WhatsAppOutbox.updateOne(
    { _id: id, workspaceId, status: "por_aprovar", text: row.text, textPt: row.textPt, ...costFilter(row.cost) },
    {
      $set: {
        status: "aprovada",
        approvedHow: "conversa",
        approvedAt: now,
        approvalSeal: sealRow(id, row, now),
        autoDay: day,
        error: "",
        approvalQuote: approval.quote.trim().slice(0, 500),
        approvalSaidAt: can.saidAt,
        approvalMessageId: approval.messageId,
        approvalBy: by.slice(0, 60),
      },
    },
  );
  return r.modifiedCount ? { ok: true } : { ok: false, error: "A mensagem mudou entretanto: não foi aprovada." };
}

/**
 * O Chefe ou uma rotina retira da fila uma mensagem sua ainda por aprovar (por exemplo repetida). Fica "cancelada",
 * com o motivo à vista na app. Nunca aprova nem toca numa mensagem já aprovada.
 */
export async function withdrawOutbox(workspaceId: Wid, id: string, by: string, reason: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!mongoose.isValidObjectId(id)) return { ok: false, error: "Id inválido: usar o id que whatsapp_outbox mostra." };
  await connectToDatabase();
  const row = await WhatsAppOutbox.findOne({ _id: id, workspaceId }).select("status requestedBy").lean();
  if (!row) return { ok: false, error: "Mensagem não encontrada na fila." };
  const can = canWithdraw(row);
  if (!can.ok) return can;
  const r = await WhatsAppOutbox.updateOne(
    { _id: id, workspaceId, status: "por_aprovar" },
    { $set: { status: "cancelada", error: `Retirada da fila por ${by.slice(0, 60)}: ${reason.slice(0, 200)}` } },
  );
  return r.modifiedCount ? { ok: true } : { ok: false, error: "A mensagem mudou de estado entretanto: não foi retirada." };
}

/**
 * Ao retomar depois de «Parar tudo», as aprovadas que não saíram não seguem de seguida. As da Mia voltam a pedir o sim;
 * as do grupo da equipa são canceladas (os lembretes já passaram, e um pedido por responder volta a ser avaliado).
 * Com `only`, mexe só nas mensagens da rotina que se retomou.
 */
export async function releaseHeldMessages(
  workspaceId: Wid,
  only?: (destino: OutboxDestino, kind: string) => boolean,
): Promise<{ toApprove: number; dropped: number }> {
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId }).select("-authState").lean<BridgeChats | null>();
  const mine = only
    ? {
        _id: {
          $in: (await WhatsAppOutbox.find({ workspaceId, status: "aprovada" }).select("chatJid kind").lean())
            .filter((o) => only(destinoOf(b, o.chatJid), o.kind ?? ""))
            .map((o) => o._id),
        },
      }
    : {};
  const team = b?.teamChatJid || null;
  const dropped = team
    ? await WhatsAppOutbox.updateMany(
        { ...mine, workspaceId, chatJid: team, status: "aprovada" },
        { $set: { status: "cancelada", error: "Ficou na fila enquanto os envios estiveram parados: não saiu." } },
      )
    : null;
  const back = await WhatsAppOutbox.updateMany(
    { ...mine, workspaceId, status: "aprovada" },
    { $set: { status: "por_aprovar", approvedBy: null, approvedHow: "", approvedAt: null, approvalSeal: "", autoDay: "", error: "", why: "esteve parada: confirme que ainda faz sentido" } },
  );
  return { toApprove: back.modifiedCount, dropped: dropped?.modifiedCount ?? 0 };
}

/**
 * Marca as levadas sem notícias e entrega as aprovadas a enviar para um dos grupos, já lido. As da Mia não seguem com uma
 * mensagem nossa por comparar; as da equipa não seguem se alguém escreveu no grupo depois de ele ter sido conferido.
 */
export async function claimForRun(b: { workspaceId: unknown } & BridgeChats, runId: string, now: Date, destino: OutboxDestino, limit?: number) {
  const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
  const target = chatFor(b, destino);
  const queued = await WhatsAppOutbox.find({ workspaceId: wid, status: { $in: ["aprovada", "a_enviar"] } })
    .select("status chatJid text textPt cost approvalSeal approvedAt approvedHow claimedAt mentions kind ref orderKeys seenAt")
    .lean();
  // As aprovadas de uma rotina parada ficam na fila, sem se lhes tocar.
  const pauses = await loadPauses();
  const open = queued.filter((o) => o.status !== "aprovada" || !pauses.of(outboxRoutine(destinoOf(b, o.chatJid), o.kind)).paused);
  const mentionsById = new Map(open.map((o) => [String(o._id), (o.mentions ?? []) as string[]]));
  const replies = new Set(open.filter((o) => o.kind === "resposta").map((o) => String(o._id)));
  const rows: OutboxRow[] = open.map((o) => ({
    id: String(o._id),
    status: o.status as OutboxStatus,
    chatJid: o.chatJid,
    text: o.text,
    approvedAt: o.approvedAt ?? null,
    claimedAt: o.claimedAt ?? null,
  }));
  const byId = new Map(open.map((o) => [String(o._id), o]));
  const stale = staleClaims(rows, now);
  if (stale.length) {
    await WhatsAppOutbox.updateMany(
      { _id: { $in: stale.map((s) => s.id) }, status: "a_enviar" },
      { $set: { status: "por_confirmar", error: "A ponte levou a mensagem e não confirmou o envio. Veja o grupo antes de reenviar." } },
    );
  }
  // As respostas no grupo da equipa só saem depois de o grupo ser lido (team-asks.ts), nunca no início.
  const waiting = open.filter((o) => o.status === "aprovada" && o.chatJid === target);
  const asked = destino === "mia" && waiting.length ? await loadAsked(wid, now) : null;
  const held = destino === "equipa" && waiting.length ? unread(waiting, await lastWriteAt(wid, target)) : new Set((asked?.items ?? []).filter((i) => i.blocking.length).map((i) => i.key));
  // Com uma mensagem dela por comparar com as nossas regras, o que se escreveu para ela espera até 2 horas: a regra pode ter mudado.
  // O sim do Emanuel mantém-se e a mensagem segue na leitura a seguir à comparação.
  if (destino === "mia" && waiting.length) {
    // Se não se conseguir ler, espera como se houvesse atraso: as 2 horas e as escritas pelo servidor continuam a valer.
    const hold = await loadRules(wid, now).then(
      (s) => s.hold,
      (e) => {
        console.error("Regras da Mia por ler:", e instanceof Error ? e.message : e);
        return true;
      },
    );
    const free = waiting.filter((o) => !isServerWritten(o.kind)).map((o) => ({ _id: o._id, key: `f:${String(o._id)}`, approvedAt: o.approvedAt }));
    const wait = hold ? onlyWaitForRules(free, held, now).map((o) => o._id) : [];
    for (const id of wait) held.add(`f:${String(id)}`);
    if (wait.length) await WhatsAppOutbox.updateMany({ _id: { $in: wait }, status: "aprovada" }, { $set: { error: RULES_WAIT } });
    await WhatsAppOutbox.updateMany({ workspaceId: wid, _id: { $nin: wait }, status: "aprovada", error: RULES_WAIT }, { $set: { error: "" } });
  }
  // O que o servidor escreveu não espera por comparação: confere-se aqui com o grupo acabado de ler.
  if (asked) {
    const serverIds = new Set(
      (await WhatsAppOutbox.find({ workspaceId: wid, chatJid: target, kind: { $in: ["envio_junto", "lista_diaria"] }, waMsgId: { $ne: "" } }).select("waMsgId").sort({ createdAt: -1 }).limit(100).lean()).map((o) => o.waMsgId),
    );
    const said = asked.group.filter((g) => !g.msgId || !serverIds.has(g.msgId));
    // Dois pedidos ao mesmo tempo podem criar duas listas do mesmo dia: segue uma, e a outra compara-se com o grupo na leitura seguinte.
    const lists = new Set(open.filter((o) => o.kind === "lista_diaria" && o.status === "a_enviar").map((o) => o.ref));
    // Ela pode ter perguntado que artigo enviar já depois de a lista ser escrita.
    const choices = waiting.some((o) => o.kind === "lista_diaria") ? await loadItemChoices(wid, now) : NO_CHOICES;
    for (const r of rows) {
      const o = byId.get(r.id);
      if (!o || r.status !== "aprovada" || r.chatJid !== target || !isServerWritten(o.kind)) continue;
      // Uma lista compara-se também com as que o servidor enviou: aprovada tarde, a da véspera sai no dia da seguinte.
      if (!(await passesGroupCheck(wid, o, o.kind === "lista_diaria" ? asked.group : said, now, choices))) held.add(`f:${r.id}`);
      else if (o.kind === "lista_diaria") {
        if (lists.has(o.ref)) held.add(`f:${r.id}`);
        lists.add(o.ref);
      }
    }
  }
  const picked = pickForRun(rows.filter((r) => !replies.has(r.id) && !held.has(`f:${r.id}`)), allowedSendChats(b).filter((j) => j === target), limit);
  const out: { id: string; chatJid: string; texto: string; mencoes: string[] }[] = [];
  for (const p of picked) {
    const row = byId.get(p.id);
    // Para fora só segue o que a app aprovou, com o texto e o custo que foram aprovados.
    if (row && p.chatJid !== b.teamChatJid && !(sealValid(row) && (await appCostValid(p.id, row)))) {
      await WhatsAppOutbox.updateOne(
        { _id: p.id, status: "aprovada" },
        { $set: { status: "por_aprovar", approvedBy: null, approvedHow: "", approvedAt: null, approvalSeal: "", why: "mudou depois de aprovada, ou não foi aprovada na app: confirme de novo" } },
      );
      continue;
    }
    // Para a agência só sai um pacote aprovado e aberto, com o texto certo. A ligação entra aqui.
    let texto = row?.text ?? p.text;
    if (destino === "agencia") {
      const real = row ? await packageText(row, now) : null;
      if (!real) {
        await WhatsAppOutbox.updateOne({ _id: p.id, status: "aprovada" }, { $set: { status: "cancelada", error: "O pacote foi anulado, expirou ou mudou: não saiu." } });
        continue;
      }
      texto = real;
    }
    // Só leva o que ainda está "aprovada" (outra execução não a pode levar duas vezes).
    const r = await WhatsAppOutbox.updateOne({ _id: p.id, status: "aprovada" }, { $set: { status: "a_enviar", claimedAt: now, claimedRun: runId } });
    if (r.modifiedCount) out.push({ id: p.id, chatJid: p.chatJid, texto, mencoes: mentionsById.get(p.id) ?? [] });
  }
  return out;
}

/**
 * Compara um pedido escrito pelo servidor com o que já está no grupo e grava o resultado. false = não segue nesta execução.
 * Uma lista encurtada volta a ser selada e segue já com o texto novo.
 */
async function passesGroupCheck(
  wid: Wid,
  o: { _id: Wid; kind?: string | null; orderKeys?: string[] | null; ref?: string | null; approvedHow?: string | null; approvedAt?: Date | null; approvalSeal?: string | null; chatJid: string; text: string; textPt?: string | null; cost?: StoredCost },
  said: { at: Date; text: string }[],
  now: Date,
  choices: ItemChoices,
): Promise<boolean> {
  const check = checkBeforeSend(
    { kind: o.kind ?? "", orderKeys: (o.orderKeys ?? []).map(String), ref: o.ref ?? "", approvedHow: o.approvedHow ?? "", text: o.text },
    said,
    now,
    (store) => CS_STORE_LABEL[store as CsStoreKey] ?? store,
    choices,
  );
  const mine = { _id: o._id, status: "aprovada" as const, text: o.text };
  if (check.do === "enviar") return true;
  if (check.do === "cancelar") {
    await WhatsAppOutbox.updateOne(mine, { $set: { status: "cancelada", error: check.why } });
    return false;
  }
  if (check.do === "pedir_sim") {
    const back = await WhatsAppOutbox.updateOne(mine, { $set: { status: "por_aprovar", approvedBy: null, approvedHow: "", approvedAt: null, approvalSeal: "", why: check.why.slice(0, 200) } });
    // Ninguém está à espera desta: sem aviso, a Mia ficava sem lista e só se dava por isso na app.
    if (back.modifiedCount && o.kind === "lista_diaria")
      await requestOutbox({ workspaceId: wid, destino: "equipa", text: `A lista diária da Mia ainda não saiu: ${check.why}. Está na app, em Operação, WhatsApp.`, requestedBy: "app", reason: "A lista diária da Mia precisa de atenção" }).catch(() => null);
    return false;
  }
  // Só se encurta o que a app selou: um texto mexido na base de dados não pode ganhar aqui um selo novo.
  if (!sealValid(o)) return true;
  const next = { text: check.text, textPt: check.textPt, orderKeys: check.keys };
  const approvalSeal = sealRow(String(o._id), { chatJid: o.chatJid, ...next }, o.approvedAt ?? now);
  const r = await WhatsAppOutbox.updateOne(mine, { $set: { ...next, hash: textHash(next.text), approvalSeal, why: "lista diária: sem as que não podem seguir já" } });
  if (!r.modifiedCount) return false;
  if (check.waiting.length)
    await requestOutbox({ workspaceId: wid, destino: "equipa", text: waitingAlert(check.waiting), requestedBy: "app", reason: "Encomendas fora da lista diária da Mia" }).catch(() => null);
  Object.assign(o, next, { approvalSeal });
  return true;
}

const sealValid = (o: { _id: Wid; chatJid: string; text: string; textPt?: string | null; cost?: StoredCost; approvedAt?: Date | null; approvalSeal?: string | null }) =>
  messageSealOk({ id: String(o._id), chatJid: o.chatJid, text: o.text, textPt: o.textPt, maxEur: o.cost?.maxEur, approvedAt: o.approvedAt }, o.approvalSeal);

/**
 * Hora de chegada da última coisa escrita por uma pessoa num grupo. Conta também o que se escreve à mão no telemóvel da JEL,
 * que chega como nosso mas não saiu da fila.
 */
export async function lastWriteAt(wid: Wid, chatJid: string): Promise<Date | null> {
  const [theirs, ours] = await Promise.all([
    WhatsAppMessage.findOne({ workspaceId: wid, chatJid, fromMe: false }).sort({ receivedAt: -1 }).select("receivedAt").lean(),
    WhatsAppMessage.find({ workspaceId: wid, chatJid, fromMe: true, text: { $nin: ["", null] } }).sort({ receivedAt: -1 }).limit(40).select("msgId receivedAt").lean(),
  ]);
  const queued = new Set(await WhatsAppOutbox.distinct("waMsgId", { workspaceId: wid, waMsgId: { $in: ours.map((m) => m.msgId) } }));
  const byHand = ours.find((m) => !queued.has(m.msgId));
  const times = [theirs?.receivedAt, byHand?.receivedAt].filter((d) => d != null).map((d) => d.getTime());
  return times.length ? new Date(Math.max(...times)) : null;
}

/** Textos livres para a equipa escritos antes da última mensagem do grupo. Lembretes e confirmações da app não dependem da conversa. */
function unread(rows: { _id: unknown; kind?: string | null; seenAt?: Date | null }[], last: Date | null): Set<string> {
  return new Set(rows.filter((r) => isUnread(r, last)).map((r) => `f:${String(r._id)}`));
}

/** Mensagens para o grupo da equipa à espera de se ler o que lá se escreveu depois. */
export async function heldTeamMessages(wid: Wid, chatJid: string): Promise<{ id: string; text: string; at: Date }[]> {
  const rows = await WhatsAppOutbox.find({ workspaceId: wid, chatJid, status: "aprovada", kind: "", seenAt: { $ne: null } }).select("kind seenAt text createdAt").sort({ createdAt: 1 }).lean();
  if (!rows.length) return [];
  const held = unread(rows, await lastWriteAt(wid, chatJid));
  return rows.filter((r) => held.has(`f:${String(r._id)}`)).map((r) => ({ id: String(r._id), text: r.text, at: r.createdAt }));
}

export const TEAM_UNREAD = "Há mensagens no grupo que ainda não leu. Ler whatsapp_team_pending e repetir com o 'visto_ate' que ela devolve.";

/** Conferência de uma mensagem segurada: segue tal como está, ou sai da fila. Nunca muda o texto. */
export async function checkTeamMessage(wid: Wid, input: { id: string; send: boolean; seenUntil: string; reason: string; by: string }): Promise<{ ok: boolean; message: string }> {
  if (!mongoose.isValidObjectId(input.id)) return { ok: false, message: "Id inválido: usar o id de 'seguradas' em whatsapp_team_pending." };
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("-authState").lean<BridgeChats | null>();
  const row = b?.teamChatJid ? { _id: input.id, workspaceId: wid, chatJid: b.teamChatJid, kind: "" as const, status: "aprovada" as const } : null;
  if (!row || !b?.teamChatJid) return { ok: false, message: "O grupo da equipa ainda não está escolhido em Operação > WhatsApp." };
  const gone = { ok: false, message: "A mensagem já não está à espera no grupo da equipa." };
  if (!input.send) {
    const reason = input.reason.trim().slice(0, 200);
    if (!reason) return { ok: false, message: "Falta 'motivo': porque já não faz sentido enviar." };
    const r = await WhatsAppOutbox.updateOne(row, { $set: { status: "cancelada", error: `Retirada por ${input.by.slice(0, 60)} depois de reler o grupo: ${reason}` } });
    return r.modifiedCount ? { ok: true, message: "Retirada da fila. Não foi enviada." } : gone;
  }
  const seenAt = new Date(input.seenUntil);
  if (Number.isNaN(seenAt.getTime()) || isUnread({ kind: "", seenAt }, await lastWriteAt(wid, b.teamChatJid))) return { ok: false, message: TEAM_UNREAD };
  const r = await WhatsAppOutbox.updateOne(row, { $set: { seenAt } });
  return r.matchedCount ? { ok: true, message: "Conferida: sai na próxima leitura, se ninguém escrever entretanto." } : gone;
}

/** Resultado do envio de uma mensagem, dado pela ponte. */
export async function reportSend(b: { workspaceId: unknown }, input: { id: string; waMsgId?: string; erro?: string; voltar?: boolean }, now: Date) {
  if (!mongoose.isValidObjectId(input.id)) return;
  const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
  if (input.voltar) {
    // A ponte não chegou a tentar (sem ligação): segura para a execução seguinte.
    await WhatsAppOutbox.updateOne({ _id: input.id, workspaceId: wid, status: "a_enviar" }, { $set: { status: "aprovada", claimedAt: null, claimedRun: "" } });
    return;
  }
  if (input.erro) {
    // Falha antes de sair: não se reenvia sozinha; o Emanuel volta a aprovar se quiser.
    await WhatsAppOutbox.updateOne({ _id: input.id, workspaceId: wid, status: "a_enviar" }, { $set: { status: "falhou", error: input.erro.slice(0, 300) } });
    return;
  }
  await markSent(wid, input.id, input.waMsgId ?? "", now);
}

/**
 * Mensagens nossas lidas no grupo: confirmam envios de que a app não teve notícia
 * (a execução caiu entre o envio e o aviso). Chamado em cada "guardar".
 */
export async function reconcileEchoes(b: { workspaceId: unknown }, mensagens: { chatJid: string; msgId: string; fromMe: boolean; text: string }[], now: Date) {
  const mine = mensagens.filter((m) => m.fromMe && m.text);
  if (!mine.length) return;
  const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
  const pending = await WhatsAppOutbox.find({ workspaceId: wid, status: { $in: ["a_enviar", "por_confirmar"] } })
    .select("chatJid hash status")
    .lean();
  const pairs = matchSentEcho(
    pending.map((p) => ({ id: String(p._id), chatJid: p.chatJid, hash: p.hash, status: p.status as OutboxStatus })),
    mine,
  );
  for (const p of pairs) await markSent(wid, p.id, p.msgId, now);
}

async function markSent(wid: Wid, id: string, waMsgId: string, now: Date) {
  const doc = await WhatsAppOutbox.findOneAndUpdate(
    { _id: id, workspaceId: wid, status: { $in: ["a_enviar", "por_confirmar"] } },
    { $set: { status: "enviada", sentAt: now, waMsgId, error: "" } },
    { new: true },
  ).lean();
  if (!doc?.miaMessageIds?.length) return;
  // Os pedidos à Mia que a mensagem levava passam a "enviada" só agora (regra 21: enviada prova-se pela conversa).
  const msgs = await CsMiaMessage.find({ _id: { $in: doc.miaMessageIds }, workspaceId: wid }).select("caseId status").lean();
  await CsMiaMessage.updateMany(
    { _id: { $in: msgs.map((m) => m._id) }, status: { $in: ["rascunho", "enviada"] } },
    { $set: { status: "enviada" }, $inc: { sentCount: 1 } },
  );
  // Seguiu mesmo: o que antes se tinha tirado ou corrigido deixa de se poder repor.
  await CsMiaMessage.updateMany({ _id: { $in: msgs.map((m) => m._id) }, "asked.result": { $in: ["ja_perguntado", "em_parte", "corrigido"] } }, { $set: { "asked.result": "" } });
  for (const m of msgs) {
    if (m.caseId) await markCaseAskedMia(wid, m.caseId, now, "pelo WhatsApp");
  }
}

export type OutboxView = {
  id: string;
  destino: OutboxDestino;
  textPt: string;
  text: string;
  category: OutboxCategory;
  status: OutboxStatus;
  requestedBy: string;
  reason: string;
  approvedHow: string;
  /** Aprovada por palavras na conversa: o que ele escreveu e quando. */
  approvalQuote: string;
  approvalSaidAt: string | null;
  approvalMessageId: string;
  /** Impressão do texto, a devolver em whatsapp_mia_approve_spoken. */
  impressao: string;
  createdAt: string;
  sentAt: string | null;
  error: string;
  /** "" (Mia ou outra), "lembrete", "tarefa" ou "colecao". */
  kind: string;
  /** Porque precisa (ou não) do sim, em linguagem simples. */
  why: string;
  /** Nome de cada pessoa mencionada, por número ("351..." -> "Ana"). */
  mentionNames: Record<string, string>;
  /** Pedidos à Mia (cs_mia_messages) que a mensagem leva. */
  miaMessageIds: string[];
  /** Custo que a mensagem aceita, com as palavras dele que o autorizam. */
  cost: (CostAuthorization & { app?: { at: string; payment: string } }) | null;
};

/** Últimas mensagens da fila, para a app e para o conector. */
export async function listOutbox(workspaceId: Wid, limit = 30, destino?: OutboxDestino, which: "todas" | "abertas" | "fechadas" = "todas"): Promise<OutboxView[]> {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId }).select("-authState").lean<BridgeChats | null>();
  const only = destino ? chatFor(b, destino) : null;
  if (destino && !only) return [];
  const rows = await WhatsAppOutbox.find({ workspaceId, ...(only ? { chatJid: only } : {}), ...(which === "todas" ? {} : { status: { [which === "abertas" ? "$in" : "$nin"]: OPEN_STATUSES } }) })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  const jids = [...new Set(rows.flatMap((r) => (r.mentions ?? []) as string[]))];
  const names = jids.length
    ? await WhatsAppMessage.aggregate<{ _id: string; name: string }>([
        { $match: { workspaceId, senderJid: { $in: jids }, senderName: { $ne: "" } } },
        { $group: { _id: "$senderJid", name: { $last: "$senderName" } } },
      ])
    : [];
  const nameBy = new Map(names.map((n) => [n._id, n.name]));
  if (jids.length && b?.primeflowChatJid) for (const p of await primeflowPeople(workspaceId)) if (p.name) nameBy.set(p.jid, p.name);
  return rows.map((r) => ({
    kind: r.kind ?? "",
    why: r.why || defaultWhy(r.category as OutboxCategory, r.status as OutboxStatus),
    mentionNames: Object.fromEntries(
      ((r.mentions ?? []) as string[]).filter((j) => nameBy.has(j)).map((j) => [j.split("@")[0], nameBy.get(j) as string]),
    ),
    miaMessageIds: (r.miaMessageIds ?? []).map(String),
    cost: r.cost
      ? {
          maxEur: Number(r.cost.maxEur),
          what: r.cost.what ?? "",
          orders: (r.cost.orders ?? []).map(String),
          quote: r.cost.quote ?? "",
          saidAt: r.cost.saidAt ? r.cost.saidAt.toISOString() : "",
          messageId: r.cost.messageId ?? "",
          ...(r.cost.app ? { app: { at: r.cost.app.at ? r.cost.app.at.toISOString() : "", payment: r.cost.app.payment ?? "" } } : {}),
        }
      : null,
    id: String(r._id),
    destino: destinoOf(b, r.chatJid),
    textPt: r.textPt ?? "",
    text: r.text,
    category: r.category as OutboxCategory,
    status: r.status as OutboxStatus,
    requestedBy: r.requestedBy ?? "",
    reason: r.reason ?? "",
    approvedHow: r.approvedHow ?? "",
    approvalQuote: r.approvedHow === "conversa" ? (r.approvalQuote ?? "") : "",
    approvalSaidAt: r.approvedHow === "conversa" && r.approvalSaidAt ? r.approvalSaidAt.toISOString() : null,
    approvalMessageId: r.approvedHow === "conversa" ? (r.approvalMessageId ?? "") : "",
    impressao: outboxFingerprint(r),
    createdAt: r.createdAt.toISOString(),
    sentAt: r.sentAt ? r.sentAt.toISOString() : null,
    error: r.error ?? "",
  }));
}

/**
 * As palavras que autorizam um custo ou uma aprovação são da conta do proprietário: as outras veem só o valor autorizado.
 * Aplica-se no servidor, para não chegarem ao navegador.
 */
export function forViewer(rows: OutboxView[], role: string): OutboxView[] {
  if (role === "owner") return rows;
  return rows.map((r) => ({
    ...r,
    approvalQuote: "",
    approvalSaidAt: null,
    approvalMessageId: "",
    cost: r.cost && { ...r.cost, quote: "", saidAt: "", messageId: "" },
  }));
}

/** Para mensagens antigas, sem o motivo guardado. */
function defaultWhy(category: OutboxCategory, status: OutboxStatus): string {
  if (status !== "por_aprovar") return "";
  return category === "operacional" ? "" : `fala de ${categoryLabel(category)}`;
}
