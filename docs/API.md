# FoodiHub API Reference

Documentação completa dos endpoints REST da API Backend.

## 🔐 Autenticação

Todos os endpoints protegidos usam **JWT Bearer Token**.

### Headers Padrão

```http
Authorization: Bearer <token>
Content-Type: application/json
```

### Login

```http
POST /auth/login
Content-Type: application/json

{
  "email": "admin@foodihub.local",
  "password": "123456"
}
```

**Response (200)**:
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "user": {
    "id": "uuid",
    "email": "admin@foodihub.local",
    "first_name": "Admin",
    "last_name": "User",
    "role": "ADMIN"
  }
}
```

### Register

```http
POST /auth/register
Content-Type: application/json

{
  "email": "novo@example.com",
  "password": "senha123",
  "first_name": "João",
  "last_name": "Silva"
}
```

**Response (201)**:
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "user": {
    "id": "uuid",
    "email": "novo@example.com",
    "first_name": "João",
    "last_name": "Silva",
    "role": "STAFF"
  }
}
```

---

## 🏪 Stores Endpoints

> **Atualização de segurança:** todas as rotas de `/api/stores` exigem login e só enxergam a **própria** loja (`GET /api/stores` devolve apenas ela; `/:id` de outra loja responde 404). `PUT`, `PATCH /:id/deactivate` e `DELETE` exigem papel `admin`. `POST /api/stores` não existe mais: use `POST /auth/register`. Os exemplos abaixo de listagem geral e criação estão desatualizados.

### Listar Stores

```http
GET /api/stores?page=1&limit=10
Authorization: Bearer <token>
```

**Response (200)**:
```json
{
  "data": [
    {
      "id": "uuid",
      "name": "Mercado Central",
      "email": "contato@mercadocentral.com",
      "phone": "11999999999",
      "document": "12345678000195",
      "address": "Rua A, 123",
      "city": "São Paulo",
      "state": "SP",
      "zip_code": "01000000",
      "country": "Brasil",
      "active": true,
      "created_at": "2026-09-01T10:00:00Z",
      "updated_at": "2026-09-01T10:00:00Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 10,
    "total": 50,
    "total_pages": 5
  }
}
```

### Obter Store Específica

```http
GET /api/stores/:id
Authorization: Bearer <token>
```

**Response (200)**: Store object

**Response (404)**:
```json
{
  "success": false,
  "error": "Store not found"
}
```

### Criar Store

**Requer**: `ADMIN` role

```http
POST /api/stores
Authorization: Bearer <token>
Content-Type: application/json

{
  "name": "Nova Loja",
  "email": "nova@loja.com",
  "phone": "11988888888",
  "document": "12345678000196",
  "address": "Rua B, 456",
  "city": "Rio de Janeiro",
  "state": "RJ",
  "zip_code": "20000000",
  "country": "Brasil"
}
```

**Response (201)**: Store object

### Atualizar Store

**Requer**: `ADMIN` role

```http
PUT /api/stores/:id
Authorization: Bearer <token>
Content-Type: application/json

{
  "name": "Loja Atualizada",
  "phone": "11987654321",
  "active": true
}
```

**Response (200)**: Store object atualizado

O admin da loja altera só os dados de contato e as **configurações da maquininha** (o CNPJ e `active` são ignorados):
`card_debit_days` e `card_credit_days` (prazo D+N, número inteiro de 0 a 365; padrão 1 e 30) e
`card_debit_fee_percent` e `card_credit_fee_percent` (taxa em %, de 0 a 100; padrão 0). O `GET` devolve os quatro
como números. Valor fora da faixa → 400 (`card_debit_days must be a whole number from 0 to 365`,
`card_debit_fee_percent must be a number from 0 to 100`, idem para crédito).

### Deletar Store

**Requer**: `ADMIN` role

```http
DELETE /api/stores/:id
Authorization: Bearer <token>
```

**Response (204)**: No content

---

## 👥 Users Endpoints

### Listar Usuários

**Requer**: `MANAGER` ou `ADMIN` role

```http
GET /api/users?page=1&limit=10
Authorization: Bearer <token>
```

**Response (200)**:
```json
{
  "data": [
    {
      "id": "uuid",
      "email": "user@example.com",
      "first_name": "João",
      "last_name": "Silva",
      "phone": "11999999999",
      "role": "STAFF",
      "active": true,
      "created_at": "2026-09-01T10:00:00Z",
      "updated_at": "2026-09-01T10:00:00Z"
    }
  ],
  "pagination": { ... }
}
```

### Obter Usuário

```http
GET /api/users/:id
Authorization: Bearer <token>
```

### Criar Usuário

**Requer**: `MANAGER` ou `ADMIN` role

```http
POST /api/users
Authorization: Bearer <token>
Content-Type: application/json

{
  "email": "novo@example.com",
  "password": "senha123",
  "first_name": "Maria",
  "last_name": "Santos",
  "phone": "11987654321",
  "role": "STAFF"
}
```

**Roles disponíveis**: `ADMIN`, `MANAGER`, `STAFF`

### Atualizar Usuário

```http
PUT /api/users/:id
Authorization: Bearer <token>
Content-Type: application/json

{
  "first_name": "Maria Atualizada",
  "phone": "11988888888"
}
```

### Trocar Senha

```http
POST /api/users/:id/change-password
Authorization: Bearer <token>
Content-Type: application/json

{
  "current_password": "senha_antiga",
  "new_password": "senha_nova"
}
```

**Response (200)**:
```json
{
  "success": true,
  "message": "Password changed successfully"
}
```

### Deactivar Usuário

```http
DELETE /api/users/:id
Authorization: Bearer <token>
```

---

## 🛟 Admin da plataforma: lojas e acesso de suporte

Tudo em `/api/admin/stores` exige login **e** `users.is_platform_admin` (conferido no banco; senão **403**).

### Listar lojas com números

`GET /api/admin/stores?page=&limit=&search=`: cada item é a loja mais

```json
"stats": { "revenue_30d": 1250.5, "sales_30d": 42, "last_sale_at": "2026-12-21T15:03:00.000Z", "users_count": 3 }
```

Faturamento e vendas: últimos 30 dias pelo `sale_date`, sem canceladas. `last_sale_at`: última venda não cancelada, ou `null`.

### Entrar numa loja

```http
POST /api/admin/stores/:id/enter
Authorization: Bearer <token>
```

Resposta no mesmo formato do login: `{ success, data: { access_token, user } }`, com `user.role = "admin"` e
`user.acting_as = { home_store_id, store_id, store_name }`. O token vale **2 h**, com payload
`{ id, email, store_id: <loja alvo>, role: "admin", acting_as }`. Entrar estando já em outra loja mantém o `home_store_id` original.
Erros: **404** `Store not found` (inexistente, excluída ou id inválido). Loja desativada pode ser aberta.

### Voltar para a própria loja

```http
POST /api/admin/stores/exit
Authorization: Bearer <token de acesso>
```

Mesmo formato do login, sem `acting_as`: token normal (24 h) da loja do próprio usuário, com loja e papel lidos do banco.
Erro: **400** `Not inside another store` quando o token não tem `acting_as`.

Com token de acesso, qualquer rota responde **401** se o usuário deixou de ser admin da plataforma ou a loja alvo foi excluída
(conferido com cache de 15 s). Entrada, saída e cada escrita 2xx ficam em `audit_logs` (sem o corpo da requisição).

### Histórico de acessos

```http
GET /api/admin/audit-logs?page=1&limit=10&search=&store_id=
Authorization: Bearer <token>
```

Só admin da plataforma. Lista `audit_logs` do mais novo para o mais antigo. `store_id` filtra uma loja (id inválido = lista
vazia); `search` procura no nome da loja, no nome e e-mail da pessoa, na descrição e no tipo. Cada item:
`{ id, created_at, action, entity_type, entity_id, description, ip_address, store_id, store_name, user_name, user_email }`.

---

## 🛵 Importação de pedidos do aiqfome

### Importar o relatório de pedidos

```http
POST /api/sales/import-aiqfome
Authorization: Bearer <token>          (admin ou manager)
Content-Type: application/json         (até 5 MB, até 5000 linhas)

{
  "dry_run": true,
  "rows": [
    {
      "row": 2,
      "order_number": "144052899", "date": "02/12/2026 13:25", "status": "lido",
      "service_type": "delivery", "payment_method": "Pix", "online_payment": "Sim", "customer": "Raíssa",
      "subtotal": "21,00", "delivery_fee": "6,00", "service_fee": "1,00", "platform_discount": "0,00",
      "customer_paid": "28,00", "fee_base": "27,00", "platform_fee_rate": "14,99", "platform_fee": "4,05", "net_amount": "22,95"
    }
  ]
}
```

Cada linha é uma linha do CSV do aiqfome, com as colunas mapeadas para: `order_number` (Pedido), `date` (Data), `city`, `store_label` (Loja), `customer` (Usuário), `channel`, `service_type` (Atendimento), `platform_origin` (Origem), `online_payment` (É pagamento online?), `payment_method`, `status`, `status_updated_at`, `out_for_delivery_at`, `delivered_at`, `member` (É membro d+?), `coupon_code`, `subtotal`, `delivery_fee`, `service_fee` (Taxa de conveniência), `platform_discount` (Valor do Cupom (Aiqfome)), `customer_paid`, `fee_base` (Base de Cálculo), `platform_fee_rate`, `platform_fee`, `net_amount`. Obrigatórios: número, data, status, subtotal, entrega, base, comissão (R$) e líquido.

Precisa de uma integração `aiqfome` ativa (senão **404** `Active aiqfome integration not found`). `dry_run: true` só confere (200); a importação real responde 201:

```json
{
  "success": true,
  "data": {
    "dry_run": false, "total": 254, "created": 250, "updated": 1, "unchanged": 3, "duplicates": 3,
    "errors": 0, "with_warnings": 1, "batch_id": "uuid", "records": 250,
    "problems": [{ "row": 40, "status": "warning", "warnings": ["status_changed:lido->cancelado"] }],
    "problems_truncated": false,
    "summary": { "orders": 254, "cancelled": 2, "from": "...", "to": "...", "gross": 0, "customer_paid": 0, "platform_fee": 0, "net": 0 }
  }
}
```

- Pedido novo é criado; pedido já importado que mudou é **atualizado**; pedido igual conta em `unchanged` (e em `duplicates`, com `reason: "unchanged"`). Pedido repetido no mesmo arquivo: `reason: "repeated_in_file"`. Número que já pertence a uma venda lançada no FoodiHub (não importada): `reason: "exists_not_imported"`, a venda não é tocada. Pedido desfeito durante a importação: `reason: "removed_meanwhile"`.
- Pedidos importados do arquivo não aceitam `PUT /api/sales/:id` nem `POST /api/sales/:id/cancel` (400): são alterados pelas rotas de correção abaixo. Pedido corrigido à mão: `reason: "edited_manually"` (não é alterado). Pedido com itens que o arquivo reabre: `reason: "reopened_with_items"` (não é alterado). Aviso `stock_returned`: o arquivo cancelou um pedido com itens e o estoque deles volta.
- `POST /api/sales` com `integration.external_id` já usado na mesma integração responde 400 `external_id already used for this integration`.
- Erros por linha: `order_number_missing`, `order_number_invalid`, `date_missing`, `date_invalid`, `status_missing`, `amount_missing`, `amount_invalid`, `amount_negative`, `amount_too_large`.
- Avisos: `status_unknown`, `service_type_unknown`, `payment_method_missing`, `date_without_time`, `base_mismatch`, `net_mismatch`, `paid_mismatch`, `amount_invalid` (valor opcional ignorado), `several_stores`, `truncated`, `status_changed:<antes>-><depois>`.
- Não cria itens, não mexe no estoque, não cria clientes e não dispara webhooks. Regras completas em `docs/FOODIHUB_CONTEXT.md`.

### Corrigir um pedido do aiqfome, incluir itens e cliente

Só para pedidos importados do arquivo (outros respondem 400 `Only orders imported from the aiqfome file can be changed here`). Todas `admin`/`manager` e respondem `200` com a venda atualizada.

```http
PUT /api/sales/:id/aiqfome
{ "status": "cancelled", "payment_method": "pix", "delivery_type": "delivery", "subtotal": 25, "delivery_fee": 6, "platform_fee": 5, "notes": "..." }
```

Campos omitidos mantêm o valor. `status`: `pending`, `delivered` ou `cancelled`; `delivery_type`: `delivery` ou `takeout`; valores de 0 a 1.000.000. Recalcula total (subtotal + entrega), líquido (total − comissão) e o percentual, e marca `integration.edited_at`: a reimportação não altera mais o pedido. Cancelar devolve o estoque dos itens; reabrir baixa de novo (`Insufficient stock for product "X"`).

```http
PUT /api/sales/:id/items
{ "items": [{ "product_id": "uuid", "quantity": 2, "discount_percent": 10 }] }
```

Substitui os itens (lista vazia remove todos). Um produto (e tamanho) que já estava no pedido mantém o nome e o `unit_price` gravados antes, mesmo que o cadastro tenha mudado ou o produto tenha sido desativado. Só os produtos novos no pedido usam o preço atual do cadastro, pelo tipo de preço (abaixo: atacado pela quantidade somada no pedido; preço combinado pelo `unit_price` enviado no item ou, sem ele, o preço sugerido do cadastro), menos o `discount_percent` opcional de cada item (0 a 100, promoção do aiqfome): `total_price` = preço × quantidade − desconto. O total do pedido não muda. Os itens antigos devolvem o estoque e os novos baixam, tudo ou nada. Pedido cancelado: 400 `Cancelled sales cannot be changed`. No máximo 100 itens.

```http
PUT /api/sales/:id/customer
{ "customer_id": "uuid" }      // null desvincula
```

Cliente de outra loja: 404 `Customer not found`.

### Desfazer uma importação

```http
DELETE /api/sales/import-history/:batchId
Authorization: Bearer <token>          (admin ou manager)
```

Remove os pedidos **criados** pelo lote (`batch_id`) e devolve o estoque dos itens incluídos à mão neles. Pedidos atualizados por ele não voltam ao estado anterior.

---

## 🔎 Busca nas listas de vendas e clientes

### `GET /api/customers?search=`

Além de `page` e `limit`, aceita `search`. Cada palavra precisa aparecer no nome, no sobrenome ou no e-mail, sem diferença de acentos ou de maiúsculas ("jose conceicao" encontra "José da Conceição"). Se a busca tiver 3 dígitos ou mais, também compara com o telefone. Com busca, a ordem é alfabética; sem busca, os mais recentes vêm primeiro.

### `GET /api/sales?search=&customer_id=`

- `search`: cada palavra precisa aparecer no número da venda, no nome do cliente vinculado, no nome do cliente no aiqfome ou no número do pedido aiqfome. Combina com `status`.
- `customer_id`: só os pedidos desse cliente. Um id inválido dá 400, e o cliente de outra loja dá 404 `Customer not found`. Nesse caso a resposta traz também `summary`:

```json
"summary": { "orders": 12, "cancelled": 1, "total_spent": 480.5, "pending_amount": 40, "average_ticket": 40.04,
             "first_order_at": "2025-03-02T15:00:00.000Z", "last_order_at": "2026-11-28T18:30:00.000Z",
             "channels": [{ "channel": "aiqfome", "orders": 8, "total": 320 }, { "channel": "store", "orders": 4, "total": 160.5 }],
             "payment_methods": [{ "method": "pix", "orders": 7 }, { "method": "cash", "orders": 5 }],
             "top_products": [{ "product_id": "…", "name": "Cookie tradicional", "quantity": 14, "orders": 6 }] }
```

`orders`, `total_spent`, `average_ticket` e as datas não contam os cancelados. `pending_amount` soma os pedidos não cancelados com pagamento pendente. Hábitos de compra, também sem os cancelados: `channels` (`store` = balcão/PDV, ou a origem da integração, como `aiqfome`), `payment_methods` (do mais usado ao menos usado) e `top_products` (até 5 produtos por quantidade; só pedidos com itens, então pedidos do aiqfome importados sem produtos não entram).

Cada venda da lista traz `customer_name`, o nome do cliente vinculado, ou `null` se ele foi removido. A ordem é `sale_date` decrescente, com o id como desempate, para a rolagem infinita não repetir nem pular vendas.

## 🧾 Ficha técnica e custo do produto

Opcional: o produto pode ter a lista de insumos que leva, para calcular o custo. Exige login, como editar o produto.

```http
GET /api/products/:id/recipe
PUT /api/products/:id/recipe   { "items": [{ "supply_id": "uuid", "quantity": 0.08 }], "markup_percent": 100 }
```

- `quantity` (> 0) está **na unidade do insumo**, a mesma em que ele é comprado (0,08 para 80 g de um insumo em kg).
- O custo de cada insumo é o `unit_price` da **última compra** dele (maior `purchase_date`, depois a última lançada). Insumo nunca comprado tem `unit_cost: null`.
- Resposta: `items` (insumo, unidade, quantidade, `unit_cost`, `total_cost`), `cost` (soma; `null` se algum insumo não tem custo), `markup_percent` e `size_costs`: `[{ "size_id", "name", "recipe_factor": 1.5, "cost": 2.25 }]`, o custo de cada tamanho **ativo** (custo × fator, 4 casas; `null` se `cost` for `null`; lista vazia sem tamanhos), em ordem de fator.
- `PUT` substitui a ficha inteira; lista vazia remove. Cada insumo uma vez (`A supply appears twice in the recipe`), da própria loja (`Supply not found`), até 100. `markup_percent` (≥ 0 ou `null`) é o lucro desejado sobre o custo: a tela sugere preço = custo × (1 + % / 100). O preço do produto só muda pelo `PUT /api/products/:id`.
- `GET /api/products` e `/:id` trazem `has_recipe`, `cost` e `markup_percent`. `GET /api/supplies` traz `last_cost`.
- Cada item de venda guarda `unit_cost`, o custo de uma unidade **no momento da venda** (snapshot): uma compra nova a outro preço não muda vendas antigas. É `null` se o produto não tinha ficha completa. Num tamanho, é o custo × `recipe_factor` do tamanho (também nos itens novos de `PUT /api/sales/:id/items`).
- A venda **não** baixa os insumos: eles baixam na produção (abaixo).

### Fator da receita por tamanho

`POST /api/products/:productId/sizes` e `PUT /api/products/:productId/sizes/:sizeId` aceitam `recipe_factor` (número > 0, até 100, até 3 casas; padrão 1): o tamanho usa a ficha do produto × o fator (P = 0,5, M = 1, G = 1,5). Erro 400: `recipe_factor must be a number greater than 0 and at most 100`. Os tamanhos voltam com `recipe_factor` (número).

### Registrar produção

```http
POST /api/products/:id/production   { "quantity": 30, "product_size_id": "uuid (opcional)" }
```

Qualquer papel (staff também produz). Numa transação: soma `quantity` em `products.amount` e, **se o produto tem ficha técnica**, desconta de cada insumo `quantidade da ficha × fator do tamanho × quantity` (4 casas), com **piso 0**: a produção nunca é barrada (insumo inativo também baixa). Sem ficha, só o produto muda.

- Erros: 400 `quantity must be a positive integer` (inteiro de 1 a 100000); 404 `Product not found`; 404 `Product size not found` (tamanho de outro produto ou loja).
- Resposta (`data`):

```json
{ "product": { "...": "ProductResponse, com o estoque novo" }, "has_recipe": true,
  "supplies": [ { "supply_id": "uuid", "supply_name": "Ovo", "unit_measure": "un", "used": 6, "amount": 0, "ran_out": true } ] }
```

`amount` é o saldo depois; `ran_out` = o saldo antes era menor que `used` (zerou). Sem ficha: `has_recipe: false, supplies: []`. A edição normal do produto (`amount` no `PUT`) continua sendo só correção, sem mexer nos insumos.
- Insumo que está numa ficha ou foi comprado não pode ser excluído (400 `Supply is used in purchases or product recipes; deactivate it instead`).

## 🏷️ Tipo de preço do produto (combinado e atacado)

Cada produto tem `price_mode` (aceito em `POST` e `PUT /api/products`; outro valor → 400 `price_mode must be fixed, open or tiered`):

- `fixed` (padrão): o preço da venda é `price`.
- `open` ("Preço combinado"): o preço é combinado na hora da venda. O item de `POST /api/sales` **precisa** trazer `unit_price` (> 0, até 2 casas): sem ele → 400 `Price is required for "<nome>"`; inválido → 400 `unit_price must be a number greater than 0`. `price` é só a sugestão que o PDV preenche (pode ser 0). É a **única exceção** à regra "o preço vem do produto, nunca do cliente".
- `tiered` ("Por quantidade / atacado"): `price` é o preço de 1 unidade; as faixas dizem "a partir de N unidades, R$ X cada". Vale a faixa com o maior `min_quantity` ≤ quantidade; sem nenhuma, `price`. A quantidade é a **soma de todas as linhas do produto na venda** (todos os tamanhos): 6 de chocolate + 4 de baunilha = 10, e todas as linhas pegam o preço da faixa.
- Em `fixed` e `tiered` um `unit_price` enviado no item é ignorado.

```http
GET /api/products/:id/price-tiers
PUT /api/products/:id/price-tiers   { "tiers": [{ "min_quantity": 10, "unit_price": 9 }] }
```

- Resposta: `[{ "min_quantity": 10, "unit_price": 9 }]`, em ordem de `min_quantity`. Exige login, como a ficha técnica.
- `PUT` substitui todas as faixas numa transação (lista vazia remove). Erros 400: `tiers must be a list`, `At most 10 tiers`, `min_quantity must be a whole number of at least 2`, `unit_price must be a number of at least 0` (até 2 casas), `Repeated min_quantity`. Produto de outra loja → 404 `Product not found`.
- As faixas podem ser salvas em qualquer modo; só são usadas quando o modo é `tiered`.
- `GET /api/products` e `/:id` (e as respostas de criar e editar) trazem `price_mode` e `price_tiers`.
- Exemplo: `price: 10` e a faixa `{ min_quantity: 10, unit_price: 9 }` → de 1 a 9 unidades R$ 10,00 cada; 10 ou mais, R$ 9,00 cada.
- A importação de produtos por planilha cria sempre `fixed`.

## 💸 Retiradas (pró-labore)

Dinheiro que os sócios tiram da loja (distribuição de lucro, despesas pessoais pagas pelo caixa), separado das compras. Todas as rotas exigem `admin` ou `manager`.

```http
GET    /api/withdrawals?page=1&limit=10&from=01/04/2026&to=30/04/2026   # lista + total_amount do período
POST   /api/withdrawals        { "withdrawn_on": "14/04/2026", "description": "Distribuição de lucro", "category": "Empresa", "amount": 330, "notes": "..." }
GET    /api/withdrawals/:id
PUT    /api/withdrawals/:id    (campos parciais)
DELETE /api/withdrawals/:id
POST   /api/withdrawals/import { "rows": [{ "date", "description", "category", "amount", "notes" }], "dry_run": true, "default_date": "01/04/2026" }
DELETE /api/withdrawals/import/:batchId
```

- `withdrawn_on` aceita `DD/MM/AAAA` ou `YYYY-MM-DD` e volta como `YYYY-MM-DD`; `amount` > 0; `description` obrigatória (na importação, a categoria serve de descrição se faltar).
- A lista responde também `total_amount`, a soma do período filtrado (`from`/`to`).
- Importação: linha sem data usa `default_date` (aviso `date_default`). Erros: `date_missing`, `date_invalid`, `description_missing`, `amount_missing`, `amount_invalid`, `amount_not_positive`, `amount_too_large`. Devolve `batch_id` para desfazer.

## 🔥 Custos fixos

Valor **mensal** de gás, aluguel, mão de obra etc., que o relatório de Lucro desconta. Todas as rotas exigem `admin` ou `manager`.

```http
GET    /api/fixed-costs?page=1&limit=10&search=gas
POST   /api/fixed-costs        { "name": "Aluguel", "monthly_amount": 2000, "active": true }
PUT    /api/fixed-costs/:id    (campos parciais: name, monthly_amount, active)
DELETE /api/fixed-costs/:id    (apaga de verdade)
```

- Item: `{ "id", "name", "monthly_amount": 2000, "active": true, "created_at", "updated_at" }`.
- A lista vem em ordem `active` (ativos primeiro), nome, id, e traz também `summary: { "monthly_total": 2180 }` (soma de **todos** os ativos da loja, independente da busca e da página) junto de `data` e `pagination`.
- Erros 400: `name is required`, `name must have at most 100 characters`, `monthly_amount must be a number of at least 0 with up to 2 decimals`, `active must be true or false`. Outra loja → 404 `Fixed cost not found`.

## 💰 Recebíveis (aiqfome + maquininha)

Dinheiro que a loja ainda vai receber: o repasse semanal do aiqfome e as vendas no cartão. Todas as rotas exigem
`admin` ou `manager`. Datas voltam como `YYYY-MM-DD`; as enviadas aceitam `DD/MM/AAAA` ou `YYYY-MM-DD`.

```http
GET    /api/receivables/aiqfome-weeks?from=&to=     # semanas do aiqfome (padrão: as 8 semanas até a atual)
POST   /api/receivables/aiqfome-payouts             { "week_start": "2026-12-13", "paid_on": "23/12/2026", "amount": 975.00, "notes": "..." }
PUT    /api/receivables/aiqfome-payouts/:id         { "paid_on", "amount", "notes" }   (a semana não muda)
DELETE /api/receivables/aiqfome-payouts/:id
GET    /api/receivables?from=&to=                   # a receber por dia (padrão: hoje até hoje + 45 dias)
```

**Semanas do aiqfome** (`data`, da mais nova para a mais antiga; `from`/`to` filtram o domingo de início):

```json
[{
  "week_start": "2026-12-13", "week_end": "2026-12-19", "payout_date": "2026-12-23",
  "orders": 40, "cancelled": 1,
  "gross": 1500.00, "commission": 220.50, "received_direct": 300.00, "expected": 979.50,
  "payout": { "id": "uuid", "paid_on": "2026-12-23", "amount": 975.00, "notes": null },
  "difference": -4.50,
  "status": "received"
}]
```

- `gross` = soma do total dos pedidos não cancelados; `commission` = soma da comissão de todos (inclusive cancelados);
  `received_direct` = o que o cliente pagou direto à loja (pedidos não pagos online e não cancelados);
  `expected` = soma do saldo de cada pedido (regra em `FOODIHUB_CONTEXT.md`).
- `payout` é `null` sem repasse registrado; `difference` = `payout.amount − expected` (ou `null`).
- `status`: `open` (semana não terminou), `pending` (terminou e o dia do repasse é hoje ou depois), `late` (o dia do
  repasse já passou) ou `received` (repasse registrado).

**Repasse** (`POST` → 201): devolve `{ id, week_start, paid_on, amount, notes }`. `week_start` precisa ser domingo
(400 `week_start must be a Sunday`); a mesma semana duas vezes → 400 `A payout is already registered for this week`;
`amount` é um número (pode ser negativo). Id de outra loja ou inválido → 404 `Payout not found`.

**A receber** (`GET /api/receivables`):

```json
{
  "from": "2026-12-19", "to": "2027-02-02",
  "entries": [
    { "date": "2026-12-21", "source": "credit_card", "count": 3, "gross": 120.00, "fee": 3.60, "net": 116.40 },
    { "date": "2026-12-23", "source": "aiqfome", "week_start": "2026-12-13", "count": 40,
      "gross": 979.50, "fee": 0, "net": 979.50, "late": false }
  ],
  "totals": { "aiqfome": 979.50, "debit_card": 0, "credit_card": 116.40, "total": 1095.90 }
}
```

- Ordenado por data e depois por origem. Cartão: uma linha por (dia, forma), `count` = parcelas (uma venda em 1x ou no
  débito conta 1), com data entre `from` e `to`. Venda no crédito em N vezes vira N recebíveis: parcela k no dia do
  pagamento + prazo do crédito + 30 × (k − 1), com o bruto dividido pela regra de centavos das parcelas (sobra na 1ª).
- aiqfome: uma linha por semana já terminada **sem repasse registrado** cujo dia do repasse é até `to`, inclusive as
  atrasadas (antes de `from`), com `late: true` quando o dia já passou. `gross` = `net` = esperado, `fee` 0; semana com
  esperado ≤ 0 também aparece (mostra o que a loja deve).

---

## 🧾 Compras parceladas e contas a pagar

Toda compra tem 1 ou mais **parcelas** (`purchase_installments`). `payment_status`, `paid_amount` e `payment_date` da
compra **seguem as parcelas**: todas pagas → `paid` (`paid_amount` = soma, `payment_date` = maior `paid_at`); algumas →
`partial`; nenhuma → `pending`.

```http
POST  /api/purchases                                   { ..., "installments": { "count": 12, "first_due_date": "2027-01-10", "total_amount": 1200.00 }, "payment_status": "paid" }
GET   /api/purchases/:id                               # + "installments": [{ "id", "number", "due_date", "amount", "paid_at" }] por number
GET   /api/purchases                                   # cada compra + "installments_count", "paid_installments"
PUT   /api/purchases/:id                               { "payment_status": "paid", "payment_date": "2026-12-23" }  |  { "payment_status": "pending" }
PATCH /api/purchases/:purchaseId/installments/:id      { "paid": true, "paid_at": "2026-12-23" }  |  { "paid": false }
GET   /api/payables?month=YYYY-MM                      # admin/manager; ou ?overdue=true
```

- **`installments` no POST** (opcional): `count` inteiro 1–24; `first_due_date` (`DD/MM/AAAA` ou `YYYY-MM-DD`, padrão
  `purchase_date`); `total_amount` ≥ 0 com até 2 casas (padrão: total dos itens; pode ser maior, ex. juros). Sem ele:
  1 parcela = total dos itens, vencendo em `purchase_date`. Divisão: `floor(total em centavos / n)` em cada, a sobra na
  **1ª**; vencimentos mês a mês a partir de `first_due_date`, no mesmo dia ou no último dia do mês (31/01 → 28/02 → 31/03).
  `payment_status: "paid"` no POST cria todas as parcelas pagas na data da compra. Tudo numa transação com itens e estoque.
- **PUT**: `payment_status` só aceita `paid` (paga as parcelas em aberto em `payment_date`, padrão hoje em Brasília; as
  já pagas mantêm a data) ou `pending` (reabre todas); outro valor → 400. `paid_amount` enviado é ignorado.
- **PATCH** de uma parcela (qualquer papel, como marcar a compra paga): `paid_at` padrão hoje em Brasília. Parcela de
  outra loja ou inexistente → 404 `Installment not found`. Devolve a parcela `{ id, number, due_date, amount, paid_at }`.
- A importação do histórico de compras cria 1 parcela por compra (paga quando a compra está paga).

**Contas a pagar** (`GET /api/payables`):

```json
{
  "month": "2026-12", "overdue": false,
  "summary": {
    "overdue": { "total": 50.00, "count": 1 },
    "months": [{ "month": "2026-12", "total": 183.42, "open": 100.00, "paid": 83.42, "count": 2 }]
  },
  "items": [{
    "id": "uuid", "purchase_id": "uuid", "purchase_label": "C-12", "supplier_name": "Distribuidora",
    "number": 3, "count": 12, "due_date": "2026-12-10", "amount": 100.00, "paid_at": null, "status": "overdue"
  }]
}
```

- `summary.overdue`: parcelas em aberto vencidas antes de hoje (Brasília). `summary.months`: os **12 meses a partir do
  mês atual**, por `due_date`, sempre os 12 (zerados quando vazios).
- `items`: parcelas do `month` pedido (padrão o mês atual) ou, com `overdue=true`, todas as atrasadas; ordem `due_date`,
  `supplier_name`, `id`. `purchase_label` = número do pedido ou `#` + 8 primeiros caracteres do id. `status`: `paid`,
  `open` ou `overdue` (em aberto e vencida). `month` inválido → 400 `month must be YYYY-MM`.

**Venda parcelada:** `POST /api/sales` aceita `installments` (inteiro 1–24, padrão 1); acima de 1 só com
`payment_method: "credit_card"` (400 `installments above 1 are only for credit card`). As respostas de venda trazem
`installments`. Trocar a forma de pagamento para outra que não crédito (`PUT /api/sales/:id`) volta para 1.

---

## 📈 Lucro do período (relatórios)

Lucro **estimado** de um período. Só `admin` ou `manager` (como todo `/api/reports`). Regras em `FOODIHUB_CONTEXT.md`.

```http
GET /api/reports/profit?from=&to=     # padrão: dia 1 do mês de `to` até hoje (Brasília)
```

`from`/`to` aceitam `DD/MM/AAAA` ou `YYYY-MM-DD`. Erros 400: data inválida
(`from and to must be dates (DD/MM/AAAA or YYYY-MM-DD)`), `from must not be after to`, `Period too long (max 366 days)`.

```json
{
  "from": "2026-12-01", "to": "2026-12-21",
  "summary": { "sales": 4, "revenue": 230.00, "cost": 32.50, "revenue_with_cost": 105.00, "revenue_without_cost": 125.00,
               "marketplace_fees": 12.28, "card_fees": 3.94, "profit": 181.28, "margin_percent": 78.82, "products_margin_percent": 69.05,
               "fixed_costs": 2100.00, "fixed_costs_monthly": 3100.00, "profit_after_fixed": -1918.72 },
  "by_product": [ { "product_id": "uuid", "name": "Bolo de pote", "quantity": 5, "revenue": 105.00, "cost": 32.50,
                    "profit": 72.50, "margin_percent": 69.05, "has_cost": true } ],
  "by_month": [ { "month": "2026-12", "revenue": 230.00, "cost": 32.50, "fees": 16.22, "profit": 181.28,
                  "fixed_costs": 2100.00, "profit_after_fixed": -1918.72 } ]
}
```

- `summary`: vendas não canceladas com dia (Brasília) no período. `revenue` = soma de `total_amount`; `cost` = soma de
  `quantity × unit_cost` dos itens com custo; `revenue_with_cost` = soma do `total_price` desses itens;
  `revenue_without_cost` = `revenue − revenue_with_cost` (mínimo 0: itens sem ficha técnica e pedidos sem itens, cujo
  custo falta, então o lucro fica superestimado); `marketplace_fees` = comissão do aiqfome (inclusive pedidos cancelados);
  `card_fees` = taxa atual da maquininha sobre as vendas no cartão; `profit` = `revenue − cost − marketplace_fees − card_fees`;
  `margin_percent` = `profit / revenue × 100`; `products_margin_percent` = `(revenue_with_cost − cost) / revenue_with_cost × 100`
  (as margens são `null` sem receita). Valores com 2 casas.
- Custos fixos: `fixed_costs_monthly` = soma dos custos fixos **ativos atuais** (`/api/fixed-costs`); `fixed_costs` = a
  parte proporcional aos dias do período (para cada mês tocado: mensal × dias do mês no período / dias do mês);
  `profit_after_fixed` = `profit − fixed_costs`. As margens continuam sobre `profit` (antes dos fixos).
- `by_product`: até 15 produtos do período, primeiro os que têm custo em todos os itens (`has_cost`), depois pelo lucro
  (`revenue − cost`, sem taxas). O nome é o último `product_name` gravado na venda, ou o nome atual do produto.
- `by_month`: os 6 meses terminando no mês de `to` (do mais antigo ao mais novo; mês sem vendas vem zerado), com as
  mesmas regras do `summary` (`fees` = aiqfome + cartão). O último mês vai até `to`. Cada mês traz `fixed_costs`
  (proporcional aos dias do mês até `to`; os meses anteriores, o mensal inteiro) e `profit_after_fixed`.

---

## ℹ️ Info Endpoints

### Health Check

```http
GET /health
```

**Response (200)**:
```json
{
  "status": "ok",
  "timestamp": "2026-09-09T04:13:37.350Z",
  "version": "1.0.0"
}
```

### API Info

```http
GET /api
```

**Response (200)**:
```json
{
  "success": true,
  "message": "Welcome to FoodiHub Backend API",
  "version": "1.0.0",
  "endpoints": {
    "auth": "/auth",
    "stores": "/api/stores",
    "users": "/api/users"
  }
}
```

---

## 🔄 Status Codes

| Code | Significado         |
|------|-------------------|
| 200  | OK - Sucesso      |
| 201  | Created - Criado  |
| 204  | No Content - OK   |
| 400  | Bad Request       |
| 401  | Unauthorized      |
| 403  | Forbidden         |
| 404  | Not Found         |
| 500  | Server Error      |

---

## 📊 Query Parameters

### Pagination

```http
GET /api/stores?page=2&limit=20
```

- `page` (default: 1) - Número da página
- `limit` (default: 10) - Items por página

### Filter (quando suportado)

```http
GET /api/stores?active=true&city=São Paulo
```

---

## 🔑 Roles & Permissions

| Role    | Stores | Users | Audit |
|---------|--------|-------|-------|
| ADMIN   | ✅ R/W | ✅ R/W | ✅ R  |
| MANAGER | ✅ R   | ✅ R/W | ✅ R  |
| STAFF   | ✅ R   | ⚠️ Own | ❌    |

**R** = Read | **W** = Write | **Own** = Dados próprios | **Audit** = Audit logs

---

## 💡 Exemplos cURL

### Login

```bash
curl -X POST http://localhost:3333/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "email": "admin@foodihub.local",
    "password": "123456"
  }'
```

### Listar Stores com Token

```bash
TOKEN="eyJhbGci..."

curl http://localhost:3333/api/stores \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json"
```

### Criar Store

```bash
TOKEN="eyJhbGci..."

curl -X POST http://localhost:3333/api/stores \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Nova Loja",
    "email": "loja@example.com",
    "phone": "11999999999",
    "document": "12345678000196",
    "address": "Rua A, 100",
    "city": "São Paulo",
    "state": "SP",
    "zip_code": "01000000",
    "country": "Brasil"
  }'
```

### Mudar Senha

```bash
TOKEN="eyJhbGci..."
USER_ID="550e8400..."

curl -X POST http://localhost:3333/api/users/$USER_ID/change-password \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "current_password": "senha_antiga",
    "new_password": "senha_nova"
  }'
```

---

## 🧪 Testar com Postman

1. Import `API.postman_collection.json` (gerado automaticamente)
2. Configurar variáveis:
   - `baseUrl`: http://localhost:3333
   - `token`: Obter via POST /auth/login
3. Run collection

---

## 📞 Support

- Issues: Abrir no repositório backend
- Docs: Ver [ARCHITECTURE.md](./ARCHITECTURE.md)
- Backend: Ver [backend/README.md](../backend/README.md)

---

**Base URL**: http://localhost:3333 (desenvolvimento)
