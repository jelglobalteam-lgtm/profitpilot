import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { getWorkspaceRevision } from "@/lib/workspace-revision";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const POLL_MS = 15_000;
/** Fecha antes do limite do Vercel (300 s); o EventSource volta a ligar sozinho. */
const MAX_STREAM_MS = 270_000;

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const workspaceId = user.workspaceId;
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        let lastRev = "";
        let closed = false;

        const push = (rev: string, force = false) => {
          if (closed) return;
          if (force || rev !== lastRev) {
            lastRev = rev;
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ rev })}\n\n`),
            );
          } else {
            controller.enqueue(encoder.encode(": ping\n\n"));
          }
        };

        const tick = async () => {
          if (closed) return;
          try {
            const rev = await getWorkspaceRevision(workspaceId);
            push(rev);
          } catch {
            closed = true;
            clearInterval(timer);
            controller.close();
          }
        };

        const initial = await getWorkspaceRevision(workspaceId);
        push(initial, true);

        const timer = setInterval(() => {
          void tick();
        }, POLL_MS);

        const finish = () => {
          closed = true;
          clearInterval(timer);
          clearTimeout(stopper);
          try {
            controller.close();
          } catch {
            /* já fechado */
          }
        };
        const stopper = setTimeout(finish, MAX_STREAM_MS);
        request.signal.addEventListener("abort", finish);
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e) {
    return authErrorResponse(e);
  }
}
