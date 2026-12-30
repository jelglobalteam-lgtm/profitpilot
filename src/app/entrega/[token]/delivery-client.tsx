"use client";

/* eslint-disable @next/next/no-img-element */

import { Check, Download, ExternalLink } from "lucide-react";
import { useState } from "react";
import { zipSync } from "fflate";

type Props = {
  token: string; title: string; url: string; countries: string[]; headlines: string[]; descriptions: string[]; images: { name: string; width: number; height: number }[]; expiresAt: string; receivedAt: string | null; liveAt: string | null;
};
const button = "inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-60";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function Texts({ title, items }: { title: string; items: string[] }) {
  const [copied, setCopied] = useState("");
  return (
    <section>
      <h2 className="text-base font-semibold">{title}</h2>
      <ul className="mt-2 divide-y divide-border">
        {items.map((t) => (
          <li key={t} className="flex items-baseline justify-between gap-4 py-2">
            <span>{t}</span>
            <button type="button" className="shrink-0 text-sm font-medium text-accent hover:underline" onClick={() => void navigator.clipboard.writeText(t).then(() => setCopied(t), () => undefined)}>{copied === t ? "Copied" : "Copy"}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function DeliveryClient(p: Props) {
  const [received, setReceived] = useState(p.receivedAt);
  const [live, setLive] = useState(p.liveAt);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const src = (n: number) => `/api/entrega/${p.token}/images/${n}`;

  async function mark(action: "received" | "live") {
    if (action === "live" && !window.confirm("Is the campaign running now?")) return;
    setBusy(action);
    setError("");
    const r = await fetch(`/api/entrega/${p.token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) }).catch(() => null);
    if (r?.ok) {
      const now = new Date().toISOString();
      setReceived((x) => x ?? now);
      if (action === "live") setLive(now);
    } else setError("That did not go through. Please try again.");
    setBusy("");
  }

  async function download() {
    setBusy("zip");
    setError("");
    try {
      const files: Record<string, Uint8Array> = {};
      for (const [n, i] of p.images.entries()) {
        const r = await fetch(src(n));
        if (!r.ok) throw new Error();
        files[i.name] = new Uint8Array(await r.arrayBuffer());
      }
      files["texts.txt"] = new TextEncoder().encode([p.title, p.url, `Market: ${p.countries.join(", ")}`, "", "Headlines", ...p.headlines, "", "Descriptions", ...p.descriptions].join("\r\n"));
      const url = URL.createObjectURL(new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${p.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "collection"}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("One of the images did not download. Please try again.");
    }
    setBusy("");
  }

  return (
    <main lang="en" className="mx-auto max-w-5xl space-y-8 px-4 py-8 sm:px-6 sm:py-12">
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold">{p.title}</h1>
        <p className="text-muted-foreground">Market: {p.countries.join(", ")}. This link works until {day(p.expiresAt)}.</p>
        <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 break-all font-medium text-accent hover:underline">{p.url} <ExternalLink className="h-4 w-4 shrink-0" /></a>
        <div className="flex flex-wrap gap-2 pt-2">
          <button type="button" className={`${button} bg-accent text-accent-foreground`} disabled={Boolean(busy)} onClick={() => void download()}><Download className="h-4 w-4" />{busy === "zip" ? "Preparing…" : "Download everything"}</button>
          <button type="button" className={`${button} border border-border hover:bg-muted`} disabled={Boolean(busy) || Boolean(received)} onClick={() => void mark("received")}>{received && <Check className="h-4 w-4" />}Received</button>
          <button type="button" className={`${button} border border-border hover:bg-muted`} disabled={Boolean(busy) || Boolean(live)} onClick={() => void mark("live")}>{live && <Check className="h-4 w-4" />}Campaign live</button>
        </div>
        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      </header>
      <div className="grid gap-8 md:grid-cols-2">
        <Texts title="Headlines" items={p.headlines} />
        <Texts title="Descriptions" items={p.descriptions} />
      </div>
      <section>
        <h2 className="text-base font-semibold">Images ({p.images.length})</h2>
        <ul className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {p.images.map((i, n) => (
            <li key={i.name}>
              <a href={src(n)} download={i.name} className="block">
                <img src={src(n)} alt={`Ad image ${n + 1}`} loading="lazy" className="aspect-square w-full rounded-lg bg-muted object-contain" />
                <span className="mt-1 block text-sm text-muted-foreground">{i.width}×{i.height}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
