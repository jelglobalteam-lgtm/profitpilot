// Travão dos pedidos de junção. No GitHub corre sozinho (.github/workflows/controlo.yml).
// À mão, antes de entregar: node .github/controlo/controlo-pr.mjs descricao.md
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { checkPullRequest, parseDiff } from "./controlo-pr-core.mjs";

const git = (...args) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const diff = (...range) => parseDiff(git("diff", "--unified=0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", ...range));

const onGitHub = process.env.GITHUB_EVENT_NAME === "pull_request";
let input;
let draft = false;
if (onGitHub) {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  draft = pr.draft;
  // O GitHub entrega o ramo já junto ao main: a diferença para o primeiro pai é o que vai entrar.
  input = { title: pr.title, body: pr.body ?? "", headSha: pr.head.sha, files: diff("HEAD^1", "HEAD") };
} else {
  if (!process.argv[2]) {
    console.error("Uso: node .github/controlo/controlo-pr.mjs descricao.md");
    process.exit(2);
  }
  input = { title: "", body: readFileSync(process.argv[2], "utf8"), headSha: git("rev-parse", "HEAD").trim(), files: diff("origin/main...HEAD") };
}

const problems = checkPullRequest(input);
const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => esc(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
for (const p of problems) {
  if (onGitHub) console.log(`::${draft ? "warning" : "error"}${p.file ? ` file=${escProp(p.file)},line=${p.line}` : ""}::${esc(p.text)}`);
  else console.log(`${p.file ? `${p.file}:${p.line} ` : ""}${p.text}`);
}
const summary = problems.length
  ? `${problems.length} ponto(s) por resolver${draft ? ". Rascunho: ainda não bloqueia." : "."}`
  : "Controlo completo.";
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n\n${problems.map((p) => `- ${p.file ? `\`${p.file}:${p.line}\` ` : ""}${p.text}`).join("\n")}\n`);
process.exitCode = problems.length && !draft ? 1 : 0;
