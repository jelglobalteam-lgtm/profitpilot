"use client";

import { Copy, ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { isShot, previewDoc, themeCode } from "@/lib/page-details/core";
import type { DetailView, DetailsView } from "@/lib/page-details/service";
import { cn } from "@/lib/utils";
import { fitUnder1MB } from "../../shared";
import { decideAction, markAction, unmarkAction } from "./actions";

const secondary = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50";
const primary = "inline-flex items-center justify-center rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50";
const STATUS: Record<string, string> = { assinalado: "À espera do assistente", proposta: "Proposta para ver", aprovado: "Aprovado" };
type FromPage = { pp?: number; type?: string; selector?: string; was?: string; hint?: string; width?: number; height?: number; view?: number; shape?: unknown };

/** Um toque na página do concorrente assinala o bloco; outro tira. Nada aqui é obrigatório. */
export function DetailsClient({ view }: { view: DetailsView }) {
  const router = useRouter();
  const frame = useRef<HTMLIFrameElement>(null);
  const [key, setKey] = useState(view.details[0]?.productKey ?? view.products[0]?.key ?? "");
  const [marking, setMarking] = useState(true);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(0);
  const [copied, setCopied] = useState("");
  const product = view.products.find((p) => p.key === key);
  const here = view.details.filter((d) => d.productKey === key && !isShot(d.selector));
  const selectors = here.map((d) => d.selector).join("\n");

  const say = (m: object) => frame.current?.contentWindow?.postMessage({ pp: 1, ...m }, "*");
  const act = async (work: () => Promise<{ error?: string }>) => {
    setBusy((n) => n + 1);
    const r = await work().catch(() => ({ error: "Não ficou guardado. Tente outra vez." }));
    setBusy((n) => n - 1);
    setError(r.error ?? "");
    // Com erro, a página volta a mostrar só o que está mesmo guardado.
    if (r.error) say({ type: "marks", list: selectors.split("\n").filter(Boolean) });
    router.refresh();
  };

  useEffect(() => {
    const onMessage = (ev: MessageEvent<FromPage>) => {
      // A página é de outra loja: só conta o que vem desta moldura, e o servidor confere tudo outra vez.
      if (ev.source !== frame.current?.contentWindow || ev.data?.pp !== 1) return;
      const m = ev.data;
      if (m.type === "failed") setState("failed");
      if (m.type === "ready") {
        setState("ready");
        say({ type: "mode", marking });
        say({ type: "marks", list: selectors.split("\n").filter(Boolean) });
      }
      if (m.type === "mark" && m.selector) {
        const { selector, was, hint, width, height, view: seen, shape } = m;
        void act(() => markAction({ buildId: view.buildId, productKey: key, selector, was, hint, width, height, view: seen, shape }));
      }
      if (m.type === "unmark" && m.selector) {
        const selector = m.selector;
        void act(() => unmarkAction(view.buildId, key, selector));
      }
    };
    addEventListener("message", onMessage);
    return () => removeEventListener("message", onMessage);
  });
  useEffect(() => say({ type: "mode", marking }), [marking]);
  useEffect(() => say({ type: "marks", list: selectors.split("\n").filter(Boolean) }), [selectors]);

  const sendShot = (file: File) => act(async () => {
    const form = new FormData();
    form.set("file", await fitUnder1MB(file, file.name));
    form.set("buildId", view.buildId);
    form.set("productKey", key);
    const r = await fetch("/api/page-details", { method: "POST", body: form });
    return r.ok ? {} : { error: ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "A captura não foi guardada." };
  });
  const remove = (d: DetailView) => act(() => unmarkAction(view.buildId, d.productKey, d.selector));
  const copy = async (d: DetailView) => {
    await navigator.clipboard.writeText(themeCode(d)).then(() => setCopied(d.id), () => setError("O navegador não deixou copiar."));
  };

  if (!view.products.length) return <p className="rounded-lg border border-border bg-surface px-4 py-8 text-center text-sm">Esta coleção não tem produtos do concorrente para mostrar.</p>;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Copiar pormenores</h1>
        <p className="text-sm text-muted-foreground">{view.title}. Toque no que quer copiar; toque outra vez para tirar. É opcional: sem nada assinalado, a coleção segue com a nossa página.</p>
      </div>
      {error && <p role="alert" className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{error}</p>}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,430px)_minmax(0,1fr)]">
        <section className="space-y-2">
          <label className="block text-xs font-medium text-muted-foreground">
            Produto
            <select className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" value={key} onChange={(e) => { setKey(e.target.value); setState("loading"); }}>
              {view.products.map((p) => <option key={p.key} value={p.key}>{p.title}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-pressed={marking} className={cn(secondary, marking && "border-accent text-accent")} onClick={() => setMarking(true)}>Assinalar</button>
            <button type="button" aria-pressed={!marking} className={cn(secondary, !marking && "border-accent text-accent")} onClick={() => setMarking(false)}>Mexer na página</button>
            <span className="text-xs text-muted-foreground" aria-live="polite">{busy ? "A guardar…" : state === "loading" ? "A abrir a página…" : ""}</span>
          </div>
          <iframe
            ref={frame} key={key} title="Página do concorrente" sandbox="allow-scripts" referrerPolicy="no-referrer"
            src={`/api/page-mirror?build=${view.buildId}&key=${encodeURIComponent(key)}`}
            className="h-[70vh] w-full rounded-lg border border-border bg-white"
          />
          {state === "failed" && <p className="text-sm text-warning">Esta loja não deixa abrir a página aqui. Carregue uma captura de ecrã do que quer copiar.</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
          <label className={cn(secondary, "cursor-pointer focus-within:ring-2 focus-within:ring-accent", busy > 0 && "pointer-events-none opacity-50")}>
            Carregar captura de ecrã
            <input type="file" accept="image/*" className="sr-only" disabled={busy > 0} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void sendShot(f); }} />
          </label>
          {product && <a href={product.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-accent hover:underline">Ver na loja <ExternalLink className="h-3 w-3" /></a>}
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Assinalados ({view.details.length})</h2>
          {!view.details.length && <p className="text-sm text-muted-foreground">Nada assinalado.</p>}
          <ul className="space-y-3">
            {view.details.map((d) => (
              <li key={d.id} className="space-y-3 rounded-lg border border-border bg-surface p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-medium">{d.label}</p>
                  <p className="text-xs text-muted-foreground">{STATUS[d.status]}{d.approvedBy && ` por ${d.approvedBy}`}</p>
                </div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {isShot(d.selector) && <img src={`/api/page-details?id=${d.id}`} alt="Captura do que se quer copiar" loading="lazy" className="max-h-64 rounded-md border border-border object-contain" />}
                {d.html && <iframe title={`Proposta: ${d.label}`} sandbox="" srcDoc={previewDoc(d)} className="h-80 w-full rounded-md border border-border bg-white" />}
                {d.note && <p className="text-sm text-muted-foreground">{d.note}</p>}
                <div className="flex flex-wrap gap-2">
                  {d.status === "proposta" && <button type="button" className={primary} disabled={busy > 0} onClick={() => act(() => decideAction(view.buildId, d.id, true, d.html))}>Aprovar</button>}
                  {d.status === "aprovado" && <button type="button" className={primary} onClick={() => copy(d)}><Copy className="mr-1.5 h-3.5 w-3.5" />{copied === d.id ? "Copiado" : "Copiar código"}</button>}
                  {d.status !== "assinalado" && <button type="button" className={secondary} disabled={busy > 0} onClick={() => act(() => decideAction(view.buildId, d.id, false, ""))}>Pedir outra</button>}
                  {d.productKey === key && !isShot(d.selector) && state === "ready" && <button type="button" className={secondary} onClick={() => say({ type: "show", selector: d.selector })}>Mostrar</button>}
                  {d.productKey === key && !isShot(d.selector) && state === "ready" && d.status === "assinalado" && (
                    <>
                      <button type="button" className={secondary} disabled={busy > 0} onClick={() => say({ type: "bigger", selector: d.selector })}>Maior</button>
                      <button type="button" className={secondary} disabled={busy > 0} onClick={() => say({ type: "smaller", selector: d.selector })}>Menor</button>
                    </>
                  )}
                  <button type="button" className={secondary} disabled={busy > 0} onClick={() => remove(d)}>Tirar</button>
                </div>
                {d.status === "aprovado" && <p className="text-xs text-muted-foreground">Cole num bloco «Liquid personalizado», numa cópia da nossa página de produto, e troque os textos entre parênteses retos pelos nossos.</p>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
