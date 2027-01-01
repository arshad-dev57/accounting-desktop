/**
 * POS and Warehouse HTTP calls from the Electron main process.
 * Renderer never talks to the backend directly.
 */
const config = require('./config.cjs');

/** Active company for this POS session — sent as X-Company-Id on every API call */
let activeCompanyId = '';

function setActiveCompanyId(companyId) {
  activeCompanyId = String(companyId || '').trim();
  return activeCompanyId;
}

function getActiveCompanyId() {
  return activeCompanyId;
}

async function request(accessToken, method, pathname, body, signal) {
  const base = config.resolveApiUrl();
  const url = `${base}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
  try {
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    };
    if (activeCompanyId) {
      headers['X-Company-Id'] = activeCompanyId;
    }
    const res = await fetch(url, {
      method,
      signal,
      headers,
      body: body == null ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      return {
        success: false,
        status: res.status,
        code: data.code,
        retryable: data.retryable === true || (res.status >= 500 && res.status !== 409),
        message: data.message || `Request failed (${res.status})`,
      };
    }
    return {
      success: true,
      data: data.data !== undefined ? data.data : data,
      pagination: data.pagination,
      inactiveProducts: data.inactiveProducts,
      flat: data.flat,
      serverTime: data.serverTime,
      stats: data.stats || null,
      total: data.total,
      message: data.message || '',
    };
  } catch (err) {
    return {
      success: false,
      message: err.message || 'Cannot reach the POS API. Check ELECTRON_API_URL.',
    };
  }
}

// ─── Terminals ───────────────────────────────────────────────────────────────
function listTerminals(token, locationId) {
  const qs = locationId ? `?locationId=${encodeURIComponent(locationId)}` : '';
  return request(token, 'GET', `/api/pos/terminals${qs}`);
}

// ─── Shifts ───────────────────────────────────────────────────────────────────
function getCurrentShift(token) {
  return request(token, 'GET', '/api/pos/shifts/current');
}

function getShiftHistory(token, paramsString = '') {
  const qs = paramsString ? `?${paramsString}` : '';
  return request(token, 'GET', `/api/pos/shifts${qs}`);
}

function openShift(token, payload) {
  return request(token, 'POST', '/api/pos/shifts/open', payload);
}

function closeShift(token, shiftId, payload) {
  return request(token, 'POST', `/api/pos/shifts/${shiftId}/close`, payload);
}

function suspendShift(token, shiftId) {
  return request(token, 'POST', `/api/pos/shifts/${shiftId}/suspend`);
}

function resumeShift(token, shiftId) {
  return request(token, 'POST', `/api/pos/shifts/${shiftId}/resume`);
}

function recordCashFlow(token, payload) {
  return request(token, 'POST', '/api/pos/cash-flow', payload);
}

// ─── Products ─────────────────────────────────────────────────────────────────
function searchProducts(token, paramsString) {
  return request(token, 'GET', `/api/pos/products/search?${paramsString}`);
}

function byBarcode(token, code, locationId) {
  const qs = locationId ? `?locationId=${encodeURIComponent(locationId)}` : '';
  return request(token, 'GET', `/api/pos/products/barcode/${encodeURIComponent(code)}${qs}`);
}

// ─── Sales & Returns ──────────────────────────────────────────────────────────
function completeSale(token, payload) {
  return request(token, 'POST', '/api/pos/sales', payload);
}

function holdSale(token, payload) {
  return request(token, 'POST', '/api/pos/sales/hold', payload);
}

// Held sales list
function getHeldSales(token) {
  return request(token, 'GET', '/api/pos/sales/held');
}

function deleteHeldSale(token, id) {
  return request(token, 'DELETE', `/api/pos/sales/held/${id}`);
}

function syncOfflineReturns(token, returns) {
  return request(token, 'POST', '/api/pos/sales/sync', { returns });
}

function checkUserStatus(token) {
  return request(token, 'GET', '/api/users/me');
}

function fetchSessionStatus(token) {
  return request(token, 'GET', '/api/users/session-status');
}

function listCompanyUsers(token) {
  return request(token, 'GET', '/api/admin/users');
}

function updateCompanyUser(token, userId, body) {
  return request(token, 'PUT', `/api/admin/users/${userId}`, body);
}

function updateUserPermissions(token, userId, permissions) {
  return request(token, 'PUT', `/api/admin/users/${userId}/permissions`, {
    permissions,
  });
}

function createCompanyUser(token, body) {
  return request(token, 'POST', '/api/admin/users', body);
}

function processReturn(token, payload) {
  return request(token, 'POST', '/api/pos/returns', payload);
}

function getShiftReport(token, shiftId) {
  return request(token, 'GET', `/api/pos/reports/shift/${shiftId}`);
}

function getDailyReport(token, paramsString = '') {
  const qs = paramsString ? `?${paramsString}` : '';
  return request(token, 'GET', `/api/pos/reports/daily${qs}`);
}

function verifyManager(token, payload) {
  return request(token, 'POST', '/api/pos/auth/verify-manager', payload);
}

// ─── POS Management / Admin APIs ──────────────────────────────────────────
function createTerminal(token, body) {
  return request(token, 'POST', '/api/pos/terminals', body);
}

function updateTerminal(token, id, body) {
  return request(token, 'PUT', `/api/pos/terminals/${id}`, body);
}

function deleteTerminal(token, id) {
  return request(token, 'DELETE', `/api/pos/terminals/${id}`);
}

function reopenShift(token, id) {
  return request(token, 'POST', `/api/pos/shifts/${id}/reopen`);
}

function listSales(token, paramsString = '') {
  const qs = paramsString ? `?${paramsString}` : '';
  return request(token, 'GET', `/api/pos/sales${qs}`);
}

function getSale(token, id) {
  return request(token, 'GET', `/api/pos/sales/${id}`);
}

function updateSale(token, id, body) {
  return request(token, 'PUT', `/api/pos/sales/${encodeURIComponent(id)}`, body);
}

function voidSale(token, id, body) {
  return request(token, 'POST', `/api/pos/sales/${id}/void`, body);
}

function binRequest(token, method, kind, id, restore = false) {
  const path = '/api/pos/bin/' + encodeURIComponent(kind)
    + (id ? '/' + encodeURIComponent(id) : '') + (restore ? '/restore' : '');
  return request(token, method, path);
}

function setItemStatus(token, id, isActive) {
  return request(token, 'PATCH', '/api/pos/items/' + encodeURIComponent(id) + '/status', { isActive });
}

function moveItemToBin(token, id) {
  return request(token, 'DELETE', '/api/pos/items/' + encodeURIComponent(id));
}

function uploadLocalSale(token, sale) {
  return request(token, 'POST', '/api/pos/sales/sync', { sales: [sale] });
}

function deleteSale(token, id) {
  return request(token, 'DELETE', `/api/pos/sales/${encodeURIComponent(id)}`);
}

function convertToInvoice(token, id, body) {
  return request(token, 'POST', `/api/pos/sales/${id}/convert-to-invoice`, body || {});
}

function getAuditLogs(token, paramsString = '') {
  const qs = paramsString ? `?${paramsString}` : '';
  return request(token, 'GET', `/api/pos/audit-logs${qs}`);
}

function saveReceiptSettings(token, body) {
  return request(token, 'PUT', '/api/pos/receipt-settings', body);
}

function getDocumentSettings(token) {
  return request(token, 'GET', '/api/pos/document-settings');
}

function saveDocumentSettings(token, body) {
  return request(token, 'PUT', '/api/pos/document-settings', body);
}

function getPrintSettings(token) {
  return request(token, 'GET', '/api/pos/print-settings');
}

function savePrintSettings(token, body) {
  return request(token, 'PUT', '/api/pos/print-settings', body);
}


// ─── Categories (Warehouse) ──────────────────────────────────────────────────
function getCategories(token, paramsString = '') {
  const qs = paramsString ? `?${paramsString}` : '';
  return request(token, 'GET', `/api/warehouse/categories${qs}`);
}

// ─── Bulk-fetch helpers for offline sync cache refresh ────────────────────────
function locationQuery(_locationId) {
  // POS is company-scoped — never filter catalog/stock by warehouse location
  return '';
}

async function fetchAllProducts(token, _locationId) {
  const all = [];
  const ids = new Set();
  let expected;
  let inactiveProducts = [];
  const incomplete = { success: false, retryable: true, message: 'Product download incomplete. Retry Get from Cloud.' };
  // Bulk imports share timestamps. Both clients page by unique product ID.
  for (let page = 1; ; page++) {
    const res = await request(token, 'GET', `/api/warehouse/products?includeInactiveIds=true&sortBy=id&sortOrder=asc&limit=200&page=${page}`);
    if (!res.success) return res;
    const rows = res.data;
    if (page === 1 && Array.isArray(res.inactiveProducts)) inactiveProducts = res.inactiveProducts;
    const meta = res.pagination;
    if (!Array.isArray(rows) || meta?.page !== page || !Number.isSafeInteger(meta.total) || meta.total < 0) return incomplete;
    expected ??= meta.total;
    if (expected !== meta.total) return incomplete;
    for (const row of rows) {
      const id = String(row?.id || row?._id || '').trim();
      if (!id || ids.has(id)) return incomplete;
      ids.add(id);
      all.push(row);
    }
    if (ids.size === expected && !meta.hasNext) {
      return { success: true, data: all, inactiveProducts: inactiveProducts.filter(row => !ids.has(row.id)) };
    }
    if (!rows.length || ids.size >= expected || meta.hasNext === false) return incomplete;
  }
}

function fetchAllCategories(token) {
  return request(token, 'GET', '/api/warehouse/categories?tree=true');
}

async function fetchAllSuppliers(token) {
  const all = [];
  for (let page = 1; page <= 100; page += 1) {
    const res = await request(token, 'GET', `/api/warehouse/supplier?limit=100&page=${page}`);
    if (!res.success) {
      if (page === 1) {
        return request(token, 'GET', '/api/warehouse/supplier?limit=2000');
      }
      break;
    }
    const rows = Array.isArray(res.data)
      ? res.data
      : Array.isArray(res.data?.data)
        ? res.data.data
        : Array.isArray(res.data?.suppliers)
          ? res.data.suppliers
          : [];
    all.push(...rows);
    if (rows.length < 100) break;
  }
  return { success: true, data: all };
}

function createSupplier(token, payload) {
  return request(token, 'POST', '/api/warehouse/supplier', payload);
}

function updateSupplier(token, id, payload) {
  return request(token, 'PUT', `/api/warehouse/supplier/${encodeURIComponent(id)}`, payload);
}

function deleteSupplier(token, id) {
  return request(token, 'DELETE', `/api/warehouse/supplier/${encodeURIComponent(id)}`);
}

async function fetchAllCustomers(token) {
  const all = [];
  for (let page = 1; page <= 100; page += 1) {
    const res = await request(token, 'GET', `/api/warehouse/customers?limit=100&page=${page}`);
    if (!res.success) {
      if (page === 1) {
        return request(token, 'GET', '/api/warehouse/customers/search?q=&limit=2000');
      }
      break;
    }
    const rows = Array.isArray(res.data)
      ? res.data
      : Array.isArray(res.data?.data)
        ? res.data.data
        : Array.isArray(res.data?.customers)
          ? res.data.customers
          : [];
    all.push(...rows);
    if (rows.length < 100) break;
  }
  if (!all.length) {
    return request(token, 'GET', '/api/warehouse/customers/search?q=&limit=2000');
  }
  return { success: true, data: all };
}

function fetchTaxContext(token) {
  // Company tax profile from Tax Compliance (web) — same as /api/tax/context
  return request(token, 'GET', '/api/tax/context');
}

function setTaxEnabled(token, enabled) {
  return request(token, 'PUT', '/api/tax/enabled', { enabled: !!enabled });
}

// ─── Customers (Warehouse) ───────────────────────────────────────────────────
function searchCustomers(token, q, limit = 10) {
  return request(token, 'GET', `/api/warehouse/customers/search?q=${encodeURIComponent(q)}&limit=${limit}`);
}

function createCustomer(token, payload) {
  return request(token, 'POST', '/api/warehouse/customers', payload);
}

function getCustomer(token, id) {
  return request(token, 'GET', `/api/warehouse/customers/${encodeURIComponent(id)}`);
}

function getNextCustomerNumber(token) {
  return request(token, 'GET', '/api/warehouse/customers/next-number');
}

function updateCustomer(token, id, payload) {
  return request(token, 'PUT', `/api/warehouse/customers/${encodeURIComponent(id)}`, payload);
}

function getCustomerCreditInfo(token, customerId) {
  return request(token, 'GET', `/api/warehouse/customers/${customerId}/credit-info`);
}

// ─── Receipt & Profile Settings ──────────────────────────────────────────────
function listLocations(token) {
  return request(token, 'GET', '/api/warehouse/locations');
}

function getReceiptSettings(token) {
  return request(token, 'GET', '/api/pos/receipt-settings');
}

function getSalesPrintLayout(token) {
  return request(token, 'GET', '/api/pdf-report-settings/sales-layout');
}

function saveSalesPrintLayout(token, layout) {
  return request(token, 'PUT', '/api/pdf-report-settings/sales-layout', { layout });
}

function pullMasterData(token, cursor, limit) {
  const qs = new URLSearchParams();
  if (cursor) qs.set('cursor', cursor);
  if (limit) qs.set('limit', String(limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(token, 'GET', `/api/pos/sync/master-data${suffix}`);
}

/**
 * Local -> Cloud push of offline-created/edited catalog records.
 * Body: { records: { categories, subcategories, products } } — every record must
 * carry a stable client-generated `syncId`. Returns a syncId -> cloudId mapping.
 */
function pushMasterData(token, records) {
  return request(token, 'POST', '/api/pos/sync/master-data/push', { records });
}

/**
 * Combined bidirectional sync (Local -> Cloud -> Local) in a single call.
 * Pushes the supplied pending `records`, then returns the full merged cloud
 * catalog (categories, subcategories, products) plus the syncId -> cloudId map.
 */
function publishMasterData(token, records, opts = {}) {
  const body = { records };
  return request(token, 'POST', '/api/pos/sync/master-data/sync', body);
}

/**
 * Lightweight connectivity probe. Any HTTP response from the configured API
 * host means we are "online" for sync purposes (even 4xx/5xx).
 * Localhost ECONNREFUSED is NOT "no internet" — surface the real API URL.
 */
async function checkConnectivity(token) {
  const base = config.resolveApiUrl();
  const probes = [`${base}/`, `${base}/api/health/prisma`];
  let lastErr = 'unreachable';

  for (const url of probes) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: token ? `Bearer ${token}` : '',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      return { success: true, status: res.status, online: true, apiUrl: base };
    } catch (err) {
      clearTimeout(timer);
      const code = err?.cause?.code || err?.code || '';
      if (err?.name === 'AbortError') lastErr = 'timed out after 12s';
      else if (code === 'ECONNREFUSED') lastErr = 'connection refused — server not running';
      else if (code === 'ENOTFOUND') lastErr = 'DNS lookup failed';
      else if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH') lastErr = 'network unreachable';
      else lastErr = code || err.message || 'Offline';
    }
  }

  const isLocal = /127\.0\.0\.1|localhost/i.test(base);
  const hint = isLocal
    ? 'Start the local backend on this port, or set ELECTRON_API_URL to your cloud API in .env.'
    : 'Check ELECTRON_API_URL and that the API is reachable.';

  return {
    success: false,
    online: false,
    apiUrl: base,
    message: `Cannot reach API at ${base} (${lastErr}). ${hint}`,
  };
}

function getProfile(token) {
  return request(token, 'GET', '/api/profile');
}

function getCurrentCompany(token) {
  return request(token, 'GET', '/api/companies/current');
}

function updateCurrentCompany(token, body) {
  return request(token, 'PUT', '/api/companies/current', body);
}

// ─── Restaurant orders (Flow #2) ─────────────────────────────────────────────
function buildQuery(query = {}) {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value != null && String(value).trim() !== '') params.set(key, String(value));
  });
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function getKitchenOrders(token, query = {}) {
  return request(token, 'GET', `/api/pos/restaurant/orders/kitchen${buildQuery(query)}`);
}

function getReadyOrders(token, query = {}) {
  return request(token, 'GET', `/api/pos/restaurant/orders/ready${buildQuery(query)}`);
}

function listKitchenStations(token) {
  return request(token, 'GET', '/api/pos/restaurant/kitchen-stations');
}

function markRestaurantPreparing(token, orderId, body = {}) {
  return request(token, 'POST', `/api/pos/restaurant/orders/${orderId}/preparing`, body);
}

function markRestaurantReady(token, orderId, body = {}) {
  return request(token, 'POST', `/api/pos/restaurant/orders/${orderId}/ready`, body);
}

function markRestaurantPaid(token, orderId, body = {}) {
  return request(token, 'POST', `/api/pos/restaurant/orders/${orderId}/paid`, body);
}

function createRestaurantOrder(token, body) {
  return request(token, 'POST', '/api/pos/restaurant/orders', body);
}

function getNotifications(token, query = {}) {
  return request(token, 'GET', `/api/notifications${buildQuery(query)}`);
}

function addStockIn(token, payload) {
  return request(token, 'POST', '/api/warehouse/stock/in', payload);
}

function addStockOut(token, payload) {
  return request(token, 'POST', '/api/warehouse/stock/out', payload);
}

function listStockMovements(token, params = {}) {
  const query = new URLSearchParams();
  const src = params && typeof params === 'object' ? params : {};
  if (src.limit) query.set('limit', String(src.limit));
  if (src.page) query.set('page', String(src.page));
  if (src.type) query.set('type', String(src.type));
  if (src.productId) query.set('productId', String(src.productId));
  const qs = query.toString();
  return request(token, 'GET', `/api/warehouse/stock/movements${qs ? `?${qs}` : ''}`);
}

function getRecipe(token, menuProductId) {
  return request(token, 'GET', `/api/pos/recipes/${encodeURIComponent(menuProductId)}`);
}

function saveRecipe(token, menuProductId, payload) {
  return request(token, 'PUT', `/api/pos/recipes/${encodeURIComponent(menuProductId)}`, payload || {});
}

function deleteRecipe(token, menuProductId) {
  return request(token, 'DELETE', `/api/pos/recipes/${encodeURIComponent(menuProductId)}`);
}

function syncPosAccounts(token, body) {
  return request(token, 'POST', '/api/pos/accounts/sync', body || { records: [] });
}

function getPosAccountMappings(token) {
  return request(token, 'GET', '/api/pos/accounts/mappings');
}

function listSyncedPosAccounts(token, since, type) {
  const params = new URLSearchParams();
  if (since) params.set('since', since);
  if (type) params.set('type', type);
  const qs = params.size ? '?' + params.toString() : '';
  return request(token, 'GET', `/api/pos/accounts/synced${qs}`);
}

function listPurchases(token,params={}) {
  const query = new URLSearchParams(params).toString();
  return request(token,'GET','/api/pos/purchases' + (query ? '?' + query : ''));
}

// ─── Payment In / Out party lists — paginated warehouse API ─────────────────
// Both endpoints support search + page/limit and return per-party
// receivableBalance / payableBalance computed server-side.
function listCustomersPage(token, params = {}) {
  const qs = new URLSearchParams();
  for (const k of ['balanceFilter','pointsOnly','sortBy','sortOrder']) if (params[k]) qs.set(k,params[k]);
  if (params.search) qs.set('search', params.search);
  qs.set('page', params.page || 1);
  qs.set('limit', params.limit || 50);
  return request(token, 'GET', `/api/warehouse/customers?${qs}`);
}

function listSuppliersPage(token, params = {}) {
  const qs = new URLSearchParams();
  if (params.search) qs.set('search', params.search);
  qs.set('page', params.page || 1);
  qs.set('limit', params.limit || 50);
  return request(token, 'GET', `/api/warehouse/supplier?${qs}`);
}

function getWarehouseCustomer(token, id) {
  return request(token, 'GET', `/api/warehouse/customers/${encodeURIComponent(id)}`);
}

function getWarehouseSupplier(token, id) {
  return request(token, 'GET', `/api/warehouse/supplier/${encodeURIComponent(id)}`);
}

const ESTIMATE_BASES={estimate:'/api/pos/estimates',salesOrder:'/api/pos/sales-orders',deliveryNote:'/api/pos/delivery-notes'};

function estimateRequest(token, action, args) {
  const base=ESTIMATE_BASES[args.kind] || ESTIMATE_BASES.estimate;
  const payload={...args}; delete payload.kind;
  switch(action) {
    case 'config': return request(token,'GET',base+'/config');
    case 'list': return request(token,'GET',base+'?'+new URLSearchParams({status:payload.status||'all',...(payload.before?{before:payload.before}:{})}));
    case 'catalog': return request(token,'GET',base+'/catalog?'+new URLSearchParams({kind:payload.picker||'',q:payload.q||''}));
    case 'detail': return request(token,'GET',base+'/'+encodeURIComponent(payload.id));
    case 'create': return request(token,'POST',base,payload);
    case 'update': return request(token,'PUT',base+'/'+encodeURIComponent(payload.id),payload);
    case 'convert': return request(token,'POST',base+'/'+encodeURIComponent(payload.id)+'/convert',{paymentMethod:payload.paymentMethod});
    default: throw Error('Unknown estimate action.');
  }
}
module.exports = {
  estimateRequest,
  listPurchases,
  createPurchase: (token,body) => request(token,'POST','/api/pos/purchases',body),
  payPurchase: (token,body) => request(token,'POST','/api/pos/purchase-payments',body),
  listPurchasePayments: token => request(token,'GET','/api/pos/purchase-payments'),
  setActiveCompanyId,
  getActiveCompanyId,
  listTerminals,
  getCurrentShift,
  getShiftHistory,
  openShift,
  closeShift,
  suspendShift,
  resumeShift,
  recordCashFlow,
  searchProducts,
  recentSalePrices:(token,id,limit)=>request(token,'GET',`/api/pos/items/${encodeURIComponent(id)}/sale-prices${limit?`?limit=${encodeURIComponent(limit)}`:''}`),
  byBarcode,
  completeSale,
  holdSale,
  getHeldSales,
  deleteHeldSale,
  syncOfflineReturns,
  processReturn,
  getShiftReport,
  getDailyReport,
  verifyManager,
  getCategories,
  searchCustomers,
  createCustomer,
  getCustomer,
  getNextCustomerNumber,
  updateCustomer,
  getCustomerCreditInfo,
  listLocations,
  getReceiptSettings,
  getSalesPrintLayout,
  saveSalesPrintLayout,
  pullMasterData,
  partyLedger: (token,kind,id,version,pageQuery) => request(token,'GET',
    '/api/pos/ledger/'+kind+'/'+encodeURIComponent(id)+'?'+new URLSearchParams(pageQuery || {version})),
  checkCatalog: (token, body) => request(token, 'POST', '/api/pos/sync/master-data/check', body),
  pushMasterData,
  uploadProductPhoto(token, id, imageBase64) {
    return request(token, 'PUT', `/api/pos/products/${encodeURIComponent(id)}/image`, { imageBase64 });
  },
  publishMasterData,
  checkConnectivity,
  getProfile,
  getCurrentCompany,
  updateCurrentCompany,
  // POS Management APIs
  createTerminal,
  updateTerminal,
  deleteTerminal,
  reopenShift,
  listSales,
  getSale,
  getInvoiceSerial: token => request(token, 'GET', '/api/pos/invoice-serial'),
  saveInvoiceSerial: (token, body) => request(token, 'PUT', '/api/pos/invoice-serial', body),
  updateSale,
  voidSale,
  deleteSale,
  binRequest,
  moveItemToBin,
  setItemStatus,
  uploadLocalSale,
  convertToInvoice,
  getAuditLogs,
  saveReceiptSettings,
  getDocumentSettings,
  saveDocumentSettings,
  getPrintSettings,
  savePrintSettings,
  // Bulk-fetch helpers
  fetchAllProducts,
  fetchAllCategories,
  getKitchenOrders,
  getReadyOrders,
  listKitchenStations,
  markRestaurantPreparing,
  markRestaurantReady,
  markRestaurantPaid,
  createRestaurantOrder,
  getNotifications,
  fetchAllSuppliers,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  fetchAllCustomers,
  customerCredit: token => request(token, 'GET', '/api/warehouse/customers/pos-credit', null, AbortSignal.timeout(5000)),
  fetchTaxContext,
  setTaxEnabled,
  checkUserStatus,
  fetchSessionStatus,
  listCompanyUsers,
  updateCompanyUser,
  updateUserPermissions,
  createCompanyUser,
  addStockIn,
  addStockOut,
  listStockMovements,
  getRecipe,
  saveRecipe,
  deleteRecipe,
  syncPosAccounts,
  getPosAccountMappings,
  listSyncedPosAccounts,
  listCustomersPage,
  listSuppliersPage,
  getWarehouseCustomer,
  getWarehouseSupplier,
};
