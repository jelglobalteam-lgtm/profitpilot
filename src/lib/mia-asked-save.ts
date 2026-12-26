import "server-only";
import mongoose from "mongoose";
import { scanMiaCost } from "@/lib/cost-guard-core";
import { plainText } from "@/lib/cs-case-search";
import { markCaseAskedMia } from "@/lib/cs-mia-sent";
import { connectToDatabase } from "@/lib/db";
import { askedHash, canRestore, droppedFrom, newOrders, type GroupMessage } from "@/lib/mia-asked-core";
import { loadAsked, seenUntil, type AskedResult, type AskedRow } from "@/lib/mia-asked";
import { MIN_REASON, missingProof, PROOF_TODO, proofNeeds, tableProofError, tableProofNote, sameProduct, tableSubjects, type AskProof, type ProofKind } from "@/lib/mia-proof-core";
import { itemsOfOrder } from "@/lib/mia-review";
import { citedOrders, shopsIn } from "@/lib/mia-review-core";
import { internalNotes, withoutGreeting } from "@/lib/mia-message-format";
import { releaseJoined } from "@/lib/whatsapp-outbox";
import { cleanOutboxText, effectiveCategory, textHash } from "@/lib/whatsapp-outbox-core";
import { SHOP_BY_STORE } from "@/lib/mail/case-send";
import { CsCase } from "@/models/CsCase";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";
import { PrimeflowImageView } from "@/models/PrimeflowImageView";
import { WhatsAppOutbox, type WhatsAppOutboxDoc } from "@/models/WhatsAppOutbox";

/** Grava a revisão feita pelo Claude a um pedido à Mia: o que já se escreveu no grupo e o que mudou entretanto. */

type Wid = mongoose.Types.ObjectId;
type AskStatus = CsMiaMessageDoc["status"];
type QueueStatus = WhatsAppOutboxDoc["status"];
type Done = { ok: true; message: string } | { ok: false; error: string };

export const ASKED_RESULTS = ["por_perguntar", "ja_perguntado", "em_parte", "corrigido", "retirado"] as const;
export type AskedVerdict = {
  key: string;
  /** Impressão do texto que se comparou (askedHash). */
  fingerprint: string;
  result: string;
  /** Id da mensagem do grupo que já o pergunta ou, em "corrigido" e "retirado", da que o mudou, se houver. */
  groupId?: string;
  reason?: string;
  /** Só em "em_parte" (o que falta perguntar) e "corrigido" (o pedido como fica). */
  text?: string;
  textPt?: string;
  /** Pedido de tabela de medidas: os produtos cujas imagens da cotação se abriram, e o que mostram. */
  proofs?: { productId: number; seen: string }[];
  /** Falso alarme de uma troca ou do transportador: porquê. Uma tabela só se liberta com prova ou pelo proprietário, na app. */
  release?: string;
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
    const until = new Date(Math.min(seen, seenUntil(state)?.getTime() ?? seen));
    out.push({ key: v.key, result: item ? await saveOne(wid, item, v, until, [...state.group, ...state.mia], input.by.slice(0, 60)) : no("Já não está por enviar, ou o id está errado.") });
  }
  return out;
}

async function saveOne(wid: Wid, item: AskedRow, v: AskedVerdict, until: Date, group: GroupMessage[], by: string): Promise<Done> {
  if (askedHash(item) !== v.fingerprint) return no(CHANGED);
  const kept = item.check?.proof?.hash === v.fingerprint ? item.check.proof : null;
  const base = { until, at: new Date(), by, hash: v.fingerprint, proof: kept };
  if (v.result === "por_perguntar") {
    // Uma aprovada já passou pelo travão: aqui só se compara com o grupo.
    const p = item.status === "aprovada" ? { proof: kept } : await proofFor(wid, item, v, by);
    if ("error" in p) return no(p.error);
    const left = item.status === "aprovada" ? [] : missingProof(item, p.proof);
    if (left.length) return no(`Continua segurado. ${left.map((k) => PROOF_TODO[k]).join(" ")}`);
    base.proof = p.proof;
    const r = item.key.startsWith("f:")
      ? await WhatsAppOutbox.updateOne({ _id: item.id, workspaceId: wid, status: item.status as QueueStatus, text: item.text }, { $set: { asked: await withCheck(wid, item, base) } }, { timestamps: false })
      : await CsMiaMessage.updateOne({ _id: item.id, workspaceId: wid, status: item.status as AskStatus, deletedAt: null }, { $set: { asked: await withCheck(wid, item, base) } }, { timestamps: false });
    if (!r.matchedCount) return no(CHANGED);
    return yes(item.status === "aprovada" ? "Ainda não foi perguntado: sai na próxima leitura, se nada mais a segurar." : "Ainda não foi perguntado: pode seguir para aprovação.");
  }
  const reason = String(v.reason ?? "").trim().slice(0, 300);
  const msg = group.find((m) => m.id === v.groupId);
  if (v.result === "corrigido" || v.result === "retirado") {
    if (!reason) return no("Falta 'motivo': o que mudou, em português simples. É o que lê quem aprova.");
    if (v.groupId && !msg) return no("'mensagem' não é uma mensagem do grupo. Se foi o rastreio ou o caso que mudou, deixar vazio.");
    // O sim já foi dado: só se mexe se a app a segurou por alguma coisa nova.
    if (item.status === "aprovada" && !item.blocking.length) return no("Já está aprovada e nada mudou desde então: não se altera.");
    const asked: Asked = { ...base, reason, group: msg ? inGroup(msg) : null };
    if (v.result === "retirado") return item.key.startsWith("f:") ? queueClose(wid, item, asked, msg) : askClose(wid, item.id, item.status as AskStatus, asked, msg);
    return item.key.startsWith("f:") ? queuePart(wid, item, v, asked, msg, "corrigido") : askPart(wid, item, v, asked, "corrigido");
  }
  if (v.result !== "ja_perguntado" && v.result !== "em_parte") return no(`'resultado' tem de ser ${ASKED_RESULTS.join(", ")}.`);
  if (!msg) return no("Falta 'mensagem': o id da mensagem do grupo que já faz esta pergunta.");
  if (msg.kind === "mia" && v.result === "ja_perguntado") return no("Essa mensagem é da Mia: se ela já respondeu, usar 'retirado' (ou 'corrigido', com o que falta).");
  if (!reason) return no("Falta 'motivo': o que essa mensagem já pergunta, em português.");
  const asked = { ...base, reason, group: inGroup(msg) };
  if (v.result === "ja_perguntado") return item.key.startsWith("f:") ? queueAsked(wid, item, asked, msg) : askAsked(wid, item.id, item.status as AskStatus, asked, msg);
  return item.key.startsWith("f:") ? queuePart(wid, item, v, asked, msg, "em_parte") : askPart(wid, item, v, asked, "em_parte");
}

/** O que as provas e o motivo dados deixam passar, conferido pelo servidor: abriu-se mesmo tudo o que a cotação tem agora. */
async function proofFor(wid: Wid, item: Pick<AskedRow, "text" | "textPt" | "followUp" | "check">, v: AskedVerdict, by: string): Promise<{ proof: AskProof | null } | { error: string }> {
  const hash = askedHash(item);
  const old = item.check?.proof?.hash === hash ? item.check.proof : null;
  const need = proofNeeds(item).filter((k) => !old?.kinds.includes(k));
  const kinds: string[] = [...(old?.kinds ?? [])];
  const notes: string[] = old?.note ? [old.note] : [];
  if (need.includes("tabela") && v.proofs?.length) {
    const about = tableSubjects(item);
    const ids = [...new Set(v.proofs.map((p) => p.productId))];
    if (ids.length > MAX_PROOFS) return { error: `No máximo ${MAX_PROOFS} produtos de cada vez.` };
    const names: string[] = [];
    const { quoteImages } = await import("@/lib/primeflow");
    const now = new Date();
    const shops = shopsIn(item.text).map((s) => (SHOP_BY_STORE[s] ?? "").split(".")[0]).filter(Boolean);
    for (const id of ids) {
      const seen = v.proofs.find((p) => p.productId === id)!.seen.trim();
      if (seen.length < MIN_REASON) return { error: `Em 'provas', falta 'o_que_mostram' do produto ${id}: o que se vê nas imagens da cotação.` };
      let q: Awaited<ReturnType<typeof quoteImages>>;
      try {
        q = await quoteImages(id);
      } catch (e) {
        return { error: `Não foi possível confirmar a cotação na PrimeFlow (${e instanceof Error ? e.message : "erro"}). Tentar outra vez.` };
      }
      const opened = await PrimeflowImageView.find({ productId: id }).sort({ at: -1 }).limit(50).lean();
      const bad = tableProofError(q, opened.map((o) => ({ at: o.at, shown: o.shown ?? [] })), shops, now);
      if (bad) return { error: bad };
      names.push(q.name);
      notes.push(tableProofNote(q, seen.slice(0, 300)));
    }
    // Cada artigo de que se pede a tabela tem de ter prova, comparado pelo nome completo: há produtos com o mesmo nome próprio.
    const cited = [...citedOrders(about.text), ...citedOrders(item.text)];
    const used = new Set<string>();
    for (const order of about.orders) {
      const c = cited.find((x) => x.order === order);
      if (!c) return { error: `Falta dizer no texto de que loja é a encomenda #${order}: sem isso não se confirma o artigo. Gravar 'corrigido' com a loja.` };
      // «#1001, parte 1001-A» fala só da parte A.
      const parts = [...new Set([...about.text.matchAll(new RegExp(`(?<!\\d)${order}-([A-Z])\\b`, "g"))].map((m) => m[1]))];
      const items = await itemsOfOrder(wid, { ...c, parts }).catch(() => null);
      if (!items?.length) return { error: `Não foi possível ler a encomenda #${order} na PrimeFlow, para confirmar o artigo. Tentar outra vez.` };
      const missing = items.filter((i) => !names.some((n) => sameProduct(i, n)));
      if (missing.length) return { error: `Falta a prova de «${missing.join("», «")}», da encomenda #${order}. Se o pedido é só de um artigo, dizer a letra da parte (${order}-A).` };
      for (const n of names) if (items.some((i) => sameProduct(i, n))) used.add(n);
    }
    // As ligações sem encomenda precisam de provas próprias: a do artigo de uma encomenda não serve para outro produto.
    const spare = names.filter((n) => !used.has(n)).length;
    if (spare < about.links.length) return { error: `O pedido fala também de ${about.links.length} produtos por ligação: falta a prova de ${about.links.length - spare}.` };
    kinds.push("tabela");
  }
  const free = need.filter((k) => k !== "tabela");
  const why = (v.release ?? "").trim();
  if (free.length && why) {
    if (why.length < MIN_REASON) return { error: "Em 'libertar', dizer porque é um falso alarme: quem aprova lê-o na app." };
    kinds.push(...free);
    notes.push(`Falso alarme: ${why.slice(0, 300)}`);
  }
  return { proof: kinds.length ? { hash, kinds, note: notes.join("\n"), by, at: new Date() } : null };
}
const MAX_PROOFS = 5;

/** O proprietário deixa passar um pedido segurado pelo travão, com o motivo à vista. O resto continua a ter de ser comparado. */
export async function releaseProof(wid: Wid, key: string, reason: string, by: string): Promise<{ ok?: boolean; error?: string }> {
  const why = reason.trim();
  if (why.length < MIN_REASON) return { error: "Escreva porque pode seguir, em poucas palavras." };
  await connectToDatabase();
  const gone = { error: "O pedido mudou entretanto. Atualize a página." };
  const item = (await loadAsked(wid)).items.find((i) => i.key === key);
  if (!item) return gone;
  const kinds = missingProof(item, item.check?.proof);
  if (item.status === "aprovada" || !kinds.length) return gone;
  const hash = askedHash(item);
  const old = item.check?.proof?.hash === hash ? item.check.proof : null;
  const proof: AskProof = { hash, kinds: [...(old?.kinds ?? []), ...kinds], note: [old?.note, `Libertado por ${by}: ${why.slice(0, 300)}`].filter(Boolean).join("\n"), by: by.slice(0, 60), at: new Date() };
  const q = { _id: item.id, workspaceId: wid };
  // O texto entra no filtro: só se liberta o que se viu.
  if (key.startsWith("f:")) {
    const d = await WhatsAppOutbox.findOne({ ...q, status: item.status as QueueStatus, text: item.text }).select("asked textPt").lean();
    if (!d) return gone;
    const r = await WhatsAppOutbox.updateOne({ ...q, status: item.status as QueueStatus, text: item.text, textPt: d.textPt }, { $set: { asked: { ...d.asked, proof } } }, { timestamps: false });
    return r.modifiedCount ? { ok: true } : gone;
  }
  const d = await CsMiaMessage.findOne({ ...q, status: item.status as AskStatus, deletedAt: null }).select("asked updatedAt").lean<{ asked?: object | null; updatedAt?: Date } | null>();
  if (!d) return gone;
  const r = await CsMiaMessage.updateOne({ ...q, status: item.status as AskStatus, updatedAt: d.updatedAt ?? null }, { $set: { asked: { ...d.asked, proof } } }, { timestamps: false });
  return r.modifiedCount ? { ok: true } : gone;
}

type Check = { until: Date; at: Date; by: string; hash: string; proof: AskProof | null };
type InGroup = { msgId: string; at: Date; from: string; text: string };
type Asked = Check & { reason: string; group: InGroup | null };
const inGroup = (m: GroupMessage): InGroup => ({ msgId: m.msgId, at: m.at, from: m.from, text: m.text.slice(0, 2000) });

/** Um pedido corrigido, ou de que já se tirou uma parte, continua a poder ser reposto depois de uma conferência nova. */
async function withCheck(wid: Wid, item: AskedRow, c: Check) {
  const q = { _id: item.id, workspaceId: wid };
  const d = item.key.startsWith("f:") ? await WhatsAppOutbox.findOne(q).select("asked").lean() : await CsMiaMessage.findOne(q).select("asked").lean();
  return d?.asked?.result === "em_parte" || d?.asked?.result === "corrigido" ? { ...d.asked, ...c } : c;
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

type Answered = Snapshot & { reply?: string; replyReviewed?: boolean | null };
type Snapshot = { status: AskStatus; textEn?: string; textPt?: string; followUp?: string; sentCount?: number; updatedAt?: Date };
/** Em texto: as rotinas também gravam estes campos como listas, que depois não se conseguiam repor. */
const snapshot = (d: Snapshot) => ({ status: d.status, textEn: plainText(d.textEn), textPt: plainText(d.textPt), followUp: plainText(d.followUp), sentCount: d.sentCount ?? 0, ...(d.updatedAt ? { updatedAt: d.updatedAt } : {}) });

/** Deixou de fazer sentido: fecha-se sem seguir. Se foi a Mia que respondeu, a rotina ainda tem de ler a resposta para o caso. */
async function askClose(wid: Wid, id: string, status: AskStatus, asked: Asked, msg?: GroupMessage): Promise<Done> {
  const d = await CsMiaMessage.findOne({ _id: id, workspaceId: wid, status, deletedAt: null }).lean<Answered & { caseId?: Wid | null } | null>();
  if (!d) return no(CHANGED);
  const answered = msg?.kind === "mia";
  const reply = answered ? `${msg.at.toISOString().slice(0, 16).replace("T", " ")}: ${msg.text}` : `Retirado sem ser enviado: ${asked.reason}`;
  const r = await CsMiaMessage.updateOne(
    { _id: id, workspaceId: wid, status, updatedAt: d.updatedAt ?? null },
    { $set: { status: "respondida", reply: reply.slice(0, 2000), replyReviewed: !answered, asked: { ...asked, result: "retirado", before: withReply(d) } } },
  );
  if (!r.modifiedCount) return no(CHANGED);
  if (d.caseId) await CsCase.updateOne({ _id: d.caseId, workspaceId: wid }, { $push: { timeline: { at: new Date(), summary: `Pedido à Mia retirado antes de seguir: ${asked.reason}` } } }, { timestamps: false });
  return yes("Retirado, com o motivo à vista na app.");
}

async function queueClose(wid: Wid, item: AskedRow, asked: Asked, msg?: GroupMessage): Promise<Done> {
  const d = await WhatsAppOutbox.findOne({ _id: item.id, workspaceId: wid, status: item.status as QueueStatus, text: item.text }).lean();
  if (!d) return no(CHANGED);
  if (d.requestedBy === "emanuel") return splitJoint(wid, item, d);
  const r = await WhatsAppOutbox.updateOne(
    { _id: d._id, status: d.status, text: d.text },
    { $set: { ...UNAPPROVED, status: "cancelada", error: `Retirada antes de seguir: ${asked.reason}`, asked: { ...asked, result: "retirado", before: { status: d.status, textEn: d.text, textPt: d.textPt } } } },
  );
  if (!r.modifiedCount) return no(CHANGED);
  await closeLinked(wid, d.miaMessageIds ?? [], asked, msg);
  return yes("Retirada da fila, com o motivo à vista na app.");
}

async function closeLinked(wid: Wid, ids: Wid[], asked: Asked, msg?: GroupMessage) {
  const docs = await CsMiaMessage.find({ _id: { $in: ids }, workspaceId: wid, deletedAt: null, status: { $in: ["rascunho", "enviada"] } }).select("status").lean();
  for (const d of docs) await askClose(wid, String(d._id), d.status, asked, msg);
}

const UNAPPROVED = { approvedBy: null, approvedHow: "" as const, approvedAt: null, approvalSeal: "" };

/** A mensagem única volta a ser cada um dos seus pedidos, e conferem-se um a um. */
async function splitJoint(wid: Wid, item: AskedRow, d: { _id: Wid; status: QueueStatus; text: string }): Promise<Done> {
  const r = await WhatsAppOutbox.updateOne({ _id: d._id, status: d.status, text: d.text }, { $set: { status: "cancelada", error: "Desfeita: uma parte precisava de ser revista. Os pedidos voltaram à lista." } });
  if (!r.modifiedCount) return no(CHANGED);
  await releaseJoined(wid, item.id);
  return yes("Era a mensagem que juntava vários pedidos: foi desfeita. Ler outra vez whatsapp_mia_check_pending e gravar cada pedido.");
}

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

const withReply = (d: Answered) => ({ ...snapshot(d), reply: plainText(d.reply), replyReviewed: d.replyReviewed ?? null });

/** Textos do pedido como fica, com as mesmas regras de qualquer texto para a Mia. */
function remainder(item: AskedRow, v: AskedVerdict): { text: string; textPt: string } | { error: string } {
  const clean = cleanOutboxText(withoutGreeting(String(v.text ?? "")));
  const textPt = withoutGreeting(String(v.textPt ?? "")).trim().slice(0, 6000);
  if (!clean.ok || !textPt) return { error: "Em 'em_parte' e 'corrigido' são precisos 'texto' (inglês) e 'texto_pt', com o pedido como fica." };
  if (askedHash({ text: clean.text, textPt }) === askedHash(item)) return { error: "O texto é igual: se falta perguntar tudo, usar 'por_perguntar'." };
  const extra = newOrders(item.text, clean.text);
  if (extra.length) return { error: `O que falta não pode trazer encomendas novas (${extra.map((n) => `#${n}`).join(", ")}): isso é um pedido à parte.` };
  if (internalNotes(clean.text).length || internalNotes(textPt).length) return { error: "O texto leva notas internas, que não podem ir para a Mia." };
  if (scanMiaCost(clean.text, textPt).accepts.length) return { error: "O texto aceita um custo: tem de ser pedido à parte, com a autorização do Emanuel." };
  return { text: clean.text, textPt };
}

const heldNote = (left: ProofKind[]) => (left.length ? ` Mas continua segurado, e não se pode aprovar. ${left.map((k) => PROOF_TODO[k]).join(" ")}` : "");

type Rewrite = Extract<AskedResult, "em_parte" | "corrigido">;

async function askPart(wid: Wid, item: AskedRow, v: AskedVerdict, asked: Asked, result: Rewrite): Promise<Done> {
  const rest = remainder(item, v);
  if ("error" in rest) return no(rest.error);
  // O texto novo pode ainda precisar de prova: sem ela fica gravado, mas segurado.
  const p = await proofFor(wid, { ...rest, followUp: item.reminder, check: item.check }, v, asked.by);
  if ("error" in p) return no(p.error);
  const still = missingProof({ ...rest, followUp: item.reminder }, p.proof);
  const d = await CsMiaMessage.findOne({ _id: item.id, workspaceId: wid, status: item.status as AskStatus, deletedAt: null }).lean<Snapshot | null>();
  if (!d) return no(CHANGED);
  const r = await CsMiaMessage.updateOne(
    { _id: item.id, workspaceId: wid, status: item.status as AskStatus, updatedAt: d.updatedAt ?? null },
    { $set: { ...(item.reminder ? { followUp: rest.text } : { textEn: rest.text }), textPt: rest.textPt, asked: { ...asked, hash: askedHash(rest), proof: p.proof, result, before: snapshot(d) } } },
    { timestamps: false },
  );
  return r.modifiedCount ? yes((result === "corrigido" ? "Corrigido, com o motivo à vista na app." : "Ficou só o que falta perguntar.") + heldNote(still)) : no(CHANGED);
}

async function queuePart(wid: Wid, item: AskedRow, v: AskedVerdict, asked: Asked, msg: GroupMessage | undefined, result: Rewrite): Promise<Done> {
  const d = await WhatsAppOutbox.findOne({ _id: item.id, workspaceId: wid, status: item.status as QueueStatus, text: item.text }).lean();
  if (!d) return no(CHANGED);
  const now = { _id: d._id, status: d.status, text: d.text };
  if (d.requestedBy === "emanuel") return splitJoint(wid, item, d);
  if (d.cost) return no("Esta mensagem tem um custo autorizado: retirá-la com whatsapp_outbox_withdraw e pedir outra só com o que falta.");
  const rest = remainder(item, v);
  if ("error" in rest) return no(rest.error);
  // O texto novo pode ainda precisar de prova: sem ela fica gravado, mas segurado.
  const p = await proofFor(wid, { ...rest, followUp: item.reminder, check: item.check }, v, asked.by);
  if ("error" in p) return no(p.error);
  const still = missingProof({ ...rest, followUp: item.reminder }, p.proof);
  const r = await WhatsAppOutbox.updateOne(now, {
    $set: {
      text: rest.text,
      textPt: rest.textPt,
      hash: textHash(rest.text),
      category: effectiveCategory(rest.text, d.category),
      // O texto mudou: o sim que tinha era para outro.
      status: "por_aprovar",
      ...UNAPPROVED, error: "",
      asked: { ...asked, hash: askedHash(rest), proof: p.proof, result, before: { status: d.status, textEn: d.text, textPt: d.textPt } },
    },
  });
  if (!r.modifiedCount) return no(CHANGED);
  const linked = await CsMiaMessage.find({ _id: { $in: d.miaMessageIds ?? [] }, workspaceId: wid }).select("textEn").lean();
  const gone = droppedFrom(rest.text, linked.map((l) => ({ id: String(l._id), text: l.textEn ?? "" })));
  if (result === "corrigido" || !msg) {
    await closeLinked(wid, gone.map(oid), asked, msg);
    return yes("Corrigida na fila, por aprovar, com o motivo à vista na app." + heldNote(still));
  }
  await markLinked(wid, gone.map(oid), asked, msg);
  return yes("Ficou na fila só o que falta perguntar, por aprovar." + heldNote(still));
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
    { $set: { ...text, hash: textHash(text.text), status: "por_aprovar", sentAt: null, waMsgId: "", approvalSeal: "", error: "", asked: { ...d.asked, result: "reposto", at: new Date(), by, hash: askedHash(text) } } },
  );
  if (!r.modifiedCount) return late;
  for (const m of d.miaMessageIds ?? []) await restoreAsk(wid, String(m), by, { at: d.asked?.at ?? null, msgId: d.asked?.group?.msgId ?? "" });
  return { ok: true };
}

/** via: só se saiu na mesma altura que a mensagem da fila que o levava. */
async function restoreAsk(wid: Wid, id: string, by: string, via?: { at: Date | null; msgId: string }): Promise<boolean> {
  const d = await CsMiaMessage.findOne({ _id: id, workspaceId: wid, deletedAt: null }).lean();
  const a = d?.asked;
  const before = a?.before as Snapshot | null | undefined;
  if (!d || !a || !before || !canRestore(`m:${id}`, a.result, d.status, before.status) || (via && (a.group?.msgId ?? "") !== via.msgId) || (via && !via.msgId && a.at?.getTime() !== via.at?.getTime())) return false;
  const reminder = before.status === "enviada";
  const hash = askedHash({ text: reminder ? before.followUp?.trim() || (before.textEn ?? "") : (before.textEn ?? ""), textPt: before.textPt ?? "" });
  const r = await CsMiaMessage.updateOne(
    { _id: id, workspaceId: wid, status: d.status, "asked.at": a.at },
    { $set: { ...before, asked: { ...a, result: "reposto", at: new Date(), by, hash } } },
    { timestamps: false },
  );
  if (!r.modifiedCount) return false;
  if (d.caseId && a.result !== "em_parte" && a.result !== "corrigido")
    await CsCase.updateOne({ _id: d.caseId, workspaceId: wid }, { $push: { timeline: { at: new Date(), summary: "O pedido à Mia voltou à lista por enviar." } } }, { timestamps: false });
  return true;
}
