
const masterSqlite = require('./master-sqlite.cjs');
const posApi = require('./pos-api.cjs');
const localDb = require('./local-db.cjs');
const config = require('./config.cjs');

async function checkOnline(accessToken) {
  const res = await posApi.checkConnectivity(accessToken);
  return { online: res.online === true, ...res };
}

function offlineResult(conn = {}) {
  const apiUrl = conn.apiUrl || config.resolveApiUrl();
  return {
    success: false,
    online: false,
    retryable: true,
    code: 'OFFLINE',
    apiUrl,
    message:
      conn.message ||
      `Cannot reach API at ${apiUrl}. Sync skipped.`,
  };
}

function supplierCloudPayload(row) {
  return {
    name: row.name || '',
    companyName: row.companyName || '',
    code: row.code || undefined,
    contactPerson: row.contactPerson || '',
    department: row.department || '',
    phone: row.phone || '',
    email: row.email || '',
    address: row.address || '',
    city: row.city || '',
    country: row.country || 'Pakistan',
    industry: row.industry || '',
    businessType: row.businessType || '',
    paymentTerms: row.paymentTerms || 'Net 30',
    currencyId: row.currencyId || null,
    status: row.status === 'inactive' || row.isActive === false ? 'inactive' : 'active',
  };
}

function unwrapSupplierBody(res) {
  const raw = res?.data;
  if (!raw) return null;
  if (raw.id || raw._id) return raw;
  if (raw.data && (raw.data.id || raw.data._id)) return raw.data;
  return raw;
}

async function pushPendingSuppliers(accessToken) {
  const pending = masterSqlite.listPendingSuppliers();
  if (!pending.length) {
    return { success: true, pushed: 0, failed: 0 };
  }
  let pushed = 0;
  let failed = 0;
  const errors = [];

  for (const row of pending) {
    const localId = row.id || row._id;
    try {
      if (row.isDeleted) {
        const isLocalOnly = String(localId).startsWith('local-supp-');
        if (!isLocalOnly) {
          const del = await posApi.deleteSupplier(accessToken, localId);
          if (!del.success && del.status !== 404) {
            masterSqlite.markSupplierFailed(localId);
            failed += 1;
            errors.push(del.message || `Delete failed for ${row.name}`);
            continue;
          }
        }
        masterSqlite.markSupplierCloudSynced(localId, localId);
        pushed += 1;
        continue;
      }

      const body = supplierCloudPayload(row);
      const isLocalOnly = String(localId).startsWith('local-supp-');
      let res;
      if (isLocalOnly) {
        // Avoid sending a client-only code that may collide; let cloud generate if empty.
        if (!body.code) delete body.code;
        res = await posApi.createSupplier(accessToken, body);
      } else {
        res = await posApi.updateSupplier(accessToken, localId, body);
        // If cloud never saw this id, fall back to create.
        if (!res.success && (res.status === 404 || /not found/i.test(String(res.message || '')))) {
          res = await posApi.createSupplier(accessToken, body);
        }
      }

      if (!res.success) {
        masterSqlite.markSupplierFailed(localId);
        failed += 1;
        errors.push(res.message || `Failed to sync ${row.name}`);
        continue;
      }

      const cloud = unwrapSupplierBody(res);
      const cloudId = cloud?.id || cloud?._id || (!isLocalOnly ? localId : null);
      if (!cloudId) {
        masterSqlite.markSupplierFailed(localId);
        failed += 1;
        errors.push(`No cloud id returned for ${row.name}`);
        continue;
      }
      masterSqlite.markSupplierCloudSynced(localId, cloudId, cloud);
      pushed += 1;
    } catch (err) {
      masterSqlite.markSupplierFailed(localId);
      failed += 1;
      errors.push(err.message || String(err));
    }
  }

  return {
    success: failed === 0,
    pushed,
    failed,
    message: errors.length ? errors.slice(0, 3).join('; ') : undefined,
  };
}

function stockMovementPushPayload(row) {
  const extra = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const reference = String(extra.reference || row.reference || '').trim();
  if (row.type === 'stock_out') {
    return {
      productId: row.productId,
      quantity: Number(extra.quantity ?? row.quantity) || 0,
      unitCost: Number(extra.unitCost ?? row.unitCost) || 0,
      stockOutReason: extra.stockOutReason || row.sourceReason || 'physical_adjustment_out',
      reason: extra.stockOutReason || row.sourceReason || 'physical_adjustment_out',
      reference,
      notes: extra.notes || row.notes || '',
    };
  }
  return {
    productId: row.productId,
    quantity: Number(extra.quantity ?? extra.enteredQuantity ?? row.quantity) || 0,
    unitCost: Number(extra.unitCost ?? row.unitCost) || 0,
    stockType: extra.stockType || row.stockType || 'bulk',
    stockSourceReason: extra.stockSourceReason || row.sourceReason || 'physical_adjustment_in',
    supplierId: extra.supplierId || row.supplierId || null,
    supplierName: extra.supplierName || row.supplierName || null,
    reference,
    notes: extra.notes || row.notes || '',
    boxCount: extra.boxCount,
    piecesPerBox: extra.piecesPerBox,
    unitName: extra.unitName || row.unit || null,
    conversionFactor: extra.conversionFactor,
    locationId: extra.locationId || null,
    idempotencyKey: extra.idempotencyKey || `pos-stock-${row.id}`,
    batchNumber: extra.batchNumber || null,
    expiryDate: extra.expiryDate || null,
  };
}

async function pushPendingStockMovements(accessToken) {
  const pending = masterSqlite.listPendingStockMovements();
  if (!pending.length) return { success: true, pushed: 0, failed: 0 };
  let pushed = 0;
  let failed = 0;
  const errors = [];
  for (const row of pending) {
    try {
      const body = stockMovementPushPayload(row);
      const res = row.type === 'stock_out'
        ? await posApi.addStockOut(accessToken, body)
        : await posApi.addStockIn(accessToken, body);
      if (!res.success) {
        masterSqlite.markStockMovementFailed(row.id);
        failed += 1;
        errors.push(res.message || `Stock ${row.type} failed for ${row.productName}`);
        continue;
      }
      masterSqlite.markStockMovementSynced(row.id);
      pushed += 1;
    } catch (err) {
      masterSqlite.markStockMovementFailed(row.id);
      failed += 1;
      errors.push(err.message || String(err));
    }
  }
  return {
    success: failed === 0,
    pushed,
    failed,
    message: errors.length ? errors.slice(0, 3).join('; ') : undefined,
  };
}

async function pushPendingCatalog(accessToken) {
  const company = posApi.getActiveCompanyId();
  let pending = masterSqlite.listPendingSync();
  const total =
    pending.categories.length + pending.subcategories.length + pending.products.length;
  const pendingSuppliers = masterSqlite.listPendingSuppliers();
  const pendingStock = masterSqlite.listPendingStockMovements();
  if (!total && !pendingSuppliers.length && !pendingStock.length && !masterSqlite.pendingPhotoIds().length) {
    return {
      success: true,
      pushed: false,
      summary: { categories: 0, subcategories: 0, products: 0, suppliers: 0, stockMovements: 0, failed: 0 },
    };
  }

  const stockPush = await pushPendingStockMovements(accessToken);
  if (!stockPush.success) {
    return {
      success: false,
      retryable: true,
      code: 'STOCK_PUSH_FAILED',
      message: stockPush.message || 'Failed to upload local stock changes to the cloud',
      summary: { categories: 0, subcategories: 0, products: 0, suppliers: 0, stockMovements: stockPush.pushed || 0, failed: stockPush.failed || 0 },
    };
  }

  let catalogSummary = { categories: 0, subcategories: 0, products: 0, failed: 0 };
  let mapping = {};

  const suppPush = await pushPendingSuppliers(accessToken);
  if (suppPush.pushed) pending = masterSqlite.listPendingSync();

  if (total) {
    const res = await posApi.pushMasterData(accessToken, pending);
    if (!res.success) {
      return {
        success: false,
        retryable: res.retryable !== false && res.status !== 401,
        status: res.status,
        code: res.code || 'PUSH_FAILED',
        message: res.message || 'Failed to upload local changes to the cloud',
      };
    }

    const data = res.data || { pushed: [], mapping: {} };
    masterSqlite.markSynced(data, pending);
    if (Array.isArray(data?.pushed?.failed)) masterSqlite.markFailed(data.pushed.failed);
    masterSqlite.reloadFromDisk();
    catalogSummary = data.summary || data.pushed || catalogSummary;
    mapping = data.mapping || {};
  }

  // Upload separately after id mapping so new items use their real cloud id.
  let photos = 0;
  const errors = [];
  const changedCompany = { success: false, message: 'Company changed during photo sync' };
  if (company !== posApi.getActiveCompanyId()) return changedCompany;
  for (const id of masterSqlite.pendingPhotoIds()) {
    const job = masterSqlite.pendingPhotoById(id);
    if (!job) continue;
    const base64 = job.image.split(',')[1];
    if (!base64 || Buffer.byteLength(base64, 'base64') > 5 * 1024 * 1024) {
      errors.push(`${job.name}: invalid photo or larger than 5 MB`);
      continue;
    }
    const res = await posApi.uploadProductPhoto(accessToken, id, base64);
    if (company !== posApi.getActiveCompanyId()) return changedCompany;
    if (!res.success || !res.data?.url) {
      errors.push(`${job.name}: ${res.message || 'missing photo URL'}`);
      continue;
    }
    masterSqlite.finishPhoto(id, job.image, res.data.url);
    photos++;
  }
  if (errors.length) return {
    success: false, code: 'PHOTO_PUSH_FAILED',
    message: `${errors.length} photo(s) pending. ${errors[0]}`,
    summary: { ...catalogSummary, photos, failed: errors.length + (catalogSummary.failed || 0) },
  };
  if (!suppPush.success && !total) {
    return {
      success: false,
      retryable: true,
      code: 'SUPPLIER_PUSH_FAILED',
      message: suppPush.message || 'Failed to upload local suppliers to the cloud',
      summary: { ...catalogSummary, suppliers: suppPush.pushed || 0, stockMovements: stockPush.pushed || 0, failed: suppPush.failed || 0 },
    };
  }

  return {
    success: true,
    pushed: true,
    mapping,
    summary: {
      ...catalogSummary, photos,
      suppliers: suppPush.pushed || 0,
      stockMovements: stockPush.pushed || 0,
      failed: (catalogSummary.failed || 0) + (suppPush.failed || 0) + (stockPush.failed || 0),
    },
    supplierPush: suppPush,
    stockPush,
  };
}

async function syncMasterData(accessToken, locationId, opts = {}) {
  if (opts.push !== false) {
    const conn = await checkOnline(accessToken);
    if (!conn.online) return offlineResult(conn);
    const pushed = await pushPendingCatalog(accessToken);
    if (!pushed.success) return pushed;
  }

  const cursor = masterSqlite.getCursor() || '';
  const company = posApi.getActiveCompanyId();
  const check = await posApi.checkCatalog(accessToken, { cursor });
  if (!check.success) return check;
  const { changes: manifest, nextCursor } = check.data || {};
  const changes = {};
  let pages = 0;
  const incomplete = { success: false, retryable: true, message: 'Incomplete catalog check' };
  if (!nextCursor || company !== posApi.getActiveCompanyId()) return incomplete;
  for (const table of ['categories', 'subcategories', 'products', 'customers', 'suppliers']) {
    if (!Array.isArray(manifest?.[table])) return incomplete;
    const missing = masterSqlite.missingVersions(table, manifest[table]);
    changes[table] = missing.length;
    for (let i = 0; i < missing.length; i += 200) {
      const ids = missing.slice(i, i + 200);
      const res = await posApi.checkCatalog(accessToken, { table, ids });
      if (!res.success) return res;
      if (company !== posApi.getActiveCompanyId() || !Array.isArray(res.data)
          || !ids.every(id => res.data.some(row => row.id === id))) return incomplete;
      masterSqlite.applyPage({
        [table]: res.data.map(row => ({ ...row, syncStatus: 'SYNCED' })),
      });
      pages++;
    }
  }
  if (changes.customers) localDb.saveCustomers(masterSqlite.searchCustomers({ limit: -1 }));
  masterSqlite.applyPage({ nextCursor });
  return { success: true, changes, pages, cursor: nextCursor, counts: masterSqlite.counts() };
}

async function refreshCatalog(accessToken, locationId, opts = {}) {
  const conn = await checkOnline(accessToken);
  if (!conn.online) return offlineResult(conn);
  const result = await syncMasterData(accessToken, locationId, opts);
  if (!result.success) return result;
  const tree = masterSqlite.getCategoryTree();
  return { ...result, refreshed: true, data: tree, tree };
}

async function syncBidirectional(accessToken, opts = {}) {
  const push = await pushPendingCatalog(accessToken);
  if (!push.success) return push;
  const pull = await syncMasterData(accessToken, '', { push: false });
  return { ...push, ...pull, pendingAfter: masterSqlite.pendingCounts() };
}

module.exports = { syncMasterData, refreshCatalog, syncBidirectional, checkOnline, pushPendingCatalog };
