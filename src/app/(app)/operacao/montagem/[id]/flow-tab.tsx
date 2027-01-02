"use client";

/* eslint-disable @next/next/no-img-element */

import { Copy, Download, ExternalLink, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { zipSync } from "fflate";
import { assetSrc, sizedImage } from "@/lib/collection-build/creatives";
import type { BuildView } from "@/lib/collection-build/views";
import { FORMATS, JOB_LABEL, MAX_IMAGES_PER_JOB, QUOTE_LABEL, requestProblem, type Format } from "@/lib/collection-flow/creative-core";
import type { FlowJob, FlowPiece, FlowView } from "@/lib/collection-flow/view";
import { cn } from "@/lib/utils";
import { TagList } from "../../../pesquisa/tag-list";
import { addPiecesAction, decideQuoteAction, jobAction, readPiecesAction, removePhotoAction, removePieceAction, requestCorrectionAction, requestCreativesAction, switchToManualAction, type FlowResult } from "../flow-actions";
import { fitUnder1MB } from "../shared";

const input = "w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent";
const primary = "inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-50";
const secondary = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50";
const card = "space-y-3 rounded-lg border border-border bg-surface p-4";
const label = "block text-xs font-medium text-muted-foreground";
const photoSrc = (pieceId: string, photoId: string, w?: number) => `/api/build-pieces/${pieceId}/photos?photo=${photoId}${w ? `&w=${w}` : ""}`;
const eur = (n: number) => n.toLocaleString("pt-PT", { style: "currency", currency: "EUR" });
const CHECK: Record<string, string> = { por_conferir: "Por conferir", passa: "Passa", rever: "Rever" };

export type FlowAct = (work: () => Promise<FlowResult>) => void;

/** Envia imagens uma a uma. Devolve o primeiro erro, com o nome da imagem. */
async function sendImages(url: string, files: File[]): Promise<string> {
  for (const f of files) {
    try {
      const form = new FormData();
      form.set("file", await fitUnder1MB(f, f.name));
      const r = await fetch(url, { method: "POST", body: form });
      if (!r.ok) return `${f.name}: ${((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "não foi guardada."}`;
    } catch (e) {
      return `${f.name}: ${e instanceof Error ? e.message : "não foi guardada."}`;
    }
  }
  return "";
}

function FileButton({ text, disabled, onFiles }: { text: string; disabled: boolean; onFiles: (f: File[]) => void }) {
  return (
    <label className={cn(secondary, "cursor-pointer focus-within:ring-2 focus-within:ring-accent", disabled && "pointer-events-none opacity-50")}>
      {text}
      <input type="file" accept="image/*" multiple className="sr-only" disabled={disabled} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) onFiles(f); }} />
    </label>
  );
}

function Piece({ p, can, busy, act, upload }: { p: FlowPiece; can: boolean; busy: boolean; act: FlowAct; upload: (url: string, f: File[]) => void }) {
  const [cost, setCost] = useState(String(p.quote.costEur ?? p.quote.offeredEur ?? ""));
  const value = Number(cost.replace(",", "."));
  return (
    <li className={card}>
      <div className="flex gap-3">
        {p.imageUrl && <img src={sizedImage(p.imageUrl, 160)} alt="" loading="lazy" className="h-20 w-16 shrink-0 rounded-md object-cover" />}
        <div className="min-w-0 flex-1">
          <p className="font-medium">{p.title}</p>
          <p className="text-sm text-muted-foreground">
            Cotação: {QUOTE_LABEL[p.quote.status] ?? p.quote.status}
            {p.quote.costEur != null && ` · ${eur(p.quote.costEur)}${p.quote.byName ? `, por ${p.quote.byName}` : ""}`}
            {p.quote.costEur == null && p.quote.offeredEur != null && ` · o fornecedor pede ${eur(p.quote.offeredEur)}`}
          </p>
          {p.quote.note && <p className="text-xs text-muted-foreground">{p.quote.note}</p>}
          <a href={p.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">Ver na origem <ExternalLink className="h-3 w-3" /></a>
        </div>
      </div>
      {p.photos.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {p.photos.map((f) => (
            <li key={f.id} className="relative">
              <img src={f.url && sizedImage(f.url, 160) !== f.url ? sizedImage(f.url, 160) : photoSrc(p.id, f.id, 160)} alt={`Fotografia do fornecedor de ${p.title}`} loading="lazy" className="h-16 w-16 rounded-md border border-border object-cover" />
              {can && (
                <button type="button" aria-label="Tirar fotografia" disabled={busy} onClick={() => act(() => removePhotoAction(p.id, f.id))} className="absolute -right-1.5 -top-1.5 rounded-full border border-border bg-surface p-0.5">
                  <X className="h-3 w-3" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {can && (
        <div className="flex flex-wrap items-end gap-2">
          <label className={cn(label, "w-28")}>Custo aceite (€)<input className={cn(input, "mt-1")} inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></label>
          <button type="button" className={secondary} disabled={busy || !(value > 0)} onClick={() => act(() => decideQuoteAction(p.id, value))}>Aceitar custo</button>
          <button type="button" className={secondary} disabled={busy} onClick={() => act(() => decideQuoteAction(p.id, null))}>Recusar</button>
          <FileButton text="Fotografias do fornecedor" disabled={busy} onFiles={(f) => upload(`/api/build-pieces/${p.id}/photos`, f)} />
          <button type="button" className={secondary} disabled={busy} onClick={() => { if (window.confirm(`Tirar «${p.title}» desta coleção?`)) act(() => removePieceAction(p.id)); }}>Tirar</button>
        </div>
      )}
    </li>
  );
}

function Job({ j, view, flow, busy, act, upload, setError }: { j: FlowJob; view: BuildView; flow: FlowView; busy: boolean; act: FlowAct; upload: (url: string, f: File[]) => void; setError: (e: string) => void }) {
  const [copied, setCopied] = useState(false);
  const open = j.status === "em_fila" || j.status === "falhou" || (j.status === "a_trabalhar" && j.manual);
  const byHand = j.status === "a_trabalhar" && j.manual;

  /** Fotografias do fornecedor e referência num só ficheiro, para anexar no assistente. */
  async function photos() {
    try {
      const files: Record<string, Uint8Array> = {};
      const add = async (name: string, url: string) => {
        const r = await fetch(url);
        if (!r.ok) throw new Error("Uma das fotografias não abriu.");
        const type = r.headers.get("content-type") ?? "";
        files[`${name}.${type.includes("png") ? "png" : type.includes("webp") ? "webp" : "jpg"}`] = new Uint8Array(await r.arrayBuffer());
      };
      let n = 0;
      for (const p of flow.pieces.filter((x) => j.pieceIds.includes(x.id))) {
        n++;
        for (const [i, f] of p.photos.entries()) await add(`peca-${n}-foto-${i + 1}`, photoSrc(p.id, f.id));
      }
      const ref = view.assets.find((a) => a.id === j.referenceAssetId);
      if (ref) await add(j.correction ? "imagem-a-corrigir" : "referencia", assetSrc(ref));
      const url = URL.createObjectURL(new Blob([zipSync(files) as BlobPart], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${view.tag}-fotografias.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "As fotografias não foram descarregadas.");
    }
  }

  return (
    <li className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">{j.correction ? "Correção" : `${j.count} ${j.count === 1 ? "imagem" : "imagens"}`} · {j.formats.join(", ")}</p>
        <p className="text-sm text-muted-foreground">{JOB_LABEL[j.status]} · {j.delivered} de {j.count}{j.by && ` · pedido por ${j.by}`}{j.doneBy && ` · feito por ${j.doneBy}`}</p>
      </div>
      {j.note && <p className="text-sm text-muted-foreground">{j.note}</p>}
      {j.error && <p className="text-sm text-warning">{j.error}</p>}
      {flow.canApprove && open && (
        <div className="flex flex-wrap gap-2">
          {!byHand && <button type="button" className={secondary} disabled={busy} onClick={() => act(() => jobAction(j.id, "take"))}>Fazer eu</button>}
          {byHand && (
            <>
              <button type="button" className={secondary} onClick={() => navigator.clipboard.writeText(j.prompt).then(() => setCopied(true), () => setError("Não foi possível copiar o pedido."))}><Copy className="h-3.5 w-3.5" />{copied ? "Copiado" : "Copiar pedido"}</button>
              <button type="button" className={secondary} onClick={() => void photos()}><Download className="h-3.5 w-3.5" />Fotografias para anexar</button>
              <FileButton text="Carregar imagens feitas" disabled={busy || j.delivered >= j.count} onFiles={(f) => upload(`/api/agent-jobs/${j.id}/images`, f)} />
              <button type="button" className={primary} disabled={busy || !j.delivered} onClick={() => act(() => jobAction(j.id, "finish"))}>Terminar</button>
            </>
          )}
          <button type="button" className={secondary} disabled={busy} onClick={() => act(() => jobAction(j.id, "cancel"))}>Cancelar pedido</button>
        </div>
      )}
    </li>
  );
}

function Generated({ a, can, busy, act }: { a: BuildView["assets"][number]; can: boolean; busy: boolean; act: FlowAct }) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <li className="space-y-2 rounded-lg border border-border bg-surface p-2">
      <img src={assetSrc(a, 400)} alt={a.originalName} loading="lazy" className="aspect-square w-full rounded-md bg-muted object-contain" />
      <p className={cn("text-xs", a.check === "rever" ? "font-medium text-warning" : "text-muted-foreground")}>Conferência: {CHECK[a.check] ?? "—"}{a.checkNote && `. ${a.checkNote}`}</p>
      {can && note == null && <button type="button" className={cn(secondary, "w-full")} onClick={() => setNote(a.checkNote)}>Pedir correção</button>}
      {can && note != null && (
        <div className="space-y-2">
          <textarea aria-label="O que mudar" className={cn(input, "min-h-16")} value={note} placeholder="O que mudar" onChange={(e) => setNote(e.target.value)} />
          <div className="flex gap-2">
            <button type="button" className={secondary} disabled={busy || !note.trim()} onClick={() => act(async () => { const r = await requestCorrectionAction(a.id, note); if (!r.error) setNote(null); return r; })}>Pedir</button>
            <button type="button" className={secondary} onClick={() => setNote(null)}>Cancelar</button>
          </div>
        </div>
      )}
    </li>
  );
}

function RequestForm({ view, flow, busy, act }: { view: BuildView; flow: FlowView; busy: boolean; act: FlowAct }) {
  const references = view.assets.filter((a) => a.kind === "reference");
  const [picked, setPicked] = useState<string[]>(flow.pieces.length <= 4 ? flow.pieces.map((p) => p.id) : []);
  const [reference, setReference] = useState(references[0]?.id ?? "");
  const [formats, setFormats] = useState<Format[]>(["1:1", "4:5"]);
  const [count, setCount] = useState("10");
  const [style, setStyle] = useState("");
  const [note, setNote] = useState("");
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const bad = requestProblem({
    pieces: flow.pieces.filter((p) => picked.includes(p.id)).map((p) => ({ title: p.title, quote: p.quote.status, photos: p.photos.length })), formats, count: Number(count), hasReference: Boolean(reference),
  });
  return (
    <div className={card}>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <legend className={label}>Peças a juntar (2 a 4)</legend>
        {flow.pieces.map((p) => <label key={p.id} className="flex items-center gap-2"><input type="checkbox" checked={picked.includes(p.id)} onChange={() => setPicked((x) => toggle(x, p.id))} />{p.title}</label>)}
      </fieldset>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <legend className={label}>Formatos</legend>
        {(Object.keys(FORMATS) as Format[]).map((f) => <label key={f} className="flex items-center gap-2"><input type="checkbox" checked={formats.includes(f)} onChange={() => setFormats((x) => toggle(x, f))} />{f}</label>)}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>Quantas imagens (até {MAX_IMAGES_PER_JOB})<input className={cn(input, "mt-1")} type="number" min={1} max={MAX_IMAGES_PER_JOB} value={count} onChange={(e) => setCount(e.target.value)} /></label>
        <label className={label}>
          Anúncio de referência
          <select className={cn(input, "mt-1")} value={reference} onChange={(e) => setReference(e.target.value)}>
            <option value="">Nenhum</option>
            {references.map((r, i) => <option key={r.id} value={r.id}>{r.originalName || `Referência ${i + 1}`}</option>)}
          </select>
        </label>
        <label className={label}>Estilo<input className={cn(input, "mt-1")} value={style} maxLength={500} placeholder="Rua, luz natural, homem de 40 anos" onChange={(e) => setStyle(e.target.value)} /></label>
        <label className={label}>Notas<input className={cn(input, "mt-1")} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} /></label>
      </div>
      <button type="button" className={primary} disabled={busy || Boolean(bad)} onClick={() => act(() => requestCreativesAction({ buildId: view.id, pieceIds: picked, referenceAssetId: reference, formats, count: Number(count), style, note }))}>{flow.creativeBy.name ? `Pedir ao ${flow.creativeBy.name}` : "Criar pedido"}</button>
      {!flow.creativeBy.connected && <p className="text-sm text-muted-foreground">{flow.creativeBy.name ? `O ${flow.creativeBy.name} ainda não está ligado à app.` : "Nenhum assistente está escolhido para os criativos."} Crie o pedido e carregue em «Fazer eu».</p>}
      {bad && <p className="text-sm text-muted-foreground">{bad}</p>}
    </div>
  );
}

/** Coleção com aprovação: peças, cotações, fotografias e pedidos de criativos. */
export function FlowTab({ view, flow }: { view: BuildView; flow: FlowView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const busy = pending || sending;
  const act: FlowAct = (work) =>
    start(async () => {
      const r = await work();
      setError(r.error ?? "");
      router.refresh();
    });
  const upload = (url: string, files: File[]) => {
    setSending(true);
    setError("");
    void sendImages(url, files).then((e) => {
      setError(e);
      setSending(false);
      router.refresh();
    });
  };
  const generated = view.assets.filter((a) => a.generated && a.state !== "discarded");
  const can = flow.canApprove;
  return (
    <div className="space-y-6">
      <TagList tags={flow.tags} />
      {!can && <p className="text-sm text-muted-foreground">Só consulta: precisa da permissão «Aprovar coleções».</p>}
      {error && <p role="alert" className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{error}</p>}
      {sending && <p className="text-sm text-muted-foreground" aria-live="polite">A guardar as imagens…</p>}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Peças ({flow.pieces.length})</h2>
          {can && view.sources.length > 0 && <Link href={`/operacao/montagem/${view.id}/pormenores`} className="ml-auto text-sm text-muted-foreground hover:text-foreground hover:underline">Copiar pormenores da página</Link>}
          {can && flow.unread && <button type="button" className={secondary} disabled={busy} onClick={() => act(() => readPiecesAction(view.id))}>{pending ? "A ler…" : "Ler as peças da origem"}</button>}
        </div>
        <ul className="grid gap-3 lg:grid-cols-2">{flow.pieces.map((p) => <Piece key={p.id} p={p} can={can} busy={busy} act={act} upload={upload} />)}</ul>
        {can && flow.available.length > 0 && (
          <details className={card}>
            <summary className="cursor-pointer text-sm font-medium">Juntar peças da origem ({flow.available.length})</summary>
            <ul className="mt-3 grid max-h-96 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-4 lg:grid-cols-6">
              {flow.available.map((p) => (
                <li key={p.key}>
                  <label className={cn("block cursor-pointer rounded-lg border p-1.5 text-xs", picked.includes(p.key) ? "border-accent" : "border-border")}>
                    <input type="checkbox" className="mb-1" checked={picked.includes(p.key)} onChange={() => setPicked((x) => (x.includes(p.key) ? x.filter((k) => k !== p.key) : [...x, p.key]))} />
                    {p.imageUrl && <img src={sizedImage(p.imageUrl, 320)} alt="" loading="lazy" className="aspect-[4/5] w-full rounded-md object-cover" />}
                    <span className="mt-1 line-clamp-2">{p.title}</span>
                  </label>
                </li>
              ))}
            </ul>
            <button type="button" className={cn(primary, "mt-3")} disabled={busy || !picked.length} onClick={() => act(async () => { const r = await addPiecesAction(view.id, picked); if (!r.error) setPicked([]); return r; })}>Juntar {picked.length || ""}</button>
          </details>
        )}
      </section>

      {can && flow.pieces.length > 0 && !view.creativesOkAt && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Pedir criativos</h2>
          <RequestForm key={flow.pieces.map((p) => p.id).join()} view={view} flow={flow} busy={busy} act={act} />
        </section>
      )}

      {flow.jobs.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Pedidos de criativos</h2>
          <ul className="space-y-3">{flow.jobs.map((j) => <Job key={j.id} j={j} view={view} flow={flow} busy={busy} act={act} upload={upload} setError={setError} />)}</ul>
        </section>
      )}

      {generated.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Imagens dos pedidos</h2>
          <p className="text-sm text-muted-foreground">Escolha as que ficam no separador Criativos.</p>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{generated.map((a) => <Generated key={a.id} a={a} can={can && !view.creativesOkAt} busy={busy} act={act} />)}</ul>
        </section>
      )}

      {can && !flow.publication && (
        <section className={card}>
          <h2 className="text-sm font-semibold">Prefere fazer à mão?</h2>
          <p className="text-sm text-muted-foreground">Esta coleção passa para o processo de sempre: importar, escolher os criativos e marcar como publicada. As ligações e as imagens ficam cá.</p>
          <button
            type="button"
            className={secondary}
            disabled={busy || flow.drafts.running}
            onClick={() => {
              const drafts = flow.drafts.done ? ` Os ${flow.drafts.done} rascunhos já criados ficam na loja: tem de os ativar na Shopify.` : "";
              if (window.confirm(`Fazer esta coleção à mão? Os pedidos de criativos por acabar são cancelados e deixa de haver aprovação final, custo mínimo e envio à agência pela app. A importação publica logo os produtos, e traz todos os das ligações, não só as peças escolhidas.${drafts} Não dá para voltar atrás.`)) act(() => switchToManualAction(view.id));
            }}
          >
            Fazer à mão
          </button>
        </section>
      )}
    </div>
  );
}
