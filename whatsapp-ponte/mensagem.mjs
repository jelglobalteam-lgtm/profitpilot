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
  // Long já convertido em JSON (ex.: referência guardada na app): { low, high, unsigned }.
  if (typeof ts === "object" && typeof ts.low === "number") return (ts.high ?? 0) * 2 ** 32 + (ts.low >>> 0);
  const n = Number(String(ts));
  return Number.isFinite(n) ? n : null;
}

const corta = (s, max) => (typeof s === "string" ? s.slice(0, max) : "");

const semDispositivo = (jid) => String(jid ?? "").replace(/:\d+@/, "@");

/** Menciona o nosso número ou cita uma mensagem nossa? `eu` são os nossos endereços (número e lid). */
function dirigidaA(eu, contexto) {
  const nossos = new Set(eu.filter(Boolean).map(semDispositivo));
  if (!nossos.size || !contexto) return false;
  if (contexto.stanzaId && nossos.has(semDispositivo(contexto.participant))) return true;
  return (contexto.mentionedJid ?? []).some((j) => nossos.has(semDispositivo(j)));
}

/** Mensagem que apaga outra para todos: devolve a que foi apagada pelo próprio autor. */
export function mensagemApagada(m) {
  const p = m?.message?.protocolMessage;
  // 0 = REVOKE (o valor por defeito pode vir omisso quando há key).
  if (!p?.key?.id || (p.type ?? 0) !== 0 || !m.key?.remoteJid) return null;
  return { chatJid: m.key.remoteJid, msgId: String(p.key.id) };
}

/**
 * @param {any} m mensagem Baileys (WAMessage)
 * @param {string[]} eu os nossos endereços, para saber se a mensagem nos é dirigida
 * @returns {null | {chatJid:string,msgId:string,isGroup:boolean,fromMe:boolean,senderJid:string,senderName:string,at:string,kind:string,text:string,fileName:string,mimetype:string}}
 */
export function linhaDaMensagem(m, eu = []) {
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
  const aoChefe = !key.fromMe && dirigidaA(eu, c?.contextInfo);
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
    fileLength: tipo === "documentMessage" || tipo === "imageMessage" ? numero(c?.fileLength) ?? 0 : 0,
    ...(aoChefe ? { aoChefe } : {}),
    ...(isGroup && !key.fromMe && (key.participant || m.participant) ? { participante: corta(key.participant || m.participant, 200) } : {}),
  };
}

/** Participantes de um grupo: o endereço com que se mencionam (número ou lid, conforme o grupo) e o número, quando se sabe. */
export function membrosDoGrupo(participantes) {
  return (participantes ?? [])
    .filter((p) => p?.id)
    .slice(0, 1100)
    .map((p) => {
      const pn = [p.phoneNumber, p.id].find((j) => String(j ?? "").endsWith("@s.whatsapp.net")) ?? "";
      return { jid: corta(semDispositivo(p.id), 200), telefone: pn.replace(/[:@].*$/, "").slice(0, 30) };
    });
}

/** Documentos que a ponte descarrega para a app ler o texto (faturas, listas). Vídeos e áudios não. */
export const DOC_MAX_BYTES = 3_000_000;
/** Imagens (prints, comprovativos, fotografias de faturas): lidas por OCR no runner, só o texto vai para a app. */
export const IMG_MAX_BYTES = 15_000_000;
/** Um zip (ex.: conversa exportada com multimédia) pode ser grande: a ponte abre-o e lê só as partes úteis. */
export const ZIP_MAX_BYTES = 1_500_000_000;
/** Máximo de partes de um zip entregues à app. */
export const PARTES_MAX = 1000;
const DOC_EXT = /\.(pdf|zip|txt|csv|xlsx|xls)$/i;
const TEXTO_EXT = /\.(pdf|txt|csv|xlsx|xls)$/i;
const IMG_EXT = /\.(jpe?g|png)$/i;
const DOC_MIME = /^(application\/(pdf|zip|x-zip-compressed|vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel)|text\/(plain|csv))/i;
const IMG_MIME = /^image\/(jpeg|png)/i;
const eZip = (l) => /\.zip$/i.test(l.fileName) || /zip/i.test(l.mimetype);

/** Imagem a ler por OCR: fotografia enviada como imagem ou ficheiro jpg/png enviado como documento. */
export function eImagem(l) {
  if (!l) return false;
  if (l.kind === "imagem") return true;
  return l.kind === "documento" && (IMG_EXT.test(l.fileName) || IMG_MIME.test(l.mimetype));
}

/** @param {ReturnType<typeof linhaDaMensagem>} l */
export function documentoAceite(l) {
  if (!l || !l.fileLength) return false;
  if (eImagem(l)) return l.fileLength <= IMG_MAX_BYTES;
  if (l.kind !== "documento") return false;
  if (!(DOC_EXT.test(l.fileName) || DOC_MIME.test(l.mimetype))) return false;
  return l.fileLength <= (eZip(l) ? ZIP_MAX_BYTES : DOC_MAX_BYTES);
}

/** Nome da parte onde fica o texto lido por OCR (a app guarda-a como texto simples). */
export const parteOcr = (nome) => `${nome || "imagem"}.ocr.txt`;

/**
 * Partes de um zip que interessam: PDF, txt, csv e folhas até 3 MB (tipo "texto") e
 * imagens jpg/png até 15 MB (tipo "imagem", para OCR). Os autocolantes (.webp), vídeos e
 * áudios ficam de fora.
 * @param {Record<string, Uint8Array>} entradas resultado de unzipSync
 */
export function partesDoZip(entradas) {
  const out = [];
  for (const [nome, dados] of Object.entries(entradas)) {
    if (nome.endsWith("/") || nome.startsWith("__MACOSX") || !dados.length) continue;
    if (TEXTO_EXT.test(nome) && dados.length <= DOC_MAX_BYTES) out.push({ nome: nome.slice(0, 280), dados, tipo: "texto" });
    else if (IMG_EXT.test(nome) && dados.length <= IMG_MAX_BYTES) out.push({ nome: nome.slice(0, 280), dados, tipo: "imagem" });
  }
  // A conversa e os documentos primeiro; as imagens a seguir.
  out.sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === "texto" ? -1 : 1));
  return out.slice(0, PARTES_MAX);
}

/** Entradas do zip que vale a pena descomprimir. */
export const entradaUtil = (nome, tamanho) =>
  (TEXTO_EXT.test(nome) && tamanho <= DOC_MAX_BYTES) || (IMG_EXT.test(nome) && tamanho <= IMG_MAX_BYTES);

/** Tira dos textos de erro números, endereços do WhatsApp e códigos (os registos do GitHub são públicos). */
export const limpo = (t) =>
  String(t ?? "")
    .replace(/[0-9A-Za-z._-]*@[a-z.]+/g, "[id]")
    .replace(/\+?\d[\d\s-]{5,}\d/g, "[n]")
    .replace(/\b[A-Z0-9]{4}-?[A-Z0-9]{4}\b/g, "[código]")
    .slice(0, 300);
