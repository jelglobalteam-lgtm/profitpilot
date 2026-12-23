/**
 * Ponte WhatsApp <-> ProfitPilot (lê tudo; envia só mensagens aprovadas na app).
 *
 * Corre no GitHub Actions de 15 em 15 minutos. Em cada execução:
 *   1. pede à app o estado da ligação (a app só responde a este repositório, ramo main,
 *      provado por um token OIDC do GitHub: não há chaves guardadas em lado nenhum);
 *   2. liga-se ao WhatsApp como "dispositivo ligado" do número JEL;
 *   3. recolhe as mensagens que chegaram desde a última vez e entrega-as à app;
 *      As respostas a pedidos do grupo da equipa só saem aqui, depois de o grupo estar lido: a app recusa as que
 *      foram escritas antes da última mensagem, e uma mensagem que chegue no instante do envio também as trava.
 *      Enquanto alguém espera a primeira resposta, ou a conversa continua, a ponte fica ligada (máx. 25 min);
 *   4. devolve à app o estado da sessão (a app guarda-o cifrado) e desliga-se.
 *
 * Envio: a app entrega no passo 1 as mensagens aprovadas para o grupo da equipa, que saem depois de ligar. As dos grupos da Mia
 * e da PrimeFlow pedem-se só depois de tudo estar lido e entregue, porque alguém pode já lá ter escrito o mesmo à mão.
 * No máximo 3 de cada vez, e a app é avisada de cada uma. A ponte nunca reenvia
 * sozinha uma mensagem de que não teve confirmação. Não escreve conteúdo das mensagens nos registos (o repositório é público).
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
import {
  DOC_MAX_BYTES,
  documentoAceite,
  eImagem,
  entradaUtil,
  limpo,
  linhaDaMensagem,
  membrosDoGrupo,
  mensagemApagada,
  parteOcr,
  partesDoZip,
} from "./mensagem.mjs";
import { prepararOcr, textoDaImagem, textoDePdfDigitalizado, textoEmbutidoPdf } from "./ocr.mjs";

const APP_URL = (process.env.APP_URL || "").replace(/\/+$/, "");
const AUDIENCIA = "profitpilot-whatsapp";
const LIMITE_LER_MS = 4 * 60_000;
const LIMITE_LIGAR_MS = 9 * 60_000;
/** Máximo de uma execução que ficou ligada para responder no grupo da equipa. */
const LIMITE_CONVERSA_MS = 25 * 60_000;
const SOSSEGO_MS = 20_000;
const HISTORICO_DIAS = 14;
/** Tempo máximo a ler imagens por OCR numa execução (o resto fica registado como por ler). */
const LIMITE_OCR_MS = 18 * 60_000;
const OCR_EM_PARALELO = 4;

/** Referência ao anexo (chave, caminho, tamanho; sem o conteúdo) para voltar a descarregá-lo. */
const referencia = (m) =>
  gzipSync(Buffer.from(JSON.stringify({ key: m.key, message: m.message, messageTimestamp: m.messageTimestamp }, BufferJSON.replacer))).toString("base64");
const daReferencia = (t) => JSON.parse(gunzipSync(Buffer.from(t, "base64")).toString("utf8"), BufferJSON.reviver);

/** Corre tarefas com no máximo n ao mesmo tempo. */
async function emParalelo(itens, n, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, itens.length) }, async () => {
      while (i < itens.length) await fn(itens[i++]);
    }),
  );
}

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
  let limite = comeco + (modoLigar ? LIMITE_LIGAR_MS : LIMITE_LER_MS);
  let ultimaAtividade = Date.now();
  let pendentesRecebidas = false;
  let aberto = false;
  let abertoEm = 0;
  let fim = null; // "desligado" | "erro"
  let sock = null;
  let codigoPedidoEm = 0;
  let terminando = false;
  let total = 0;
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

  const documentos = new Map();
  const recuperar = Array.isArray(inicio.recuperar) ? inicio.recuperar.slice(0, 10) : [];
  // Com referência ao anexo, a ponte volta a descarregá-lo; sem ela, pede ao telemóvel que o reenvie.
  const pedirDeNovo = recuperar.filter((r) => !r.media);
  for (const r of recuperar.filter((r) => r.media)) {
    try {
      const m = daReferencia(r.media);
      const l = linhaDaMensagem(m);
      if (l && documentoAceite(l)) documentos.set(`${l.chatJid}|${l.msgId}`, { m, l, feitas: new Set(r.feitas ?? []) });
    } catch {
      /* referência inválida: fica sem ler */
    }
  }
  // Mensagens aprovadas para o grupo da equipa. Enviadas uma vez, depois de ligar.
  const porEnviar = Array.isArray(inicio.enviar) ? inicio.enviar.slice(0, 3) : [];
  let enviadas = 0;
  let envioFeito = false;
  let envio = null;
  /** Envia as mensagens aprovadas, uma de cada vez, com pausa entre elas, e avisa a app de cada uma. */
  const enviarAprovadas = async () => {
    if (envioFeito || !porEnviar.length) return;
    envioFeito = true;
    await enviarLista(porEnviar);
  };
  /** Ids do que esta execução enviou. O resto que apareça como nosso foi escrito à mão no telemóvel da JEL. */
  const nossas = new Set();
  const chegouAo = (chatJid) => [...fila.values()].some((l) => l.chatJid === chatJid && !nossas.has(l.msgId));
  /** reler: se chegou alguma coisa ao grupo entretanto, a mensagem volta à app para ser conferida. Devolve quantas voltaram. */
  const enviarLista = async (lista, reler = false) => {
    let voltaram = 0;
    for (const [i, e] of lista.entries()) {
      if (i > 0) await espera(4000 + Math.floor(Math.random() * 4000));
      if (reler && (!aberto || chegouAo(e.chatJid))) {
        e.tentada = true;
        voltaram++;
        await app("enviado", { id: e.id, voltar: true }).catch(() => null);
        continue;
      }
      e.tentada = true;
      try {
        const mentions = Array.isArray(e.mencoes) ? e.mencoes.filter((j) => typeof j === "string" && j.includes("@")).slice(0, 10) : [];
        const r = await sock.sendMessage(e.chatJid, mentions.length ? { text: String(e.texto), mentions } : { text: String(e.texto) });
        enviadas++;
        if (r?.key?.id) nossas.add(r.key.id);
        await app("enviado", { id: e.id, waMsgId: r?.key?.id ?? "" }).catch(() => log("Envio feito mas a app não confirmou: fica por confirmar."));
      } catch (err) {
        await app("enviado", { id: e.id, erro: String(err?.message ?? err).slice(0, 300) }).catch(() => null);
      }
      ultimaAtividade = Date.now();
    }
    return voltaram;
  };
  /** Mensagens para a Mia e para o grupo da PrimeFlow: só com o grupo lido e entregue. Se chegar alguma coisa a meio, tenta outra vez depois de a entregar. */
  let miaTentativas = modoLigar ? 0 : 3;
  const enviarMia = async () => {
    const lido = pendentesRecebidas || Date.now() - abertoEm > 60_000;
    if (!miaTentativas || !aberto || !lido || fila.size || Date.now() - ultimaMensagem < 3000) return;
    miaTentativas--;
    const r = await app("enviar_mia");
    const lista = Array.isArray(r.enviar) ? r.enviar.slice(0, 3) : [];
    porEnviar.push(...lista);
    if (!(await enviarLista(lista, true))) miaTentativas = 0;
  };
  // Respostas no grupo da equipa (só com a chave da tarefa na app).
  const respostas = !modoLigar && inicio.respostas === true;
  const originais = new Map();
  const apagadas = new Map();
  let ficar = false;
  let conversas = 0;
  let ultimaMensagem = 0;
  const eu = () => [sessao.state.creds.me?.id, sessao.state.creds.me?.lid];
  const conversa = async () => {
    // Só com tudo lido e entregue: o que ainda está por entregar pode mudar a resposta.
    const lido = pendentesRecebidas || Date.now() - abertoEm > 60_000;
    if (!aberto || !lido || fila.size || apagadas.size || Date.now() - ultimaMensagem < 3000) return;
    const r = await app("conversa");
    conversas++;
    ficar = r.esperar === true;
    for (const x of r.reagir ?? []) {
      const key = originais.get(x.msgId)?.key ?? { remoteJid: x.chatJid, id: x.msgId, fromMe: false, participant: x.participante };
      await sock.sendMessage(x.chatJid, { react: { text: "👀", key } }).catch(() => null);
    }
    for (const [i, e] of (r.enviar ?? []).entries()) {
      if (i > 0) await espera(4000 + Math.floor(Math.random() * 4000));
      // Releitura no instante do envio: chegou alguma coisa ao grupo desde a última entrega?
      const mudou = !aberto || [...fila.values()].some((l) => l.chatJid === e.chatJid && !l.fromMe) || [...apagadas.values()].some((l) => l.chatJid === e.chatJid);
      if (mudou) {
        await app("enviado", { id: e.id, voltar: true }).catch(() => null);
        continue;
      }
      const c = e.citar;
      const quoted = c
        ? originais.get(c.msgId) ?? { key: { remoteJid: e.chatJid, id: c.msgId, fromMe: false, participant: c.participante }, message: { conversation: c.texto } }
        : undefined;
      try {
        const m = await sock.sendMessage(e.chatJid, { text: String(e.texto) }, quoted ? { quoted } : {});
        enviadas++;
        await app("enviado", { id: e.id, waMsgId: m?.key?.id ?? "" }).catch(() => log("Envio feito mas a app não confirmou: fica por confirmar."));
      } catch (err) {
        await app("enviado", { id: e.id, erro: String(err?.message ?? err).slice(0, 300) }).catch(() => null);
      }
    }
    if (ficar) limite = Math.min(Math.max(limite, Date.now() + 60_000), comeco + LIMITE_CONVERSA_MS);
  };
  let documentosEntregues = 0;
  let imagensLidas = 0;
  let imagensPorLer = 0;
  let ocrInicio = 0;
  const juntar = (msgs, desde = 0) => {
    for (const m of msgs ?? []) {
      const apagada = respostas && mensagemApagada(m);
      if (apagada) apagadas.set(apagada.msgId, apagada);
      const l = linhaDaMensagem(m, eu());
      if (!l || Date.parse(l.at) < desde) continue;
      if (documentoAceite(l)) {
        try {
          const media = referencia(m);
          if (media.length <= 60000) l.media = media;
        } catch {
          /* sem referência: só se lê agora */
        }
        documentos.set(`${l.chatJid}|${l.msgId}`, { m, l });
      }
      fila.set(`${l.chatJid}|${l.msgId}`, l);
      if (respostas && l.isGroup && !l.fromMe) originais.set(l.msgId, m);
    }
    ultimaAtividade = Date.now();
    ultimaMensagem = Date.now();
  };

  /** Texto lido por OCR, como parte de texto simples (a app guarda-o cifrado). */
  const ocr = async (f) => {
    ocrInicio ||= Date.now();
    if (Date.now() - ocrInicio > LIMITE_OCR_MS || !(await prepararOcr())) {
      imagensPorLer++;
      return null;
    }
    try {
      const texto = await f();
      imagensLidas++;
      return texto;
    } catch (e) {
      imagensPorLer++;
      log("OCR falhou:", String(e?.killed ? "demorou demasiado" : e?.stderr || e?.message || e).slice(0, 200));
      return null;
    }
  };
  // Texto vazio vai como espaço: a app marca a parte "sem texto".
  const comoTexto = (t) => Buffer.from(t?.trim() ? t : " \n", "utf8");

  /** Partes de texto de um ficheiro: o próprio, e o OCR quando é imagem ou PDF digitalizado. */
  const lerParte = async (p) => {
    if (p.tipo === "imagem") {
      const t = await ocr(() => textoDaImagem(p.dados));
      return t === null ? [] : [{ nome: parteOcr(p.nome), dados: comoTexto(t) }];
    }
    const out = [{ nome: p.nome, dados: p.dados }];
    const ehPdf = p.dados[0] === 0x25 && p.dados[1] === 0x50 && p.dados[2] === 0x44 && p.dados[3] === 0x46;
    if (ehPdf && (await prepararOcr()) && (await textoEmbutidoPdf(p.dados)).length < 20) {
      const t = await ocr(() => textoDePdfDigitalizado(p.dados));
      if (t?.trim()) out.push({ nome: parteOcr(p.nome || "documento.pdf"), dados: comoTexto(t) });
    }
    return out;
  };

  /** Descarrega um anexo de cada vez e entrega à app só o texto (a app guarda-o cifrado). */
  const entregarDocumentos = async () => {
    for (const [k, { m, l, feitas }] of [...documentos]) {
      documentos.delete(k);
      try {
        const buf = await downloadMediaMessage(m, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage });
        if (!buf?.length) continue;
        const ehZip = buf[0] === 0x50 && buf[1] === 0x4b && /\.zip$/i.test(l.fileName || ".zip");
        const brutas = ehZip
          ? partesDoZip(unzipSync(new Uint8Array(buf), { filter: (f) => entradaUtil(f.name, f.originalSize) }))
          : eImagem(l)
            ? [{ nome: "", dados: buf, tipo: "imagem" }]
            : buf.length <= DOC_MAX_BYTES
              ? [{ nome: "", dados: buf, tipo: "texto" }]
              : [];
        // Numa nova tentativa, salta as partes que a app já tem.
        const guardada = (p) => (p.tipo === "imagem" ? parteOcr(p.nome) : p.nome);
        const porLer = feitas ? brutas.filter((p) => !feitas.has(guardada(p))) : brutas;
        const total = Math.min(brutas.length, 1000);
        const mensagem = { ...l, media: undefined };
        const prontas = new Array(porLer.length);
        await emParalelo([...porLer.keys()], OCR_EM_PARALELO, async (i) => {
          prontas[i] = await lerParte(porLer[i]);
        });
        const partes = prontas.flat().filter(Boolean);
        for (const [i, p] of partes.entries()) {
          const r = await app("documento", { mensagem, parte: p.nome, indice: i, total, base64: Buffer.from(p.dados).toString("base64") });
          if (!r?.repetido) documentosEntregues++;
        }
        if (!partes.length && total) await app("total", { mensagem, total });
      } catch (e) {
        log("Anexo não lido:", e?.message ?? e);
      }
    }
  };

  const entregar = async (forcar = false) => {
    if (!fila.size && !apagadas.size && !sessao.mudou() && !forcar) return;
    const mensagens = [...fila.values()].slice(0, 500);
    const estado = sessao.state.creds.registered ? sessao.exportar() : undefined;
    const semEfeito = [...apagadas.values()].slice(0, 200);
    await app("guardar", { mensagens, grupos: [...grupos.values()], estado, apagadas: semEfeito });
    for (const d of semEfeito) apagadas.delete(d.msgId);
    for (const l of mensagens) fila.delete(`${l.chatJid}|${l.msgId}`);
    total += mensagens.length;
  };

  const ligar = () => {
    if (terminando) return;
    aberto = false;
    pendentesRecebidas = false;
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
        abertoEm = Date.now();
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
          for (const g of Object.values(todos)) grupos.set(g.id, { jid: g.id, nome: g.subject ?? "", ...(g.id === inicio.membrosDe ? { membros: membrosDoGrupo(g.participants) } : {}) });
        } catch {
          /* nomes dos grupos ficam para a próxima */
        }
        if (!modoLigar && sessao.state.creds.registered) {
          envio = enviarAprovadas().catch((e) => log("Envio interrompido:", e?.message ?? e));
          await envio;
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
      await enviarMia().catch((e) => log("Envio para a Mia falhou:", e?.message ?? e));
      if (respostas) {
        await conversa().catch((e) => {
          ficar = false;
          log("Conversa falhou:", e?.message ?? e);
        });
      }
      ultimaEntrega = Date.now();
    }
    if (respostas && (ficar || (!conversas && Date.now() - comeco < 120_000))) continue;
    if (miaTentativas && aberto && Date.now() - comeco < 150_000) continue;
    const registado = sessao.state.creds.registered;
    if (aberto && registado && pendentesRecebidas && Date.now() - ultimaAtividade > SOSSEGO_MS) break;
    if (aberto && registado && !modoLigar && Date.now() - comeco > 90_000 && Date.now() - ultimaAtividade > SOSSEGO_MS) break;
  }

  if (aberto && documentos.size) await entregarDocumentos();
  if (envio) await envio;
  // Mensagens que nem se tentou enviar (sem ligação): voltam para a execução seguinte.
  for (const e of porEnviar.filter((x) => !x.tentada)) await app("enviado", { id: e.id, voltar: true }).catch(() => null);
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
  log(
    `Fim: ${resultado}. Mensagens entregues: ${total}. Documentos: ${documentosEntregues}.` +
      ` Imagens lidas por OCR: ${imagensLidas}. Mensagens enviadas: ${enviadas}.` +
      (imagensPorLer ? ` Imagens por ler (limite de tempo ou OCR indisponível): ${imagensPorLer}.` : ""),
  );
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
