import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Oculta o ícone de dev (Turbopack/route indicator) no canto da página.
  devIndicators: false,
  // Pacotes nativos/server que não devem ser empacotados pelo bundler.
  serverExternalPackages: ["mongoose", "@node-rs/argon2", "imapflow", "mailparser"],
  experimental: {
    optimizePackageImports: ["lucide-react"],
    // Voltar a uma página vista há menos de um minuto mostra-a logo. Gravar ou atualizar a página limpa esta memória.
    staleTimes: { dynamic: 60 },
  },
};

export default nextConfig;
