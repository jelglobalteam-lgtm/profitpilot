"use client";

import { Check, ChevronLeft, ChevronRight, CircleHelp, ExternalLink, ImageOff, PackageCheck, Search, Undo2, X, type LucideIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useEffectEvent, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { TAP_PRESS } from "@/lib/ui-press";
import { cn } from "@/lib/utils";
import { eur } from "@/lib/cost-guard-core";
import type { CsCaseView } from "@/lib/cs-types";
import {
  MAX_DISPUTE_PHOTOS,
  VERDICT_LABEL,
  WHOLE_ORDER,
  orderOfPart,
  photoCount,
  wrongItemMessage,
  type CompareItem,
  type ComparePart,
  type DisputeLine,
  type DisputeSolution,
  type PhotoCheck,
  type PhotoVerdict,
} from "@/lib/photo-check-core";
import { openDisputeAction, previewDisputeAction, savePhotoCheckAction, type DisputePreview, type DisputeRequest } from "./photo-check-actions";
import { mergePhotos, needsOtherEmails, sizedSiteImage, type ClientMail, type ShownPhoto } from "@/lib/email-photos-core";
import { rereadEmailPhotos, retryEmailPhotos, useEmailPhotos } from "./use-email-photos";
import { PhotoViewer, type ViewerPhoto } from "./photo-viewer";

type Goods = { items: CompareItem[]; others: ComparePart[]; partsError: string };
/** undefined: ainda a carregar. */
type Load<T> = { data?: T; error?: string } | undefined;
/** Por onde a janela abre: a comparação, ou a disputa já com o pedido escolhido. */
export type CompareStart = "comparar" | DisputeSolution;
type Step = "comparar" | "disputa" | "confirmar" | "feito";

const BTN = cn("inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-medium disabled:opacity-50", TAP_PRESS);
const PRIMARY = cn(BTN, "bg-accent text-accent-foreground");
const SECONDARY = cn(BTN, "border border-border bg-surface hover:bg-muted");
const MARK: Record<PhotoVerdict, { icon: LucideIcon; tone: string; label: string }> = {
  igual: { icon: Check, tone: "text-positive", label: "É o mesmo" },
  diferente: { icon: X, tone: "text-negative", label: "Não é o mesmo" },
  duvida: { icon: CircleHelp, tone: "text-warning", label: "Não dá para dizer" },
};

/** Procurar nos outros emails pode abrir vários: dá-se mais tempo do que a uma fotografia. */
const SEARCH_MS = 40_000;

async function load<T>(url: string, ms?: number): Promise<{ data?: T; error?: string }> {
  try {
    const r = await fetch(url, ms ? { signal: AbortSignal.timeout(ms) } : undefined);
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    return r.ok ? { data: j } : { error: j.error || "Não foi possível carregar." };
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") return { error: "A caixa de email está a demorar demasiado a responder." };
    return { error: "Não foi possível carregar. Veja a ligação à internet." };
  }
}

/** Um lado da comparação: a imagem, as setas quando há mais do que uma, e toque para ampliar. */
function Side({ title, photos, index, onIndex, onZoom, empty, short }: { /** Com a escolha do artigo por cima, a imagem encolhe para as setas caberem no ecrã. */ short: boolean; title: string; photos: ViewerPhoto[]; index: number; onIndex: (i: number) => void; onZoom: () => void; empty: ReactNode }) {
  const touchX = useRef<number | null>(null);
  const total = photos.length;
  const photo = photos[Math.min(index, total - 1)];
  const go = (step: number) => onIndex((index + step + total) % total);
  const arrow = cn("flex size-11 items-center justify-center rounded-full border border-border bg-surface hover:bg-muted", TAP_PRESS);
  return (
    <section aria-label={title} className="min-w-0 space-y-2">
      <h3 className="text-[13px] font-semibold">{title}</h3>
      <div
        className={cn("flex items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40", short ? "h-[25dvh] sm:h-[38dvh]" : "h-[40dvh] sm:h-[50dvh]")}
        onTouchStart={(e) => (touchX.current = e.touches[0]?.clientX ?? null)}
        onTouchEnd={(e) => {
          const x0 = touchX.current;
          const x1 = e.changedTouches[0]?.clientX;
          touchX.current = null;
          if (total > 1 && x0 != null && x1 != null && Math.abs(x1 - x0) > 40) go(x1 < x0 ? 1 : -1);
        }}
      >
        {photo ? (
          <button type="button" onClick={onZoom} aria-label={`Ampliar: ${title}, fotografia ${index + 1}`} className="flex h-full w-full items-center justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img key={photo.src} src={photo.src} alt={photo.name} className="max-h-full max-w-full object-contain" />
          </button>
        ) : (
          <div className="p-3 text-center text-sm text-muted-foreground">{empty}</div>
        )}
      </div>
      {/* A linha fica sempre reservada, para os dois lados não saltarem. */}
      <div className="flex min-h-11 items-center justify-center gap-2">
        {total > 1 && (
          <>
            <button type="button" onClick={() => go(-1)} className={arrow} aria-label={`${title}: fotografia anterior`}>
              <ChevronLeft aria-hidden className="size-5" />
            </button>
            <span className="min-w-10 text-center text-sm tabular-nums" aria-live="polite">
              {index + 1} de {total}
            </span>
            <button type="button" onClick={() => go(1)} className={arrow} aria-label={`${title}: fotografia seguinte`}>
              <ChevronRight aria-hidden className="size-5" />
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function Loading({ children }: { children: ReactNode }) {
  return (
    <span role="status" className="motion-safe:animate-pulse">
      {children}
    </span>
  );
}

function PhotosFailed({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div role="alert" className="space-y-2">
      <p>{error}</p>
      <button type="button" onClick={onRetry} className={cn(SECONDARY, "text-foreground")}>
        Tentar outra vez
      </button>
    </div>
  );
}

/**
 * As fotografias do cliente ao lado das do site, antes de aprovar o email (pedido do Emanuel, 27/12/2026). Se não for o
 * mesmo artigo, segue-se a disputa na PrimeFlow, com reenvio ou reembolso. Nada chega à Mia sem o último passo.
 */
export function PhotoCompare({ c, isOwner, canRewrite, approvedWaiting, startAt, onChecked, onChanged, onClose }: {
  c: CsCaseView;
  isOwner: boolean;
  /** Há uma proposta por decidir: a disputa pode levar também o pedido de um texto novo. */
  canRewrite: boolean;
  approvedWaiting: boolean;
  startAt: CompareStart;
  /** Resposta gravada: o cartão mostra-a logo, sem esperar pela página. */
  onChecked: (check: PhotoCheck, at: string) => void;
  /** Mudou mais do que a resposta: a página tem de voltar a ser lida. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [step, setStep] = useState<Step>(startAt === "comparar" ? "comparar" : "disputa");
  const [goods, setGoods] = useState<Load<Goods>>(undefined);
  /** As do email do caso, as mesmas do cartão. Só se procura nos outros emails quando não chegam. */
  const own = useEmailPhotos(c.id, c.photosLink?.url ?? null);
  const [others, setOthers] = useState<Load<ClientMail>>(undefined);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [itemKey, setItemKey] = useState<string | null>(null);
  const [siteIndex, setSiteIndex] = useState(0);
  const [photoIndex, setPhotoIndex] = useState(0);
  const [zoom, setZoom] = useState<{ photos: ViewerPhoto[]; start: number } | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, PhotoVerdict>>(() => Object.fromEntries((c.photoCheck?.photoCount === photoCount(c) ? c.photoCheck.items : []).map((i) => [i.key, i.verdict])));
  const [solution, setSolution] = useState<DisputeSolution | null>(startAt === "comparar" ? null : startAt);
  /** null: o que a app sugere, enquanto ele não mexer. */
  const [pickedParts, setPickedParts] = useState<string[] | null>(null);
  const [pickedPhotos, setPickedPhotos] = useState<string[] | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [textBack, setTextBack] = useState(false);
  const [newReply, setNewReply] = useState(true);
  const [preview, setPreview] = useState<{ request: DisputeRequest; view: DisputePreview; pt: string } | null>(null);
  const [warning, setWarning] = useState("");

  useEffect(() => {
    let alive = true;
    void load<Goods>(`/api/cs-cases/${c.id}/comparar?parte=artigos`).then((r) => alive && setGoods(r));
    return () => {
      alive = false;
    };
  }, [c.id]);

  const needOthers = needsOtherEmails(own, c.photosLink?.count ?? 0);
  // Se o email do caso falhou, o servidor volta a tentá-lo antes de procurar nos outros.
  const ownRead = !!c.photosLink && !own.error;
  useEffect(() => {
    if (!needOthers) return;
    let alive = true;
    void load<ClientMail>(`/api/cs-cases/${c.id}/comparar?parte=fotos${ownRead ? "&sem=email" : ""}`, SEARCH_MS).then((r) => alive && setOthers((now) => now ?? r));
    return () => {
      alive = false;
    };
  }, [c.id, needOthers, ownRead]);
  const merged = mergePhotos(own, others?.data, ownRead);
  /** undefined: ainda há fotografias a chegar (as que já vieram estão em merged). */
  const failed = others ? others.error : own.slow ? own.error : undefined;
  const mail: Load<ClientMail> = !own.done || (needOthers && !others) ? undefined : failed && !merged.photos.length ? { error: failed } : { data: merged };
  const retry = () => {
    setError("");
    setOthers(undefined);
    retryEmailPhotos(c.id);
  };

  // Sem o artigo (Shopify em baixo, encomenda por encontrar), responde-se pela encomenda: «Aprovar» não pode ficar preso.
  const whole: CompareItem = { key: WHOLE_ORDER, order: "", title: c.items || c.orderNumber, variant: "", quantity: 1, url: "", images: [], parts: [] };
  const items = !goods ? [] : goods.data?.items.length ? goods.data.items : [whole];
  const item = items.find((i) => i.key === itemKey) ?? items.find((i) => verdicts[i.key] === "diferente") ?? items[0];
  const saved: ShownPhoto[] = c.images.map((im, i) => ({ id: im.id, name: im.name || `Fotografia ${i + 1}`, src: `/api/cs-images/${im.id}` }));
  const photos = [...saved, ...merged.photos];
  const siteAt = (width: number): ViewerPhoto[] => (item?.images ?? []).map((src, i) => ({ src: sizedSiteImage(src, width), name: `${item?.title ?? "Artigo"}, imagem ${i + 1} do site` }));
  const several = items.length > 1;
  const wrong = items.filter((i) => verdicts[i.key] === "diferente");

  const busy = pending;
  const close = () => {
    if (!busy) onClose();
  };
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (zoom) return;
    if (e.key === "Escape") close();
    else if (step === "comparar" && photos.length > 1 && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      setPhotoIndex((i) => (i + (e.key === "ArrowRight" ? 1 : -1) + photos.length) % photos.length);
    } else if (e.key === "Tab" && box.current) {
      // O foco fica dentro da janela enquanto ela está aberta.
      const all = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled), textarea, summary")].filter((el) => el.offsetParent !== null);
      const edge = e.shiftKey ? all[0] : all[all.length - 1];
      if (all.length && (document.activeElement === edge || !box.current.contains(document.activeElement) || (e.shiftKey && document.activeElement === box.current))) {
        e.preventDefault();
        (e.shiftKey ? all[all.length - 1] : all[0]).focus();
      }
    }
  });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    // No <html> e não no <body>: com o <body> preso, a barra do topo deixa de ficar fixa e a página continua a deslizar.
    const root = document.documentElement;
    const scroll = root.style.overflow;
    root.style.overflow = "hidden";
    box.current?.focus();
    const handler = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", handler);
      root.style.overflow = scroll;
      before?.focus?.();
    };
  }, []);

  const goTo = (s: Step) => {
    setError("");
    setStep(s);
    box.current?.querySelector("[data-scroll]")?.scrollTo({ top: 0 });
  };

  const answer = (verdict: PhotoVerdict) => {
    if (!item) return;
    // Um «não é o mesmo» de antes continua a contar (keepWrong, no servidor).
    const before = Object.fromEntries((c.photoCheck?.items ?? []).filter((i) => i.verdict === "diferente").map((i) => [i.key, i.verdict]));
    const next = { ...before, ...verdicts, [item.key]: verdict };
    setError("");
    start(async () => {
      const r = await savePhotoCheckAction({
        caseId: c.id,
        photoCount: photoCount(c),
        items: items.filter((i) => next[i.key]).map((i) => ({ key: i.key, title: [i.title, i.variant].filter(Boolean).join(" / ").slice(0, 300), verdict: next[i.key] })),
      }).catch(() => ({ error: "Não foi possível guardar. Tente outra vez.", photoCheck: undefined, at: undefined }));
      if (r.error) return setError(r.error);
      setVerdicts(next);
      setPickedParts(null);
      if (r.photoCheck && r.at) onChecked(r.photoCheck, r.at);
      if (several) return;
      if (verdict === "diferente") goTo("disputa");
      else onClose();
    });
  };

  const searchOthers = async () => {
    setSearching(true);
    const r = await load<ClientMail>(`/api/cs-cases/${c.id}/comparar?parte=fotos&todas=1${ownRead ? "&sem=email" : ""}`, SEARCH_MS);
    setSearching(false);
    if (r.error) return setError(r.error);
    setSearched(true);
    setOthers(r);
  };

  /* ------------------------------------------------ A disputa */

  const allParts = [...items.flatMap((i) => i.parts.map((p) => ({ p, item: i as CompareItem | null }))), ...(goods?.data?.others ?? []).map((p) => ({ p, item: null }))];
  // Só se marca sozinho o que não deixa dúvida: dois artigos iguais são duas partes e podem não ter vindo os dois errados.
  const sure = wrong.flatMap((i) => (i.parts.length === 1 && !i.parts[0].blocked ? [i.parts[0].number] : []));
  const parts = pickedParts ?? sure.filter((n) => orderOfPart(n) === orderOfPart(sure[0]));
  const chosen = allParts.filter(({ p }) => parts.includes(p.number));
  const siteItems = [...new Map(chosen.flatMap(({ item: i }) => (i?.images.length ? [[i.key, i] as const] : []))).values()].slice(0, 3);
  const room = MAX_DISPUTE_PHOTOS - siteItems.length;
  // As de emails anteriores podem ser de outro assunto: só seguem se ele as marcar, salvo se não houver outras.
  const current = photos.filter((p) => !p.older);
  const picked = (pickedPhotos ?? (current.length ? current : photos).map((p) => p.id)).filter((id) => photos.some((p) => p.id === id)).slice(0, room);
  const lines: DisputeLine[] = chosen.map(({ p, item: i }) => ({ part: p.number, item: p.item, url: i?.url ?? "" }));
  const draft = wrongItemMessage(lines, solution ?? "reenviar", siteItems.length);
  const paid = chosen.reduce((s, { p }) => s + p.quote, 0);

  // Um texto mudado à mão fala do pedido anterior: se o pedido muda, volta o da app.
  const resetText = () => {
    if (text !== null) setTextBack(true);
    setText(null);
  };
  const togglePart = (n: string) => {
    resetText();
    if (parts.includes(n)) return setPickedParts(parts.filter((x) => x !== n));
    // Uma disputa é só de uma encomenda.
    setPickedParts([...parts.filter((x) => orderOfPart(x) === orderOfPart(n)), n]);
  };
  const togglePhoto = (id: string) => setPickedPhotos(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  // Uma escolha feita a meio deixava de fora as que ainda vêm a caminho.
  const waiting = !mail && !!c.photosLink;
  const missing = !solution
    ? "Escolha reenvio ou reembolso."
    : !chosen.length
      ? "Marque o artigo que veio errado."
        : waiting
          ? "Espere que as fotografias acabem de abrir."
          : !picked.length
        ? "Escolha pelo menos uma fotografia do cliente."
        : "";

  const showPreview = () => {
    if (!solution || missing) return;
    const request: DisputeRequest = {
      caseId: c.id,
      parts,
      solution,
      message: text ?? draft.en,
      siteKeys: siteItems.map((i) => i.key),
      photoIds: picked,
      newReply: canRewrite && newReply,
    };
    setError("");
    start(async () => {
      const r = await previewDisputeAction(request).catch(() => ({ error: "Não foi possível preparar a disputa. Tente outra vez." }));
      if (r.error !== undefined) {
        rereadEmailPhotos(c.id);
        return setError(r.error);
      }
      // Abre-se exatamente o texto que se viu.
      setPreview({ request: { ...request, message: r.preview.message }, view: r.preview, pt: text === null ? draft.pt : "" });
      goTo("confirmar");
    });
  };
  const openIt = () => {
    if (!preview) return;
    setError("");
    start(async () => {
      const r = await openDisputeAction(preview.request).catch(() => ({ error: "Perdeu-se a ligação a meio. Veja no site da PrimeFlow se a disputa já lá está antes de repetir.", warning: undefined }));
      if (r.error) {
        rereadEmailPhotos(c.id);
        return setError(r.error);
      }
      setWarning(r.warning ?? "");
      onChanged();
      goTo("feito");
    });
  };

  const said = c.complaintReason || c.requests;
  const heading = { comparar: "É o mesmo artigo?", disputa: "Abrir disputa à Mia", confirmar: "É isto que a Mia recebe", feito: "Disputa aberta" }[step];

  if (typeof document === "undefined") return null;
  // Fora da página, para nada do que a rodeia a deslocar. No telemóvel conta-se a partir do topo: no Safari, «inset-0»
  // vai até debaixo da barra de endereço, e uma janela encostada ao fundo ficava com os botões tapados.
  return createPortal(
    <div className="fixed inset-0 z-[60] bg-background sm:bg-black/50">
      <div className="flex h-dvh justify-center sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && (step === "comparar" || step === "feito") && close()}>
        <div
          ref={box}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          className="flex h-full w-full flex-col bg-background outline-none sm:h-auto sm:max-h-[94dvh] sm:max-w-4xl sm:rounded-xl sm:border sm:border-border"
        >
          <header className="flex items-start justify-between gap-3 border-b border-border px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
            <div className="min-w-0">
              <h2 id={titleId} className="text-lg font-semibold">
                {heading}
              </h2>
              <p className="text-sm text-muted-foreground">
                {c.customerName || c.customerEmail} · {c.orderNumber}
              </p>
            </div>
            <button type="button" onClick={close} disabled={busy} aria-label={step === "comparar" ? "Fechar e decidir depois" : "Fechar"} className={cn("flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-muted disabled:opacity-50", TAP_PRESS)}>
              <X aria-hidden className="size-5" />
            </button>
          </header>

          <div data-scroll className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
            {step === "comparar" && (
              <>
                {said && (
                  <p className="line-clamp-2 text-sm" title={said}>
                    <span className="font-medium">O cliente diz: </span>
                    {said}
                  </p>
                )}
                {several && (
                  <div className="space-y-2">
                    <p className="text-sm">
                      A encomenda tem <span className="font-semibold">{items.length} artigos</span>. Escolha o que está nas fotografias do cliente.
                    </p>
                    <div role="group" aria-label="Artigos da encomenda" className="flex gap-2 overflow-x-auto pb-1">
                      {items.map((i) => {
                        const v = verdicts[i.key];
                        const M = v ? MARK[v] : null;
                        return (
                          <button
                            key={i.key}
                            type="button"
                            aria-pressed={i.key === item?.key}
                            onClick={() => {
                              setItemKey(i.key);
                              setSiteIndex(0);
                            }}
                            className={cn("flex w-52 shrink-0 items-center gap-2 rounded-lg border p-2 text-left text-xs", TAP_PRESS, i.key === item?.key ? "border-accent bg-accent/5 ring-1 ring-accent" : "border-border bg-surface hover:bg-muted")}
                          >
                            {i.images[0] ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={sizedSiteImage(i.images[0], 200)} alt="" className="size-12 shrink-0 rounded-md object-cover" />
                            ) : (
                              <ImageOff aria-hidden className="size-6 shrink-0 text-muted-foreground" />
                            )}
                            <span className="min-w-0">
                              <span className="line-clamp-2 font-medium">{i.title}</span>
                              <span className="block truncate text-muted-foreground">
                                {i.quantity > 1 ? `${i.quantity}x · ` : ""}
                                {i.variant}
                              </span>
                              {M && (
                                <span className={cn("mt-0.5 flex items-center gap-1 font-medium", M.tone)}>
                                  <M.icon aria-hidden className="size-3.5" />
                                  {M.label}
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <Side
                    title="No nosso site"
                    short={several}
                    photos={siteAt(1000)}
                    index={siteIndex}
                    onIndex={setSiteIndex}
                    onZoom={() => setZoom({ photos: siteAt(2000), start: siteIndex })}
                    empty={!goods ? <Loading>A carregar o artigo…</Loading> : (goods.error ?? "Este artigo não tem imagem no site.")}
                  />
                  <Side
                    title="Enviada pelo cliente"
                    short={several}
                    photos={photos}
                    index={photoIndex}
                    onIndex={setPhotoIndex}
                    onZoom={() => setZoom({ photos, start: photoIndex })}
                    empty={!mail ? <Loading>A abrir as fotografias do email…</Loading> : mail.error ? <PhotosFailed error={mail.error} onRetry={retry} /> : "Não encontrei fotografias nos emails deste cliente."}
                  />
                </div>
                {item && (
                  <p className="text-sm">
                    <span className="font-medium">{item.title}</span>
                    {item.variant && `, ${item.variant}`}
                    {item.quantity > 1 && ` (${item.quantity} unidades)`}
                    {item.url && (
                      <a href={item.url} target="_blank" rel="noreferrer" className="ml-2 inline-flex items-center gap-1 text-accent underline">
                        Ver no site <ExternalLink aria-hidden className="size-3.5" />
                      </a>
                    )}
                  </p>
                )}
                <div className="space-y-1 text-sm text-muted-foreground">
                  {!mail && photos.length > 0 && <Loading>A abrir as restantes…</Loading>}
                  {mail?.data && failed && photos.length > 0 && <PhotosFailed error={`${failed} Podem faltar fotografias.`} onRetry={retry} />}
                  {mail?.data?.fromOthers && !searched && <p>{current.length ? "Há aqui também fotografias de outros emails do mesmo cliente." : "O último email não traz fotografias. Estas são de outros emails do mesmo cliente."}</p>}
                  {mail?.data && photos.length > 0 && photos.length + mail.data.unreadable < photoCount(c) && <p>O caso fala em {photoCount(c)} fotografias e só encontrei {photos.length}.</p>}
                  {!!mail?.data?.unreadable && <p>{mail.data.unreadable === 1 ? "Uma fotografia não abriu. Está" : `${mail.data.unreadable} fotografias não abriram. Estão`} no email original.</p>}
                  {!!mail?.data?.pdfs && (
                    <p>
                      O cliente também mandou {mail.data.pdfs === 1 ? "um PDF, que não se vê aqui" : `${mail.data.pdfs} PDF, que não se veem aqui`}.{" "}
                      {c.photosLink && (
                        <a href={c.photosLink.url} target="_blank" rel="noreferrer" className="text-accent underline">
                          Abrir o email original
                        </a>
                      )}
                    </p>
                  )}
                  {mail && !searched && !mail.data?.fromOthers && (
                    <button type="button" onClick={() => void searchOthers()} disabled={searching} className="inline-flex min-h-11 items-center gap-1.5 font-medium text-accent disabled:opacity-60">
                      <Search aria-hidden className="size-4" />
                      {searching ? "A procurar nos outros emails…" : "Procurar fotografias noutros emails do cliente"}
                    </button>
                  )}
                </div>
              </>
            )}

            {step === "disputa" && (
              <>
                {c.requests && (
                  <p className="line-clamp-3 text-sm" title={c.requests}>
                    <span className="font-medium">O cliente pede: </span>
                    {c.requests}
                  </p>
                )}
                {goods?.data?.partsError || goods?.error ? (
                  <p role="alert" className="rounded-lg border border-negative/50 bg-negative/10 p-3 text-sm">
                    Agora não dá para abrir a disputa: {goods.data?.partsError || goods.error} A sua resposta ficou guardada.
                  </p>
                ) : null}
                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold">O que pedimos à Mia?</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(
                      [
                        ["reenviar", PackageCheck, "Reenvio", "A Mia manda o artigo certo e o cliente fica com o que recebeu. Só lhe escrevemos a dizê-lo depois de ela confirmar."],
                        ["reembolso", Undo2, "Reembolso", `A Mia devolve-nos o que lhe pagámos${paid ? ` (${eur(paid).replace(" ", "\u00a0")})` : ""}. Não reembolsa o cliente.`],
                      ] as const
                    ).map(([key, Icon, label, hint]) => (
                      <label key={key} className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 has-focus-visible:outline-2 has-focus-visible:outline-accent", solution === key ? "border-accent bg-accent/5 ring-1 ring-accent" : "border-border bg-surface hover:bg-muted")}>
                        <input type="radio" name={`${titleId}-solution`} checked={solution === key} onChange={() => {
                            setSolution(key);
                            resetText();
                          }} className="mt-1 size-4 accent-accent" />
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5 font-semibold">
                            <Icon aria-hidden className="size-4" /> {label}
                          </span>
                          <span className="block text-sm text-muted-foreground">{hint}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold">Que artigo veio errado?</legend>
                  {!goods && <Loading>A carregar os artigos…</Loading>}
                  {wrong.some((i) => i.parts.length > 1) && <p className="text-sm text-muted-foreground">Há mais do que um igual. Marque só os que vieram errados.</p>}
                  {allParts.map(({ p, item: i }) => (
                    <label key={p.number} className={cn("flex min-h-11 items-center gap-3 rounded-lg border border-border bg-surface p-2 text-sm", p.blocked ? "opacity-70" : "cursor-pointer hover:bg-muted")}>
                      <input type="checkbox" checked={parts.includes(p.number)} disabled={!!p.blocked} onChange={() => togglePart(p.number)} className="size-5 shrink-0 accent-accent" />
                      {i?.images[0] && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={sizedSiteImage(i.images[0], 200)} alt="" className="size-10 shrink-0 rounded-md object-cover" />
                      )}
                      <span className="min-w-0">
                        <span className="line-clamp-2">{p.item}</span>
                        <span className="block text-xs text-muted-foreground">
                          {p.number}
                          {p.blocked && <span className="font-medium text-warning"> · {p.blocked}</span>}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>

                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold">Fotografias que seguem</legend>
                  <p className="text-sm text-muted-foreground">
                    A do nosso site vai à frente. Tire as que mostrem caras, moradas ou etiquetas de envio. Cabem {MAX_DISPUTE_PHOTOS} no total.
                    {current.length > 0 && current.length < photos.length && " As de outros emails só seguem se as marcar."}
                    {!current.length && photos.length > 0 && " São todas de emails anteriores: veja se são desta encomenda."}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {siteItems.map((i) => (
                      <div key={i.key} className="relative size-24 overflow-hidden rounded-lg border border-border">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={sizedSiteImage(i.images[0], 200)} alt={`${i.title}, imagem do site`} className="size-full object-cover" />
                        <span className="absolute inset-x-0 bottom-0 bg-black/70 px-1 py-0.5 text-center text-[11px] text-white">Do site</span>
                      </div>
                    ))}
                    {!mail && <Loading>A abrir as fotografias…</Loading>}
                    {photos.map((p, i) => {
                      const on = picked.includes(p.id);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          aria-pressed={on}
                          aria-label={`Fotografia ${i + 1} do cliente`}
                          disabled={waiting || (!on && picked.length >= room)}
                          onClick={() => togglePhoto(p.id)}
                          className={cn("relative size-24 overflow-hidden rounded-lg border-2 disabled:opacity-40", TAP_PRESS, on ? "border-accent" : "border-border")}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={p.src} alt="" className={cn("size-full object-cover", !on && "opacity-40")} />
                          <span className={cn("absolute right-1 top-1 flex size-6 items-center justify-center rounded-full border", on ? "border-accent bg-accent text-accent-foreground" : "border-border bg-surface")}>
                            {on && <Check aria-hidden className="size-4" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                {chosen.length > 0 && solution && (
                  <details className="rounded-lg border border-border bg-surface p-3 text-sm">
                    <summary className="cursor-pointer font-medium">Ver ou mudar o texto para a Mia</summary>
                    {text === null && <p className="mt-2 whitespace-pre-line break-words text-muted-foreground">{draft.pt}</p>}
                    <label className="mt-2 block">
                      <span className="text-xs text-muted-foreground">Em inglês, tal como segue</span>
                      <textarea name="mensagem" lang="en" spellCheck={false} value={text ?? draft.en} onChange={(e) => (setText(e.target.value), setTextBack(false))} rows={7} className="mt-1 w-full rounded-lg border border-border bg-background p-2 text-base sm:text-sm" />
                    </label>
                    {text !== null && (
                      <button type="button" onClick={() => setText(null)} className="min-h-11 text-accent underline">
                        Repor o texto da app
                      </button>
                    )}
                  </details>
                )}

                {textBack && (
                  <p role="status" className="text-sm text-warning">
                    Mudou o pedido, por isso o texto para a Mia voltou ao da app.
                  </p>
                )}

                {canRewrite && (
                  <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface p-3 text-sm">
                    <input type="checkbox" checked={newReply} onChange={(e) => setNewReply(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-accent" />
                    <span>
                      <span className="font-medium">Pedir um email novo para o cliente</span>
                      <span className="block text-muted-foreground">
                        O que está por aprovar foi escrito antes desta resposta e pode dizer que o artigo está certo. A rotina escreve outro, que lhe volta para aprovar. Se desmarcar, fica o atual por aprovar.
                      </span>
                    </span>
                  </label>
                )}
                {approvedWaiting && <p className="rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">O email deste caso já está aprovado e vai seguir. Se não concorda com o texto, feche e carregue em «Reverter aprovação».</p>}
              </>
            )}

            {step === "confirmar" && preview && (
              <>
                <p className="text-sm">
                  Disputa por <span className="font-semibold">artigo errado</span>, a pedir <span className="font-semibold">{preview.request.solution === "reenviar" ? "o reenvio do artigo certo" : "o reembolso do que pagámos à Mia"}</span>:
                </p>
                <ul className="space-y-1 text-sm">
                  {preview.view.parts.map((p, i) => (
                    <li key={i}>
                      <span className="font-semibold">{p.number}</span> · {p.item}
                    </li>
                  ))}
                </ul>
                {preview.view.past && <p className="rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">Atenção, este artigo já teve uma disputa: {preview.view.past}.</p>}
                {preview.view.notes.map((n) => (
                  <p key={n} className="rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">
                    {n}
                  </p>
                ))}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={preview.view.image} alt="As fotografias que seguem, juntas numa só imagem" className="max-h-[45dvh] w-full rounded-lg border border-border bg-white object-contain" />
                <div className="rounded-lg border border-border bg-surface p-3 text-sm">
                  <p className="text-xs text-muted-foreground">Texto que segue, em inglês</p>
                  <p className="mt-1 whitespace-pre-line break-words">{preview.view.message}</p>
                  {preview.pt && (
                    <>
                      <p className="mt-3 text-xs text-muted-foreground">Em português</p>
                      <p className="mt-1 whitespace-pre-line break-words text-muted-foreground">{preview.pt}</p>
                    </>
                  )}
                </div>
                <p className="text-sm font-medium">Chega logo à Mia e não se cancela pela app.</p>
                {!isOwner && <p className="rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">Só o Emanuel pode abrir a disputa. A resposta às fotografias já ficou guardada no caso.</p>}
              </>
            )}

            {step === "feito" && preview && (
              <div role="status" className="space-y-2 text-sm">
                <p className="flex items-center gap-2 text-base font-semibold text-positive">
                  <PackageCheck aria-hidden className="size-5" /> {preview.view.parts.map((p) => p.number).join(", ")}
                </p>
                <p>A Mia já tem o pedido de {preview.request.solution === "reenviar" ? "reenvio" : "reembolso"}. A resposta dela vê-se em Disputas, no site da PrimeFlow.</p>
                {preview.request.newReply && !warning && <p>A rotina escreve um email novo para o cliente, que lhe volta para aprovar. Até lá, nada lhe é enviado.</p>}
                {preview.request.solution === "reenviar" && <p>Quando a Mia confirmar, a rotina propõe-lhe o email a dizer que segue o artigo certo e que o cliente fica com o que recebeu.</p>}
                {warning && <p className="rounded-lg border border-warning/60 bg-warning/10 p-3">{warning}</p>}
              </div>
            )}
          </div>

          <footer className="space-y-2 border-t border-border px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3 sm:pb-3">
            {error && (
              <p role="alert" className="text-sm text-negative">
                {error}
              </p>
            )}
            {step === "comparar" && (
              <>
                {/* Enquanto os botões estão desligados, diz porquê. */}
                {(busy || !item) && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {busy ? "A guardar a resposta…" : "A carregar o artigo…"}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" disabled={busy || !item} onClick={() => answer("igual")} className={cn(BTN, "border border-positive/60 bg-positive/10 px-2 text-positive hover:bg-positive/20")}>
                    <Check aria-hidden className="size-4 shrink-0" /> É o mesmo artigo
                  </button>
                  <button type="button" disabled={busy || !item} onClick={() => answer("diferente")} className={cn(BTN, "border border-negative/60 bg-negative/10 px-2 text-negative hover:bg-negative/20")}>
                    <X aria-hidden className="size-4 shrink-0" /> Não é o mesmo
                  </button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button type="button" disabled={busy || !item} onClick={() => answer("duvida")} className="min-h-11 text-sm text-muted-foreground underline hover:text-foreground disabled:opacity-50">
                    Não dá para dizer pelas fotografias
                  </button>
                  {wrong.length > 0 ? (
                    <button type="button" disabled={busy} onClick={() => goTo("disputa")} className={PRIMARY}>
                      Continuar para a disputa
                    </button>
                  ) : (
                    <button type="button" disabled={busy} onClick={close} className="min-h-11 text-sm font-medium underline hover:text-accent disabled:opacity-50">
                      {items.some((i) => verdicts[i.key]) ? "Concluir" : "Decidir depois"}
                    </button>
                  )}
                </div>
              </>
            )}
            {step === "disputa" && (
              <>
                {missing && goods?.data && !goods.data.partsError && <p className="text-sm text-muted-foreground">{missing}</p>}
                <div className="flex justify-between gap-2">
                  <button type="button" disabled={busy} onClick={() => goTo("comparar")} className={SECONDARY}>
                    Voltar
                  </button>
                  <button type="button" disabled={busy || !!missing || !goods?.data || !!goods.data.partsError} onClick={showPreview} className={PRIMARY}>
                    {busy ? "A preparar…" : "Rever antes de abrir"}
                  </button>
                </div>
              </>
            )}
            {step === "confirmar" && (
              <div className="flex justify-between gap-2">
                <button type="button" disabled={busy} onClick={() => goTo("disputa")} className={SECONDARY}>
                  Voltar
                </button>
                <button type="button" disabled={busy || !isOwner} onClick={openIt} className={PRIMARY}>
                  {busy ? "A abrir…" : "Abrir disputa"}
                </button>
              </div>
            )}
            {step === "feito" && (
              <button type="button" onClick={onClose} className={cn(PRIMARY, "w-full")}>
                Fechar
              </button>
            )}
          </footer>
        </div>
        {zoom && (
          <div onMouseDown={(e) => e.stopPropagation()}>
            <PhotoViewer photos={zoom.photos} start={zoom.start} onClose={() => setZoom(null)} />
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** O que ele já respondeu, ou o convite a comparar, no cartão do caso. */
export function PhotoCheckLine({ c, needed, canEdit, onOpen }: { c: CsCaseView; needed: boolean; canEdit: boolean; onOpen: (start: CompareStart) => void }) {
  const items = c.photoCheck?.items ?? [];
  const wrong = items.some((i) => i.verdict === "diferente");
  const button = cn("inline-flex min-h-11 items-center rounded-lg border border-border bg-surface px-3 text-sm font-medium hover:bg-muted", TAP_PRESS);
  if (needed) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm">
        <p className="font-medium">
          {items.length ? "Chegaram fotografias novas. " : "O cliente diz que o artigo não é o anunciado. "}É o mesmo artigo?
        </p>
        {canEdit && (
          <button type="button" onClick={() => onOpen("comparar")} className={button}>
            Comparar fotografias
          </button>
        )}
      </div>
    );
  }
  if (!items.length) {
    return canEdit ? (
      <button type="button" onClick={() => onOpen("comparar")} className={button}>
        Comparar com as fotografias do site
      </button>
    ) : null;
  }
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="font-medium">A resposta às fotografias:</p>
      <ul className="space-y-0.5">
        {items.map((i) => (
          <li key={i.key}>
            {i.title}: <span className={cn("font-medium", MARK[i.verdict].tone)}>{VERDICT_LABEL[i.verdict]}</span>
          </li>
        ))}
      </ul>
      {wrong && !c.pfDispute && <p className="text-warning">Ainda não há disputa aberta. No reenvio, o cliente fica com o artigo que recebeu.</p>}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          {wrong && !c.pfDispute && (
            <>
              <button type="button" onClick={() => onOpen("reenviar")} className={cn(button, "border-accent text-accent")}>
                Assumir reenvio
              </button>
              <button type="button" onClick={() => onOpen("reembolso")} className={button}>
                Pedir reembolso à Mia
              </button>
            </>
          )}
          <button type="button" onClick={() => onOpen("comparar")} className={button}>
            Voltar a comparar
          </button>
        </div>
      )}
    </div>
  );
}
