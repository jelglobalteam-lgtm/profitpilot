<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Pré-visualizações na Vercel

- Um envio para um ramo que não seja o `main` não constrói pré-visualização, para poupar minutos de construção (`ignoreCommand` em `vercel.json`).
- Para a pedir, escrever `[preview]` na mensagem do último commit enviado. Usar só quando alguém vai mesmo abrir a pré-visualização.
- Como a Vercel já não prova que o ramo compila, correr `npm run build` localmente antes de entregar, além dos tipos e dos testes.
- O `main` constrói e publica sempre.

# Controlo antes de juntar

- Cada pedido de junção leva a secção «Controlo» do modelo em `.github/pull_request_template.md`. Quem o cria pela API tem de a copiar.
- O GitHub confere-a sozinho («Controlo da entrega»). Num rascunho só avisa; pronto para juntar, dá erro. Esperar que passe antes de juntar.
- Para conferir antes de enviar: `node .github/controlo/controlo-pr.mjs descricao.md`.
- Números de encomenda em código, testes e textos: só de #1001 a #1009.
- Qualquer commit depois do controlo, mesmo a junção do `main`, obriga a conferir o que mudou e a atualizar o «Commit visto».
