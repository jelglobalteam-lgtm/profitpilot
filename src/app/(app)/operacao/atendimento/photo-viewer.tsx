"use client";

import { useEffect, useRef, useState } from "react";
import { jpegFileName } from "@/lib/mail/photo-name";

export type ViewerPhoto = { src: string; name: string };

/**
 * Fotografia em tamanho grande dentro da app. Não abre a imagem numa página nova
 * (o Safari do iPhone pergunta se quer descarregar e depois não a consegue abrir):
 * mostra-a aqui, com "Anterior"/"Seguinte" (setas do teclado ou deslizar no telemóvel)
 * e, para guardar, usa um URL blob com o nome certo.
 */
export function PhotoViewer({ photos, start, onClose }: { photos: ViewerPhoto[]; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(() => Math.min(Math.max(start, 0), photos.length - 1));
  const [blob, setBlob] = useState<{ src: string; url: string } | null>(null);
  const touchX = useRef<number | null>(null);
  const total = photos.length;
  const photo = photos[index];
  const go = (step: number) => setIndex((i) => (i + step + total) % total);
  const keys = useRef({ onClose, go });
  useEffect(() => {
    keys.current = { onClose, go };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") keys.current.onClose();
      else if (e.key === "ArrowRight") keys.current.go(1);
      else if (e.key === "ArrowLeft") keys.current.go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!photo) return;
    let url: string | null = null;
    let alive = true;
    fetch(photo.src)
      .then((r) => r.blob())
      .then((b) => {
        url = URL.createObjectURL(b);
        if (alive) setBlob({ src: photo.src, url });
        else URL.revokeObjectURL(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photo]);
  if (!photo) return null;
  const fileName = jpegFileName(photo.name, `fotografia-${index + 1}`);
  const blobUrl = blob && blob.src === photo.src ? blob.url : null;
  const navBtn = "rounded-md border border-white/40 px-3 py-1.5 disabled:opacity-40";
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/90"
      onClick={onClose}
      onTouchStart={(e) => (touchX.current = e.touches[0]?.clientX ?? null)}
      onTouchEnd={(e) => {
        const x0 = touchX.current;
        const x1 = e.changedTouches[0]?.clientX;
        touchX.current = null;
        if (total > 1 && x0 != null && x1 != null && Math.abs(x1 - x0) > 50) go(x1 < x0 ? 1 : -1);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={photo.name}
        className="flex items-center justify-between gap-2 p-3 text-sm text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="truncate opacity-80">
          {total > 1 ? `${index + 1} de ${total} · ` : ""}
          {fileName}
        </span>
        <div className="flex shrink-0 gap-2">
          {blobUrl ? (
            <a href={blobUrl} download={fileName} className="rounded-md border border-white/40 px-3 py-1.5">
              Guardar
            </a>
          ) : null}
          <button type="button" onClick={onClose} className="rounded-md bg-white px-3 py-1.5 font-medium text-black">
            Fechar
          </button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={photo.src}
          src={photo.src}
          alt={photo.name}
          className="max-h-full max-w-full object-contain"
          onClick={(e) => e.stopPropagation()}
        />
      </div>
      {total > 1 ? (
        <div className="flex items-center justify-center gap-3 p-3 text-sm text-white" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => go(-1)} className={navBtn} aria-label="Fotografia anterior">
            Anterior
          </button>
          <button type="button" onClick={() => go(1)} className={navBtn} aria-label="Fotografia seguinte">
            Seguinte
          </button>
        </div>
      ) : null}
    </div>
  );
}
