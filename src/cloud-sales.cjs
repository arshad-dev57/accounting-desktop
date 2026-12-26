'use strict';

function onlineSale(payload) {
  if (!payload.terminalId || !payload.shiftId || /^local-|^default-terminal$/.test(payload.terminalId) ||
      String(payload.shiftId).startsWith('local-')) throw Error('Open an online shift before saving a sale.');
  const localCustomer = String(payload.customerId || '').startsWith('local-');
  if (localCustomer && (payload.isCredit || payload.payments.some(p => /credit|points|loyalty/i.test(p.paymentMethod)))) {
    throw Error('Sync the customer before taking an account payment.');
  }
  const items = payload.items.map(item => String(item.productId).startsWith('local-')
    ? { ...item, isCustom: true, productId: null, productUnitId: null } : item);
  const body = { ...payload, customerId: localCustomer ? null : payload.customerId, items, isOffline: false };
  // The API expects invoice payments net of cash change, including any amount on account.
  if (body.additionalCharges) {
    let change = Math.max(0, Math.round(body.changeAmount * 100) || 0);
    body.payments = payload.payments.map(payment => {
      const cents = Math.round(payment.amount * 100);
      const refund = /^cash$/i.test(payment.paymentMethod) ? Math.min(cents, change) : 0;
      change -= refund;
      return { ...payment, amount: (cents - refund) / 100 };
    });
    if (change) throw Error('Only cash payments can include change.');
  }
  return body;
}

function cloudSales(api, token, companyId, active) {
  function check() {
    if (!token || !companyId || !active()) throw Error('Sign in and select the active company again.');
  }
  function verify(sale) {
    if (!sale?.id || sale.companyId !== companyId) throw Error('Sale could not be confirmed. Check Sales before retrying.');
    return { ...sale, cashierId: sale.createdBy || sale.shift?.cashier?.id || sale.cashierId,
      locationId: sale.locationId || sale.shift?.terminal?.locationId || sale.terminal?.locationId };
  }
  return {
    async create(payload) {
      check();
      const result = await api.completeSale(token, onlineSale(payload));
      check();
      if (!result.success) throw Error(result.message || 'Sale could not be confirmed. Check Sales before retrying.');
      return verify(result.data?.sale);
    },
    async get(id) {
      check();
      const result = await api.getSale(token, encodeURIComponent(id));
      check();
      if (!result.success) throw Error(result.message || 'Could not load sale.');
      return verify(result.data);
    },
    async list(params, filters = {}) {
      const rows = new Map();
      for (let page = 1; ; page++) {
        check();
        const query = new URLSearchParams({ ...filters, page, limit: 200 });
        const result = await api.listSales(token, params || query.toString());
        check();
        if (!result.success) throw Error(result.message || 'Could not load sales.');
        if (!Array.isArray(result.data)) throw Error('Invalid sales response.');
        const before = rows.size;
        for (const row of result.data) {
          const sale = verify(row);
          rows.set(sale.id, sale);
        }
        if (params || (result.total == null ? result.data.length < 200 : rows.size >= result.total)) {
          return { success: true, data: [...rows.values()], total: result.total ?? rows.size };
        }
        if (rows.size === before) throw Error('Sales changed while loading. Refresh to retry.');
      }
    },
  };
}
module.exports = { cloudSales, onlineSale };
