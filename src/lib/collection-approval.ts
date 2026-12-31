import type { StoreAccess } from "@/lib/store-access";

/**
 * Permissão «Aprovar coleções»: sugestões, criativos, publicação e envio à agência. Não depende do papel e só o
 * proprietário a dá. Não inclui reembolsos, emails, mensagens à Mia, campanhas nem definições.
 */
type Approver = { role: string; storeAccess: StoreAccess; collectionApproval: StoreAccess };

const has = (access: StoreAccess, storeId: string) => access === "all" || access.includes(storeId);

/** Sem loja: tem a permissão em alguma? Com loja: tem-na nessa e continua a ter acesso a ela? */
export function canApprove(user: Approver, storeId?: string): boolean {
  if (user.role === "owner") return true;
  if (storeId) return has(user.collectionApproval, storeId) && has(user.storeAccess, storeId);
  return user.collectionApproval === "all" || user.collectionApproval.some((id) => has(user.storeAccess, id));
}

export const NO_APPROVAL = "Precisa da permissão «Aprovar coleções». Quem a dá é o proprietário, em Definições → Equipa.";
