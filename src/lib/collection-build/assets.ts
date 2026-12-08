import "server-only";

import { adminGqlFor, userErrorsMessage, type AdminGql } from "@/lib/collection-build/shopify-admin";

/**
 * Guarda imagens (criativos e referências) nos Ficheiros da loja principal,
 * através do carregamento temporário da Shopify. Não ocupa a base de dados.
 */

type StoreLike = Parameters<typeof adminGqlFor>[0];

export const MAX_IMAGE_BYTES = 1024 * 1024;

export async function uploadImageToStore(
  store: StoreLike,
  file: { bytes: Buffer; filename: string; contentType: string },
): Promise<{ fileId: string; url: string; width: number; height: number }> {
  const gql = adminGqlFor(store);
  const staged: {
    stagedUploadsCreate: {
      stagedTargets: Array<{ url: string; resourceUrl: string; parameters: Array<{ name: string; value: string }> }>;
      userErrors: Array<{ message: string }>;
    };
  } = await gql(
    `mutation($input:[StagedUploadInput!]!){ stagedUploadsCreate(input:$input){ stagedTargets{ url resourceUrl parameters{ name value } } userErrors{ message } } }`,
    {
      input: [
        {
          filename: file.filename,
          mimeType: file.contentType,
          resource: "IMAGE",
          httpMethod: "POST",
          fileSize: String(file.bytes.length),
        },
      ],
    },
  );
  const err = userErrorsMessage(staged.stagedUploadsCreate.userErrors);
  const target = staged.stagedUploadsCreate.stagedTargets[0];
  if (err || !target) throw new Error(err ?? "Não foi possível preparar o envio.");

  const form = new FormData();
  for (const p of target.parameters) form.append(p.name, p.value);
  form.append(
    "file",
    new Blob([new Uint8Array(file.bytes)], { type: file.contentType }),
    file.filename,
  );
  const up = await fetch(target.url, { method: "POST", body: form });
  if (!up.ok) throw new Error(`O envio da imagem falhou (${up.status}).`);

  const created: {
    fileCreate: { files: Array<{ id: string }>; userErrors: Array<{ message: string }> };
  } = await gql(
    `mutation($files:[FileCreateInput!]!){ fileCreate(files:$files){ files{ id } userErrors{ message } } }`,
    {
      files: [
        {
          originalSource: target.resourceUrl,
          contentType: "IMAGE",
          filename: file.filename,
          alt: file.filename,
        },
      ],
    },
  );
  const err2 = userErrorsMessage(created.fileCreate.userErrors);
  const fileId = created.fileCreate.files[0]?.id;
  if (err2 || !fileId) throw new Error(err2 ?? "A Shopify não aceitou a imagem.");
  const ready = await waitForImage(gql, fileId, 8);
  return { fileId, ...ready };
}

/**
 * Copia imagens (por URL pública da Shopify) para os Ficheiros de outra loja.
 * Devolve os IDs dos ficheiros novos, pela mesma ordem; o URL fica pronto
 * pouco depois (a rota das imagens vai buscá-lo quando for preciso).
 */
export async function copyImagesToStore(
  store: StoreLike,
  images: Array<{ url: string; filename: string }>,
): Promise<string[]> {
  const gql = adminGqlFor(store);
  const ids: string[] = [];
  for (let i = 0; i < images.length; i += 25) {
    const chunk = images.slice(i, i + 25);
    const created: {
      fileCreate: { files: Array<{ id: string }>; userErrors: Array<{ message: string }> };
    } = await gql(
      `mutation($files:[FileCreateInput!]!){ fileCreate(files:$files){ files{ id } userErrors{ message } } }`,
      {
        files: chunk.map((img) => {
          // A Shopify exige que a extensão do nome seja igual à do URL de origem
          // (ex.: o original foi guardado como .webp mas chamava-se .jpg).
          const srcExt = (() => {
            try {
              return new URL(img.url).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() ?? null;
            } catch {
              return null;
            }
          })();
          let name = safeImageName(img.filename, "criativo");
          if (srcExt) name = `${name.replace(/\.[a-z0-9]{2,5}$/i, "")}.${srcExt}`;
          return { originalSource: img.url, contentType: "IMAGE", filename: name, alt: name };
        }),
      },
    );
    const err = userErrorsMessage(created.fileCreate.userErrors);
    const files = created.fileCreate.files;
    if (err || files.length !== chunk.length) {
      throw new Error(err ?? "A Shopify não aceitou as imagens da cópia.");
    }
    ids.push(...files.map((f) => f.id));
  }
  return ids;
}

export async function waitForImage(
  gql: AdminGql,
  fileId: string,
  tries: number,
): Promise<{ url: string; width: number; height: number }> {
  for (let i = 0; i < tries; i++) {
    const d: {
      node: { fileStatus?: string; image?: { url: string; width: number; height: number } | null } | null;
    } = await gql(
      `query($id:ID!){ node(id:$id){ ... on MediaImage { fileStatus image{ url width height } } } }`,
      { id: fileId },
    );
    const img = d.node?.image;
    if (img?.url) return { url: img.url, width: img.width ?? 0, height: img.height ?? 0 };
    if (d.node?.fileStatus === "FAILED") throw new Error("A Shopify não conseguiu processar a imagem.");
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { url: "", width: 0, height: 0 };
}

export function safeImageName(name: string, fallback: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 80);
  return base && /\.(jpe?g|png|webp|gif)$/i.test(base) ? base : `${fallback}.jpg`;
}
