import { BarChart3, GitCompareArrows, Images, ListChecks, Settings2, Swords } from "lucide-react";
import type { NavItem } from "@/lib/nav";

/** Menu da Agência: as mesmas páginas e a mesma ordem do painel que a equipa já usa, mais as Decisões e a Comparação. */
export const agencyNavItems: NavItem[] = [
  { label: "Performance", href: "/agencia", icon: BarChart3 },
  { label: "Decisões", href: "/agencia/decisoes", icon: ListChecks },
  { label: "Comparação", href: "/agencia/comparacao", icon: GitCompareArrows },
  { label: "Criativos", href: "/agencia/criativos", icon: Images },
  { label: "Concorrentes", href: "/agencia/concorrentes", icon: Swords },
  { label: "Definições da loja", href: "/agencia/definicoes", icon: Settings2 },
];

export const agencyMobileNavItems: NavItem[] = agencyNavItems.filter((i) => ["/agencia", "/agencia/decisoes", "/agencia/criativos"].includes(i.href));
