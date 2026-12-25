import "server-only";
import { connectToDatabase } from "@/lib/db";
import { REGISTRATION_CLOSED } from "@/lib/registration-core";
import { User } from "@/models/User";

/** A app é só da JEL (decisão de 24/12/2026): com um utilizador já criado, ninguém mais cria conta. */
export async function registrationOpen(): Promise<boolean> {
  await connectToDatabase();
  return !(await User.exists({}));
}

export async function assertRegistrationOpen(): Promise<void> {
  if (!(await registrationOpen())) throw new Error(REGISTRATION_CLOSED);
}
