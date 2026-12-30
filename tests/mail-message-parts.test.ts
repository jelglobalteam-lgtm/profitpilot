import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MessageStructureObject } from "imapflow";
import nodemailer from "nodemailer";
import { photoParts } from "../src/lib/mail/case-photos.ts";
import { bodyText, splitQuoted } from "../src/lib/mail/imap-tools.ts";
import { loadFile, openMessage } from "../src/lib/mail/message-parts.ts";
import { readPdf } from "../src/lib/mail/pdf.ts";

// Tudo inventado: nem o texto nem as imagens são de clientes.

type Part = { node: MessageStructureObject; head: Buffer; body: Buffer };

/** Um servidor de email a fingir: conta o que lhe pedem e nunca entrega o email inteiro se for proibido. */
function server(source: Buffer, opts: { noSource?: boolean } = {}) {
  const parts = new Map<string, Part>();
  const param = (head: string, name: string) => new RegExp(`${name}="?([^";\\r\\n]+)`, "i").exec(head)?.[1];
  const field = (head: string, name: string) => new RegExp(`^${name}:\\s*([^;\\r\\n]+)`, "im").exec(head)?.[1].trim().toLowerCase();
  const walk = (raw: Buffer, id: string): MessageStructureObject => {
    const cut = raw.indexOf("\r\n\r\n") + 4;
    const head = raw.subarray(0, cut);
    const body = raw.subarray(cut);
    const h = head.toString("latin1").replace(/\r\n[ \t]+/g, " ");
    const type = field(h, "content-type") ?? "text/plain";
    const node = { type, part: id || undefined, encoding: field(h, "content-transfer-encoding") ?? "7bit", size: body.length, disposition: field(h, "content-disposition"), parameters: {}, dispositionParameters: {} } as unknown as MessageStructureObject;
    const filename = param(h, "filename");
    if (filename) node.dispositionParameters = { filename };
    const boundary = param(h, "boundary");
    if (type.startsWith("multipart/") && boundary) {
      node.parameters = { boundary };
      const marks: number[] = [];
      for (let at = body.indexOf(`--${boundary}`); at >= 0; at = body.indexOf(`--${boundary}`, at + 1)) marks.push(at);
      node.childNodes = marks.slice(0, -1).map((at, i) => walk(body.subarray(body.indexOf("\r\n", at) + 2, marks[i + 1] - 2), id ? `${id}.${i + 1}` : `${i + 1}`));
    }
    parts.set(id || "root", { node, head, body });
    if (!id && !node.childNodes) parts.set("1", { node, head, body });
    return node;
  };
  const bodyStructure = walk(source, "");
  const asked: string[] = [];
  let bytes = 0;
  const client = {
    async fetchOne(_uid: string, q: { source?: boolean; bodyParts?: (string | { key: string; maxLength?: number })[] }) {
      if (q.source) {
        assert.ok(!opts.noSource, "o email inteiro não se podia pedir");
        return { uid: 1, source };
      }
      const got = new Map<string, Buffer>();
      for (const p of q.bodyParts ?? []) {
        const key = typeof p === "string" ? p : p.key;
        const part = parts.get(key.replace(".mime", ""))!;
        const data = key.endsWith(".mime") ? part.head : part.body.subarray(0, typeof p === "string" ? undefined : p.maxLength);
        bytes += data.length;
        got.set(key, data);
      }
      return { uid: 1, headers: parts.get("root")!.head, bodyParts: got };
    },
    async downloadMany(_uid: string, ids: string[]) {
      asked.push(...ids);
      return Object.fromEntries(ids.map((id) => [id, { content: Buffer.from(parts.get(id)!.body.toString("latin1"), "base64") }]));
    },
  };
  return { client: client as unknown as Parameters<typeof openMessage>[0], meta: { uid: 1, size: source.length, bodyStructure }, asked, bytes: () => bytes };
}

const build = async (mail: Parameters<ReturnType<typeof nodemailer.createTransport>["sendMail"]>[0]) =>
  (await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" }).sendMail({ from: "cliente@example.com", to: "loja@example.com", ...mail })).message as Buffer;
const photo = (n: number, bytes: number) => {
  const b = Buffer.alloc(bytes, n);
  b.write(`foto-${n}`);
  return b;
};

const TEXT = "Buongiorno, le foto dell'ordine #1001. È così, perché? Grazie\n\nIl giorno lun 15 dic 2026 alle ore 10:00 Negozio <loja@example.com> ha scritto:\n> testo nostro";

async function same(source: Buffer) {
  const whole = (await openMessage(server(source).client, { uid: 1, size: source.length }, Infinity))!;
  const s = server(source, { noSource: true });
  const light = (await openMessage(s.client, s.meta, 0))!;
  assert.equal(bodyText(light.parsed, s.meta.bodyStructure), bodyText(whole.parsed, s.meta.bodyStructure));
  assert.equal(light.parsed.messageId, whole.parsed.messageId);
  assert.deepEqual(light.parsed.references, whole.parsed.references);
  const shape = (f: (typeof whole.files)[number]) => [f.filename, f.contentType, f.contentDisposition, f.related, f.cid];
  assert.deepEqual(light.files.map(shape), whole.files.map(shape));
  for (const [i, f] of light.files.entries()) {
    assert.ok(f.part === undefined || Math.abs(f.size - whole.files[i].size) <= 60, `tamanho de [${i}]: ${f.size} em vez de ${whole.files[i].size}`);
    assert.deepEqual(await loadFile(s.client, 1, f), whole.files[i].content);
  }
  return { s, light, whole };
}

describe("openMessage por partes", () => {
  it("num email de mais de 30 MB lê o texto e os anexos sem descarregar as fotografias", async () => {
    const source = await build({
      text: TEXT,
      html: `<p>${TEXT}</p>`,
      references: ["<a@example.com>", "<b@example.com>"],
      attachments: [1, 2, 3, 4, 5, 6].map((n) => ({ filename: `IMG_${n}.jpg`, content: photo(n, 4_200_000), contentType: "image/jpeg" })),
    });
    assert.ok(source.length > 30 * 1024 * 1024);
    const s = server(source, { noSource: true });
    const { parsed, files } = (await openMessage(s.client, s.meta, 20 * 1024 * 1024))!;
    assert.equal(splitQuoted(bodyText(parsed, s.meta.bodyStructure)).latest, "Buongiorno, le foto dell'ordine #1001. È così, perché? Grazie");
    assert.equal(files.length, 6);
    assert.ok(s.bytes() < 10_000, `pediu ${s.bytes()} bytes`);
    assert.deepEqual(s.asked, []);
    // Uma fotografia pedida é uma fotografia descarregada.
    assert.deepEqual(await loadFile(s.client, 1, files[3]), photo(4, 4_200_000));
    assert.equal(s.asked.length, 1);
  });

  it("dá o mesmo texto, os mesmos números e os mesmos ficheiros que o email inteiro", async () => {
    const { s, light } = await same(
      await build({
        text: TEXT,
        html: '<p>Buongiorno</p><img src="cid:logo"><img src="cid:foto">',
        attachments: [
          { filename: "logo.png", content: photo(1, 3_000), contentType: "image/png", cid: "logo" },
          { filename: "foto è 1.jpg", content: photo(2, 60_000), contentType: "image/jpeg", cid: "foto" },
          { filename: "ricevuta.pdf", content: photo(3, 40_000), contentType: "application/pdf" },
          { filename: "note.txt", content: "due righe\nseconda", contentType: "text/plain" },
          { filename: "IMG_2.heic", content: photo(4, 50_001), contentType: "application/octet-stream" },
        ],
      }),
    );
    // O ecrã (photoParts) e a disputa contam os anexos da mesma maneira.
    const screen = photoParts(s.meta.bodyStructure).parts.map((p) => [p.index, p.part]);
    assert.deepEqual(screen, light.files.map((f, i) => [i, f.part]).filter(([i]) => i === screen[0][0] || i === screen[1][0]));
    assert.equal(screen.length, 2);
  });

  it("lê um email reencaminhado, em anexo ou aberto no texto", async () => {
    const inner = await build({ subject: "Dentro", text: "Testo dentro" });
    const forward = (contentDisposition: "attachment" | "inline") =>
      build({ text: "Vedi sotto", attachments: [{ filename: "x.eml", content: inner, contentType: "message/rfc822", contentDisposition }, { filename: "a.jpg", content: photo(1, 20_000) }] });
    const attached = await same(await forward("attachment"));
    assert.match(attached.light.files[0].content.toString(), /Testo dentro/);
    const open = await same(await forward("inline"));
    assert.match(open.light.parsed.text ?? "", /Testo dentro/);
  });

  it("aceita um separador escrito em duas linhas ou com aspas escapadas", async () => {
    const source = await build({ text: TEXT, attachments: [{ filename: "a.jpg", content: photo(1, 20_000) }] });
    const real = /boundary="([^"]+)"/.exec(source.toString("latin1"))![1];
    for (const written of [`boundary*0="${real.slice(0, 9)}";\r\n boundary*1="${real.slice(9)}"`, `boundary="${real.slice(0, 5)}\\${real.slice(5)}"`]) {
      const s = server(source, { noSource: true });
      const fetchOne = s.client.fetchOne.bind(s.client);
      s.client.fetchOne = (async (...a: Parameters<typeof fetchOne>) => {
        const got = (await fetchOne(...a)) as { headers: Buffer };
        return { ...got, headers: Buffer.from(got.headers.toString("latin1").replace(`boundary="${real}"`, () => written), "latin1") };
      }) as unknown as typeof fetchOne;
      const { parsed, files } = (await openMessage(s.client, s.meta, 0))!;
      assert.match(parsed.text ?? "", /ordine #1001/);
      assert.equal(files.length, 1);
    }
  });

  it("lê emails de uma só parte, com texto ou com uma fotografia", async () => {
    await same(await build({ text: "Solo testo, così." }));
    const { light } = await same(Buffer.concat([Buffer.from("From: a@example.com\r\nContent-Type: image/jpeg; name=a.jpg\r\nContent-Transfer-Encoding: base64\r\n\r\n"), Buffer.from(photo(1, 57 * 400).toString("base64").replace(/(.{76})/g, "$1\r\n"))]));
    assert.equal(light.files[0].part, "1");
  });
});

/** PDF de uma página, feito à mão: com texto, ou com uma imagem a ocupar a folha. */
function pdf(content: string, resources: string, extra: Buffer[] = []) {
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << ${resources} >> >>`),
    Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`),
    ...extra,
  ];
  const out: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const at: number[] = [];
  let size = out[0].length;
  objects.forEach((o, i) => {
    at.push(size);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")]);
    out.push(b);
    size += b.length;
  });
  out.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((x) => `${String(x).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF`));
  return Buffer.concat(out);
}
const stream = (dict: string, data: Buffer) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from("\nendstream")]);

describe("readPdf", () => {
  it("devolve o texto e não repete a página em imagem", async () => {
    const line = "Ricevuta di spedizione AB123456789IT del 04/12/2026, ordine #1002, un pacco, peso 1,2 kg, destinazione Cina, pagato alla posta";
    const r = await readPdf(pdf(`BT /F1 12 Tf 40 700 Td (${line}) Tj ET`, "/Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>"), 1280);
    assert.equal(r.pages, 1);
    assert.match(r.text, /AB123456789IT/);
    assert.equal(r.images.length, 0);
    assert.deepEqual(r.missing, []);
  });

  it("de um PDF digitalizado devolve a página como imagem, reduzida", async () => {
    const sharp = (await import("sharp")).default;
    const jpg = await sharp({ create: { width: 1500, height: 2000, channels: 3, background: "#c02020" } }).jpeg().toBuffer();
    const r = await readPdf(pdf("q 600 0 0 800 0 0 cm /I Do Q", "/XObject << /I 5 0 R >>", [stream("/Type /XObject /Subtype /Image /Width 1500 /Height 2000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", jpg)]), 800);
    assert.equal(r.text, "");
    assert.deepEqual(r.missing, []);
    assert.equal(r.images.length, 1);
    const info = await sharp(r.images[0].data).metadata();
    assert.deepEqual([info.width, info.height], [600, 800]);
    const { channels } = await sharp(r.images[0].data).stats();
    assert.ok(channels[0].mean > 170 && channels[1].mean < 60);
  });

  it("diz que ficaram imagens por mostrar quando a página traz mais do que o limite", async () => {
    const image = stream("/Type /XObject /Subtype /Image /Width 400 /Height 400 /ColorSpace /DeviceGray /BitsPerComponent 1", Buffer.alloc(50 * 400, 0xff));
    const names = [1, 2, 3, 4, 5, 6, 7, 8];
    const r = await readPdf(pdf(names.map((n) => `q 100 0 0 100 0 0 cm /I${n} Do Q`).join(" "), `/XObject << ${names.map((n) => `/I${n} ${n + 4} 0 R`).join(" ")} >>`, names.map(() => image)), 200);
    assert.deepEqual([r.images.length, r.missing], [6, [1]]);
  });

  it("diz que páginas ficaram por ler, mesmo que tragam um rodapé", async () => {
    const r = await readPdf(pdf("BT /F1 12 Tf 40 20 Td (Scanned by App) Tj ET q 600 0 0 700 0 100 cm /I Do Q", "/Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> /XObject << /I 5 0 R >>", [stream("/Type /XObject /Subtype /Image /Width 800 /Height 800 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode", Buffer.from("estragada"))]), 800);
    assert.equal(r.text, "Scanned by App");
    assert.deepEqual([r.images.length, r.missing], [0, [1]]);
  });

  it("lê as digitalizações a preto e branco, com as cores certas", async () => {
    const sharp = (await import("sharp")).default;
    // Metade de cima branca (1), metade de baixo preta (0).
    const bits = Buffer.concat([Buffer.alloc(100 * 400, 0xff), Buffer.alloc(100 * 400, 0)]);
    const r = await readPdf(pdf("q 600 0 0 800 0 0 cm /I Do Q", "/XObject << /I 5 0 R >>", [stream("/Type /XObject /Subtype /Image /Width 800 /Height 800 /ColorSpace /DeviceGray /BitsPerComponent 1", bits)]), 800);
    assert.equal(r.images.length, 1);
    const strip = async (top: number) => (await sharp(await sharp(r.images[0].data).extract({ left: 0, top, width: 800, height: 300 }).png().toBuffer()).stats()).channels[0].mean;
    assert.ok((await strip(0)) > 250 && (await strip(500)) < 5);
  });
});
