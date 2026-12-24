# Ponte WhatsApp (lê tudo; envia só o que foi aprovado)

Liga o número WhatsApp Business da JEL à app como "dispositivo ligado" e guarda na app as
mensagens dos grupos e conversas. Corre no GitHub Actions (`.github/workflows/whatsapp-ponte.yml`)
de 15 em 15 minutos. Custo 0 € (repositório público).
Cada execução lança a seguinte 15 minutos depois de começar; o cron do GitHub fica só
como reserva (não arrancou a 20/12/2026). Para parar a cadeia: desligar o workflow.

Anexos: documentos (PDF, folhas, txt/csv), zips de conversas exportadas e imagens jpg/png.
As imagens e os PDFs digitalizados são lidos por OCR (Tesseract, instalado no runner só quando
é preciso). Só o texto segue para a app; os ficheiros nunca saem do runner. A app guarda uma referência cifrada
da mensagem, com que pode ir buscar uma imagem ao WhatsApp quando o Claude a pede (`src/lib/whatsapp-image.ts`):
não guarda cópia, regista cada abertura em `whatsapp_image_views` e apaga a referência aos 30 dias.

## Como funciona
1. A execução pede um token OIDC ao GitHub (audiência `profitpilot-whatsapp`).
2. A app (`POST /api/whatsapp/ponte`) só aceita tokens deste repositório, deste workflow,
   do ramo `main` e dos eventos `schedule`/`workflow_dispatch`. Não há segredos.
3. A app devolve a sessão do WhatsApp (guardada cifrada com `ENCRYPTION_KEY`).
4. A ponte liga-se, recolhe o que chegou, entrega as mensagens e a sessão atualizada, e desliga-se.

## Ligar o número
Na app: Operação, WhatsApp, "Ligar o número". Na execução seguinte aparece um código de 8 letras.
No iPhone: Definições, Dispositivos associados, Associar um dispositivo, "Associar com número de telefone".

## Cortar o acesso
No iPhone: Dispositivos associados, "JEL ProfitPilot", Terminar sessão. Na app: "Desligar" apaga a sessão.

## Regras
- Envia só mensagens da fila `whatsapp_outbox` com estado "aprovada", e só para os grupos da Mia, da equipa e da PrimeFlow;
  no máximo 3 por execução para fora da equipa (e 3 para a equipa), com pausa entre elas. Para a PrimeFlow nada sai sem aprovação na app.
  Nada sai antes de os grupos estarem lidos. Grupo da Mia: se alguém lá escreveu à mão sobre o mesmo, a app segura a mensagem
  até o Claude comparar as duas (`src/lib/mia-asked-core.ts`). Grupo da equipa: se alguém escreveu depois de o Claude o ter lido,
  o texto livre espera por nova conferência (`whatsapp_team_check`); os lembretes da app não dependem da conversa e seguem.
- Entrega à app os participantes de um só grupo, o da PrimeFlow, para se poder identificar uma pessoa que ainda não escreveu.
- Quem aprova é o Emanuel na app. Com a política "Só o sensível precisa do meu sim" (ligada por ele),
  mensagens operacionais do Chefe seguem sozinhas (máx. 3 por dia); dinheiro, reembolsos, reclamações
  e a 1.ª mensagem num grupo precisam sempre do sim.
- Respostas no grupo da equipa: a ponte diz à app que mensagens mencionam ou citam o número da JEL. A app regista o
  pedido (`whatsapp_asks`), avisa a tarefa do Claude (sem o texto da mensagem) e a ponte fica ligada até 8 min à espera.
  A resposta só sai com o grupo relido; se chegou uma mensagem nova, não sai e o pedido volta ao Chefe. Só funciona com
  uma credencial no cofre de acessos cuja ligação seja o endereço `/fire` da tarefa. Regras em `src/lib/team-asks-core.ts`.
- Uma mensagem levada e sem confirmação passa a "por confirmar" e nunca se reenvia sozinha; se a ponte
  a ler de volta no grupo, passa a "enviada".
- Não escreve conteúdo de mensagens nos registos do GitHub (são públicos).
- `markOnlineOnConnect: false`, para o telemóvel continuar a receber notificações.
