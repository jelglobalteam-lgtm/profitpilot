import { LoaderCircle } from "lucide-react";

/** Enquanto os dados não chegam. O aviso tem de se ver bem: só com os blocos cinzentos, a página parecia vazia e o toque perdido (30/12/2026). */
export default function AppLoading() {
  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <p role="status" className="flex h-9 items-center gap-2 text-base font-medium">
        <LoaderCircle aria-hidden className="h-5 w-5 shrink-0 animate-spin text-accent" />
        A abrir a página…
      </p>
      <div aria-hidden className="animate-pulse space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-[88px] rounded-lg border border-border bg-muted/80" />
          ))}
        </div>
        <div className="h-52 rounded-lg border border-border bg-muted/60" />
      </div>
    </div>
  );
}
