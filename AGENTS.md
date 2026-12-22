<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Pré-visualizações na Vercel

- Um envio para um ramo que não seja o `main` não constrói pré-visualização, para poupar minutos de construção (`ignoreCommand` em `vercel.json`).
- Para a pedir, escrever `[preview]` na mensagem do último commit enviado. Usar só quando alguém vai mesmo abrir a pré-visualização.
- Como a Vercel já não prova que o ramo compila, correr `npm run build` localmente antes de entregar, além dos tipos e dos testes.
- O `main` constrói e publica sempre.
