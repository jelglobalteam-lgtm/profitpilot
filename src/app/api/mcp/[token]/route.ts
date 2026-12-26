import { NextRequest, NextResponse } from "next/server";
import { recordRun } from "@/lib/automation-log";
import { assertNotPaused, loadPauses } from "@/lib/automation-pause";
import { toolRoutine, writeOutcome } from "@/lib/automations-core";
import { pauseNotice, toolRunsWhilePaused } from "@/lib/automation-pause-core";
import { moneyMutations } from "@/lib/cost-guard-core";
import { graphqlCode } from "@/lib/graphql-code";
import { fulfillmentMutations } from "@/lib/protection-close-core";
import { connectToDatabase } from "@/lib/db";
import { getStoreCredentials } from "@/lib/shopify-sync";
import {
  SHOPIFY_API_VERSION,
  getClientCredentialsToken,
  normalizeShopDomain,
} from "@/lib/shopify";
import { timingSafeStringEqual } from "@/lib/timing-safe";
import { Store } from "@/models/Store";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import {
  type BackupStore,
  type Gql,
  toolThemeReplace,
  toolThemeRestore,
  toolThemeSearch,
  toolThemeWriteFile,
} from "@/lib/mcp-theme";
import {
  applyTargetStep,
  pendingTranslations,
  saveTranslation,
  type TargetTranslation,
} from "@/lib/collection-build/service";
import { CollectionBuild } from "@/models/CollectionBuild";
import { pendingImportCopies, saveImportCopies } from "@/lib/collection-build/direct-import";
import type { ProductCopy } from "@/lib/collection-build/import-copy";
import { MAIL_TOOLS, callMailTool } from "@/lib/mailbox";
import { CASE_TOOLS, callCaseTool } from "@/lib/mail/case-send";
import { executeCaseCompensation } from "@/lib/compensation-run";
import { PRIMEFLOW_TOOLS, callPrimeFlowTool } from "@/lib/primeflow";
import { WHATSAPP_TOOLS, callWhatsAppTool } from "@/lib/whatsapp-mcp";
import { FAILURE_TOOLS, callFailureTool } from "@/lib/failure-checks";
import { HANDOFF_TOOLS, callHandoffTool } from "@/lib/handoffs";
import { GOOGLE_SPEND_TOOL, googleSpendToday } from "@/lib/google-spend";
import { IMPORT_TOOLS, callImportTool, kickImport } from "@/lib/collection-build/import-mcp";

export const dynamic = "force-dynamic";
// 300 s: a importação de coleções continua depois da resposta (after()).
export const maxDuration = 300;

/**
 * Servidor MCP (JSON-RPC sobre HTTP) para o Claude falar com TODAS as lojas
 * Shopify ligadas ao ProfitPilot, sem reautorizações.
 * Autenticação: segredo MCP_SECRET no caminho do URL.
 */

type Json = Record<string, unknown>;
type RpcReq = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Json };

const TOOLS = [
  {
    name: "list_stores",
    description:
      "Lista as lojas Shopify ligadas ao ProfitPilot (nome, domínio, moeda). " +
      "Se a resposta começar por «AUTOMATISMOS PARADOS», alguém carregou em «Parar tudo» na app: uma tarefa agendada termina logo.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "shopify_graphql",
    description:
      "Executa uma query ou mutation Shopify Admin GraphQL numa ou em várias lojas. " +
      "'stores': lista de domínios myshopify, nomes, ou [\"all\"] para todas. " +
      "Mutations só são executadas com confirm=true; sem isso devolve pré-visualização. " +
      "Nota: preços/IDs diferem por loja; para a mesma mutation em várias lojas use variáveis equivalentes ou chame uma loja de cada vez.",
    inputSchema: {
      type: "object",
      properties: {
        stores: { type: "array", items: { type: "string" } },
        query: { type: "string" },
        variables: { type: "object" },
        confirm: { type: "boolean" },
      },
      required: ["stores", "query"],
    },
  },
  {
    name: "theme_search",
    description:
      "Pesquisa texto/regex nos ficheiros de um tema Shopify, no servidor. " +
      "Devolve ficheiro, linha e excerto. 'store': domínio ou nome da loja. " +
      "'theme_id' opcional (omitido = tema ativo). 'files': globs opcionais (ex. [\"sections/*.liquid\"]). " +
      "'pattern' é regex (flags por defeito 'i'); com literal=true é texto simples.",
    inputSchema: {
      type: "object",
      properties: {
        store: { type: "string" },
        theme_id: { type: "string" },
        pattern: { type: "string" },
        flags: { type: "string" },
        literal: { type: "boolean" },
        files: { type: "array", items: { type: "string" } },
        context: { type: "number" },
        max: { type: "number" },
      },
      required: ["store", "pattern"],
    },
  },
  {
    name: "theme_replace",
    description:
      "Substitui texto/regex em vários ficheiros de um tema, no servidor. " +
      "Sem confirm=true só mostra o que mudaria. Com confirm=true grava, guarda " +
      "cópia de segurança (devolve backupId) e recusa JSON que ficasse inválido. " +
      "'rules': [{pattern, replacement, flags?, literal?}]. 'files': globs opcionais.",
    inputSchema: {
      type: "object",
      properties: {
        store: { type: "string" },
        theme_id: { type: "string" },
        rules: {
          type: "array",
          items: {
            type: "object",
            properties: {
              pattern: { type: "string" },
              replacement: { type: "string" },
              flags: { type: "string" },
              literal: { type: "boolean" },
            },
            required: ["pattern", "replacement"],
          },
        },
        files: { type: "array", items: { type: "string" } },
        confirm: { type: "boolean" },
      },
      required: ["store", "rules"],
    },
  },
  {
    name: "theme_write_file",
    description:
      "Cria ou substitui um ficheiro do tema: 'content' (texto) ou 'base64' (binário, ex. PNG em assets/). " +
      "Sem confirm=true só pré-visualiza. Ficheiros de texto existentes ficam com cópia de segurança.",
    inputSchema: {
      type: "object",
      properties: {
        store: { type: "string" },
        theme_id: { type: "string" },
        filename: { type: "string" },
        content: { type: "string" },
        base64: { type: "string" },
        confirm: { type: "boolean" },
      },
      required: ["store", "filename"],
    },
  },
  {
    name: "theme_restore",
    description:
      "Repõe os ficheiros guardados numa cópia de segurança (backupId de theme_replace/theme_write_file). Requer confirm=true.",
    inputSchema: {
      type: "object",
      properties: {
        store: { type: "string" },
        backup_id: { type: "string" },
        confirm: { type: "boolean" },
      },
      required: ["store", "backup_id"],
    },
  },
  {
    name: "collection_translations_pending",
    description:
      "Montagem de coleções: lista as lojas à espera de tradução (por etiqueta, ex. AC035), com o texto de origem de cada produto em falta " +
      "(título, descrição HTML, tipo, SEO, opções e, na loja UK, sugestão de tamanhos UK) e as regras. 'tag' opcional.",
    inputSchema: { type: "object", properties: { tag: { type: "string" } } },
  },
  {
    name: "collection_translation_save",
    description:
      "Guarda a tradução de uma montagem para uma loja. 'translation': { locale, collectionTitle, collectionHandle?, " +
      "products: { JELxxxx: { title, handle?, descriptionHtml, productType?, seoTitle?, seoDescription?, options:[{name, values[]}] } } } " +
      "(opções e valores na mesma ordem e quantidade da origem). Requer confirm=true.",
    inputSchema: {
      type: "object",
      properties: {
        build_id: { type: "string" },
        store: { type: "string" },
        translation: { type: "object" },
        confirm: { type: "boolean" },
      },
      required: ["build_id", "store", "translation"],
    },
  },
  {
    name: "collection_import_pending",
    description:
      "Montagem de coleções, importação direta (pedido do género «escreve os textos da AC035»): lista os produtos à espera de texto, " +
      "com o texto de origem (título, descrição HTML, tipo, opções), as lojas (língua, moeda, frase de fecho, nomes fixos das opções, " +
      "títulos e tipos de exemplo) e as regras. Escreva um texto por loja pedida em 'for_stores' e guarde com collection_import_save. " +
      "Devolve até 6 produtos de cada vez ('remaining' diz quantos faltam). 'tag' opcional.",
    inputSchema: { type: "object", properties: { tag: { type: "string" } } },
  },
  {
    name: "collection_import_save",
    description:
      "Guarda os textos escritos para a importação direta. 'products': [{ source_key, stores: { <ID da loja de for_stores>: " +
      "{ title, handle, productType, descriptionHtml, seoTitle, seoDescription, options:[{name, values[]}] } } }] " +
      "(opções e valores na mesma ordem e quantidade da origem). 'collection_titles': { <ID da loja>: nome da coleção de origem traduzido para a língua da loja (ver collection_titles_rule) } " +
      "para as lojas em collection_titles_needed. Requer confirm=true. Repetir collection_import_pending até não haver mais; " +
      "quando ficarem completos, a importação continua sozinha no servidor (collection_import_run para o estado).",
    inputSchema: {
      type: "object",
      properties: {
        build_id: { type: "string" },
        products: { type: "array", items: { type: "object" } },
        collection_titles: { type: "object" },
        confirm: { type: "boolean" },
      },
      required: ["build_id", "products"],
    },
  },
  {
    name: "collection_build_apply",
    description:
      "Aplica uma montagem traduzida numa loja: cria os produtos em falta (ativos em todos os canais), a coleção inteligente e a ordem. " +
      "Trabalha por lotes; repetir enquanto devolver more=true. Requer confirm=true.",
    inputSchema: {
      type: "object",
      properties: { build_id: { type: "string" }, store: { type: "string" }, confirm: { type: "boolean" } },
      required: ["build_id", "store"],
    },
  },
  ...MAIL_TOOLS,
  ...CASE_TOOLS,
  {
    name: "case_compensation_run",
    description:
      "Executa no Shopify a compensação de um caso que o Emanuel confirmou na app: reembolso parcial, crédito de loja ou cancelamento com reembolso. " +
      "Não aceita valores: refaz a conta com a encomenda (parcial e crédito sobre os artigos, sem portes; cancelamento com o total pago) e recusa se não bater, " +
      "se houver disputa, se já houver reembolso ou se a encomenda for de outro email. Nunca executa duas vezes. Sem confirm=true só mostra o que faria.",
    inputSchema: {
      type: "object",
      properties: { case_id: { type: "string" }, confirm: { type: "boolean" } },
      required: ["case_id"],
    },
  },
  ...PRIMEFLOW_TOOLS,
  ...WHATSAPP_TOOLS,
  ...FAILURE_TOOLS,
  ...HANDOFF_TOOLS,
  GOOGLE_SPEND_TOOL,
  ...IMPORT_TOOLS,
];

function rpcResult(id: RpcReq["id"], result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}
function rpcError(id: RpcReq["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}
function text(t: string, isError = false) {
  return { content: [{ type: "text", text: t }], isError };
}

async function loadStores() {
  await connectToDatabase();
  return Store.find({
    platform: "shopify",
    deletedAt: null,
    credentials: { $exists: true, $ne: null },
  }).lean();
}

async function runOnStore(
  store: Awaited<ReturnType<typeof loadStores>>[number],
  query: string,
  variables?: Json,
) {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  const { clientId, clientSecret } = getStoreCredentials(store as never);
  const { accessToken } = await getClientCredentialsToken(
    domain,
    clientId,
    clientSecret,
  );
  const res = await fetch(
    `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": accessToken,
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    },
  );
  return res.json();
}

const BACKUPS: BackupStore = {
  async save(backupId, themeId, files) {
    if (!files.length) return;
    await connectToDatabase();
    const col = mongoose.connection.db!.collection("theme_backups");
    await col.insertMany(
      files.map((f) => ({
        backupId,
        themeId,
        filename: f.filename,
        content: f.content,
        createdAt: new Date(),
      })),
    );
  },
  async load(backupId) {
    await connectToDatabase();
    const col = mongoose.connection.db!.collection("theme_backups");
    const docs = await col.find({ backupId }).toArray();
    return docs.map((d) => ({
      themeId: String(d.themeId),
      filename: String(d.filename),
      content: String(d.content),
    }));
  },
};

/**
 * Porta única das ferramentas: com «Parar tudo» só passam as leituras, e todas levam o aviso para a rotina terminar.
 * Com uma rotina parada, só se trava o que é dela.
 */
async function callTool(name: string, args: Json) {
  const pauses = await loadPauses();
  const pause = pauses.all;
  if (!pause.paused) {
    const routine = toolRoutine(name, args);
    if (routine && pauses.of(routine).paused) return text(pauseNotice(pauses.of(routine)), true);
    // Só esta parte está parada: quem vem ver o que há para enviar fica logo a saber.
    if (name === "case_replies_pending" && pauses.of("emails_envio").paused) {
      const out = await runTool(name, args);
      return { ...out, content: [{ type: "text", text: pauseNotice(pauses.of("emails_envio")) }, ...out.content] };
    }
    return routine ? runLogged(routine, name, args) : runTool(name, args);
  }
  if (!toolRunsWhilePaused(name, args)) return text(pauseNotice(pause), true);
  const out = await runTool(name, args);
  return { ...out, content: [{ type: "text", text: pauseNotice(pause) }, ...out.content] };
}

/** Alterações na PrimeFlow e nas lojas: não há outro sítio onde fiquem contadas. Os emails e reembolsos contam-se pelos casos. */
async function runLogged(routine: string, name: string, args: Json) {
  const log = async (ok: boolean, error = "") => {
    if (routine !== "primeflow_escrita" && routine !== "shopify_escrita") return;
    // Estas só guardam textos ou começam uma importação pedida por alguém: ainda não mudaram nada nas lojas.
    if (["collection_import_start", "collection_import_run", "collection_import_save", "collection_translation_save"].includes(name)) return;
    await recordRun(routine, { runId: randomUUID(), at: new Date(), ok: ok ? 1 : 0, failed: ok ? 0 : 1, note: name, error });
  };
  try {
    const out = await runTool(name, args);
    const outcome = writeOutcome(args, out);
    if (outcome) await log(outcome === "ok", outcome === "erro" ? `${name} devolveu um erro.` : "");
    return out;
  } catch (e) {
    if (args.confirm === true) await log(false, e instanceof Error ? e.message : "erro");
    throw e;
  }
}

async function runTool(name: string, args: Json) {
  if (name.startsWith("mail_")) return callMailTool(name, args);
  if (IMPORT_TOOLS.some((t) => t.name === name)) return callImportTool(name, args);
  if (name.startsWith("failure_check")) return callFailureTool(name, args);
  if (name.startsWith("handoff")) return callHandoffTool(name, args);
  if (name.startsWith("whatsapp_")) {
    // Só o pedido de juntar partes lê o Shopify (para encontrar a encomenda na PrimeFlow).
    return callWhatsAppTool(name, args, async (shopDomain, query, variables) => {
      const store = (await loadStores()).find((s) => normalizeShopDomain(s.shopDomain ?? "") === shopDomain);
      if (!store) throw new Error(`loja ${shopDomain} não está ligada`);
      return runOnStore(store, query, variables);
    });
  }
  const stores = await loadStores();
  if (name === GOOGLE_SPEND_TOOL.name) return text(JSON.stringify(await googleSpendToday(stores), null, 2));
  if (name.startsWith("case_") || name.startsWith("primeflow_")) {
    const gql = async (shopDomain: string, query: string, variables: Json) => {
      const store = stores.find((s) => normalizeShopDomain(s.shopDomain ?? "") === shopDomain);
      if (!store) throw new Error(`loja ${shopDomain} não está ligada`);
      return runOnStore(store, query, variables);
    };
    if (name.startsWith("primeflow_")) return callPrimeFlowTool(name, args, gql);
    if (name === "case_compensation_run") {
      const r = await executeCaseCompensation(gql, String(args.case_id ?? ""), args.confirm === true);
      return text(r.message, !r.done && !r.preview);
    }
    return callCaseTool(name, args, gql);
  }
  if (name === "collection_import_pending") {
    const out = await pendingImportCopies(args.tag ? String(args.tag) : undefined);
    return text(out.length ? JSON.stringify(out, null, 2) : "Nenhum produto à espera de texto.");
  }
  if (name === "collection_import_save") {
    if (args.confirm !== true) {
      return text("PRÉ-VISUALIZAÇÃO (nada gravado): collection_import_save. Repita com confirm=true.");
    }
    const r = await saveImportCopies(
      String(args.build_id),
      (Array.isArray(args.products) ? args.products : []) as Array<{
        source_key: string;
        stores: Record<string, ProductCopy>;
      }>,
      (args.collection_titles ?? undefined) as Record<string, string> | undefined,
    );
    // Textos completos: a importação continua sozinha, sem carregar outra vez em «Importar».
    if (r.remaining === 0 && r.saved > 0) kickImport(String(args.build_id));
    return text(JSON.stringify(r, null, 2), r.errors.length > 0 && r.saved === 0);
  }
  if (name === "collection_translations_pending") {
    const out = await pendingTranslations(args.tag ? String(args.tag) : undefined);
    return text(out.length ? JSON.stringify(out, null, 2) : "Nada à espera de tradução.");
  }
  if (name === "collection_translation_save" || name === "collection_build_apply") {
    if (args.confirm !== true) {
      return text(`PRÉ-VISUALIZAÇÃO (nada gravado): ${name} em ${String(args.store)}. Repita com confirm=true.`);
    }
    if (name === "collection_translation_save") {
      const r = await saveTranslation(
        String(args.build_id),
        String(args.store),
        args.translation as unknown as TargetTranslation,
      );
      return text(JSON.stringify(r));
    }
    const wanted = String(args.store ?? "").toLowerCase();
    const store = stores.find(
      (s) => (s.shopDomain ?? "").toLowerCase() === wanted || s.name.toLowerCase() === wanted,
    );
    if (!store) return text("Nenhuma loja corresponde.", true);
    await connectToDatabase();
    const build = await CollectionBuild.findById(String(args.build_id)).lean();
    if (!build) return text("Montagem não encontrada.", true);
    const r = await applyTargetStep(String(build._id), String(store._id), undefined, 45_000);
    return text(JSON.stringify(r), Boolean(r.error));
  }
  if (name === "list_stores") {
    return text(
      JSON.stringify(
        stores.map((s) => ({
          name: s.name,
          domain: s.shopDomain,
          currency: s.currency,
        })),
        null,
        2,
      ),
    );
  }
  if (name === "shopify_graphql") {
    const query = String(args.query ?? "");
    const variables = (args.variables as Json) ?? undefined;
    const wanted = ((args.stores as string[]) ?? []).map((x) =>
      x.toLowerCase(),
    );
    const all = wanted.includes("all");
    const targets = stores.filter(
      (s) =>
        all ||
        wanted.includes((s.shopDomain ?? "").toLowerCase()) ||
        wanted.includes(s.name.toLowerCase()),
    );
    if (!targets.length) return text("Nenhuma loja corresponde.", true);
    const isMutation = /\bmutation\b/i.test(graphqlCode(query));
    const money = moneyMutations(query);
    if (money.length)
      return text(
        `RECUSADO: ${money.join(", ")} mexe em dinheiro e não se faz por aqui (Emanuel, 23/12/2026). Reembolsos, créditos e cancelamentos propõem-se no caso, o Emanuel confirma o valor na app e só depois se usa case_compensation_run.`,
        true,
      );
    const shipping = fulfillmentMutations(query);
    if (shipping.length)
      return text(`RECUSADO: ${shipping.join(", ")} pode dar artigos como enviados e avisar o cliente, ou esconder outra operação nas variáveis. Os envios são da PrimeFlow; a app só fecha, sozinha, a linha da proteção de envio.`, true);
    if (isMutation && args.confirm !== true) {
      return text(
        `PRÉ-VISUALIZAÇÃO (nada executado). Lojas: ${targets
          .map((s) => s.shopDomain)
          .join(", ")}\n${query}\nVariáveis: ${JSON.stringify(variables ?? {})}\nRepita com confirm=true para executar.`,
      );
    }
    const out: Json = {};
    for (const s of targets) {
      try {
        if (isMutation) await assertNotPaused("shopify_escrita");
        out[s.shopDomain ?? s.name] = await runOnStore(s, query, variables);
      } catch (e) {
        out[s.shopDomain ?? s.name] = {
          error: e instanceof Error ? e.message : "erro",
        };
      }
    }
    return text(JSON.stringify(out, null, 2));
  }
  if (name.startsWith("theme_")) {
    const wanted = String(args.store ?? "").toLowerCase();
    const store = stores.find(
      (s) =>
        (s.shopDomain ?? "").toLowerCase() === wanted ||
        s.name.toLowerCase() === wanted,
    );
    if (!store) return text("Nenhuma loja corresponde.", true);
    const gql: Gql = (query, variables) => runOnStore(store, query, variables);
    let out: unknown;
    if (name === "theme_search") out = await toolThemeSearch(gql, args);
    else if (name === "theme_replace")
      out = await toolThemeReplace(gql, BACKUPS, args);
    else if (name === "theme_write_file")
      out = await toolThemeWriteFile(gql, BACKUPS, args);
    else if (name === "theme_restore")
      out = await toolThemeRestore(gql, BACKUPS, args);
    else return text(`Ferramenta desconhecida: ${name}`, true);
    return text(JSON.stringify(out, null, 2));
  }
  return text(`Ferramenta desconhecida: ${name}`, true);
}

async function handle(msg: RpcReq) {
  switch (msg.method) {
    case "initialize":
      return rpcResult(msg.id, {
        protocolVersion:
          (msg.params?.protocolVersion as string) ?? "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "profitpilot-shopify", version: "1.0.0" },
      });
    case "ping":
      return rpcResult(msg.id, {});
    case "tools/list":
      return rpcResult(msg.id, { tools: TOOLS });
    case "tools/call":
      try {
        return rpcResult(
          msg.id,
          await callTool(
            String(msg.params?.name ?? ""),
            (msg.params?.arguments as Json) ?? {},
          ),
        );
      } catch (e) {
        return rpcResult(
          msg.id,
          text(e instanceof Error ? e.message : "Erro.", true),
        );
      }
    default:
      return msg.id === undefined
        ? null
        : rpcError(msg.id, -32601, "Método não suportado.");
  }
}

function authorized(token: string) {
  const secret = process.env.MCP_SECRET;
  return Boolean(secret && secret.length >= 24 && timingSafeStringEqual(token, secret));
}

export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
  const { token } = await ctx.params;
  if (!authorized(token)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  if (!body) {
    return NextResponse.json(rpcError(null, -32700, "JSON inválido."), {
      status: 400,
    });
  }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(handle))).filter(Boolean);
    return NextResponse.json(out);
  }
  const out = await handle(body as RpcReq);
  if (!out) return new NextResponse(null, { status: 202 });
  return NextResponse.json(out);
}

export async function GET() {
  return new NextResponse(null, { status: 405 });
}
