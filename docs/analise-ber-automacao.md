# Análise BER — como foi feita e como automatizar

Prompt/especificação para automatizar a tabela «Análise BER» (`/produtos/ber`) com valores em tempo real.
Caso de referência: **RivaSylt (riva-sylt.it), 3 dez 2026** e **novembro 2026**.

---

## Prompt

> Quero que a página `/produtos/ber` do ProfitPilot mostre, para a loja e o período escolhidos, a análise de rentabilidade por produto descrita abaixo, sempre com dados actualizados (sem passos manuais). Usa as regras, fontes e fórmulas deste documento. Valida o resultado com os números de referência da secção 6: as diferenças têm de ser explicadas linha a linha.

---

## 1. Período e fuso

* Dia civil no fuso da loja (RivaSylt: `Europe/Lisbon`). Um «dia» = encomendas com `createdAt` entre 00:00 e 23:59 nesse fuso.
* Para análises «fechadas» usar só dias em que todas as encomendas já estão processadas (fulfilled / pagas no fornecedor). Em dezembro, os dias 1 e 2 ainda tinham encomendas por enviar.

## 2. Fontes de dados (por valor)

| Valor | Fonte | Como obter |
|---|---|---|
| Encomendas, unidades | Shopify Admin GraphQL | `orders` do período; excluir `test` e canceladas. Unidades = `lineItems.currentQuantity` (não `quantity`). |
| Faturação | Shopify | `currentTotalPriceSet` (já sem descontos e sem itens removidos). **Não** usar `totalPriceSet`. |
| Preço de tabela na venda | Shopify | `lineItems.originalUnitPriceSet` |
| Preço pago por produto | Shopify | faturação da encomenda repartida pelas linhas na proporção do preço de tabela (inclui 10RIVA e descontos automáticos). |
| Preço anunciado hoje | Shopify | `variant.price` actual (na app: `PriceHistory` com `effectiveTo = null`). |
| Custo do produto | Prime Flow → Shopify | `inventoryItem.unitCost` no momento da venda (a opção «Enviar automaticamente os custos dos produtos para a Shopify» está activa no Prime Flow). Validado: dia 3 Prime Flow 446,16 € vs Shopify 447,58 €. |
| Custo real pago ao fornecedor | Prime Flow | Pagamentos → Mutações de equilíbrio: débitos «Pagamento do pedido» por encomenda (sufixos `-A`, `-B`, `-C` = linhas), menos «Reembolso de pedido». Não há API: exportar CSV ou ler a página. |
| Taxa UE | Regra interna | **Por decidir:** a app usa 5 € por encomenda (desde 01-11-2026); a análise manual usou 5 € por unidade. |
| Taxas de pagamento | Shopify Payments | `order.transactions` com `status = SUCCESS` e `kind = SALE/CAPTURE`: somar `fees.amount` (`processing_fee` 3,9 % + 0,28 € e `foreign_exchange_fee` 1,5 %). Ignorar transacções `FAILURE`. |
| Gasto em anúncios | Infinite Scaling / Google Ads | Infinite Scaling → loja «Riva-sylt.it» → *Spend* (USD). Na app: `ManualAdSpend.amount` (sync Google Ads API). |
| Comissão da agência | Infinite Scaling | *Fee* = 10 % do gasto (USD). Na app: `ManualAdSpend.extraFee`. |
| Conversão USD → EUR | Implícita | Dia 3: 75,18 $ / 67,39 € = 1,1156. Na app: taxa do dia (`fx`). |
| ROAS Google | Infinite Scaling | Só informativo (12 conversões vs 13 vendas reais no dia 3). O ROAS de decisão é o real. |

## 3. Casos especiais

* **Upsells AfterSell falhados:** a 2.ª cobrança falha («Unable to process a payment») e cerca de 1 h depois o AfterSell retira a unidade (`currentQuantity = 0`). Não contam para faturação, unidades nem custo (o Prime Flow reembolsa o débito `-B`). Entre 30 nov e 4 dez: 12 encomendas, ~847 €.
* **Encomendas editadas** (ex. #1448): usar o débito final do Prime Flow.
* **Produtos sem custo** no Shopify: assinalar; o BER desse produto fica errado.

## 4. Fórmulas

Por produto (valores por unidade):

```
Margem Prime + UE   = Preço anunciado − Custo − Taxa UE
BER Prime + UE      = Preço anunciado ÷ Margem Prime + UE

Taxas (real)        = taxas da encomenda repartidas pela faturação do produto
Margem real         = Preço pago − Custo − Taxa UE − Taxas
BER real            = Preço pago ÷ Margem real

Taxas (anunciado)   = Preço anunciado × (taxas ÷ faturação do produto)
Margem anunciado    = Preço anunciado − Custo − Taxa UE − Taxas (anunciado)
BER anunciado       = Preço anunciado ÷ Margem anunciado

Comissão (produto)  = Comissão do período × (faturação do produto ÷ faturação total) ÷ unidades
Margem + agência    = Margem real − Comissão (produto)
BER real + agência  = Preço pago ÷ Margem + agência
```

Totais do período:

```
Margem bruta          = Faturação − Custo − Taxa UE − Taxas
BER médio             = Faturação ÷ Margem bruta
ROAS real             = Faturação ÷ Gasto em anúncios (sem comissão)
ROAS mínimo p/ lucro  = BER médio × (1 + Comissão ÷ Gasto)      ← equivalente a ×1,1
Resultado             = Margem bruta − Gasto − Comissão
```

Nota: o BER com a comissão como valor fixo do dia (2,23 no dia 3) é ligeiramente mais alto do que o ROAS mínimo (2,18), porque a comissão desce quando o ROAS sobe. O valor de decisão é o ROAS mínimo.

## 5. Vista (o que a página mostra)

* Destaques: Faturação (Shopify), COGS (Prime Flow), BER médio Prime + UE, ROAS do dia, ROAS mínimo para lucro, Lucro/Prejuízo.
* Tabela por produto com 4 blocos de cor: verde (Prime + UE), azul (real), laranja (anunciado), roxo (real + agência); colunas comuns a cinzento; pontos coloridos no cabeçalho a indicar em que BER entra cada coluna; linha «Fonte» e fórmulas no fim.

## 6. Números de referência (validação)

**RivaSylt, 3 dez 2026** (13 encomendas, 18 unidades):

| | Valor |
|---|---|
| Faturação | 1.213,63 € (checkout 1.406,02 € − 192,39 € de upsells falhados #1441, #1443, #1445) |
| Custo Prime Flow | 446,16 € |
| Taxa UE (5 €/un.) | 90,00 € |
| Taxas Shopify | 65,05 € (sem a #1442, ainda sem taxa no momento) |
| Anúncios | 673,90 € (751,78 $) |
| Comissão | 67,39 € (75,18 $) |
| ROAS real / Google | 1,80 / 1,75 |
| BER Prime + UE (preço anunciado) | 1,69 |
| BER real | 1,98 |
| ROAS mínimo | 2,18 |
| Resultado | −128,87 € |

**RivaSylt, novembro 2026** (30 dias, 366 encomendas, 509 unidades): faturação 32.625,29 €, custo 12.594,16 € (38,6 %), taxa UE 2.545 €, taxas Shopify 1.777,52 € (5,4 %), anúncios ≈ 8.953 € (9.987,85 $), comissão ≈ 895 € (998,79 $), ROAS real 3,64, BER médio 2,08 (1,87 só Prime + UE), **ROAS mínimo 2,29**, resultado ≈ +5.860 €.

## 7. O que falta para automatizar

1. **Gasto em anúncios na app:** no dia 3 a RivaSylt não tem `ManualAdSpend` registado (a página mostra «1 de 1 dias sem gasto»). Confirmar a ligação Google Ads da loja em `/anuncios` e o cron `/api/cron/ads-sync`; a comissão de 10 % tem de estar configurada como fee % da conta.
2. **Regra da taxa UE:** decidir entre 5 €/encomenda (actual na app) e 5 €/unidade (análise manual) e alinhar `euCustomsFeePerOrderEurForDay` / repartição por unidades.
3. **Prime Flow:** sem API. Opções: confiar no `unitCost` do Shopify (já sincronizado pelo Prime Flow) e fazer um controlo periódico com o CSV de «Mutações de equilíbrio»; ou importar esse CSV.
4. **Infinite Scaling:** sem API pública; usar a Google Ads API (já integrada) como fonte do gasto e configurar o fee de 10 %.
5. **Tempo real:** a página já lê da BD a cada pedido; o sync Shopify e o cron de ads (30 min) mantêm os valores actualizados. Opcional: refresh automático da página (SSE/60 s como em `/anuncios`).
6. **Upsells falhados:** já excluídos ao usar `currentQuantity`/`currentTotalPriceSet`; acrescentar um alerta quando o AfterSell remove unidades.
