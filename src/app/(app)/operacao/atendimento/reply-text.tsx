import { parseReply } from "@/lib/mail/reply-table";

/** Texto de uma resposta nossa, com as tabelas tal como o cliente as recebe. */
export function ReplyText({ text }: { text: string }) {
  return (
    <div className="space-y-3">
      {parseReply(text).blocks.map((b, i) =>
        b.type === "text" ? (
          <p key={i} className="whitespace-pre-wrap break-words">{b.text}</p>
        ) : (
          <div key={i} className="overflow-x-auto">
            <table className="border-collapse text-xs tabular-nums sm:text-sm">
              <thead>
                <tr>
                  {b.head.map((h, j) => (
                    <th key={j} className={`border border-border bg-muted/60 px-1.5 py-1 sm:px-2.5 font-semibold ${j ? "text-center" : "text-left"}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, k) => (
                  <tr key={k}>
                    {r.map((v, j) => (
                      <td key={j} className={`border border-border px-1.5 py-1 sm:px-2.5 ${j ? "text-center" : "text-left"}`}>{v}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
    </div>
  );
}

/** Só com tabela: por baixo do texto editável, o email como o cliente o vê, ou o aviso de que a tabela não sai. */
export function TablePreview({ text }: { text: string }) {
  const { blocks, broken } = parseReply(text);
  if (broken) {
    return <p className="mt-1 text-warning">A tabela não está certa: todas as linhas têm de ter o mesmo número de colunas. O email fica retido até ser corrigida.</p>;
  }
  if (!blocks.some((b) => b.type === "table")) return null;
  return (
    <div className="mt-2 space-y-1">
      <p className="text-muted-foreground">Como o cliente vê o email:</p>
      <div className="rounded-lg border border-border bg-background p-3 text-sm">
        <ReplyText text={text} />
      </div>
    </div>
  );
}
