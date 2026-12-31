"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { COUNTRIES, DELIVERY } from "@/lib/agency/launch-core";
import type { FlowView } from "@/lib/collection-flow/view";
import { MISSING } from "@/lib/collection-flow/results-core";
import { cn, formatCurrency } from "@/lib/utils";
import { revokePackageAction, sendPackageAction, type FlowResult } from "../flow-actions";

const input = "mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent";
const secondary = "inline-flex items-center justify-center rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
const MESSAGE: Record<string, string> = {
  por_aprovar: "A mensagem voltou a pedir o sim. Anule a ligação e envie outra vez.", aprovada: "A mensagem sai na próxima leitura do WhatsApp (até 15 minutos).", a_enviar: "A mensagem está a sair.", enviada: "A mensagem chegou ao grupo.",
  por_confirmar: "Não se sabe se a mensagem saiu. Veja o grupo antes de enviar outra.", falhou: "A mensagem não saiu.", cancelada: "A mensagem foi cancelada e não saiu.",
};
const when = (iso: string) => new Date(iso).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" });

function Lines({ label, max, limit, value, onChange }: { label: string; max: number; limit: number; value: string; onChange: (v: string) => void }) {
  const lines = value.split("\n").map((s) => s.trim()).filter(Boolean);
  const long = lines.filter((l) => l.length > limit);
  return (
    <label className="block text-xs font-medium text-muted-foreground">
      {label}: um por linha, até {max}, com {limit} caracteres cada
      <textarea className={cn(input, "min-h-32")} value={value} onChange={(e) => onChange(e.target.value)} />
      <span className={cn("mt-1 block", (long.length > 0 || lines.length > max) && "text-warning")}>{lines.length} de {max}{long.length > 0 && ` · a mais: ${long.map((l) => `«${l}» (${l.length})`).join(", ")}`}</span>
    </label>
  );
}

/** Envio para a agência: textos, país e a ligação privada. */
export function AgencyTab({ buildId, flow }: { buildId: string; flow: FlowView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const a = flow.agency;
  const [countries, setCountries] = useState(a.countries);
  const [headlines, setHeadlines] = useState(a.headlines.join("\n"));
  const [descriptions, setDescriptions] = useState(a.descriptions.join("\n"));
  const act = (work: () => Promise<FlowResult>) =>
    start(async () => {
      setError((await work()).error ?? "");
      router.refresh();
    });
  const lines = (v: string) => v.split("\n").map((s) => s.trim()).filter(Boolean);
  const missing = [
    !a.ready && "Publique primeiro a coleção.", !a.creativesOk && "Marque os criativos como OK.", !a.chosen && "Escolha os criativos.", !a.groupChosen && "Escolha o grupo da agência em Operação, WhatsApp.",
  ].filter((x): x is string => Boolean(x));

  return (
    <div className="space-y-5">
      {error && <p role="alert" className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{error}</p>}
      {a.sent ? (
        <section className="space-y-3 rounded-lg border border-border bg-surface p-4 text-sm">
          <p className="font-medium">Enviado a {when(a.sent.at)} por {a.sent.byName}</p>
          <p className={cn(["falhou", "por_confirmar", "cancelada", "por_aprovar"].includes(a.sent.message) && "text-warning")}>{MESSAGE[a.sent.message] ?? "Sem notícias da mensagem."}{a.sent.messageError && ` ${a.sent.messageError}`}</p>
          <p>Recebido: {a.sent.receivedAt ? when(a.sent.receivedAt) : "ainda não"} · Campanha no ar: {a.sent.liveAt ? when(a.sent.liveAt) : "ainda não"}</p>
          <p className="text-muted-foreground">{a.sent.open ? `A ligação abre até ${when(a.sent.expiresAt)}.` : "A ligação já expirou."}</p>
          {a.sent.results.length > 0 && (
            <div className="space-y-2 border-t border-border pt-3">
              <table className="w-full text-left tabular-nums">
                <thead className="text-xs text-muted-foreground"><tr>{["Período", "Vendas", "Gasto", "Lucro", "ROAS"].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
                <tbody>
                  {a.sent.results.map((r) => {
                    const v = (n: number | null) => (n == null ? "em falta" : formatCurrency(n, r.currency));
                    return <tr key={r.days} className="border-t border-border"><td className="py-1.5 pr-3">{r.days} dias</td><td className="pr-3">{v(r.revenue)}</td><td className="pr-3">{v(r.spend)}</td><td className="pr-3">{v(r.profit)}</td><td>{r.roas ?? "em falta"}</td></tr>;
                  })}
                </tbody>
              </table>
              {a.sent.results.filter((r) => r.missing.length > 0).map((r) => <p key={r.days} className="text-warning">{r.days} dias: {r.missing.map((m) => MISSING[m]).join("; ")}.</p>)}
              {a.sent.conclusion && <p>{a.sent.conclusion}</p>}
            </div>
          )}
          {flow.canApprove && (
            <div className="flex flex-wrap gap-2">
              <a href={a.sent.link} target="_blank" rel="noopener noreferrer" className={secondary}>Ver o que a agência vê</a>
              <button type="button" className={secondary} onClick={() => navigator.clipboard.writeText(a.sent!.link).then(() => setCopied(true), () => setError("Não foi possível copiar."))}>{copied ? "Copiada" : "Copiar ligação"}</button>
              <button type="button" className={secondary} disabled={pending} onClick={() => { if (window.confirm("Anular a ligação? A agência deixa de a conseguir abrir.")) act(() => revokePackageAction(buildId)); }}>Anular ligação</button>
            </div>
          )}
        </section>
      ) : flow.canApprove ? (
        <section className="space-y-4 rounded-lg border border-border bg-surface p-4">
          <p className="text-sm text-muted-foreground">Seguem os {a.chosen} criativos escolhidos, a página da coleção e estes textos. A agência recebe uma mensagem curta no grupo com uma ligação privada, válida 30 dias.</p>
          <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <legend className="text-xs font-medium text-muted-foreground">País</legend>
            {Object.entries(COUNTRIES).map(([code, c]) => <label key={code} className="flex items-center gap-2"><input type="checkbox" checked={countries.includes(code)} onChange={() => setCountries((x) => (x.includes(code) ? x.filter((v) => v !== code) : [...x, code]))} />{c.name}</label>)}
          </fieldset>
          <div className="grid gap-4 md:grid-cols-2">
            <Lines label="Títulos" max={DELIVERY.headlines} limit={DELIVERY.headline} value={headlines} onChange={setHeadlines} />
            <Lines label="Textos" max={DELIVERY.descriptions} limit={DELIVERY.description} value={descriptions} onChange={setDescriptions} />
          </div>
          {missing.length > 0 && <ul className="list-disc pl-5 text-sm text-warning">{missing.map((m) => <li key={m}>{m}</li>)}</ul>}
          <button type="button" className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground disabled:opacity-50" disabled={pending || missing.length > 0} onClick={() => { if (window.confirm("Enviar este pacote para o grupo da agência?")) act(() => sendPackageAction({ buildId, countries, headlines: lines(headlines), descriptions: lines(descriptions) })); }}>{pending ? "A enviar…" : "Enviar para a agência"}</button>
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">Ainda não foi enviado. Para enviar, precisa da permissão «Aprovar coleções».</p>
      )}
    </div>
  );
}
