/** Etiquetas de origem («Found by Claude», radar). Só existem na app. */
export function TagList({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((t) => (
        <span key={t} className="rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent">{t}</span>
      ))}
    </span>
  );
}
