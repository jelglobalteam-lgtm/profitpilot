"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";

export type GalleryPhoto = { src: string; name: string; downloadName?: string };

/**
 * Miniaturas das fotografias do cliente. Um clique abre a fotografia em grande num pop-up, sem a descarregar:
 * setas (ou ← →) passam à seguinte/anterior, Esc ou um clique fora fecha. Descarregar só com o botão próprio.
 */
export function PhotoGallery({ photos, thumbClassName }: { photos: GalleryPhoto[]; thumbClassName: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const count = photos.length;
  const go = useCallback((step: number) => setOpen((i) => (i === null ? i : (i + step + count) % count)), [count]);

  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [open, go]);

  const current = open === null ? null : photos[open];
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        {photos.map((p, i) => (
          <button key={i} type="button" onClick={() => setOpen(i)} title={`Ver ${p.name}`} className="cursor-zoom-in rounded-md">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.src} alt={p.name} className={thumbClassName} />
          </button>
        ))}
      </div>
      {current && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Fotografia ${open! + 1} de ${count}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setOpen(null)}
        >
          <div className="absolute right-4 top-4 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <span className="text-sm tabular-nums text-white/80">
              {open! + 1} / {count}
            </span>
            <a
              href={current.src}
              download={current.downloadName ?? current.name}
              className="rounded-lg border border-white/30 p-2 text-white hover:bg-white/10"
              title="Descarregar"
              aria-label="Descarregar"
            >
              <Download className="h-4 w-4" />
            </a>
            <button type="button" onClick={() => setOpen(null)} className="rounded-lg border border-white/30 p-2 text-white hover:bg-white/10" title="Fechar (Esc)" aria-label="Fechar">
              <X className="h-4 w-4" />
            </button>
          </div>
          {count > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                go(-1);
              }}
              className="absolute left-4 top-1/2 -translate-y-1/2 rounded-full border border-white/30 bg-black/40 p-2 text-white hover:bg-white/10"
              title="Anterior (←)"
              aria-label="Anterior"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          <figure className="flex max-h-full max-w-full flex-col items-center gap-2" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={current.src} alt={current.name} className="max-h-[85vh] max-w-[90vw] rounded-md object-contain" />
            <figcaption className="text-xs text-white/70">{current.name}</figcaption>
          </figure>
          {count > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                go(1);
              }}
              className="absolute right-4 top-1/2 -translate-y-1/2 rounded-full border border-white/30 bg-black/40 p-2 text-white hover:bg-white/10"
              title="Seguinte (→)"
              aria-label="Seguinte"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          )}
        </div>
      )}
    </>
  );
}
