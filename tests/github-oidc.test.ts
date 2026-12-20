import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyGithubOidc, GITHUB_OIDC_ISSUER } from "@/lib/github-oidc";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const NOW = 1_800_000_000;

const expect = {
  audience: "aud-x",
  repository: "dono/repo",
  repositoryId: "11",
  repositoryOwnerId: "22",
  workflowPath: ".github/workflows/p.yml",
  ref: "refs/heads/main",
  events: ["schedule", "workflow_dispatch"],
};

const goodClaims = {
  iss: GITHUB_OIDC_ISSUER,
  aud: "aud-x",
  exp: NOW + 300,
  nbf: NOW - 10,
  repository: "dono/repo",
  repository_id: "11",
  repository_owner_id: "22",
  ref: "refs/heads/main",
  workflow_ref: "dono/repo/.github/workflows/p.yml@refs/heads/main",
  event_name: "schedule",
  run_id: "99",
};

function token(claims: Record<string, unknown>, key = privateKey, kid = "k1", alg = "RS256") {
  const h = b64({ alg, kid, typ: "JWT" });
  const p = b64(claims);
  const s = sign("RSA-SHA256", Buffer.from(`${h}.${p}`), key).toString("base64url");
  return `${h}.${p}.${s}`;
}

describe("verifyGithubOidc", () => {
  it("aceita um token certo", () => {
    const r = verifyGithubOidc(token(goodClaims), [jwk], expect, NOW);
    assert.equal(r.ok, true);
  });
  it("recusa assinatura de outra chave", () => {
    const r = verifyGithubOidc(token(goodClaims, other.privateKey), [jwk], expect, NOW);
    assert.deepEqual(r, { ok: false, reason: "assinatura" });
  });
  it("recusa kid desconhecido e algoritmo diferente", () => {
    assert.deepEqual(verifyGithubOidc(token(goodClaims, privateKey, "k2"), [jwk], expect, NOW), { ok: false, reason: "chave" });
    assert.deepEqual(verifyGithubOidc(token(goodClaims, privateKey, "k1", "HS256"), [jwk], expect, NOW), { ok: false, reason: "algoritmo" });
  });
  it("recusa outro repositório, ramo, workflow, evento, audiência e token expirado", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ repository: "outro/repo" }, "repositório"],
      [{ repository_id: "12" }, "id do repositório"],
      [{ repository_owner_id: "23" }, "dono"],
      [{ ref: "refs/heads/claude/x" }, "ramo"],
      [{ workflow_ref: "dono/repo/.github/workflows/outro.yml@refs/heads/main" }, "workflow"],
      [{ event_name: "pull_request" }, "evento"],
      [{ aud: "outra" }, "audiência"],
      [{ exp: NOW - 100 }, "expirado"],
      [{ iss: "https://evil.example" }, "emissor"],
    ];
    for (const [patch, reason] of cases) {
      const r = verifyGithubOidc(token({ ...goodClaims, ...patch }), [jwk], expect, NOW);
      assert.deepEqual(r, { ok: false, reason }, reason);
    }
  });
  it("recusa lixo", () => {
    assert.deepEqual(verifyGithubOidc("a.b", [jwk], expect, NOW), { ok: false, reason: "formato" });
    assert.deepEqual(verifyGithubOidc("x.y.z", [jwk], expect, NOW), { ok: false, reason: "formato" });
  });
});
