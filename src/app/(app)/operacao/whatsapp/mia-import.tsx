"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { importMiaExportAction, type MiaImportSender } from "./actions";

/** Texto do ficheiro exportado do WhatsApp: .txt, ou o .txt de dentro do .zip. */
async function readChatFile(f: File): Promise<string> {
  const buf = await f.arrayBuffer();
  const b = new DataView(buf);
  if (b.byteLength < 4 || b.getUint32(0, true) !== 0x04034b50) return new TextDecoder().decode(buf);
  let o = 0;
  while (o + 30 <= b.byteLength && b.getUint32(o, true) === 0x04034b50) {
    const flags = b.getUint16(o + 6, true);
    const method = b.getUint16(o + 8, true);
    const csize = b.getUint32(o + 18, true);
    const nlen = b.getUint16(o + 26, true);
    const xlen = b.getUint16(o + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, o + 30, nlen));
    const start = o + 30 + nlen + xlen;
    if (flags & 8) throw new Error("zip");
    if (name.toLowerCase().endsWith(".txt")) {
      const data = new Uint8Array(buf, start, csize);
      if (method === 0) return new TextDecoder().decode(data);
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new TextDecoder().decode(await new Response(stream).arrayBuffer());
    }
    o = start + csize;
  }
  throw new Error("zip");
}

const when = (iso: string) => new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" });

/** Contingência: importar à mão a conversa da Mia quando a leitura automática está parada. */
export function MiaImport() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [text, setText] = useState("");
  const [senders, setSenders] = useState<MiaImportSender[]>([]);
  const [msg, setMsg] = useState("");

  // Sem useTransition, como em mia-whatsapp-send.tsx: o resultado aparece sempre, mesmo que a página nova demore.
  const run = async (body: string, ours?: string[]) => {
    setPending(true);
    try {
      const r = await importMiaExportAction({ text: body, ours });
      if (r.error) return setMsg(r.error);
      if (r.senders) return setSenders(r.senders);
      setSenders([]);
      setText("");
      const until = r.until ? ` Conversa lida até ${when(r.until)}.` : "";
      setMsg(r.saved ? `${r.saved === 1 ? "Entrou 1 mensagem nova" : `Entraram ${r.saved} mensagens novas`}.${until}` : `Nada de novo: a app já tinha tudo.${until}`);
      setTimeout(() => router.refresh(), 0);
    } catch {
      setMsg("Sem resposta da app. Pode tentar outra vez: as mensagens não se repetem.");
    } finally {
      setPending(false);
    }
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setMsg("");
    setSenders([]);
    try {
      const t = await readChatFile(f);
      setText(t);
      void run(t);
    } catch {
      setMsg("Não consegui ler este ficheiro. Exporte a conversa sem multimédia, em .txt ou .zip.");
    }
  };

  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted-foreground">
        No WhatsApp, abra o grupo da Mia, escolha Exportar conversa, sem multimédia, e traga o ficheiro para aqui. Só entram as
        mensagens que a app ainda não tem.
      </p>
      <label className={`inline-flex min-h-11 cursor-pointer items-center rounded-lg border border-border px-4 py-2 font-medium ${pending ? "opacity-50" : ""}`}>
        {pending ? "A ler..." : "Escolher ficheiro"}
        <input
          type="file"
          accept=".txt,.zip,text/plain,application/zip"
          className="sr-only"
          disabled={pending}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            void pick(f);
          }}
        />
      </label>
      {senders.length > 0 && (
        <fieldset className="space-y-1 rounded-md border border-border p-3">
          <legend className="px-1 font-medium">Quem é da JEL?</legend>
          {senders.map((s) => (
            <label key={s.name} className="flex min-h-9 items-center gap-2">
              <input
                type="checkbox"
                checked={s.ours}
                onChange={(e) => setSenders((l) => l.map((x) => (x.name === s.name ? { ...x, ours: e.target.checked } : x)))}
              />
              <span className="min-w-0 break-words">
                {s.name} <span className="text-muted-foreground">({s.count})</span>
              </span>
            </label>
          ))}
          <button
            type="button"
            disabled={pending}
            onClick={() => void run(text, senders.filter((s) => s.ours).map((s) => s.name))}
            className="mt-1 min-h-11 rounded-lg bg-accent px-4 py-2 font-medium text-accent-foreground disabled:opacity-50"
          >
            Importar
          </button>
        </fieldset>
      )}
      {msg && <p className="text-xs text-muted-foreground">{msg}</p>}
    </div>
  );
}
