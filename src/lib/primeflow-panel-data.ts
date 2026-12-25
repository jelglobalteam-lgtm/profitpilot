import "server-only";
import type mongoose from "mongoose";
import { primeflowPeople } from "@/lib/primeflow-group";
import { forViewer, listOutbox } from "@/lib/whatsapp-outbox";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";

/** Secção «Mensagens para a PrimeFlow» da página WhatsApp. null enquanto o grupo não estiver ligado. */
export async function loadPrimeflowPanel(wid: mongoose.Types.ObjectId, role: string) {
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("primeflowChatJid primeflowContact").lean();
  if (!b?.primeflowChatJid) return null;
  const [open, closed, people] = await Promise.all([listOutbox(wid, 100, "primeflow", "abertas"), listOutbox(wid, 10, "primeflow", "fechadas"), primeflowPeople(wid)]);
  const contact = people.find((p) => p.jid === b.primeflowContact?.jid);
  return { open: forViewer(open, role), closed: forViewer(closed, role), people, contact: contact ? { jid: contact.jid, name: contact.name } : null };
}

export type PrimeflowPanelData = NonNullable<Awaited<ReturnType<typeof loadPrimeflowPanel>>>;
