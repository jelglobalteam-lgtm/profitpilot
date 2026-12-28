"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AttentionBang } from "@/components/attention-bang";
import { Check, Loader2, X } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import { DoubleTaxList, MiaStatusLine, MiaWeekly } from "./mia-weekly";
import type { InvoiceFinding } from "@/lib/cs-invoice-check";
import { INVOICE_KIND_LABEL, invoiceActions, isPayIssue, type InvoiceKind } from "@/lib/cs-invoices";
import type { InvoiceData } from "@/lib/cs-invoice-data";
import { saveOrError, shownAsPaid, type PaidMark } from "@/lib/invoice-paid-mark";
import { TAP_PRESS } from "@/lib/ui-press";
import { cn } from "@/lib/utils";
import { isAwaitingProof, isPaymentIssue } from "@/lib/cs-pending-items";
import { useConfirmMiaSend } from "./mia-send-guard";
import { addCsInvoiceAction, importInvoicePdfAction, checkMiaInvoiceAction, setCsInvoicePaidAction } from "./invoice-actions";

function LineChecker({ canEdit }: { canEdit: boolean }) {
  const [fee, setFee] = useState("5");
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ lines?: number; findings?: InvoiceFinding[]; message?: string; error?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const confirmSend = useConfirmMiaSend();

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Quando a Mia enviar a lista por encomenda (Settlement List), cole as linhas no formato encomenda;valor
        (opcionalmente ;produto;preço unitário). Confere duplicados, valores acima da tarifa, encomendas canceladas ou
        inexistentes e preços diferentes da última cotação.
      </p>
      <label className="flex items-center gap-2 text-sm">
        Imposto por encomenda (€)
        <input className="w-20 rounded-md border border-border bg-background px-2 py-1" value={fee} onChange={(e) => setFee(e.target.value)} />
      </label>
      <input
        type="file"
        accept=".txt,.csv,text/plain,text/csv"
        className="block text-xs"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) setText(await file.text());
        }}
      />
      <textarea
        rows={8}
        className="w-full rounded-md border border-border bg-background p-2 font-mono text-sm"
        placeholder={"1001;3\n1002;3\n1002;3"}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {canEdit && (
        <button
          type="button"
          disabled={pending || !text.trim()}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
          onClick={() => start(async () => {
            const r = await saveOrError(() => checkMiaInvoiceAction(text, Number(fee.replace(",", "."))), "Não foi possível conferir. Verifique a ligação e tente outra vez.");
            setResult(r.result ?? { error: r.error });
          })}
        >
          {pending ? "A conferir…" : "Conferir fatura"}
        </button>
      )}
      {result?.error && <p className="text-sm text-negative">{result.error}</p>}
      {result?.findings && (
        <div className="space-y-2">
          <p className="text-sm">
            {result.lines} linhas conferidas,{" "}
            {result.findings.length === 0 ? "sem divergências." : `${result.findings.length} divergências.`}
          </p>
          {result.findings.length > 0 && (
            <ul className="space-y-1 rounded-lg border border-border bg-surface p-3 text-sm">
              {result.findings.map((f, i) => (
                <li key={i}>{f.message}</li>
              ))}
            </ul>
          )}
          {result.message && (
            <div className="space-y-2">
              <textarea readOnly rows={6} className="w-full rounded-md border border-border bg-background p-2 text-sm" value={result.message} />
              <button
                type="button"
                className="rounded-md border border-border px-3 py-1 text-sm"
                onClick={() =>
                  confirmSend(async () => {
                    await navigator.clipboard.writeText(result.message ?? "");
                    setCopied(true);
                  })
                }
              >
                {copied ? "Copiado" : "Copiar mensagem à Mia"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));
const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" }) : "—";
const money = (n: number, c: string) =>
  new Intl.NumberFormat("pt-PT", { style: "currency", currency: c }).format(n);

const PAID_BUTTON =
  "inline-flex min-h-10 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted active:border-accent active:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-70";

function Saving({ children }: { children: string }) {
  return (
    <>
      <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />
      {children}
    </>
  );
}

/** Visto «Paga» da tabela: mostra logo o que se escolheu e diz se ficou gravado. */
function PaidCheckbox({ number, saved, mark, disabled, onChange }: { number: string; saved: boolean; mark?: PaidMark; disabled: boolean; onChange: (paid: boolean) => void }) {
  const saving = mark?.status === "saving";
  return (
    <div className="space-y-1">
      <input
        type="checkbox"
        aria-label={`${number} paga`}
        checked={saving ? mark.target : shownAsPaid(mark, saved)}
        disabled={disabled || saving}
        onChange={(e) => onChange(e.target.checked)}
      />
      <p role="status" className="whitespace-nowrap text-xs text-muted-foreground">
        {saving ? "A gravar…" : mark?.status === "done" ? "Gravado" : ""}
      </p>
      {mark?.status === "error" && <p role="alert" className="text-xs text-negative">{mark.error}</p>}
    </div>
  );
}

export function InvoicesTab({ data, canEdit, only, onLeaveOnly }: { /** Linha do «Para decidir» que abriu o separador: mostra só o que ela conta. */ only: "confirmar" | "pagamentos" | null; onLeaveOnly: () => void; data: InvoiceData; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [marks, setMarks] = useState<Record<string, PaidMark>>({});
  const [kind, setKind] = useState<InvoiceKind>("mia_imposto");
  const [f, setF] = useState<Record<string, string>>({});
  const [pdf, setPdf] = useState<File | null>(null);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setF((x) => ({ ...x, [k]: e.target.value }));
  const balance = data.balance;
  const actions = invoiceActions(data.issues);
  // Faturas da agência vencidas: as que o extrato mostra por pagar e as que ainda não dá para confirmar.
  const allDue = data.invoices.flatMap((i) => {
    const issue = i.kind === "agencia_google" && !i.paid ? data.issues.find((x) => x.invoiceId === i.id && (isPayIssue(x) || isAwaitingProof(x.message))) : undefined;
    return issue ? [{ invoice: i, unproven: isAwaitingProof(issue.message) }] : [];
  });
  const agencyDue = only ? allDue.filter((d) => d.unproven === (only === "confirmar")) : allDue;
  // Uma fatura acabada de marcar já não está por pagar, mas a linha fica até se sair do separador: confirma o toque e deixa anular.
  const agencyRows = data.invoices.flatMap((i) => {
    const due = agencyDue.find((d) => d.invoice.id === i.id);
    const mark = marks[i.id];
    if (due) return [{ ...due, mark }];
    return mark?.from === "lista" ? [{ invoice: i, unproven: mark.unproven, mark }] : [];
  });
  // Pagamentos por fazer que não são uma fatura da agência (saldo da Mia negativo).
  const otherPay = only === "pagamentos" ? data.issues.filter((x) => isPaymentIssue(x.message) && !allDue.some((d) => d.invoice.id === x.invoiceId)) : [];
  const when = (iso: string) => new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

  async function setPaid(id: string, target: boolean, from: PaidMark["from"], unproven = false) {
    const put = (m: Pick<PaidMark, "status" | "error">) => setMarks((x) => ({ ...x, [id]: { target, from, unproven, ...m } }));
    put({ status: "saving" });
    const r = await saveOrError(() => setCsInvoicePaidAction({ id, paid: target }));
    if (r.error) return put({ status: "error", error: r.error });
    put({ status: "done" });
    router.refresh();
  }

  function parseLines(text: string) {
    return text
      .split(/\r?\n/)
      .map((l) => l.split(";").map((v) => v.trim()))
      .filter((c) => c.length >= 3 && num(c[1]) != null && num(c[2]) != null)
      .map((c) => ({ label: c[0], spend: num(c[1]) ?? 0, fee: num(c[2]) ?? 0 }));
  }

  function save() {
    setError(null);
    setNotice(null);
    const amount = num(f.amount ?? "");
    if (!f.number || !f.issueDate || amount == null) return setError("Preencha número, data e valor.");
    start(async () => {
      const r = await saveOrError(() => addCsInvoiceAction({
        kind,
        number: f.number,
        issueDate: f.issueDate,
        dueDate: f.dueDate || null,
        currency: kind === "agencia_google" ? (f.currency || "USD") : "EUR",
        amount,
        quantity: num(f.quantity ?? "") as number | null,
        orderFrom: num(f.orderFrom ?? "") as number | null,
        orderTo: num(f.orderTo ?? "") as number | null,
        miaBalance: num(f.miaBalance ?? ""),
        periodFrom: f.periodFrom || null,
        periodTo: f.periodTo || null,
        lines: kind === "agencia_google" ? parseLines(f.lines ?? "") : [],
        paid: kind === "mia_recarga",
      }));
      if (r.error) setError(r.error);
      else {
        setF({});
        setNotice(kind === "mia_recarga" ? "Recarga guardada." : "Fatura guardada.");
        router.refresh();
      }
    });
  }

  const input = "w-full rounded-md border border-border bg-background px-2 py-1 text-sm";
  return (
    <div className="space-y-5">
      {only && (
        <button
          type="button"
          onClick={onLeaveOnly}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-accent bg-accent/10 px-3.5 text-[13px] font-medium text-accent hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <X aria-hidden className="h-4 w-4 shrink-0" />
          Só {only === "confirmar" ? "pagamentos por confirmar" : "pagamentos por fazer"} ({agencyDue.length + otherPay.length}). Ver todos
        </button>
      )}
      {otherPay.map((x) => (
        <p key={x.message} className="rounded-2xl border border-border bg-surface p-4 text-sm">{x.message}</p>
      ))}
      {agencyRows.length > 0 && (
        <section className="rounded-2xl border border-border bg-surface p-4">
          <h2 className="text-base font-semibold">
            Faturas da agência vencidas
            <HelpTip>{"«Por confirmar»: o extrato do banco que a app recebeu ainda não chega às datas do pagamento, por isso a fatura pode já estar paga. «Por pagar»: o extrato já cobre essas datas e não mostra o pagamento. O extrato enviado ao grupo «Chefe JEL» marca-as sozinho."}</HelpTip>
          </h2>
          <ul className="mt-2 divide-y divide-border">
            {agencyRows.map(({ invoice: i, unproven, mark }) => {
              const paid = shownAsPaid(mark, i.paid);
              const saving = mark?.status === "saving";
              return (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{i.number}</span> <span className="tabular-nums">{money(i.amount, i.currency)}</span>
                    <span className="block text-xs text-muted-foreground">
                      <span className={paid ? "text-positive" : unproven ? "text-warning" : "text-negative"}>{paid ? "Paga" : unproven ? "Por confirmar" : "Por pagar"}</span> · venceu a {day(i.dueDate)}
                    </span>
                  </span>
                  {canEdit && (
                    <span className="ml-auto flex items-center gap-2">
                      {/* «Anular» fica à esquerda: um segundo toque no sítio do botão não desfaz o primeiro. */}
                      {paid && (
                        <button type="button" disabled={saving} onClick={() => setPaid(i.id, false, "lista", unproven)} className={cn(TAP_PRESS, PAID_BUTTON)}>
                          {saving ? <Saving>A anular…</Saving> : "Anular"}
                        </button>
                      )}
                      {paid ? (
                        !saving && (
                          <span className="inline-flex min-h-10 items-center gap-1.5 px-1 font-medium text-positive">
                            <Check aria-hidden className="h-4 w-4" />
                            Marcada como paga
                          </span>
                        )
                      ) : (
                        <button type="button" disabled={saving} onClick={() => setPaid(i.id, true, "lista", unproven)} className={cn(TAP_PRESS, PAID_BUTTON)}>
                          {saving ? <Saving>A gravar…</Saving> : "Já está paga"}
                        </button>
                      )}
                    </span>
                  )}
                  {mark?.status === "error" && <p role="alert" className="w-full text-sm text-negative">{mark.error}</p>}
                  <span role="status" className="sr-only">
                    {saving ? "A gravar" : mark?.status === "done" ? (mark.target ? `${i.number} marcada como paga` : `${i.number} já não está marcada como paga`) : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <MiaWeekly weeks={data.weeks} syncedAt={data.syncedAt} summary={data.summary} />

      <details className="space-y-5">
        <summary className="cursor-pointer text-sm font-medium">Ver detalhe (faturas uma a uma, taxas a dobrar e conferência)</summary>
      <DoubleTaxList s={data.summary} storeNames={data.storeNames} />
      <p className="text-sm text-muted-foreground">
        As faturas da Mia são de imposto aduaneiro da UE, pagas a partir de um saldo pré-pago que o Emanuel recarrega. A
        agência cobra 10% do gasto em Google Ads. As faturas da Mia e da agência e os saldos que chegam ao WhatsApp entram
        sozinhos; a app refaz as contas e confere os valores, o saldo, o gasto de cada conta Google e os prazos. O que se
        escreve nos grupos nunca se dá como certo. As faturas da Mia saem do saldo pré-pago (não há nada a pagar por fatura). O
        extrato mensal do banco (CSV enviado ao grupo, com «extrato» ou «statement» no nome) marca sozinho as faturas da agência
        pagas e confere as recargas.
      </p>
      <div className="space-y-1 rounded-lg border border-border bg-surface p-3 text-sm">
        {balance ? (
          <>
            <p>
              Saldo pré-pago de impostos da Mia (todas as lojas), na última conta dela, de {when(balance.at)}
              <HelpTip>{"O imposto aduaneiro da UE de cada encomenda é pago pela Mia com dinheiro que recarregamos antes (em USD, ela credita em €). Cada mensagem «All left» dela é o que sobra. A app refaz as contas de cada mensagem."}</HelpTip>:{" "}
              <span className={balance.stated < 0 ? "font-semibold text-negative" : "font-semibold"}>{money(balance.stated, "EUR")}</span>
            </p>
            {data.summary.balance?.estimate && (
              <p>
                Saldo estimado com o que entrou depois:{" "}
                <span className={data.summary.balance.estimate.value < 0 ? "font-semibold text-negative" : "font-semibold"}>{money(data.summary.balance.estimate.value, "EUR")}</span>
              </p>
            )}
            {balance.ourErrors > 0 && (
              <p className="text-muted-foreground">
                Erros de conta dela contra nós desde 19/09: {money(balance.ourErrors, "EUR")}
                <HelpTip>{"Vezes em que a conta escrita pela Mia deu menos do que a conta certa. É dinheiro nosso: segue sozinho no pedido à Mia, em «Mensagens por aprovar» da página WhatsApp."}</HelpTip>
              </p>
            )}
          </>
        ) : (
          <p className="text-muted-foreground">Ainda não chegou nenhuma mensagem de saldo da Mia.</p>
        )}
        <p className="text-xs text-muted-foreground">
          {data.syncedAt ? `Faturas, saldos e extratos lidos sozinhos do WhatsApp; última leitura ${when(data.syncedAt)}.` : "Faturas, saldos e extratos lidos sozinhos do WhatsApp, de 15 em 15 minutos."}
        </p>
      </div>

      {actions.pay.length + actions.miaAsks.length + actions.others.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-border bg-surface p-3 text-sm">
          <li className="text-xs text-muted-foreground">Conferência (a rotina e o Chefe tratam; os pedidos à Mia seguem pelas «Mensagens por aprovar» da página WhatsApp):</li>
          {[...actions.pay, ...actions.miaAsks, ...actions.others].map((i, n) => (
            <li key={n} className="flex items-start gap-2 text-muted-foreground">
              <span className="flex-1">
                {i.message}
                <MiaStatusLine m={i.mia} />
              </span>
            </li>
          ))}
        </ul>
      )}

      {data.invoices.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full text-left text-sm">
            <thead className="text-[13px] text-muted-foreground">
              <tr>
                <th className="p-3">Fatura</th>
                <th className="p-3">Tipo<HelpTip>{"Mia, imposto UE: imposto aduaneiro por encomenda enviada para a UE (5 € desde 01/11). Mia, recarga: dinheiro que enviámos para o saldo. Agência Google: 10% do gasto em anúncios Google."}</HelpTip></th>
                <th className="p-3">Data</th>
                <th className="p-3">Vencimento</th>
                <th className="p-3">Valor</th>
                <th className="p-3">Detalhe</th>
                <th className="p-3">Paga<HelpTip>{"Faturas da agência: marcadas como pagas sozinhas quando o pagamento aparece no extrato do banco. Faturas da Mia: saem do saldo pré-pago, não há nada a pagar por cada uma."}</HelpTip></th>
              </tr>
            </thead>
            <tbody>
              {data.invoices.map((i) => (
                <tr key={i.id} className="border-t border-border align-top">
                  <td className="p-3 font-medium">
                    <span className="inline-flex items-center gap-2">
                      {data.issues.some((x) => x.invoiceId === i.id) && <AttentionBang title="Esta fatura tem um aviso" />}
                      {i.number}
                    </span>
                  </td>
                  <td className="p-3">{INVOICE_KIND_LABEL[i.kind]}</td>
                  <td className="p-3">{day(i.issueDate)}</td>
                  <td className="p-3">{day(i.dueDate)}</td>
                  <td className="p-3 tabular-nums">{money(i.amount, i.currency)}</td>
                  <td className="p-3 text-xs text-muted-foreground">
                    {i.kind === "mia_imposto" && i.storeName ? `${data.storeNames[i.storeName] ?? i.storeName}. ` : ""}
                    {i.kind === "mia_imposto" && i.quantity ? `${i.quantity} encomendas (${money(i.amount / i.quantity, i.currency)} cada)` : ""}
                    {i.kind === "agencia_google" && i.appSpend != null ? `Gasto na app: ${money(i.appSpend, i.currency)}` : ""}
                  </td>
                  <td className="p-3">
                    {i.kind === "mia_recarga" ? "—" : i.kind === "mia_imposto" ? "Do saldo" : (
                      <PaidCheckbox number={i.number} saved={i.paid} mark={marks[i.id]} disabled={!canEdit} onChange={(v) => setPaid(i.id, v, "tabela")} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canEdit && (
        <details className="space-y-2 rounded-lg border border-border bg-surface p-3">
          <summary className="cursor-pointer text-sm font-medium">Registar fatura à mão (só se a ponte do WhatsApp parar)</summary>
          <select className={input} aria-label="Tipo de fatura" value={kind} onChange={(e) => { setKind(e.target.value as InvoiceKind); setF({}); setError(null); setNotice(null); }}>
            {(Object.keys(INVOICE_KIND_LABEL) as InvoiceKind[]).map((k) => (
              <option key={k} value={k}>{INVOICE_KIND_LABEL[k]}</option>
            ))}
          </select>
          {kind === "mia_imposto" && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <label className="cursor-pointer rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted">
                  Escolher ficheiro
                  <input type="file" className="sr-only" accept="application/pdf,.pdf,.zip,application/zip" onChange={(e) => setPdf(e.target.files?.[0] ?? null)} />
                </label>
                <span className="text-xs text-muted-foreground">{pdf ? pdf.name : "Nenhum ficheiro escolhido"}</span>
                <button
                  type="button"
                  disabled={!pdf || pending}
                  className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
                  onClick={() => {
                    if (!pdf) return;
                    setError(null);
                    setNotice(null);
                    const fd = new FormData();
                    fd.append("file", pdf);
                    start(async () => {
                      const r = await saveOrError(() => importInvoicePdfAction(fd), "Não foi possível ler o ficheiro. Verifique a ligação e tente outra vez.");
                      if (r.error) setError(r.error);
                      else {
                        setNotice(r.result?.saved ?? r.result?.info ?? null);
                        setPdf(null);
                        router.refresh();
                      }
                    });
                  }}
                >
                  {pending ? "A ler…" : "Importar fatura"}
                </button>
              </div>
              <p className="text-xs text-muted-foreground">PDF (ou zip) da Mia. A fatura é lida e registada logo; o saldo vem da conversa da Mia.</p>
            </div>
          )}
          {kind !== "mia_imposto" && (
            <>
          <div className="grid gap-2 sm:grid-cols-2">
            <input className={input} aria-label={kind === "mia_recarga" ? "Referência" : "Número da fatura"} placeholder={kind === "mia_recarga" ? "Referência" : "Número da fatura"} value={f.number ?? ""} onChange={set("number")} />
            <input className={input} type="date" aria-label={kind === "mia_recarga" ? "Data da recarga" : "Data da fatura"} title="Data" value={f.issueDate ?? ""} onChange={set("issueDate")} />
            <input className={input} aria-label="Valor" placeholder="Valor" value={f.amount ?? ""} onChange={set("amount")} />
            {kind === "agencia_google" && (
              <>
                <input className={input} type="date" title="Vencimento" value={f.dueDate ?? ""} onChange={set("dueDate")} />
                <input className={input} placeholder="Moeda (USD)" value={f.currency ?? ""} onChange={set("currency")} />
                <input className={input} type="date" title="Período de" value={f.periodFrom ?? ""} onChange={set("periodFrom")} />
                <input className={input} type="date" title="Período até" value={f.periodTo ?? ""} onChange={set("periodTo")} />
              </>
            )}
          </div>
          {kind === "agencia_google" && (
            <textarea
              rows={4}
              className={input}
              placeholder={"Linhas: descrição;gasto;comissão\nOct 8 a 14;104.26;10.43"}
              value={f.lines ?? ""}
              onChange={set("lines")}
            />
          )}
          <button type="button" disabled={pending} onClick={save} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50">
            {pending ? "A guardar…" : "Guardar fatura"}
          </button>
            </>
          )}
          {error && <p role="alert" className="text-sm text-negative">{error}</p>}
          {notice && <p role="status" className="text-sm text-positive">{notice}</p>}
        </details>
      )}

      <details>
        <summary className="cursor-pointer text-sm font-medium">Conferir lista por encomenda (Settlement List)</summary>
        <div className="mt-3">
          <LineChecker canEdit={canEdit} />
        </div>
      </details>
      </details>
    </div>
  );
}
