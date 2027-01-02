import { NextResponse } from "next/server";
import { ToolImage, toolsFor } from "@/lib/agents/core";
import { agentFrom, type Agent } from "@/lib/agents/keys";
import { callAgentTool } from "@/lib/agents/tools";

export const dynamic = "force-dynamic";
/** Guardar textos continua a criar rascunhos depois de responder. */
export const maxDuration = 300;

/**
 * Entrada dos agentes (MCP, JSON-RPC sobre HTTP). Cada um tem a sua chave no cabeçalho
 * `Authorization: Bearer ppa_…` e só vê as ferramentas dessa chave. Não substitui /api/mcp, que dá acesso às lojas.
 */
type Json = Record<string, unknown>;
type Rpc = { id?: string | number | null; method?: string; params?: Json };
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

const content = (value: unknown, isError = false) => ({ content: [value instanceof ToolImage ? { type: "image", data: value.data, mimeType: value.mimeType } : { type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], ...(isError ? { isError } : {}) });
const failed = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function handle(agent: Agent, raw: unknown): Promise<Json | null> {
  if (!isObject(raw)) return failed(null, -32600, "Pedido inválido.");
  const msg = raw as Rpc;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id ?? null, result });
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case "initialize":
      return ok({ protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "profitpilot-agentes", version: "1.0.0" } });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: toolsFor(agent.scopes).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call":
      try {
        return ok(content(await callAgentTool(agent, String(msg.params?.name ?? ""), isObject(msg.params?.arguments) ? msg.params.arguments : {})));
      } catch (e) {
        return ok(content(e instanceof Error ? e.message : "Erro.", true));
      }
    default:
      return failed(msg.id, -32601, "Método não suportado.");
  }
}

export async function POST(request: Request) {
  const agent = await agentFrom(request.headers.get("authorization"));
  if (!agent) return NextResponse.json({ error: "Não autorizado." }, { status: 401, ...NO_STORE });
  const body = (await request.json().catch(() => null)) as unknown;
  if (body == null) return NextResponse.json(failed(null, -32700, "JSON inválido."), { status: 400, ...NO_STORE });
  if (Array.isArray(body)) {
    const out: Json[] = [];
    for (const m of body.slice(0, 20)) {
      const r = await handle(agent, m);
      if (r) out.push(r);
    }
    return out.length ? NextResponse.json(out, NO_STORE) : new NextResponse(null, { status: 202 });
  }
  const out = await handle(agent, body);
  return out ? NextResponse.json(out, NO_STORE) : new NextResponse(null, { status: 202 });
}

export async function GET() {
  return new NextResponse(null, { status: 405 });
}
