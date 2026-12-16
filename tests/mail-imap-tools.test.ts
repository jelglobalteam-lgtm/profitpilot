import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ListResponse } from "imapflow";
import {
  parseHost,
  resolveFolder,
  splitQuoted,
  webmailPath,
} from "../src/lib/mail/imap-tools.ts";

function folder(path: string, specialUse?: string): ListResponse {
  const parts = path.split(".");
  return {
    path,
    pathAsListed: path,
    name: parts[parts.length - 1],
    delimiter: ".",
    parent: parts.slice(0, -1),
    parentPath: parts.slice(0, -1).join("."),
    flags: new Set<string>(),
    specialUse,
    listed: true,
    subscribed: true,
  };
}

const LIST = [
  folder("INBOX", "\\Inbox"),
  folder("INBOX.Trash", "\\Trash"),
  folder("INBOX.Sent", "\\Sent"),
  folder("INBOX.A aguardar cliente"),
  folder("INBOX.Por aprovar"),
  folder("INBOX.Falar com a MIA Tiago"),
];

describe("resolveFolder", () => {
  it("aceita o caminho, o nome sem prefixo e maiúsculas diferentes", () => {
    assert.equal(resolveFolder(LIST, "INBOX.A aguardar cliente")?.path, "INBOX.A aguardar cliente");
    assert.equal(resolveFolder(LIST, "a aguardar CLIENTE")?.path, "INBOX.A aguardar cliente");
    assert.equal(resolveFolder(LIST, "Por aprovar")?.path, "INBOX.Por aprovar");
  });
  it("traduz nomes do webmail para as pastas especiais", () => {
    assert.equal(resolveFolder(LIST, "Lixo")?.path, "INBOX.Trash");
    assert.equal(resolveFolder(LIST, "Enviados")?.path, "INBOX.Sent");
    assert.equal(resolveFolder(LIST, "entrada")?.path, "INBOX");
    assert.equal(resolveFolder(LIST, "")?.path, "INBOX");
  });
  it("devolve null quando a pasta não existe", () => {
    assert.equal(resolveFolder(LIST, "Disputas e reembolsos"), null);
  });
});

describe("splitQuoted", () => {
  it("separa a mensagem nova da citação em italiano, alemão, neerlandês e inglês", () => {
    for (const marker of [
      "Il giorno lun 15 dic 2026 alle ore 10:00 RivaSylt <info@rivasylt.it> ha scritto:",
      "Am 15.12.2026 um 10:00 schrieb RivaSylt <info@x.de>:",
      "Op ma 15 dec 2026 om 10:00 schreef Monique Amsterdam <info@x.nl>:",
      "On Mon, Dec 15, 2026 at 10:00 AM Marlow & Co <info@x.uk>\nwrote:",
    ]) {
      const r = splitQuoted(`Buongiorno, dov'è il pacco?\n\n${marker}\n> testo nostro`);
      assert.equal(r.latest, "Buongiorno, dov'è il pacco?");
      assert.match(r.quoted, /testo nostro/);
    }
  });
  it("separa no cabeçalho do Outlook", () => {
    const r = splitQuoted("Hallo, zu groß.\n\nVon: RivaSylt <info@x.de>\nGesendet: Montag\nAn: Klaus");
    assert.equal(r.latest, "Hallo, zu groß.");
  });
  it("não separa respostas intercaladas nem reencaminhamentos", () => {
    const inline = "Ciao.\n\n> Che taglia?\nLa M.\n> Che colore?\nNero.";
    assert.equal(splitQuoted(inline).quoted, "");
    const fwd = "Guardate.\n\n---------- Forwarded message ---------\nFrom: GOFO\n\nIn giacenza.\n\nOn Mon, X wrote:\n> y";
    assert.equal(splitQuoted(fwd).quoted, "");
  });
  it("não corta frases normais do cliente", () => {
    const t = "Il pacco è arrivato rotto.\nmio marito ha scritto: aiuto\nGrazie";
    assert.equal(splitQuoted(t).quoted, "");
  });
});

describe("parseHost e webmailPath", () => {
  it("usa o servidor do cofre só quando é um servidor IMAP", () => {
    assert.deepEqual(parseHost(""), { host: "imap.hostinger.com", port: 993 });
    assert.deepEqual(parseHost("https://mail.hostinger.com"), { host: "imap.hostinger.com", port: 993 });
    assert.deepEqual(parseHost("imap.exemplo.pt:143"), { host: "imap.exemplo.pt", port: 143 });
  });
  it("gera o caminho do webmail igual ao do Hostinger", () => {
    assert.equal(webmailPath("INBOX.A aguardar cliente", 385), "mailboxes/INBOX.A%20aguardar%20cliente/385");
  });
});
