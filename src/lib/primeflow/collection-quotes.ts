/**
 * Cotações das coleções anunciadas (pedido do Emanuel, 21/12/2026).
 *
 * Uma coleção está a ser anunciada quando recebe visitas de entrada: as campanhas levam as pessoas direto à
 * página da coleção. Para cada coleção anunciada pede-se a cotação dos primeiros produtos (24 por defeito), pela
 * ordem da coleção, só dos que ainda não têm cotação nem pedido. O limite diário da PrimeFlow reparte-se assim:
 * primeiro um produto de cada coleção (da que tem mais visitas para a que tem menos) e o que sobrar vai para a
 * coleção com mais visitas, pela ordem. Quando a coleção deixa de ter visitas, deixa de entrar.
 *
 * Aqui só há contas, sem rede: a ferramenta primeflow_collection_quotes (index.ts) junta os dados.
 */

type Json = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

export type SessionRow = { path: string; day: string; sessions: number };
export type Advertised = { handle: string; sessions: number };

/** Dia anterior a `day` (aaaa-mm-dd). */
export function previousDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Data de hoje (aaaa-mm-dd) no fuso da loja. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Linhas do ShopifyQL (landing_page_path, day, sessions) na forma usada aqui. */
export function sessionRows(rows: unknown): SessionRow[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => {
      const o = (r && typeof r === "object" ? r : {}) as Json;
      return { path: str(o.landing_page_path), day: str(o.day).slice(0, 10), sessions: Number(str(o.sessions)) || 0 };
    })
    .filter((r) => r.path && r.day);
}

/**
 * Coleções anunciadas: soma das visitas de entrada de ontem e anteontem (dias completos, no fuso da loja)
 * igual ou acima de `minSessions`. Hoje não conta (o dia ainda vai a meio). /collections/all e
 * /collections/vendors não são coleções de campanha.
 */
export function advertisedCollections(rows: SessionRow[], today: string, minSessions: number): Advertised[] {
  const yesterday = previousDay(today);
  const days = new Set([yesterday, previousDay(yesterday)]);
  const byHandle = new Map<string, number>();
  for (const r of rows) {
    if (!days.has(r.day)) continue;
    const m = /^\/collections\/([^/?#]+)\/?$/.exec(r.path);
    if (!m) continue;
    const handle = decodeURIComponent(m[1]).toLowerCase();
    if (handle === "all" || handle === "vendors" || handle === "types") continue;
    byHandle.set(handle, (byHandle.get(handle) ?? 0) + r.sessions);
  }
  return [...byHandle.entries()]
    .filter(([, n]) => n >= minSessions)
    .map(([handle, sessions]) => ({ handle, sessions }))
    .sort((a, b) => b.sessions - a.sessions || a.handle.localeCompare(b.handle));
}

/** Produto da coleção, pela ordem da coleção, com o que a PrimeFlow diz dele. */
export type CollectionItem = {
  shopifyId: string;
  title: string;
  pfId: number | null;
  pfStatus: string;
};

/** Só os «Not quoted» se pedem: com oferta, aceite, em Bidding ou com pedido aberto já não. */
export function needsQuote(item: CollectionItem): boolean {
  return item.pfId !== null && /^not quoted$/i.test(item.pfStatus.trim());
}

/**
 * Produtos da PrimeFlow da loja por id do Shopify. Se o mesmo produto aparecer duas vezes, fica o primeiro.
 * `storeName` é o nome da loja na PrimeFlow (o subdomínio myshopify, por exemplo 7ff85d-50).
 */
export function pfIndex(rows: Json[], storeName: string): Map<string, { id: number; status: string }> {
  const out = new Map<string, { id: number; status: string }>();
  for (const p of rows) {
    if (str(p.store_name).toLowerCase() !== storeName.toLowerCase()) continue;
    const sid = str(p.product_shopify_id);
    const id = Number(str(p.product_id));
    if (!sid || !id || out.has(sid)) continue;
    out.set(sid, { id, status: str(p.status) });
  }
  return out;
}

export type CollectionPlan = { store: string; handle: string; title: string; sessions: number; items: CollectionItem[] };
export type Pick = { store: string; handle: string; pfId: number; title: string; position: number };

/**
 * Escolhe até `limit` produtos: uma volta com o primeiro produto por pedir de cada coleção (mais visitas
 * primeiro) e o resto para a coleção com mais visitas, depois a seguinte, sempre pela ordem da coleção.
 * Um produto que esteja em duas coleções só se pede uma vez.
 */
export function pickQuotes(plans: CollectionPlan[], limit: number): Pick[] {
  const ordered = [...plans].sort((a, b) => b.sessions - a.sessions);
  const queues = ordered.map((c) =>
    c.items
      .map((it, i) => ({ it, position: i + 1 }))
      .filter(({ it }) => needsQuote(it))
      .map(({ it, position }) => ({ store: c.store, handle: c.handle, pfId: it.pfId as number, title: it.title, position })),
  );
  const picked: Pick[] = [];
  const seen = new Set<number>();
  const takeFrom = (q: Pick[]) => {
    while (q.length) {
      const p = q.shift()!;
      if (seen.has(p.pfId)) continue;
      seen.add(p.pfId);
      picked.push(p);
      return true;
    }
    return false;
  };
  for (const q of queues) {
    if (picked.length >= limit) break;
    takeFrom(q);
  }
  for (const q of queues) {
    while (picked.length < limit && takeFrom(q)) {
      /* continua na mesma coleção */
    }
  }
  return picked;
}

/** Relatório para a rotina: coleções anunciadas, estado dos produtos e a escolha do dia. */
export function collectionQuotesReport(
  plans: CollectionPlan[],
  picks: Pick[],
  notes: string[],
  opts: { limit: number; minSessions: number; first: number },
): string {
  const out: string[] = [];
  out.push(
    `Coleções anunciadas (visitas de entrada de ontem e anteontem ≥ ${opts.minSessions}; primeiros ${opts.first} produtos de cada uma):`,
  );
  if (!plans.length) out.push("Nenhuma coleção anunciada nas lojas lidas.");
  for (const c of [...plans].sort((a, b) => b.sessions - a.sessions)) {
    const quoted = c.items.filter((i) => i.pfId !== null && !needsQuote(i)).length;
    const pending = c.items.filter(needsQuote).length;
    const missing = c.items.filter((i) => i.pfId === null);
    out.push(
      `- ${c.store} /collections/${c.handle} (${c.title}): ${c.sessions} visitas; ${c.items.length} produtos; ${quoted} já com cotação ou pedido; ${pending} por pedir` +
        (missing.length ? `; ${missing.length} sem produto na PrimeFlow (${missing.map((m) => m.title).join("; ")})` : ""),
    );
  }
  for (const n of notes) out.push(`Aviso: ${n}`);
  out.push("");
  if (!picks.length) {
    out.push("Hoje não há nada a pedir.");
  } else {
    out.push(`Escolha de hoje (${picks.length} de ${opts.limit}):`);
    for (const p of picks) out.push(`- [produto ${p.pfId}] ${p.title} · ${p.store} /collections/${p.handle}, posição ${p.position}`);
    out.push(`Para pedir: primeflow_quote_request com product_ids [${picks.map((p) => p.pfId).join(", ")}] e confirm=true.`);
  }
  return out.join("\n");
}
