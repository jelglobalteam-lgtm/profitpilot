"use client";

import { useEffect, useRef } from "react";
import { PENDING_CHANGED_EVENT } from "@/lib/reopen-tab";

/** Avisa o quadro «Para decidir» quando o que esta página mostra por aprovar muda (depois de uma aprovação, por exemplo). */
export function PendingSignal({ of }: { of: string }) {
  const shown = useRef(of);
  useEffect(() => {
    if (shown.current === of) return;
    shown.current = of;
    window.dispatchEvent(new Event(PENDING_CHANGED_EVENT));
  }, [of]);
  return null;
}
