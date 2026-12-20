/**
 * Ponte WhatsApp -> ProfitPilot (só leitura).
 *
 * Corre no GitHub Actions de 15 em 15 minutos. Em cada execução:
 *   1. pede à app o estado da ligação (a app só responde a este repositório, ramo main,
 *      provado por um token OIDC do GitHub: não há chaves guardadas em lado nenhum);
 *   2. liga-se ao WhatsApp como "dispositivo ligado" do número JEL;
 *   3. recolhe as mensagens que chegaram desde a última vez e entrega-as à app;
 *   4. devolve à app o estado da sessão (a app guarda-o cifrado) e desliga-se.
 *
 * Não envia mensagens. Não escreve conteúdo das mensagens nos registos (o repositório é público).
 */
import { gzipSync, gunzipSync } from "node:zlib";
import pino from "pino";
import makeWASocket, {
  BufferJSON,
  DisconnectReason,
  initAuthCreds,
  proto,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} from "baileys";
import { unzipSync } from "fflate";
import { DOC_MAX_BYTES, documentoAceite, limpo, linhaDaMensagem, partesDoZip } from "./mensagem.mjs";

const APP_URL = (process.env.APP_URL || "").replace(/\/+$/, "");
const AUDIENCIA = "profitpilot-whatsapp";
const LIMITE_LER_MS = 4 * 60_000;
const LIMITE_LIGAR_MS = 9 * 60_000;
const SOSSEGO_MS = 20_000;
const HISTORICO_DIAS = 14;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a.map(limpo));
/** Esconde um valor nos registos do GitHub Actions. */
const esconder = (v) => v && process.env.GITHUB_ACTIONS && console.log(`::add-mask::${v}`);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function tokenGitHub() {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const tok = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !tok) throw new Error("Sem token OIDC: corre só no GitHub Actions com id-token: write.");
  const r = await fetch(`${url}&audience=${AUDIENCIA}`, { headers: { Authorization: `Bearer ${tok}` } });
  if (!r.ok) throw new Error(`Token OIDC recusado (${r.status}).`);
  return (await r.json()).value;
}

async function app(acao, dados = {}, tentativas = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(`${APP_URL}/api/whatsapp/ponte`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await tokenGitHub()}` },
        body: JSON.stringify({ acao, ...dados }),
      });
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`app respondeu ${r.status}: ${corpo.error ?? ""}`);
      return corpo;
    } catch (e) {
      if (i >= tentativas) throw e;
      await espera(2000 * i);
    }
  }
}

/** Estado da sessão só em memória; a app guarda-o cifrado entre execuções. */
function estadoEmMemoria(guardado) {
  const dados = guardado
    ? JSON.parse(gunzipSync(Buffer.from(guardado, "base64")).toString("utf8"), BufferJSON.reviver)
    : { creds: initAuthCreds(), keys: {} };
  let mudou = !guardado;
  const state = {
    creds: dados.creds,
    keys: {
      get: async (tipo, ids) => {
        const out = {};
        for (const id of ids) {
          let v = dados.keys[tipo]?.[id];
          if (v && tipo === "app-state-sync-key") v = proto.Message.AppStateSyncKeyData.fromObject(v);
          if (v !== undefined && v !== null) out[id] = v;
        }
        return out;
      },
      set: async (novo) => {
        for (const tipo of Object.keys(novo)) {
          dados.keys[tipo] ??= {};
          for (const [id, v] of Object.entries(novo[tipo] ?? {})) {
            if (v) dados.keys[tipo][id] = v;
            else delete dados.keys[tipo][id];
          }
        }
        mudou = true;
      },
    },
  };
  return {
    state,
    marcar: () => (mudou = true),
    mudou: () => mudou,
    exportar: () => {
      mudou = false;
      const json = JSON.stringify({ creds: state.creds, keys: dados.keys }, BufferJSON.replacer);
      return gzipSync(Buffer.from(json, "utf8")).toString("base64");
    },
  };
}

async function main() {
  if (!APP_URL.startsWith("https://")) throw new Error("APP_URL em falta.");
  const inicio = await app("inicio");
  if (inicio.modo === "parado") {
    log("Ponte desligada na app. Nada a fazer.");
    return;
  }
  const modoLigar = inicio.modo === "ligar";
  const telefone = String(inicio.telefone ?? "").replace(/\D/g, "");
  esconder(telefone);
  if (modoLigar && telefone.length < 8) throw new Error("Número em falta para ligar.");

  const sessao = estadoEmMemoria(modoLigar ? null : inicio.estado);
  const fila = new Map();
  const grupos = new Map();
  const historicoDesde = Date.now() - HISTORICO_DIAS * 86_400_000;
  const comeco = Date.now();
  const limite = comeco + (modoLigar ? LIMITE_LIGAR_MS : LIMITE_LER_MS);
  let ultimaAtividade = Date.now();
  let pendentesRecebidas = false;
  let aberto = false;
  let fim = null; // "desligado" | "erro"
  let sock = null;
  let codigoPedidoEm = 0;
  let terminando = false;
  let total = 0;
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

  const documentos = new Map();
  const pedirDeNovo = Array.isArray(inicio.recuperar) ? inicio.recuperar.slice(0, 10) : [];
  let documentosEntregues = 0;
  const juntar = (msgs, desde = 0) => {
    for (const m of msgs ?? []) {
      const l = linhaDaMensagem(m);
      if (!l || Date.parse(l.at) < desde) continue;
      fila.set(`${l.chatJid}|${l.msgId}`, l);
      if (documentoAceite(l)) documentos.set(`${l.chatJid}|${l.msgId}`, { m, l });
    }
    ultimaAtividade = Date.now();
  };

  /** Descarrega um documento de cada vez e entrega-o à app (que guarda só o texto, cifrado). */
  const entregarDocumentos = async () => {
    for (const [k, { m, l }] of [...documentos]) {
      documentos.delete(k);
      try {
        const buf = await downloadMediaMessage(m, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
        if (!buf?.length) continue;
        const ehZip = buf[0] === 0x50 && buf[1] === 0x4b && /\.zip$/i.test(l.fileName || ".zip");
        const partes = ehZip
          ? partesDoZip(unzipSync(new Uint8Array(buf), { filter: (f) => f.originalSize <= DOC_MAX_BYTES }))
          : buf.length <= DOC_MAX_BYTES
            ? [{ nome: "", dados: buf }]
            : [];
        for (const [i, p] of partes.entries()) {
          const r = await app("documento", {
            mensagem: l,
            parte: p.nome,
            indice: i,
            total: partes.length,
            base64: Buffer.from(p.dados).toString("base64"),
          });
          if (!r?.repetido) documentosEntregues++;
        }
      } catch (e) {
        log("Documento não descarregado:", e?.message ?? e);
      }
    }
  };

  const entregar = async (forcar = false) => {
    if (!fila.size && !sessao.mudou() && !forcar) return;
    const mensagens = [...fila.values()].slice(0, 500);
    const estado = sessao.state.creds.registered ? sessao.exportar() : undefined;
    await app("guardar", { mensagens, grupos: [...grupos.values()], estado });
    for (const l of mensagens) fila.delete(`${l.chatJid}|${l.msgId}`);
    total += mensagens.length;
  };

  const ligar = () => {
    if (terminando) return;
    aberto = false;
    sock = makeWASocket({
      auth: sessao.state,
      version,
      logger: pino({ level: "silent" }),
      browser: ["JEL ProfitPilot", "Chrome", "1.0"],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      getMessage: async () => undefined,
    });
    sock.ev.on("creds.update", () => sessao.marcar());
    sock.ev.on("messages.upsert", ({ messages }) => juntar(messages));
    sock.ev.on("messaging-history.set", ({ messages }) => juntar(messages, historicoDesde));
    sock.ev.on("groups.upsert", (gs) => gs.forEach((g) => g.id && grupos.set(g.id, { jid: g.id, nome: g.subject ?? "" })));
    sock.ev.on("connection.update", async (u) => {
      if (u.receivedPendingNotifications) pendentesRecebidas = true;
      if (u.qr && modoLigar && !sessao.state.creds.registered && Date.now() - codigoPedidoEm > 150_000) {
        codigoPedidoEm = Date.now();
        try {
          const codigo = await sock.requestPairingCode(telefone);
          esconder(codigo);
          await app("codigo", { codigo });
          log("Código de ligação entregue à app.");
        } catch (e) {
          log("Falhou o pedido do código:", e?.message ?? e);
        }
      }
      if (u.connection === "open") {
        aberto = true;
        ultimaAtividade = Date.now();
        log("Ligado ao WhatsApp.");
        // Documentos lidos antes de a ponte os saber descarregar: pede ao telemóvel que os reenvie.
        for (const k of pedirDeNovo.splice(0)) {
          try {
            await sock.requestPlaceholderResend(k);
            ultimaAtividade = Date.now() + 20_000;
          } catch {
            /* fica para a próxima leitura */
          }
        }
        try {
          const todos = await sock.groupFetchAllParticipating();
          for (const g of Object.values(todos)) grupos.set(g.id, { jid: g.id, nome: g.subject ?? "" });
        } catch {
          /* nomes dos grupos ficam para a próxima */
        }
      }
      if (u.connection === "close") {
        aberto = false;
        if (terminando) return;
        const codigo = u.lastDisconnect?.error?.output?.statusCode;
        if (codigo === DisconnectReason.loggedOut) fim = "desligado";
        else if (codigo === DisconnectReason.forbidden || codigo === DisconnectReason.connectionReplaced) fim = "erro";
        else if (Date.now() < limite) setTimeout(ligar, 1500);
      }
    });
  };

  ligar();
  let ultimaEntrega = Date.now();
  while (!fim && Date.now() < limite) {
    await espera(1000);
    if (Date.now() - ultimaEntrega > 10_000) {
      await entregar().catch((e) => log("Entrega falhou, tento outra vez:", e.message));
      if (aberto) await entregarDocumentos();
      ultimaEntrega = Date.now();
    }
    const registado = sessao.state.creds.registered;
    if (aberto && registado && pendentesRecebidas && Date.now() - ultimaAtividade > SOSSEGO_MS) break;
    if (aberto && registado && !modoLigar && Date.now() - comeco > 90_000 && Date.now() - ultimaAtividade > SOSSEGO_MS) break;
  }

  if (aberto && documentos.size) await entregarDocumentos();
  terminando = true;
  try {
    sock?.end(undefined);
  } catch {
    /* já fechado */
  }
  await espera(1500);
  if (fim === "desligado") {
    await app("fim", { resultado: "desligado" });
    log("O WhatsApp terminou a sessão deste dispositivo.");
    return;
  }
  const registado = sessao.state.creds.registered;
  await entregar(registado);
  const resultado = fim === "erro" ? "erro" : registado ? (modoLigar ? "ligado" : "lido") : "por_ligar";
  await app("fim", { resultado });
  log(`Fim: ${resultado}. Mensagens entregues: ${total}. Documentos: ${documentosEntregues}.`);
}

main()
  // A biblioteca deixa temporizadores ativos: sair explicitamente para a execução acabar.
  .then(() => process.exit(0))
  .catch(async (e) => {
  console.error("Erro:", limpo(e?.message ?? e));
  try {
    await app("fim", { resultado: "erro", erro: limpo(e?.message ?? e) }, 1);
  } catch {
    /* a app fica a saber pela falta de notícias */
  }
  process.exit(1);
});
