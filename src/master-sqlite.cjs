
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config.cjs');

let SQL = null;
let db = null;
let dbFile = '';
let activeCompanyId = '';

function persist() {
  if (!db || !dbFile) return;
  const data = Buffer.from(db.export());
  fs.writeFileSync(dbFile, data);
}

function reloadFromDisk() {
  persist();
  if (!SQL || !dbFile || !fs.existsSync(dbFile)) return;
  try { db.close(); } catch { /* ignore */ }
  db = new SQL.Database(fs.readFileSync(dbFile));
}

function reloadFromDiskSafe() {
  if (!SQL || !dbFile || !fs.existsSync(dbFile)) return false;
  try { db.close(); } catch { /* ignore */ }
  try {
    db = new SQL.Database(fs.readFileSync(dbFile));
    return true;
  } catch {
    return false;
  }
}

function run(sql, params = []) {
  if (!db) throw new Error('Local catalog database is not open');
  db.run(sql, params);
}

function all(sql, params = []) {
  if (!db) throw new Error('Local catalog database is not open');
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function get(sql, params = []) {
  return all(sql, params)[0] || null;
}

function migrate() {
  db.run(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parent_id TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT,
      sync_id TEXT,
      sync_status TEXT DEFAULT 'PENDING',
      last_synced_at TEXT
    );
    CREATE TABLE IF NOT EXISTS subcategories (
      id TEXT PRIMARY KEY,
      category_id TEXT NOT NULL,
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT,
      sync_id TEXT,
      sync_status TEXT DEFAULT 'PENDING',
      last_synced_at TEXT
    );
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      category_id TEXT,
      subcategory_id TEXT,
      name TEXT NOT NULL,
      sku TEXT,
      barcode TEXT,
      price REAL NOT NULL DEFAULT 0,
      tax_rate REAL DEFAULT 0,
      tax_type TEXT,
      current_stock REAL DEFAULT 0,
      image TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT,
      sync_id TEXT,
      sync_status TEXT DEFAULT 'PENDING',
      last_synced_at TEXT
    );
    CREATE TABLE IF NOT EXISTS sync_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_sales (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_returns (
      id TEXT PRIMARY KEY,
      sale_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock_movements (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      product_name TEXT NOT NULL,
      type TEXT NOT NULL,
      quantity REAL NOT NULL,
      previous_stock REAL NOT NULL DEFAULT 0,
      new_stock REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'Pcs',
      unit_cost REAL DEFAULT 0,
      total_cost REAL DEFAULT 0,
      stock_type TEXT NOT NULL DEFAULT 'bulk',
      reason TEXT NOT NULL,
      supplier_id TEXT,
      supplier_name TEXT,
      reference TEXT,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'Completed',
      sync_status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_type ON stock_movements(type);
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      company_name TEXT,
      customer_type TEXT,
      payload TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      company_name TEXT,
      payload TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS customer_ledger (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      type TEXT NOT NULL,
      points REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      reference TEXT,
      note TEXT,
      created_by TEXT,
      sync_status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS historical_ledger (
      id TEXT PRIMARY KEY,
      legacy_party_id TEXT NOT NULL,
      party_kind TEXT NOT NULL,
      party_id TEXT,
      legacy_txn_id TEXT NOT NULL,
      txn_date TEXT NOT NULL,
      type TEXT NOT NULL,
      ref_no TEXT,
      debit REAL NOT NULL DEFAULT 0,
      credit REAL NOT NULL DEFAULT 0,
      running_balance REAL NOT NULL DEFAULT 0,
      description TEXT,
      UNIQUE(legacy_party_id, legacy_txn_id)
    );
    CREATE TABLE IF NOT EXISTS historical_parties (
      legacy_party_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      phone TEXT,
      address TEXT,
      credit_limit REAL,
      balance REAL NOT NULL DEFAULT 0,
      party_id TEXT,
      supplier_id TEXT
    );
    CREATE TABLE IF NOT EXISTS historical_items (item_id TEXT PRIMARY KEY, item_name TEXT NOT NULL, unit_price REAL, purchase_price REAL, base_unit_id TEXT);
    CREATE TABLE IF NOT EXISTS historical_lines (line_id TEXT PRIMARY KEY, txn_id TEXT NOT NULL, item_id TEXT, item_name TEXT, quantity REAL, unit_price REAL, line_total REAL, tax REAL, discount REAL, unit_id TEXT);
    CREATE INDEX IF NOT EXISTS idx_historical_lines_txn ON historical_lines(txn_id);
    CREATE INDEX IF NOT EXISTS idx_historical_ledger_party ON historical_ledger(party_id, party_kind, txn_date);
    CREATE INDEX IF NOT EXISTS idx_customer_ledger_customer ON customer_ledger(customer_id);
    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
    CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name);
    CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
    CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku);
    CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
    CREATE INDEX IF NOT EXISTS idx_products_cat ON products(category_id);
  `);
}

function sanitizeCompanyId(companyId) {
  return String(companyId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function companyDataDir(userDataPath, companyId) {
  if (!companyId) return userDataPath;
  const dir = path.join(userDataPath, 'companies', sanitizeCompanyId(companyId));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function migrateLegacySqlite(userDataPath, companyId, targetDbFile) {
  if (!companyId || fs.existsSync(targetDbFile)) return;
  const marker = path.join(userDataPath, 'legacy_local_migrated.json');
  const legacyFile = path.join(userDataPath, 'pos-master.sqlite');
  if (!fs.existsSync(legacyFile)) return;
  if (fs.existsSync(marker)) {
    try {
      const info = JSON.parse(fs.readFileSync(marker, 'utf8'));
      if (String(info.companyId) !== String(companyId)) return;
    } catch {
      return;
    }
  }
  fs.copyFileSync(legacyFile, targetDbFile);
  console.log('[sqlite] copied legacy catalog into company scope', companyId);
}

async function close() {
  if (!db) return;
  try {
    persist();
  } catch {
    /* ignore */
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
  db = null;
  activeCompanyId = '';
}

function getActiveCompanyId() {
  return activeCompanyId;
}

function isOpenForCompany(companyId) {
  if (!db) return false;
  const next = sanitizeCompanyId(companyId || '_default');
  return activeCompanyId === next;
}

async function open(userDataPath, options = {}) {
  const companyId = options?.companyId ? String(options.companyId).trim() : '_default';
  const dataDir = companyDataDir(userDataPath, companyId);
  const nextDbFile = path.join(dataDir, 'pos-master.sqlite');
  const nextScope = sanitizeCompanyId(companyId);

  if (db && dbFile === nextDbFile && activeCompanyId === nextScope) return;

  await close();

  if (!SQL) {
    const initSqlJs = require('sql.js');
    const wasmDir = path.join(path.dirname(require.resolve('sql.js/package.json')), 'dist');
    SQL = await initSqlJs({
      locateFile: (file) => path.join(wasmDir, file),
    });
  }

  dbFile = nextDbFile;
  migrateLegacySqlite(userDataPath, companyId, dbFile);

  if (fs.existsSync(dbFile)) {
    db = new SQL.Database(fs.readFileSync(dbFile));
  } else {
    db = new SQL.Database();
  }
  migrate();
  addColumnIfMissing('products', 'image', 'TEXT');
  addColumnIfMissing('products', 'uploaded_photo_url', 'TEXT');
  addColumnIfMissing('categories', 'code', 'TEXT');
  addColumnIfMissing('categories', 'description', 'TEXT');
  addColumnIfMissing('categories', 'image', 'TEXT');
  addColumnIfMissing('subcategories', 'code', 'TEXT');
  addColumnIfMissing('subcategories', 'description', 'TEXT');
  addColumnIfMissing('subcategories', 'image', 'TEXT');
  addColumnIfMissing('products', 'cost_price', 'REAL');
  addColumnIfMissing('products', 'payload', 'TEXT');
  addColumnIfMissing('products', 'description', 'TEXT');
  addColumnIfMissing('categories', 'sync_id', 'TEXT');
  addColumnIfMissing('categories', 'sync_status', 'TEXT');
  addColumnIfMissing('categories', 'last_synced_at', 'TEXT');
  addColumnIfMissing('subcategories', 'sync_id', 'TEXT');
  addColumnIfMissing('subcategories', 'sync_status', 'TEXT');
  addColumnIfMissing('subcategories', 'last_synced_at', 'TEXT');
  addColumnIfMissing('products', 'sync_id', 'TEXT');
  addColumnIfMissing('products', 'sync_status', 'TEXT');
  addColumnIfMissing('products', 'last_synced_at', 'TEXT');
  addColumnIfMissing('products', 'stock_unit_name', 'TEXT');
  addColumnIfMissing('suppliers', 'sync_id', 'TEXT');
  addColumnIfMissing('suppliers', 'sync_status', 'TEXT');
  addColumnIfMissing('suppliers', 'last_synced_at', 'TEXT');
  addColumnIfMissing('stock_movements', 'source_reason', 'TEXT');
  addColumnIfMissing('stock_movements', 'payload', 'TEXT');
  // resolveSyncId runs once per incoming record, including full catalog refreshes.
  for (const table of ['products', 'categories', 'subcategories', 'suppliers']) {
    run(`CREATE INDEX IF NOT EXISTS idx_${table}_sync_id ON ${table}(sync_id)`);
  }
  // Ensure existing rows are treated as synced (they originate from the cloud).
  run(`UPDATE categories SET sync_status = 'SYNCED' WHERE sync_status IS NULL`);
  run(`UPDATE subcategories SET sync_status = 'SYNCED' WHERE sync_status IS NULL`);
  run(`UPDATE products SET sync_status = 'SYNCED' WHERE sync_status IS NULL`);
  run(`UPDATE suppliers SET sync_status = 'SYNCED' WHERE sync_status IS NULL`);
  repairDuplicateAndMissingSyncIds();
  persist();
  activeCompanyId = nextScope;
}

function isOpen() {
  return Boolean(db);
}

async function switchCompany(userDataPath, companyId) {
  await open(userDataPath, { companyId });
}

function addColumnIfMissing(table, column, type) {
  const cols = all(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => String(c.name).toLowerCase() === String(column).toLowerCase())) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

function resolveMediaUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value) || value.startsWith('data:')) return value;
  if (value.startsWith('//')) return `https:${value}`;
  const base = config.resolveApiUrl();
  if (value.startsWith('/')) return `${base}${value}`;
  return `${base}/${value}`;
}

function pickImage(row) {
  if (!row || typeof row !== 'object') return '';
  const first = Array.isArray(row.images) ? row.images[0] : '';
  return resolveMediaUrl(row.image || row.mainImage || row.imageUrl || first || '');
}

function getCursor() {
  const row = get('SELECT value FROM sync_state WHERE key = ?', ['master_cursor_product_status_v1']);
  return row?.value || null;
}

function setCursor(cursor) {
  run(
    `INSERT INTO sync_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ['master_cursor_product_status_v1', cursor || '']
  );
}

function resolveSyncId(table, syncId, fallbackId) {
  if (!syncId) return fallbackId;
  const bySync = get(`SELECT id FROM ${table} WHERE sync_id = ? AND is_deleted = 0`, [syncId]);
  return bySync ? bySync.id : fallbackId;
}

function categoryImageOf(row = {}) {
  return resolveMediaUrl(row.mainImage || row.image || row.imageUrl || '');
}

function upsertCategory(row) {
  const parentId = row.parentId || row.categoryId || null;
  if (parentId) {
    upsertSubcategory({ ...row, categoryId: parentId });
    return;
  }
  const id = resolveSyncId('categories', row.syncId, row.id);
  const syncStatus = row.syncStatus && row.syncStatus !== 'SYNCED' ? row.syncStatus : 'SYNCED';
  // Category images are POS-local only. Sync must never wipe them.
  // Local saveCategory sets image via explicit UPDATE after upsert.
  const localImageUpdate = row._localImageUpdate === true;
  const image = localImageUpdate ? (categoryImageOf(row) || null) : null;
  const existing = get('SELECT image FROM categories WHERE id = ?', [id]);
  const insertImage = localImageUpdate
    ? image
    : (existing?.image || categoryImageOf(row) || null);
  run(
    `INSERT INTO categories (id, name, parent_id, code, description, image, is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       parent_id = excluded.parent_id,
       code = COALESCE(excluded.code, categories.code),
       description = COALESCE(excluded.description, categories.description),
       is_active = excluded.is_active,
       is_deleted = excluded.is_deleted,
       updated_at = excluded.updated_at,
       sync_id = COALESCE(categories.sync_id, excluded.sync_id),
       sync_status = excluded.sync_status,
       last_synced_at = COALESCE(excluded.last_synced_at, categories.last_synced_at)`,
    [
      id,
      row.name || '',
      null,
      row.code || null,
      row.description || null,
      insertImage,
      row.isActive === false || row.isDeleted ? 0 : 1,
      row.isDeleted ? 1 : 0,
      row.updatedAt || new Date().toISOString(),
      row.syncId || null,
      syncStatus,
      row.lastSyncedAt || (syncStatus === 'SYNCED' ? new Date().toISOString() : null),
    ]
  );
  if (localImageUpdate) {
    run(`UPDATE categories SET image = ? WHERE id = ?`, [image, id]);
  }
}

function upsertSubcategory(row) {
  const id = resolveSyncId('subcategories', row.syncId, row.id);
  const syncStatus = row.syncStatus && row.syncStatus !== 'SYNCED' ? row.syncStatus : 'SYNCED';
  const localImageUpdate = row._localImageUpdate === true;
  const image = localImageUpdate ? (categoryImageOf(row) || null) : null;
  const existing = get('SELECT image FROM subcategories WHERE id = ?', [id]);
  const insertImage = localImageUpdate
    ? image
    : (existing?.image || categoryImageOf(row) || null);
  run(
    `INSERT INTO subcategories (id, category_id, name, code, description, image, is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       category_id = excluded.category_id,
       name = excluded.name,
       code = COALESCE(excluded.code, subcategories.code),
       description = COALESCE(excluded.description, subcategories.description),
       is_active = excluded.is_active,
       is_deleted = excluded.is_deleted,
       updated_at = excluded.updated_at,
       sync_id = COALESCE(subcategories.sync_id, excluded.sync_id),
       sync_status = excluded.sync_status,
       last_synced_at = COALESCE(excluded.last_synced_at, subcategories.last_synced_at)`,
    [
      id,
      row.categoryId || '',
      row.name || '',
      row.code || null,
      row.description || null,
      insertImage,
      row.isActive === false || row.isDeleted ? 0 : 1,
      row.isDeleted ? 1 : 0,
      row.updatedAt || new Date().toISOString(),
      row.syncId || null,
      syncStatus,
      row.lastSyncedAt || (syncStatus === 'SYNCED' ? new Date().toISOString() : null),
    ]
  );
  if (localImageUpdate) {
    run(`UPDATE subcategories SET image = ? WHERE id = ?`, [image, id]);
  }
}

function parseJson(value, fallback) {
  if (value && typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value || '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function toPayloadJson(row) {
  if (typeof row.payload === 'string' && row.payload.trim()) return row.payload;
  const copy = { ...row };
  delete copy.payload;
  try {
    return JSON.stringify(copy);
  } catch {
    return '{}';
  }
}

function mergeRestaurantProductFields(prevPayload = {}, row = {}) {
  const prevType = String(prevPayload.itemType || '').toUpperCase();
  const incType = String(row.itemType || '').toUpperCase();
  const special = ['MENU_ITEM', 'INGREDIENT', 'MODIFIER'];
  // Prefer explicit non-default type from either side; never let a lean READY_ITEM sync wipe MENU_ITEM
  let itemType = 'READY_ITEM';
  if (special.includes(incType)) itemType = incType;
  else if (special.includes(prevType)) itemType = prevType;
  else if (incType) itemType = incType;
  else if (prevType) itemType = prevType;

  let trackInventory;
  if (row.trackInventory !== undefined && row.trackInventory !== null) {
    trackInventory = row.trackInventory !== false;
  } else if (prevPayload.trackInventory !== undefined) {
    trackInventory = prevPayload.trackInventory !== false;
  } else {
    trackInventory = itemType !== 'MENU_ITEM' && itemType !== 'MODIFIER';
  }
  // MENU_ITEM / MODIFIER should not track own stock even if lean sync says true
  if (itemType === 'MENU_ITEM' || itemType === 'MODIFIER') trackInventory = false;

  let showInPos;
  if (row.showInPos !== undefined && row.showInPos !== null) {
    showInPos = row.showInPos !== false;
  } else if (prevPayload.showInPos !== undefined) {
    showInPos = prevPayload.showInPos !== false;
  } else {
    showInPos = itemType !== 'INGREDIENT';
  }
  if (itemType === 'INGREDIENT' && row.showInPos === undefined) showInPos = false;

  const salesUnit =
    row.salesUnitName || row.salesUnit || prevPayload.salesUnitName || prevPayload.salesUnit || null;
  const stockUnit =
    row.stockUnitName || row.stockUnit || prevPayload.stockUnitName || prevPayload.stockUnit || salesUnit || 'Pcs';
  const allowFractionalQty =
    row.allowFractionalQty !== undefined
      ? Boolean(row.allowFractionalQty)
      : Boolean(prevPayload.allowFractionalQty);

  return {
    itemType,
    trackInventory,
    showInPos,
    salesUnitName: salesUnit || stockUnit,
    salesUnit: salesUnit || stockUnit,
    stockUnitName: stockUnit,
    stockUnit,
    allowFractionalQty,
  };
}

function nonEmptyImage(...candidates) {
  for (const c of candidates) {
    const v = typeof c === 'string' ? c.trim() : '';
    if (v) return v;
  }
  return '';
}

function upsertProduct(row, fromCloud = false) {
  const idValue = row.id || row._id;
  if (!idValue) return;
  const id = resolveSyncId('products', row.syncId, idValue);
  const syncStatus = row.syncStatus && row.syncStatus !== 'SYNCED' ? row.syncStatus : 'SYNCED';
  const hasCostKey = Object.prototype.hasOwnProperty.call(row, 'costPrice')
    || Object.prototype.hasOwnProperty.call(row, 'cost_price')
    || Object.prototype.hasOwnProperty.call(row, 'landingCost');
  const existing = get('SELECT cost_price, payload, image, uploaded_photo_url, sync_status FROM products WHERE id = ?', [id]);
  if (fromCloud && !row.isDeleted && ['PENDING', 'FAILED', 'LOCAL'].includes(existing?.sync_status)) return;
  const incomingCost = Number(row.costPrice ?? row.cost_price ?? row.landingCost ?? 0);
  // Don't wipe a known cost when a lean sync payload omits pricing
  const costPrice = hasCostKey
    ? incomingCost
    : Number(existing?.cost_price ?? incomingCost ?? 0);
  const prevPayload = parseJson(existing?.payload, {});
  const restaurantFields = mergeRestaurantProductFields(prevPayload, row);
  const incomingImage = nonEmptyImage(pickImage(row), row.mainImage, row.image);
  // Keep offline bytes until the photo is acknowledged, or while cloud points to the same photo.
  const keepOffline = fromCloud && existing?.image?.startsWith('data:image/') &&
    (!existing.uploaded_photo_url || existing.uploaded_photo_url === incomingImage);
  const keptImage = keepOffline ? existing.image :
    incomingImage || nonEmptyImage(existing?.image, prevPayload.mainImage, prevPayload.image);
  const payloadObj = {
    ...prevPayload,
    ...row,
    ...restaurantFields,
    costPrice,
    sellingPrice: Number(row.price ?? row.sellingPrice ?? prevPayload.sellingPrice ?? 0),
    mainImage: keptImage || prevPayload.mainImage || '',
    image: keptImage || prevPayload.image || '',
    images: Array.isArray(row.images) && row.images.length
      ? row.images
      : (Array.isArray(prevPayload.images) ? prevPayload.images : (keptImage ? [keptImage] : [])),
  };
  delete payloadObj.payload;
  run(
    `INSERT INTO products (
        id, category_id, subcategory_id, name, sku, barcode, price,
        tax_rate, tax_type, current_stock, image, description, cost_price, payload,
        is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at, stock_unit_name
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       category_id = excluded.category_id,
       subcategory_id = excluded.subcategory_id,
       name = excluded.name,
       sku = excluded.sku,
       barcode = excluded.barcode,
       price = excluded.price,
       tax_rate = excluded.tax_rate,
       tax_type = excluded.tax_type,
       current_stock = excluded.current_stock,
       uploaded_photo_url = CASE WHEN excluded.image = products.image THEN products.uploaded_photo_url END,
       image = CASE
         WHEN excluded.image IS NOT NULL AND TRIM(excluded.image) != '' THEN excluded.image
         ELSE products.image
       END,
       description = excluded.description,
       cost_price = excluded.cost_price,
       payload = excluded.payload,
       is_active = excluded.is_active,
       is_deleted = excluded.is_deleted,
       updated_at = excluded.updated_at,
       sync_id = COALESCE(products.sync_id, excluded.sync_id),
       sync_status = CASE
         WHEN products.sync_status IN ('PENDING', 'FAILED')
              AND (excluded.sync_id IS NULL OR products.sync_id IS NULL OR products.sync_id <> excluded.sync_id)
         THEN products.sync_status
         ELSE excluded.sync_status
       END,
       last_synced_at = COALESCE(excluded.last_synced_at, products.last_synced_at),
       stock_unit_name = COALESCE(NULLIF(TRIM(excluded.stock_unit_name), ''), products.stock_unit_name)`,
    [
      id,
      row.categoryId || row.category?.id || null,
      row.subcategoryId || row.subCategoryId || null,
      row.name || '',
      row.sku || '',
      row.barcode || row.barcodeNumber || '',
      Number(row.price ?? row.sellingPrice ?? 0),
      Number(row.taxRate ?? 0),
      row.taxType || row.taxTypeName || 'Exclusive',
      Number(row.currentStock ?? row.availableStock ?? 0),
      keptImage || null,
      row.description || '',
      costPrice,
      JSON.stringify(payloadObj),
      row.isActive === false || row.isDeleted ? 0 : 1,
      row.isDeleted ? 1 : 0,
      row.updatedAt || new Date().toISOString(),
      row.syncId || null,
      syncStatus,
      row.lastSyncedAt || (syncStatus === 'SYNCED' ? new Date().toISOString() : null),
      row.stockUnitName || row.stockUnit || 'Pcs',
    ]
  );
}

function upsertSupplier(row) {
  const id = row.id || row._id;
  if (!id) return;
  const name = row.name || row.companyName || '';
  if (!name) return;
  const existing = get('SELECT sync_status, sync_id, payload FROM suppliers WHERE id = ?', [id]);
  // Keep unsynced local edits — cloud pull must not overwrite PENDING/FAILED rows.
  if (
    existing
    && (existing.sync_status === 'PENDING' || existing.sync_status === 'FAILED')
    && row.syncStatus !== 'PENDING'
    && row.syncStatus !== 'FAILED'
    && !row._forceCloudOverwrite
  ) {
    return;
  }
  const inactive = row.isActive === false || row.isDeleted || String(row.status || '').toLowerCase() === 'inactive';
  const rawSync = String(row.syncStatus || '').toUpperCase();
  const syncStatus = rawSync === 'PENDING' || rawSync === 'FAILED' ? rawSync : 'SYNCED';
  const syncId = String(row.syncId || existing?.sync_id || crypto.randomUUID()).trim();
  const payloadObj = { ...(parseJson(existing?.payload, {})), ...row };
  delete payloadObj.payload;
  delete payloadObj._forceCloudOverwrite;
  const lastSyncedAt = row.lastSyncedAt
    || (syncStatus === 'SYNCED' ? new Date().toISOString() : null);
  run(
    `INSERT INTO suppliers (
        id, name, phone, email, company_name, payload,
        is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       phone = excluded.phone,
       email = excluded.email,
       company_name = excluded.company_name,
       payload = excluded.payload,
       is_active = excluded.is_active,
       is_deleted = excluded.is_deleted,
       updated_at = excluded.updated_at,
       sync_id = COALESCE(suppliers.sync_id, excluded.sync_id),
       sync_status = excluded.sync_status,
       last_synced_at = COALESCE(excluded.last_synced_at, suppliers.last_synced_at)`,
    [
      id,
      name,
      row.phone || row.mobile || '',
      row.email || '',
      row.companyName || row.company || '',
      JSON.stringify(payloadObj),
      inactive ? 0 : 1,
      row.isDeleted ? 1 : 0,
      row.updatedAt || new Date().toISOString(),
      syncId,
      syncStatus,
      lastSyncedAt,
    ]
  );
}

function mapSupplierRow(row) {
  let extra = {};
  try { extra = JSON.parse(row.payload || '{}'); } catch { extra = {}; }
  const isActive = row.is_active === 1;
  return {
    ...extra,
    id: row.id,
    _id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    companyName: row.company_name,
    isActive,
    status: isActive ? 'active' : 'inactive',
    syncId: row.sync_id || extra.syncId || null,
    syncStatus: row.sync_status || 'SYNCED',
    isDeleted: row.is_deleted === 1,
    updatedAt: row.updated_at || extra.updatedAt || null,
  };
}

function listSuppliers(opts = {}) {
  const includeInactive = opts.includeInactive === true;
  const includeDeleted = opts.includeDeleted === true;
  let sql = 'SELECT * FROM suppliers WHERE 1=1';
  if (!includeDeleted) sql += ' AND is_deleted = 0';
  if (!includeInactive) sql += ' AND is_active = 1';
  sql += ' ORDER BY name';
  return all(sql).map(mapSupplierRow);
}

function saveSupplier(payload = {}) {
  const name = String(payload.name || '').trim();
  if (!name) return { success: false, message: 'Supplier name is required' };
  const prevId = payload.id || payload._id || null;
  const prev = prevId ? get('SELECT * FROM suppliers WHERE id = ?', [prevId]) : null;
  const id = prevId || `local-supp-${crypto.randomUUID()}`;
  const syncId = String(payload.syncId || prev?.sync_id || crypto.randomUUID()).trim();
  const status = String(payload.status || (payload.isActive === false ? 'inactive' : 'active')).toLowerCase();
  const isActive = status !== 'inactive' && payload.isActive !== false;
  const row = {
    id,
    _id: id,
    syncId,
    syncStatus: 'PENDING',
    name,
    companyName: payload.companyName || '',
    code: payload.code || '',
    contactPerson: payload.contactPerson || '',
    department: payload.department || '',
    phone: payload.phone || '',
    email: payload.email || '',
    address: payload.address || '',
    city: payload.city || '',
    country: payload.country || 'Pakistan',
    industry: payload.industry || '',
    businessType: payload.businessType || '',
    paymentTerms: payload.paymentTerms || 'Net 30',
    currencyId: payload.currencyId || null,
    status: isActive ? 'active' : 'inactive',
    isActive,
    isDeleted: false,
    updatedAt: new Date().toISOString(),
  };
  upsertSupplier({ ...row, _forceCloudOverwrite: true });
  persist();
  return { success: true, data: mapSupplierRow(get('SELECT * FROM suppliers WHERE id = ?', [id])) };
}

function deleteSupplier(id) {
  if (!id) return { success: false, message: 'Supplier id is required' };
  const now = new Date().toISOString();
  run(
    `UPDATE suppliers SET is_deleted = 1, is_active = 0, sync_status = 'PENDING', updated_at = ? WHERE id = ?`,
    [now, id]
  );
  persist();
  return { success: true };
}

function renameSupplierId(oldId, newId) {
  if (!oldId || !newId || oldId === newId) return;
  const existing = get('SELECT id FROM suppliers WHERE id = ?', [newId]);
  if (existing) {
    run('DELETE FROM suppliers WHERE id = ?', [oldId]);
    return;
  }
  run('UPDATE suppliers SET id = ? WHERE id = ?', [newId, oldId]);
  // Keep product references aligned when a local supplier gets a cloud id.
  try {
    run(
      `UPDATE products SET payload = REPLACE(payload, ?, ?) WHERE payload LIKE ?`,
      [`"supplierId":"${oldId}"`, `"supplierId":"${newId}"`, `%"supplierId":"${oldId}"%`]
    );
  } catch (_) { /* best-effort */ }
}

function markSupplierCloudSynced(localId, cloudId, cloudRow = null) {
  const now = new Date().toISOString();
  const targetId = cloudId || localId;
  if (cloudId && cloudId !== localId) renameSupplierId(localId, cloudId);
  if (cloudRow) {
    upsertSupplier({
      ...cloudRow,
      id: targetId,
      _id: targetId,
      syncStatus: 'SYNCED',
      lastSyncedAt: now,
      _forceCloudOverwrite: true,
    });
  } else {
    run(
      `UPDATE suppliers SET sync_status = 'SYNCED', last_synced_at = ?, updated_at = ? WHERE id = ?`,
      [now, now, targetId]
    );
  }
  persist();
  return true;
}

function markSupplierFailed(id) {
  if (!id) return;
  run(`UPDATE suppliers SET sync_status = 'FAILED' WHERE id = ?`, [id]);
  persist();
}

function listPendingSuppliers() {
  return all(
    `SELECT * FROM suppliers
     WHERE sync_status IS NULL OR sync_status != 'SYNCED'`
  ).map(mapSupplierRow);
}

function upsertCustomer(row, deferSave = false) {
  const id = row.id || row._id;
  if (!id) return;
  const name = row.name || row.companyName || '';
  if (!name) return;
  run(
    `INSERT INTO customers (
        id, name, phone, email, company_name, customer_type, payload,
        is_active, is_deleted, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       phone = excluded.phone,
       email = excluded.email,
       company_name = excluded.company_name,
       customer_type = excluded.customer_type,
       payload = excluded.payload,
       is_active = excluded.is_active,
       is_deleted = excluded.is_deleted,
       updated_at = excluded.updated_at`,
    [
      id,
      name,
      row.phone || row.mobile || '',
      row.email || '',
      row.companyName || row.company || '',
      row.customerType || row.type || '',
      JSON.stringify(row),
      row.isActive === false || row.isDeleted ? 0 : 1,
      row.isDeleted ? 1 : 0,
      row.updatedAt || new Date().toISOString(),
    ]
  );
  if (!deferSave) persist();
}

function searchCustomers({ query = '', limit = 20 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  let sql = `SELECT * FROM customers WHERE is_deleted = 0 AND is_active = 1`;
  const params = [];
  if (q) {
    sql += ` AND (lower(name) LIKE ? OR lower(IFNULL(phone,'')) LIKE ? OR lower(IFNULL(email,'')) LIKE ? OR lower(IFNULL(company_name,'')) LIKE ?)`;
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  sql += ` ORDER BY name LIMIT ?`;
  params.push(limit === -1 ? -1 : Math.max(1, Number(limit) || 20));
  return all(sql, params).map((row) => {
    let extra = {};
    try { extra = JSON.parse(row.payload || '{}'); } catch { extra = {}; }
    return {
      ...extra,
      id: row.id,
      name: row.name,
      phone: row.phone,
      email: row.email,
      companyName: row.company_name,
      customerType: row.customer_type,
      isActive: row.is_active === 1,
    };
  });
}

function getCustomerById(id) {
  const row = get(`SELECT * FROM customers WHERE id = ? AND is_deleted = 0`, [id]);
  if (!row) return null;
  return row;
}

/** Merge edited fields into a customer's payload and columns. */
function updateCustomerFields(id, patch = {}) {
  const row = getCustomerById(id);
  if (!row) throw new Error('Customer not found');
  const current = parseJson(row.payload, {}) || {};
  upsertCustomer({
    ...current,
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    companyName: row.company_name,
    customerType: row.customer_type,
    ...patch,
    updatedAt: new Date().toISOString(),
  });
  return searchCustomers({ query: '', limit: 1_000_000 }).find((c) => c.id === row.id) || null;
}

// ═══════════════════════════════════════════════════════════════════════════
// CUSTOMER LEDGER — loyalty points, store credit (liability) and on-account
// receivable. Balances are always the sum of entries, never a stored number.
//   kind POINTS  : points  (+ earned / − redeemed)
//   kind CREDIT  : amount  (+ store credit issued to customer / − spent)
//   kind ACCOUNT : amount  (+ customer owes us / − payment received)
// ═══════════════════════════════════════════════════════════════════════════

const LEDGER_KINDS = new Set(['POINTS', 'CREDIT', 'ACCOUNT']);

function insertLedgerRow(entry, syncStatus = 'PENDING') {
  const id = entry.id || crypto.randomUUID();
  run(
    `INSERT INTO customer_ledger (id, customer_id, kind, type, points, amount, reference, note, created_by, sync_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      String(entry.customerId),
      entry.kind,
      String(entry.type || 'ADJUST').toUpperCase(),
      Number(entry.points) || 0,
      Math.round((Number(entry.amount) || 0) * 100) / 100,
      entry.reference || '',
      entry.note || '',
      entry.createdBy || '',
      syncStatus,
      entry.createdAt || new Date().toISOString(),
    ]
  );
  return id;
}

/**
 * First time we see a customer, carry over the balances the cloud already knows
 * (loyaltyPoints / outstandingBalance) as OPENING entries so nothing is lost.
 * Returns true when rows were inserted (caller persists).
 */
function ensureCustomerOpening(customerId) {
  const has = get(`SELECT 1 AS x FROM customer_ledger WHERE customer_id = ? AND type = 'OPENING' LIMIT 1`, [customerId]);
  if (has) return false;
  const row = getCustomerById(customerId);
  const payload = parseJson(row?.payload, {}) || {};
  const points = Number(payload.loyaltyPoints ?? payload.loyalty_points ?? 0) || 0;
  const owed = Number(
    payload.outstandingBalance ?? payload.outstanding_balance ?? payload.receivableAmount ?? payload.openingReceivable ?? 0
  ) || 0;
  const credit = Number(payload.storeCredit ?? payload.store_credit ?? 0) || 0;
  const base = { customerId, type: 'OPENING', note: 'Opening balance from cloud', createdAt: '1970-01-01T00:00:00.000Z' };
  // Always write a POINTS opening row (even 0) so we never re-import later cloud totals.
  insertLedgerRow({ ...base, kind: 'POINTS', points }, 'SYNCED');
  if (owed) insertLedgerRow({ ...base, kind: 'ACCOUNT', amount: owed }, 'SYNCED');
  if (credit) insertLedgerRow({ ...base, kind: 'CREDIT', amount: credit }, 'SYNCED');
  return true;
}

function addCustomerLedgerEntries(entries = []) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(
    (e) => e && e.customerId && LEDGER_KINDS.has(e.kind) && (Number(e.points) || Number(e.amount))
  );
  if (!list.length) return [];
  const touched = new Set(list.map((e) => String(e.customerId)));
  touched.forEach((cid) => ensureCustomerOpening(cid));
  const ids = list.map((e) => insertLedgerRow(e));
  persist();
  return ids;
}

// Reconcile only invoice movements. Opening balances, receipts, manual
// adjustments and the loyalty/store-credit wallets remain independent.
function reconcilePosPayments(payments, localIds) {
  let changed = false;
  for (const payment of payments) {
    const id = 'pos-payment:' + payment.clientId;
    if (!payment.customerId || !payment.clientId || !(payment.amount > 0)
        || localIds.has(payment.clientId) || get('SELECT id FROM customer_ledger WHERE id = ?', [id])) continue;
    if (!getCustomerById(payment.customerId)) continue;
    ensureCustomerOpening(payment.customerId);
    insertLedgerRow({ id, customerId: payment.customerId, kind:'ACCOUNT', type:'PAYMENT',
      amount:-payment.amount, reference:payment.reference, createdAt:payment.date,
      note:'Payment received' }, 'SYNCED');
    changed = true;
  }
  if (changed) persist();
}

function reconcilePosCredit(invoices) {
  if (!Array.isArray(invoices)) return;
  const key = 'pos_credit_references';
  const previous = get('SELECT value FROM sync_state WHERE key = ?', [key])?.value || '[]';
  const pairs = new Map();
  const pairKey = (cid, ref) => JSON.stringify([cid, ref]);
  for (const [cid, ref] of JSON.parse(previous)) {
    pairs.set(pairKey(cid, ref), { customerId: cid, reference: ref, cents: 0, refunded: 0 });
  }
  const current = [];
  for (const item of invoices) {
    const { customerId, reference, charge, refunded } = item;
    if (!customerId || !reference || !Number.isFinite(charge) || !Number.isFinite(refunded)) return;
    current.push([customerId, reference]);
    pairs.set(pairKey(customerId, reference), {
      customerId, reference, cents: Math.round(charge * 100),
      refunded: Math.round(refunded * 100), createdAt: item.createdAt,
    });
  }
  for (const row of all(`SELECT customer_id, type, reference, amount FROM customer_ledger
      WHERE kind='ACCOUNT' AND type IN ('CHARGE','VOID','POS_SYNC','REFUND')`)) {
    const refund = row.type === 'REFUND';
    const ref = refund ? /\(inv (.+)\)$/.exec(row.reference)?.[1] : row.reference;
    const pair = pairs.get(pairKey(row.customer_id, ref));
    if (!pair) continue;
    if (refund) pair.refunded = Math.max(0, pair.refunded + Math.round(row.amount * 100));
    else pair.cents -= Math.round(row.amount * 100);
  }
  const snapshot = JSON.stringify(current);
  let changed = snapshot !== previous;
  for (const pair of pairs.values()) {
    const delta = pair.cents - pair.refunded;
    if (!delta) continue;
    ensureCustomerOpening(pair.customerId);
    insertLedgerRow({
      customerId: pair.customerId, reference: pair.reference, kind: 'ACCOUNT',
      type: 'POS_SYNC', amount: delta / 100, createdAt: pair.createdAt,
      note: delta > 0 ? 'Sale on account' : 'Credit sale correction',
    }, 'SYNCED');
    changed = true;
  }
  if (changed) {
    run('INSERT OR REPLACE INTO sync_state (key, value) VALUES (?, ?)', [key, snapshot]);
    persist();
  }
}

const cloudBaseKey = 'customer_credit_base_by_id_v1';
function saveCustomerBases(bases) {
  if (!bases || typeof bases !== 'object' || Array.isArray(bases) ||
      !Object.values(bases).every(Number.isFinite)) return;
  const value = JSON.stringify(bases);
  if (get('SELECT value FROM sync_state WHERE key=?', [cloudBaseKey])?.value === value) return;
  run('INSERT OR REPLACE INTO sync_state(key,value) VALUES (?,?)', [cloudBaseKey,value]);
  persist();
}

function customerBases() {
  return JSON.parse(get('SELECT value FROM sync_state WHERE key=?', [cloudBaseKey])?.value || '{}');
}

function hasCustomerBase(id) {
  return Object.hasOwn(customerBases(), id);
}

function balancesFromRows(rows, cloudBase) {
  const out = { points: 0, storeCredit: 0, accountBalance: cloudBase ?? 0 };
  for (const r of rows) {
    if (r.kind === 'POINTS') out.points += Number(r.points) || 0;
    else if (r.kind === 'CREDIT') out.storeCredit += Number(r.amount) || 0;
    else if (r.kind === 'ACCOUNT' && !(r.is_opening && cloudBase != null)) out.accountBalance += Number(r.amount) || 0;
  }
  out.points = Math.round(out.points * 100) / 100;
  out.storeCredit = Math.round(out.storeCredit * 100) / 100;
  out.accountBalance = Math.round(out.accountBalance * 100) / 100;
  return out;
}

function getCustomerBalances(customerId) {
  if (ensureCustomerOpening(customerId)) persist();
  const rows = all(
    `SELECT kind, type='OPENING' AS is_opening, SUM(points) AS points, SUM(amount) AS amount FROM customer_ledger WHERE customer_id = ? GROUP BY kind,is_opening`,
    [customerId]
  );
  const bases = customerBases();
  const out = balancesFromRows(rows, bases[customerId]);
  if (Object.hasOwn(bases, customerId)) return out;
  const h = all(`SELECT COALESCE(SUM(debit),0) debit, COALESCE(SUM(credit),0) credit FROM historical_ledger WHERE party_id = ? AND party_kind = 'CUSTOMER'`, [customerId])[0];
  out.accountBalance = Math.round((out.accountBalance + Number(h?.debit || 0) - Number(h?.credit || 0)) * 100) / 100;
  return out;
}

/** Balances for every customer, keyed by id (one query for list screens). */
function getAllCustomerBalances() {
  const ids = all(`SELECT id FROM customers WHERE is_deleted = 0`).map((r) => r.id);
  let inserted = false;
  ids.forEach((id) => { if (ensureCustomerOpening(id)) inserted = true; });
  if (inserted) persist();
  const bases = customerBases();
  const rows = all(`SELECT customer_id, kind, type='OPENING' AS is_opening, SUM(points) AS points, SUM(amount) AS amount FROM customer_ledger GROUP BY customer_id, kind,is_opening`);
  const grouped = new Map();
  rows.forEach((r) => {
    if (!grouped.has(r.customer_id)) grouped.set(r.customer_id, []);
    grouped.get(r.customer_id).push(r);
  });
  const out = {};
  grouped.forEach((list, cid) => { out[cid] = balancesFromRows(list, bases[cid]); });
  all(`SELECT party_id, COALESCE(SUM(debit),0) debit, COALESCE(SUM(credit),0) credit FROM historical_ledger WHERE party_kind='CUSTOMER' AND party_id IS NOT NULL GROUP BY party_id`).forEach((r) => {
    if (Object.hasOwn(bases, r.party_id)) return;
    out[r.party_id] = out[r.party_id] || {points:0, storeCredit:0, accountBalance:0};
    out[r.party_id].accountBalance = Math.round((out[r.party_id].accountBalance + Number(r.debit) - Number(r.credit)) * 100) / 100;
  });
  return out;
}

function listCustomerLedger(customerId, limit = 500) {
  if (ensureCustomerOpening(customerId)) persist();
  const current = all(
    `SELECT * FROM customer_ledger WHERE customer_id = ? ORDER BY created_at DESC LIMIT ?`,
    [customerId, Math.max(1, Number(limit) || 500)]
  ).map((r) => ({
    id: r.id,
    customerId: r.customer_id,
    kind: r.kind,
    type: r.type,
    points: Number(r.points) || 0,
    amount: Number(r.amount) || 0,
    reference: r.reference || '',
    note: r.note || '',
    createdBy: r.created_by || '',
    syncStatus: r.sync_status,
    createdAt: r.created_at,
  }));
  const historical = all(`SELECT id, party_id customer_id, type, ref_no reference, description note, txn_date created_at, debit, credit, running_balance FROM historical_ledger WHERE party_id = ? AND party_kind='CUSTOMER' ORDER BY txn_date DESC LIMIT ?`, [customerId, Math.max(1, Number(limit) || 500)])
    .map(r => ({id:r.id, customerId:r.customer_id, kind:'ACCOUNT', type:r.type, points:0, amount:Number(r.debit)-Number(r.credit), reference:r.reference||'', note:r.note||'', createdAt:r.created_at, debit:Number(r.debit), credit:Number(r.credit), historical:true, syncStatus:'HISTORICAL'}));
  return current.concat(historical).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0, Math.max(1, Number(limit)||500));
}

function listHistoricalLedger(partyId, kind, limit = 5000) {
  return all(`SELECT h.id, h.txn_date date, h.type, h.ref_no reference, h.description label, h.debit, h.credit, h.running_balance balance, h.legacy_txn_id FROM historical_ledger h WHERE h.party_id = ? AND h.party_kind = ? ORDER BY h.txn_date, h.legacy_txn_id LIMIT ?`, [partyId, String(kind || '').toUpperCase(), Math.max(1, Number(limit) || 5000)]).map(r => ({...r, debit:Number(r.debit)||0, credit:Number(r.credit)||0, historical:true, items: all('SELECT item_name name,quantity qty,unit_id unit,unit_price rate,line_total amount FROM historical_lines WHERE txn_id=? ORDER BY line_id',[r.legacy_txn_id])}));
}

/** Post contra entries for every ledger row tied to a sale reference (void). */
function reverseLedgerForReference(reference, note) {
  if (!reference) return 0;
  const rows = all(
    `SELECT * FROM customer_ledger WHERE reference = ? AND type NOT IN ('VOID', 'OPENING')`,
    [reference]
  );
  const already = get(`SELECT 1 AS x FROM customer_ledger WHERE reference = ? AND type = 'VOID' LIMIT 1`, [reference]);
  if (!rows.length || already) return 0;
  rows.forEach((r) => insertLedgerRow({
    customerId: r.customer_id,
    kind: r.kind,
    type: 'VOID',
    points: -(Number(r.points) || 0),
    amount: -(Number(r.amount) || 0),
    reference,
    note: note || 'Sale voided',
  }));
  persist();
  return rows.length;
}

/** Every ledger row in a date range (for liability / receivable reports). */
function listLedgerBetween(fromIso, toIso) {
  return all(
    `SELECT * FROM customer_ledger WHERE created_at >= ? AND created_at <= ? ORDER BY created_at`,
    [fromIso, toIso]
  ).map((r) => ({
    customerId: r.customer_id,
    kind: r.kind,
    type: r.type,
    points: Number(r.points) || 0,
    amount: Number(r.amount) || 0,
    reference: r.reference || '',
    createdAt: r.created_at,
  }));
}


function keepOnlyProductIds(ids) {
  const list = (ids || []).map((id) => String(id || '').trim()).filter(Boolean);
  const now = new Date().toISOString();
  // NEVER soft-delete rows that have not been uploaded to the cloud yet
  // (sync_status PENDING/FAILED) — they only exist locally and would be lost.
  if (!list.length) {
    run(`UPDATE products SET is_deleted = 1, updated_at = ? WHERE sync_status = 'SYNCED'`, [now]);
    persist();
    return;
  }
  const placeholders = list.map(() => '?').join(', ');
  run(
    `UPDATE products SET is_deleted = 1, updated_at = ? WHERE id NOT IN (${placeholders}) AND sync_status = 'SYNCED'`,
    [now, ...list]
  );
  persist();
}

function missingVersions(table, versions) {
  if (!['products', 'categories', 'subcategories', 'customers', 'suppliers'].includes(table)) {
    throw new Error('Unknown catalog table');
  }
  if (!versions.length) return [];
  const fields = table === 'customers' ? 'id, updated_at' : 'id, updated_at, sync_status, sync_id'
    + (table === 'products' ? ', is_active, is_deleted' : '');
  const local = all(`SELECT ${fields} FROM ${table}`);
  const byId = new Map(local.map(r => [r.id, r]));
  const bySync = new Map(local.map(r => [r.sync_id, r]));
  return versions.filter(([id, stamp, syncId, active, deleted = false]) => {
    const row = byId.get(id) || (syncId && bySync.get(syncId));
    if (table === 'products' && deleted && row?.sync_status !== 'SYNCED') return true;
    return !row || ((!row.sync_status || row.sync_status === 'SYNCED')
      && (Date.parse(row.updated_at) !== stamp ||
        (table === 'products' && typeof active === 'boolean' &&
          (Boolean(row.is_deleted) !== deleted || Boolean(row.is_active) !== active))));
  }).map(([id]) => id);
}

function applyPage(page) {
  if (!db) throw new Error('Local catalog is not open');
  for (const table of ['categories', 'subcategories', 'products']) {
    for (const row of page[table] || []) {
      const id = resolveSyncId(table, row.syncId, row.id);
      const local = get(`SELECT sync_status, updated_at FROM ${table} WHERE id = ?`, [id]);
      if (local && !(table === 'products' && row.isDeleted) && (['PENDING', 'FAILED', 'LOCAL'].includes(local.sync_status)
          || Date.parse(local.updated_at) > Date.parse(row.updatedAt))) continue;
      const incoming = { ...row, syncId: row.syncId || id };
      if (table === 'products') upsertProduct(incoming, true);
      else if (table === 'categories') upsertCategory(incoming);
      else upsertSubcategory(incoming);
    }
  }
  // Keep historical payloads and protect edits newer than the deactivation.
  for (const row of page.inactiveProducts || []) {
    if (!row?.id || !Number.isFinite(Date.parse(row.updatedAt))) continue;
    run(`UPDATE products SET is_active = 0, is_deleted = 1, sync_status = 'SYNCED'
         WHERE id = ? AND is_deleted = 0
           AND (sync_status = 'SYNCED' OR julianday(updated_at) < julianday(?))`,
        [row.id, row.updatedAt]);
  }
  for (const row of page.customers || []) {
    if (row.isDeleted) run('UPDATE customers SET is_deleted = 1, updated_at = ? WHERE id = ?', [row.updatedAt, row.id]);
    else upsertCustomer(row, true);
  }
  for (const row of page.suppliers || []) upsertSupplier(row);
  if (page.nextCursor) setCursor(page.nextCursor);
  persist();
  return true;
}

function resetCursor() {
  setCursor('');
  persist();
}

function clearCatalog() {
  if (!db) throw new Error('Local catalog is not open');
  db.run(`DELETE FROM products WHERE sync_status IS NULL OR sync_status = 'SYNCED'`);
  db.run(`DELETE FROM subcategories WHERE sync_status IS NULL OR sync_status = 'SYNCED'`);
  db.run(`DELETE FROM categories WHERE sync_status IS NULL OR sync_status = 'SYNCED'`);
  db.run('DELETE FROM customers');
  // Preserve unsynced local suppliers (same rule as products/categories).
  db.run(`DELETE FROM suppliers WHERE sync_status IS NULL OR sync_status = 'SYNCED'`);
  db.run(
    `INSERT INTO sync_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ['master_cursor', '']
  );
  persist();
}

/**
 * Snapshot POS-local fields that cloud sync must never destroy:
 * category/subcategory images, product data-URL images, restaurant itemType, sold-by units.
 */
function snapshotLocalPosOverlays() {
  const categories = all(`SELECT id, sync_id, image FROM categories WHERE is_deleted = 0`).map((r) => ({
    id: r.id,
    syncId: r.sync_id || null,
    image: r.image || '',
  }));
  const subcategories = all(`SELECT id, sync_id, image FROM subcategories WHERE is_deleted = 0`).map((r) => ({
    id: r.id,
    syncId: r.sync_id || null,
    image: r.image || '',
  }));
  const products = all(`SELECT id, sync_id, image, payload FROM products WHERE is_deleted = 0`).map((r) => {
    const extra = parseJson(r.payload, {});
    return {
      id: r.id,
      syncId: r.sync_id || null,
      image: r.image || extra.mainImage || extra.image || '',
      itemType: extra.itemType || null,
      trackInventory: extra.trackInventory,
      showInPos: extra.showInPos,
      salesUnitName: extra.salesUnitName || extra.salesUnit || null,
      stockUnitName: extra.stockUnitName || extra.stockUnit || r.stock_unit_name || null,
      allowFractionalQty: extra.allowFractionalQty,
      images: Array.isArray(extra.images) ? extra.images : undefined,
    };
  });
  return { categories, subcategories, products };
}

// Build once per refresh instead of scanning the full snapshot for every product.
function overlayLookup(rows) {
  const byId = new Map();
  const bySync = new Map();
  for (const row of rows || []) {
    byId.set(String(row.id), row);
    if (row.syncId && !bySync.has(String(row.syncId))) bySync.set(String(row.syncId), row);
  }
  return (id, syncId) => byId.get(String(id)) || (syncId && bySync.get(String(syncId)));
}

/** Re-apply local POS overlays after a cloud refresh/seed. */
function restoreLocalPosOverlays(overlay) {
  if (!overlay || !db) return false;
  const category = overlayLookup(overlay.categories);
  const subcategory = overlayLookup(overlay.subcategories);
  const product = overlayLookup(overlay.products);
  let touched = false;

  for (const row of all(`SELECT id, sync_id, image FROM categories WHERE is_deleted = 0`)) {
    const snap = category(row.id, row.sync_id);
    if (snap?.image && (!row.image || String(row.image).trim() === '')) {
      run(`UPDATE categories SET image = ? WHERE id = ?`, [snap.image, row.id]);
      touched = true;
    } else if (snap?.image && String(snap.image).startsWith('data:')) {
      // Prefer local data-URL category image over anything cloud related
      run(`UPDATE categories SET image = ? WHERE id = ?`, [snap.image, row.id]);
      touched = true;
    }
  }

  for (const row of all(`SELECT id, sync_id, image FROM subcategories WHERE is_deleted = 0`)) {
    const snap = subcategory(row.id, row.sync_id);
    if (snap?.image && (!row.image || String(row.image).trim() === '' || String(snap.image).startsWith('data:'))) {
      run(`UPDATE subcategories SET image = ? WHERE id = ?`, [snap.image, row.id]);
      touched = true;
    }
  }

  for (const row of all(`SELECT id, sync_id, image, payload, stock_unit_name FROM products WHERE is_deleted = 0`)) {
    const snap = product(row.id, row.sync_id);
    if (!snap) continue;
    const extra = parseJson(row.payload, {});
    let changed = false;

    const special = ['MENU_ITEM', 'INGREDIENT', 'MODIFIER'];
    const snapType = String(snap.itemType || '').toUpperCase();
    const curType = String(extra.itemType || '').toUpperCase();
    let requeue = false;
    if (special.includes(snapType) && snapType !== curType) {
      extra.itemType = snapType;
      extra.trackInventory = snapType === 'MENU_ITEM' || snapType === 'MODIFIER' ? false : snap.trackInventory !== false;
      if (snapType === 'INGREDIENT') extra.showInPos = false;
      else if (snap.showInPos !== undefined) extra.showInPos = snap.showInPos !== false;
      changed = true;
      requeue = true;
    } else {
      if (snap.trackInventory !== undefined && extra.trackInventory === undefined) {
        extra.trackInventory = snap.trackInventory !== false;
        changed = true;
      }
      if (snap.showInPos !== undefined && extra.showInPos === undefined) {
        extra.showInPos = snap.showInPos !== false;
        changed = true;
      }
      // Keep local special type even when cloud still says READY_ITEM
      if (special.includes(snapType) && (!curType || curType === 'READY_ITEM') && snapType !== curType) {
        extra.itemType = snapType;
        if (snapType === 'MENU_ITEM' || snapType === 'MODIFIER') extra.trackInventory = false;
        changed = true;
        requeue = true;
      }
    }

    if (snap.salesUnitName && !extra.salesUnitName) {
      extra.salesUnitName = snap.salesUnitName;
      extra.salesUnit = snap.salesUnitName;
      changed = true;
    }
    if (snap.stockUnitName && !extra.stockUnitName) {
      extra.stockUnitName = snap.stockUnitName;
      extra.stockUnit = snap.stockUnitName;
      changed = true;
    }
    if (snap.allowFractionalQty !== undefined && extra.allowFractionalQty === undefined) {
      extra.allowFractionalQty = Boolean(snap.allowFractionalQty);
      changed = true;
    }

    const localImg = snap.image || '';
    const curImg = row.image || extra.mainImage || '';
    if (localImg && (!curImg || localImg.startsWith('data:'))) {
      extra.mainImage = localImg;
      extra.image = localImg;
      if (Array.isArray(snap.images) && snap.images.length) extra.images = snap.images;
      run(
        `UPDATE products SET image = ?, payload = ?${requeue ? `, sync_status = 'PENDING', updated_at = ?` : ''} WHERE id = ?`,
        requeue
          ? [localImg, JSON.stringify(extra), new Date().toISOString(), row.id]
          : [localImg, JSON.stringify(extra), row.id]
      );
      touched = true;
      continue;
    }

    if (changed) {
      run(
        `UPDATE products SET payload = ?${requeue ? `, sync_status = 'PENDING', updated_at = ?` : ''} WHERE id = ?`,
        requeue
          ? [JSON.stringify(extra), new Date().toISOString(), row.id]
          : [JSON.stringify(extra), row.id]
      );
      touched = true;
    }
  }

  if (touched) persist();
  return touched;
}

function categoryMatchIds(categoryId) {
  const ids = [String(categoryId)];
  const root = get('SELECT id FROM categories WHERE id = ? AND is_deleted = 0', [categoryId]);
  if (root) {
    const kids = all(
      `SELECT id FROM subcategories WHERE is_deleted = 0 AND category_id = ?
       UNION
       SELECT id FROM categories WHERE is_deleted = 0 AND parent_id = ?`,
      [categoryId, categoryId]
    );
    for (const row of kids) ids.push(String(row.id));
  }
  return ids;
}

function searchProducts({ query = '', categoryId = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  let sql = `SELECT * FROM products WHERE is_deleted = 0 AND is_active = 1`;
  const params = [];
  if (q) {
    sql += ` AND (lower(name) LIKE ? OR lower(IFNULL(sku,'')) LIKE ? OR lower(IFNULL(barcode,'')) LIKE ?)`;
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (categoryId && categoryId !== 'All') {
    const ids = categoryMatchIds(categoryId);
    const placeholders = ids.map(() => '?').join(',');
    sql += ` AND (category_id IN (${placeholders}) OR subcategory_id IN (${placeholders}))`;
    params.push(...ids, ...ids);
  }
  sql += ` ORDER BY name LIMIT 300`;
  return all(sql, params).map(mapProduct);
}

function scanKeysOf(product) {
  return [
    product.barcode,
    product.barcodeNumber,
    product.sku,
    product.qrCode,
    product.qr_code,
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
}

function findByScanCode(code, includeInactive = false) {
  const needle = String(code || '').trim().toLowerCase();
  if (!needle) return null;
  const filter = includeInactive ? '' : 'WHERE is_deleted = 0 AND is_active = 1';
  const rows = all(`SELECT * FROM products ${filter}`);
  return rows.map(mapProduct).find((p) => scanKeysOf(p).includes(needle)) || null;
}

function findInactiveSaleItem(items = []) {
  for (const item of items) {
    if (item.isCustom || !item.productId) continue;
    const row = get('SELECT name FROM products WHERE id = ? AND (is_active = 0 OR is_deleted = 1)', [item.productId]);
    if (row) return row.name || item.productName || 'Item';
  }
  return null;
}

function mapProduct(row) {
  const extra = parseJson(row.payload, {});
  const image = resolveMediaUrl(row.image || extra.mainImage || extra.image || '');
  return {
    ...extra,
    id: row.id,
    name: row.name,
    sku: row.sku || extra.sku || '',
    barcode: row.barcode || extra.barcode || extra.barcodeNumber || '',
    barcodeNumber: row.barcode || extra.barcodeNumber || extra.barcode || '',
    description: row.description || extra.description || '',
    sellingPrice: Number(row.price ?? extra.sellingPrice ?? 0),
    price: Number(row.price ?? extra.sellingPrice ?? 0),
    costPrice: Number(row.cost_price ?? extra.costPrice ?? 0),
    taxRate: Number(row.tax_rate ?? extra.taxRate ?? 0),
    taxType: row.tax_type || extra.taxType || extra.taxTypeName || 'Exclusive',
    currentStock: Number(row.current_stock ?? extra.currentStock ?? 0),
    categoryId: row.category_id || extra.categoryId || extra.category || '',
    subcategoryId: row.subcategory_id || extra.subcategoryId || extra.subCategory || extra.subCategoryId || '',
    category: extra.category || extra.categoryId || row.category_id || '',
    subCategory: extra.subCategory || extra.subcategoryId || row.subcategory_id || '',
    isActive: row.is_active === 1,
    isDeleted: row.is_deleted === 1,
    mainImage: image,
    image,
    stockUnitName: row.stock_unit_name || extra.stockUnitName || extra.stockUnit || 'Pcs',
    stockUnit: row.stock_unit_name || extra.stockUnit || extra.stockUnitName || 'Pcs',
    trackInventory: extra.trackInventory !== false,
    itemType: extra.itemType || 'READY_ITEM',
    showInPos: extra.showInPos !== false,
  };
}

function getCategoryTree() {
  const cats = all('SELECT * FROM categories WHERE is_deleted = 0 AND (parent_id IS NULL OR parent_id = \'\') ORDER BY name');
  const nestedCats = all('SELECT * FROM categories WHERE is_deleted = 0 AND parent_id IS NOT NULL AND parent_id != \'\' ORDER BY name');
  const subs = all('SELECT * FROM subcategories WHERE is_deleted = 0 ORDER BY name');
  return cats.map((c) => {
    const fromSubs = subs
      .filter((s) => s.category_id === c.id)
      .map((s) => ({
        id: s.id,
        name: s.name,
        parentId: s.category_id,
        categoryId: s.category_id,
        isActive: s.is_active === 1,
      }));
    const fromNested = nestedCats
      .filter((s) => s.parent_id === c.id)
      .map((s) => ({
        id: s.id,
        name: s.name,
        parentId: s.parent_id,
        categoryId: s.parent_id,
        isActive: s.is_active === 1,
      }));
    const seen = new Set();
    const children = [...fromSubs, ...fromNested].filter((child) => {
      if (seen.has(child.id)) return false;
      seen.add(child.id);
      return true;
    });
    return {
      id: c.id,
      name: c.name,
      parentId: null,
      isActive: c.is_active === 1,
      children,
      subCategories: children,
    };
  });
}

function counts() {
  return {
    categories: get('SELECT COUNT(*) AS n FROM categories WHERE is_deleted = 0')?.n || 0,
    subcategories: get('SELECT COUNT(*) AS n FROM subcategories WHERE is_deleted = 0')?.n || 0,
    products: get('SELECT COUNT(*) AS n FROM products WHERE is_deleted = 0')?.n || 0,
    customers: get('SELECT COUNT(*) AS n FROM customers WHERE is_deleted = 0')?.n || 0,
    suppliers: get('SELECT COUNT(*) AS n FROM suppliers WHERE is_deleted = 0')?.n || 0,
    cursor: getCursor() || '',
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// LOCAL STOCK MOVEMENTS (Offline-first inventory receiving/costing)
// ═══════════════════════════════════════════════════════════════════════════

function isUnsyncedProduct(id) {
  const row = get('SELECT last_synced_at, sync_status FROM products WHERE id = ?', [id]);
  return !!row && !row.last_synced_at && ['PENDING', 'FAILED'].includes(row.sync_status);
}

// The server already posted this movement. Keep the current sync status intact.
function applyConfirmedSaleStock(items, direction = -1) {
  for (const item of items || []) {
    if (!item.productId || item.isCustom) continue;
    const qty = Number(item.baseQuantity ?? item.quantity * (item.conversionFactor || 1));
    if (!(qty > 0 && Number.isFinite(qty))) continue;
    const row = get('SELECT payload FROM products WHERE id = ?', [item.productId]);
    if (!row || parseJson(row.payload, {}).trackInventory === false) continue;
    run('UPDATE products SET current_stock = current_stock + ? WHERE id = ? AND is_deleted = 0',
      [direction * qty, item.productId]);
  }
  persist();
}

function adjustProductStockLocally(productId, delta) {
  const row = get('SELECT current_stock, name, stock_unit_name FROM products WHERE id = ? AND is_deleted = 0', [productId]);
  if (!row) throw new Error('Product not found locally');
  const previousStock = Number(row.current_stock) || 0;
  const newStock = Math.max(0, previousStock + Number(delta));
  run('UPDATE products SET current_stock = ?, sync_status = \'PENDING\', updated_at = ? WHERE id = ?',
    [newStock, new Date().toISOString(), productId]);
  persist();
  return { previousStock, newStock, productName: row.name, unit: row.stock_unit_name || 'Pcs' };
}

/**
 * Record a stock movement (stock_in or stock_out) in the local stock_movements table.
 */
function addStockMovement({
  productId, productName, type, quantity, previousStock, newStock,
  unit = 'Pcs', unitCost = 0, stockType = 'bulk', reason,
  supplierId = null, supplierName = null, reference = '', notes = '',
  sourceReason = null, payload = null, syncStatus = 'PENDING',
}) {
  const id = crypto.randomUUID();
  const totalCost = Number(quantity) * Number(unitCost);
  run(
    `INSERT INTO stock_movements (
       id, product_id, product_name, type, quantity, previous_stock, new_stock,
       unit, unit_cost, total_cost, stock_type, reason, supplier_id, supplier_name,
       reference, notes, status, sync_status, created_at, source_reason, payload
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Completed', ?, ?, ?, ?)`,
    [id, productId, productName, type, Number(quantity), Number(previousStock), Number(newStock),
     unit, Number(unitCost), totalCost, stockType, reason,
     supplierId, supplierName, reference || '', notes || '',
     syncStatus || 'PENDING', new Date().toISOString(),
     sourceReason || null, payload ? JSON.stringify(payload) : null]
  );
  persist();
  return { id, productId, productName, type, quantity, previousStock, newStock, unit, unitCost, totalCost, stockType, reason };
}

/**
 * List all local stock movements, newest first.
 * Optionally filter by productId or type ('stock_in'/'stock_out').
 */
function listStockMovements({ productId, type, limit = 100 } = {}) {
  let query = 'SELECT * FROM stock_movements WHERE 1=1';
  const params = [];
  if (productId) { query += ' AND product_id = ?'; params.push(productId); }
  if (type) { query += ' AND type = ?'; params.push(type); }
  query += ' ORDER BY created_at DESC';
  if (limit) { query += ` LIMIT ${parseInt(limit, 10)}`; }
  return all(query, params).map((row) => ({
    id: row.id,
    productId: row.product_id,
    productName: row.product_name,
    type: row.type,
    quantity: row.quantity,
    previousStock: row.previous_stock,
    newStock: row.new_stock,
    unit: row.unit || 'Pcs',
    unitCost: row.unit_cost || 0,
    totalCost: row.total_cost || 0,
    stockType: row.stock_type || 'bulk',
    reason: row.reason,
    supplierId: row.supplier_id || null,
    supplierName: row.supplier_name || '',
    reference: row.reference || '',
    notes: row.notes || '',
    status: row.status,
    syncStatus: row.sync_status || 'PENDING',
    sourceReason: row.source_reason || '',
    payload: parseJson(row.payload, null),
    createdAt: row.created_at,
  }));
}

function isWarehouseStockMovement(row) {
  const reason = String(row.reason || row.sourceReason || '');
  if (/^POS Sale/i.test(reason) || /^Sales Return/i.test(reason)) return false;
  return row.type === 'stock_in' || row.type === 'stock_out';
}

function listPendingStockMovements() {
  return listStockMovements({ limit: 5000 }).filter((row) => {
    const status = String(row.syncStatus || 'PENDING').toUpperCase();
    const hasPushPayload = !!(row.payload && typeof row.payload === 'object') || !!String(row.sourceReason || '').trim();
    return status !== 'SYNCED' && isWarehouseStockMovement(row) && hasPushPayload;
  });
}

function markStockMovementSynced(id) {
  run(`UPDATE stock_movements SET sync_status = 'SYNCED' WHERE id = ?`, [id]);
  persist();
}

function markStockMovementFailed(id) {
  run(`UPDATE stock_movements SET sync_status = 'FAILED' WHERE id = ?`, [id]);
  persist();
}

function addLocalSale(sale) {
  const id = sale.id || `local-sale-${Date.now()}`;
  run(
    `INSERT INTO local_sales (id, payload, status, created_at) VALUES (?, ?, 'pending', ?)
     ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`,
    [id, JSON.stringify(sale), sale.createdAt || new Date().toISOString()]
  );
  persist();
  return id;
}

/**
 * Upsert a cloud sale into local_sales for the Sales register.
 * If a pending local-sale-* row shares the same invoice, replace it so
 * Get-from-Cloud / live refresh matches Flutter's cloud list.
 */
function upsertLocalSaleFromCloud(sale) {
  if (!sale || typeof sale !== 'object') return null;
  const id = String(sale.id || sale._id || '').trim();
  if (!id) return null;
  const inv = String(sale.invoiceNumber || sale.orderNumber || '')
    .trim()
    .toLowerCase();
  if (inv) {
    const existing = all(`SELECT id, payload FROM local_sales`);
    for (const row of existing) {
      if (String(row.id) === id) continue;
      let payload = {};
      try {
        payload = JSON.parse(row.payload || '{}');
      } catch (_) {
        payload = {};
      }
      const rowInv = String(payload.invoiceNumber || payload.orderNumber || '')
        .trim()
        .toLowerCase();
      if (rowInv && rowInv === inv) {
        run(`DELETE FROM local_sales WHERE id = ?`, [row.id]);
      }
    }
  }
  const payload = {
    ...sale,
    id,
    _id: id,
    createdAt: sale.createdAt || sale.date || new Date().toISOString(),
  };
  run(
    `INSERT INTO local_sales (id, payload, status, created_at) VALUES (?, ?, 'synced', ?)
     ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, status = 'synced'`,
    [id, JSON.stringify(payload), payload.createdAt]
  );
  persist();
  return id;
}

function updateLocalSalePayload(id, patch = {}) {
  const row = get(`SELECT payload, status, created_at FROM local_sales WHERE id = ?`, [id]);
  if (!row) return null;
  const sale = { ...parseJson(row.payload, {}), ...patch, id };
  run(`UPDATE local_sales SET payload = ? WHERE id = ?`, [JSON.stringify(sale), id]);
  persist();
  return sale;
}

function listPendingSales() {
  return all(`SELECT * FROM local_sales WHERE status = 'pending'`).map((row) => ({
    id: row.id,
    ...JSON.parse(row.payload || '{}'),
  }));
}

/**
 * Return every local sale (pending + synced), newest first, for offline-first
 * display on the Sell screen's sales register without hitting the API.
 */
function listAllLocalSales() {
  return all(`SELECT * FROM local_sales ORDER BY created_at DESC`).map((row) => {
    const sale = JSON.parse(row.payload || '{}');
    return {
      ...sale,
      id: row.id,
      createdAt: sale.createdAt || row.created_at,
      syncStatus: row.status,
    };
  });
}

/** Keep synced sales for history, returns lookup and reports — just flag them. */
function markLocalSaleSynced(id) {
  run(`UPDATE local_sales SET status = 'synced' WHERE id = ?`, [id]);
  persist();
}

function deleteLocalSale(id) {
  run(`DELETE FROM local_sales WHERE id = ?`, [id]);
  persist();
}

function addLocalReturn(ret) {
  const id = ret.id || `local-return-${Date.now()}`;
  run(
    `INSERT INTO local_returns (id, sale_id, payload, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`,
    [id, ret.saleId || '', JSON.stringify(ret), ret.createdAt || new Date().toISOString()]
  );
  persist();
  return id;
}

function listAllLocalReturns() {
  return all(`SELECT * FROM local_returns ORDER BY created_at DESC`).map((row) => ({
    id: row.id,
    ...JSON.parse(row.payload || '{}'),
  }));
}

function listCatalog() {
  const parents = all(
    `SELECT * FROM categories WHERE is_deleted = 0 AND (parent_id IS NULL OR parent_id = '') ORDER BY name`
  );
  const subs = all(`SELECT * FROM subcategories WHERE is_deleted = 0 ORDER BY name`);
  return parents.map((p) => {
    const image = resolveMediaUrl(p.image || '');
    return {
      id: p.id,
      name: p.name,
      code: p.code || '',
      description: p.description || '',
      image,
      mainImage: image,
      isActive: p.is_active === 1,
      subCategories: subs
        .filter((s) => s.category_id === p.id)
        .map((s) => {
          const subImage = resolveMediaUrl(s.image || '');
          return {
            id: s.id,
            name: s.name,
            code: s.code || '',
            description: s.description || '',
            image: subImage,
            mainImage: subImage,
            categoryId: s.category_id,
            isActive: s.is_active === 1,
          };
        }),
    };
  });
}

function saveCategory(payload = {}) {
  const name = String(payload.name || '').trim();
  if (!name) return { success: false, message: 'Name is required' };
  const id = payload.id || crypto.randomUUID();
  const prev = get('SELECT sync_id, sync_status, last_synced_at, image FROM categories WHERE id = ?', [id]);
  const syncId = String(payload.syncId || prev?.sync_id || crypto.randomUUID()).trim();
  const image = String(payload.mainImage || payload.image || '').trim() || prev?.image || '';
  upsertCategory({
    id,
    syncId,
    syncStatus: 'PENDING',
    name,
    code: payload.code || '',
    description: payload.description || '',
    mainImage: image,
    image,
    _localImageUpdate: true,
    isActive: payload.isActive !== false,
    isDeleted: false,
  });
  // Category images stay on this POS only (never cloud). Always write local image explicitly.
  if (payload.mainImage !== undefined || payload.image !== undefined) {
    const nextImage = String(payload.mainImage || payload.image || '').trim();
    run(`UPDATE categories SET image = ?, sync_status = 'PENDING', updated_at = ? WHERE id = ?`,
      [nextImage || null, new Date().toISOString(), id]);
  }
  persist();
  return {
    success: true,
    data: {
      id,
      name,
      syncId,
      code: payload.code || '',
      description: payload.description || '',
      image: String(payload.mainImage || payload.image || image || ''),
      mainImage: String(payload.mainImage || payload.image || image || ''),
    },
  };
}

function deleteCategory(id) {
  if (!id) return { success: false, message: 'Category id is required' };
  const now = new Date().toISOString();
  run(`UPDATE categories SET is_deleted = 1, sync_status = 'PENDING', updated_at = ? WHERE id = ?`, [now, id]);
  run(`UPDATE subcategories SET is_deleted = 1, sync_status = 'PENDING', updated_at = ? WHERE category_id = ?`, [now, id]);
  persist();
  return { success: true };
}

function saveSubcategory(payload = {}) {
  const name = String(payload.name || '').trim();
  const categoryId = payload.categoryId || payload.parentId;
  if (!name) return { success: false, message: 'Name is required' };
  if (!categoryId) return { success: false, message: 'Parent category is required' };
  const id = payload.id || crypto.randomUUID();
  const prev = get('SELECT sync_id, sync_status, image FROM subcategories WHERE id = ?', [id]);
  const syncId = String(payload.syncId || prev?.sync_id || crypto.randomUUID()).trim();
  const image = String(payload.mainImage || payload.image || '').trim() || prev?.image || '';
  upsertSubcategory({
    id,
    syncId,
    syncStatus: 'PENDING',
    categoryId,
    name,
    code: payload.code || '',
    description: payload.description || '',
    mainImage: image,
    image,
    _localImageUpdate: true,
    isActive: payload.isActive !== false,
    isDeleted: false,
  });
  if (payload.mainImage !== undefined || payload.image !== undefined) {
    const nextImage = String(payload.mainImage || payload.image || '').trim();
    run(`UPDATE subcategories SET image = ?, sync_status = 'PENDING', updated_at = ? WHERE id = ?`,
      [nextImage || null, new Date().toISOString(), id]);
  }
  persist();
  return {
    success: true,
    data: {
      id,
      name,
      syncId,
      categoryId,
      code: payload.code || '',
      description: payload.description || '',
      image: String(payload.mainImage || payload.image || image || ''),
      mainImage: String(payload.mainImage || payload.image || image || ''),
    },
  };
}

function deleteSubcategory(id) {
  if (!id) return { success: false, message: 'Subcategory id is required' };
  run(`UPDATE subcategories SET is_deleted = 1, sync_status = 'PENDING', updated_at = ? WHERE id = ?`, [new Date().toISOString(), id]);
  persist();
  return { success: true };
}

function listProducts() {
  return all(
    `SELECT p.*, c.name AS category_name, s.name AS subcategory_name
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN subcategories s ON s.id = p.subcategory_id
     WHERE p.is_deleted = 0
     ORDER BY p.name`
  ).map((row) => ({
    ...mapProduct(row),
    categoryName: row.category_name || '',
    subcategoryName: row.subcategory_name || '',
  }));
}

/** Restore cost_price when lean sync wiped it (cost column / payload = 0). */
function patchProductCost(id, cost) {
  const productId = String(id || '').trim();
  const n = Number(cost);
  if (!productId || !Number.isFinite(n) || n < 0) return false;
  const row = get('SELECT cost_price, payload FROM products WHERE id = ?', [productId]);
  if (!row) return false;
  if (Number(row.cost_price) > 0) return false;
  const extra = parseJson(row.payload, {});
  extra.costPrice = n;
  run(
    `UPDATE products SET cost_price = ?, payload = ? WHERE id = ?`,
    [n, JSON.stringify(extra), productId]
  );
  persist();
  return true;
}

function generateSku(name) {
  const prefix = String(name || 'PRD').replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase() || 'PRD';
  let n = Number(get('SELECT COUNT(*) AS n FROM products')?.n || 0) + 1;
  let sku = `${prefix}-${String(n).padStart(5, '0')}`;
  while (get('SELECT id FROM products WHERE sku = ? AND is_deleted = 0', [sku])) {
    n += 1;
    sku = `${prefix}-${String(n).padStart(5, '0')}`;
  }
  return sku;
}

function saveProduct(payload = {}) {
  const name = String(payload.name || '').trim();
  if (!name) return { success: false, message: 'Name is required' };
  const id = payload.id || crypto.randomUUID();
  const existing = get('SELECT payload, is_active, sync_status, updated_at FROM products WHERE id = ?', [id]);
  const prev = parseJson(existing?.payload, {});
  let sku = String(payload.sku || prev.sku || '').trim();
  if (!sku) sku = generateSku(name);
  const barcode = String(payload.barcode || payload.barcodeNumber || sku).trim();
  const qrCode = String(payload.qrCode || sku).trim();
  const images = Array.isArray(payload.images)
    ? payload.images.filter(Boolean)
    : [payload.mainImage || payload.image].filter(Boolean);
  let categoryId = payload.categoryId || payload.category || null;
  let subcategoryId = payload.subcategoryId || payload.subCategory || null;
  // The UI's "category" picker often holds a leaf SUBCATEGORY id. Auto-fill
  // subcategory_id so the row carries both links; the push resolves syncIds
  // from either column (see listPendingSync).
  const subRef = categoryId
    ? get('SELECT id, category_id FROM subcategories WHERE id = ? AND is_deleted = 0', [categoryId])
    : null;
  if (subRef && !subcategoryId) subcategoryId = subRef.id;
  const merged = {
    ...prev,
    ...payload,
    id,
    syncId: String(payload.syncId || prev.syncId || crypto.randomUUID()).trim(),
    syncStatus: 'PENDING',
    name,
    sku,
    barcode,
    barcodeNumber: barcode,
    qrCode,
    categoryId,
    subcategoryId,
    category: payload.category || categoryId || '',
    subCategory: subcategoryId || payload.subCategory || '',
    sellingPrice: Number(payload.sellingPrice ?? payload.price ?? 0),
    price: Number(payload.sellingPrice ?? payload.price ?? 0),
    costPrice: Number(payload.costPrice || 0),
    landingCost: Number(payload.landingCost || 0),
    taxRate: Number(payload.taxRate || 0),
    taxType: payload.taxType || payload.taxTypeName || 'Exclusive',
    currentStock: Number(payload.currentStock ?? 0),
    images,
    mainImage: payload.mainImage || payload.image || images[0] || '',
    image: payload.image || payload.mainImage || images[0] || '',
    isActive: payload.isActive ?? (existing ? existing.is_active !== 0 : true),
    reactivateFrom: payload.isActive === false ? null :
      existing?.is_active === 0 && existing.sync_status === 'SYNCED' && payload.isActive === true
        ? existing.updated_at : existing?.sync_status !== 'SYNCED' ? prev.reactivateFrom : null,
    isDeleted: false,
    updatedAt: new Date().toISOString(),
  };
  upsertProduct({ ...merged, payload: JSON.stringify(merged) });
  persist();
  return { success: true, data: { id, name, sku } };
}

function setCachedProductStatus(id, isActive, serverUpdatedAt = null) {
  const row = get('SELECT payload, is_deleted, sync_status, updated_at FROM products WHERE id = ?', [id]);
  if (!row || row.is_deleted) return { success: false, message: 'Item unavailable.' };
  const payload = parseJson(row.payload, {});
  const synced = row.sync_status === 'SYNCED';
  const updatedAt = serverUpdatedAt
    ? (synced ? serverUpdatedAt : row.updated_at)
    : new Date().toISOString();
  const reactivation = !serverUpdatedAt && isActive && synced ? row.updated_at
    : !serverUpdatedAt && isActive ? payload.reactivateFrom : null;
  const syncStatus = serverUpdatedAt ? row.sync_status : 'PENDING';
  run('UPDATE products SET is_active = ?, sync_status = ?, updated_at = ?, payload = ? WHERE id = ?', [
    isActive ? 1 : 0, syncStatus, updatedAt,
    JSON.stringify({ ...payload, isActive, syncStatus, updatedAt, reactivateFrom: reactivation }),
    id,
  ]);
  persist();
  return { success: true, data: { pending: !serverUpdatedAt } };
}

function confirmProductInBin(ids) {
  for (const id of new Set(ids)) {
    run(`UPDATE products SET is_active = 0, is_deleted = 1, sync_status = 'SYNCED' WHERE id = ?`, [id]);
  }
  persist();
}

function deleteProduct(id) {
  if (!id) return { success: false, message: 'Product id is required' };
  run(`UPDATE products SET is_deleted = 1, sync_status = 'PENDING', updated_at = ? WHERE id = ?`, [new Date().toISOString(), id]);
  persist();
  return { success: true };
}

const SYNC_PENDING = 'PENDING';
const SYNC_SYNCED = 'SYNCED';
const SYNC_FAILED = 'FAILED';

function newSyncId() {
  return crypto.randomUUID();
}

/** Rewrites JSON reference keys inside product payloads after an id change. */
function fixProductPayloadRefs(oldId, newId) {
  const rows = all('SELECT id, payload FROM products');
  const keys = ['categoryId', 'category', 'subcategoryId', 'subCategory', 'parentId'];
  for (const r of rows) {
    const parsed = parseJson(r.payload, {});
    let changed = false;
    for (const k of keys) {
      if (parsed[k] && String(parsed[k]) === String(oldId)) {
        parsed[k] = newId;
        changed = true;
      }
    }
    if (changed) {
      run('UPDATE products SET payload = ? WHERE id = ?', [JSON.stringify(parsed), r.id]);
    }
  }
}

/** Renames a parent category's primary key to its cloud id and fixes references. */
function renameCategoryId(oldId, newId) {
  if (!oldId || !newId || oldId === newId) return;
  const tmp = `__tmp_${oldId}_${newId}`;
  run('DELETE FROM categories WHERE id = ?', [tmp]); // stale tmp from an interrupted rename
  try {
    run('INSERT INTO categories (id, name, parent_id, is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at) SELECT ?, name, parent_id, is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at FROM categories WHERE id = ?', [tmp, oldId]);
    run('DELETE FROM categories WHERE id = ?', [oldId]);
  } catch { /* tmp collision guard */ }
  run(`UPDATE subcategories SET category_id = ? WHERE category_id = ?`, [newId, oldId]);
  run(`UPDATE categories SET parent_id = ? WHERE parent_id = ?`, [newId, oldId]);
  run(`UPDATE products SET category_id = ? WHERE category_id = ?`, [newId, oldId]);
  fixProductPayloadRefs(oldId, newId);
  const moved = get('SELECT id FROM categories WHERE id = ?', [tmp]);
  if (moved) {
    const target = get('SELECT id FROM categories WHERE id = ?', [newId]);
    if (target) {
      // Cloud row already exists locally (pulled earlier) — keep it and drop
      // the tmp copy instead of failing with UNIQUE constraint.
      run('DELETE FROM categories WHERE id = ?', [tmp]);
    } else {
      run('UPDATE categories SET id = ? WHERE id = ?', [newId, tmp]);
    }
  }
}

function renameSubcategoryId(oldId, newId) {
  if (!oldId || !newId || oldId === newId) return;
  const tmp = `__tmp_${oldId}_${newId}`;
  run('DELETE FROM subcategories WHERE id = ?', [tmp]); // stale tmp from an interrupted rename
  try {
    run('INSERT INTO subcategories (id, category_id, name, code, description, is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at) SELECT ?, category_id, name, code, description, is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at FROM subcategories WHERE id = ?', [tmp, oldId]);
    run('DELETE FROM subcategories WHERE id = ?', [oldId]);
  } catch { /* tmp collision guard */ }
  run(`UPDATE products SET subcategory_id = ? WHERE subcategory_id = ?`, [newId, oldId]);
  fixProductPayloadRefs(oldId, newId);
  const moved = get('SELECT id FROM subcategories WHERE id = ?', [tmp]);
  if (moved) {
    const target = get('SELECT id FROM subcategories WHERE id = ?', [newId]);
    if (target) {
      run('DELETE FROM subcategories WHERE id = ?', [tmp]);
    } else {
      run('UPDATE subcategories SET id = ? WHERE id = ?', [newId, tmp]);
    }
  }
}

function renameProductId(oldId, newId) {
  if (!oldId || !newId || oldId === newId) return;
  const tmp = `__tmp_${oldId}_${newId}`;
  run('DELETE FROM products WHERE id = ?', [tmp]); 
  try {
    run('INSERT INTO products (id, category_id, subcategory_id, name, sku, barcode, price, tax_rate, tax_type, current_stock, image, description, cost_price, payload, is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at) SELECT ?, category_id, subcategory_id, name, sku, barcode, price, tax_rate, tax_type, current_stock, image, description, cost_price, payload, is_active, is_deleted, updated_at, sync_id, sync_status, last_synced_at FROM products WHERE id = ?', [tmp, oldId]);
    run('DELETE FROM products WHERE id = ?', [oldId]);
  } catch { /* tmp collision guard */ }
  const moved = get('SELECT id FROM products WHERE id = ?', [tmp]);
  if (moved) {
    const target = get('SELECT id FROM products WHERE id = ?', [newId]);
    if (target) {
      run('DELETE FROM products WHERE id = ?', [tmp]);
    } else {
      run('UPDATE products SET id = ? WHERE id = ?', [newId, tmp]);
    }
  }
}

/**
 * A previous bug assigned one UUID to every row whose sync_id was NULL.
 * Shared sync ids make Push treat thousands of products as one cloud record,
 * then fail on SKU unique constraints and retry the whole catalog every time.
 */
function repairDuplicateAndMissingSyncIds() {
  let changed = 0;
  for (const table of ['categories', 'subcategories', 'products']) {
    const missing = all(
      `SELECT id FROM ${table} WHERE sync_id IS NULL OR TRIM(sync_id) = ''`
    );
    for (const row of missing) {
      run(
        `UPDATE ${table}
         SET sync_id = ?
         WHERE id = ?`,
        [crypto.randomUUID(), row.id]
      );
      changed += 1;
    }

    const dups = all(
      `SELECT sync_id FROM ${table}
       WHERE sync_id IS NOT NULL AND TRIM(sync_id) != ''
       GROUP BY sync_id
       HAVING COUNT(*) > 1`
    );
    for (const dup of dups) {
      const rows = all(`SELECT id FROM ${table} WHERE sync_id = ?`, [dup.sync_id]);
      for (const row of rows.slice(1)) {
        run(
          `UPDATE ${table} SET sync_id = ? WHERE id = ?`,
          [crypto.randomUUID(), row.id]
        );
        changed += 1;
      }
      run(
        `UPDATE ${table} SET sync_status = '${SYNC_PENDING}'
         WHERE sync_id = ? AND sync_status = '${SYNC_FAILED}'`,
        [dup.sync_id]
      );
    }
  }
  if (changed) {
    console.log(`[sqlite] repaired ${changed} missing/duplicate sync id(s)`);
    persist();
  }
  return changed;
}

// Older releases marked items synced after stripping inline photos. A missing
// acknowledgement also picks those up without resending prices or inventory.
const pendingPhoto = `sync_status = 'SYNCED' AND is_deleted = 0
  AND uploaded_photo_url IS NULL AND image LIKE 'data:image/%'`;

function pendingPhotoIds() {
  return all(`SELECT id FROM products WHERE ${pendingPhoto}`).map(row => row.id);
}

function pendingPhotoById(id) {
  return get(`SELECT image, name FROM products WHERE id = ? AND ${pendingPhoto}`, [id]);
}

function finishPhoto(id, image, url) {
  run('UPDATE products SET uploaded_photo_url = ? WHERE id = ? AND image = ?', [url, id, image]);
  persist();
}

function listPendingSync() {
  const now = new Date().toISOString();
  repairDuplicateAndMissingSyncIds();

  const categories = all(
    `SELECT c.* FROM categories c
     WHERE c.sync_status IN ('PENDING', 'FAILED')
       AND (c.is_deleted = 0 OR c.is_deleted IS NULL)`
  ).map((row) => ({
    id: row.id,
    syncId: row.sync_id || newSyncId(),
    name: row.name || '',
    code: row.code || '',
    description: row.description || '',
    // Category images are POS-local only — never push to cloud
    isActive: row.is_active !== 0,
    isDeleted: row.is_deleted === 1,
    updatedAt: row.updated_at || now,
  }));

  const subcategories = all(
    `SELECT s.*, p.sync_id AS parent_sync_id FROM subcategories s
     LEFT JOIN categories p ON p.id = s.category_id
     WHERE s.sync_status IN ('PENDING', 'FAILED')
       AND (s.is_deleted = 0 OR s.is_deleted IS NULL)`
  ).map((row) => ({
    id: row.id,
    syncId: row.sync_id || newSyncId(),
    name: row.name || '',
    parentSyncId: row.parent_sync_id || '',
    code: row.code || '',
    description: row.description || '',
    // Subcategory images are POS-local only — never push to cloud
    isActive: row.is_active !== 0,
    isDeleted: row.is_deleted === 1,
    updatedAt: row.updated_at || now,
  }));

  const products = all(
    `SELECT pr.*,
            c.sync_id  AS category_sync_id,
            s.sync_id  AS subcategory_sync_id,
            s2.sync_id AS sub_via_cat_sync_id,
            p2.sync_id AS parent_via_sub_sync_id,
            c.name     AS category_name,
            s.name     AS subcategory_name,
            s2.name    AS sub_via_cat_name,
            p2.name    AS parent_via_sub_name
     FROM products pr
     LEFT JOIN categories c ON c.id = pr.category_id
     LEFT JOIN subcategories s ON s.id = pr.subcategory_id
     LEFT JOIN subcategories s2 ON s2.id = pr.category_id
     LEFT JOIN categories p2 ON p2.id = s2.category_id
     WHERE pr.sync_status IN ('PENDING', 'FAILED')
       AND (pr.is_deleted = 0 OR pr.is_deleted IS NULL)`
  ).map((row) => {
    const extra = parseJson(row.payload, {});
    const subcategorySyncId = row.subcategory_sync_id || row.sub_via_cat_sync_id || '';
    const categorySyncId = row.category_sync_id || row.parent_via_sub_sync_id || '';
    const subcategoryName = row.subcategory_name || row.sub_via_cat_name || '';
    const categoryName = row.category_name || row.parent_via_sub_name || '';
    return {
      id: row.id,
      syncId: row.sync_id || newSyncId(),
      name: row.name || '',
      sku: row.sku || extra.sku || '',
      barcode: row.barcode || extra.barcodeNumber || extra.barcode || '',
      sellingPrice: Number(row.price ?? extra.sellingPrice ?? 0),
      wholesalePrice: Number(extra.wholesalePrice ?? 0),
      minWholesaleQty: Number(extra.minWholesaleQty ?? 0),
      costPrice: Number(row.cost_price ?? extra.costPrice ?? 0),
      taxRate: Number(row.tax_rate ?? extra.taxRate ?? 0),
      taxType: row.tax_type || extra.taxType || 'Exclusive',
      currentStock: Number(row.current_stock ?? extra.currentStock ?? 0),
      mainImage: row.image || extra.mainImage || '',
      trackInventory: extra.trackInventory !== false,
      itemType: extra.itemType || 'READY_ITEM',
      showInPos: extra.showInPos !== false,
      stockUnitName: row.stock_unit_name || extra.stockUnitName || extra.stockUnit || 'Pcs',
      salesUnitName: extra.salesUnitName || extra.salesUnit || row.stock_unit_name || 'Pcs',
      purchaseUnitName: extra.purchaseUnitName || extra.purchaseUnit || row.stock_unit_name || 'Pcs',
      salesConversionFactor: Number(extra.salesConversionFactor ?? 1) || 1,
      purchaseConversionFactor: Number(extra.purchaseConversionFactor ?? 1) || 1,
      allowFractionalQty: Boolean(extra.allowFractionalQty),
      categorySyncId,
      subcategorySyncId,
      categoryName,
      subcategoryName,
      isActive: row.is_active !== 0,
      ...(row.is_active && extra.reactivateFrom ? { reactivateFrom: extra.reactivateFrom } : {}),
      isDeleted: row.is_deleted === 1,
      updatedAt: row.updated_at || now,
    };
  });

  return sanitizeRecordsForPush({ categories, subcategories, products });
}

/**
 * Base64 data-URL images (added from the product form) can be megabytes each
 * and blow past the backend's JSON body limit (HTTP 413). The local replica
 * keeps them for offline display, but the push only carries http(s) URLs —
 * inline data: URLs are stripped before upload.
 */
function stripInlineImages(value) {
  if (typeof value === 'string') {
    return value.startsWith('data:') ? '' : value;
  }
  if (Array.isArray(value)) {
    return value.filter((v) => !(typeof v === 'string' && v.startsWith('data:')));
  }
  return value;
}

const PUSH_IMAGE_FIELDS = ['mainImage', 'image', 'imageUrl', 'images', 'logo', 'icon'];

function sanitizeRecordsForPush(records) {
  const clean = (rec) => {
    if (!rec || typeof rec !== 'object') return rec;
    const out = { ...rec };
    for (const field of PUSH_IMAGE_FIELDS) {
      if (out[field] !== undefined) out[field] = stripInlineImages(out[field]);
    }
    return out;
  };
  return {
    categories: (records.categories || []).map(clean),
    subcategories: (records.subcategories || []).map(clean),
    products: (records.products || []).map(clean),
  };
}

/**
 * Applies the result of a successful Local -> Cloud upload:
 *  - aligns local primary keys to the returned cloud ids (so parent/child and
 *    product references stay consistent when the catalog is pulled back),
 *  - marks each pushed record SYNCED and records lastSyncedAt.
 * Failed records are kept PENDING/FAILED so they are retried next sync.
 *
 * @param {object} result ingest result: { pushed, mapping, summary }
 */
function markSynced(result, sent) {
  if (!result || !result.pushed) return false;
  const mapping = result.mapping || {};
  const now = new Date().toISOString();
  const groups = [
    { list: result.pushed.categories || [], table: 'categories', rename: renameCategoryId },
    { list: result.pushed.subcategories || [], table: 'subcategories', rename: renameSubcategoryId },
    { list: result.pushed.products || [], table: 'products', rename: renameProductId },
  ];

  for (const group of groups) {
    const versions = new Map((sent?.[group.table] || []).map(r => [r.syncId, r.updatedAt]));
    for (const item of group.list) {
      if (sent) {
        const row = get(`SELECT updated_at FROM ${group.table} WHERE sync_id = ?`, [item.syncId]);
        if (!row || !versions.has(item.syncId) || row.updated_at !== versions.get(item.syncId)) continue;
      }
      if (!item || item.action === 'failed' || !item.syncId) continue;
      const cloudId = mapping[item.syncId] || item.cloudId;
      if (cloudId) {
        try {
          const local = get(`SELECT id FROM ${group.table} WHERE sync_id = ?`, [item.syncId]);
          if (local) group.rename(local.id, cloudId);
        } catch (err) {
          console.warn('[sqlite] id realign skipped:', err.message);
        }
      }
      run(
        `UPDATE ${group.table} SET sync_status = '${SYNC_SYNCED}', last_synced_at = ?, updated_at = COALESCE(?, updated_at) WHERE sync_id = ?`,
        [now, item.updatedAt || null, item.syncId]
      );
    }
  }
  persist();
  return true;
}

/** Marks local records that the backend reported as failed as retryable FAILED. */
function markFailed(failedItems = []) {
  const groups = ['categories', 'subcategories', 'products'];
  for (const item of failedItems) {
    if (!item || !item.syncId) continue;
    for (const table of groups) {
      run(`UPDATE ${table} SET sync_status = '${SYNC_FAILED}' WHERE sync_id = ?`, [item.syncId]);
    }
  }
  persist();
}

/** Counts pending (unsynced) records per entity for status/summary UIs. */
function pendingCounts() {
  return {
    categories: get(`SELECT COUNT(*) AS n FROM categories WHERE sync_status != '${SYNC_SYNCED}' OR sync_status IS NULL`)?.n || 0,
    subcategories: get(`SELECT COUNT(*) AS n FROM subcategories WHERE sync_status != '${SYNC_SYNCED}' OR sync_status IS NULL`)?.n || 0,
    products: get(`SELECT COUNT(*) AS n FROM products WHERE sync_status != '${SYNC_SYNCED}' OR sync_status IS NULL OR (${pendingPhoto})`)?.n || 0,
    suppliers: get(`SELECT COUNT(*) AS n FROM suppliers WHERE sync_status != '${SYNC_SYNCED}' OR sync_status IS NULL`)?.n || 0,
    stockMovements: listPendingStockMovements().length,
  };
}

module.exports = {
  open,
  close,
  persist,
  switchCompany,
  isOpen,
  isOpenForCompany,
  getActiveCompanyId,
  getCursor,
  resetCursor,
  clearCatalog,
  snapshotLocalPosOverlays,
  restoreLocalPosOverlays,
  reloadFromDisk,
  reloadFromDiskSafe,
  applyPage,
  missingVersions,
  keepOnlyProductIds,
  searchProducts,
  findByScanCode,
  findInactiveSaleItem,
  searchCustomers,
  getCustomerById,
  upsertCustomer,
  updateCustomerFields,
  addCustomerLedgerEntries,
  getCustomerBalances,
  getAllCustomerBalances,
  reconcilePosCredit,
  saveCustomerBases,
  hasCustomerBase,
  reconcilePosPayments,
  listCustomerLedger,
  listHistoricalLedger,
  listLedgerBetween,
  reverseLedgerForReference,

  getCategoryTree,
  counts,
  addLocalSale,
  upsertLocalSaleFromCloud,
  updateLocalSalePayload,
  listPendingSales,
  listAllLocalSales,
  markLocalSaleSynced,
  deleteLocalSale,
  addLocalReturn,
  listAllLocalReturns,
  listCatalog,
  listSuppliers,
  saveSupplier,
  deleteSupplier,
  listPendingSuppliers,
  markSupplierCloudSynced,
  markSupplierFailed,
  renameSupplierId,
  saveCategory,
  deleteCategory,
  saveSubcategory,
  deleteSubcategory,
  listProducts,
  patchProductCost,
  saveProduct,
  deleteProduct,
  confirmProductInBin,
  setCachedProductStatus,
  newSyncId,
  listPendingSync, pendingPhotoIds, pendingPhotoById, finishPhoto,
  markSynced,
  markFailed,
  pendingCounts,
  isUnsyncedProduct,
  applyConfirmedSaleStock,
  adjustProductStockLocally,
  addStockMovement,
  listStockMovements,
  listPendingStockMovements,
  markStockMovementSynced,
  markStockMovementFailed,
};
