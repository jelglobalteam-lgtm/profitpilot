import { AuthError, requireUser } from "@/lib/require-auth";
import { MIRROR_CSP, mirrorHtml } from "@/lib/page-details/core";
import { PICKER } from "@/lib/page-details/picker";
import { mirrorPage } from "@/lib/page-details/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// O middleware deixa esta resposta com a sua própria política: abre isolada, e só dentro da app.
const headers = { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": MIRROR_CSP, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" };

/** Página de produto do concorrente (?build=…&key=…). O endereço sai sempre das origens da coleção, nunca do pedido. */
export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const q = new URL(request.url).searchParams;
    const page = await mirrorPage(user, q.get("build") ?? "", q.get("key") ?? "");
    return new Response(mirrorHtml(page.html, page.url, PICKER), { headers });
  } catch (e) {
    const text = e instanceof Error ? e.message : "A página não abriu.";
    const body = `<!doctype html><meta charset="utf-8"><p style="font:16px system-ui;padding:24px">${text.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"))}</p><script>parent.postMessage({pp:1,type:"failed"},"*")</script>`;
    return new Response(body, { status: e instanceof AuthError ? 401 : 502, headers });
  }
}
