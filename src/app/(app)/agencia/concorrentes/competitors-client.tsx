"use client";

import { useState } from "react";
import { ExternalLink, Plus, Trash2 } from "lucide-react";
import { saveCompetitorsAction } from "@/app/(app)/agencia/actions";
import { Field, PageTitle, PickStore, Result, card, field, primary, useAction } from "@/app/(app)/agencia/ui";
import { Sensitive } from "@/components/privacy-mode";
import { useUnsavedText } from "@/components/unsaved-text";
import type { AgencyAccess, AgencyStoreView } from "@/lib/agency/views";
import { cn } from "@/lib/utils";

const MAX = 10;

export function CompetitorsClient({ stores, store, access }: { stores: AgencyStoreView[]; store: AgencyStoreView | null; access: AgencyAccess }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  useUnsavedText(!!name.trim() || !!url.trim());
  const { pending, result, run } = useAction();
  const list = store?.competitors ?? [];
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageTitle title="Concorrentes" sub={store ? <><Sensitive>{store.name}</Sensitive>, {list.length} de {MAX}</> : `Até ${MAX} por loja`} />
      {!store ? (
        <PickStore stores={stores} text="Escolha a loja" />
      ) : (
        <>
          <section className={cn(card, "p-2 sm:p-3")}>
            {list.length === 0 && <p className="p-3 text-sm text-muted-foreground">Ainda não há concorrentes nesta loja.</p>}
            <ul className="divide-y divide-border">
              {list.map((c, i) => (
                <li key={`${c.url}-${i}`} className="flex items-center justify-between gap-3 p-3">
                  <a href={c.url} target="_blank" rel="noreferrer noopener" className="min-w-0 hover:underline">
                    <span className="flex items-center gap-1.5 font-medium">{c.name} <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" aria-hidden /></span>
                    <span className="block truncate text-sm text-muted-foreground">{c.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</span>
                  </a>
                  {access.canEdit && (
                    <button type="button" disabled={pending} aria-label={`Retirar ${c.name}`} onClick={() => run(() => saveCompetitorsAction(store.id, list.filter((_, j) => j !== i)))} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {access.canEdit && list.length < MAX && (
            <form
              className={cn(card, "space-y-4")}
              onSubmit={(e) => {
                e.preventDefault();
                const site = url.trim();
                run(
                  () => saveCompetitorsAction(store.id, [...list, { name, url: site && !/^https?:\/\//.test(site) ? `https://${site}` : site }]),
                  () => {
                    setName("");
                    setUrl("");
                  },
                );
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Nome">{(id) => <input id={id} name="name" autoComplete="off" required value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={field} />}</Field>
                <Field label="Site">{(id) => <input id={id} name="site" autoComplete="off" spellCheck={false} required inputMode="url" placeholder="exemplo.com…" value={url} maxLength={300} onChange={(e) => setUrl(e.target.value)} className={field} />}</Field>
              </div>
              <button type="submit" disabled={pending} className={primary}><Plus className="h-4 w-4" aria-hidden /> Juntar concorrente</button>
            </form>
          )}
          <Result result={result} />
        </>
      )}
    </div>
  );
}
