import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { registrationOpen } from "@/lib/registration";
import { LoginForm } from "../login-form";

export const metadata: Metadata = { title: "Entrar" };

export default async function LoginPage() {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");
  const canRegister = await registrationOpen();

  return (
    <div>
      <h1 className="text-xl font-semibold">Entrar</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Acede à tua conta.
      </p>
      <Suspense fallback={null}>
        <LoginForm />
      </Suspense>
      {canRegister && (
        <p className="mt-4 text-center text-sm text-muted-foreground">
          Não tens conta?{" "}
          <Link href="/registo" className="font-medium text-accent">
            Criar conta
          </Link>
        </p>
      )}
    </div>
  );
}
