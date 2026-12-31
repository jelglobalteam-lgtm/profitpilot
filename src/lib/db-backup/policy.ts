/** Regras das cópias, sem base de dados, para se poderem testar. */

export const KEEP_BACKUPS = 8;
const DAY = 86_400_000;
/** Uma semana e um dia de folga. */
export const STALE_AFTER_MS = 8 * DAY;
/** Uma cópia que não terminou em 20 minutos já não está a correr (a função pára aos 13). */
export const LOCK_MS = 20 * 60_000;
/** Acima disto, abrir a coleção num telemóvel pode falhar: repõe-se com scripts/repor-copia.ts. */
export const MAX_BROWSER_BYTES = 40_000_000;

export const PREFIX = "copias/";
export const MANIFEST = "manifesto.json";
export const PROOFS = "registos.json";

/** As sessões abertas e as chaves dos agentes não se guardam: repô-las voltaria a dar entrada a quem já saiu. O registo dos índices criados (db-indexes.ts) também não: numa base de dados reposta, criam-se de novo. */
const SKIPPED = new Set(["sessions", "app_indexes", "agent_keys"]);

export const isBackedUp = (name: string) => !name.startsWith("system.") && !SKIPPED.has(name);

/**
 * Coleções que a página pode repor. As outras só se consultam, porque um registo antigo podia voltar a enviar
 * emails, mensagens ou reembolsos, ou devolver acesso a alguém. Uma coleção nova fica só para consulta até ser
 * posta aqui.
 */
const RESTORABLE: Record<string, string> = {
  workspaceaccesscredentials: "Acessos",
  orders: "Encomendas",
  payouts: "Pagamentos do Shopify",
  balancetransactions: "Movimentos do Shopify",
  disputes: "Chargebacks",
  productcosts: "Custos dos produtos",
  productcatalogs: "Catálogo de produtos",
  product_references: "Referências dos produtos",
  cogshistories: "Histórico de custos",
  pricehistories: "Histórico de preços",
  manualcogsdays: "Custos por dia, à mão",
  manualadspends: "Anúncios, à mão",
  adcampaigndays: "Anúncios por dia",
  adcampaigntargets: "Metas das campanhas",
  dailymetrics: "Métricas por dia",
  sessionmetricsmonths: "Visitas por mês",
  eucategoryfeedays: "Imposto da UE por dia",
  expenses: "Despesas",
  cashentries: "Entradas e saídas de caixa",
  dailynotes: "Notas",
  cs_bank_lines: "Movimentos do banco",
  cs_invoices: "Faturas da Mia",
  cs_mia_invoice_notes: "Notas das faturas da Mia",
  cs_mia_ledger_notes: "Notas do saldo da Mia",
  cs_quotes: "Cotações",
  cs_templates: "Templates de resposta",
  cs_review_items: "Pontos a rever",
  competitor_stores: "Lojas concorrentes",
  research_items: "Pesquisa de produtos",
  research_keywords: "Palavras da pesquisa",
  testcollections: "Coleções em teste",
  testproducts: "Produtos em teste",
};

/** Nomes das coleções só para consulta que o proprietário pode querer procurar. */
const READ_ONLY_LABELS: Record<string, string> = {
  cs_cases: "Casos de clientes",
  cs_shipments: "Envios",
  cs_mia_messages: "Pedidos à Mia",
  operationtasks: "Tarefas",
  stores: "Lojas",
  whatsapp_messages: "Mensagens do WhatsApp",
  radar_suggestions: "Sugestões do radar",
  radar_runs: "Pesquisas do radar",
  radar_settings: "Definições do radar",
  build_pieces: "Peças e cotações das coleções",
  agent_jobs: "Pedidos de criativos",
  agent_settings: "Quem faz cada tarefa",
  agency_packages: "Pacotes para a agência",
  theme_backups: "Cópias de ficheiros dos temas",
};

const FIELD_LABELS: Record<string, string> = {
  title: "Nome",
  name: "Nome",
  category: "Tipo",
  url: "Endereço",
  usernameEncrypted: "Utilizador",
  passwordEncrypted: "Palavra-passe",
  notesEncrypted: "Notas",
  storeId: "Loja",
  createdAt: "Criado a",
  updatedAt: "Alterado a",
  deletedAt: "Apagado a",
  updatedBy: "Alterado por",
};

export const fieldLabel = (field: string) => (Object.hasOwn(FIELD_LABELS, field) ? FIELD_LABELS[field] : field);
export const isRestorable = (name: string) => Object.hasOwn(RESTORABLE, name);
export const collectionLabel = (name: string) => RESTORABLE[name] ?? READ_ONLY_LABELS[name] ?? name;

/** Há cópias ligadas e a última boa já tem mais de oito dias (ou nunca houve nenhuma desde que se ligou). */
export function isStale(s: { enabledAt: Date | null; lastSuccessAt: Date | null }, now = new Date()): boolean {
  if (!s.enabledAt) return false;
  const since = Math.max(s.enabledAt.getTime(), s.lastSuccessAt?.getTime() ?? 0);
  return now.getTime() - since > STALE_AFTER_MS;
}

export type StoredFile = { path: string; size: number; uploadedAt: Date };

/** Agrupa os ficheiros por cópia, da mais recente para a mais antiga. Sem manifesto, a cópia não chegou ao fim. */
export function groupBackups(files: StoredFile[]) {
  const byId = new Map<string, StoredFile[]>();
  for (const f of files) {
    const [id, file] = f.path.slice(PREFIX.length).split("/");
    if (!f.path.startsWith(PREFIX) || !id || !file) continue;
    byId.set(id, [...(byId.get(id) ?? []), f]);
  }
  return [...byId]
    .map(([id, list]) => ({
      id,
      files: list,
      complete: list.some((f) => f.path.endsWith(`/${MANIFEST}`)),
      size: list.reduce((n, f) => n + f.size, 0),
      newest: Math.max(...list.map((f) => f.uploadedAt.getTime())),
    }))
    .sort((a, b) => b.id.localeCompare(a.id));
}

/** Ficheiros a apagar: cópias boas além das últimas oito e restos de cópias que falharam há mais de um dia. */
export function filesToPrune(files: StoredFile[], now = new Date()): string[] {
  const groups = groupBackups(files);
  const old = groups.filter((g) => g.complete).slice(KEEP_BACKUPS);
  const broken = groups.filter((g) => !g.complete && now.getTime() - g.newest > DAY);
  return [...old, ...broken].flatMap((g) => g.files.map((f) => f.path));
}

export const backupIdFor = (d: Date) => d.toISOString().slice(0, 19).replace(/:/g, "-") + "Z";
export const isBackupId = (s: string) => /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ$/.test(s);
export const isCollectionName = (s: string) => /^[A-Za-z0-9_.-]{1,100}$/.test(s) && !s.includes("..");
