import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));

/** A ponte é a única que precisa da sessão. */
const NEEDS_SESSION = join("src", "lib", "whatsapp-bridge.ts");

describe("ponte WhatsApp: leituras sem a sessão", () => {
  it("quem lê a ponte escolhe os campos: a sessão pesa perto de 190 KB e a página lia-a cinco vezes", () => {
    const whole: string[] = [];
    let reads = 0;
    for (const f of files("src")) {
      if (f.endsWith(NEEDS_SESSION)) continue;
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/WhatsAppBridge\s*\.\s*(?:find|findOne|findById)\([^)]*\)\s*(\.select\((?:"([^"]*)")?)?/g)) {
        reads += 1;
        const fields = m[2] ?? "";
        if (!fields || (fields.includes("authState") && !fields.includes("-authState")) || (fields.startsWith("-") && !fields.includes("-authState"))) whole.push(`${f}: ${m[0]}`);
      }
    }
    assert.ok(reads > 20, "a procura deixou de encontrar as leituras");
    assert.deepEqual(whole, []);
  });
});
