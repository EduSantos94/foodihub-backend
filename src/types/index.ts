/**
 * Tipos TypeScript para requisições e respostas da API
 */

// ==================== Store ====================
export interface CreateStoreRequest {
  name: string;
  email: string;
  phone?: string;
  document: string;
  address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  country?: string;
}

export interface UpdateStoreRequest {
  name?: string;
  email?: string;
  phone?: string;
  document?: string;
  address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  country?: string;
  /** Card machine settings: days 0–365 (D+N), fee 0–100 (%) */
  card_debit_days?: number;
  card_debit_fee_percent?: number;
  card_credit_days?: number;
  card_credit_fee_percent?: number;
}

export interface StoreResponse {
  id: string;
  name: string;
  email: string;
  phone?: string;
  document: string;
  address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  country?: string;
  active: boolean;
  card_debit_days: number;
  card_debit_fee_percent: number;
  card_credit_days: number;
  card_credit_fee_percent: number;
  created_at: Date;
  updated_at: Date;
  /** Only in the platform admin's list (GET /api/admin/stores). */
  stats?: StoreStats;
}

export interface StoreStats {
  revenue_30d: number;
  sales_30d: number;
  last_sale_at: Date | null;
  users_count: number;
}

/** One row of the platform's access history (`audit_logs`): who did what, in which store. */
export interface AuditLogEntry {
  id: string;
  created_at: Date;
  action: string;
  entity_type: string;
  entity_id: string | null;
  description: string | null;
  ip_address: string | null;
  store_id: string;
  store_name: string | null;
  user_name: string | null;
  user_email: string | null;
}

// ==================== User ====================
export interface CreateUserRequest {
  email: string;
  password: string;
  first_name: string;
  last_name: string;
  phone?: string;
  role?: string;
}

export interface UpdateUserRequest {
  email?: string;
  first_name?: string;
  last_name?: string;
  phone?: string;
  active?: boolean;
}

export interface ChangePasswordRequest {
  current_password: string;
  new_password: string;
}

export interface UserResponse {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  phone?: string;
  role: string;
  active: boolean;
  is_platform_admin: boolean;
  created_at: Date;
  updated_at: Date;
  /** Only in a support access session: the platform admin is inside another store. */
  acting_as?: ActingAs;
}

export interface ActingAs {
  home_store_id: string;
  store_id: string;
  store_name: string;
}

// ==================== Auth ====================
export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  access_token: string;
  user: UserResponse;
}

export interface RegisterRequest {
  store_name: string;
  store_email: string;
  store_document: string;
  admin_email: string;
  admin_password: string;
  admin_first_name: string;
  admin_last_name: string;
}

// ==================== Audit Log ====================
export interface AuditLogResponse {
  id: string;
  store_id: string;
  user_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  old_values?: Record<string, any>;
  new_values?: Record<string, any>;
  user_agent?: string;
  ip_address?: string;
  created_at: Date;
}

// ==================== Error Response ====================
export interface ErrorResponse {
  error: string;
  message: string;
  status_code: number;
  timestamp: Date;
}

// ==================== Pagination ====================
export interface PaginationQuery {
  page?: number;
  limit?: number;
  sort?: string;
  order?: 'ASC' | 'DESC';
  /** List search (`?search=`): every word must match; see utils/search.ts */
  search?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    total_pages: number;
  };
}

// ==================== Request Context ====================
export interface RequestContext {
  store_id: string;
  user_id: string;
  user_role: string;
  email: string;
}

// ==================== Product ====================
/** fixed: products.price; open: typed at the sale ("preço combinado"); tiered: wholesale tiers by quantity */
export type PriceMode = 'fixed' | 'open' | 'tiered';

/** From min_quantity units of the product in the sale (all lines and sizes summed), unit_price each */
export interface PriceTier {
  min_quantity: number;
  unit_price: number;
}

export interface SetPriceTiersRequest {
  tiers: PriceTier[];
}

export interface CreateProductRequest {
  name: string;
  description?: string;
  price: number;
  amount?: number;
  category_id?: string;
  price_mode?: PriceMode;
}

export interface UpdateProductRequest {
  name?: string;
  description?: string;
  price?: number;
  amount?: number;
  category_id?: string;
  active?: boolean;
  price_mode?: PriceMode;
}

export interface ProductResponse {
  id: string;
  store_id: string;
  category_id?: string;
  name: string;
  description?: string;
  price: number;
  amount: number;
  active: boolean;
  price_mode: PriceMode;
  /** Sorted by min_quantity; kept whatever the mode, used only when it is 'tiered' */
  price_tiers: PriceTier[];
  /** Profit wanted over the recipe cost, in percent (suggests a price) */
  markup_percent: number | null;
  /** The product has a recipe ("ficha técnica") */
  has_recipe: boolean;
  /** Recipe cost of one unit; null without a recipe or when a supply of it was never purchased */
  cost: number | null;
  sizes?: ProductSizeResponse[];
  created_at: Date;
  updated_at: Date;
}

// ==================== Product recipe ("ficha técnica") ====================
export interface RecipeItemRequest {
  supply_id: string;
  /** In the supply's own unit (the one it is bought in) */
  quantity: number;
}

export interface SetRecipeRequest {
  items: RecipeItemRequest[];
  markup_percent?: number | null;
}

export interface RecipeItemResponse {
  supply_id: string;
  supply_name: string;
  unit_measure: string;
  active: boolean;
  quantity: number;
  /** Unit price of the supply's last purchase; null when never purchased */
  unit_cost: number | null;
  total_cost: number | null;
}

export interface RecipeResponse {
  items: RecipeItemResponse[];
  /** Sum of the lines; null when a line has no cost or there is no recipe */
  cost: number | null;
  markup_percent: number | null;
  /** Cost of each active size: the recipe cost times the size's factor */
  size_costs: { size_id: string; name: string; recipe_factor: number; cost: number | null }[];
}

// ==================== Production ====================
export interface ProductionRequest {
  quantity: number;
  product_size_id?: string;
}

export interface ProductionSupplyResult {
  supply_id: string;
  supply_name: string;
  unit_measure: string;
  used: number;
  /** Stock after the production */
  amount: number;
  /** The stock was smaller than what was used, so it went down to 0 */
  ran_out: boolean;
}

export interface ProductionResponse {
  product: ProductResponse;
  has_recipe: boolean;
  supplies: ProductionSupplyResult[];
}

// ==================== Fixed costs ====================
export interface FixedCostRequest {
  name?: string;
  monthly_amount?: number;
  active?: boolean;
}

export interface FixedCostResponse {
  id: string;
  name: string;
  monthly_amount: number;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

// ==================== Product Size ====================
export interface CreateProductSizeRequest {
  name: string;
  recipe_factor?: number;
}

export interface UpdateProductSizeRequest {
  name?: string;
  active?: boolean;
  recipe_factor?: number;
}

export interface ProductSizeResponse {
  id: string;
  product_id: string;
  store_id: string;
  name: string;
  active: boolean;
  /** The size uses the product's recipe times this (1 = the recipe itself) */
  recipe_factor: number;
  created_at: Date;
  updated_at: Date;
}

// ==================== Category ====================
export interface CreateCategoryRequest {
  name: string;
  description?: string;
}

export interface UpdateCategoryRequest {
  name?: string;
  description?: string;
  active?: boolean;
}

export interface CategoryResponse {
  id: string;
  name: string;
  description?: string;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

// ==================== Customer ====================
export interface CreateCustomerRequest {
  first_name: string;
  last_name?: string;
  email?: string;
  phone?: string;
  cpf?: string;
  delivery_address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  notes?: string;
}

export interface UpdateCustomerRequest {
  first_name?: string;
  last_name?: string;
  email?: string;
  phone?: string;
  cpf?: string;
  delivery_address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  notes?: string;
  active?: boolean;
}

export interface CustomerResponse {
  id: string;
  store_id: string;
  first_name: string;
  last_name?: string;
  email?: string;
  phone?: string;
  cpf?: string;
  delivery_address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  notes?: string;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

// ==================== Supplier ====================
export interface CreateSupplierRequest {
  name: string;
  cnpj?: string;
  phone?: string;
  email?: string;
  contact_person?: string;
  address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  notes?: string;
}

export interface UpdateSupplierRequest {
  name?: string;
  cnpj?: string;
  phone?: string;
  email?: string;
  contact_person?: string;
  address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  notes?: string;
  active?: boolean;
}

export interface SupplierResponse {
  id: string;
  store_id: string;
  name: string;
  cnpj?: string;
  phone?: string;
  email?: string;
  contact_person?: string;
  address?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  notes?: string;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

// ==================== Image ====================
export type ImageEntityType = 'store' | 'product' | 'supplier' | 'banner' | 'category' | 'promotional' | 'other';

export interface CreateImageRequest {
  entity_type: ImageEntityType;
  entity_id?: string;
  filename: string;
  url_original: string;
  url_thumbnail?: string;
  file_size?: number;
  mime_type?: string;
  dimensions?: string;
}

export interface UpdateImageRequest {
  entity_type?: ImageEntityType;
  entity_id?: string;
  url_thumbnail?: string;
  active?: boolean;
}

export interface ImageResponse {
  id: string;
  store_id: string;
  entity_type: ImageEntityType;
  entity_id?: string;
  filename: string;
  url_original: string;
  url_thumbnail?: string;
  file_size?: number;
  mime_type?: string;
  dimensions?: string;
  active: boolean;
  uploaded_at: Date;
}

// ==================== Supply ====================
export type SupplyType = 'ingredient' | 'packaging' | 'cleaning' | 'other';

export interface CreateSupplyRequest {
  name: string;
  type?: SupplyType;
  unit_measure: string;
  amount?: number;
  description?: string;
}

export interface UpdateSupplyRequest {
  name?: string;
  type?: SupplyType;
  unit_measure?: string;
  amount?: number;
  description?: string;
  active?: boolean;
}

export interface SupplyResponse {
  id: string;
  store_id: string;
  name: string;
  type: SupplyType;
  unit_measure: string;
  amount: number;
  description?: string;
  active: boolean;
  /** Unit price of the last purchase; null when never purchased */
  last_cost: number | null;
  created_at: Date;
  updated_at: Date;
}

// ==================== Purchase ====================
export type PaymentStatus = 'pending' | 'partial' | 'paid' | 'cancelled';
export type PaymentMethod = 'cash' | 'credit_card' | 'debit_card' | 'bank_transfer' | 'pix' | 'other';

export interface CreatePurchaseItemRequest {
  supply_id: string;
  quantity: number;
  unit_price: number;
  batch_number?: string;
  manufacturing_date?: string;
  expiry_date?: string;
}

export interface CreatePurchaseRequest {
  supplier_id: string;
  purchase_date: string;
  delivery_date?: string;
  purchase_number?: string;
  invoice_number?: string;
  invoice_date?: string;
  payment_method?: PaymentMethod;
  /** 'paid': the purchase is born paid (every installment paid on purchase_date) */
  payment_status?: 'pending' | 'paid';
  notes?: string;
  items: CreatePurchaseItemRequest[];
  /** Without it: one installment of the items total, due on purchase_date */
  installments?: { count: number; first_due_date?: string; total_amount?: number };
}

export interface PurchaseInstallmentResponse {
  id: string;
  number: number;
  due_date: string;
  amount: number;
  paid_at: string | null;
}

export interface UpdateInstallmentRequest {
  paid: boolean;
  paid_at?: string;
}

/** One installment in the payables screen (contas a pagar). */
export interface PayableItem {
  id: string;
  purchase_id: string;
  purchase_label: string;
  supplier_name: string | null;
  number: number;
  count: number;
  due_date: string;
  amount: number;
  paid_at: string | null;
  status: 'paid' | 'open' | 'overdue';
}

export interface PayablesResponse {
  /** The month of `items` (YYYY-MM); with ?overdue=true the items are every overdue installment instead */
  month: string;
  overdue: boolean;
  summary: {
    overdue: { total: number; count: number };
    months: { month: string; total: number; open: number; paid: number; count: number }[];
  };
  items: PayableItem[];
}

export interface UpdatePurchaseRequest {
  purchase_date?: string;
  delivery_date?: string;
  purchase_number?: string;
  invoice_number?: string;
  invoice_date?: string;
  paid_amount?: number;
  payment_status?: PaymentStatus;
  payment_method?: PaymentMethod;
  payment_date?: string;
  notes?: string;
}

export interface PurchaseItemResponse {
  id: string;
  purchase_id: string;
  supply_id: string;
  /** Only in the details (GET /purchases/:id): the supply's current name and unit */
  supply_name?: string | null;
  unit_measure?: string | null;
  quantity: number;
  unit_price: number;
  total_price: number;
  batch_number?: string;
  manufacturing_date?: Date;
  expiry_date?: Date;
}

export interface PurchaseResponse {
  id: string;
  store_id: string;
  supplier_id: string;
  /** Only in lists: the supplier's name */
  supplier_name?: string | null;
  purchase_number?: string;
  purchase_date: Date;
  delivery_date?: Date;
  invoice_number?: string;
  invoice_date?: Date;
  total_amount: number;
  paid_amount: number;
  payment_status: PaymentStatus;
  payment_method?: PaymentMethod;
  payment_date?: Date;
  notes?: string;
  items?: PurchaseItemResponse[];
  /** Only in the details (GET /purchases/:id), by number */
  installments?: PurchaseInstallmentResponse[];
  /** Only in lists */
  installments_count?: number;
  paid_installments?: number;
  created_at: Date;
  updated_at: Date;
}

// ==================== Sale ====================
export type SaleStatus = 'pending' | 'preparing' | 'ready' | 'delivered' | 'cancelled';
export type SalePaymentMethod = 'cash' | 'credit_card' | 'debit_card' | 'pix' | 'bank_transfer' | 'other';
export type SalePaymentStatus = 'pending' | 'paid' | 'cancelled';
export type DeliveryType = 'takeout' | 'delivery' | 'dine_in';
export type SaleOrigin = 'ifood' | 'aiqfome' | 'manual' | 'app' | 'web';
export type SyncStatus = 'pending' | 'synced' | 'error' | 'cancelled';

export interface CreateSaleItemRequest {
  product_id: string;
  product_size_id?: string;
  quantity: number;
  notes?: string;
  /** Only for items of an aiqfome order (PUT /api/sales/:id/items): percent off the catalog price, 0 to 100 */
  discount_percent?: number;
  /** Only for products with price_mode 'open' (the price agreed at the sale); ignored for the other modes */
  unit_price?: number;
}

export interface CreateSaleIntegrationRequest {
  integration_id: string;
  origin: SaleOrigin;
  external_id?: string;
  external_order_number?: string;
  origin_data?: Record<string, unknown>;
}

export interface CreateSaleRequest {
  customer_id?: string;
  sale_number?: string;
  delivery_type?: DeliveryType;
  delivery_address?: string;
  discount?: number;
  tax?: number;
  payment_method?: SalePaymentMethod;
  /** Credit card installments, 1 to 24 (default 1); above 1 only with payment_method 'credit_card' */
  installments?: number;
  notes?: string;
  items: CreateSaleItemRequest[];
  integration?: CreateSaleIntegrationRequest;
}

export interface UpdateSaleRequest {
  status?: SaleStatus;
  delivery_address?: string;
  payment_method?: SalePaymentMethod;
  payment_status?: SalePaymentStatus;
  notes?: string;
}

/** Correction of an order imported from the aiqfome file. Omitted fields keep their value. */
export interface UpdateAiqfomeOrderRequest {
  status?: 'pending' | 'delivered' | 'cancelled';
  payment_method?: SalePaymentMethod;
  delivery_type?: 'delivery' | 'takeout';
  subtotal?: number;
  delivery_fee?: number;
  platform_fee?: number;
  notes?: string | null;
}

export interface SaleItemResponse {
  id: string;
  sale_id: string;
  product_id: string;
  product_size_id?: string;
  product_name?: string;
  quantity: number;
  unit_price: number;
  /** Recipe cost of one unit when it was sold (snapshot); null without a complete recipe then */
  unit_cost: number | null;
  /** Percent off (0 to 100); total_price already has it applied */
  discount_percent: number;
  total_price: number;
  notes?: string;
}

export interface SaleIntegrationResponse {
  id: string;
  sale_id: string;
  integration_id: string;
  origin: SaleOrigin;
  external_id?: string;
  external_order_number?: string;
  origin_data?: Record<string, unknown>;
  sync_status: SyncStatus;
  last_sync?: Date;
  /** Marketplace money; null for sales that did not come from a marketplace */
  customer_paid: number | null;
  service_fee: number | null;
  platform_discount: number | null;
  platform_fee_rate: number | null;
  platform_fee: number | null;
  net_amount: number | null;
  paid_online: boolean | null;
  /** When the order was corrected by hand (aiqfome): re-importing the file no longer changes it */
  edited_at: Date | null;
}

export interface SaleResponse {
  id: string;
  store_id: string;
  customer_id?: string;
  sale_number?: string;
  sale_date: Date;
  delivery_type: DeliveryType;
  delivery_address?: string;
  subtotal: number;
  discount: number;
  tax: number;
  delivery_fee: number;
  total_amount: number;
  status: SaleStatus;
  payment_method: SalePaymentMethod;
  payment_status: SalePaymentStatus;
  installments: number;
  paid_at?: Date;
  notes?: string;
  created_by?: string;
  items?: SaleItemResponse[];
  integration?: SaleIntegrationResponse;
  /** Only in lists: name of the linked customer (null when it was removed). */
  customer_name?: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface SaleListQuery extends PaginationQuery {
  status?: SaleStatus;
  customer_id?: string;
  search?: string;
}

/** Orders of one customer; cancelled orders count only in `cancelled`. */
export interface CustomerOrderSummary {
  orders: number;
  cancelled: number;
  total_spent: number;
  pending_amount: number;
  average_ticket: number;
  first_order_at: Date | null;
  last_order_at: Date | null;
  /** Orders per channel: `store` (counter/PDV) or the integration origin, e.g. `aiqfome` */
  channels: { channel: string; orders: number; total: number }[];
  /** Orders per payment method, most used first */
  payment_methods: { method: SalePaymentMethod; orders: number }[];
  /** Up to 5 products by quantity bought (orders with items only) */
  top_products: { product_id: string; name: string; quantity: number; orders: number }[];
}

// ==================== Integration ====================
export type IntegrationType = 'ifood' | 'aiqfome' | 'custom';
export type IntegrationStatus = 'active' | 'inactive' | 'error';

export interface CreateIntegrationRequest {
  name: string;
  type: IntegrationType;
  api_key?: string;
  api_secret?: string;
  webhook_url?: string;
  config?: Record<string, unknown>;
}

export interface UpdateIntegrationRequest {
  name?: string;
  api_key?: string;
  api_secret?: string;
  webhook_url?: string;
  status?: IntegrationStatus;
  config?: Record<string, unknown>;
  active?: boolean;
}

// Secrets (api_key, api_secret, webhook_token) are never returned
export interface IntegrationResponse {
  id: string;
  store_id: string;
  name: string;
  type: IntegrationType;
  has_api_key: boolean;
  has_api_secret: boolean;
  webhook_url?: string;
  status: IntegrationStatus;
  last_sync?: Date;
  last_error?: string;
  config?: Record<string, unknown>;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

// ==================== Webhook ====================
export type WebhookEventStatus = 'pending' | 'sent' | 'delivered' | 'failed' | 'skipped';

export interface CreateWebhookRequest {
  event_type: string;
  endpoint_url: string;
  max_retries?: number;
}

export interface UpdateWebhookRequest {
  event_type?: string;
  endpoint_url?: string;
  max_retries?: number;
  active?: boolean;
}

export interface WebhookResponse {
  id: string;
  integration_id: string;
  event_type: string;
  endpoint_url: string;
  webhook_token: string;
  active: boolean;
  retry_count: number;
  max_retries: number;
  created_at: Date;
  updated_at: Date;
}

export interface WebhookEventResponse {
  id: string;
  webhook_id: string;
  event_type: string;
  payload: string;
  response_status?: number;
  response_body?: string;
  status: WebhookEventStatus;
  attempt_count: number;
  last_attempt?: Date;
  next_retry?: Date;
  created_at: Date;
}

// ==================== Owner withdrawals (pró-labore) ====================

export interface CreateWithdrawalRequest {
  /** DD/MM/AAAA or YYYY-MM-DD */
  withdrawn_on: string;
  description: string;
  category?: string | null;
  amount: number;
  notes?: string | null;
}

export type UpdateWithdrawalRequest = Partial<CreateWithdrawalRequest>;

export interface WithdrawalResponse {
  id: string;
  store_id: string;
  /** YYYY-MM-DD */
  withdrawn_on: string;
  description: string;
  category: string | null;
  amount: number;
  notes: string | null;
  import_batch_id: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

// ==================== Receivables (aiqfome payouts + card machine) ====================
export interface CreatePayoutRequest {
  /** A Sunday: DD/MM/AAAA or YYYY-MM-DD */
  week_start: string;
  /** DD/MM/AAAA or YYYY-MM-DD */
  paid_on: string;
  /** Any sign (negative when the store owed commission) */
  amount: number;
  notes?: string | null;
}

/** The week of a payout cannot change */
export type UpdatePayoutRequest = Partial<Omit<CreatePayoutRequest, 'week_start'>>;

export interface PayoutResponse {
  id: string;
  /** YYYY-MM-DD (a Sunday) */
  week_start: string;
  /** YYYY-MM-DD */
  paid_on: string;
  amount: number;
  notes: string | null;
}

export type AiqfomeWeekStatus = 'open' | 'pending' | 'late' | 'received';

export interface AiqfomeWeekResponse {
  /** Sunday, YYYY-MM-DD */
  week_start: string;
  /** Saturday, YYYY-MM-DD */
  week_end: string;
  /** Wednesday after the week (week_start + 10 days) */
  payout_date: string;
  orders: number;
  cancelled: number;
  /** Σ total_amount of orders not cancelled */
  gross: number;
  /** Σ platform_fee of every order */
  commission: number;
  /** Σ customer_paid of orders paid outside the app and not cancelled */
  received_direct: number;
  /** Σ per-order balance: net_amount − customer_paid when not paid online */
  expected: number;
  payout: Omit<PayoutResponse, 'week_start'> | null;
  /** payout.amount − expected; null without a payout */
  difference: number | null;
  status: AiqfomeWeekStatus;
}

export type ReceivableSource = 'aiqfome' | 'debit_card' | 'credit_card';

export interface ReceivableEntry {
  /** YYYY-MM-DD the money is expected */
  date: string;
  source: ReceivableSource;
  /** aiqfome only */
  week_start?: string;
  /** Orders (aiqfome) or sales (card) */
  count: number;
  gross: number;
  fee: number;
  net: number;
  /** aiqfome only: the payout date already passed */
  late?: boolean;
}

export interface ReceivablesResponse {
  from: string;
  to: string;
  entries: ReceivableEntry[];
  totals: { aiqfome: number; debit_card: number; credit_card: number; total: number };
}

// ============================================================================
// PROFIT REPORT
// ============================================================================

export interface ProfitSummary {
  sales: number;
  revenue: number;
  cost: number;
  revenue_with_cost: number;
  /** Revenue whose cost is unknown (items without a ficha técnica, aiqfome orders without items) */
  revenue_without_cost: number;
  marketplace_fees: number;
  card_fees: number;
  profit: number;
  margin_percent: number | null;
  products_margin_percent: number | null;
}

export interface ProfitWithFixedCosts extends ProfitSummary {
  /** Active monthly fixed costs prorated by the days of the period */
  fixed_costs: number;
  /** Sum of the active monthly fixed costs */
  fixed_costs_monthly: number;
  profit_after_fixed: number;
}

export interface ProfitReportResponse {
  from: string;
  to: string;
  summary: ProfitWithFixedCosts;
  by_product: { product_id: string; name: string; quantity: number; revenue: number; cost: number; profit: number; margin_percent: number | null; has_cost: boolean }[];
  by_month: { month: string; revenue: number; cost: number; fees: number; profit: number; fixed_costs: number; profit_after_fixed: number }[];
}
