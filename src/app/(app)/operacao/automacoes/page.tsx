import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AutomationPauseCard } from "@/components/settings/automation-pause-card";
import { HelpTip } from "@/components/help-tip";
import { getCurrentUser } from "@/lib/auth";
import { automationsBelongTo, loadPause } from "@/lib/automation-pause";
import { pauseTime } from "@/lib/automation-pause-core";
import { PERIOD_DAYS, loadAutomations } from "@/lib/automations";
import { AutomationsClient } from "./automations-client";

export const metadata: Metadata = { title: "Automações · Operação" };
export const dynamic = "force-dynamic";

/** Tudo o que corre sozinho, com o mesmo formato: quantas correram bem, quantas falharam, última e próxima vez. */
export default async function AutomacoesPage() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");

  if (!(await automationsBelongTo(user.workspaceId))) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">Automações</h1>
        <p className="rounded-lg border border-border bg-surface p-4 text-sm">Este espaço de trabalho não tem automações ligadas.</p>
      </div>
    );
  }

  const [{ routines, logSince }, pause] = await Promise.all([loadAutomations(user.workspaceId), loadPause()]);
  const owner = user.role === "owner";

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Automações
          <HelpTip label="Automações">
            Tudo o que acontece sem ninguém carregar num botão. Os números são dos últimos {PERIOD_DAYS} dias. O que só começa quando
            alguém pede, como importar uma coleção, e os lembretes de uma só vez que o Chefe marca para si não estão aqui.
          </HelpTip>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          O que correu nos últimos {PERIOD_DAYS} dias, quando foi a última vez e quando é a próxima.
          {logSince === "" && " O registo das execuções começa agora: algumas linhas ainda não têm números."}
          {logSince && ` O registo das execuções começou a ${logSince}.`}
        </p>
      </div>

      {owner && (
        <AutomationPauseCard
          paused={pause.paused}
          since={pause.pausedAt ? pauseTime(pause.pausedAt) : ""}
          byName={pause.pausedByName}
          showLink={false}
        />
      )}

      <AutomationsClient routines={routines} canStop={owner} />

      <p className="text-sm text-muted-foreground">
        A{" "}
        <Link href="/operacao/controlo" className="font-medium text-accent hover:underline">
          lista de falhas do Chefe
        </Link>{" "}
        é trabalho dele: o que precisar de si aparece em «Para decidir».
      </p>
    </div>
  );
}
