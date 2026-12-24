import vercel from "../../vercel.json";

export const WATCH_PATH = "/api/cron/vigia";
/** O vigia só corre quando o horário está em vercel.json: gasta execuções da Vercel e espera o sim do Emanuel. */
export const watchIsOn = (): boolean => (vercel.crons as { path: string }[]).some((c) => c.path === WATCH_PATH);
