"use client";

/* eslint-disable @next/next/no-img-element */

import { sizedImage } from "@/lib/collection-build/creatives";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { MAX_PIECES, MIN_PIECES } from "@/lib/collection-flow/creative-core";
import type { CompetitorStoreView } from "@/lib/competitor-stores-types";
import { cn } from "@/lib/utils";
import { bestSellersAction } from "../operacao/montagem/flow-actions";

const input = "mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent";
const secondary = "rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
const label = "block text-xs font-medium text-muted-foreground";

/** Os mais vendidos de um concorrente e «Criar com best sellers». */
export function BestSellers({ competitor: c, stores }: { competitor: CompetitorStoreView; stores: { id: string; name: string }[] }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [picked, setPicked] = useState<string[]>([]);
  const [pasted, setPasted] = useState("");
  const [store, setStore] = useState(stores[0]?.id ?? "");
  const [tag, setTag] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const links = [...picked, ...pasted.split(/\s+/).filter(Boolean)];
  const right = links.length >= MIN_PIECES && links.length <= MAX_PIECES;

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  const create = () =>
    start(async () => {
      const r = await bestSellersAction({ competitorId: c.id, storeId: store, links, tag, title });
      if (r.error || !r.buildId) setError(r.error ?? "A coleção não foi criada.");
      else router.push(`/operacao/montagem/${r.buildId}`);
    });

  return (
    <>
      <button type="button" className="mt-1 text-left text-xs font-medium text-accent hover:underline" onClick={() => setOpen(true)}>
        {c.bestSellerItems.length ? `Ver ${c.bestSellerItems.length} mais vendidos` : "Criar com best sellers"}
      </button>
      {open && (
        <dialog ref={dialog} onClose={() => setOpen(false)} aria-label={`Mais vendidos de ${c.name || c.competitorLink}`} className="m-auto max-h-[90vh] w-[min(56rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-border bg-background p-5 text-sm text-foreground backdrop:bg-black/50">
          <h2 className="text-base font-semibold">{c.name || c.competitorLink}</h2>
          <p className="mt-1 text-muted-foreground">
            {c.revenueMonthly != null ? `Fatura cerca de ${c.revenueMonthly.toLocaleString("pt-PT", { maximumFractionDigits: 0 })} € por mês (estimado). ` : ""}
            {c.dataKey ? `Dados de ${c.dataKey.split("-").reverse().join("/")}.` : "Ainda não há números desta loja."}
          </p>
          {c.bestSellerItems.length > 0 && (
            <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {c.bestSellerItems.map((b, i) => (
                <li key={b.link}>
                  <label className={cn("block rounded-lg border p-2", picked.includes(b.link) ? "border-accent" : "border-border", b.brand && "opacity-60")}>
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      <input type="checkbox" disabled={b.brand} checked={picked.includes(b.link)} onChange={() => setPicked((x) => (x.includes(b.link) ? x.filter((l) => l !== b.link) : [...x, b.link]))} />
                      {i + 1}.º{b.price ? ` · ${b.price.toLocaleString("pt-PT", { minimumFractionDigits: 2 })}` : ""}
                    </span>
                    {b.imageUrl && <img src={sizedImage(b.imageUrl, 320)} alt="" loading="lazy" className="mt-1 aspect-[4/5] w-full rounded-md object-cover" />}
                    <span className="mt-1 line-clamp-2">{b.title}</span>
                    {b.brand && <span className="text-xs font-medium text-warning">Marca própria da loja</span>}
                  </label>
                </li>
              ))}
            </ul>
          )}
          <label className={cn(label, "mt-4")}>Ou cole ligações de produtos, uma por linha<textarea className={cn(input, "min-h-16")} value={pasted} onChange={(e) => setPasted(e.target.value)} /></label>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className={label}>Loja nossa<select className={input} value={store} onChange={(e) => setStore(e.target.value)}>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label className={label}>Etiqueta<input className={input} value={tag} placeholder="AC040" onChange={(e) => setTag(e.target.value)} /></label>
            <label className={label}>Nome da coleção<input className={input} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          </div>
          {error && <p role="alert" className="mt-3 text-negative">{error}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-50" disabled={pending || !right || !store || !tag.trim() || !title.trim()} onClick={create}>{pending ? "A criar…" : "Criar com best sellers"}</button>
            <button type="button" className={secondary} onClick={() => dialog.current?.close()}>Fechar</button>
            <span className="text-muted-foreground">{links.length} de {MIN_PIECES} a {MAX_PIECES} peças</span>
          </div>
        </dialog>
      )}
    </>
  );
}
