/**
 * Leitura de texto de imagens (prints, comprovativos, fotografias de faturas) e de PDFs
 * digitalizados, no próprio runner do GitHub Actions, com o Tesseract (grátis, sem serviços
 * externos). Só o texto segue para a app; as imagens nunca saem do runner.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const correr = (cmd, args, timeout = 120_000) =>
  new Promise((resolve, reject) =>
    // Um fio por processo: correm vários em paralelo e o Tesseract, com vários fios cada, fica muito lento.
    execFile(cmd, args, { timeout, maxBuffer: 20_000_000, env: { ...process.env, OMP_THREAD_LIMIT: "1" } }, (e, stdout) =>
      e ? reject(e) : resolve(String(stdout)),
    ),
  );

const LINGUAS = "eng+por+ita";
const PACOTES = ["tesseract-ocr", "tesseract-ocr-por", "tesseract-ocr-ita", "poppler-utils"];

let instalado = null;
/** Instala o Tesseract só na primeira imagem da execução (~30 s). Devolve false se não der. */
export function prepararOcr() {
  instalado ??= (async () => {
    try {
      await correr("tesseract", ["--version"], 10_000);
      await correr("pdftoppm", ["-v"], 10_000);
      return true;
    } catch {
      /* falta instalar */
    }
    const apt = (args) => correr("sudo", ["DEBIAN_FRONTEND=noninteractive", "apt-get", ...args], 300_000);
    try {
      await apt(["install", "-y", "-qq", "--no-install-recommends", ...PACOTES]);
    } catch {
      try {
        await apt(["update", "-qq"]);
        await apt(["install", "-y", "-qq", "--no-install-recommends", ...PACOTES]);
      } catch {
        return false;
      }
    }
    return true;
  })();
  return instalado;
}

/** Texto de uma imagem (jpg/png). */
export async function textoDaImagem(dados) {
  const dir = await mkdtemp(join(tmpdir(), "ocr-"));
  try {
    const f = join(dir, "img");
    await writeFile(f, dados);
    return (await correr("tesseract", [f, "stdout", "-l", LINGUAS, "--psm", "3"], 90_000)).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Texto já embutido num PDF (vazio quando o PDF é só imagem, por exemplo uma fatura digitalizada). */
export async function textoEmbutidoPdf(dados) {
  const dir = await mkdtemp(join(tmpdir(), "pdf-"));
  try {
    const f = join(dir, "doc.pdf");
    await writeFile(f, dados);
    return (await correr("pdftotext", ["-l", "20", f, "-"], 60_000)).trim();
  } catch {
    return "";
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Texto de um PDF digitalizado: converte até 10 páginas em imagem e lê cada uma. */
export async function textoDePdfDigitalizado(dados) {
  const dir = await mkdtemp(join(tmpdir(), "pdfocr-"));
  try {
    const f = join(dir, "doc.pdf");
    await writeFile(f, dados);
    await correr("pdftoppm", ["-r", "200", "-l", "10", "-png", f, join(dir, "p")], 120_000);
    const paginas = (await readdir(dir)).filter((n) => n.startsWith("p") && n.endsWith(".png")).sort();
    const textos = [];
    for (const p of paginas) {
      textos.push((await correr("tesseract", [join(dir, p), "stdout", "-l", LINGUAS, "--psm", "3"], 90_000)).trim());
    }
    return textos.filter(Boolean).join("\n\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
