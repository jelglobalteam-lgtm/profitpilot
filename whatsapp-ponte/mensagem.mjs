/**
 * Converte uma mensagem do WhatsApp (formato Baileys) numa linha simples para a app.
 * Função pura: não usa a rede nem a biblioteca do WhatsApp, para se poder testar.
 */

/** Tipos de mensagem que não são conversa (chaves, reações, avisos do sistema). */
const IGNORAR = new Set([
  "protocolMessage",
  "senderKeyDistributionMessage",
  "reactionMessage",
  "pollUpdateMessage",
  "keepInChatMessage",
  "encReactionMessage",
  "messageContextInfo",
  "pinInChatMessage",
]);

/** Invólucros que só embrulham a mensagem verdadeira. */
const INVOLUCROS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "documentWithCaptionMessage",
  "editedMessage",
];

function desembrulhar(content) {
  let m = content;
  for (let i = 0; i < 5 && m; i++) {
    const k = INVOLUCROS.find((w) => m[w]?.message);
    if (!k) break;
    m = m[k].message;
  }
  return m ?? null;
}

const TIPOS = {
  conversation: "texto",
  extendedTextMessage: "texto",
  imageMessage: "imagem",
  videoMessage: "video",
  audioMessage: "audio",
  documentMessage: "documento",
  stickerMessage: "autocolante",
  contactMessage: "contacto",
  locationMessage: "localizacao",
  pollCreationMessage: "sondagem",
  pollCreationMessageV3: "sondagem",
};

function numero(ts) {
  if (ts == null) return null;
  if (typeof ts === "number") return ts;
  if (typeof ts === "object" && typeof ts.toNumber === "function") return ts.toNumber();
  const n = Number(String(ts));
  return Number.isFinite(n) ? n : null;
}

const corta = (s, max) => (typeof s === "string" ? s.slice(0, max) : "");

/**
 * @param {any} m mensagem Baileys (WAMessage)
 * @returns {null | {chatJid:string,msgId:string,isGroup:boolean,fromMe:boolean,senderJid:string,senderName:string,at:string,kind:string,text:string,fileName:string,mimetype:string}}
 */
export function linhaDaMensagem(m) {
  const key = m?.key;
  const chatJid = key?.remoteJid;
  if (!chatJid || !key.id) return null;
  if (chatJid === "status@broadcast" || chatJid.endsWith("@broadcast") || chatJid.endsWith("@newsletter")) return null;
  const content = desembrulhar(m.message);
  if (!content) return null;
  const tipo = Object.keys(content).find((k) => !IGNORAR.has(k) && content[k] != null);
  if (!tipo) return null;
  const c = content[tipo];
  const text =
    tipo === "conversation"
      ? c
      : c?.text ?? c?.caption ?? (tipo === "pollCreationMessage" || tipo === "pollCreationMessageV3" ? c?.name : "") ?? "";
  const ts = numero(m.messageTimestamp);
  const isGroup = chatJid.endsWith("@g.us");
  const senderJid = key.fromMe
    ? "eu"
    : isGroup
      ? key.participantAlt || key.participant || m.participant || ""
      : key.remoteJidAlt || chatJid;
  return {
    chatJid,
    msgId: String(key.id),
    isGroup,
    fromMe: Boolean(key.fromMe),
    senderJid: corta(senderJid, 200),
    senderName: corta(m.pushName ?? "", 200),
    at: new Date(ts ? ts * 1000 : Date.now()).toISOString(),
    kind: TIPOS[tipo] ?? "outro",
    text: corta(typeof text === "string" ? text : "", 20000),
    fileName: corta(c?.fileName ?? "", 300),
    mimetype: corta(c?.mimetype ?? "", 100),
    fileLength: tipo === "documentMessage" ? numero(c?.fileLength) ?? 0 : 0,
  };
}

/** Documentos que a ponte descarrega para a app ler o texto (faturas, listas). Fotos e vídeos não. */
export const DOC_MAX_BYTES = 3_000_000;
/** Um zip (ex.: conversa exportada com multimédia) pode ser maior: a ponte abre-o e envia só as partes úteis. */
export const ZIP_MAX_BYTES = 150_000_000;
const DOC_EXT = /\.(pdf|zip|txt|csv|xlsx|xls)$/i;
const PARTE_EXT = /\.(pdf|txt|csv|xlsx|xls)$/i;
const DOC_MIME = /^(application\/(pdf|zip|x-zip-compressed|vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel)|text\/(plain|csv))/i;
const eZip = (l) => /\.zip$/i.test(l.fileName) || /zip/i.test(l.mimetype);

/** @param {ReturnType<typeof linhaDaMensagem>} l */
export function documentoAceite(l) {
  if (!l || l.kind !== "documento" || !l.fileLength) return false;
  if (!(DOC_EXT.test(l.fileName) || DOC_MIME.test(l.mimetype))) return false;
  return l.fileLength <= (eZip(l) ? ZIP_MAX_BYTES : DOC_MAX_BYTES);
}

/**
 * Partes de um zip que interessam (PDF, txt, csv, folhas), cada uma até 3 MB, no máximo 300.
 * @param {Record<string, Uint8Array>} entradas resultado de unzipSync
 */
export function partesDoZip(entradas) {
  return Object.entries(entradas)
    .filter(([nome, dados]) => !nome.endsWith("/") && !nome.startsWith("__MACOSX") && PARTE_EXT.test(nome) && dados.length > 0 && dados.length <= DOC_MAX_BYTES)
    .slice(0, 300)
    .map(([nome, dados]) => ({ nome: nome.slice(0, 300), dados }));
}

/** Tira dos textos de erro números, endereços do WhatsApp e códigos (os registos do GitHub são públicos). */
export const limpo = (t) =>
  String(t ?? "")
    .replace(/[0-9A-Za-z._-]*@[a-z.]+/g, "[id]")
    .replace(/\+?\d[\d\s-]{5,}\d/g, "[n]")
    .replace(/\b[A-Z0-9]{4}-?[A-Z0-9]{4}\b/g, "[código]")
    .slice(0, 300);
