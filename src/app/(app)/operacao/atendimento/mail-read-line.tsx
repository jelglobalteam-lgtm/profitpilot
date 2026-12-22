"use client";

import { useEffect, useState } from "react";
import { HelpTip } from "@/components/help-tip";
import { agoLabel, type MailboxReadSummary } from "@/lib/mailbox-read-summary";
import { cn } from "@/lib/utils";

/** Passadas 3 h sem nenhuma leitura, a linha fica a laranja (a rotina horária é a mais frequente). */
const LATE_MS = 3 * 60 * 60 * 1000;

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("pt-PT", {
    timeZone: "Europe/Lisbon",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Quando as rotinas leram as caixas de email pela última vez (registado em cada leitura pelo conector). */
export function MailReadLine({ reads }: { reads: MailboxReadSummary }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);

  if (!reads.latest) {
    return (
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        Emails: hora da leitura ainda sem registo
        <HelpTip label="Leitura dos emails">
          A hora aparece aqui depois da próxima vez que a rotina ler as caixas de email das lojas.
        </HelpTip>
      </p>
    );
  }
  const late = now !== null && now - new Date(reads.latest).getTime() > LATE_MS;
  return (
    <p className={cn("flex items-center gap-1 text-xs", late ? "text-warning" : "text-muted-foreground")}>
      Emails lidos {now === null ? `a ${fmt(reads.latest)}` : agoLabel(reads.latest, now)}
      <HelpTip label="Leitura dos emails" align="end">
        <span className="block">As rotinas leem as caixas das lojas várias vezes por dia. Última leitura de cada caixa:</span>
        {reads.boxes.map((b) => (
          <span key={b.address} className="mt-1 block">
            {b.storeName || b.address}: {fmt(b.readAt)}
          </span>
        ))}
        {late && <span className="mt-1 block">Há mais de 3 horas sem leitura: vale a pena ver se a rotina parou.</span>}
      </HelpTip>
    </p>
  );
}
