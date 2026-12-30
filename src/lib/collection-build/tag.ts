import { z } from "zod";

/** Igual ao formulário: tira acentos, troca espaços por _ e retira o resto. */
export function cleanTag(v: string) {
  return v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^A-Z0-9_-]/g, "");
}

export const tagSchema = z
  .string()
  .transform(cleanTag)
  .pipe(z.string().min(2, "A etiqueta precisa de pelo menos 2 caracteres.").max(30, "A etiqueta pode ter até 30 caracteres."));
