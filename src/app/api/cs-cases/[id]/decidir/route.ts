import { NextResponse } from "next/server";
import { decideCsCaseAction } from "@/app/(app)/operacao/atendimento/actions";

export const dynamic = "force-dynamic";
/** O ensaio do envio automático corre depois da resposta (after()). */
export const maxDuration = 120;

/**
 * Grava a decisão de um caso. É a mesma decideCsCaseAction, com as mesmas verificações; só muda o caminho: um pedido próprio
 * não depende do router do Next e continua a funcionar numa página aberta antes de uma publicação.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  // Só a própria app: a mesma proteção que o Next dá às ações (origem igual ao endereço).
  const origin = request.headers.get("origin");
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host"))?.split(",")[0].trim();
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== host) return NextResponse.json({ error: "Pedido recusado." }, { status: 403 });
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  try {
    const { id } = await ctx.params;
    // Os campos são validados na ação (zod).
    return NextResponse.json(await decideCsCaseAction({ ...(body as Parameters<typeof decideCsCaseAction>[0]), caseId: id }));
  } catch (e) {
    if (String((e as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT")) {
      return NextResponse.json({ error: "A sua sessão terminou e nada foi gravado. Entre de novo na app." }, { status: 401 });
    }
    console.error("[decisão de um caso]", e);
    // Pode ter falhado depois de gravar: não se diz que não ficou.
    return NextResponse.json({ error: "Não foi possível confirmar se ficou gravado. Atualize a página antes de tentar de novo." }, { status: 500 });
  }
}
