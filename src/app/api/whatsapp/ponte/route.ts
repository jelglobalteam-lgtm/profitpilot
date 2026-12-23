import { after, NextResponse } from "next/server";
import { githubOidcKeys, jwtKid, verifyGithubOidc } from "@/lib/github-oidc";
import { WHATSAPP_OIDC_AUDIENCE, WHATSAPP_REPO, bridgeRequest } from "@/lib/whatsapp-bridge-core";
import { launchDue } from "@/lib/automation-launch";
import { runFailureChecksForBridge } from "@/lib/failure-checks";
import { handleBridgeRequest } from "@/lib/whatsapp-bridge";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Ponte WhatsApp (GitHub Actions -> app). Sem segredo partilhado: só aceita um token
 * OIDC do GitHub emitido para este repositório, o workflow whatsapp-ponte.yml e o ramo main.
 */
export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!token) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  let keys;
  try {
    keys = await githubOidcKeys(jwtKid(token));
  } catch {
    return NextResponse.json({ error: "Verificação indisponível." }, { status: 503 });
  }
  const v = verifyGithubOidc(token, keys, { audience: WHATSAPP_OIDC_AUDIENCE, ...WHATSAPP_REPO, events: [...WHATSAPP_REPO.events] });
  if (!v.ok) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = bridgeRequest.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });

  // As tarefas do Claude que a app lança: a ponte é o relógio, mesmo com a leitura do WhatsApp parada ou com erro.
  after(() => launchDue());

  const out = await handleBridgeRequest(parsed.data, String(v.claims.run_id ?? ""));
  // Controlo de falhas: corre no início de cada leitura, depois da resposta. Se não correr, a própria lista o diz.
  if (parsed.data.acao === "inicio") {
    after(() => runFailureChecksForBridge().catch((e) => console.error("[controlo de falhas]", e)));
  }
  return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
}
