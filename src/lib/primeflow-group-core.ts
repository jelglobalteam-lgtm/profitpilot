/** Quem é quem no grupo da PrimeFlow (funções puras). O WhatsApp só diz o nome de quem já escreveu; dos outros, só o número. */

export type GroupMember = { jid: string; phone: string };
export type GroupPerson = GroupMember & { name: string };

const digits = (jid: string) => jid.replace(/[:@].*$/, "");

/**
 * Participantes com o nome que se conhece: o escolhido na app vale primeiro, depois o de quem já escreveu num grupo lido.
 * `ours` são os números do nosso lado, que não se identificam.
 */
export function groupPeople(
  members: GroupMember[],
  senders: { jid: string; name: string }[],
  contact: { jid?: string | null; name?: string | null } | null | undefined,
  ours: string[] = [],
): GroupPerson[] {
  const names = new Map(senders.filter((s) => s.name).map((s) => [digits(s.jid), s.name]));
  const mine = new Set(ours.filter(Boolean).map(digits));
  return members
    .filter((m) => !mine.has(m.phone) && !mine.has(digits(m.jid)))
    .map((m) => ({
      jid: m.jid,
      phone: m.phone,
      name: (contact?.name && contact.jid === m.jid ? contact.name : names.get(m.phone) || names.get(digits(m.jid))) ?? "",
    }))
    .sort((a, b) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name, "pt") || a.phone.localeCompare(b.phone));
}

/** O texto como se lê no WhatsApp: "@351..." volta a "@Nome". */
export function readableMentions(text: string, names: Record<string, string>): string {
  return text.replace(/@(\d{5,})/g, (all, n: string) => (names[n] ? `@${names[n]}` : all));
}
