import { test } from "node:test";
import assert from "node:assert/strict";
import { openPromise } from "@/lib/cs-promise";

type Entry = { at: Date | null; role?: string; summary?: string; emailOriginal?: string };

/** O mesmo corte que promiseTimeline faz na base de dados. */
function cut(timeline: Entry[]): Entry[] {
  const last = Math.max(...timeline.filter((t) => t.role === "nos" && t.at).map((t) => t.at!.getTime()));
  return timeline.filter((t) => t.role !== "cliente" && t.at && t.at.getTime() >= last);
}

test("a promessa por cumprir é a mesma com a cronologia inteira e só com o fim dela", () => {
  const now = new Date("2026-12-30T18:00:00Z");
  let s = 7;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  let open = 0;
  for (let i = 0; i < 3000; i++) {
    const timeline: Entry[] = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => ({
      at: rnd() < 0.1 ? null : new Date(now.getTime() - Math.floor(rnd() * 12) * 12 * 3_600_000),
      role: pick(["nos", "nos", "cliente", "", undefined]),
      summary: pick(["Resposta enviada", "Conferido pelo Chefe", "Email do cliente", ""]),
      emailOriginal: pick(["Le scriveremo domani", "Grazie, tutto risolto.", ""]),
    }));
    // promiseQuery só traz casos com um email nosso datado.
    if (!timeline.some((t) => t.role === "nos" && t.at)) continue;
    const whole = openPromise({ timeline }, now);
    assert.deepEqual(openPromise({ timeline: cut(timeline) }, now), whole);
    if (whole) open++;
  }
  assert.ok(open > 300);
});
