"use client";

import Link from "next/link";
import { useLinkStatus } from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  activeNavHref,
  isMobileMoreNavItem,
  mobileNavForStoreScope,
  mobileOverflowNavItems,
  type NavItem,
} from "@/lib/nav";
import { MobileNavMoreMenu } from "@/components/mobile-nav-more-menu";
import { useAppViewModeContext } from "@/components/app-view-mode-provider";
import { homePathForMode } from "@/lib/app-view-mode";
import { cn } from "@/lib/utils";
import { hrefWithScope } from "@/lib/scope-query";
import { TAP_PRESS } from "@/lib/ui-press";

function NavItemInner({
  label,
  icon: Icon,
}: {
  label: string;
  icon: NavItem["icon"];
}) {
  const { pending } = useLinkStatus();

  return (
    <>
      <Icon
        className={cn(
          "h-5 w-5 transition-opacity duration-100",
          pending && "opacity-40",
        )}
      />
      <span className={cn("transition-opacity duration-100", pending && "opacity-60")}>
        {label}
      </span>
    </>
  );
}

function BottomNavLinks() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const storeId = searchParams.get("store");
  const { mode } = useAppViewModeContext();
  const items = mobileNavForStoreScope(storeId, mode);
  const overflowItems = mobileOverflowNavItems(storeId, mode);
  const [moreOpen, setMoreOpen] = useState(false);

  const hrefs = useMemo(
    () =>
      items.map((item) =>
        isMobileMoreNavItem(item)
          ? null
          : hrefWithScope(item.href, searchParams),
      ),
    [items, searchParams],
  );

  const overflowHrefs = useMemo(
    () => overflowItems.map((i) => i.href),
    [overflowItems],
  );

  // Só o item mais específico fica aceso: «Hoje» (/operacao) não acende com o Atendimento aberto em «Mais».
  const activeHref = activeNavHref(pathname, [
    ...items.filter((item) => !isMobileMoreNavItem(item)).map((item) => item.href),
    ...overflowHrefs,
  ]);
  const moreActive = activeHref !== null && overflowHrefs.includes(activeHref);

  useEffect(() => {
    for (const href of hrefs) {
      if (href) router.prefetch(href);
    }
    for (const item of overflowItems) {
      router.prefetch(hrefWithScope(item.href, searchParams));
    }
    router.prefetch(hrefWithScope(
      homePathForMode(mode),
      searchParams,
    ));
  }, [hrefs, overflowItems, mode, router, searchParams]);

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  return (
    <>
      <MobileNavMoreMenu
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        items={overflowItems}
      />

      <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
        {items.map((item, i) => {
          if (isMobileMoreNavItem(item)) {
            const Icon = item.icon;
            return (
              <button
                key={item.href}
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                aria-expanded={moreOpen}
                aria-haspopup="dialog"
                className={cn(
                  TAP_PRESS,
                  "flex flex-1 flex-col items-center gap-1 py-2.5 text-[11px] font-medium",
                  moreOpen || moreActive
                    ? "text-accent"
                    : "text-muted-foreground",
                )}
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </button>
            );
          }

          const active = activeHref === item.href;
          const href = hrefs[i]!;
          return (
            <Link
              key={item.href}
              href={href}
              prefetch
              scroll={false}
              aria-current={active ? "page" : undefined}
              className={cn(
                TAP_PRESS,
                "flex flex-1 flex-col items-center gap-1 py-2.5 text-[11px] font-medium",
                active ? "text-accent" : "text-muted-foreground",
              )}
            >
              <NavItemInner label={item.label} icon={item.icon} />
            </Link>
          );
        })}
      </nav>
    </>
  );
}

export function BottomNav() {
  return (
    <Suspense fallback={null}>
      <BottomNavLinks />
    </Suspense>
  );
}
