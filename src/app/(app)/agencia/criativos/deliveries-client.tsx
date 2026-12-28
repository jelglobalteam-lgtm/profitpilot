"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Folder, ImageOff, Plus, Search } from "lucide-react";
import { removeDeliveryAction, resolveDeliveryAction, saveDeliveryAction, scheduleDeliveryAction, unscheduleDeliveryAction, type DeliveryForm } from "@/app/(app)/agencia/actions";
import { Badge, Field, PageTitle, PickStore, Result, SidePanel, card, dayText, field, moneyText, pill, primary, secondary, useAction } from "@/app/(app)/agencia/ui";
import { Sensitive } from "@/components/privacy-mode";
import { useUnsavedText } from "@/components/unsaved-text";
import { COUNTRIES, DELIVERY, IMAGE_FORMATS } from "@/lib/agency/launch-core";
import type { AgencyAccess, AgencyStoreView, BuildOption, DeliveryView } from "@/lib/agency/views";
import { STATE_INFO, modeWrites } from "@/lib/agency/states";
import { cn } from "@/lib/utils";

const STATUS: Record<DeliveryView["status"], { label: string; tone: "neutral" | "good" | "bad" | "warn" | "accent" }> = {
  draft: { label: "Rascunho", tone: "neutral" },
  scheduled: { label: "Agendada", tone: "accent" },
  launching: { label: "A publicar", tone: "accent" },
  published: { label: "Publicada", tone: "good" },
  failed: { label: "Não publicada", tone: "bad" },
  unconfirmed: { label: "Por confirmar", tone: "warn" },
};
const FILTERS = [
  { id: "all", label: "Todas" },
  { id: "draft", label: "Rascunhos" },
  { id: "scheduled", label: "Agendadas" },
  { id: "published", label: "Publicadas" },
] as const;
type Filter = (typeof FILTERS)[number]["id"];
const inFilter = (d: DeliveryView, f: Filter) =>
  f === "all" || (f === "draft" ? d.status === "draft" || d.status === "failed" : f === "scheduled" ? d.status === "scheduled" || d.status === "launching" || d.status === "unconfirmed" : d.status === "published");

function Thumbs({ ids }: { ids: string[] }) {
  if (!ids.length)
    return (
      <div className="grid h-28 place-items-center rounded-xl bg-muted text-muted-foreground">
        <ImageOff className="h-5 w-5" aria-label="Sem imagens" />
      </div>
    );
  return (
    <div className="grid h-28 grid-cols-3 gap-1 overflow-hidden rounded-xl">
      {ids.slice(0, 3).map((id) => (
        // eslint-disable-next-line @next/next/no-img-element -- servida pela rota da Montagem, com sessão
        <img key={id} src={`/api/collection-builds/assets/${id}?w=300`} alt="" width={300} height={300} loading="lazy" className="h-28 w-full bg-muted object-cover" />
      ))}
    </div>
  );
}

function DeliveryPanel({ store, delivery, builds, earliest, onClose }: { store: AgencyStoreView; delivery: DeliveryView | null; builds: BuildOption[]; earliest: string; onClose: () => void }) {
  const [first] = useState<DeliveryForm>(() =>
    delivery
      ? { name: delivery.name, buildId: delivery.buildId, url: delivery.url, countries: delivery.countries, headlines: delivery.headlines, descriptions: delivery.descriptions, publishOn: delivery.publishOn > earliest ? delivery.publishOn : earliest }
      : { name: "", buildId: "", url: "", countries: store.countries, headlines: [], descriptions: [], publishOn: earliest },
  );
  const [f, setF] = useState(first);
  const [leaving, setLeaving] = useState(false);
  const dirty = JSON.stringify(f) !== JSON.stringify(first);
  useUnsavedText(dirty);
  // A pergunta comum da app ficaria por baixo deste painel: aqui faz-se no rodapé.
  const askClose = () => (dirty ? setLeaving(true) : onClose());
  const { pending, result, run } = useAction();
  const set = (o: Partial<DeliveryForm>) => setF((v) => ({ ...v, ...o }));
  const build = builds.find((b) => b.id === f.buildId);
  const info = STATE_INFO[store.state];
  const long = (list: string[], limit: number) => list.filter((l) => l.trim().length > limit).length;
  const area = (label: string, key: "headlines" | "descriptions", max: number, limit: number) => {
    const n = f[key].filter((l) => l.trim()).length;
    const bad = long(f[key], limit);
    return (
      <Field label={label} hint={`Um por linha. ${n} de ${max}, com ${limit} caracteres no máximo.${bad ? ` ${bad === 1 ? "Uma linha passa" : `${bad} linhas passam`} o limite.` : ""}`}>
        {(id) => <textarea id={id} name={key} autoComplete="off" rows={max} value={f[key].join("\n")} aria-invalid={bad > 0 || n > max} onChange={(e) => set({ [key]: e.target.value.split("\n") })} className={cn(field, "py-2 aria-invalid:border-negative")} />}
      </Field>
    );
  };
  return (
    <SidePanel
      title={delivery ? "Editar entrega" : "Nova entrega"}
      sub="Uma coleção dá uma campanha."
      onClose={askClose}
      onClosed={onClose}
      footer={
        leaving ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm">Se sair agora, perde o que escreveu.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onClose} className={secondary}>Sair sem guardar</button>
            <button type="button" autoFocus onClick={() => setLeaving(false)} className={cn(primary, "flex-1")}>Continuar a escrever</button>
          </div>
        </div>
        ) : (
        <div className="space-y-2">
          <Result result={result} />
          <div className="flex gap-2">
            <button type="button" onClick={askClose} className={secondary}>Cancelar</button>
            <button type="button" disabled={pending} onClick={() => run(() => saveDeliveryAction(store.id, delivery?.id ?? null, f), onClose)} className={cn(primary, "flex-1")}>
              {pending ? "A guardar…" : delivery ? "Guardar" : "Criar entrega"}
            </button>
          </div>
        </div>
        )
      }
    >
      {!info.launch ? (
        <p className="rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm">A loja está em {info.label}. Pode preparar a entrega, mas ela não sai enquanto o estado não mudar.</p>
      ) : (
        store.state === "maintain" && <p className="rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm">A loja está em Maintain. A campanha sai na mesma e acrescenta gasto por dia.</p>
      )}
      <Field label="Imagens da Montagem" hint={build ? `${build.images} imagens escolhidas.` : `Até ${DELIVERY.images} por coleção, nas medidas ${IMAGE_FORMATS}. Só aparecem montagens desta loja com imagens escolhidas.`}>
        {(id) => (
          <select
            id={id}
            name="buildId"
            value={f.buildId}
            onChange={(e) => {
              const b = builds.find((x) => x.id === e.target.value);
              set({ buildId: e.target.value, ...(b && !f.name ? { name: b.label.split(" · ").slice(1).join(" · ") } : {}), ...(b?.url && !f.url ? { url: b.url } : {}) });
            }}
            className={field}
          >
            <option value="">Escolher montagem</option>
            {builds.map((b) => (
              <option key={b.id} value={b.id}>{b.label} ({b.images})</option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Nome">{(id) => <input id={id} name="name" autoComplete="off" value={f.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} className={field} />}</Field>
      <Field label="Endereço da coleção">{(id) => <input id={id} name="url" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://exemplo.com/collections/…" value={f.url} onChange={(e) => set({ url: e.target.value })} className={field} />}</Field>
      <fieldset>
        <legend className="text-sm font-medium">Países</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {Object.entries(COUNTRIES).map(([code, c]) => {
            const on = f.countries.includes(code);
            return (
              <button key={code} type="button" aria-pressed={on} onClick={() => set({ countries: on ? f.countries.filter((x) => x !== code) : [...f.countries, code] })} className={cn(secondary, on && "border-accent bg-accent/10 text-accent")}>
                {c.name}
              </button>
            );
          })}
        </div>
      </fieldset>
      {area("Títulos", "headlines", DELIVERY.headlines, DELIVERY.headline)}
      {area("Textos", "descriptions", DELIVERY.descriptions, DELIVERY.description)}
      <Field label="Publicar a" hint="Sai na passagem da manhã desse dia, depois do sim do proprietário.">
        {(id) => <input id={id} name="publishOn" type="date" autoComplete="off" min={earliest} value={f.publishOn} onChange={(e) => set({ publishOn: e.target.value })} className={field} />}
      </Field>
    </SidePanel>
  );
}

function DeliveryCard({ d, store, access, onEdit }: { d: DeliveryView; store: AgencyStoreView; access: AgencyAccess; onEdit: () => void }) {
  const { pending, result, run } = useAction();
  const [sure, setSure] = useState<"remove" | "schedule" | null>(null);
  const editable = access.canEdit && (d.status === "draft" || d.status === "failed");
  const ready = d.problems.length === 0;
  return (
    <li className={cn(card, "flex flex-col gap-3 sm:p-4")}>
      <Thumbs ids={d.images} />
      <div>
        <div className="flex items-start justify-between gap-2">
          <p className="flex min-w-0 items-center gap-2 font-medium"><Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /><Sensitive className="break-words">{d.name}</Sensitive></p>
          <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          <Sensitive>{d.storeName}</Sensitive>, {d.images.length === 1 ? "1 imagem" : `${d.images.length} imagens`}
          {d.status === "scheduled" && `, sai a ${dayText(d.publishOn)}`}
          {d.status === "published" && d.publishedAt && `, publicada a ${dayText(d.publishedAt.slice(0, 10))}`}
        </p>
      </div>
      {d.error && <p className="text-sm text-negative">{d.error}</p>}
      {editable && !ready && (
        <div className="text-sm">
          <p className="font-medium">Falta para publicar:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
            {d.problems.map((x) => <li key={x}>{x}</li>)}
          </ul>
        </div>
      )}
      {editable && ready && !modeWrites(store.mode) && <p className="text-sm text-muted-foreground">Pronta. Só se pode publicar com a loja em Aprovar ou Automática.</p>}
      {editable && ready && modeWrites(store.mode) && !access.isOwner && <p className="text-sm text-muted-foreground">Pronta. Falta o sim do proprietário.</p>}
      <Result result={result} />
      {sure ? (
        <div className="mt-auto space-y-2 rounded-xl bg-muted p-3">
          <p className="text-sm">
            {sure === "remove" ? "Retirar esta entrega?" : <>Publicar uma campanha nova com <Sensitive className="font-semibold">{moneyText(store.startBudget, store.currency)} por dia</Sensitive>, a partir de {dayText(d.publishOn || "")}?</>}
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={pending} onClick={() => run(() => (sure === "remove" ? removeDeliveryAction(d.id) : scheduleDeliveryAction(d.id)), () => setSure(null))} className={primary}>{sure === "remove" ? "Retirar" : "Agendar"}</button>
            <button type="button" onClick={() => setSure(null)} className={secondary}>Voltar</button>
          </div>
        </div>
      ) : (
        <div className="mt-auto flex flex-wrap gap-2 empty:hidden">
          {editable && ready && modeWrites(store.mode) && access.isOwner && <button type="button" onClick={() => setSure("schedule")} className={primary}>Agendar</button>}
          {editable && <button type="button" onClick={onEdit} className={secondary}>Editar</button>}
          {editable && <button type="button" onClick={() => setSure("remove")} className={cn(pill, "text-muted-foreground hover:bg-muted")}>Retirar</button>}
          {access.canEdit && d.status === "scheduled" && <button type="button" disabled={pending} onClick={() => run(() => unscheduleDeliveryAction(d.id))} className={secondary}>Cancelar agendamento</button>}
          {access.isOwner && d.status === "unconfirmed" && (
            <>
              <button type="button" disabled={pending} onClick={() => run(() => resolveDeliveryAction(d.id, true))} className={secondary}>Está no Google</button>
              <button type="button" disabled={pending} onClick={() => run(() => resolveDeliveryAction(d.id, false))} className={secondary}>Não ficou feita</button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

export function DeliveriesClient({ stores, store, deliveries, builds, earliest, access }: { stores: AgencyStoreView[]; store: AgencyStoreView | null; deliveries: DeliveryView[]; builds: BuildOption[]; earliest: string; access: AgencyAccess }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [panel, setPanel] = useState<{ delivery: DeliveryView | null } | null>(null);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const shown = useMemo(() => deliveries.filter((d) => inFilter(d, filter) && `${d.name} ${d.storeName}`.toLowerCase().includes(q.trim().toLowerCase())), [deliveries, filter, q]);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageTitle title="Criativos" sub={<><Sensitive>{store?.name ?? "Todas as lojas"}</Sensitive>, {deliveries.length === 1 ? "1 entrega" : `${deliveries.length} entregas`}</>} />
      {!store && <PickStore stores={stores} text="Escolha a loja para criar uma entrega" />}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Mostrar">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} className={cn(pill, filter === f.id ? "bg-foreground text-background" : "border border-border hover:bg-muted")}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input type="search" name="q" autoComplete="off" aria-label="Procurar entregas" placeholder="Procurar entregas…" value={q} onChange={(e) => setQ(e.target.value)} className={cn(field, "rounded-full pl-10")} />
        </div>
        {store && access.canEdit && (
          <button type="button" onClick={() => setPanel({ delivery: null })} className={cn(primary, "min-h-11")}>
            <Plus className="h-4 w-4" aria-hidden /> Nova entrega
          </button>
        )}
      </div>
      {shown.length === 0 ? (
        <p className={cn(card, "text-sm text-muted-foreground")}>
          {deliveries.length ? "Nenhuma entrega com esta escolha." : store ? "Ainda não há entregas desta loja. Crie a primeira com as imagens de uma montagem." : "Ainda não há entregas."}
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((d) => {
            const s = stores.find((x) => x.id === d.storeId)!;
            return (
              <DeliveryCard
                key={d.id}
                d={d}
                store={s}
                access={access}
                onEdit={() => {
                  if (store) return setPanel({ delivery: d });
                  // As montagens carregam-se por loja: abre primeiro a loja da entrega.
                  const next = new URLSearchParams(params);
                  next.set("store", d.storeId);
                  router.push(`${pathname}?${next}`);
                }}
              />
            );
          })}
        </ul>
      )}
      {panel && store && <DeliveryPanel store={store} delivery={panel.delivery} builds={builds} earliest={earliest} onClose={() => setPanel(null)} />}
    </div>
  );
}
