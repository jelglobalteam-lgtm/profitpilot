/** Peças comuns aos ecrãs das cópias. */
const btn = "rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-60";
export const primary = `${btn} bg-accent text-accent-foreground hover:opacity-90`;
export const secondary = `${btn} border border-border hover:bg-muted`;
export const input =
  "w-full min-w-0 rounded-lg border border-border bg-background px-3 py-2.5 text-base outline-none focus:border-accent disabled:opacity-60 sm:text-sm";

export const when = (iso: string) =>
  new Date(iso)
    .toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
    .replace(", ", " às ");

/** "2026-12-27T04-00-00Z" para data. */
export const backupDate = (id: string) => id.replace(/T(\d\d)-(\d\d)-(\d\d)Z$/, "T$1:$2:$3Z");

export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="mt-3 rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">
      {children}
    </p>
  );
}

export const message = (e: unknown) => (e instanceof Error ? e.message : "Não foi possível concluir. Tente outra vez.");
