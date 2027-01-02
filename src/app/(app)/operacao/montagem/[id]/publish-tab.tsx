"use client";

/* eslint-disable @next/next/no-img-element */

import { ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { FlowView } from "@/lib/collection-flow/view";
import { cn } from "@/lib/utils";
import { approvePublicationAction, createDraftsAction, publicationPreviewAction, raisePricesAction, resumePublicationAction, type FlowResult, type PublicationPreview } from "../flow-actions";

const primary = "inline-flex items-center justify-center rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-50";
const secondary = "inline-flex items-center justify-center rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
const card = "space-y-3 rounded-lg border border-border bg-surface p-4";

function Product({ p, money }: { p: PublicationPreview["products"][number]; money: (n: number) => string }) {
  const low = p.floor != null && p.price < p.floor;
  return (
    <li className={card}>
      <div className="flex gap-3">
        {p.image ? <img src={p.image} alt="" loading="lazy" className="h-28 w-[5.5rem] shrink-0 rounded-md object-cover" /> : <div className="h-28 w-[5.5rem] shrink-0 rounded-md bg-muted" />}
        <div className="min-w-0 space-y-1 text-sm">
          <p className="font-medium">{p.title}</p>
          <p className="tabular-nums">
            <span className={cn("font-semibold", low && "text-negative")}>{money(p.price)}{p.priceMax > p.price && ` a ${money(p.priceMax)}`}</span>
            {p.compareAt != null && <s className="ml-2 text-muted-foreground">{money(p.compareAt)}</s>}
          </p>
          <p className="text-muted-foreground">{p.costEur == null ? "Custo por aceitar" : `Custo ${p.costEur.toLocaleString("pt-PT", { style: "currency", currency: "EUR" })} · margem ${money(p.margin ?? 0)} · mínimo ${money(p.floor ?? 0)}`}</p>
          <p className="text-muted-foreground">{p.photos} {p.photos === 1 ? "fotografia" : "fotografias"}{p.options && ` · ${p.options}`}</p>
          {p.previewUrl && <a href={p.previewUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">{p.live ? "Ver na loja" : "Pré-visualizar"} <ExternalLink className="h-3 w-3" /></a>}
        </div>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Ler o texto</summary>
        {p.seoTitle && <p className="mt-2 text-muted-foreground">Título no Google: {p.seoTitle}</p>}
        <p className="mt-2 whitespace-pre-line">{p.text || "Sem descrição."}</p>
      </details>
    </li>
  );
}

/** Rascunhos, sim final e publicação. O que aqui se vê é lido na loja nesse momento. */
export function PublishTab({ buildId, flow }: { buildId: string; flow: FlowView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<PublicationPreview | null>(null);
  const { drafts: d, publication: pub, canApprove: can } = flow;
  const waiting = d.running || Boolean(pub?.busy);

  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [waiting, router]);

  const act = (work: () => Promise<FlowResult>, reload = false) =>
    start(async () => {
      const r = await work();
      setError(r.error ?? "");
      if (reload) {
        const next = await publicationPreviewAction(buildId);
        setPreview(next.preview ?? null);
        if (next.error) setError(next.error);
      } else setPreview(null);
      router.refresh();
    });
  const look = () => act(async () => ({ ok: true }), true);
  const money = (n: number) => n.toLocaleString("pt-PT", { style: "currency", currency: preview?.currency || "EUR" });

  if (pub?.status === "publicada")
    return (
      <div className={card}>
        <p className="font-medium">Publicada a {new Date(pub.at).toLocaleString("pt-PT")}, com o sim de {pub.byName}.</p>
        <a href={pub.pageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-accent hover:underline">Abrir a página da coleção <ExternalLink className="h-3 w-3" /></a>
      </div>
    );

  return (
    <div className="space-y-6">
      {!can && <p className="text-sm text-muted-foreground">Só consulta: precisa da permissão «Aprovar coleções».</p>}
      {error && <p role="alert" className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{error}</p>}

      <section className={card}>
        <h2 className="text-sm font-semibold">Rascunhos: {d.done} de {d.total}</h2>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {d.running ? d.message || "A criar os rascunhos…" : d.waiting ? `${d.waiting} ${d.waiting === 1 ? "produto precisa" : "produtos precisam"} de tradução ou de tirar alguma coisa do texto. Quando os textos estiverem prontos, isto continua sozinho.` : `Ficam na loja sem ninguém os ver, ${d.sourcePhotos ? "" : "com as fotografias do fornecedor e "}com o texto da origem, sem o nome da outra loja nem tabelas de tamanhos.`}
        </p>
        {d.sourcePhotos && <p className="text-sm text-warning">Há peças sem fotografias do fornecedor: o rascunho leva as da loja de origem.</p>}
        {d.errors.map((e) => <p key={e.title} className="text-sm text-warning">{e.title}: {e.error}</p>)}
        {can && !pub && (!d.ready || d.done < d.total) && <button type="button" className={secondary} disabled={pending || d.running || !d.total} onClick={() => act(() => createDraftsAction(buildId))}>{d.done || d.errors.length || d.waiting ? "Continuar" : "Criar rascunhos"}</button>}
      </section>

      {pub && (
        <section className={card}>
          <p className="text-sm font-medium">{pub.busy ? "A publicar…" : "A publicação ficou a meio."}</p>
          {pub.error && <p className="text-sm text-warning">{pub.error}</p>}
          {can && !pub.busy && <button type="button" className={secondary} disabled={pending} onClick={() => act(() => resumePublicationAction(buildId))}>{pending ? "A publicar…" : "Continuar a publicação"}</button>}
        </section>
      )}

      {can && d.done > 0 && !d.running && !pub?.busy && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Aprovar publicação{preview?.collection && ` · ${preview.collection}`}</h2>
            <button type="button" className={secondary} disabled={pending} onClick={look}>{pending ? "Um momento…" : preview ? "Ler outra vez" : "Ver tudo antes de publicar"}</button>
          </div>
          {preview && (
            <>
              {preview.problems.length > 0 && (
                <div className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
                  <p className="font-medium">Ainda não se pode publicar</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">{preview.problems.map((x) => <li key={x}>{x}</li>)}</ul>
                  {preview.belowFloor && !pub && <button type="button" className={cn(secondary, "mt-3 bg-surface")} disabled={pending} onClick={() => act(() => raisePricesAction(buildId), true)}>Subir os preços para o mínimo</button>}
                </div>
              )}
              <p className={cn("text-sm", preview.check?.result === "rever" ? "text-warning" : "text-muted-foreground")}>
                {!preview.check ? "Estes rascunhos ainda não foram conferidos." : `Conferência: ${preview.check.result === "passa" ? "passa" : "rever"}${preview.check.note ? `. ${preview.check.note}` : ""}${preview.check.current ? "" : " (o conteúdo mudou desde essa conferência)"}`}
              </p>
              <ul className="grid gap-3 lg:grid-cols-2">{preview.products.map((p) => <Product key={p.id} p={p} money={money} />)}</ul>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className={primary} disabled={pending || preview.problems.length > 0} onClick={() => { if (window.confirm(`Publicar ${preview.products.length} ${preview.products.length === 1 ? "produto" : "produtos"} na loja, à vista dos clientes?`)) act(() => approvePublicationAction(buildId, preview.digest)); }}>{pending ? "A publicar…" : "Aprovar e publicar"}</button>
                <span className="text-sm text-muted-foreground">Se alguma coisa mudar na loja entretanto, a app volta a pedir o sim.</span>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
