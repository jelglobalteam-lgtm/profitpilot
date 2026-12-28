import Link from "next/link";
import { ChevronRight, Store as StoreIcon } from "lucide-react";
import { Sensitive } from "@/components/privacy-mode";

export function PriceStoreChooser({ stores }: { stores: { name: string; href: string }[] }) {
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <h1 className="text-balance text-2xl font-semibold tracking-tight">Preços e BER</h1>
        <p className="text-sm text-muted-foreground">Escolha a loja para ver o BER de cada produto e mudar os preços.</p>
      </div>
      {stores.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface px-5 py-8 text-center text-sm text-muted-foreground">
          Nenhuma loja com dados neste período.
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          {stores.map((s) => (
            <li key={s.href}>
              <Link
                href={s.href}
                className="flex min-h-14 items-center gap-3 px-4 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <StoreIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <Sensitive className="min-w-0 flex-1 truncate">{s.name}</Sensitive>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
