"use client";

import { useState } from "react";
import { saveProfileAction, saveRulesAction, setSuspensionAction } from "@/app/(app)/agencia/actions";
import { StateMenu } from "@/app/(app)/agencia/state-menu";
import { SuspendedBanner } from "@/app/(app)/agencia/suspended-banner";
import { Badge, Field, PageTitle, PickStore, Result, card, field, primary, secondary, useAction, whenText } from "@/app/(app)/agencia/ui";
import { Sensitive } from "@/components/privacy-mode";
import { useUnsavedText } from "@/components/unsaved-text";
import { COUNTRIES, DELIVERY } from "@/lib/agency/launch-core";
import type { AgencyAccess, AgencyStoreView } from "@/lib/agency/views";
import { AGENCY_MODES, MODE_INFO, modeWrites, type AgencyMode } from "@/lib/agency/states";
import { cn } from "@/lib/utils";

const asText = (n: number | null) => (n === null ? "" : String(n).replace(".", ","));
const asNumber = (s: string) => (s.trim() ? Number(s.trim().replace(/\s/g, "").replace(",", ".")) : null);

function RulesForm({ store, access }: { store: AgencyStoreView; access: AgencyAccess }) {
  const [mode, setMode] = useState<AgencyMode>(store.mode);
  const [breakeven, setBreakeven] = useState(asText(store.breakeven));
  const [start, setStart] = useState(asText(store.startBudget));
  const [cap, setCap] = useState(asText(store.campaignCap));
  const [storeCap, setStoreCap] = useState(asText(store.storeCap));
  const { pending, result, run } = useAction();
  const off = !access.isOwner || pending;
  useUnsavedText(
    access.isOwner &&
      (mode !== store.mode || asNumber(breakeven) !== store.breakeven || asNumber(start) !== store.startBudget || asNumber(cap) !== store.campaignCap || asNumber(storeCap) !== store.storeCap),
  );
  const num = (name: string, label: string, value: string, set: (v: string) => void, hint: string) => (
    <Field label={label} hint={hint}>{(id) => <input id={id} name={name} inputMode="decimal" autoComplete="off" data-sensitive disabled={off} value={value} onChange={(e) => set(e.target.value)} className={cn(field, "tabular-nums")} />}</Field>
  );
  return (
    <form
      className={cn(card, "space-y-5")}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveRulesAction(store.id, { mode, breakeven: asNumber(breakeven), startBudget: asNumber(start) ?? NaN, campaignCap: asNumber(cap), storeCap: asNumber(storeCap) }));
      }}
    >
      <div>
        <h2 className="font-semibold">Como a Agência trabalha nesta loja</h2>
        {!access.isOwner && <p className="mt-1 text-sm text-muted-foreground">Só o proprietário muda estes valores.</p>}
      </div>
      <fieldset disabled={off} className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">Modo</legend>
        {AGENCY_MODES.map((m) => (
          <label key={m} className={cn("flex cursor-pointer gap-3 rounded-xl border p-3 has-disabled:cursor-not-allowed has-focus-visible:ring-2 has-focus-visible:ring-accent/40", mode === m ? "border-accent bg-accent/10" : "border-border hover:bg-muted/60")}>
            <input type="radio" name="modo" value={m} checked={mode === m} onChange={() => setMode(m)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
            <span>
              <span className="block text-sm font-medium">{MODE_INFO[m].label}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{MODE_INFO[m].help}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {modeWrites(mode) && !access.writesOn && <p className="rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm">As alterações no Google estão desligadas na app. Neste modo haverá propostas, mas nenhuma será feita.</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {num("breakeven", "ROAS mínimo", breakeven, setBreakeven, "Abaixo disto a loja perde dinheiro.")}
        {num("startBudget", `Orçamento inicial por dia (${store.currency})`, start, setStart, "Com que começa cada campanha nova.")}
        {num("campaignCap", `Teto por campanha e por dia (${store.currency})`, cap, setCap, "Nenhuma campanha sobe acima disto.")}
        {num("storeCap", `Teto da loja por dia (${store.currency})`, storeCap, setStoreCap, "Soma das campanhas ligadas.")}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {access.isOwner && <button type="submit" disabled={pending} className={primary}>{pending ? "A guardar…" : "Guardar"}</button>}
        <Result result={result} />
      </div>
    </form>
  );
}

function ProfileForm({ store, access }: { store: AgencyStoreView; access: AgencyAccess }) {
  const [businessName, setName] = useState(store.businessName);
  const [logoUrl, setLogo] = useState(store.logoUrl);
  const [countries, setCountries] = useState(store.countries);
  const { pending, result, run } = useAction();
  const off = !access.canEdit || pending;
  useUnsavedText(access.canEdit && (businessName.trim() !== store.businessName || logoUrl.trim() !== store.logoUrl || [...countries].sort().join() !== [...store.countries].sort().join()));
  return (
    <form
      className={cn(card, "space-y-5")}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveProfileAction(store.id, { businessName, logoUrl, countries }));
      }}
    >
      <h2 className="font-semibold">Dados dos anúncios</h2>
      <Field label="Nome da marca" hint={`Aparece em cada anúncio. Até ${DELIVERY.businessName} caracteres.`}>
        {(id) => <input id={id} name="businessName" autoComplete="off" disabled={off} value={businessName} maxLength={DELIVERY.businessName} onChange={(e) => setName(e.target.value)} className={field} />}
      </Field>
      <Field label="Endereço do logótipo" hint="Imagem quadrada, com 128 × 128 ou mais, nos Ficheiros da Shopify.">
        {(id) => <input id={id} name="logoUrl" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://cdn.shopify.com/…" disabled={off} value={logoUrl} onChange={(e) => setLogo(e.target.value)} className={field} />}
      </Field>
      <fieldset disabled={off}>
        <legend className="text-sm font-medium">Países das campanhas novas</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {Object.entries(COUNTRIES).map(([code, c]) => {
            const on = countries.includes(code);
            return (
              <button key={code} type="button" aria-pressed={on} onClick={() => setCountries(on ? countries.filter((x) => x !== code) : [...countries, code])} className={cn(secondary, on && "border-accent bg-accent/10 text-accent")}>
                {c.name}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        {access.canEdit && <button type="submit" disabled={pending} className={primary}>{pending ? "A guardar…" : "Guardar"}</button>}
        <Result result={result} />
      </div>
    </form>
  );
}

function Suspension({ store, access }: { store: AgencyStoreView; access: AgencyAccess }) {
  const { pending, result, run } = useAction();
  if (!access.canEdit || (store.suspended && !access.isOwner)) return null;
  return (
    <section className={cn(card, "flex flex-wrap items-center justify-between gap-3")}>
      <div className="max-w-lg">
        <h2 className="font-semibold">Conta Google</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {store.suspended ? "Diga aqui quando o Google devolver a conta. Isto não altera nada no Google." : "Se o Google suspender a conta, marque-o aqui. O estado fica fechado e nada se decide."}
        </p>
        <Result result={result} />
      </div>
      <button type="button" disabled={pending} onClick={() => run(() => setSuspensionAction(store.id, !store.suspended, 0))} className={secondary}>
        {store.suspended ? "A conta voltou" : "Marcar como suspensa"}
      </button>
    </section>
  );
}

export function SettingsClient({ stores, store, access }: { stores: AgencyStoreView[]; store: AgencyStoreView | null; access: AgencyAccess }) {
  if (!store)
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <PageTitle title="Definições da loja" />
        <PickStore stores={stores} text="Escolha a loja" />
      </div>
    );
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageTitle
        title="Definições da loja"
        sub={<><Sensitive>{store.name}</Sensitive>, <Sensitive>{store.domain}</Sensitive></>}
        badge={<StateMenu key={store.id} store={store} canEdit={access.canEdit} isOwner={access.isOwner} />}
        side={<Badge tone={store.suspended ? "bad" : store.enrolled ? "accent" : "neutral"}>{store.suspended ? "Suspensa" : MODE_INFO[store.mode].label}</Badge>}
      />
      {store.suspended && <SuspendedBanner store={store} canEdit={access.canEdit} />}
      <RulesForm store={store} access={access} />
      <ProfileForm store={store} access={access} />
      <Suspension store={store} access={access} />
      {store.history.length > 0 && (
        <details className={card}>
          <summary className="cursor-pointer font-semibold">Histórico de mudanças</summary>
          <ul className="mt-3 divide-y divide-border text-sm">
            {store.history.map((h, i) => (
              <li key={i} className="py-2.5">
                <Sensitive>{h.text}</Sensitive>
                <p className="text-xs text-muted-foreground">{h.at && whenText(h.at)}, por {h.by}{h.note && `. ${h.note}`}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
