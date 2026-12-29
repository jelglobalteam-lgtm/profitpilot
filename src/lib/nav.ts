import {
  LayoutDashboard,
  Store,
  LineChart,
  Banknote,
  Scale,
  NotebookPen,
  Megaphone,
  Settings,
  MoreHorizontal,
  Package,
  ShoppingBag,
  RotateCcw,
  ShieldAlert,
  Boxes,
  Bell,
  ClipboardList,
  BadgeEuro,
  BarChart3,
  Kanban,
  Layers,
  FlaskConical,
  ListTodo,
  Mail,
  Tags,
  Target,
  Search,
  Headset,
  ImagePlus,
  MessageCircle,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { AppViewMode } from "@/lib/app-view-mode";
import { agencyMobileNavItems, agencyNavItems } from "@/lib/nav-agency";

export type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
};

export type NavGroup = {
  label: string;
  items: NavItem[];
};

/** Os preços por BER ou margem: no menu com ou sem loja escolhida. Sem loja, a página pergunta qual. */
const pricesNavItem: NavItem = { label: "Preços e BER", href: "/produtos/ber/precos", icon: BadgeEuro };

/** Visão consolidada (todas as lojas). */
export const workspaceNavItems: NavItem[] = [
  { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
  { label: "Lojas", href: "/lojas", icon: Store },
  { label: "Pesquisa PR", href: "/pesquisa", icon: Search },
  { label: "Lucro & Finanças", href: "/financas", icon: LineChart },
  pricesNavItem,
  { label: "Payouts", href: "/payouts", icon: Banknote },
  { label: "Notas", href: "/notas", icon: NotebookPen },
  { label: "Anúncios", href: "/anuncios", icon: Megaphone },
  { label: "Emails", href: "/emails", icon: Mail },
  { label: "Definições", href: "/definicoes", icon: Settings },
];

/** Vista por loja — mesmos nomes que no consolidado quando a rota é igual. */
export const storeNavItems: NavItem[] = [
  { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
  { label: "Métricas", href: "/metricas", icon: BarChart3 },
  { label: "Lucro & Finanças", href: "/financas", icon: LineChart },
  { label: "Decisão", href: "/decisao", icon: Scale },
  { label: "Pesquisa PR", href: "/pesquisa", icon: Search },
  { label: "Produtos", href: "/produtos", icon: Package },
  pricesNavItem,
  { label: "Vendas por coleção", href: "/colecoes-vendas", icon: Tags },
  { label: "ROAS por coleção", href: "/colecoes-roas", icon: Target },
  { label: "Pedidos", href: "/pedidos", icon: ShoppingBag },
  { label: "Anúncios", href: "/anuncios", icon: Megaphone },
  { label: "Emails", href: "/emails", icon: Mail },
  { label: "Payouts", href: "/payouts", icon: Banknote },
  { label: "Reembolsos", href: "/reembolsos", icon: RotateCcw },
  { label: "Chargebacks", href: "/chargebacks", icon: ShieldAlert },
  { label: "Custos", href: "/cogs", icon: Boxes },
  { label: "Notas", href: "/notas", icon: NotebookPen },
  { label: "Alertas", href: "/alertas", icon: Bell },
  { label: "Definições", href: "/definicoes", icon: Settings },
];

export const operationsNavItems: NavItem[] = [
  { label: "Hoje", href: "/operacao", icon: Kanban },
  { label: "Tarefas", href: "/operacao/tarefas", icon: ListTodo },
  { label: "Coleções", href: "/operacao/colecoes", icon: Layers },
  { label: "Montagem", href: "/operacao/montagem", icon: ImagePlus },
  { label: "Atendimento", href: "/operacao/atendimento", icon: Headset },
  { label: "WhatsApp", href: "/operacao/whatsapp", icon: MessageCircle },
  { label: "Automações", href: "/operacao/automacoes", icon: Workflow },
  { label: "Produtos teste", href: "/operacao/produtos", icon: FlaskConical },
  { label: "Pesquisa PR", href: "/pesquisa", icon: Search },
  { label: "Lojas", href: "/lojas", icon: Store },
  { label: "Definições", href: "/definicoes", icon: Settings },
];

/** Rotas só com «Todas as lojas» (consolidado). */
export const workspaceOnlyPaths = new Set(["/lojas"]);

/** Rotas que exigem loja selecionada. */
export const storeRequiredPaths = new Set([
  "/metricas",
  "/produtos",
  "/colecoes-vendas",
  "/colecoes-roas",
  "/pedidos",
  "/reembolsos",
  "/chargebacks",
  "/alertas",
  "/decisao",
]);

export function navItemsForStoreScope(
  storeId: string | null,
  viewMode: AppViewMode = "financial",
): NavItem[] {
  if (viewMode === "agency") return agencyNavItems;
  if (viewMode === "operations") return operationsNavItems;
  return storeId ? storeNavItems : workspaceNavItems;
}

/** Sidebar agrupada — mais fácil de escanear. */
export function navGroupsForStoreScope(
  storeId: string | null,
  viewMode: AppViewMode = "financial",
): NavGroup[] {
  if (viewMode === "agency") return [{ label: "", items: agencyNavItems }];
  if (viewMode === "operations") {
    return [{ label: "", items: operationsNavItems }];
  }
  if (!storeId) {
    return [{ label: "", items: workspaceNavItems }];
  }
  const pick = (...hrefs: string[]) =>
    storeNavItems.filter((i) => hrefs.includes(i.href));
  // Sidebar curta: diário primeiro; análise e custos agrupados e mais abaixo.
  return [
    {
      label: "Resumo",
      items: pick("/dashboard", "/anuncios", "/emails", "/financas", "/decisao"),
    },
    {
      label: "Vendas e dinheiro",
      items: pick("/pedidos", "/cogs", "/payouts", "/reembolsos", "/chargebacks"),
    },
    {
      label: "Análise",
      items: pick(
        "/metricas",
        "/produtos",
        pricesNavItem.href,
        "/colecoes-vendas",
        "/colecoes-roas",
        "/pesquisa",
      ),
    },
    {
      label: "Conta",
      items: pick("/notas", "/alertas", "/definicoes"),
    },
  ].filter((g) => g.items.length > 0);
}

/**
 * O item do menu que fica aceso: o mais específico que corresponde à página.
 * Sem isto, «Hoje» (/operacao) ficava aceso em todas as páginas da Operação, ao lado da página atual.
 */
export function activeNavHref(pathname: string, hrefs: readonly string[]): string | null {
  let best: string | null = null;
  for (const href of hrefs) {
    if ((pathname === href || pathname.startsWith(`${href}/`)) && (!best || href.length > best.length)) best = href;
  }
  return best;
}

/** Mantém a rota ao mudar de loja quando faz sentido. */
export function pathAllowedForStoreScope(
  pathname: string,
  storeId: string | null,
  viewMode: AppViewMode = "financial",
): boolean {
  if (viewMode === "agency") return pathname === "/agencia" || pathname.startsWith("/agencia/");
  if (viewMode === "operations") {
    return operationsNavItems.some(
      (i) => pathname === i.href || pathname.startsWith(`${i.href}/`),
    );
  }
  if (storeId && workspaceOnlyPaths.has(pathname)) return false;
  if (!storeId && storeRequiredPaths.has(pathname)) return false;
  const items = navItemsForStoreScope(storeId, viewMode);
  return items.some(
    (i) => pathname === i.href || pathname.startsWith(`${i.href}/`),
  );
}

export const MOBILE_MORE_HREF = "__more__";

export const mobileMoreNavItem: NavItem = {
  label: "Mais",
  href: MOBILE_MORE_HREF,
  icon: MoreHorizontal,
};

export function isMobileMoreNavItem(item: NavItem): boolean {
  return item.href === MOBILE_MORE_HREF;
}

/** Barra inferior — prioridade às tarefas diárias. */
export function mobilePrimaryNavItems(
  storeId: string | null,
  viewMode: AppViewMode = "financial",
): NavItem[] {
  if (viewMode === "agency") return [...agencyMobileNavItems, mobileMoreNavItem];
  if (viewMode === "operations") {
    return [
      { label: "Hoje", href: "/operacao", icon: Kanban },
      { label: "Tarefas", href: "/operacao/tarefas", icon: ListTodo },
      { label: "Coleções", href: "/operacao/colecoes", icon: Layers },
      mobileMoreNavItem,
    ];
  }
  if (storeId) {
    return [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Anúncios", href: "/anuncios", icon: Megaphone },
      { label: "Decisão", href: "/decisao", icon: Scale },
      mobileMoreNavItem,
    ];
  }
  return [
    { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
    { label: "Lojas", href: "/lojas", icon: Store },
    { label: "Finanças", href: "/financas", icon: LineChart },
    mobileMoreNavItem,
  ];
}

export function mobileOverflowNavItems(
  storeId: string | null,
  viewMode: AppViewMode = "financial",
): NavItem[] {
  const all = navItemsForStoreScope(storeId, viewMode);
  const primaryHrefs = new Set(
    mobilePrimaryNavItems(storeId, viewMode)
      .filter((i) => !isMobileMoreNavItem(i))
      .map((i) => i.href),
  );
  return all.filter((i) => !primaryHrefs.has(i.href));
}

/** Secções do menu «Mais» (mobile). */
export function mobileOverflowNavGroups(
  storeId: string | null,
  viewMode: AppViewMode = "financial",
): NavGroup[] {
  const overflow = new Set(
    mobileOverflowNavItems(storeId, viewMode).map((i) => i.href),
  );
  return navGroupsForStoreScope(storeId, viewMode)
    .map((g) => ({
      label: g.label,
      items: g.items.filter((i) => overflow.has(i.href)),
    }))
    .filter((g) => g.items.length > 0);
}

export function mobileNavForStoreScope(
  storeId: string | null,
  viewMode: AppViewMode = "financial",
): NavItem[] {
  return mobilePrimaryNavItems(storeId, viewMode);
}

/** @deprecated usar mobilePrimaryNavItems */
export const mobileWorkspaceNavItems = mobilePrimaryNavItems(null);
/** @deprecated usar mobilePrimaryNavItems */
export const mobileStoreNavItems = mobilePrimaryNavItems("store");

/** @deprecated */
export const navItems = workspaceNavItems;
export const mobileNavItems = mobileWorkspaceNavItems;
