import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import sharp from "sharp";
import { needsOtherEmails, PHOTOS_LOADING } from "@/lib/email-photos-core";
import { clientPhotosFrom, pickMoved, streamFrom } from "@/lib/mail/case-photos";

const SENDER = "cliente@example.com";
type Mail = { uid: number; at: string; photos: Buffer[]; from?: string };
type Client = Parameters<typeof streamFrom>[0];

const picture = (w: number) => sharp(randomBytes(w * 120 * 3), { raw: { width: w, height: 120, channels: 3 } }).png().toBuffer();
const [A, B, C, D] = await Promise.all([120, 130, 140, 150].map(picture));

/** Uma caixa de email só com o que a leitura das fotografias usa. Conta os emails lidos por inteiro. */
function mailbox(folders: Record<string, Mail[]>) {
  let open = "";
  const read: string[] = [];
  const source = (m: Mail) =>
    Buffer.from(
      [
        `From: ${m.from ?? SENDER}`,
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="x"',
        "",
        "--x\r\nContent-Type: text/plain\r\n\r\nOla",
        ...m.photos.map((p, i) => `--x\r\nContent-Type: image/png; name="${i}.png"\r\nContent-Disposition: attachment; filename="${i}.png"\r\nContent-Transfer-Encoding: base64\r\n\r\n${p.toString("base64").replace(/.{76}/g, "$&\r\n")}`),
        "--x--",
        "",
      ].join("\r\n"),
    );
  const meta = (m: Mail) => ({
    uid: m.uid,
    size: 1000,
    internalDate: new Date(m.at),
    envelope: { from: [{ address: m.from ?? SENDER }] },
    bodyStructure: {
      type: "multipart/mixed",
      childNodes: [
        { part: "1", type: "text/plain", size: 3 },
        ...m.photos.map((p, i) => ({ part: String(i + 2), type: "image/png", size: p.length, disposition: "attachment", dispositionParameters: { filename: `${i}.png` } })),
      ],
    },
  });
  const find = (uid: string | number) => folders[open]?.find((m) => m.uid === Number(uid));
  const client = {
    usable: true,
    list: async () => Object.keys(folders).map((path) => ({ path, flags: new Set() })),
    getMailboxLock: async (folder: string) => {
      if (!folders[folder]) throw new Error("no such mailbox");
      open = folder;
      return { release: () => {} };
    },
    search: async () => folders[open].map((m) => m.uid),
    fetchAll: async (uids: number[]) => uids.map((u) => meta(find(u)!)),
    fetchOne: async (uid: string, q: { source?: boolean }) => {
      const m = find(uid);
      if (!m) return false;
      if (q.source) read.push(`${open}/${uid}`);
      return q.source ? { ...meta(m), source: source(m) } : meta(m);
    },
    downloadMany: async (uid: string, [part]: string[]) => ({ [part]: { content: find(uid)!.photos[Number(part) - 2] } }),
  } as unknown as Client;
  return { client, read };
}
const stream = async (client: Client, folder: string, uid: number, expected: number, from = SENDER) => {
  const got: string[] = [];
  await streamFrom(client, folder, uid, (p) => got.push(p.hash), { from, expected });
  return got;
};

describe("fotografias de um email que mudou de pasta", () => {
  // As mesmas fotografias em dois emails, os dois movidos, e um email novo só com texto.
  const moved = (older = [B, A]) =>
    mailbox({
      "INBOX.Por aprovar": [{ uid: 9, at: "2027-01-03T10:00Z", photos: [] }],
      "INBOX.A aguardar cliente": [
        { uid: 10, at: "2027-01-01T10:00Z", photos: older },
        { uid: 11, at: "2027-01-02T10:00Z", photos: [A, B] },
        { uid: 12, at: "2027-01-02T11:00Z", photos: [C, D], from: "outro@example.com" },
      ],
    });

  it("encontra-o na pasta nova e mostra as fotografias dele", async () => {
    const { client, read } = moved();
    assert.equal((await stream(client, "INBOX.Por aprovar", 52, 2)).length, 2);
    assert.deepEqual(read, []);
    assert.equal((await stream(client, "INBOX.Pasta apagada", 52, 2)).length, 2);
  });

  it("a disputa chega às mesmas, sem as dar por antigas nem abrir o outro email", async () => {
    const { client, read } = moved();
    const shown = await stream(client, "INBOX.Por aprovar", 52, 2);
    const r = await clientPhotosFrom(client, { folder: "INBOX.Por aprovar", uid: 52 }, SENDER, { expected: 2 });
    assert.deepEqual(r.photos.map((p) => [p.hash, !!p.older]), shown.map((h) => [h, false]));
    assert.equal(r.fromOthers, false);
    assert.deepEqual(read, ["INBOX.A aguardar cliente/11"]);
  });

  it("na dúvida não escolhe: diz que mudou, e as dos outros emails vêm marcadas como tal", async () => {
    const { client } = moved([C, D]);
    await assert.rejects(stream(client, "INBOX.Por aprovar", 52, 2), /já não está nesta pasta/);
    await assert.rejects(stream(client, "INBOX.Por aprovar", 52, 2, ""), /já não está nesta pasta/);
    const r = await clientPhotosFrom(client, { folder: "INBOX.Por aprovar", uid: 52 }, SENDER, { expected: 2 });
    assert.deepEqual([r.photos.length, r.photos.every((p) => p.older), r.fromOthers], [4, true, true]);
  });

  it("se o email está no sítio, lê-se esse, mesmo com outros mais recentes", async () => {
    const { client } = mailbox({ INBOX: [{ uid: 1, at: "2027-01-01T10:00Z", photos: [A] }, { uid: 2, at: "2027-01-02T10:00Z", photos: [C] }] });
    const own = await stream(client, "INBOX", 1, 1);
    const all = await clientPhotosFrom(client, { folder: "INBOX", uid: 1 }, SENDER, { expected: 1, all: true });
    assert.deepEqual(all.photos.map((p) => !!p.older), [false, true]);
    assert.equal(all.photos[0].hash, own[0]);
    const others = await clientPhotosFrom(client, { folder: "INBOX", uid: 1 }, SENDER, { expected: 1, all: true, skipOwn: true });
    assert.deepEqual(others.photos.map((p) => p.hash), [all.photos[1].hash]);
  });

  it("escolhe o mais recente com o número certo, ou o único que tem fotografias", () => {
    const e = (at: number, photos: number, sizes = `${photos}`) => ({ at, photos, sizes });
    assert.equal(pickMoved([e(1, 5), e(2, 5), e(3, 0), e(4, 2)], 5)?.at, 2);
    // O mesmo número, mas outras fotografias: pode ser outro assunto.
    assert.equal(pickMoved([e(1, 2, "10,20"), e(2, 2, "11,20")], 2), null);
    assert.equal(pickMoved([e(1, 3), e(2, 0)], 5)?.at, 1);
    assert.equal(pickMoved([e(1, 3)], 5, false), null);
    assert.equal(pickMoved([e(1, 3), e(2, 4)], 5), null);
    assert.equal(pickMoved([], 0), null);
  });
});

it("uma caixa que não responde não se pergunta duas vezes", () => {
  const failed = { ...PHOTOS_LOADING, done: true, error: "demorou" };
  assert.equal(needsOtherEmails(failed, 2), true);
  assert.equal(needsOtherEmails({ ...failed, slow: true }, 2), false);
});
