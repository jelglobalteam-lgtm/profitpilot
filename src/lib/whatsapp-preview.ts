/** Partes de uma mensagem como o WhatsApp a mostra: texto, menções (@nome) e links. */
export type PreviewPart = { kind: "text" | "mention" | "link"; text: string };

/**
 * Troca "@351..." pelo nome da pessoa (quando se sabe) e marca os links, como o WhatsApp mostra.
 * names: número (sem @s.whatsapp.net) -> nome.
 */
export function previewParts(text: string, names: Record<string, string>): PreviewPart[] {
  const out: PreviewPart[] = [];
  const re = /@(\d{6,})|(https?:\/\/\S+)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    if (m[1]) out.push({ kind: "mention", text: `@${names[m[1]] ?? m[1]}` });
    else out.push({ kind: "link", text: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}
