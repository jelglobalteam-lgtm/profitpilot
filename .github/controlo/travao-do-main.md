# Travão do main

Mudança 6 da avaliação de 24/12/2026. **Ainda não está ligado.** Liga-se só depois de o fluxo «Testes» estar no main e de se ver passar num pedido de junção.

## O que faz

- Só se muda o main por um pedido de junção, com «controlo» e «testes» a passar.
- Ninguém precisa de aprovar: zero revisões humanas.
- Não se pode reescrever a história do main nem apagá-lo.
- A leitura do WhatsApp não é afetada: corre no main, mas não escreve nele.

## Ligar

```
gh api -X POST repos/jelglobalteam-lgtm/profitpilot/rulesets --input .github/controlo/travao-do-main.json
```

Guardar o número (`id`) da resposta. A seguir, confirmar que a leitura do WhatsApp seguinte correu.

## Desfazer

No GitHub: Settings, Rules, Rulesets, «Travão do main», escolher «Disabled» e gravar. Tem efeito imediato e não apaga nada.

Pela API, com o número da regra:

```
gh api -X PUT repos/jelglobalteam-lgtm/profitpilot/rulesets/NUMERO -f enforcement=disabled
```

Se for preciso publicar com urgência e o GitHub Actions estiver em baixo, desliga-se a regra, junta-se o pedido e volta-se a ligar.
