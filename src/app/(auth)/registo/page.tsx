import type { Metadata } from "next";
import Link from "next/link";
import { registrationOpen } from "@/lib/registration";
import { REGISTRATION_CLOSED } from "@/lib/registration-core";
import { RegisterForm } from "../register-form";

export const metadata: Metadata = { title: "Criar conta" };

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  if (!(await registrationOpen())) {
    return (
      <div>
        <h1 className="text-xl font-semibold">{REGISTRATION_CLOSED}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Esta app é de uso interno. Se já tens conta, entra com ela.
        </p>
        <Link
          href="/login"
          className="mt-4 inline-flex rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground hover:opacity-90"
        >
          Entrar
        </Link>
      </div>
    );
  }
  return (
    <div>
      <h1 className="text-xl font-semibold">Criar conta</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Começa a controlar o lucro real das tuas lojas.
      </p>
      <RegisterForm />
      <p className="mt-4 text-center text-sm text-muted-foreground">
        Já tens conta?{" "}
        <Link href="/login" className="font-medium text-accent">
          Entrar
        </Link>
      </p>
    </div>
  );
}
