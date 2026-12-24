/**
 * Vigia das automações: decide o que avisar, sem base de dados, para se poder testar.
 * Um aviso por avaria e um quando volta. O aviso segue por um caminho que não dependa do que parou:
 * tarefa do Claude ou rotina parada, grupo da equipa; leitura do WhatsApp parada, email ao proprietário.
 */

export type WatchState = "bem" | "parou" | /** Parada de propósito, por ligar ou sem dados: não se afirma nada. */ "calado";
export type Watched = { key: string; label: string; state: WatchState; detail: string; /** Só trabalha com a leitura do WhatsApp. */ needsBridge: boolean };
export type Via = "grupo" | "email";
export type Breakdown = {
  key: string;
  label: string;
  detail: string;
  since: Date;
  /** Por onde se avisou. "" = vista, ainda por avisar. */
  via: Via | "";
  /** Já voltou, falta dizê-lo. */
  back: boolean;
};

export const BRIDGE = "ponte";
/** Só se avisa o que continua parado na verificação seguinte: um atraso de minutos não é uma avaria. */
export const CONFIRM_MS = 10 * 60_000;
/** Sem uma leitura do WhatsApp que tenha corrido bem há mais do que isto, o grupo não serve para avisar. */
export const BRIDGE_DEAD_MS = 60 * 60_000;
/** A Vercel pode chamar duas vezes a mesma hora. */
export const MIN_GAP_MS = 5 * 60_000;

/** Junta o que se vê agora com as avarias em aberto. */
export function updateBreakdowns(open: Breakdown[], seen: Watched[], now: Date): Breakdown[] {
  const bridgeDown = seen.some((w) => w.key === BRIDGE && w.state === "parou");
  const next: Breakdown[] = [];
  for (const w of seen) {
    const old = open.find((o) => o.key === w.key);
    // Com a leitura do WhatsApp parada, o que depende dela não tem avaria própria: fica como estava.
    if (w.needsBridge && w.key !== BRIDGE && bridgeDown) {
      if (old) next.push(old);
    } else if (w.state === "parou") {
      next.push(old ? { ...old, label: w.label, detail: w.detail, back: false } : { key: w.key, label: w.label, detail: w.detail, since: now, via: "", back: false });
    } else if (w.state === "bem" && old?.via) {
      next.push({ ...old, back: true });
    }
    // Parada de propósito, ou voltou antes de se ter avisado: fecha sem dizer nada.
  }
  return next;
}

export type Notice = { via: Via; down: Breakdown[]; back: Breakdown[] };

/** O que falta dizer, e por onde. */
export function pendingNotices(rows: Breakdown[], groupWorks: boolean, now: Date): Notice[] {
  const ready = (b: Breakdown) => b.back || (!b.via && now.getTime() - b.since.getTime() >= CONFIRM_MS);
  const route = (b: Breakdown): Via => (b.key === BRIDGE || !groupWorks ? "email" : "grupo");
  return (["grupo", "email"] as const).flatMap((via) => {
    const mine = rows.filter((b) => ready(b) && route(b) === via);
    return mine.length ? [{ via, down: mine.filter((b) => !b.back), back: mine.filter((b) => b.back) }] : [];
  });
}

/** Depois de avisar: as que voltaram fecham, as outras ficam marcadas e não se repetem. */
export function markTold(rows: Breakdown[], told: Notice): Breakdown[] {
  const down = new Set(told.down.map((b) => b.key));
  const back = new Set(told.back.map((b) => b.key));
  return rows.filter((b) => !back.has(b.key)).map((b) => (down.has(b.key) ? { ...b, via: told.via } : b));
}

/** Texto do aviso. `others`: avarias já avisadas que continuam, para o email da leitura do WhatsApp dizer tudo. */
export function noticeText(n: Notice, others: Breakdown[], link: string): { subject: string; text: string } {
  const list = (rows: Breakdown[]) => rows.map((b) => `- ${b.label}${b.back ? "" : `. ${b.detail}`}`).join("\n");
  const parts: string[] = [];
  if (n.down.length) parts.push(`${n.down.length === 1 ? "Parou uma automação" : `Pararam ${n.down.length} automações`}:\n${list(n.down)}`);
  if (n.down.some((b) => b.key === BRIDGE)) parts.push("Enquanto a leitura do WhatsApp estiver parada, não saem mensagens para os grupos. Este aviso vem por email por isso.");
  if (n.back.length) parts.push(`${n.back.length === 1 ? "Voltou a correr" : "Voltaram a correr"}:\n${list(n.back)}`);
  if (n.via === "email" && others.length) parts.push(`Continuam paradas, já avisadas antes:\n${list(others)}`);
  parts.push(`Ver na app: ${link}`);
  const first = n.down[0] ?? n.back[0];
  const total = n.down.length + n.back.length;
  return {
    subject: total === 1 ? `${n.down.length ? "Parou" : "Voltou a correr"}: ${first.label}` : `Automações: ${n.down.length ? `${n.down.length} por correr` : `${n.back.length} voltaram a correr`}`,
    text: `*Vigia das automações*\n\n${parts.join("\n\n")}`,
  };
}
