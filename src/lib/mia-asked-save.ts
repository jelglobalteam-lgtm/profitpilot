import "server-only";
import mongoose from "mongoose";
import { scanMiaCost } from "@/lib/cost-guard-core";
import { plainText } from "@/lib/cs-case-search";
import { markCaseAskedMia } from "@/lib/cs-mia-sent";
import { connectToDatabase } from "@/lib/db";
import { askedHash, canRestore, droppedFrom, newOrders, type GroupMessage } from "@/lib/mia-asked-core";
import { loadAsked, type AskedRow } from "@/lib/mia-asked";
import { internalNotes, withoutGreeting } from "@/lib/mia-message-format";
import { releaseJoined } from "@/lib/whatsapp-outbox";
import { cleanOutboxText, effectiveCategory, textHash } from "@/lib/whatsapp-outbox-core";
import { CsCase } from "@/models/CsCase";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";
import { WhatsAppOutbox, type WhatsAppOutboxDoc } from "@/models/WhatsAppOutbox";

/** Grava a comparação feita pelo Claude entre um pedido à Mia e o que já se escreveu à mão no grupo. */

type Wid = mongoose.Types.ObjectId;
type AskStatus = CsMiaMessageDoc["status"];
type QueueStatus = WhatsAppOutboxDoc["status"];
type Done = { ok: true; message: string } | { ok: false; error: string };

export const ASKED_RESULTS = ["por_perguntar", "ja_perguntado", "em_parte"] as const;
export type AskedVerdict = {
  key: string;
  /** Impressão do texto que se comparou (askedHash). */
  fingerprint: string;
  result: string;
  /** Id da mensagem do grupo que já o pergunta. */
  groupId?: string;
  reason?: string;
  /** Só em "em_parte": o que falta perguntar. */
  text?: string;
  textPt?: string;
};

const no = (error: string): Done => ({ ok: false, error });
const yes = (message: string): Done => ({ ok: true, message });
const CHANGED = "O pedido mudou entretanto: ler outra vez whatsapp_mia_check_pending.";
const oid = (id: string) => new mongoose.Types.ObjectId(id);

/** seenUntil: o "visto_ate" devolvido com a lista. Nunca vale para mensagens que a app ainda não tinha. */
export async function saveAsked(wid: Wid, input: { items: AskedVerdict[]; seenUntil: string; by: string }): Promise<{ key: string; result: Done }[] | { error: string }> {
  const seen = Date.parse(input.seenUntil);
  if (Number.isNaN(seen)) return { error: "'visto_ate' inválido: usar o que whatsapp_mia_check_pending devolveu." };
  await connectToDatabase();
  const out: { key: string; result: Done }[] = [];
  for (const v of input.items) {
    // Lê-se de novo para cada um: o anterior pode ter mudado a fila.
    const state = await loadAsked(wid);
    const item = state.items.find((i) => i.key === v.key);
    const until = new Date(Math.min(seen, state.group.at(-1)?.at.getTime() ?? seen));
    out.push({ key: v.key, result: item ? await saveOne(wid, item, v, until, state.group, input.by.slice(0, 60)) : no("Já não está por enviar, ou o id está errado.") });
  }
  return out;
}

async function saveOne(wid: Wid, item: AskedRow, v: AskedVerdict, until: Date, group: GroupMessage[], by: string): Promise<Done> {
  if (askedHash(item) !== v.fingerprint) return no(CHANGED);
  const base = { until, at: new Date(), by, hash: v.fingerprint };
  if (v.result === "por_perguntar") {
    const r = item.key.startsWith("f:")
      ? await WhatsAppOutbox.updateOne({ _id: item.id, workspaceId: wid, status: item.status as QueueStatus, text: item.text }, { $set: { asked: await withCheck(wid, item, base) } }, { timestamps: false })
      : await CsMiaMessage.updateOne({ _id: item.id, workspaceId: wid, status: item.status as AskStatus, deletedAt: null }, { $set: { asked: await withCheck(wid, item, base) } }, { timestamps: false });
    if (!r.matchedCount) return no(CHANGED);
    return yes(item.status === "aprovada" ? "Ainda não foi perguntado: sai na próxima leitura, se nada mais a segurar." : "Ainda não foi perguntado: pode seguir para aprovação.");
  }
  if (v.result !== "ja_perguntado" && v.result !== "em_parte") return no(`'resultado' tem de ser ${ASKED_RESULTS.join(", ")}.`);
  const reason = String(v.reason ?? "").trim().slice(0, 300);
  const msg = group.find((m) => m.id === v.groupId);
  if (!msg) return no("Falta 'mensagem': o id da mensagem do grupo que já faz esta pergunta.");
  if (!reason) return no("Falta 'motivo': o que essa mensagem já pergunta, em português.");
  const asked = { ...base, reason, group: { msgId: msg.msgId, at: msg.at, from: msg.from, text: msg.text.slice(0, 2000) } };
  if (v.result === "ja_perguntado") return item.key.startsWith("f:") ? queueAsked(wid, item, asked, msg) : askAsked(wid, item.id, item.status as AskStatus, asked, msg);
  return item.key.startsWith("f:") ? queuePart(wid, item, v, asked, msg) : askPart(wid, item, v, asked);
}

type Check = { until: Date; at: Date; by: string; hash: string };
type Asked = Check & { reason: string; group: { msgId: string; at: Date; from: string; text: string } };

/** Um pedido de que já se tirou uma parte continua a poder ser reposto depois de uma conferência nova. */
async function withCheck(wid: Wid, item: AskedRow, c: Check) {
  const q = { _id: item.id, workspaceId: wid };
  const d = item.key.startsWith("f:") ? await WhatsAppOutbox.findOne(q).select("asked").lean() : await CsMiaMessage.findOne(q).select("asked").lean();
  return d?.asked?.result === "em_parte" ? { ...d.asked, ...c } : c;
}

/** O pedido fica como enviado à hora da mensagem do grupo, tal como num envio normal: conta o envio e muda o caso. */
async function askAsked(wid: Wid, id: string, status: AskStatus, asked: Asked, msg: GroupMessage): Promise<Done> {
  const d = await CsMiaMessage.findOne({ _id: id, workspaceId: wid, status, deletedAt: null }).lean<Snapshot & { caseId?: Wid | null } | null>();
  if (!d) return no(CHANGED);
  const updatedAt = new Date(Math.max(msg.at.getTime(), status === "enviada" ? (d.updatedAt?.getTime() ?? 0) : 0));
  const r = await CsMiaMessage.updateOne(
    { _id: id, workspaceId: wid, status, updatedAt: d.updatedAt ?? null },
    { $set: { status: "enviada", updatedAt, asked: { ...asked, result: "ja_perguntado", before: snapshot(d) } }, $inc: { sentCount: 1 } },
    { timestamps: false },
  );
  if (!r.modifiedCount) return no(CHANGED);
  if (d.caseId) await markCaseAskedMia(wid, d.caseId, msg.at, `(já perguntado no grupo por ${msg.from})`);
  return yes("Retirado: já foi perguntado no grupo. Fica à espera da resposta da Mia.");
}

type Snapshot = { status: AskStatus; textEn?: string; textPt?: string; followUp?: string; sentCount?: number; updatedAt?: Date };
/** Em texto: as rotinas também gravam estes campos como listas, que depois não se conseguiam repor. */
const snapshot = (d: Snapshot) => ({ status: d.status, textEn: plainText(d.textEn), textPt: plainText(d.textPt), followUp: plainText(d.followUp), sentCount: d.sentCount ?? 0, ...(d.updatedAt ? { updatedAt: d.updatedAt } : {}) });

async function markLinked(wid: Wid, ids: Wid[], asked: Asked, msg: GroupMessage) {
  const docs = await CsMiaMessage.find({ _id: { $in: ids }, workspaceId: wid, deletedAt: null, status: { $in: ["rascunho", "enviada"] } }).select("status").lean();
  for (const d of docs) await askAsked(wid, String(d._id), d.status, asked, msg);
}

/** A mensagem da fila fica como enviada, para o controlo das respostas e a conferência de faturas a seguirem como as outras. */
async function queueAsked(wid: Wid, item: AskedRow, asked: Asked, msg: GroupMessage): Promise<Done> {
  const d = await WhatsAppOutbox.findOneAndUpdate(
    { _id: item.id, workspaceId: wid, status: item.status as QueueStatus, text: item.text },
    {
      $set: {
        status: "enviada", sentAt: msg.at, waMsgId: msg.msgId, error: "", approvedBy: null, approvedHow: "", approvedAt: null, approvalSeal: "",
        asked: { ...asked, result: "ja_perguntado", before: { status: item.status, textEn: item.text, textPt: item.textPt } },
      },
    },
  ).lean();
  if (!d) return no(CHANGED);
  await markLinked(wid, d.miaMessageIds ?? [], asked, msg);
  return yes("Retirada da fila: já foi perguntado no grupo. Fica à espera da resposta da Mia.");
}

/** Textos do que falta perguntar, com as mesmas regras de qualquer texto para a Mia. */
function remainder(item: AskedRow, v: AskedVerdict): { text: string; textPt: string } | { error: string } {
  const clean = cleanOutboxText(withoutGreeting(String(v.text ?? "")));
  const textPt = withoutGreeting(String(v.textPt ?? "")).trim().slice(0, 6000);
  if (!clean.ok || !textPt) return { error: "Em 'em_parte' são precisos 'texto' (inglês) e 'texto_pt' só com o que falta perguntar." };
  if (askedHash({ text: clean.text, textPt }) === askedHash(item)) return { error: "O texto é igual: se falta perguntar tudo, usar 'por_perguntar'." };
  const extra = newOrders(item.text, clean.text);
  if (extra.length) return { error: `O que falta não pode trazer encomendas novas (${extra.map((n) => `#${n}`).join(", ")}): isso é um pedido à parte.` };
  if (internalNotes(clean.text).length || internalNotes(textPt).length) return { error: "O texto leva notas internas, que não podem ir para a Mia." };
  if (scanMiaCost(clean.text, textPt).accepts.length) return { error: "O texto aceita um custo: tem de ser pedido à parte, com a autorização do Emanuel." };
  return { text: clean.text, textPt };
}

async function askPart(wid: Wid, item: AskedRow, v: AskedVerdict, asked: Asked): Promise<Done> {
  const rest = remainder(item, v);
  if ("error" in rest) return no(rest.error);
  const d = await CsMiaMessage.findOne({ _id: item.id, workspaceId: wid, status: item.status as AskStatus, deletedAt: null }).lean<Snapshot | null>();
  if (!d) return no(CHANGED);
  const r = await CsMiaMessage.updateOne(
    { _id: item.id, workspaceId: wid, status: item.status as AskStatus, updatedAt: d.updatedAt ?? null },
    { $set: { ...(item.reminder ? { followUp: rest.text } : { textEn: rest.text }), textPt: rest.textPt, asked: { ...asked, hash: askedHash(rest), result: "em_parte", before: snapshot(d) } } },
    { timestamps: false },
  );
  return r.modifiedCount ? yes("Ficou só o que falta perguntar.") : no(CHANGED);
}

async function queuePart(wid: Wid, item: AskedRow, v: AskedVerdict, asked: Asked, msg: GroupMessage): Promise<Done> {
  const d = await WhatsAppOutbox.findOne({ _id: item.id, workspaceId: wid, status: item.status as QueueStatus, text: item.text }).lean();
  if (!d) return no(CHANGED);
  const now = { _id: d._id, status: d.status, text: d.text };
  if (d.requestedBy === "emanuel") {
    // A mensagem única volta a ser cada um dos seus pedidos, e comparam-se um a um.
    const r = await WhatsAppOutbox.updateOne(now, { $set: { status: "cancelada", error: "Desfeita: uma parte já tinha sido perguntada no grupo. Os pedidos voltaram à lista." } });
    if (!r.modifiedCount) return no(CHANGED);
    await releaseJoined(wid, item.id);
    return yes("Era a mensagem que juntava vários pedidos: foi desfeita. Ler outra vez whatsapp_mia_check_pending e gravar cada pedido.");
  }
  if (d.cost) return no("Esta mensagem tem um custo autorizado: retirá-la com whatsapp_outbox_withdraw e pedir outra só com o que falta.");
  const rest = remainder(item, v);
  if ("error" in rest) return no(rest.error);
  const r = await WhatsAppOutbox.updateOne(now, {
    $set: {
      text: rest.text,
      textPt: rest.textPt,
      hash: textHash(rest.text),
      category: effectiveCategory(rest.text, d.category),
      // O texto mudou: o sim que tinha era para outro.
      status: "por_aprovar",
      approvedBy: null, approvedHow: "", approvedAt: null, approvalSeal: "", error: "",
      asked: { ...asked, hash: askedHash(rest), result: "em_parte", before: { status: d.status, textEn: d.text, textPt: d.textPt } },
    },
  });
  if (!r.modifiedCount) return no(CHANGED);
  const linked = await CsMiaMessage.find({ _id: { $in: d.miaMessageIds ?? [] }, workspaceId: wid }).select("textEn").lean();
  const gone = droppedFrom(rest.text, linked.map((l) => ({ id: String(l._id), text: l.textEn ?? "" })));
  await markLinked(wid, gone.map(oid), asked, msg);
  return yes("Ficou na fila só o que falta perguntar, por aprovar.");
}

/** Repõe um pedido retirado. A mensagem do grupo já foi vista: não o volta a segurar. */
export async function restoreAsked(wid: Wid, key: string, by: string): Promise<{ ok?: boolean; error?: string }> {
  const id = key.slice(2);
  if (!/^[mf]:[0-9a-f]{24}$/.test(key)) return { error: "Pedido inválido." };
  await connectToDatabase();
  const late = { error: "Já não se pode repor: a Mia respondeu ou o pedido já seguiu." };
  if (key.startsWith("m:")) return (await restoreAsk(wid, id, by)) ? { ok: true } : late;

  const d = await WhatsAppOutbox.findOne({ _id: id, workspaceId: wid }).select("status asked miaMessageIds").lean();
  const before = d?.asked?.before as { status?: string; textEn?: string; textPt?: string } | null | undefined;
  if (!d || !before?.textEn || !canRestore(key, d.asked?.result, d.status, before.status)) return late;
  const text = { text: before.textEn, textPt: before.textPt ?? "" };
  const r = await WhatsAppOutbox.updateOne(
    { _id: id, workspaceId: wid, status: d.status, "asked.at": d.asked?.at },
    // Volta sempre por aprovar, mesmo que já tivesse o sim.
    { $set: { ...text, hash: textHash(text.text), status: "por_aprovar", sentAt: null, waMsgId: "", approvalSeal: "", asked: { ...d.asked, result: "reposto", at: new Date(), by, hash: askedHash(text) } } },
  );
  if (!r.modifiedCount) return late;
  for (const m of d.miaMessageIds ?? []) await restoreAsk(wid, String(m), by, d.asked?.group?.msgId ?? "");
  return { ok: true };
}

/** via: só se foi retirado por causa desta mensagem do grupo (os que vieram com uma mensagem da fila). */
async function restoreAsk(wid: Wid, id: string, by: string, via?: string): Promise<boolean> {
  const d = await CsMiaMessage.findOne({ _id: id, workspaceId: wid, deletedAt: null }).lean();
  const a = d?.asked;
  const before = a?.before as Snapshot | null | undefined;
  if (!d || !a || !before || !canRestore(`m:${id}`, a.result, d.status, before.status) || (via !== undefined && a.group?.msgId !== via)) return false;
  const reminder = before.status === "enviada";
  const hash = askedHash({ text: reminder ? before.followUp?.trim() || (before.textEn ?? "") : (before.textEn ?? ""), textPt: before.textPt ?? "" });
  const r = await CsMiaMessage.updateOne(
    { _id: id, workspaceId: wid, status: d.status, "asked.at": a.at },
    { $set: { ...before, asked: { ...a, result: "reposto", at: new Date(), by, hash } } },
    { timestamps: false },
  );
  if (!r.modifiedCount) return false;
  if (d.caseId && a.result === "ja_perguntado")
    await CsCase.updateOne({ _id: d.caseId, workspaceId: wid }, { $push: { timeline: { at: new Date(), summary: "O pedido à Mia voltou à lista por enviar: não era o que se perguntou no grupo." } } });
  return true;
}
