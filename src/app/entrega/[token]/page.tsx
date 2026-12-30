import type { Metadata } from "next";
import { countryEn } from "@/lib/collection-flow/agency-core";
import { openPackage } from "@/lib/collection-flow/agency-link";
import { DeliveryClient } from "./delivery-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Collection package", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** Pacote para a agência: abre sem sessão, só com a ligação privada. Não mostra custos, margens nem clientes. */
export default async function DeliveryPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const p = await openPackage(token);
  if (!p)
    return (
      <main lang="en" className="mx-auto max-w-xl px-6 py-24">
        <h1 className="text-xl font-semibold">This link is no longer available</h1>
        <p className="mt-2 text-muted-foreground">It may have expired or been replaced. Please ask us for a new one in the group.</p>
      </main>
    );
  return (
    <DeliveryClient
      token={token}
      title={p.title}
      url={p.url}
      countries={p.countries.map(countryEn)}
      headlines={p.headlines}
      descriptions={p.descriptions}
      images={p.images.map((i) => ({ name: i.name ?? "image.jpg", width: i.width ?? 0, height: i.height ?? 0 }))}
      expiresAt={p.expiresAt.toISOString()}
      receivedAt={p.receivedAt?.toISOString() ?? null}
      liveAt={p.liveAt?.toISOString() ?? null}
    />
  );
}
