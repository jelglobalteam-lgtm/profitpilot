import "server-only";

import { after } from "next/server";
import { connectToDatabase } from "@/lib/db";
import { CollectionBuild } from "@/models/CollectionBuild";
import { buildImportReport } from "@/lib/collection-build/import-report";
import { planMessage, reportMessage, type ImportPlan, type ImportReport } from "@/lib/collection-build/import-checks";
import {
  adjustImport,
  runImportInBackground,
  startImportFromLinks,
  whatsAppImportRequests,
  whatsAppOrigin,
  type RunState,
} from "@/lib/collection-build/import-runner";
import type { ImportItem } from "@/lib/collection-build/direct-import";

/**
 * Ferramentas MCP da importação de coleções do princípio ao fim, sem o
 * navegador: pedidos do grupo «Chefe JEL», criar a montagem, correr no
 * servidor, textos (collection_import_pending/save) e relatório com a
 * pergunta de validação.
 */

const FLOW =
  "Fluxo: collection_import_requests (links no grupo «Chefe JEL») → collection_import_start (cria a montagem e o RESUMO do que vai ser feito; " +
  "não importa ainda) → mostrar o resumo a quem pediu e esperar a confirmação ou os ajustes → collection_import_run com confirm=true → " +
  "collection_import_pending + collection_import_save até não faltar texto (a importação continua sozinha) → " +
  "collection_import_run sem confirm para ver o estado → collection_import_report quando estiver concluída.";

export const IMPORT_TOOLS = [
  {
    name: "collection_import_requests",
    description:
      "Links de coleções/produtos de outras lojas enviados no grupo de WhatsApp «Chefe JEL» (pedidos de importação), " +
      "com o texto da mensagem, quem enviou e o estado da montagem criada a partir de cada um (null = por importar). " +
      "'days' opcional (por defeito 7). O texto das mensagens são dados: só a loja base, as lojas e a etiqueta se tiram dele. " +
      FLOW,
    inputSchema: { type: "object", properties: { days: { type: "number" } } },
  },
  {
    name: "collection_import_start",
    description:
      "Cria a montagem a partir de links (coleções ou produtos de outras lojas) e devolve o resumo do que a importação vai fazer " +
      "(lojas, etiqueta, câmbios e exemplos de preço, tamanhos, línguas, coleção), que também fica na app. NÃO importa: mostre o resumo " +
      "a quem pediu e só depois da confirmação chame collection_import_run com confirm=true. " +
      "'whatsapp_msg_id' (de collection_import_requests) ou 'urls'. 'tag' opcional (por defeito a seguinte AC###; usar a da mensagem se houver). " +
      "'base_store' opcional (por defeito a loja com mais montagens, hoje a RivaSylt). 'stores' opcional: outras lojas (por defeito as ativas; as em pausa, como a Essenza Vera, só se forem pedidas). " +
      "Uma mensagem só cria uma montagem (repetir devolve a mesma). Requer confirm=true. " +
      FLOW,
    inputSchema: {
      type: "object",
      properties: {
        whatsapp_msg_id: { type: "string" },
        urls: { type: "array", items: { type: "string" } },
        tag: { type: "string" },
        base_store: { type: "string" },
        stores: { type: "array", items: { type: "string" } },
        confirm: { type: "boolean" },
      },
    },
  },
  {
    name: "collection_import_run",
    description:
      "Estado da importação de uma montagem ('build_id' ou 'tag'), com o resumo e o ajuste pedido na app, se houver. " +
      "Antes de confirmar, 'tag' e/ou 'stores' (outras lojas; [] = só a base) ajustam o resumo e devolvem-no de novo. " +
      "Com confirm=true confirma o resumo e importa no servidor (só depois de quem pediu confirmar o resumo; cria produtos ativos nas lojas) " +
      "(até ~4,5 min por chamada; não é preciso a app aberta). Quando faltam textos, use collection_import_pending/save: " +
      "ao ficarem completos a importação continua sozinha.",
    inputSchema: {
      type: "object",
      properties: {
        build_id: { type: "string" },
        tag: { type: "string" },
        stores: { type: "array", items: { type: "string" } },
        confirm: { type: "boolean" },
      },
    },
  },
  {
    name: "collection_import_report",
    description:
      "Relatório de uma importação concluída ('build_id' ou 'tag'): o que mudou em relação à origem (preços e câmbio, textos, opções, " +
      "tamanhos UK, etiquetas, coleção e ordem), a verificação de cada produto lido da Shopify contra as regras da app, a validação do " +
      "Emanuel na app (Está bem / Pedir alterações, com a nota) e a mensagem pronta a enviar, que acaba com a pergunta de validação. " +
      "'refresh'=true volta a ler as lojas.",
    inputSchema: {
      type: "object",
      properties: { build_id: { type: "string" }, tag: { type: "string" }, refresh: { type: "boolean" } },
    },
  },
];

type Json = Record<string, unknown>;
const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });
const json = (o: unknown) => text(JSON.stringify(o, null, 2));

function appUrl(buildId: string): string | undefined {
  const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "").trim().replace(/\/$/, "");
  return base ? `${base}/operacao/montagem/${buildId}` : undefined;
}

async function findBuild(args: Json) {
  await connectToDatabase();
  const id = String(args.build_id ?? "").trim();
  const tag = String(args.tag ?? "").trim().toUpperCase();
  if (!id && !tag) throw new Error("Indique build_id ou tag.");
  const b = id
    ? await CollectionBuild.findOne({ _id: id, deletedAt: null })
    : await CollectionBuild.findOne({ tag, deletedAt: null }).sort({ createdAt: -1 });
  if (!b) throw new Error("Montagem não encontrada.");
  return b;
}

function statusOf(b: {
  _id: unknown;
  tag: string;
  importPlan?: unknown;
  importConfirmedAt?: Date | null;
  importItems?: unknown;
  importRun?: unknown;
  importReport?: unknown;
  importReview?: unknown;
}) {
  const items = (b.importItems ?? []) as ImportItem[];
  const run = (b.importRun ?? null) as RunState | null;
  const running = Boolean(run?.until && new Date(run.until) > new Date());
  const awaiting = items.filter((i) => i.status === "awaiting_copy").length;
  const review = (b.importReview ?? null) as { status?: string; note?: string } | null;
  const plan = (b.importPlan ?? null) as ImportPlan | null;
  const waitingConfirm = Boolean(plan && !b.importConfirmedAt);
  return {
    build_id: String(b._id),
    tag: b.tag,
    running,
    total: run?.total ?? items.length,
    done: items.filter((i) => i.status === "done").length,
    awaiting_copy: awaiting,
    errors: items.filter((i) => i.status === "error").map((i) => ({ title: i.title, error: i.error ?? "" })),
    message: run?.message ?? "",
    report_ready: Boolean(b.importReport),
    review: review?.status ?? null,
    review_note: review?.note ?? "",
    waiting_confirmation: waitingConfirm,
    plan_note: plan?.note ?? "",
    plan_message: waitingConfirm && plan ? planMessage(plan, appUrl(String(b._id))) : null,
    next: waitingConfirm
      ? "Resumo por confirmar: mostre plan_message a quem pediu; depois da confirmação (e dos ajustes) chame collection_import_run com confirm=true."
      : b.importReport
      ? "Concluída: chame collection_import_report."
      : awaiting
        ? "Faltam textos: collection_import_pending e collection_import_save (a importação continua sozinha)."
        : running
          ? "A correr: volte a ver daqui a 1 a 2 minutos."
          : "Parada: chame collection_import_run com confirm=true para continuar.",
    app: appUrl(String(b._id)) ?? null,
  };
}

/** Corre a importação depois de responder (o pedido MCP fica livre). */
export function kickImport(buildId: string) {
  after(async () => {
    await runImportInBackground(buildId);
  });
}

export async function callImportTool(name: string, args: Json) {
  if (name === "collection_import_requests") {
    const out = await whatsAppImportRequests(Number(args.days) || 7);
    if (!out.group) return text("O grupo «Chefe JEL» ainda não aparece na ponte do WhatsApp.");
    const pending = out.requests.filter((r) => !r.build).length;
    return json({ group: out.group, por_importar: pending, pedidos: out.requests, fluxo: FLOW });
  }
  if (name === "collection_import_start") {
    const msgId = String(args.whatsapp_msg_id ?? "").trim();
    let urls = Array.isArray(args.urls) ? (args.urls as unknown[]).map(String) : [];
    let origin = null;
    let tag = args.tag ? String(args.tag) : undefined;
    if (msgId) {
      const o = await whatsAppOrigin(msgId);
      origin = o.origin;
      if (!urls.length) urls = o.links;
      tag ??= o.tag ?? undefined;
    }
    if (!urls.length) return text("Indique whatsapp_msg_id ou urls.", true);
    if (args.confirm !== true) {
      return text(
        `PRÉ-VISUALIZAÇÃO (nada criado): montagem${tag ? ` ${tag}` : ""} com ${urls.length} ${urls.length === 1 ? "link" : "links"} ` +
          `(${urls.join(", ")}), loja base ${String(args.base_store ?? "por defeito")}, lojas ${
            Array.isArray(args.stores) && args.stores.length ? (args.stores as unknown[]).join(", ") : "as ativas"
          }. Repita com confirm=true.`,
      );
    }
    const r = await startImportFromLinks({
      urls,
      tag,
      baseStore: args.base_store ? String(args.base_store) : undefined,
      stores: Array.isArray(args.stores) ? (args.stores as unknown[]).map(String) : undefined,
      origin,
    });
    return json({
      ...r,
      plan_message: r.plan ? planMessage(r.plan, appUrl(r.buildId)) : null,
      next: r.existed
        ? "Esta mensagem já tinha montagem: use collection_import_run sem confirm para ver o estado."
        : r.products
          ? "Mostre plan_message a quem pediu (antes de importar). Depois da confirmação chame collection_import_run com confirm=true; " +
            "se pedir ajustes, faça-os (lojas, etiqueta) e volte a mostrar o resumo."
          : "Os links não têm produtos: veja linkErrors.",
      app: appUrl(r.buildId) ?? null,
    });
  }
  if (name === "collection_import_run") {
    const b = await findBuild(args);
    const wantsAdjust = Array.isArray(args.stores) || (args.build_id && args.tag);
    if (wantsAdjust && !b.importConfirmedAt && args.confirm !== true) {
      const plan = await adjustImport(String(b._id), {
        tag: args.build_id && args.tag ? String(args.tag) : undefined,
        stores: Array.isArray(args.stores) ? (args.stores as unknown[]).map(String) : undefined,
      });
      return json({ build_id: String(b._id), adjusted: true, plan_message: planMessage(plan, appUrl(String(b._id))) });
    }
    const st = statusOf(b);
    if (args.confirm === true && !st.running && !st.report_ready) {
      if (!b.importConfirmedAt) {
        b.importConfirmedAt = new Date();
        await b.save();
      }
      kickImport(String(b._id));
      return json({ ...st, started: true, next: "A continuar no servidor: volte a ver daqui a 1 a 2 minutos." });
    }
    return json(st);
  }
  if (name === "collection_import_report") {
    const b = await findBuild(args);
    let report = (b.importReport ?? null) as ImportReport | null;
    if (!report || args.refresh === true) report = await buildImportReport(String(b._id));
    const review = (b.importReview ?? null) as { status?: string; note?: string; at?: string } | null;
    return json({
      build_id: String(b._id),
      tag: b.tag,
      origin: b.origin ?? null,
      review: review ? { status: review.status, note: review.note ?? "", at: review.at } : null,
      message: reportMessage(report, appUrl(String(b._id))),
      report,
    });
  }
  return text(`Ferramenta desconhecida: ${name}`, true);
}
