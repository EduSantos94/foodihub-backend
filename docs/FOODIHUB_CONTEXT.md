# FoodiHub - Contexto do Projeto

**Desenvolvedor:** Eduardo Santos  
**Email:** eduardo.santos@fastcore.com.br  
**Projeto:** FoodiHub (SaaS para lojas alimentícias)  
**Stack:** PostgreSQL + Node.js/TypeScript (Express + TypeORM)  
**Repositório:** https://github.com/EduSantos94/foodihub-backend

---

## 📋 O que é FoodiHub?

Sistema SaaS **multi-tenant** para controle de **estoque, compras e vendas de lojas alimentícias** (pizzarias, confeitarias, lanchonetes, distribuidoras).

**Princípio do estoque: simples.** Não há depósitos, lotes de produção nem tabela de movimentações. O saldo é uma única coluna `amount`:

- `products.amount` → quantidade de produtos
- `supplies.amount` → quantidade de insumos (na unidade de `supplies.unit_measure`)

---

## 🗄️ Tabelas (migrations 001–031)

| Migration | Tabela | Observação |
|-----------|--------|------------|
| 001 | `stores` | Tenant raiz |
| 002 | `users` | Funcionários/admin |
| 003 | `audit_logs` | Auditoria de ações |
| 005 | `products` | `price`, `amount`, `category_id` |
| 006 | `product_sizes` | Tamanhos (P, M, G); sem preço próprio |
| 007 | `categories` | Globais, gerenciadas pelo admin da plataforma |
| 009 | `customers` | Clientes |
| 010 | `suppliers` | Fornecedores |
| 011 | `images` | Imagens genéricas por tipo |
| 012 | `supplies` | Insumos: `type`, `unit_measure` |
| 013 | `purchases`, `purchase_items` | Compras com lote e validade por item |
| 014 | — | `supplies.amount` + `CHECK (amount >= 0)` em `supplies` e `products` |
| 015 | `integrations`, `webhooks`, `webhook_events` | iFood/aiQFome/custom; `UNIQUE (store_id, type)`; log de eventos com retry |
| 016 | `sales`, `sale_items` | Venda + itens com snapshot de nome e preço |
| 017 | `sale_integrations` | Origem da venda (`ifood`, `aiqfome`, `manual`, `app`, `web`), `UNIQUE (sale_id)` |
| 019 | — | `users.is_platform_admin` (administrador do sistema; só alterável pelo banco/CLI) |
| 020 | — | `customers.cpf` e `suppliers.cnpj` únicos **por loja** (índices parciais; antes eram únicos no sistema todo) |
| 021 | — | `import_batch_id` em `sales`, `purchases`, `suppliers` e `products`: identifica o lote de uma importação por planilha, para desfazer |
| 025 | `owner_withdrawals` | Retiradas dos sócios (pró-labore): data, descrição, categoria, valor; separadas das compras |
| 026 | `product_supplies` | Ficha técnica opcional (produto ↔ insumo + quantidade), `products.markup_percent` e `sale_items.unit_cost` (custo no momento da venda) |
| 027 | `marketplace_payouts` | Recebíveis: repasse semanal do aiqfome registrado pela loja (`UNIQUE (store_id, origin, week_start)`, semana começa no domingo) e configurações da maquininha em `stores` (`card_debit_days`, `card_debit_fee_percent`, `card_credit_days`, `card_credit_fee_percent`) |
| 028 | `product_price_tiers` | Tipo de preço: `products.price_mode` (`fixed`, `open` = preço combinado na venda, `tiered` = atacado) e as faixas de atacado (`min_quantity` ≥ 2, `unit_price`; `UNIQUE (product_id, min_quantity)`) |
| 029 | `fixed_costs` | Ficha técnica, 2ª etapa: `product_sizes.recipe_factor` (multiplicador da ficha por tamanho, > 0 e ≤ 100, padrão 1) e os custos fixos mensais da loja (`name`, `monthly_amount` ≥ 0, `active`) |
| 031 | `purchase_installments` | Parcelas das compras (`number`, `due_date`, `amount`, `paid_at`; `UNIQUE (purchase_id, number)`), backfill de 1 parcela por compra antiga, e `sales.installments` (1–24, parcelas do crédito) |
| 030 | — | Views `vw_sales_by_status` e `vw_top_products` contam os "últimos 30 dias" pelo dia da venda em Brasília (hoje e os 29 anteriores), não mais por `created_at` |
| 024 | — | `sale_items.discount_percent` (0–100): desconto do item; `unit_price` continua o preço do cadastro e `total_price` já vem descontado |
| 023 | — | `sale_integrations.edited_at`: pedido do aiqfome corrigido à mão (a reimportação não o altera) |
| 022 | — | Pedidos do aiqfome: `sales.delivery_fee` (entra no total), forma de pagamento `other`, colunas de dinheiro da plataforma em `sale_integrations` (`customer_paid`, `service_fee`, `platform_discount`, `platform_fee_rate`, `platform_fee`, `net_amount`, `paid_online`) e `UNIQUE (integration_id, external_id)` |
| 018 | views `vw_*` | Relatórios: `vw_sales_by_status`, `vw_top_products`, `vw_integration_status`, `vw_webhook_errors`, `vw_supplies_stock` |

As migrations 001–029 estão aplicadas no banco do Docker. Models, services, controllers, rotas e testes existem para todas as tabelas, inclusive vendas (`/api/sales`) e integrações/webhooks (`/api/integrations`).

Padrões das migrations: ids `UUID`, status/tipos como `VARCHAR` + `CHECK` (sem `CREATE TYPE ENUM`), `IF NOT EXISTS` e constraints nomeadas.

---

## 📦 Estoque simples

### Produtos (`products.amount`)

- Toda venda **desconta** de `products.amount`. Não há flag "sob demanda": produtos feitos na hora (ex.: pizza) também descontam, então o lojista mantém um `amount` alto ou repõe quando necessário.
- O desconto deve ser atômico, para o `CHECK (amount >= 0)` barrar venda sem saldo:

```sql
UPDATE products SET amount = amount - $1
WHERE id = $2 AND store_id = $3 AND amount >= $1;
-- 0 linhas afetadas → recusar a venda por falta de estoque
```

### Insumos (`supplies.amount`)

- **Criar compra** → soma `purchase_items.quantity` em `supplies.amount` (sem status de entrega: a compra entra no estoque ao ser criada).
- **Apagar compra** → subtrai as quantidades, com piso em 0.
- Compra, itens e ajuste de estoque (criar ou apagar) rodam em **uma transação**. O fornecedor e todos os insumos precisam pertencer à loja (senão `Supplier not found` / `Supply not found`); quantidade deve ser > 0 e preço ≥ 0.
- **Editar compra** (`updatePurchase`) não altera itens, portanto não mexe no estoque.

### Compras parceladas e contas a pagar (`purchase_installments`)

- **Toda compra tem ≥ 1 parcela** (a migration 031 criou 1 por compra antiga; a importação do histórico também cria 1).
  Ao registrar, a pessoa pode informar quantidade (1–24), data da 1ª parcela (fechamento) e valor total a pagar (padrão:
  total dos itens; pode ser diferente, ex. juros do cartão). Sem isso: 1 parcela = total dos itens, vencendo na data da compra.
- **Divisão:** `floor(total em centavos / n)` em cada parcela, a sobra de centavos na **1ª**. Vencimentos mês a mês no
  mesmo dia; quando o dia não existe, o último dia do mês (31/01 → 28/02 → 31/03). Função pura `services/installments.ts`,
  a mesma regra das vendas parceladas no cartão.
- **O pagamento da compra segue as parcelas:** todas pagas → `paid` (`paid_amount` = soma, `payment_date` = maior
  `paid_at`); algumas → `partial`; nenhuma → `pending`. Recalculado na mesma transação sempre que uma parcela muda.
  "Marcar como paga" a compra (`PUT` com `payment_status: paid`) paga as parcelas em aberto; `pending` reabre todas;
  outros status são recusados. Compra que nasce paga tem todas as parcelas pagas na data da compra.
- **Contas a pagar** (`GET /api/payables`, só `admin`/`manager`, tela "Contas a pagar"): compras canceladas não entram; atrasadas (em aberto, vencidas
  antes de hoje em Brasília), os 12 meses a partir do atual e as parcelas de um mês. Marcar uma parcela é
  `PATCH /api/purchases/:purchaseId/installments/:id` (qualquer papel).
- Ajuste manual: `PUT /supplies/:id` com `amount`.
- Implementação: `PurchaseQueries.adjustSupplyStock` (filtra por `store_id`).

### Ficha técnica e custo (`product_supplies`)

- **Opcional:** o produto pode listar os insumos que leva e quanto, **na unidade do insumo** (a de compra). Sem ficha, nada muda.
- **Custo do insumo = preço da última compra** dele (decisão da loja; não é média). Custo do produto = soma de quantidade × esse preço. Se algum insumo da ficha nunca foi comprado, o custo fica **vazio** (um custo parcial pareceria lucro).
- **Snapshot:** cada venda grava em `sale_items.unit_cost` o custo daquela hora; uma compra nova a outro preço só vale para as vendas seguintes. Nos itens de um pedido do aiqfome, o produto que já estava no pedido mantém o custo gravado, como o preço.
- **Preço sugerido:** `products.markup_percent` é o lucro desejado sobre o custo; a tela sugere preço = custo × (1 + % / 100) e só muda o preço se a pessoa aceitar.
- **Ficha por tamanho = multiplicador:** cada tamanho tem `recipe_factor` (P = 0,5, M = 1, G = 1,5). O custo de um item vendido num tamanho é custo da ficha × fator (sem tamanho, fator 1), e `GET /recipe` mostra o custo de cada tamanho ativo (`size_costs`).
- **A venda não mexe nos insumos** (o produto já foi feito antes). Os insumos baixam na **produção**: `POST /api/products/:id/production` ("fiz 30 cookies", qualquer papel) soma a quantidade no estoque do produto e, **se ele tem ficha**, desconta de cada insumo quantidade da ficha × fator do tamanho × quantidade, tudo numa transação. **Sem ficha, só soma no produto** (o lojista ajusta os insumos à mão). A produção **nunca é barrada**: insumo sem saldo desce até 0 (piso 0) e a resposta avisa quais zeraram (`ran_out`). Não há histórico de produção.
- A edição normal do produto (campo estoque) continua sendo só correção, sem mexer nos insumos.
- Insumo numa ficha não pode ser excluído, só desativado (insumo inativo também baixa na produção).
- Consultas em `database/queries/recipeQueries.ts` (usadas por produtos, insumos e vendas).

### Vendas (`sales` / `sale_items`)

- `sale_items` guarda snapshot de `product_name`, `unit_price` e `unit_cost` (custo da ficha técnica naquela hora); `quantity > 0`.
- `POST /api/sales`: o preço vem do produto (snapshot em `sale_items`), nunca do cliente, **exceto** no produto de preço combinado (abaixo). Venda, itens, desconto de `products.amount` e `sale_integrations` rodam numa transação; sem saldo, a venda inteira é recusada (rollback).
- `POST /api/sales/:id/cancel` (ou `PUT` com `status: cancelled`) devolve as quantidades ao estoque. Venda cancelada não pode mais ser alterada; venda `delivered` não pode ser cancelada.
- Não há DELETE de venda: cancelar é o caminho.
- Fluxo de `sales.status`: `pending → preparing → ready → delivered` (ou `cancelled`). Pagamento em `payment_status` (`pending | paid | cancelled`).
- `sale_integrations` só existe para vendas vindas de plataformas externas; venda manual não precisa de registro lá (a coluna `integration_id` é obrigatória).
- **Listas e histórico do cliente:** `GET /api/sales` e `GET /api/customers` aceitam `search`, palavra por palavra, sem diferença de acentos ou maiúsculas (`utils/search.ts`, `TRANSLATE` no SQL, sem a extensão `unaccent`). A lista de vendas devolve `customer_name`. `GET /api/sales?customer_id=` é o histórico do cliente, com `summary` (pedidos, total gasto e ticket médio sem cancelados, valor a receber, primeiro e último pedido). As telas de Vendas e Clientes carregam de 10 em 10 com rolagem infinita, e o nome do cliente abre o histórico.

### Tipo de preço: combinado e atacado (`products.price_mode`, `product_price_tiers`)

- **`fixed`** (padrão): preço = `products.price`, como sempre foi.
- **`open` — "Preço combinado":** o preço é combinado na hora da venda (ex.: "Mini cookies", "Outros"). O item da venda traz `unit_price`, obrigatório, > 0 e com até 2 casas. `products.price` é só a sugestão que o PDV preenche (pode ser 0). **É a única exceção** à regra "o preço vem do produto, nunca do cliente".
- **`tiered` — "Por quantidade / atacado":** `products.price` é o preço de 1 unidade e a loja cadastra faixas "a partir de N unidades, R$ X cada" (`min_quantity` inteiro ≥ 2, único por produto; até 10 faixas). Vale a faixa com o maior `min_quantity` ≤ quantidade; sem nenhuma, `products.price`. A quantidade é a **soma de todas as linhas do produto na venda**, todos os tamanhos: 6 cookies de chocolate + 4 de baunilha = 10, então todas as linhas pegam o preço de atacado. Ex.: preço 10 e faixa "a partir de 10, R$ 9" → 1 a 9 un. custam R$ 10 cada; 10 ou mais, R$ 9 cada.
- Em `fixed`/`tiered` o `unit_price` enviado pelo cliente é ignorado. As faixas ficam guardadas em qualquer modo e só valem em `tiered`.
- **Pedido do aiqfome (itens à mão):** item que já estava no pedido mantém o preço gravado; item novo usa a mesma regra (atacado somado no pedido; combinado pelo `unit_price` enviado ou, sem ele, `products.price`, porque o total do pedido do aiqfome não depende dos itens).
- A regra fica numa função pura, `services/pricing.ts` (`unitPriceFor`), espelhada no frontend em `lib/pricing.ts` para o carrinho mostrar o mesmo preço que será gravado. Consultas em `database/queries/priceTierQueries.ts`. A importação de produtos por planilha cria sempre `fixed`.

### Integrações e webhooks

- `/api/integrations` (CRUD), `/api/integrations/:id/webhooks` (CRUD), `POST .../webhooks/:webhookId/test` (ping `webhook.test`), `GET .../:id/events` (log) e `POST .../:id/events/:eventId/retry` (recoloca na fila um evento `failed`/`skipped`).
- `api_key`, `api_secret` e `webhook_token` da integração nunca são devolvidos (a API devolve `has_api_key` / `has_api_secret`). O `type` da integração não pode ser alterado.
- **Criptografia em repouso:** `api_key` e `api_secret` são gravados com AES-256-GCM (`enc:v1:...`, transformer em `IntegrationModel`) usando `INTEGRATION_ENCRYPTION_KEY` (obrigatória em produção; em dev há uma chave insegura de fallback, com aviso). Valores antigos em texto puro continuam legíveis. Limite de 250 caracteres por segredo. **Perder a chave torna os segredos ilegíveis: guarde um backup.** O `webhook_token` (usado para assinar as entregas) continua em texto puro.
- **Permissões:** `/api/integrations/*` só para `admin` e `manager`; cancelar venda (`POST /:id/cancel` ou `PUT` com `status: cancelled`) e apagar compra só para `admin` e `manager`. `staff` continua podendo criar e consultar vendas.
- **Limpeza:** o worker apaga, a cada 6 h, eventos `delivered`/`skipped` com mais de `WEBHOOK_RETENTION_DAYS` (30) e `failed` com mais de `WEBHOOK_FAILED_RETENTION_DAYS` (90).
- **Eventos:** `order.created`, `order.updated`, `order.cancelled` (disparados por `SaleService` para os webhooks ativos da loja) e `webhook.test`. Só esses tipos são aceitos em `webhooks.event_type`.
- **Fila:** o evento é gravado em `webhook_events` (`pending`) e entregue por `WebhookWorker` (`WebhookDispatcher.processDue`), a cada `WEBHOOK_WORKER_INTERVAL_MS` (padrão 30000; `0` desativa). Falha ao enfileirar nunca derruba a venda.
- **Entrega:** `POST` JSON com `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Token` e `X-Webhook-Signature: sha256=<HMAC-SHA256 do corpo com o webhook_token>`. Timeout 10s, sem seguir redirects; 2xx = `delivered`.
- **Retry:** falha volta para `pending` com `next_retry` em 5 min, 15 min, 1 h, 4 h e 12 h (depois repete 12 h). Ao atingir `max_retries` tentativas (1–10, padrão 5) vira `failed`. Webhook/integração inativos ou removidos viram `skipped`. Evento preso em `sent` por mais de 5 min é retomado.
- **Concorrência:** os eventos são reservados com `FOR UPDATE SKIP LOCKED`, então mais de uma instância pode rodar o worker.
- **Segurança:** `endpoint_url` só aceita http(s) e bloqueia hosts privados/locais (localhost, 10.x, 172.16–31.x, 192.168.x, 169.254.x, `.internal`, IPv6 local); em desenvolvimento, `WEBHOOK_ALLOW_PRIVATE=true` libera. Hostnames não são resolvidos (DNS rebinding não coberto).
- **Horários:** colunas `timestamp` sem fuso; `next_retry` é sempre calculado pelo banco (`NOW()`), nunca pelo app, para não depender do fuso do servidor.
- Não há conectores de API iFood/aiQFome. O aiqfome entra por **arquivo** (abaixo).
- Uma integração com pedidos importados não pode ser excluída (o FK de `sale_integrations` é `RESTRICT`): desative-a.

### Importação de pedidos do aiqfome (arquivo)

- A loja exporta o **"relatório de pedidos"** no painel do aiqfome e importa o CSV em Vendas → "Importar pedidos do aiqfome" (`POST /api/sales/import-aiqfome`, só `admin`/`manager`). Só funciona com uma integração `aiqfome` **ativa** (`active = true`).
- O arquivo tem **uma linha por pedido e não traz os produtos**: o pedido vira uma venda **sem itens**, que **não mexe no estoque** e **não dispara webhooks**. Clientes não são criados (o arquivo só traz o primeiro nome); o nome fica em `sale_integrations.origin_data.customer_name`. Itens e cliente podem ser incluídos depois, à mão (abaixo).
- **Valores:** `subtotal` = Subtotal dos Produtos, `delivery_fee` = Valor de entrega, `total_amount` = **Base de Cálculo** (produtos + entrega: o que a loja vendeu). A taxa de conveniência e o cupom pago pelo aiqfome não são da loja e ficam só em `sale_integrations` (`service_fee`, `platform_discount`), junto com o total pago pelo cliente (`customer_paid`), a comissão (`platform_fee_rate`, `platform_fee`) e o líquido (`net_amount` = base − comissão).
- **Status:** `lido`/`entregue` → venda `delivered` e paga (inclusive dinheiro na entrega); `cancelado` → `cancelled`. Status desconhecido entra como `pending`, com aviso. **Atendimento:** `delivery` → entrega, `balcony` → retirada. **Pagamento:** débito, crédito, Pix e dinheiro são reconhecidos; o resto (Nubank, "Pagamento Online") vira `other`, com o texto original guardado.
- **Pedido cancelado continua sendo uma venda** (`cancelled`, total 0), porque o aiqfome ainda cobra a comissão: o líquido fica **negativo**. O faturamento (`total_amount`) soma só os não cancelados; **comissão e líquido somam todos**, inclusive os cancelados.
- **Reimportar atualiza:** o pedido é identificado pelo número (`UNIQUE (integration_id, external_id)`). Pedido novo é criado; pedido que mudou no arquivo (ex.: foi cancelado depois) tem status e valores atualizados (data, lote e observações não mudam); pedido igual é contado como "sem mudança". O arquivo é a fonte da verdade desses pedidos, **menos dos corrigidos à mão** (abaixo). As rotas comuns `PUT /api/sales/:id` e `cancel` não aceitam esses pedidos (400). Uma venda lançada no FoodiHub com o mesmo número de pedido nunca é sobrescrita pelo arquivo (aparece como `exists_not_imported`). Importações da mesma loja rodam uma de cada vez (lock no banco).
- **Desfazer:** `DELETE /api/sales/import-history/:batchId` remove os pedidos **criados** por aquela importação (e devolve o estoque dos itens incluídos à mão neles); atualizações não são revertidas.

#### Correções à mão de um pedido do aiqfome (só `admin`/`manager`)

- **Corrigir** (`PUT /api/sales/:id/aiqfome`): status (`pending`, `delivered`, `cancelled`), forma de pagamento, atendimento, subtotal, entrega, comissão (R$) e observações. Total = subtotal + entrega; líquido = total − comissão; o percentual é recalculado. O pedido fica marcado (`sale_integrations.edited_at`) e **a correção vence o arquivo**: a reimportação não o altera mais (`reason: "edited_manually"`). Salvar os mesmos valores não marca.
- **Itens** (`PUT /api/sales/:id/items`): a loja inclui à mão os produtos comprados (o relatório não traz). **Os itens baixam o estoque** (vínculo real com o produto), com preço do cadastro (um produto que **já estava** no pedido mantém o nome e o preço gravados antes: mudar o preço no cadastro só vale para o que é incluído depois) e um **desconto em % por item** opcional (`sale_items.discount_percent`, para promoções do aiqfome; `total_price` já vem descontado e a tela sugere o % que bate com o total do aiqfome); o total do pedido continua o do aiqfome (a tela mostra a diferença). A lista substitui a anterior: os itens antigos devolvem o estoque e os novos baixam, numa transação (faltou estoque → nada muda). Pedido cancelado não recebe itens. Incluir itens **não** marca o pedido como corrigido.
- **Estoque segue o pedido:** cancelar (à mão ou pelo arquivo) devolve o estoque dos itens; reabrir à mão baixa de novo (falta de estoque recusa). Um pedido com itens que o **arquivo** reabre (cancelado → entregue) não é alterado (`reason: "reopened_with_items"`): a loja corrige à mão.
- **Cliente** (`PUT /api/sales/:id/customer`): vincula um cliente da loja (`null` desvincula). A tela permite escolher um cliente ou cadastrar um novo a partir do nome do aiqfome.
- As três operações pegam o mesmo lock da importação da integração, então nunca se intercalam com uma importação.
- A opção **"Sincronizar estoque"** da integração (`integrations.config.sync_stock`) fica guardada para uma importação futura com itens; os itens incluídos à mão baixam o estoque sempre.
- A data do arquivo é horário de Brasília e é gravada em UTC (+3 h).

### Testes

- `npm test`: unitários (com mock), não precisam de banco.
- `npm run test:integration`: roda contra o Postgres real (docker `db`, migrations aplicadas; usa `DB_HOST=localhost`). Cobre venda/estoque/cancelamento, compras e transação, criptografia, entrega/retry/limpeza de webhooks e as views. Cada teste cria uma loja temporária e a remove no final.

### Retiradas (pró-labore)

- `/api/withdrawals` (só `admin`/`manager`, tela "Retiradas (pró-labore)" no menu Financeiro): dinheiro que os sócios tiram da loja — distribuição de lucro e despesas pessoais pagas pelo caixa. **Não é compra**: fica fora de `purchases` para o custo dos produtos e o total de compras continuarem certos. O caixa de um período é vendas pagas − compras pagas − retiradas.
- Importação por planilha (`POST /api/withdrawals/import`), com data padrão para linhas sem data e desfazer pelo `batch_id`.

### Recebíveis (aiqfome + maquininha)

- `/api/receivables` (só `admin`/`manager`): o que a loja ainda vai receber. A venda continua pelo **bruto** (Base do aiqfome); comissão e líquido ficam por pedido em `sale_integrations`.
- **Saldo de um pedido do aiqfome** = `net_amount` − (`customer_paid` quando **não** foi pago online; senão 0). `paid_online` nulo conta como online (a loja não recebeu o dinheiro); `customer_paid` nulo conta como 0. Pedido cancelado entra (o líquido é negativo: a comissão é cobrada). Saldo negativo é comissão que a loja deve, descontada do repasse. A fórmula existe num só lugar: `database/queries/receivableQueries.ts`.
- **Repasse semanal:** o aiqfome paga **toda quarta-feira** os pedidos da **semana anterior, de domingo a sábado** (por `sales.sale_date`). Semana de uma venda = data da venda **no horário de Brasília** (os horários ficam em UTC; a consulta subtrai 3 horas) − dia da semana (um domingo); dia do repasse = início da semana + 10 dias. O esperado da semana é a soma dos saldos.
- A loja **registra o repasse que chegou** (`marketplace_payouts`, um por semana): a tela mostra a diferença para o esperado. Status da semana: `open` (não terminou), `pending` (terminou, repasse ainda no prazo), `late` (dia do repasse passou sem registro), `received`.
- **Maquininha:** cada loja define, para débito e crédito, o prazo (D+N, 0–365 dias) e a taxa (0–100%) em `stores` (padrão: débito D+1, crédito D+30, taxa 0). Venda no cartão (`debit_card`/`credit_card`, paga, não cancelada) cai no dia (em Brasília) de `COALESCE(paid_at, sale_date)` + prazo, valendo bruto − taxa. Bruto = `customer_paid` num pedido do aiqfome pago fora do app, senão `total_amount`. Pedido do aiqfome pago online **não** é recebível de cartão (vem no repasse). A configuração atual vale também para vendas passadas (projeção).
- **Venda parcelada no crédito** (`sales.installments`, 1–24, só `credit_card`): vira N recebíveis, a parcela k no dia
  do pagamento + prazo do crédito + 30 × (k − 1), com o bruto dividido pela regra de centavos das compras (sobra na 1ª)
  e a taxa de crédito atual sobre cada parcela. A contagem dos recebíveis de cartão conta parcelas. O lucro não muda
  (a taxa total é a mesma, a menos de arredondamento de centavos por parcela).
- **A receber** (`GET /api/receivables`, padrão hoje até hoje + 45 dias): cartão agrupado por dia e forma; aiqfome uma linha por semana terminada sem repasse registrado, inclusive atrasadas.
- As datas seguem o **calendário de Brasília** (UTC−3, sem horário de verão): as colunas `timestamp` ficam em UTC e as consultas subtraem 3 horas. "Hoje" também é o dia em Brasília.
- Pedido do aiqfome pago presencialmente: o aiqfome desconta do repasse semanal tudo o que o cliente pagou à loja (inclusive a taxa de conveniência), por isso o saldo subtrai `customer_paid` inteiro.

### Lucro do período (Relatórios)

- `GET /api/reports/profit` (só `admin`/`manager`): **lucro estimado** de um período escolhido (padrão: mês atual até hoje; máximo 366 dias), por produto (top 15) e nos 6 meses até o mês do fim do período. Código em `database/queries/reportQueries.ts`.
- Conta vendas **não canceladas** pelo dia de `sales.sale_date` em Brasília (os fragmentos de data e de cartão ficam em `database/queries/salesSql.ts`, os mesmos dos recebíveis).
- **Lucro** = faturamento (`total_amount`) − custo dos itens (`quantity × sale_items.unit_cost`, o custo da ficha técnica guardado na venda) − comissão do aiqfome (`platform_fee`, **inclusive pedidos cancelados**, que o aiqfome cobra) − taxa da maquininha (vendas no cartão pagas, bruto como nos recebíveis × a taxa **atual** da loja).
- **Limites:** é uma estimativa. Item sem ficha técnica e pedido do aiqfome sem itens não têm custo: esse faturamento volta em `revenue_without_cost` e o lucro fica superestimado (a tela avisa). A taxa do cartão é a configuração atual, não a da época. Retiradas **não** entram.
- **Custos fixos** (`/api/fixed-costs`, só `admin`/`manager`, tela "Custos fixos"): gás, aluguel, mão de obra, cada um com um **valor mensal**. O relatório usa os custos fixos **ativos atuais** (como a taxa da maquininha usa a taxa atual) e desconta a parte proporcional aos dias: para cada mês de calendário tocado pelo período, mensal × dias do mês no período / dias do mês (`services/period.ts` `proratedFixedCost`). Mostra o lucro antes (`profit`) e depois (`profit_after_fixed`) dos fixos, no período e em cada mês (o mês de `to` conta só até `to`).

### Histórico de vendas por planilha: formas de pagamento, acréscimos e "Entregue"

- Forma de pagamento desconhecida (ex.: "Aiqfome") ou vazia vira **`other`** (com aviso), nunca "dinheiro".
- "Desconto" **negativo** na planilha é um **acréscimo** (entrega, taxa do cartão): vai para `sales.tax`, e total = subtotal − desconto + acréscimo.
- Status "Entregue" é **a receber** (`payment_status = pending`, venda `delivered`): entregue não quer dizer pago.

### Limitações conhecidas

- Sem histórico de movimentações: só o saldo atual (e `audit_logs` para ações gerais).
- Sem preço médio ponderado nem custo por produto.
- `purchase_items.batch_number`, `manufacturing_date` e `expiry_date` são só informativos; não há alerta nem baixa automática por validade.

---

## 🖼️ Images

Tabela genérica com `type` (shop, product, supplier, banner, category, promotional, others) e `type_id` opcional apontando para o registro dono.

---

## 🖥️ Frontend (`frontend/`, Expo Router: web/desktop primeiro)

- Docker: `localhost:3000` (build estático servido pelo nginx; `app.json` usa `web.output: "single"`, ou seja, SPA, para não haver hidratação de páginas protegidas). Dev: `npm run web` (usa `EXPO_PUBLIC_API_URL`).
- **Layout:** menu lateral no desktop (≥ 900 px) e barra superior com menu no celular. Tabelas viram cartões abaixo de 700 px.
- **Telas prontas (Cadastros base):** Início (totais), Produtos (+ tamanhos), Categorias, Insumos, Fornecedores, Clientes. Listagem paginada, criar/editar em diálogo com validação, excluir com confirmação, erros da API mostrados no diálogo.
- **Estrutura:** `lib/` (tema, cliente de API com token e logout automático em 401, formatação, tipos), `components/ui/` (Button, inputs, Dialog, DataTable, feedback), `components/ResourcePage.tsx` (CRUD genérico dirigido por configuração: cada tela é só colunas + campos), `components/Sidebar.tsx`.
- **Sessão:** token e usuário ficam no `AsyncStorage`; ao recarregar a página o usuário continua logado.
- **Permissões na tela:** Categorias só editáveis pelo administrador do sistema; as lojas veem a lista em modo leitura e escolhem a categoria no formulário de produto (só as ativas aparecem).
- **Vendas (prontas):** `/pdv` (Nova venda: catálogo com busca, carrinho limitado ao estoque, cliente opcional, retirada/entrega/no local, pagamento, desconto, "pagamento já recebido") e `/sales` (lista com filtro de status, detalhes, avançar status, receber, cancelar só admin/manager). Tamanhos de produto ainda não são escolhidos no PDV.
- **Lojas (`/stores`):** só aparece no menu para o administrador do sistema; lista, edita, ativa/desativa e exclui lojas. Não cria: lojas novas nascem em `/register`.
- **Compras (`/purchases`):** lista, nova compra (fornecedor, data DD/MM/AAAA, itens com insumo/quantidade/preço/lote/validade, "já foi pago"), detalhes, marcar como paga e excluir (admin/manager; estorna o estoque). Datas de compra são `DATE` sem fuso.
- **Usuários (`/users`, admin/manager):** lista; só o admin cria (e-mail, senha inicial ≥ 8, papel) e edita (nome, telefone, ativo). Não há exclusão: desativar bloqueia o acesso na hora. **Meu perfil (`/profile`):** dados pessoais e troca da própria senha. **Minha loja (`/store`):** dados de contato; só o admin da loja edita.
- **Integrações (`/integrations`, admin/manager):** CRUD (tipo fixo após criar; chave/segredo nunca exibidos e, ao editar, vazio = manter) e o diálogo "Webhooks" (adicionar, testar, ativar, excluir, últimos eventos com reenvio).
- **Relatórios (`/reports`, admin/manager):** `GET /api/reports/overview` (views `vw_*` + estoque baixo; últimos 30 dias = hoje e os 29 anteriores pelo dia da venda em Brasília, como na tela Lojas) e `GET /api/reports/profit` (lucro estimado do período) alimentam a tela (faturamento, vendas por status, faturamento por dia, mais vendidos, estoque baixo, saúde das integrações) e dois cartões do Início. O PDV pergunta o tamanho quando o produto tem tamanhos ativos.
- Próximas fatias sugeridas: recuperação de senha (exige envio de e-mail, ainda não configurado).

- **Máscaras e validação de campos (reaproveitável):** `frontend/lib/masks.ts` define as máscaras (`phone`, `cnpj`, `cpf`, `cep`, `uf`, `date`, `decimal`, `integer`), cada uma com formatação ao digitar, validação e se vai só com dígitos para a API. Usa-se com `<TextField mask="phone" />` ou `mask: 'phone'` num campo do `ResourcePage` (decimal/integer entram sozinhos). Para criar outra, basta uma entrada em `MASKS`. Telefone, CPF e CEP são guardados **só com dígitos** e mostrados formatados. O **CNPJ aceita letras** (CNPJ alfanumérico): os 12 primeiros caracteres são 0-9/A-Z e os 2 últimos (dígitos verificadores) são números; cada caractere vale o código ASCII menos 48 no cálculo, então CNPJs numéricos continuam válidos. É guardado sem pontuação e em maiúsculas (`12ABC34501DE35`). O backend repete a validação e a normalização (`utils/brazil.ts`: `normalizeBrazilianFields`) em fornecedores, clientes, lojas e usuários; valores inválidos voltam 400. Registros antigos gravados com pontuação continuam legíveis; ao editar e salvar, passam a ficar só com dígitos.

- **Importar clientes por planilha (`POST /api/customers/import`, admin/manager):** o frontend (botão "Importar planilha" em Clientes) lê `.xlsx` ou `.csv` no navegador (`lib/spreadsheet.ts`, `lib/csv.ts`; CSV em UTF-8 ou Windows-1252, separador `;` `,` ou tab), o usuário **mapeia colunas para campos** (`components/ImportDialog.tsx`, com mapeamento automático pelo título) e a API recebe só as linhas já mapeadas (até 5000 por vez; corpo de até 5 MB, lido depois do login). Fluxo em duas chamadas: `dry_run: true` mostra o resultado sem salvar e depois a importação de verdade, numa única transação. Regras (`services/customerImport.ts`): só o nome é obrigatório (aceita "nome completo", separado em nome e sobrenome); telefone aceita +55, zero à esquerda e máscara; CPF/CEP recuperam zeros perdidos pelo Excel; campos opcionais inválidos são **descartados com aviso** em vez de recusar o cliente; já cadastrado (mesmo e-mail, CPF, telefone ou, se a linha não tem nenhum desses, mesmo nome) ou repetido na planilha é **ignorado**. Para reaproveitar em outro recurso: criar a rota/serviço de importação e uma `ImportConfig` (campos com apelidos de título, opções, mensagens).

## 🔒 Isolamento entre lojas e permissões (backend)

- **Lojas:** todas as rotas de `/api/stores` exigem login e só expõem a **própria** loja: `GET /` devolve só a loja do usuário, e `/:id` de outra loja responde **404** (não revela que existe). `PUT` exige o papel `admin` da loja e só altera dados de contato (nome, e-mail, telefone, endereço; nunca CNPJ nem `active`). Desativar, reativar, excluir e listar todas as lojas é só do **administrador do sistema**, em `/api/admin/stores` (`GET /`, `PUT /:id`, `PATCH /:id/activate|deactivate`, `DELETE /:id`; ele não desativa nem exclui a própria loja). Não existe mais listagem geral nem `POST /api/stores` público; lojas novas nascem em `POST /auth/register` (loja + primeiro admin).
- **Categorias (globais):** só o **administrador do sistema** (`users.is_platform_admin = true`) cria, edita e exclui. As lojas apenas **selecionam** o que já existe: todo usuário logado lê a lista, e ao cadastrar/editar um produto o `category_id` precisa existir e estar ativo (`Category not found` / `Category is inactive`; a categoria que o produto já tem pode continuar mesmo se for desativada depois).
- **Administrador do sistema:** é um usuário comum com a flag ligada, independente do papel na loja (`admin`/`manager`/`staff`). A flag **não pode ser alterada pela API** (registro e `PUT /api/users` a ignoram); só por CLI: `npm run platform-admin -- email@exemplo.com` (e `-- email --revoke` para retirar). A checagem (`requirePlatformAdmin`) consulta o banco a cada chamada, então revogar vale na hora, sem esperar o token expirar. O login devolve `user.is_platform_admin`, que a tela usa para mostrar ou esconder o CRUD de categorias.
- **Acesso de suporte ("Entrar na loja"):** o administrador do sistema pode entrar em qualquer loja não excluída (desativada também) e **olhar e alterar** como `admin` dela. `POST /api/admin/stores/:id/enter` devolve um token de **2 h** com o `store_id` da loja alvo, `role: 'admin'` e `acting_as: { home_store_id, store_id, store_name }`; todas as rotas continuam filtrando pelo `store_id` do token, então nada mais muda. Entrar estando em outra loja mantém o `home_store_id` original. `POST /api/admin/stores/exit` devolve um token normal da própria loja (loja e papel lidos do banco, sem pedir senha). Com token de acesso, `authenticateToken` confere no banco (cache de 15 s) que o usuário **ainda é admin da plataforma** e que a loja alvo **não foi excluída**; senão 401. Revogar a flag pela CLI corta o acesso em até 15 s. Dentro de outra loja, "não desativar/excluir a própria loja" continua valendo para a loja de origem. Usuário comum continua sem como gerar token de outra loja, e id de outra loja continua 404.
- **Registro do acesso de suporte (`audit_logs`, só interno, a loja não é avisada):** entrar grava `LOGIN` e sair grava `LOGOUT`, com `entity_type 'support_access'`, a loja alvo, o `user_id` do admin, IP e user agent. Cada escrita (`POST`/`PUT`/`PATCH`/`DELETE`) que termina com 2xx usando token de acesso grava `CREATE`/`UPDATE`/`DELETE` com `entity_type` tirado do caminho (ex.: `sales`), `entity_id` quando o caminho tem um id e `description` = "método + caminho" (sem query string). **O corpo da requisição nunca é gravado** (pode ter dados pessoais de clientes), e uma falha ao gravar o registro nunca derruba a requisição (`middleware/audit.ts`). O admin da plataforma consulta esse histórico em `GET /api/admin/audit-logs` (tela Plataforma → Histórico de acessos), com filtro por loja e busca.
- **Números por loja na lista do admin:** `GET /api/admin/stores` traz em cada loja `stats: { revenue_30d, sales_30d, last_sale_at, users_count }`: faturamento (soma de `total_amount`) e número de vendas dos últimos 30 dias pelo `sale_date`, sem canceladas; data da última venda não cancelada; usuários não excluídos. Uma única query agregada para a página.
- Guardas cobertas por testes: `middleware/__tests__/auth.test.ts` (`authorizeRole`, `requireOwnStore`) e `routes/__tests__/access.routes.test.ts` (a corrente de middlewares de cada rota).
- **Cadastro da loja (`POST /auth/register`):** público, mas só cria uma loja nova + o seu primeiro `admin`. Exige **CNPJ válido** (numérico ou alfanumérico, com dígitos verificadores; guardado sem pontuação, então `11.222.333/0001-81` e `11222333000181` são o mesmo), e-mails válidos e senha de no mínimo 8 caracteres. Falhou no meio (ex.: senha fraca)? A loja é desfeita e o CNPJ pode ser usado de novo. O e-mail de acesso é conferido antes de criar qualquer coisa.
- **Usuários (`/api/users`):** tudo exige login e fica restrito à própria loja (id de outra loja = 404). `POST` (criar) e `PATCH /:id/deactivate`: só `admin` (e nunca a si mesmo); `GET /` (listar): `admin`/`manager`; `GET /:id`: `staff` só vê a si mesmo; `PUT /:id`: cada um edita o próprio perfil (nome/telefone), `admin` edita qualquer um da loja e é o único que muda `active`; troca de senha **só da própria conta**. `role` precisa ser `admin`/`manager`/`staff`; `store_id` e `is_platform_admin` vêm sempre do servidor, nunca do corpo.
- **Contas desativadas:** o token vale 24 h, mas a conta é conferida no banco (cache de 15 s, zerado ao desativar usuário ou loja): usuário desativado, loja desativada/apagada ou usuário inexistente recebem 401 na hora.
- **Atualizações (`PUT`) só aceitam os campos documentados** em produtos, tamanhos, clientes, fornecedores, insumos, categorias e imagens (`utils/pick.ts`); campos como `store_id` enviados no corpo são ignorados.
- **Login:** mesma resposta para e-mail inexistente e senha errada (e custo de tempo igual); "conta desativada" só aparece para quem acertou a senha. Limite de tentativas: 10 por IP+e-mail e 100 por IP a cada 15 min; cadastro: 10 por hora por IP (HTTP 429). O limite é por processo e usa `req.ip`: atrás de proxy defina `TRUST_PROXY` (ex.: `1`).
- **Produção:** o backend se recusa a subir sem `JWT_SECRET` (e sem `INTEGRATION_ENCRYPTION_KEY` ao gravar segredos).
- **Telas:** `/login` (sem credenciais de teste) e `/register` (cadastro por CNPJ com máscara e validação; após criar, já entra como administrador da nova loja).
- **Ainda não coberto:** o limitador é em memória; recuperação de senha e confirmação de e-mail não existem; um `admin` pode ser o único admin da loja e ficar sem acesso (não há "último admin").

## 💡 Notas Importantes

- **Multi-tenant:** sempre filtrar por `store_id`.
- **Soft delete:** usar `active` em vez de DELETE quando possível.
- **Numeric no Postgres:** `NUMERIC` volta como string no driver; converter com `Number()` nos services.
- **Migrations:** `src/database/migrations/` (SQL puro, idempotentes).

---

## 🚀 Próximos Passos

1. aiqfome: debitar estoque a partir de um arquivo com os itens dos pedidos (o relatório de pedidos não tem itens) e relatório de comissões por mês. Conector de API iFood/aiQFome só com app publicado e credenciais de cada plataforma.
2. Rotação da `INTEGRATION_ENCRYPTION_KEY` (hoje só uma chave).
