/** Vista principal da app — financeira (métricas/lucro), operacional (pipeline de testes) ou agência (anúncios). */

export const APP_VIEW_MODES = ["financial", "operations", "agency"] as const;
export type AppViewMode = (typeof APP_VIEW_MODES)[number];

export const DEFAULT_APP_VIEW_MODE: AppViewMode = "financial";

export const APP_VIEW_MODE_LABEL: Record<AppViewMode, string> = {
  financial: "Financeiro",
  operations: "Operação",
  agency: "Agência",
};

export const APP_VIEW_MODE_LABEL_SHORT: Record<AppViewMode, string> = {
  financial: "Fin.",
  operations: "Op.",
  agency: "Ag.",
};

export function normalizeAppViewMode(
  raw: string | null | undefined,
): AppViewMode {
  return APP_VIEW_MODES.find((m) => m === raw) ?? "financial";
}

export function storageKeyForAppViewMode(workspaceId: string): string {
  return `pp-app-view:${workspaceId}`;
}

/** Rotas do modo operação (pipeline de lojas/coleções/produtos). */
export const operationsPathPrefix = "/operacao";

/** Rotas válidas em ambos os modos (não forçam troca de modo). */
export const sharedAppPaths = new Set(["/lojas", "/definicoes"]);

export function isOperationsPath(pathname: string): boolean {
  return (
    pathname === operationsPathPrefix ||
    pathname.startsWith(`${operationsPathPrefix}/`)
  );
}

/** Rotas do modo agência (campanhas, criativos e decisões). */
export const agencyPathPrefix = "/agencia";

export function isAgencyPath(pathname: string): boolean {
  return pathname === agencyPathPrefix || pathname.startsWith(`${agencyPathPrefix}/`);
}

export function isSharedAppPath(pathname: string): boolean {
  if (sharedAppPaths.has(pathname)) return true;
  return pathname.startsWith("/definicoes/");
}

/** Páginas só do modo financeiro (métricas, lucro, etc.). */
export function isFinancialOnlyPath(pathname: string): boolean {
  return !isOperationsPath(pathname) && !isAgencyPath(pathname) && !isSharedAppPath(pathname);
}

export function homePathForMode(mode: AppViewMode): string {
  if (mode === "agency") return agencyPathPrefix;
  return mode === "operations" ? operationsPathPrefix : "/dashboard";
}

/**
 * Destino após mudar de modo, ou null para manter a rota actual.
 */
export function targetPathAfterModeSwitch(
  pathname: string,
  next: AppViewMode,
): string | null {
  // A Agência não usa as páginas partilhadas: entra sempre na sua página inicial.
  if (next === "agency") return isAgencyPath(pathname) ? null : homePathForMode("agency");
  if (next === "operations") {
    return isFinancialOnlyPath(pathname) || isAgencyPath(pathname) ? homePathForMode("operations") : null;
  }
  return isOperationsPath(pathname) || isAgencyPath(pathname) ? homePathForMode("financial") : null;
}

/** Modo inferido pela rota actual (null = rota partilhada, não altera preferência). */
export function modeInferredFromPath(pathname: string): AppViewMode | null {
  if (isOperationsPath(pathname)) return "operations";
  if (isAgencyPath(pathname)) return "agency";
  if (isFinancialOnlyPath(pathname)) return "financial";
  return null;
}
