import { cleanName, limitText, normalizeText, parseDate, parseMoney, PreparedRow, round2, text, toUtcTimestamp } from './importCommon.js';

/**
 * The aiqfome "relatório de pedidos" (exported by the store from the aiqfome seller panel): one row per ORDER, without
 * the products. Each order becomes a sale whose total is the "Base de Cálculo" (products + delivery); the marketplace
 * money (what the customer paid, convenience fee, coupon paid by aiqfome, commission, net) is kept beside it.
 * No stock, no customers: the file has no items and only the customer's first name.
 */

/** One row of the file, keyed by the fields the screen maps the columns to. Every value arrives as text. */
export interface AiqfomeOrderRow {
  row?: number;
  order_number?: string; // Pedido
  date?: string; // Data
  city?: string; // Cidade
  store_label?: string; // Loja
  customer?: string; // Usuário
  channel?: string; // Canal
  service_type?: string; // Atendimento: delivery | balcony
  platform_origin?: string; // Origem: Android | iOS
  online_payment?: string; // É pagamento online?
  payment_method?: string; // Forma de pagamento
  status?: string; // Status
  status_updated_at?: string; // Status atualizado em
  out_for_delivery_at?: string; // Saiu para entrega em
  delivered_at?: string; // Entregue em
  member?: string; // É membro d+?
  coupon_code?: string; // Cupom - Hash
  subtotal?: string; // Subtotal dos Produtos
  delivery_fee?: string; // Valor de entrega
  service_fee?: string; // Taxa de conveniência
  platform_discount?: string; // Valor do Cupom (Aiqfome)
  customer_paid?: string; // Total Pago pelo Cliente
  fee_base?: string; // Base de Cálculo
  platform_fee_rate?: string; // Taxa da Plataforma (%)
  platform_fee?: string; // Taxa da Plataforma (R$)
  net_amount?: string; // Valor líquido
}

export const AIQFOME_ROW_FIELDS: (keyof AiqfomeOrderRow)[] = [
  'order_number', 'date', 'city', 'store_label', 'customer', 'channel', 'service_type', 'platform_origin', 'online_payment',
  'payment_method', 'status', 'status_updated_at', 'out_for_delivery_at', 'delivered_at', 'member', 'coupon_code', 'subtotal',
  'delivery_fee', 'service_fee', 'platform_discount', 'customer_paid', 'fee_base', 'platform_fee_rate', 'platform_fee', 'net_amount',
];

export type AiqfomeSaleStatus = 'pending' | 'delivered' | 'cancelled';
export type AiqfomePaymentStatus = 'pending' | 'paid' | 'cancelled';
export type AiqfomePaymentMethod = 'cash' | 'credit_card' | 'debit_card' | 'pix' | 'other';
export type AiqfomeDeliveryType = 'delivery' | 'takeout';

export interface AiqfomeOrder {
  number: string;
  /** Order time as the UTC "YYYY-MM-DD HH:MM:SS" the database stores */
  at: string;
  status: AiqfomeSaleStatus;
  paymentStatus: AiqfomePaymentStatus;
  paymentMethod: AiqfomePaymentMethod;
  deliveryType: AiqfomeDeliveryType;
  subtotal: number;
  deliveryFee: number;
  /** Products + delivery: what the store sold ("Base de Cálculo") */
  total: number;
  serviceFee: number | null;
  platformDiscount: number | null;
  customerPaid: number | null;
  feeRate: number | null;
  fee: number;
  /** Base minus commission; negative for a cancelled order that was charged */
  net: number;
  paidOnline: boolean | null;
  customerName: string;
  paymentLabel: string;
  statusRaw: string;
  storeLabel: string;
  originData: Record<string, unknown>;
}

// A DECIMAL(12,2) column holds up to 9.999.999.999,99; anything near that in an order report is a reading error
const MAX_MONEY = 99_999_999.99;
const TOLERANCE = 0.011;

const DELIVERED = new Set(['lido', 'entregue', 'saiu para entrega', 'concluido', 'finalizado']);
const CANCELLED = new Set(['cancelado', 'cancelada']);

export function mapStatus(value: unknown): { status: AiqfomeSaleStatus; paymentStatus: AiqfomePaymentStatus } | null {
  const s = normalizeText(value);
  if (DELIVERED.has(s)) return { status: 'delivered', paymentStatus: 'paid' };
  if (CANCELLED.has(s)) return { status: 'cancelled', paymentStatus: 'cancelled' };
  return null;
}

/** Card brands come as "Visa Débito" / "Mastercard Crédito": debit is checked before credit on purpose. */
export function mapPaymentMethod(value: unknown): AiqfomePaymentMethod {
  const words = ` ${normalizeText(value)} `;
  if (words.includes(' debito ')) return 'debit_card';
  if (words.includes(' credito ')) return 'credit_card';
  if (words.includes(' pix ')) return 'pix';
  if (words.includes(' dinheiro ')) return 'cash';
  return 'other';
}

export function mapServiceType(value: unknown): AiqfomeDeliveryType | null {
  const s = normalizeText(value);
  if (s === 'delivery' || s === 'entrega') return 'delivery';
  if (s === 'balcony' || s === 'balcao' || s === 'retirada' || s === 'takeout') return 'takeout';
  return null;
}

const yesNo = (value: unknown): boolean | null => {
  const s = normalizeText(value);
  if (s === 'sim' || s === 's' || s === 'true') return true;
  if (s === 'nao' || s === 'n' || s === 'false') return false;
  return null;
};

export function prepareAiqfomeOrder(raw: AiqfomeOrderRow): PreparedRow<AiqfomeOrder> {
  const warnings: string[] = [];
  const warn = (code: string) => {
    if (!warnings.includes(code)) warnings.push(code);
  };

  // ---- order number
  const number = text(raw.order_number);
  if (!number) return { warnings, error: 'order_number_missing' };
  if (!/^\d{1,50}$/.test(number)) return { warnings, error: 'order_number_invalid' };

  // ---- date
  const dateText = text(raw.date);
  if (!dateText) return { warnings, error: 'date_missing' };
  const date = parseDate(dateText);
  if (!date) return { warnings, error: 'date_invalid' };
  if (!date.time) warn('date_without_time');

  // ---- status
  const statusRaw = cleanName(raw.status);
  if (!statusRaw) return { warnings, error: 'status_missing' };
  let mapped = mapStatus(statusRaw);
  if (!mapped) {
    warn('status_unknown');
    mapped = { status: 'pending', paymentStatus: 'pending' };
  }

  // ---- money: the values the totals depend on are required
  const required = (value: unknown): number | null | 'missing' => (text(value) ? parseMoney(value) : 'missing');
  const subtotal = required(raw.subtotal);
  const deliveryFee = required(raw.delivery_fee);
  const base = required(raw.fee_base);
  const fee = required(raw.platform_fee);
  const net = required(raw.net_amount);
  for (const v of [subtotal, deliveryFee, base, fee, net]) {
    if (v === 'missing') return { warnings, error: 'amount_missing' };
    if (v === null) return { warnings, error: 'amount_invalid' };
  }
  const n = { subtotal: subtotal as number, deliveryFee: deliveryFee as number, base: base as number, fee: fee as number, net: net as number };
  if (n.subtotal < 0 || n.deliveryFee < 0 || n.base < 0 || n.fee < 0) return { warnings, error: 'amount_negative' };
  if ([n.subtotal, n.deliveryFee, n.base, n.fee, Math.abs(n.net)].some((v) => v > MAX_MONEY)) return { warnings, error: 'amount_too_large' };

  // the others are kept when they can be read
  const optional = (value: unknown, max = MAX_MONEY): number | null => {
    if (!text(value)) return null;
    const v = parseMoney(value);
    if (v === null || v < 0 || v > max) {
      warn('amount_invalid');
      return null;
    }
    return round2(v);
  };
  const serviceFee = optional(raw.service_fee);
  const platformDiscount = optional(raw.platform_discount);
  const customerPaid = optional(raw.customer_paid);
  const feeRate = optional(raw.platform_fee_rate, 999.99);

  // ---- the file's own arithmetic, so a broken export does not go unnoticed
  const close = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE;
  if (!close(n.base, n.subtotal + n.deliveryFee)) warn('base_mismatch');
  if (!close(n.net, n.base - n.fee)) warn('net_mismatch');
  if (customerPaid !== null && !close(customerPaid, n.subtotal + n.deliveryFee + (serviceFee ?? 0) - (platformDiscount ?? 0))) {
    warn('paid_mismatch');
  }

  // ---- service type and payment
  let deliveryType = mapServiceType(raw.service_type);
  if (!deliveryType) {
    warn('service_type_unknown');
    deliveryType = 'takeout';
  }
  const paymentLabel = limitText(cleanName(raw.payment_method), 100, () => warn('truncated'));
  if (!paymentLabel) warn('payment_method_missing');
  const paymentMethod = mapPaymentMethod(paymentLabel);

  const customerName = limitText(cleanName(raw.customer), 100, () => warn('truncated'));
  const storeLabel = cleanName(raw.store_label);

  const rawCopy: Record<string, string> = {};
  for (const key of AIQFOME_ROW_FIELDS) {
    const value = text(raw[key]);
    if (value) rawCopy[key] = limitText(value, 500, () => warn('truncated'));
  }

  return {
    warnings,
    data: {
      number,
      at: toUtcTimestamp(date),
      status: mapped.status,
      paymentStatus: mapped.paymentStatus,
      paymentMethod,
      deliveryType,
      subtotal: round2(n.subtotal),
      deliveryFee: round2(n.deliveryFee),
      total: round2(n.base),
      serviceFee,
      platformDiscount,
      customerPaid,
      feeRate,
      fee: round2(n.fee),
      net: round2(n.net),
      paidOnline: yesNo(raw.online_payment),
      customerName,
      paymentLabel,
      statusRaw,
      storeLabel,
      originData: {
        source: 'aiqfome_csv',
        customer_name: customerName || null,
        payment_label: paymentLabel || null,
        status_raw: statusRaw,
        raw: rawCopy,
      },
    },
  };
}

// ==================== Comparing with what is already stored ====================

const m2 = (v: unknown): string => (v === null || v === undefined || v === '' ? '' : Number(v).toFixed(2));
const b3 = (v: unknown): string => (v === null || v === undefined ? '' : v ? '1' : '0');

/**
 * Everything a re-import may change, as one string. Dates are left out on purpose: they never change for an order,
 * and comparing timestamps would depend on the server's time zone.
 */
export function orderFingerprint(o: AiqfomeOrder): string {
  return [
    o.status, o.paymentStatus, o.paymentMethod, o.deliveryType,
    m2(o.subtotal), m2(o.deliveryFee), m2(o.total),
    m2(o.serviceFee), m2(o.platformDiscount), m2(o.customerPaid), m2(o.feeRate), m2(o.fee), m2(o.net),
    b3(o.paidOnline), o.statusRaw, o.paymentLabel, o.customerName,
  ].join('|');
}

/** The same fingerprint built from the stored sale + sale_integrations row. */
export interface StoredAiqfomeOrder {
  status: string;
  payment_status: string;
  payment_method: string;
  delivery_type: string;
  subtotal: unknown;
  delivery_fee: unknown;
  total_amount: unknown;
  service_fee: unknown;
  platform_discount: unknown;
  customer_paid: unknown;
  platform_fee_rate: unknown;
  platform_fee: unknown;
  net_amount: unknown;
  paid_online: boolean | null;
  status_raw: string | null;
  payment_label: string | null;
  customer_name: string | null;
}

export function storedFingerprint(s: StoredAiqfomeOrder): string {
  return [
    s.status, s.payment_status, s.payment_method, s.delivery_type,
    m2(s.subtotal), m2(s.delivery_fee), m2(s.total_amount),
    m2(s.service_fee), m2(s.platform_discount), m2(s.customer_paid), m2(s.platform_fee_rate), m2(s.platform_fee), m2(s.net_amount),
    b3(s.paid_online), s.status_raw ?? '', s.payment_label ?? '', s.customer_name ?? '',
  ].join('|');
}

/** Totals of the orders in the file, to check against the aiqfome panel. Commission and net include cancelled orders. */
export interface AiqfomeImportSummary {
  orders: number;
  cancelled: number;
  from: string | null;
  to: string | null;
  gross: number;
  customer_paid: number;
  platform_fee: number;
  net: number;
}

export function summarize(orders: AiqfomeOrder[]): AiqfomeImportSummary {
  const live = orders.filter((o) => o.status !== 'cancelled');
  const dates = orders.map((o) => o.at).sort();
  return {
    orders: orders.length,
    cancelled: orders.length - live.length,
    from: dates[0] ?? null,
    to: dates[dates.length - 1] ?? null,
    gross: round2(live.reduce((s, o) => s + o.total, 0)),
    customer_paid: round2(live.reduce((s, o) => s + (o.customerPaid ?? 0), 0)),
    platform_fee: round2(orders.reduce((s, o) => s + o.fee, 0)),
    net: round2(orders.reduce((s, o) => s + o.net, 0)),
  };
}
