import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { EmailApprovalPanel } from "@/app/(app)/emails/approval-client";
import { RefreshEmails } from "@/app/(app)/emails/refresh-client";
import { HelpTip } from "@/components/help-tip";
import { getCurrentUser } from "@/lib/auth";
import { emailSendsOn, loadApprovals, type StoreApproval } from "@/lib/email/approvals";
import { FLOW_KIND_LABEL, type FlowRow } from "@/lib/email/flows-core";
import { loadEmailBoards, type StoreEmails } from "@/lib/email/stats";
import { roleRank } from "@/lib/rbac";
import { formatCurrency } from "@/lib/utils";

export const metadata: Metadata = { title: "Emails" };
export const dynamic = "force-dynamic";
/** Também limita as ações da página. Tem de ficar abaixo do tempo ao fim do qual um envio conta como parado. */
export const maxDuration = 120;

const int = (n: number) => new Intl.NumberFormat("pt-PT").format(n);
const percent = new Intl.NumberFormat("pt-PT", { style: "percent", maximumFractionDigits: 1 });
const dayFormat = new Intl.DateTimeFormat("pt-PT", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
const day = (k: string) => dayFormat.format(new Date(`${k}T00:00:00Z`));
const when = (iso: string) => new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(new Date(iso));

type Search = Partial<Record<"store" | "period" | "from" | "to" | "dates", string | string[]>>;

export default async function EmailsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const params = await searchParams;
  const one = (k: keyof Search) => (typeof params[k] === "string" ? params[k] : undefined);
  const storeId = one("store") || null;
  const { currency, stores } = await loadEmailBoards(user, storeId, { period: one("period"), from: one("from"), to: one("to"), dates: one("dates") });
  const approvals = await loadApprovals(stores);
  const access = { isOwner: user.role === "owner", canPrepare: Boolean(storeId) && roleRank(user.role) >= roleRank("editor"), canRefresh: roleRank(user.role) >= roleRank("editor"), sendsOn: emailSendsOn() };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <h1 className="break-words text-2xl font-semibold tracking-tight">
        Emails
        {storeId && stores[0] && (
          <>
            {" · "}
            <span data-sensitive>{stores[0].name}</span>
          </>
        )}
      </h1>
      {stores.length === 0 && <p className="text-sm text-muted-foreground">Não há lojas Shopify para mostrar.</p>}
      {stores.map((s) => (
        <StoreBoard key={s.id} store={s} currency={currency} showName={!storeId} approval={approvals[s.id]} access={access} />
      ))}
    </div>
  );
}

type Access = { isOwner: boolean; canPrepare: boolean; canRefresh: boolean; sendsOn: boolean };

function StoreBoard({ store: s, currency, showName, approval, access }: { store: StoreEmails; currency: string; showName: boolean; approval: StoreApproval; access: Access }) {
  const { board } = s;
  const money = (n: number) => formatCurrency(n, currency);
  return (
    <section className="space-y-3" aria-label={showName ? s.name : "Resultados dos emails"}>
      {showName && (
        <h2 className="break-words text-lg font-semibold" data-sensitive>
          {s.name}
        </h2>
      )}

      {s.warnings.map((w) => (
        <div key={w.id} className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/5 p-4">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 break-words">
            <p className="font-medium">{w.title}</p>
            <p className="mt-1 text-sm text-muted-foreground">{w.text}</p>
          </div>
        </div>
      ))}
      {(approval.open || access.canPrepare) && <EmailApprovalPanel storeId={s.id} a={approval} isOwner={access.isOwner} canPrepare={access.canPrepare} sendsOn={access.sendsOn} />}
      {s.error && <p className="text-sm text-negative">A última leitura na Shopify falhou: {s.error}</p>}
      {!s.readAt && !s.error && <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">Ainda sem dados. Aparecem na próxima atualização da loja{access.canRefresh ? ", ou já se carregar em «Atualizar agora»" : ""}.</p>}

      {s.readAt && board.flows.length === 0 && (
        <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">Neste período não saiu nenhum email da Shopify, nem houve visitas ou vendas por email.</p>
      )}
      {s.readAt && board.flows.length > 0 && (
        <>
          {s.warnings.length === 0 && !approval.open && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <CheckCircle2 className="h-4 w-4 text-positive" aria-hidden />
              Nada para fazer.
            </p>
          )}
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Total label="Enviados" value={board.sent === null ? "—" : int(board.sent)} help="Emails que a Shopify enviou neste período, automáticos e únicos." />
            <Total label="Visitas" value={int(board.visits)} help="Entradas na loja por um link de um email. A mesma pessoa pode entrar mais do que uma vez." />
            <Total label="Encomendas" value={int(board.orders)} note={share(board.orders, board.sent)} help="Encomendas em que a última visita antes da compra veio de um email da Shopify. A página do Messaging pode mostrar mais, porque também conta quem clicou no email e voltou depois por outro caminho." />
            <Total label="Vendas por email" value={money(board.revenue)} help="O valor dessas encomendas, já sem os reembolsos." />
            <Total label="Margem" value={board.margin === null ? "—" : money(board.margin)} help={s.dailyCost ? "Esta loja tem os custos por dia, por isso não há margem por encomenda." : "Vendas menos custo dos produtos e taxas de pagamento. Aparece «—» quando falta o custo de alguma encomenda."} />
            <Total label="Queixas de spam" value={board.sent === null ? "—" : int(board.complaints)} note={share(board.complaints, board.sent)} help={`Pessoas que marcaram o email como spam. O Gmail pede menos de 0,3% dos enviados; acima disso, os emails podem ir parar ao lixo. Neste período, ${int(board.unsubscribes)} deixaram de querer emails.`} />
          </dl>
          <FlowTable flows={board.flows} money={money} />
          {board.unknownOrders > 0 && (
            <p className="text-sm text-muted-foreground">
              {board.unknownOrders === 1 ? "1 encomenda ainda não chegou" : `${int(board.unknownOrders)} encomendas ainda não chegaram`} à app: o valor não está nas vendas acima.
            </p>
          )}
        </>
      )}
      {s.sendsError && !s.error && <p className="text-sm text-negative">Não foi possível ler quantos emails saíram: {s.sendsError}</p>}
      {access.canRefresh && <RefreshEmails storeId={s.id} storeName={s.name} />}
      {s.readAt && <p className="text-xs text-muted-foreground">Lido na Shopify a {when(s.readAt)}.{s.startsAt && ` Só há emails desde ${day(s.startsAt)}.`}</p>}
    </section>
  );
}

/** Sem envios no período não há percentagem: pode haver encomendas de emails enviados antes. */
const share = (n: number, sent: number | null) => (sent ? `${percent.format(n / sent)} dos enviados` : undefined);

function Total({ label, value, note, help }: { label: string; value: string; note?: string; help?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <dt className="flex items-center gap-1 text-sm text-muted-foreground">
        {label}
        {help && <HelpTip label={label}>{help}</HelpTip>}
      </dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums" data-sensitive>
        {value}
        {note && <span className="block text-xs font-normal text-muted-foreground">{note}</span>}
      </dd>
    </div>
  );
}

function FlowTable({ flows, money }: { flows: FlowRow[]; money: (n: number) => string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th scope="col" className="px-4 py-3 font-medium">Email</th>
            <th scope="col" className="px-4 py-3 text-right font-medium">Enviados</th>
            <th scope="col" className="px-4 py-3 text-right font-medium">Visitas</th>
            <th scope="col" className="px-4 py-3 text-right font-medium">Encomendas</th>
            <th scope="col" className="px-4 py-3 text-right font-medium">Vendas</th>
            <th scope="col" className="px-4 py-3 text-right font-medium">Margem</th>
            <th scope="col" className="whitespace-nowrap px-4 py-3 text-right font-medium">Último envio</th>
          </tr>
        </thead>
        <tbody>
          {flows.map((f) => (
            <tr key={f.campaign} className="border-b border-border last:border-0">
              <th scope="row" className="min-w-48 px-4 py-3 text-left font-medium [overflow-wrap:anywhere]">
                {f.name}
                <span className="block text-xs font-normal text-muted-foreground">{FLOW_KIND_LABEL[f.kind]}</span>
              </th>
              <td className="px-4 py-3 text-right tabular-nums">{f.sent === null ? "—" : int(f.sent)}</td>
              <td className="px-4 py-3 text-right tabular-nums">{int(f.visits)}</td>
              <td className="px-4 py-3 text-right tabular-nums">{int(f.orders)}</td>
              <td className="px-4 py-3 text-right tabular-nums" data-sensitive>{f.revenue === null ? "—" : money(f.revenue)}</td>
              <td className="px-4 py-3 text-right tabular-nums" data-sensitive>{f.margin === null ? "—" : money(f.margin)}</td>
              <td className="px-4 py-3 text-right tabular-nums">{f.lastSent ? day(f.lastSent) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
