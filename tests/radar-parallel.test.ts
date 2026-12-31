import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { inParallel } from "@/lib/radar/parallel";

const tick = () => new Promise<void>((r) => setTimeout(r, 1));
const go = async () => { await tick(); return false; };

describe("vários ao mesmo tempo", () => {
  it("cada item uma vez, mesmo com menos itens do que trabalhadores", async () => {
    for (const n of [0, 1, 2, 7]) {
      const seen: (number | undefined)[] = [];
      await inParallel(Array.from({ length: n }, (_, i) => i), 3, go, async (x) => { await tick(); seen.push(x); });
      assert.deepEqual(seen.sort(), Array.from({ length: n }, (_, i) => i));
    }
  });
  it("pára quando está em pausa ou quando um item manda parar", async () => {
    const seen: number[] = [];
    await inParallel([1, 2, 3], 3, async () => true, async (x) => { seen.push(x); });
    assert.deepEqual(seen, []);
    await inParallel([1, 2, 3], 1, go, async (x) => { seen.push(x); return "stop"; });
    assert.deepEqual(seen, [1]);
  });
});
