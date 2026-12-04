import { describe, it, expect } from 'vitest';
import {
  AiqfomeOrderRow,
  mapPaymentMethod,
  mapServiceType,
  mapStatus,
  orderFingerprint,
  prepareAiqfomeOrder,
  storedFingerprint,
  summarize,
} from '../aiqfomeOrderImport.js';

// Same shape as the real export; names and order numbers are made up
const HEADER = [
  'order_number', 'date', 'city', 'store_label', 'customer', 'channel', 'service_type', 'platform_origin', 'online_payment',
  'payment_method', 'status', 'status_updated_at', 'out_for_delivery_at', 'delivered_at', 'member', 'coupon_code', 'subtotal',
  'delivery_fee', 'service_fee', 'platform_discount', 'customer_paid', 'fee_base', 'platform_fee_rate', 'platform_fee', 'net_amount',
] as const;
const row = (values: string[]): AiqfomeOrderRow => Object.fromEntries(HEADER.map((k, i) => [k, values[i]])) as AiqfomeOrderRow;

const DELIVERY = row(['900000001', '02/12/2026 13:25', 'Cidade', 'Loja Teste', 'Cliente Um', 'aiqfome', 'delivery', 'Android', 'Sim', 'Pix', 'lido', '02/12/2026 13:25', '02/12/2026 14:01', '', 'Não', '', '21,00', '6,00', '1,00', '0,00', '28,00', '27,00', '14,99', '4,05', '22,95']);
const COUNTER_WITH_COUPON = row(['900000002', '27/11/2026 19:41', 'Cidade', 'Loja Teste', 'Cliente Dois', 'aiqfome', 'balcony', 'iOS', 'Sim', 'Pagamento Online', 'lido', '27/11/2026 19:41', '27/11/2026 20:16', '', 'Sim', 'DESCONTOD+', '30,00', '0,00', '1,00', '10,00', '21,00', '30,00', '14,99', '4,50', '25,50']);
const CANCELLED = row(['900000003', '15/11/2026 14:32', 'Cidade', 'Loja Teste', 'José ', 'aiqfome', 'delivery', 'Android', 'Sim', 'Pix', 'cancelado', '15/11/2026 14:45', '', '', 'Não', '', '0,00', '0,00', '0,00', '0,00', '0,00', '0,00', '14,99', '5,53', '-5,53']);
const CASH = row(['900000004', '24/11/2026 22:07', 'Cidade', 'Loja Teste', 'Cliente Quatro', 'aiqfome', 'delivery', 'iOS', 'Não', 'Dinheiro', 'lido', '24/11/2026 22:07', '24/11/2026 22:57', '', 'Não', '', '57,90', '0,00', '1,00', '0,00', '58,90', '57,90', '14,99', '8,68', '49,22']);

describe('prepareAiqfomeOrder with rows shaped like the real export', () => {
  it('reads a delivered delivery order: total is the base, money kept apart, time converted to UTC', () => {
    const { data, warnings, error } = prepareAiqfomeOrder(DELIVERY);
    expect(error).toBeUndefined();
    expect(warnings).toEqual([]);
    expect(data).toMatchObject({
      number: '900000001',
      at: '2026-12-02 16:25:00', // 13:25 in Brazil
      status: 'delivered',
      paymentStatus: 'paid',
      paymentMethod: 'pix',
      deliveryType: 'delivery',
      subtotal: 21,
      deliveryFee: 6,
      total: 27,
      serviceFee: 1,
      platformDiscount: 0,
      customerPaid: 28,
      feeRate: 14.99,
      fee: 4.05,
      net: 22.95,
      paidOnline: true,
      customerName: 'Cliente Um',
      paymentLabel: 'Pix',
      statusRaw: 'lido',
    });
    expect(data!.originData).toMatchObject({ source: 'aiqfome_csv', customer_name: 'Cliente Um', payment_label: 'Pix', status_raw: 'lido' });
    expect((data!.originData.raw as Record<string, string>).out_for_delivery_at).toBe('02/12/2026 14:01');
  });

  it('a counter order with an aiqfome coupon: the coupon is not the store\'s, the base stays 30', () => {
    const { data, warnings } = prepareAiqfomeOrder(COUNTER_WITH_COUPON);
    expect(warnings).toEqual([]);
    expect(data).toMatchObject({ deliveryType: 'takeout', paymentMethod: 'other', paymentLabel: 'Pagamento Online', total: 30, customerPaid: 21, platformDiscount: 10, net: 25.5 });
  });

  it('a cancelled order stays as a cancelled sale with the commission charged and a negative net', () => {
    const { data, warnings } = prepareAiqfomeOrder(CANCELLED);
    expect(warnings).toEqual([]);
    expect(data).toMatchObject({ status: 'cancelled', paymentStatus: 'cancelled', total: 0, fee: 5.53, net: -5.53, customerName: 'José' });
  });

  it('cash on delivery is paid (delivered means collected) and not online', () => {
    expect(prepareAiqfomeOrder(CASH).data).toMatchObject({ paymentMethod: 'cash', paymentStatus: 'paid', paidOnline: false });
  });

  it('refuses rows it cannot trust', () => {
    expect(prepareAiqfomeOrder({ ...DELIVERY, order_number: '' }).error).toBe('order_number_missing');
    expect(prepareAiqfomeOrder({ ...DELIVERY, order_number: 'ABC-1' }).error).toBe('order_number_invalid');
    expect(prepareAiqfomeOrder({ ...DELIVERY, date: '' }).error).toBe('date_missing');
    expect(prepareAiqfomeOrder({ ...DELIVERY, date: '31/02/2026 10:00' }).error).toBe('date_invalid');
    expect(prepareAiqfomeOrder({ ...DELIVERY, status: '' }).error).toBe('status_missing');
    expect(prepareAiqfomeOrder({ ...DELIVERY, subtotal: '' }).error).toBe('amount_missing');
    expect(prepareAiqfomeOrder({ ...DELIVERY, net_amount: 'abc' }).error).toBe('amount_invalid');
    expect(prepareAiqfomeOrder({ ...DELIVERY, platform_fee: '-1,00' }).error).toBe('amount_negative');
    expect(prepareAiqfomeOrder({ ...DELIVERY, subtotal: '999999999,00' }).error).toBe('amount_too_large');
  });

  it('keeps the row but warns when the file\'s own arithmetic does not add up', () => {
    expect(prepareAiqfomeOrder({ ...DELIVERY, fee_base: '30,00' }).warnings).toEqual(expect.arrayContaining(['base_mismatch', 'net_mismatch']));
    expect(prepareAiqfomeOrder({ ...DELIVERY, customer_paid: '99,00' }).warnings).toEqual(['paid_mismatch']);
    expect(prepareAiqfomeOrder({ ...DELIVERY, date: '02/12/2026' }).warnings).toEqual(['date_without_time']);
  });

  it('an unknown status or service type is kept as pending / takeout with a warning', () => {
    const r = prepareAiqfomeOrder({ ...DELIVERY, status: 'em preparo', service_type: 'drone' });
    expect(r.data).toMatchObject({ status: 'pending', paymentStatus: 'pending', deliveryType: 'takeout' });
    expect(r.warnings).toEqual(expect.arrayContaining(['status_unknown', 'service_type_unknown']));
  });

  it('an unreadable optional amount is dropped with a warning instead of failing the row', () => {
    const r = prepareAiqfomeOrder({ ...DELIVERY, service_fee: 'x', customer_paid: '' });
    expect(r.data).toMatchObject({ serviceFee: null, customerPaid: null });
    expect(r.warnings).toContain('amount_invalid');
  });
});

describe('mappings', () => {
  it('payment methods: debit is checked before credit, wallets become "other"', () => {
    expect(mapPaymentMethod('Visa Débito')).toBe('debit_card');
    expect(mapPaymentMethod('Mastercard Débito')).toBe('debit_card');
    expect(mapPaymentMethod('Elo Débito')).toBe('debit_card');
    expect(mapPaymentMethod('Mastercard Crédito')).toBe('credit_card');
    expect(mapPaymentMethod('Visa Crédito')).toBe('credit_card');
    expect(mapPaymentMethod('Elo Crédito')).toBe('credit_card');
    expect(mapPaymentMethod('Pix')).toBe('pix');
    expect(mapPaymentMethod('Dinheiro')).toBe('cash');
    expect(mapPaymentMethod('Nubank')).toBe('other');
    expect(mapPaymentMethod('Pagamento Online')).toBe('other');
    expect(mapPaymentMethod('')).toBe('other');
  });

  it('statuses and service types', () => {
    expect(mapStatus('lido')).toEqual({ status: 'delivered', paymentStatus: 'paid' });
    expect(mapStatus('Cancelado')).toEqual({ status: 'cancelled', paymentStatus: 'cancelled' });
    expect(mapStatus('qualquer')).toBeNull();
    expect(mapServiceType('delivery')).toBe('delivery');
    expect(mapServiceType('balcony')).toBe('takeout');
    expect(mapServiceType('')).toBeNull();
  });
});

describe('fingerprints (decide if a re-imported order changed)', () => {
  const order = prepareAiqfomeOrder(DELIVERY).data!;
  const stored = {
    status: 'delivered', payment_status: 'paid', payment_method: 'pix', delivery_type: 'delivery',
    subtotal: '21.00', delivery_fee: '6.00', total_amount: '27.00', service_fee: '1.00', platform_discount: '0.00',
    customer_paid: '28.00', platform_fee_rate: '14.99', platform_fee: '4.05', net_amount: '22.95', paid_online: true,
    status_raw: 'lido', payment_label: 'Pix', customer_name: 'Cliente Um',
  };

  it('match when the stored row (NUMERIC as text) holds the same values', () => {
    expect(storedFingerprint(stored)).toBe(orderFingerprint(order));
  });

  it('differ when the order was cancelled later', () => {
    const later = prepareAiqfomeOrder({ ...DELIVERY, status: 'cancelado' }).data!;
    expect(storedFingerprint(stored)).not.toBe(orderFingerprint(later));
  });

  it('differ when a money value changed', () => {
    expect(storedFingerprint({ ...stored, net_amount: '22.94' })).not.toBe(orderFingerprint(order));
  });
});

describe('summarize', () => {
  it('sums the base of live orders and the commission and net of all orders (cancelled ones are charged)', () => {
    const orders = [DELIVERY, COUNTER_WITH_COUPON, CANCELLED, CASH].map((r) => prepareAiqfomeOrder(r).data!);
    expect(summarize(orders)).toEqual({
      orders: 4,
      cancelled: 1,
      from: '2026-11-15 17:32:00',
      to: '2026-12-02 16:25:00',
      gross: 27 + 30 + 57.9,
      customer_paid: 28 + 21 + 58.9,
      platform_fee: 4.05 + 4.5 + 5.53 + 8.68,
      net: Math.round((22.95 + 25.5 - 5.53 + 49.22) * 100) / 100,
    });
  });
});
