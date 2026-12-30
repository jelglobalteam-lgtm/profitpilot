import mongoose from "mongoose";
import { ensureIndexesInBackground } from "@/lib/db-indexes";

const MONGODB_URI = process.env.MONGODB_URI;

/**
 * Ligação ao MongoDB Atlas com cache global, para não criar uma nova
 * ligação a cada hot-reload em desenvolvimento (padrão recomendado no Next.js).
 */
interface MongooseCache {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
}

declare global {
  // eslint-disable-next-line no-var
  var _mongoose: MongooseCache | undefined;
}

const cached: MongooseCache = global._mongoose ?? { conn: null, promise: null };
global._mongoose = cached;

export async function connectToDatabase() {
  if (!MONGODB_URI) {
    throw new Error("Falta a variável de ambiente MONGODB_URI (ver .env.example).");
  }

  if (cached.conn) {
    ensureIndexesInBackground();
    return cached.conn;
  }

  if (!cached.promise) {
    // Cluster gratuito (M0): limite de 500 ligações para todas as instâncias
    // do Vercel juntas. Pool pequeno e ligações paradas fechadas depressa.
    cached.promise = mongoose.connect(MONGODB_URI, {
      bufferCommands: false,
      // Os índices tratam-se em db-indexes.ts, só quando mudam: criá-los todos em cada arranque atrasava a primeira página.
      autoIndex: false,
      autoCreate: false,
      maxPoolSize: 5,
      // O Atendimento lê vários MB de texto de cada vez e o plano gratuito limita o tráfego. Se o servidor não aceitar, vai sem compressão.
      compressors: ["zlib"],
      minPoolSize: 0,
      maxIdleTimeMS: 20_000,
      serverSelectionTimeoutMS: 10_000,
    });
  }

  try {
    cached.conn = await cached.promise;
  } catch (e) {
    // Não guardar uma ligação falhada: o pedido seguinte tenta outra vez.
    cached.promise = null;
    cached.conn = null;
    throw e;
  }
  ensureIndexesInBackground();
  return cached.conn;
}
