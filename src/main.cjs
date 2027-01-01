
// Force consistent userData path so dev mode (electron .) uses the same folder
// as packaged builds — otherwise categories/products/sales are all blank because
// '~/Library/Application Support/Electron' (dev default) is empty.
const { app: _appForName } = require('electron');
try { _appForName.setName('accounting-desktop-app'); } catch { /* main process only */ }

const {
  app,
  BrowserWindow,
  BrowserView,
  ipcMain,
  Menu,
  shell,
  dialog,
  globalShortcut,
  session,
  nativeImage,
} = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

try {
  require('electron-reload')(__dirname, {
    electron: path.join(__dirname, '..', 'node_modules', '.bin', 'electron'),
    hardResetMethod: 'exit',
    ignored: /node_modules|[\/\\]\./,
  });
} catch {
}

const config = require('./config.cjs');
const windowState = require('./window-state.cjs');
const authStore = require('./auth-store.cjs');
const { setupAutoUpdate } = require('./updater.cjs');
const backendApi = require('./backend-api.cjs');
const desktopNotifications = require('./desktop-notifications.cjs');
const onesignalBridge = require('./onesignal-bridge.cjs');
const posApi = require('./pos-api.cjs');
const salesApi = require('./sales-api.cjs');
const localDb = require('./local-db.cjs');
const masterSqlite = require('./master-sqlite.cjs');
const masterSync = require('./master-sync.cjs');
const posAccountsSync = require('./pos-accounts-sync.cjs');
const machineInfo = require('./machine-info.cjs');
const driveBackup = require('./drive-backup/service.cjs');

const isMac = process.platform === 'darwin';
const isDev = !app.isPackaged;

if (isDev) {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
}

const TITLEBAR_HEIGHT = config.TITLEBAR_HEIGHT || 36;
const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const injectSource = fs.readFileSync(path.join(__dirname, 'inject-session.js'), 'utf8');

let mainWindow = null;
let splashWindow = null;
let titleBarView = null;
let appView = null;
let sessionWatchTimer = null;
let pendingForcedLogout = false;
let rendererOrigin = config.DEFAULT_LOCAL;
let shown = false;
let pendingLogin = null;
let activeShift = null;

function userData() {
  return app.getPath('userData');
}

function resolveCompanyId(user, session) {
  return String(
    session?.activeCompanyId ||
      user?.activeCompanyId ||
      posApi.getActiveCompanyId?.() ||
      user?.companyId ||
      user?.company_id ||
      user?.company?.id ||
      user?.company?._id ||
      ''
  ).trim();
}

function applyApiCompanyContext(companyId) {
  const id = String(companyId || '').trim();
  if (typeof posApi.setActiveCompanyId === 'function') {
    posApi.setActiveCompanyId(id);
  }
  return id;
}

function showCompanySelectScreen() {
  appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'company-select.html'));
}

async function enrichUserProfile(user, token, companyId) {
  if (!user || !token) return user;
  try {
    const me = await backendApi.getMe(token, companyId || resolveCompanyId(user));
    if (!me) return user;
    return {
      ...user,
      ...me,
      company: { ...(user.company || {}), ...(me.company || {}) },
      businessDetails: { ...(user.businessDetails || {}), ...(me.businessDetails || {}) },
      organizationName: me.organizationName || user.organizationName || me.company?.name || '',
    };
  } catch (err) {
    console.warn('[scope] enrichUserProfile failed:', err.message);
    return user;
  }
}

let switchLocalDataChain = Promise.resolve();

async function switchLocalDataForCompany(user) {
  const runSwitch = async () => {
    let companyId = resolveCompanyId(user);
    if (!companyId) {
      companyId = '_default';
      console.warn('[scope] no companyId on user — using default local scope');
    }
    if (
      masterSqlite.isOpenForCompany(companyId) &&
      localDb.getActiveCompanyId() === companyId
    ) {
      activeShift = localDb.getActiveShift();
      return true;
    }
    localDb.setCompanyScope(companyId);
    await masterSqlite.switchCompany(userData(), companyId);
    activeShift = localDb.getActiveShift();
    try {
      await appView?.webContents.executeJavaScript(
        `try{sessionStorage.removeItem('pos_synced_catalog');}catch(e){}`
      );
    } catch {
      /* renderer may not be ready */
    }
    try {
      appView?.webContents.send('pos:company-scope-changed', { companyId });
    } catch {
      /* renderer may not be ready */
    }
    console.log('[scope] local data switched to company', companyId);
    return true;
  };

  switchLocalDataChain = switchLocalDataChain.then(runSwitch, runSwitch);
  return switchLocalDataChain;
}

async function ensureCatalogOpen(user) {
  const companyId = resolveCompanyId(user) || '_default';
  if (masterSqlite.isOpenForCompany(companyId) && localDb.getActiveCompanyId() === companyId) {
    return true;
  }
  await switchLocalDataForCompany(user || {});
  return masterSqlite.isOpen();
}

function showLoginScreen(opts = {}) {
  stopDesktopNotifications();
  pendingLogin = null;
  const message = typeof opts === 'string' ? opts : opts?.message;
  const reason = typeof opts === 'object' ? opts?.reason || opts?.code : undefined;
  const query = {};
  if (message) query.msg = String(message);
  if (reason) query.reason = String(reason);
  const loadOpts = Object.keys(query).length ? { query } : undefined;
  appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'login.html'), loadOpts);
}

function isNetworkAccessError(message) {
  return /fetch|ECONNREFUSED|ENOTFOUND|network|timed out|Cannot reach/i.test(String(message || ''));
}

async function validateSessionAccess(token) {
  if (!token) {
    return { ok: false, code: 'NO_SESSION', message: 'Please sign in.' };
  }
  const res = await posApi.fetchSessionStatus(token);
  if (res.success) {
    const payload = res.data || {};
    if (payload.ok === false) {
      return {
        ok: false,
        code: payload.code || 'SUBSCRIPTION_EXPIRED',
        message: payload.message || 'Your subscription has expired. Please subscribe to continue.',
        data: payload,
      };
    }
    return { ok: true, code: 'OK', data: payload };
  }
  if (!res.status && isNetworkAccessError(res.message)) {
    return { ok: true, code: 'OFFLINE', offline: true };
  }
  if (res.code === 'COMPANY_INACTIVE') {
    return { ok: false, code: res.code, message: res.message };
  }
  if (res.status === 401) {
    return {
      ok: false,
      code: res.code || 'USER_INACTIVE',
      message: res.message || 'Your account has been deactivated. Please contact support.',
    };
  }
  if (res.status === 403 && res.code) {
    return { ok: false, code: res.code, message: res.message };
  }
  return {
    ok: false,
    code: 'SESSION_INVALID',
    message: res.message || 'Session expired. Please sign in again.',
  };
}

async function forceLogoutWithReason(code, message) {
  if (pendingForcedLogout) return;
  pendingForcedLogout = true;
  appView?.webContents.send('auth:access-denied', { code, message });
  setTimeout(() => {
    authStore.clearSession(userData());
    pendingLogin = null;
    activeShift = null;
    try { localDb.saveActiveShift(null); } catch { /* ignore */ }
    showLoginScreen({ message, reason: code });
    pendingForcedLogout = false;
  }, 5000);
}

function showShiftScreen() {
  appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'shift.html'));
}

function showSellScreen(user) {
  const authUser = user || requireAuth()?.session?.user;
  const posMode = authUser ? resolvePosMode(authUser) : 'retail';
  appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'sell.html'), {
    query: { posMode },
  });
}

function showRestaurantPosScreen(tab = 'counter') {
  appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'restaurant-pos.html'), {
    query: { tab: String(tab || 'counter') },
  });
}

function startDesktopNotifications() {
  desktopNotifications.start(appView, requireAuth, mainWindow);
  const auth = requireAuth();
  const userId = auth?.session?.user?.id;
  const preloadPath = path.join(__dirname, 'preload.cjs');
  onesignalBridge
    .start({ userId, preloadPath, parent: mainWindow })
    .then((res) => {
      if (res?.ok) {
        console.log('[desktop] OneSignal bridge ready ·', res.externalId);
      } else {
        console.warn('[desktop] OneSignal bridge skipped ·', res?.reason || 'unknown');
      }
    })
    .catch((err) => {
      console.warn('[desktop] OneSignal bridge failed:', err?.message || err);
    });
}

function stopDesktopNotifications() {
  desktopNotifications.stop();
  onesignalBridge.stop();
}

function resolvePosMode(user) {
  return String(user?.posMode || user?.company?.posMode || 'retail').toLowerCase();
}

function isKitchenRole(user) {
  return String(user?.role || '').toLowerCase() === 'kitchen';
}

function enterPosForUser(user) {
  if (resolvePosMode(user) === 'restaurant' && isKitchenRole(user)) {
    showRestaurantPosScreen('kitchen');
    return;
  }
  showSellScreen(user);
}

function showSalesScreen() {
  appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'sales.html'));
}

function showManagementScreen() {
  appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'management.html'));
}

function showRegisterScreen() {
  appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'register.html'));
}

function showCategoriesScreen() {
  const load = () => {
    const timestamp = Date.now();
    appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'categories.html'), {
      query: { t: timestamp }
    });
  };
  if (appView?.webContents.session) {
    appView.webContents.session.clearCache().catch(() => {}).finally(load);
  } else {
    load();
  }
}

function showProductsScreen() {
  const load = () => {
    const timestamp = Date.now();
    appView?.webContents.loadFile(path.join(__dirname, 'renderer', 'products.html'), {
      query: { t: timestamp }
    });
  };
  if (appView?.webContents.session) {
    appView.webContents.session.clearCache().catch(() => {}).finally(load);
  } else {
    load();
  }
}

function showPosScreen() {
  showShiftScreen();
}

async function loadAuthOrPos() {
  const session = authStore.getValidSession(userData());
  if (!session?.accessToken) {
    showLoginScreen();
    return;
  }
  const check = await validateSessionAccess(session.accessToken);
  if (!check.ok) {
    await forceLogoutWithReason(check.code, check.message);
    return;
  }
  const activeId = resolveCompanyId(session.user, session);
  applyApiCompanyContext(activeId);
  const user = await enrichUserProfile(session.user, session.accessToken, activeId);
  const boundUser = user
    ? {
        ...user,
        companyId: activeId || resolveCompanyId(user, session),
        activeCompanyId: activeId || resolveCompanyId(user, session),
      }
    : session.user;
  if (boundUser) {
    authStore.writeSession(userData(), {
      ...session,
      user: boundUser,
      activeCompanyId: boundUser.companyId || activeId,
    });
    applyApiCompanyContext(boundUser.companyId || activeId);
    await switchLocalDataForCompany(boundUser);
  }
  showShiftScreen();
}

function isAdminUser(user) {
  const role = String(user?.role || '').toLowerCase().trim();
  return (
    role === 'admin' ||
    role === 'owner' ||
    role === 'superadmin' ||
    role === 'company_admin' ||
    user?.isLocationAdmin === true
  );
}

/** Assigned location IDs. null = company-wide / all. Admins and users with no warehouse assignment are company-wide. */
function getUserLocationIds(user) {
  if (!user) return [];
  if (isAdminUser(user)) return null;
  if (Array.isArray(user.locationIds) && user.locationIds.length) {
    return user.locationIds.map(String);
  }
  if (Array.isArray(user.locations) && user.locations.length) {
    return user.locations.map((l) => String(l.id || l._id || '')).filter(Boolean);
  }
  // No warehouse assignment = company-wide access
  return null;
}

function filterLocationsForUser(user, list) {
  const rows = Array.isArray(list) ? list : [];
  const allowed = getUserLocationIds(user);
  if (allowed === null) return rows; // admin — all
  if (!allowed.length) return [];
  const set = new Set(allowed);
  return rows.filter((l) => set.has(String(l.id || l._id || '')));
}

function getUserAssignedTerminalId(user) {
  const id = user?.assignedTerminalId || user?.assigned_terminal_id;
  return id ? String(id).trim() : '';
}

function filterTerminalsForUser(user, list) {
  const rows = Array.isArray(list) ? list : [];
  const assignedTerminalId = getUserAssignedTerminalId(user);

  if (assignedTerminalId && !isAdminUser(user)) {
    const match = rows.filter((t) => String(t.id) === assignedTerminalId);
    return match.length ? match : [];
  }

  const allowed = getUserLocationIds(user);
  if (allowed === null) return rows; // admin / company-wide — all
  if (!allowed.length) return rows.filter((t) => !String(t.locationId || t.location?.id || '').trim());
  const set = new Set(allowed);
  return rows.filter((t) => {
    const locId = String(t.locationId || t.location?.id || '').trim();
    // Company-wide terminals (no warehouse) + terminals at assigned warehouses
    return !locId || set.has(locId);
  });
}

function normalizeServerShift(serverShift, user, terminals) {
  if (!serverShift) return null;
  const rows = Array.isArray(terminals) ? terminals : [];
  const terminal =
    serverShift.terminal ||
    rows.find((t) => String(t.id) === String(serverShift.terminalId)) ||
    null;
  const cashier = serverShift.cashier || {};
  const uid = currentUserId(user);
  return {
    id: serverShift.id,
    terminalId: serverShift.terminalId,
    locationId: terminal?.locationId || terminal?.location?.id || null,
    userId: serverShift.cashierId || cashier.id || uid,
    cashierId: serverShift.cashierId || cashier.id || uid,
    status: serverShift.status,
    openingCash: Number(serverShift.openingCash || 0),
    openedAt: serverShift.openedAt,
    suspendedAt: serverShift.suspendedAt || null,
    terminal: terminal
      ? {
          ...terminal,
          location: terminal.location || serverShift.terminal?.location || null,
        }
      : serverShift.terminal || null,
    cashier: {
      id: cashier.id || serverShift.cashierId || uid,
      name:
        [cashier.firstName, cashier.lastName].filter(Boolean).join(' ') ||
        [user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
        user?.email ||
        '',
      role: user?.role,
    },
    fromServer: true,
  };
}

function shiftAllowedForUser(shift, user, terminals) {
  if (!shift) return false;
  if (isAdminUser(user)) return true;
  const uid = currentUserId(user);
  const shiftUser = String(shift.cashier?.id || shift.userId || shift.cashierId || '').trim();
  // Cashier owns this shift — always allow resume on re-login (same PC or not)
  if (shiftUser && uid && shiftUser === uid) return true;
  if (shiftUser && uid && shiftUser !== uid) return false;
  const assignedTerminalId = getUserAssignedTerminalId(user);
  if (assignedTerminalId && String(shift.terminalId) !== assignedTerminalId) return false;
  const allowed = filterTerminalsForUser(user, terminals);
  return allowed.some((t) => String(t.id) === String(shift.terminalId));
}

async function hydrateShiftFromServer(token, user) {
  if (!token) return null;
  try {
    const res = await posApi.getCurrentShift(token);
    if (!res.success || !res.data) return null;
    const terminals = filterTerminalsForUser(user, localDb.getTerminals());
    const normalized = normalizeServerShift(res.data, user, terminals);
    if (!shiftAllowedForUser(normalized, user, terminals)) return null;
    activeShift = normalized;
    localDb.saveActiveShift(normalized);
    return normalized;
  } catch (err) {
    console.warn('[shift] server hydrate failed:', err.message);
    return null;
  }
}

function currentUserId(sessionOrUser) {
  const u = sessionOrUser?.user || sessionOrUser || {};
  return String(u.id || u._id || sessionOrUser?.userId || '').trim();
}

/** Resolve locationId from a sale/return/held record (stamped or via terminal cache). */
function resolveRecordLocationId(record) {
  if (!record || typeof record !== 'object') return '';
  const direct = String(record.locationId || record.location?.id || '').trim();
  if (direct && direct !== 'all') return direct;
  const termId = String(record.terminalId || record.terminal?.id || '').trim();
  if (!termId) return '';
  try {
    const terminals = localDb.getTerminals();
    const t = (terminals || []).find((x) => String(x.id) === termId);
    return String(t?.locationId || t?.location?.id || '').trim();
  } catch {
    return '';
  }
}

/**
 * Non-admin: keep only records for their assigned location(s).
 * Prefer locationId; fall back to cashier/userId match so old untagged rows
 * belonging to this cashier still show; hide other locations' data.
 */
function filterRecordsForUser(user, records) {
  const rows = Array.isArray(records) ? records : [];
  const allowed = getUserLocationIds(user);
  if (allowed === null) return rows; // admin — everything
  const uid = currentUserId(user);
  if (!allowed.length) {
    // No warehouse assignment — company-wide / untagged rows only
    return rows.filter((r) => {
      const locId = resolveRecordLocationId(r);
      if (!locId) return true;
      const cashier = String(r.cashierId || r.userId || r.cashier?.id || '').trim();
      return uid && cashier && cashier === uid;
    });
  }
  const set = new Set(allowed.map(String));
  return rows.filter((r) => {
    const locId = resolveRecordLocationId(r);
    if (locId) return set.has(locId);
    // Untagged / company-wide row: only show if clearly this cashier's
    const cashier = String(r.cashierId || r.userId || r.cashier?.id || '').trim();
    return uid && cashier && cashier === uid;
  });
}

/** Stamp user/location onto offline POS payloads before local persist. */
/** 'STORE_CREDIT' | 'POINTS' | 'ACCOUNT' | null for a payment method label. */
function customerTenderKind(method) {
  const m = String(method || '').toLowerCase();
  if (m.includes('store credit')) return 'STORE_CREDIT';
  if (m.includes('loyalty') || m.includes('points')) return 'POINTS';
  if (m.includes('credit') || m.includes('on account')) return 'ACCOUNT';
  return null;
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Ledger rows a sale produces for its customer. Throws (sale is rejected) when a
 * customer tender is not covered by the balance — the renderer checks first, this
 * is the last line of defence against double-spend from two windows.
 */
function buildSaleLedgerEntries(sale, auth) {
  const pays = Array.isArray(sale.payments) ? sale.payments : [];
  let creditUsed = 0;
  let pointsUsed = 0;
  let accountCharge = 0;
  for (const p of pays) {
    const kind = customerTenderKind(p.paymentMethod);
    if (kind === 'STORE_CREDIT') creditUsed += Number(p.amount) || 0;
    else if (kind === 'POINTS') pointsUsed += Number(p.points) || 0;
    else if (kind === 'ACCOUNT') accountCharge += Number(p.amount) || 0;
  }
  const earned = Math.max(0, Math.floor(Number(sale.loyaltyEarned) || 0));
  const customerId = String(sale.customerId || '').trim();
  if (!customerId) {
    if (creditUsed || pointsUsed || accountCharge) {
      throw new Error('Select a customer to use store credit, loyalty points or on-account payment.');
    }
    return [];
  }

  const bal = masterSqlite.getCustomerBalances(customerId);
  if (creditUsed > bal.storeCredit + 0.009) {
    throw new Error(`Store credit balance is only ${roundMoney(bal.storeCredit).toFixed(2)}.`);
  }
  if (pointsUsed > bal.points + 0.0001) {
    throw new Error(`Customer has only ${bal.points} loyalty points.`);
  }
  if (accountCharge > 0) {
    const row = masterSqlite.getCustomerById(customerId);
    let payload = {};
    try { payload = JSON.parse(row?.payload || '{}'); } catch { payload = {}; }
    const limit = Number(payload.creditLimit || 0);
    const policy = String(payload.creditPolicy || 'WARN').toUpperCase();
    if (limit > 0 && policy === 'BLOCK' && bal.accountBalance + accountCharge > limit + 0.009) {
      throw new Error(`Credit limit exceeded. Available: ${roundMoney(limit - bal.accountBalance).toFixed(2)}`);
    }
  }

  const createdBy = currentUserId(auth.session?.user);
  const entries = [];
  if (creditUsed) entries.push({ customerId, kind: 'CREDIT', type: 'REDEEM', amount: -roundMoney(creditUsed), note: 'Paid with store credit', createdBy });
  if (pointsUsed) entries.push({ customerId, kind: 'POINTS', type: 'REDEEM', points: -pointsUsed, note: 'Points redeemed on sale', createdBy });
  if (accountCharge) entries.push({ customerId, kind: 'ACCOUNT', type: 'CHARGE', amount: roundMoney(accountCharge), note: 'Sale on account', createdBy });
  if (earned) entries.push({ customerId, kind: 'POINTS', type: 'EARN', points: earned, note: 'Points earned on sale', createdBy });
  return entries;
}

function returnLineKey(item) {
  return String(item?.productId || item?.productName || item?.name || '').trim().toLowerCase();
}

/** Quantity already returned per line for one sale (from the permanent local returns log). */
function returnedQtyBySale(saleId) {
  const out = new Map();
  if (!saleId) return out;
  for (const r of masterSqlite.listAllLocalReturns() || []) {
    if (String(r.originalSaleId || r.saleId || '') !== String(saleId)) continue;
    for (const item of r.items || []) {
      const key = returnLineKey(item);
      out.set(key, (out.get(key) || 0) + (Number(item.quantity) || 0));
    }
  }
  return out;
}

/** Totals for a stored sale, rebuilding grand total for older rows that lack it. */
function saleGrandTotal(sale) {
  const explicit = Number(sale.grandTotal ?? sale.totalAmount ?? sale.total ?? sale.finalTotal ?? 0);
  if (sale.grandTotal != null || explicit > 0) return explicit;
  const items = sale.items || [];
  const lines = items.reduce((sum, i) => sum + (Number(i.lineTotal) || (Number(i.quantity || 0) * Number(i.unitPrice || 0))), 0);
  return Math.max(0, lines - (Number(sale.discountTotal) || 0));
}

function customerSaleStats(customerId, sales) {
  const mine = sales.filter((s) => String(s.customerId || '') === String(customerId) && !s.voided && s.status !== 'Voided');
  const totalSpent = mine.reduce((sum, s) => sum + saleGrandTotal(s), 0);
  const last = mine.reduce((acc, s) => {
    const t = new Date(s.createdAt || 0).getTime();
    return t > acc ? t : acc;
  }, 0);
  return {
    visits: mine.length,
    totalSpent: roundMoney(totalSpent),
    avgTicket: mine.length ? roundMoney(totalSpent / mine.length) : 0,
    lastVisit: last ? new Date(last).toISOString() : null,
  };
}

function stampScopedPayload(auth, payload = {}) {
  const user = auth.session?.user || {};
  const uid = currentUserId(user);
  const terminal =
    activeShift?.terminal ||
    (() => {
      try {
        return (localDb.getTerminals() || []).find(
          (t) => String(t.id) === String(activeShift?.terminalId || payload.terminalId || '')
        );
      } catch {
        return null;
      }
    })();
  // Only stamp warehouse when the terminal (or payload) explicitly has one —
  // never fall back to a default / first user location.
  const locationId =
    String(payload.locationId || '').trim() ||
    String(activeShift?.terminal?.locationId || activeShift?.terminal?.location?.id || '').trim() ||
    String(terminal?.locationId || terminal?.location?.id || '').trim() ||
    '';

  return {
    ...payload,
    companyId:
      posApi.getActiveCompanyId?.() ||
      resolveCompanyId(user) ||
      payload.companyId ||
      undefined,
    shiftId: activeShift?.id || payload.shiftId,
    terminalId: activeShift?.terminalId || payload.terminalId || terminal?.id,
    locationId: locationId || undefined,
    userId: uid || undefined,
    cashierId: uid || undefined,
    cashierName:
      payload.cashierName ||
      [user.firstName, user.lastName].filter(Boolean).join(' ') ||
      user.email ||
      undefined,
  };
}

/** Clear active shift if it belongs to another user / out-of-scope location. */
function resetActiveShiftForUser(user) {
  try {
    const saved = localDb.getActiveShift();
    if (!saved) {
      activeShift = null;
      return;
    }
    const uid = currentUserId(user);
    const shiftUser = String(saved.cashier?.id || saved.userId || saved.cashierId || '').trim();
    const locId = String(
      saved.terminal?.locationId || saved.terminal?.location?.id || saved.locationId || ''
    ).trim();
    const allowed = getUserLocationIds(user);
    const locOk = allowed === null || !locId || allowed.includes(locId);
    const userOk = !shiftUser || !uid || shiftUser === uid;
    const assignedTerminalId = getUserAssignedTerminalId(user);
    const terminalOk =
      !assignedTerminalId || String(saved.terminalId || '') === assignedTerminalId;
    if (!locOk || !userOk || !terminalOk || saved.status === 'Closed') {
      console.log('[scope] clearing active shift for new user/location scope');
      localDb.saveActiveShift(null);
      activeShift = null;
      return;
    }
    activeShift = saved;
  } catch (err) {
    console.warn('[scope] resetActiveShift failed', err.message);
    activeShift = null;
  }
}

/** Pull locations + terminals from cloud (or session.user.locations) and cache locally, scoped. */
async function refreshScopedCatalogCaches(token, user) {
  let locations = [];
  let terminals = [];

  try {
    const locRes = await posApi.listLocations(token);
    if (locRes?.success && Array.isArray(locRes.data)) {
      locations = locRes.data;
    }
  } catch (err) {
    console.warn('[scope] listLocations failed:', err.message);
  }

  // Fallback to locations embedded in login user object
  if (!locations.length && Array.isArray(user?.locations) && user.locations.length) {
    locations = user.locations;
  }

  locations = filterLocationsForUser(user, locations);
  try { localDb.saveLocations(locations); } catch (err) {
    console.warn('[scope] saveLocations failed:', err.message);
  }

  try {
    const termRes = await posApi.listTerminals(token);
    if (termRes?.success && Array.isArray(termRes.data)) {
      terminals = termRes.data;
    } else {
      console.warn('[scope] listTerminals:', termRes?.message || 'no data');
    }
  } catch (err) {
    console.warn('[scope] listTerminals failed:', err.message);
  }

  terminals = filterTerminalsForUser(user, terminals);

  // Drop any leftover offline placeholders — terminals must be created explicitly.
  terminals = terminals.filter((t) => !String(t.id || '').startsWith('local-term-'));

  try { localDb.saveTerminals(terminals); } catch (err) {
    console.warn('[scope] saveTerminals failed:', err.message);
  }

  console.log(
    `[scope] cached ${locations.length} location(s), ${terminals.length} terminal(s)` +
    (isAdminUser(user) ? ' (admin=all)' : ' (scoped)')
  );
  return { locations, terminals };
}

function requireAuth() {
  // Prefer non-expired session; if disk read glitches, fall back to any readable session.
  let sessionData = authStore.getValidSession(userData());
  if (!sessionData?.accessToken) {
    sessionData = authStore.readSession(userData());
  }
  if (!sessionData?.accessToken) {
    return { ok: false, result: { success: false, message: 'Please sign in again' } };
  }
  if (authStore.isExpired(sessionData)) {
    return {
      ok: false,
      result: {
        success: false,
        message: 'Session expired. Please sign in again.',
        code: 'SESSION_EXPIRED',
      },
    };
  }
  const companyId = resolveCompanyId(sessionData.user, sessionData);
  if (companyId) applyApiCompanyContext(companyId);
  return { ok: true, session: sessionData };
}

function requireAdmin() {
  const auth = requireAuth();
  if (!auth.ok) return auth;
  if (!isAdminUser(auth.session.user)) {
    return { ok: false, result: { success: false, message: 'Admin access only' } };
  }
  return auth;
}

function sessionSeedScript(sessionData) {
  if (!sessionData?.accessToken) return '';
  const userJson =
    typeof sessionData.user === 'string'
      ? sessionData.user
      : JSON.stringify(sessionData.user || null);
  const payload = {
    accessToken: sessionData.accessToken,
    refreshToken: sessionData.refreshToken || '',
    userJson,
  };
  return `(function(){try{var s=${JSON.stringify(payload)};if(s.accessToken)localStorage.setItem('auth_token',s.accessToken);if(s.refreshToken)localStorage.setItem('refresh_token',s.refreshToken);if(s.userJson&&s.userJson!=='null')localStorage.setItem('user',s.userJson);localStorage.setItem('has_subscription_access','1');}catch(e){}})();`;
}

async function bindCompanyAndOpenPos(token, refreshToken, user, company) {
  const companyId = String(company?.id || company || '').trim();
  if (!companyId) {
    return { success: false, message: 'Select a company for this POS session' };
  }

  applyApiCompanyContext(companyId);

  try {
    await backendApi.setPrimaryCompany(token, companyId);
  } catch (err) {
    console.warn('[scope] setPrimaryCompany failed:', err.message);
  }

  let boundUser = {
    ...user,
    companyId,
    activeCompanyId: companyId,
    company:
      typeof company === 'object' && company
        ? { ...(user.company || {}), ...company, id: companyId }
        : { ...(user.company || {}), id: companyId },
    organizationName:
      (typeof company === 'object' && company?.name) ||
      user.organizationName ||
      user.company?.name ||
      '',
  };

  boundUser = await enrichUserProfile(boundUser, token, companyId);
  boundUser = {
    ...boundUser,
    companyId,
    activeCompanyId: companyId,
    company: {
      ...(boundUser.company || {}),
      ...(typeof company === 'object' && company ? company : {}),
      id: companyId,
    },
  };

  authStore.writeSession(userData(), {
    accessToken: token,
    refreshToken,
    user: boundUser,
    activeCompanyId: companyId,
  });
  await applyAuthCookies(token, refreshToken);
  pendingLogin = null;
  await switchLocalDataForCompany(boundUser);
  resetActiveShiftForUser(boundUser);

  try {
    if (Array.isArray(boundUser.locations) && boundUser.locations.length) {
      localDb.saveLocations(filterLocationsForUser(boundUser, boundUser.locations));
    }
    await refreshScopedCatalogCaches(token, boundUser);
  } catch (err) {
    console.warn('[desktop] scope cache seed failed:', err.message);
  }

  // Catalog sync can take a long time on remote APIs — do not block login UI on it.
  console.log('[scope] refreshing full company catalog for', companyId);
  masterSync.refreshCatalog(token, '').catch((err) => {
    console.warn('[scope] catalog refresh failed:', err?.message || err);
  });

  posApi.fetchTaxContext(token).then((taxRes) => {
    if (taxRes?.success && taxRes.data) {
      localDb.saveTaxContext(taxRes.data);
      console.log('[desktop] tax context cached · enabled=', Boolean(taxRes.data.enabled));
    }
  }).catch((err) => {
    console.warn('[desktop] tax context fetch failed:', err?.message || err);
  });

  console.log('[desktop] session ready for company', companyId, boundUser.email || boundUser.id);
  const access = await validateSessionAccess(token);
  if (!access.ok) {
    authStore.clearSession(userData());
    return { success: false, code: access.code, message: access.message };
  }

  startDesktopNotifications();

  const existingShift = await hydrateShiftFromServer(token, boundUser);
  if (existingShift?.status === 'Open') {
    console.log('[desktop] resuming open shift for', boundUser.email || boundUser.id);
    enterPosForUser(boundUser);
    return { success: true, resumed: true, companyId };
  }

  showShiftScreen();
  return { success: true, companyId };
}

async function completeLoginAndOpenPos(rawBody) {
  const picked = backendApi.pickAuth(rawBody);
  let { token, refreshToken, user } = picked;
  if (!token) {
    return { success: false, message: 'Login succeeded but no token was returned' };
  }
  if (!user) {
    user = await backendApi.getMe(token);
  }
  if (!user) {
    return { success: false, message: 'Login succeeded but user profile could not be loaded' };
  }

  user = await enrichUserProfile(user, token);

  if (!Array.isArray(user.locationIds) && Array.isArray(user.locations)) {
    user.locationIds = user.locations.map((l) => l.id || l._id).filter(Boolean);
  }
  if (user.isLocationAdmin == null) {
    user.isLocationAdmin = isAdminUser(user);
  }

  // Temporarily clear company header so /companies/mine returns DB preferred company
  applyApiCompanyContext('');

  let companies = [];
  let erpActiveCompanyId = '';
  try {
    const companiesRes = await backendApi.listMyCompanies(token);
    companies = Array.isArray(companiesRes.companies) ? companiesRes.companies : [];
    erpActiveCompanyId = String(
      companiesRes.preferredCompanyId || companiesRes.activeCompanyId || ''
    ).trim();
    if (erpActiveCompanyId === '__all__') erpActiveCompanyId = '';
  } catch (err) {
    console.warn('[scope] listMyCompanies failed:', err.message);
  }

  if (!companies.length && resolveCompanyId(user)) {
    companies = [
      {
        id: resolveCompanyId(user),
        name: user.company?.name || user.organizationName || 'Company',
        logo: user.company?.logo || user.businessDetails?.logo || '',
        isPrimary: true,
      },
    ];
    erpActiveCompanyId = erpActiveCompanyId || resolveCompanyId(user);
  }

  // Multiple companies: always show picker so child (e.g. GreatLink) can be chosen
  // over parent home company. Pre-select ERP preferred / primary.
  if (companies.length > 1) {
    const preferred =
      companies.find((c) => String(c.id) === erpActiveCompanyId) ||
      companies.find((c) => c.isPrimary) ||
      companies[0];
    pendingLogin = {
      token,
      refreshToken,
      user,
      companies,
      activeCompanyId: preferred?.id || erpActiveCompanyId || '',
    };
    authStore.writeSession(userData(), {
      accessToken: token,
      refreshToken,
      user,
      activeCompanyId: '',
    });
    showCompanySelectScreen();
    return { success: true, needsCompany: true, companies };
  }

  // Follow ERP preferred / active company when only one membership or clear preferred
  const erpActive =
    companies.find((c) => String(c.id) === erpActiveCompanyId) || null;
  if (erpActive?.id) {
    return bindCompanyAndOpenPos(token, refreshToken, user, erpActive);
  }

  if (companies.length === 1 && companies[0]?.id) {
    return bindCompanyAndOpenPos(token, refreshToken, user, companies[0]);
  }

  return { success: false, message: 'No company found for this account' };
}

async function applyAuthCookies(accessToken, refreshToken) {
  const ses = session.fromPartition('persist:bison-pos');
  const url = rendererOrigin;
  const expires = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;
  const base = { url, path: '/', sameSite: 'lax', expirationDate: expires };
  try {
    if (accessToken) {
      await ses.cookies.set({ ...base, name: 'auth_token', value: accessToken, httpOnly: true });
    }
    if (refreshToken) {
      await ses.cookies.set({ ...base, name: 'refresh_token', value: refreshToken, httpOnly: true });
    }
    await ses.cookies.set({ ...base, name: 'bt_logged_in', value: '1', httpOnly: false });
    await ses.cookies.set({ ...base, name: 'subscription_access', value: '1', httpOnly: false });
    await ses.cookies.set({ ...base, name: 'has_subscription_access', value: '1', httpOnly: false });
  } catch (err) {
    console.warn('[desktop] cookie sync failed', err.message);
  }
}

function applyRendererSecurity() {
  const csp = [
    "default-src 'self'",
    isDev
      ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:* http://localhost:*"
      : "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* wss: https:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');

  const ses = session.fromPartition('persist:bison-pos');
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media' || permission === 'clipboard-sanitized-write');
  });
  ses.setPermissionCheckHandler((_wc, permission) => (
    permission === 'media' || permission === 'clipboard-sanitized-write'
  ));
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url || '';
    if (url.includes('webpack-hmr') || url.includes('_next/webpack-hmr')) {
      callback({ cancel: true });
      return;
    }
    callback({});
  });
  ses.webRequest.onHeadersReceived((details, callback) => {
    const isNextHmr = (details.url || '').includes('webpack-hmr');
    const headers = { ...details.responseHeaders };
    if (!isNextHmr) headers['Content-Security-Policy'] = [csp];
    callback({ responseHeaders: headers });
  });
}

function waitForHttp(url, timeoutMs = 20_000) {
  const client = url.startsWith('https:') ? https : http;
  return new Promise((resolve) => {
    const started = Date.now();
    const ping = () => {
      const req = client.get(url, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('error', () => {
        if (Date.now() - started > timeoutMs) return resolve(false);
        setTimeout(ping, 500);
      });
    };
    ping();
  });
}

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 480,
    height: 320,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
}

function showMain() {
  if (shown || !mainWindow) return;
  shown = true;
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
  splashWindow = null;
  mainWindow.show();
}

function layoutViews() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [w, h] = mainWindow.getContentSize();
  titleBarView?.setBounds({ x: 0, y: 0, width: w, height: TITLEBAR_HEIGHT });
  appView?.setBounds({
    x: 0,
    y: TITLEBAR_HEIGHT,
    width: w,
    height: Math.max(0, h - TITLEBAR_HEIGHT),
  });
}

function createMainWindow() {
  const saved = windowState.load(userData());
  mainWindow = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: saved.x,
    y: saved.y,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0b2744',
    icon: ICON,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });

  windowState.track(userData(), mainWindow);
  if (saved.isMaximized) mainWindow.maximize();

  titleBarView = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
    },
  });

  appView = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      partition: 'persist:bison-pos',
      webSecurity: false,
    },
  });

  // TEMP DEBUG: forward renderer console to main stdout
  const logConsole = (msgOrEvent, maybeMsg, maybeLine, maybeSrc) => {
    const msg = typeof msgOrEvent === 'object' && msgOrEvent !== null
      ? `${msgOrEvent.message || ''} @ ${msgOrEvent.sourceId || ''}:${msgOrEvent.lineNumber ?? ''}`
      : `${maybeMsg} @ ${maybeSrc}:${maybeLine}`;
    console.log(`[renderer] ${msg}`);
  };
  appView.webContents.on('console-message', logConsole);
  appView.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame) console.error('[renderer] did-fail-load', code, desc, url);
  });
  appView.webContents.on('render-process-gone', (_e, details) => {
    console.error('[renderer] process-gone', details.reason);
  });
  appView.webContents.on('did-finish-load', () => {
    // FIX: persisted zoom (partition persist:bison-pos) breaks viewport/click mapping
    if (appView.webContents.getZoomLevel() !== 0) {
      console.log('[renderer] resetting persisted zoom:', appView.webContents.getZoomLevel());
      appView.webContents.setZoomLevel(0);
    }
    console.log('[renderer] finish url=', appView.webContents.getURL(), 'bounds=', JSON.stringify(appView.getBounds()));
  });

  mainWindow.addBrowserView(titleBarView);
  mainWindow.addBrowserView(appView);
  layoutViews();

  mainWindow.on('resize', layoutViews);
  mainWindow.on('maximize', () => {
    layoutViews();
    titleBarView?.webContents.send('window:maximized', true);
  });
  mainWindow.on('unmaximize', () => {
    layoutViews();
    titleBarView?.webContents.send('window:maximized', false);
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    titleBarView = null;
    appView = null;
  });

  titleBarView.webContents.loadFile(path.join(__dirname, 'titlebar.html'));

  if (isDev) {
    appView.webContents.openDevTools({ mode: 'detach' });
  }

  appView.webContents.setWindowOpenHandler(({ url }) => {
    // Allow blank/about:blank windows (used by the POS print/PDF report feature
    // via window.open('', '_blank', ...) + document.write).
    if (url === '' || String(url).startsWith('about:blank')) return { action: 'allow' };
    if (String(url).startsWith(rendererOrigin)) return { action: 'allow' };
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  appView.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('file://')) return;
    if (!url.startsWith(rendererOrigin)) {
      event.preventDefault();
      shell.openExternal(url);
      return;
    }
    try {
      const pathname = new URL(url).pathname;
      if (pathname.startsWith('/login') || pathname.startsWith('/plans')) {
        event.preventDefault();
        if (!authStore.getValidSession(userData())?.user) showLoginScreen();
        return;
      }
      if (!config.isDesktopAllowedPath(pathname)) {
        event.preventDefault();
        if (authStore.getValidSession(userData())?.user) showPosScreen();
        else showLoginScreen();
      }
    } catch {
      // keep navigation
    }
  });

  appView.webContents.on('dom-ready', async () => {
    const url = appView.webContents.getURL();
    if (url.startsWith('file://')) return;
    const s = authStore.getValidSession(userData());
    if (!s) return;
    try {
      await appView.webContents.executeJavaScript(sessionSeedScript(s));
    } catch {
      // ignore
    }
  });

  appView.webContents.on('did-navigate-in-page', async (_event, url) => {
    if (!url.startsWith(rendererOrigin)) return;
    let pathname = '/';
    try {
      pathname = new URL(url).pathname;
    } catch {
      return;
    }
    if (pathname === '/pos' || pathname.startsWith('/pos/')) return;
    const s = authStore.getValidSession(userData());
    if (pathname.startsWith('/login') || pathname.startsWith('/plans') || pathname.startsWith('/dashboard')) {
      if (!s?.user) {
        showLoginScreen();
        return;
      }
      try {
        await appView.webContents.executeJavaScript(sessionSeedScript(s));
      } catch {
        // ignore
      }
    }
  });

  appView.webContents.on('did-finish-load', async () => {
    const url = appView.webContents.getURL();
    if (url.startsWith('file://')) {
      showMain();
      return;
    }
    const s = authStore.getValidSession(userData());
    try {
      await appView.webContents.executeJavaScript(`${sessionSeedScript(s)}\n${injectSource}`);
    } catch {
      // ignore
    }
    posNeedsHydrateReload = false;
    showMain();
  });

  appView.webContents.on('did-fail-load', (_event, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    console.warn('[desktop] page failed to load:', code, desc, url);
    if (String(url || '').startsWith('file://')) return;
    setTimeout(() => {
      if (appView && !appView.webContents.isDestroyed()) loadAuthOrPos();
    }, 1500);
  });

  loadAuthOrPos();
  setTimeout(showMain, 8000);
}

function buildMenu() {
  const allowDevtools = isDev || process.env.ELECTRON_ALLOW_DEVTOOLS === '1';
  const template = [
    ...(isMac
      ? [
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
      ]
      : []),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        {
          label: 'Reload',
          accelerator: 'CommandOrControl+R',
          click: () => appView?.webContents.reload(),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(allowDevtools
          ? [
            {
              label: 'Toggle Developer Tools',
              accelerator: 'F12',
              click: () => appView?.webContents.toggleDevTools(),
            },
          ]
          : []),
      ],
    },
    {
      label: 'POS',
      submenu: [
        {
          label: 'Open POS',
          accelerator: 'CommandOrControl+Shift+P',
          click: () => showShiftScreen(),
        },
        {
          label: 'Login',
          accelerator: 'CommandOrControl+Shift+L',
          click: () => showLoginScreen(),
        },
        {
          label: 'POS Management (Admin)',
          accelerator: 'CommandOrControl+Shift+M',
          click: () => {
            const s = authStore.getValidSession(userData());
            if (!isAdminUser(s?.user)) return;
            showManagementScreen();
          },
        },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerShortcuts() {
  globalShortcut.register('CommandOrControl+Q', () => app.quit());
  globalShortcut.register('CommandOrControl+M', () => mainWindow?.minimize());
  globalShortcut.register('F11', () => {
    if (!mainWindow) return;
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
  });
} function parseProductSearchPayload(payload) {
  let src = payload;
  if (payload && typeof payload === 'object' && payload.query && typeof payload.query === 'object') {
    src = { ...payload, ...payload.query };
  }
  if (typeof src === 'string') {
    const p = new URLSearchParams(src);
    return {
      q: String(p.get('q') || p.get('query') || '').trim().toLowerCase(),
      categoryId: p.get('categoryId') || '',
      locationId: p.get('locationId') || '',
    };
  }
  const qRaw = src && typeof src.query === 'string' ? src.query : src?.q;
  return {
    q: String(qRaw == null ? '' : qRaw).trim().toLowerCase(),
    categoryId: String(src?.categoryId || ''),
    locationId: String(src?.locationId || ''),
  };
}

function collectCategoryIds(categoriesList, targetId) {
  const matchIds = new Set();

  function findAndCollect(list, findId, collectAll = false) {
    if (!list || !Array.isArray(list)) return false;
    for (const cat of list) {
      const cid = String(cat.id || cat._id || '');
      if (collectAll || cid === String(findId)) {
        matchIds.add(cid);
        // Collect all sub-categories recursively
        const children = cat.children || cat.subCategories || [];
        if (children.length > 0) {
          findAndCollect(children, findId, true);
        }
        if (cid === String(findId)) {
          return true; // found it
        }
      } else {
        const children = cat.children || cat.subCategories || [];
        if (children.length > 0) {
          const found = findAndCollect(children, findId, false);
          if (found) return true;
        }
      }
    }
    return false;
  }

  findAndCollect(categoriesList, targetId, false);
  return matchIds;
}

function registerIpc() {
  try {
    activeShift = localDb.getActiveShift();
  } catch (err) {
    console.warn('[registerIpc] failed to restore activeShift', err.message);
  }

  const handle = (channel, fn) => {
    try {
      ipcMain.removeHandler(channel);
    } catch (_) {
      /* not registered yet */
    }
    ipcMain.handle(channel, fn);
  };

  ipcMain.on('auth:getSessionSync', (event) => {
    const s = authStore.getValidSession(userData());
    event.returnValue = s
      ? backendApi.cloneJson({
        accessToken: s.accessToken,
        refreshToken: s.refreshToken || '',
        user: s.user || null,
        isAdmin: isAdminUser(s.user),
        locationIds: getUserLocationIds(s.user),
      })
      : null;
  });

  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', () => app.quit());
  ipcMain.handle('window:isMaximized', () => Boolean(mainWindow?.isMaximized()));

  /**
   * Thermal HTML → pure black/white bitmap → print.
   * Browser print of live fonts anti-aliases to gray; thermal heads dither that as
   * "light / blotchy". Printer self-test uses native fonts (solid). Rasterizing then
   * thresholding matches that solid look while keeping our HTML layout.
   */
  ipcMain.handle('print:thermalReceipt', async (_event, payload) => {
    const htmlBody = String(payload?.html || '');
    const paperMm = Number(payload?.widthMm) === 58 ? 58 : 80;
    if (!htmlBody) return { ok: false, error: 'empty-html' };

    // 203dpi head = 8 dots/mm. Black Copper's driver reports a wider page than the head
    // burns (even the Windows test page is clipped on the right), so stay at 66mm/44mm,
    // left-aligned, and render at exactly 8 dots/mm so the bitmap is never resampled.
    const printableMm = paperMm === 58 ? 44 : 66;
    const contentWidth = printableMm * 8;
    // Lay out at half the dot width then zoom 2x, so a 12px font is ~24 dots (~3mm) tall.
    const ZOOM = 2;
    const cssWidth = contentWidth / ZOOM;
    let renderWin = null;
    let printWin = null;
    const tmpFiles = [];

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const writeTemp = (name, contents) => {
      const filePath = path.join(app.getPath('temp'), name);
      fs.writeFileSync(filePath, contents, 'utf8');
      tmpFiles.push(filePath);
      return filePath;
    };

    try {
      renderWin = new BrowserWindow({
        show: false,
        width: contentWidth,
        height: 900,
        backgroundColor: '#ffffff',
        webPreferences: {
          offscreen: true,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });

      const renderCss =
        '*{box-sizing:border-box;margin:0;padding:0;}' +
        'html,body{width:' + cssWidth + 'px;background:#fff;color:#000;overflow:hidden;}' +
        'body{padding:2px 2px 12px;font-size:12px;line-height:1.3;}' +
        'body,.pos-receipt-paper,.pos-receipt-paper *{color:#000!important;' +
        'font-family:Arial,Tahoma,"Segoe UI",sans-serif!important;}' +
        '.pos-receipt-paper [style*="font-size:10px"],.pos-receipt-paper [style*="font-size:11px"]{font-size:12px!important;}' +
        '.pos-receipt-paper div,.pos-receipt-paper td{overflow-wrap:anywhere;word-break:break-word;}' +
        '.pos-receipt-paper [style*="padding:14px 12px"]{padding:4px 2px!important;}' +
        '.pos-receipt-paper{width:100%!important;max-width:100%!important;margin:0;padding:0!important;}' +
        'img{max-width:100%;height:auto;display:block;margin:0 auto;}' +
        'svg{max-width:100%;height:auto;display:block;margin:2px auto;}' +
        'table{width:100%;border-collapse:collapse;}';

      const renderHtml =
        '<!DOCTYPE html><html><head><meta charset="utf-8"/>' +
        '<style>' + renderCss + '</style></head><body>' + htmlBody + '</body></html>';

      const renderPath = writeTemp('bison-thermal-render-' + Date.now() + '.html', renderHtml);
      await renderWin.loadFile(renderPath);
      renderWin.webContents.setZoomFactor(ZOOM);
      await sleep(250);

      const scrollH = await renderWin.webContents.executeJavaScript(`
        (async () => {
          const imgs = Array.from(document.images || []);
          await Promise.all(imgs.map((img) => {
            if (img.complete) return Promise.resolve();
            return new Promise((res) => {
              img.onload = () => res();
              img.onerror = () => res();
              setTimeout(res, 2000);
            });
          }));
          return document.documentElement.scrollHeight || document.body.scrollHeight || 600;
        })()
      `);
      const h = Math.max(200, Math.min((Number(scrollH) || 600) * ZOOM, 9000));
      renderWin.setSize(contentWidth, h);
      await sleep(250);

      let captured = await renderWin.webContents.capturePage();
      // Windows display scaling (125%/150%) enlarges the capture — snap back to head dots.
      if (captured.getSize().width !== contentWidth) {
        captured = captured.resize({ width: contentWidth, quality: 'best' });
      }
      const size = captured.getSize();
      const bitmap = Buffer.from(captured.toBitmap());
      // BGRA → pure mono (gray anti-alias becomes solid black — like printer self-test)
      // Mid threshold keeps normal-weight strokes close to true width (200 fattened them).
      const THRESH = 165;
      for (let i = 0; i + 3 < bitmap.length; i += 4) {
        const b = bitmap[i];
        const g = bitmap[i + 1];
        const r = bitmap[i + 2];
        const gray = (r * 77 + g * 150 + b * 29) >> 8;
        const v = gray < THRESH ? 0 : 255;
        bitmap[i] = v;
        bitmap[i + 1] = v;
        bitmap[i + 2] = v;
        bitmap[i + 3] = 255;
      }

      const mono = nativeImage.createFromBitmap(bitmap, {
        width: size.width,
        height: size.height,
      });
      const pngPath = path.join(app.getPath('temp'), 'bison-thermal-' + Date.now() + '.png');
      fs.writeFileSync(pngPath, mono.toPNG());
      tmpFiles.push(pngPath);

      // Exact page height = no long blank feed (CSS "@page auto" is ignored by Chromium).
      const imgHeightMm = (size.height * printableMm) / size.width;
      const pageHeightMicrons = Math.ceil((imgHeightMm + 6) * 1000);

      printWin = new BrowserWindow({
        show: false,
        width: contentWidth,
        height: Math.min(size.height + 40, 2000),
        backgroundColor: '#ffffff',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });

      const printHtml =
        '<!DOCTYPE html><html><head><meta charset="utf-8"/>' +
        '<style>' +
        '@page{margin:0;}' +
        '@media print{*{ -webkit-print-color-adjust:exact!important;print-color-adjust:exact!important; }}' +
        'html,body{margin:0;padding:0;background:#fff;}' +
        'img{width:' + printableMm + 'mm;display:block;margin:0;image-rendering:pixelated;image-rendering:crisp-edges;}' +
        '</style></head><body><img src="file:///' + pngPath.replace(/\\/g, '/') + '"/></body></html>';

      const printPath = writeTemp('bison-thermal-print-' + Date.now() + '.html', printHtml);
      await printWin.loadFile(printPath);
      await sleep(250);

      await new Promise((resolve, reject) => {
        printWin.webContents.print(
          {
            silent: false,
            printBackground: true,
            margins: { marginType: 'none' },
            pageSize: { width: paperMm * 1000, height: pageHeightMicrons },
            scaleFactor: 100,
          },
          (success, failureReason) => {
            if (success) resolve();
            else reject(new Error(failureReason || 'print-cancelled'));
          }
        );
      });

      return { ok: true };
    } catch (err) {
      console.error('[thermal print]', err);
      return { ok: false, error: String(err?.message || err) };
    } finally {
      try { if (renderWin && !renderWin.isDestroyed()) renderWin.close(); } catch { /* ignore */ }
      try { if (printWin && !printWin.isDestroyed()) printWin.close(); } catch { /* ignore */ }
      // Spooler may still read the PNG briefly after print returns
      setTimeout(() => {
        for (const f of tmpFiles) {
          try { fs.unlinkSync(f); } catch { /* ignore */ }
        }
      }, 15000);
    }
  });

  ipcMain.handle('print:a4Html', require('./report-output.cjs').outputReport);

  ipcMain.handle('auth:saveSession', (_event, sessionData) => {
    if (!sessionData || !sessionData.accessToken) return false;
    const existing = authStore.readSession(userData()) || {};
    authStore.writeSession(userData(), {
      accessToken: sessionData.accessToken,
      refreshToken: sessionData.refreshToken || existing.refreshToken,
      user: sessionData.user || existing.user,
    });
    return true;
  });

  ipcMain.handle('auth:getSession', () => {
    const s = authStore.getValidSession(userData());
    if (!s) return null;
    const companyId = resolveCompanyId(s.user, s);
    if (companyId) applyApiCompanyContext(companyId);
    return {
      accessToken: s.accessToken,
      refreshToken: s.refreshToken,
      user: s.user,
      activeCompanyId: companyId,
      isAdmin: isAdminUser(s.user),
      locationIds: getUserLocationIds(s.user),
    };
  });

  ipcMain.handle('auth:clearSession', () => {
    authStore.clearSession(userData());
    pendingLogin = null;
    applyApiCompanyContext('');
    return true;
  });

  ipcMain.handle('auth:listCompanies', async () => {
    const pending = pendingLogin?.token
      ? pendingLogin
      : null;
    const session = authStore.getValidSession(userData());
    const token = pending?.token || session?.accessToken;
    if (!token) {
      return { success: false, message: 'Please sign in again', companies: [] };
    }
    if (Array.isArray(pending?.companies) && pending.companies.length) {
      return {
        success: true,
        companies: pending.companies,
        activeCompanyId: pending.activeCompanyId || pending.user?.companyId || '',
      };
    }
    const res = await backendApi.listMyCompanies(token);
    return {
      success: !!res.success,
      companies: res.companies || [],
      activeCompanyId: res.activeCompanyId || session?.activeCompanyId || '',
      message: res.message,
    };
  });

  ipcMain.handle('auth:selectCompany', async (_event, payload) => {
    const id = String(
      (payload && typeof payload === 'object' ? payload.companyId : payload) || ''
    ).trim();
    if (!id) return { success: false, message: 'Select a company' };

    const pending = pendingLogin?.token ? pendingLogin : null;
    const session = authStore.getValidSession(userData());
    const token = pending?.token || session?.accessToken;
    const refreshToken = pending?.refreshToken || session?.refreshToken || '';
    const user = pending?.user || session?.user;
    if (!token || !user) {
      return { success: false, message: 'Please sign in again' };
    }

    let company =
      (pending?.companies || []).find((c) => String(c.id) === id) ||
      null;
    if (!company) {
      const listed = await backendApi.listMyCompanies(token);
      company = (listed.companies || []).find((c) => String(c.id) === id) || { id };
    }

    return bindCompanyAndOpenPos(token, refreshToken, user, company);
  });

  ipcMain.handle('auth:login', async (_event, payload) => {
    const email = String(payload?.email || '').trim();
    const password = String(payload?.password || '');
    const result = await backendApi.login(email, password);
    if (!result.success) return result;
    const opened = await completeLoginAndOpenPos(result.data);
    if (!opened.success) {
      if (opened.code) {
        showLoginScreen({ message: opened.message, reason: opened.code });
      }
      return opened;
    }
    return { success: true, ...opened };
  });

  ipcMain.handle('auth:openLogin', () => {
    showLoginScreen();
    return true;
  });

  handle('onesignal:push', (_event, payload) => {
    try {
      return desktopNotifications.handleOneSignalPush(payload || {});
    } catch (err) {
      console.warn('[onesignal] push handle failed:', err?.message || err);
      return { shown: false, reason: 'error' };
    }
  });

  handle('onesignal:status', (_event, payload) => {
    console.log('[onesignal] bridge status', payload || {});
    return { ok: true };
  });

  handle('onesignal:getStatus', () => ({
    ...onesignalBridge.getStatus(),
    ...desktopNotifications.getStatus(),
  }));

  ipcMain.handle('auth:logout', (_event, payload) => {
    stopDesktopNotifications();
    pendingForcedLogout = false;
    authStore.clearSession(userData());
    pendingLogin = null;
    applyApiCompanyContext('');
    activeShift = null;
    try { localDb.saveActiveShift(null); } catch { /* ignore */ }
    showLoginScreen({
      message: payload?.message,
      reason: payload?.code,
    });
    return true;
  });

  ipcMain.handle('auth:checkAccess', async () => {
    const sessionData = authStore.getValidSession(userData());
    if (!sessionData?.accessToken) {
      return { ok: false, code: 'NO_SESSION', message: 'Please sign in again.' };
    }
    return validateSessionAccess(sessionData.accessToken);
  });

  handle('pos:listTerminals', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const list = filterTerminalsForUser(auth.session.user, localDb.getTerminals());
      return {
        success: true,
        data: list,
        scoped: !isAdminUser(auth.session.user),
        locationIds: getUserLocationIds(auth.session.user),
      };
    } catch (err) {
      return { success: true, data: [] };
    }
  });

  handle('pos:listLocations', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const list = filterLocationsForUser(auth.session.user, localDb.getLocations());
      return {
        success: true,
        data: list,
        scoped: !isAdminUser(auth.session.user),
        isAdmin: isAdminUser(auth.session.user),
        locationIds: getUserLocationIds(auth.session.user),
      };
    } catch (err) {
      return { success: true, data: [], isAdmin: isAdminUser(auth.session?.user) };
    }
  });

  handle('pos:syncMasterData', async (event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;

    // Company-wide catalog only — never prune by warehouse location
    const locationId = '';
    const push = payload?.push !== false;

    if (payload && payload.refresh) {
      const result = await masterSync.refreshCatalog(auth.session.accessToken, locationId, { push });
      console.log('[pos:syncMasterData] refresh', result?.counts, 'location all', result?.message || result?.success, 'push=', push);
      try {
        await refreshScopedCatalogCaches(auth.session.accessToken, auth.session.user);
      } catch (_) { /* ignore */ }
      if (!payload.skipReload) {
        setTimeout(() => {
          try { event.sender.reloadIgnoringCache(); } catch { /* window gone */ }
        }, 300);
      }
      return result;
    }
    return masterSync.syncMasterData(auth.session.accessToken, locationId, { push });
  });

  handle('pos:pushMasterData', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return masterSync.pushPendingCatalog(auth.session.accessToken);
  });

  handle('pos:syncBidirectional', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return masterSync.syncBidirectional(auth.session.accessToken);
  });

  handle('pos:getMasterSyncStatus', () => ({
    success: true,
    data: masterSqlite.counts(),
  }));

  ipcMain.handle('pos:getCurrentShift', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const user = auth.session.user;
    const terminals = filterTerminalsForUser(user, localDb.getTerminals());

    function packShift(shift) {
      if (!shift) return null;
      const terminal =
        terminals.find((t) => String(t.id) === String(shift.terminalId)) ||
        shift.terminal ||
        null;
      return {
        ...shift,
        terminal: terminal || shift.terminal || null,
        cashier: shift.cashier || {
          id: user?.id,
          name: [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.email,
        },
      };
    }

    const localShift = localDb.getActiveShift();

    // Suspended locally — show resume screen; do not pull stale Open from server
    if (localShift?.status === 'Suspended') {
      if (!shiftAllowedForUser(localShift, user, terminals)) {
        localDb.saveActiveShift(null);
        activeShift = null;
        return { success: true, data: null };
      }
      activeShift = localShift;
      return { success: true, data: packShift(localShift) };
    }

    if (!localShift || localShift.status === 'Closed') {
      const serverShift = await hydrateShiftFromServer(auth.session.accessToken, user);
      if (serverShift?.status === 'Suspended') {
        activeShift = serverShift;
        localDb.saveActiveShift(serverShift);
        return { success: true, data: packShift(serverShift) };
      }
      if (serverShift?.status === 'Open') {
        activeShift = serverShift;
        localDb.saveActiveShift(serverShift);
        return { success: true, data: packShift(serverShift) };
      }
      activeShift = null;
      return { success: true, data: null };
    }

    activeShift = localShift;
    if (!shiftAllowedForUser(localShift, user, terminals)) {
      console.warn('[scope] active shift outside user access — clearing');
      activeShift = null;
      localDb.saveActiveShift(null);
      return { success: true, data: null };
    }

    return { success: true, data: packShift(localShift) };
  });

  ipcMain.handle('pos:getActiveShift', () => activeShift);

  ipcMain.handle('pos:openShift', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;

    let terminalId = String(payload?.terminalId || '').trim();
    if (!terminalId) {
      return { success: false, message: 'Select a terminal first' };
    }

    let allowedTerminals = filterTerminalsForUser(auth.session.user, localDb.getTerminals());
    let terminal = allowedTerminals.find((t) => String(t.id) === terminalId);
    if (!terminal) {
      return {
        success: false,
        message: isAdminUser(auth.session.user)
          ? 'Terminal not found'
          : getUserAssignedTerminalId(auth.session.user)
            ? 'You can only use your assigned terminal'
            : 'You can only open a shift on an allowed terminal',
      };
    }

    const assignedTerminalId = getUserAssignedTerminalId(auth.session.user);
    if (assignedTerminalId && !isAdminUser(auth.session.user) && terminalId !== assignedTerminalId) {
      return { success: false, message: 'You can only open a shift on your assigned terminal' };
    }

    const locations = filterLocationsForUser(auth.session.user, localDb.getLocations());
    const location =
      locations.find((l) => String(l.id) === String(terminal.locationId || terminal.location?.id)) ||
      terminal.location ||
      null;

    const openingCash = Number(payload?.openingCash);
    const notes = payload?.notes || '';
    if (!Number.isFinite(openingCash) || openingCash <= 0) {
      return {
        success: false,
        message: 'Opening cash is required. Enter the cash in the drawer before starting.',
      };
    }

    if (String(terminalId).startsWith('local-term-') || terminalId === 'default-terminal') {
      return {
        success: false,
        message:
          'No POS terminal is set up yet. Ask an admin to create one in POS → Management → Terminals.',
      };
    }

    if (auth.session.accessToken) {
      const apiRes = await posApi.openShift(auth.session.accessToken, {
        terminalId,
        openingCash,
        notes,
      });
      if (apiRes?.success && apiRes.data) {
        const newShift = normalizeServerShift(apiRes.data, auth.session.user, allowedTerminals);
        activeShift = newShift;
        localDb.saveActiveShift(newShift);
        return { success: true, data: newShift };
      }
      if (apiRes?.status && !isNetworkAccessError(apiRes.message)) {
        const msg = String(apiRes.message || '');
        if (/already have an open|already in use|suspended shift/i.test(msg)) {
          const existing = await hydrateShiftFromServer(auth.session.accessToken, auth.session.user);
          if (existing && ['Open', 'Suspended'].includes(existing.status)) {
            if (existing.status === 'Suspended' && auth.session.accessToken && existing.id) {
              const resumeRes = await posApi.resumeShift(auth.session.accessToken, existing.id);
              if (resumeRes?.success && resumeRes.data) {
                const resumed = normalizeServerShift(resumeRes.data, auth.session.user, allowedTerminals);
                activeShift = { ...resumed, status: 'Open' };
                localDb.saveActiveShift(activeShift);
                return { success: true, data: activeShift, resumed: true };
              }
            }
            activeShift = existing.status === 'Open' ? existing : { ...existing, status: 'Open' };
            localDb.saveActiveShift(activeShift);
            return { success: true, data: activeShift, resumed: true };
          }
        }
        return { success: false, message: apiRes.message || 'Could not open shift' };
      }
    }

    const shiftId = `local-shift-${Date.now()}`;
    const newShift = {
      id: shiftId,
      terminalId: terminal.id,
      locationId: location?.id || terminal.locationId || null,
      userId: auth.session.user?.id,
      status: 'Open',
      openingCash,
      notes,
      openedAt: new Date().toISOString(),
      cashFlows: [],
      terminal: {
        ...terminal,
        location: location || terminal.location || null,
        locationId: location?.id || terminal.locationId || null,
      },
      cashier: {
        id: auth.session.user?.id,
        name: [auth.session.user?.firstName, auth.session.user?.lastName].filter(Boolean).join(' ') || auth.session.user?.email,
        role: auth.session.user?.role,
      },
    };
    activeShift = newShift;
    localDb.saveActiveShift(newShift);
    localDb.addShiftActionToQueue({ action: 'open', shiftId, payload: { terminalId, openingCash, notes } });
    return { success: true, data: newShift };
  });

  ipcMain.handle('pos:resumeShift', async (_event, shiftId) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;

    if (auth.session.accessToken && shiftId && !String(shiftId).startsWith('local-shift-')) {
      const apiRes = await posApi.resumeShift(auth.session.accessToken, shiftId);
      if (apiRes?.success && apiRes.data) {
        const terminals = filterTerminalsForUser(auth.session.user, localDb.getTerminals());
        const normalized = normalizeServerShift(apiRes.data, auth.session.user, terminals);
        activeShift = { ...normalized, status: 'Open' };
        localDb.saveActiveShift(activeShift);
        return { success: true, data: activeShift };
      }
      if (apiRes?.status && !isNetworkAccessError(apiRes.message)) {
        return { success: false, message: apiRes.message || 'Could not resume shift' };
      }
    }

    activeShift = localDb.getActiveShift();
    if (activeShift && activeShift.id === shiftId) {
      activeShift.status = 'Open';
      localDb.saveActiveShift(activeShift);
      localDb.addShiftActionToQueue({ action: 'resume', shiftId });
      return { success: true, data: activeShift };
    }
    return { success: false, message: 'Shift not found locally or cannot resume' };
  });

  ipcMain.handle('pos:closeShift', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    if (!activeShift?.id) {
      activeShift = localDb.getActiveShift();
    }
    if (!activeShift?.id) return { success: false, message: 'No active shift' };

    const actualCash = Number(payload?.actualCash || 0);
    const notes = payload?.notes || '';
    const shiftId = activeShift.id;

    if (auth.session.accessToken && !String(shiftId).startsWith('local-shift-')) {
      const apiRes = await posApi.closeShift(auth.session.accessToken, shiftId, { actualCash, notes });
      if (apiRes?.status && !isNetworkAccessError(apiRes.message)) {
        return { success: false, message: apiRes.message || 'Could not close shift on server' };
      }
    }

    const closedShift = {
      ...activeShift,
      status: 'Closed',
      actualCash,
      notes,
      closedAt: new Date().toISOString(),
    };
    activeShift = null;
    localDb.saveActiveShift(null);
    localDb.addShiftToHistory(closedShift);
    localDb.addShiftActionToQueue({ action: 'close', shiftId: closedShift.id, payload: { actualCash, notes } });
    return { success: true, data: closedShift };
  });

  // ─── LOCAL-ONLY: Search products from local SQLite (no live API) ──────────
  ipcMain.handle('pos:searchProducts', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;

    // Support both object payload { query, categoryId, locationId }
    // and raw querystring string "q=...&categoryId=...&locationId=..."
    const parsed = parseProductSearchPayload(payload);
    const q = parsed.q;
    const categoryId = parsed.categoryId;

    try {
      masterSqlite.reloadFromDiskSafe();
      const products = masterSqlite.searchProducts({ query: q, categoryId });
      return { success: true, data: products, source: 'local' };
    } catch (err) {
      console.error('[pos:searchProducts] local search failed', err.message);
      return { success: false, message: err.message || 'Product search failed' };
    }
  });


  // ─── OFFLINE-FIRST: Queue sale locally ───────────────────────────────────
  function requireRestaurantPosMode() {
    const auth = requireAuth();
    if (!auth.ok) return auth;
    const mode = resolvePosMode(auth.session?.user);
    if (mode !== 'restaurant') {
      return {
        ok: false,
        result: {
          success: false,
          code: 'RESTAURANT_ONLY',
          message: 'Token flow is only available for Restaurant management',
        },
      };
    }
    return auth;
  }

  ipcMain.handle('pos:getRestaurantTokenSettings', async () => {
    const auth = requireRestaurantPosMode();
    if (!auth.ok) return auth.result;
    // Apply daily reset if due so Settings preview matches next allocate
    const settings = localDb.maybeResetRestaurantToken
      ? localDb.maybeResetRestaurantToken(localDb.getRestaurantTokenSettings(), true)
      : localDb.getRestaurantTokenSettings();
    return {
      success: true,
      data: {
        ...settings,
        preview: localDb.previewRestaurantToken(settings),
      },
    };
  });

  ipcMain.handle('pos:saveRestaurantTokenSettings', async (_event, payload) => {
    const auth = requireRestaurantPosMode();
    if (!auth.ok) return auth.result;
    const settings = localDb.saveRestaurantTokenSettings(payload || {});
    return {
      success: true,
      data: {
        ...settings,
        preview: localDb.previewRestaurantToken(settings),
      },
      message: 'Token settings saved',
    };
  });

  ipcMain.handle('pos:allocateRestaurantToken', async () => {
    const auth = requireRestaurantPosMode();
    if (!auth.ok) return auth.result;
    const settings = localDb.getRestaurantTokenSettings();
    if (!settings.enabled) {
      return { success: false, code: 'TOKEN_DISABLED', message: 'Token flow is disabled in settings' };
    }
    const allocated = localDb.allocateRestaurantToken();
    return {
      success: true,
      data: {
        tokenNumber: allocated.tokenNumber,
        settings: allocated.settings,
        printCustomer: allocated.settings.printCustomer !== false,
        printKitchen: allocated.settings.printKitchen !== false,
        // Design/theme for receipt-style token slips (same printer as sales receipt)
        design: allocated.settings,
      },
    };
  });

  ipcMain.handle('pos:resetRestaurantToken', async () => {
    const auth = requireRestaurantPosMode();
    if (!auth.ok) return auth.result;
    const settings = localDb.resetRestaurantTokenCounter();
    return {
      success: true,
      data: {
        ...settings,
        preview: localDb.previewRestaurantToken(settings),
      },
      message: 'Token counter reset to 1',
    };
  });

  ipcMain.handle('pos:getInvoiceSerial', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return posApi.getInvoiceSerial(auth.session.accessToken);
  });

  ipcMain.handle('pos:saveInvoiceSerial', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return posApi.saveInvoiceSerial(auth.session.accessToken, payload);
  });

  ipcMain.handle('pos:renumberEmptyInvoices', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      masterSqlite.reloadFromDiskSafe();
      const sales = masterSqlite.listAllLocalSales() || [];
      // Oldest first so serials run chronologically
      const needy = sales
        .filter((s) => localDb.isPlaceholderInvoice(s.invoiceNumber))
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      let updated = 0;
      for (const sale of needy) {
        const { invoiceNumber } = localDb.allocateInvoiceNumber();
        masterSqlite.updateLocalSalePayload(sale.id, { invoiceNumber });
        try { localDb.patchSaleInQueue(sale.id, { invoiceNumber }); } catch { /* ignore */ }
        updated += 1;
      }
      return {
        success: true,
        data: { updated, nextPreview: localDb.previewInvoiceNumber() },
        message: updated
          ? `Assigned serial numbers to ${updated} sale(s)`
          : 'All sales already have proper invoice numbers',
      };
    } catch (err) {
      return { success: false, message: err.message || 'Renumber failed' };
    }
  });

  function onlineSales(auth) {
    const { accessToken, user } = auth.session;
    const company = posApi.getActiveCompanyId();
    return require('./cloud-sales.cjs').cloudSales(posApi, accessToken, company, () => {
      const current = requireAuth();
      return current.ok && currentUserId(current.session.user) === currentUserId(user) &&
        posApi.getActiveCompanyId() === company;
    });
  }

  require('./estimate-window.cjs')({getParent:()=>mainWindow, requireAuth, currentUserId, posApi, localDb,
    isEmbedded: wc => wc === appView?.webContents,
    focusSale: (id) => {
      const safe = String(id).replace(/["\\]/g, '');
      appView?.webContents.executeJavaScript(
        `document.querySelector('.tab-btn[data-tab="sales"]')?.click();` +
        `if (window.openSaleDetail) openSaleDetail("${safe}")`
      ).catch(() => {});
      mainWindow?.focus();
    }});

  ipcMain.handle('pos:completeSale', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    if (!activeShift?.id || activeShift.status !== 'Open') return { success: false, message: 'Open a shift first' };
    const enriched = stampScopedPayload(auth, payload);
    try {
      masterSqlite.reloadFromDiskSafe();
      const inactive = masterSqlite.findInactiveSaleItem(enriched.items);
      if (inactive) throw Error(inactive + ' is inactive. Remove it before checkout.');
      const entries = buildSaleLedgerEntries(enriched, auth);
      const items = enriched.items.map(item => item.productId && masterSqlite.isUnsyncedProduct(item.productId)
        ? { ...item, productId: null, productUnitId: null, isCustom: true } : item);
      const sale = await onlineSales(auth).create({ ...enriched, items });
      // These are catalog and wallet caches only. Never enqueue a confirmed sale for upload.
      try {
        masterSqlite.applyConfirmedSaleStock(enriched.items);
        masterSqlite.addCustomerLedgerEntries(entries.map(e => ({ ...e, reference: sale.invoiceNumber || sale.id })));
      } catch (err) {
        console.warn('Sale confirmed. Refresh catalog and customer balances.', err.message);
      }
      return { success: true, data: sale };
    } catch (err) {
      return { success: false, message: err.message };
    }
  });

  ipcMain.handle('pos:enterShift', () => {
    showShiftScreen();
    return true;
  });

  ipcMain.handle('pos:enterSell', async () => {
    if (!activeShift) activeShift = localDb.getActiveShift();
    if (!activeShift || activeShift.status !== 'Open') {
      return { success: false, message: 'Open a shift first' };
    }
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const access = await validateSessionAccess(auth.session.accessToken);
    if (!access.ok) {
      await forceLogoutWithReason(access.code, access.message);
      return { success: false, code: access.code, message: access.message };
    }
    enterPosForUser(auth.session.user);
    return { success: true };
  });

  ipcMain.handle('pos:enterManagement', async () => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    const access = await validateSessionAccess(auth.session.accessToken);
    if (!access.ok) {
      await forceLogoutWithReason(access.code, access.message);
      return { success: false, code: access.code, message: access.message };
    }
    showManagementScreen();
    return { success: true };
  });

  ipcMain.handle('pos:enterRestaurantPos', (_event, tab) => {
    if (!activeShift) activeShift = localDb.getActiveShift();
    if (!activeShift || activeShift.status !== 'Open') {
      return { success: false, message: 'Open a shift first' };
    }
    showRestaurantPosScreen(tab || 'counter');
    return { success: true };
  });

  ipcMain.handle('pos:restaurantKitchenQueue', async (_event, query) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return posApi.getKitchenOrders(auth.session.accessToken, query || {});
  });

  ipcMain.handle('pos:restaurantReadyQueue', async (_event, query) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return posApi.getReadyOrders(auth.session.accessToken, query || {});
  });

  ipcMain.handle('pos:restaurantKitchenStations', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return posApi.listKitchenStations(auth.session.accessToken);
  });

  ipcMain.handle('pos:restaurantMarkPreparing', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const orderId = typeof payload === 'string' ? payload : payload?.orderId;
    const body = typeof payload === 'object' && payload ? { expectedVersion: payload.expectedVersion } : {};
    return posApi.markRestaurantPreparing(auth.session.accessToken, orderId, body);
  });

  ipcMain.handle('pos:restaurantMarkReady', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const orderId = typeof payload === 'string' ? payload : payload?.orderId;
    const body = typeof payload === 'object' && payload ? { expectedVersion: payload.expectedVersion } : {};
    return posApi.markRestaurantReady(auth.session.accessToken, orderId, body);
  });

  ipcMain.handle('pos:restaurantMarkPaid', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const orderId = payload?.orderId;
    if (!orderId) return { success: false, message: 'orderId required' };
    return posApi.markRestaurantPaid(auth.session.accessToken, orderId, {
      posSaleId: payload?.posSaleId || null,
      expectedVersion: payload?.expectedVersion,
      paymentIdempotencyKey: payload?.paymentIdempotencyKey || null,
    });
  });

  ipcMain.handle('pos:restaurantCreateOrder', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return posApi.createRestaurantOrder(auth.session.accessToken, payload || {});
  });

  ipcMain.handle('pos:getRecipe', async (_event, menuProductId) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    if (!menuProductId) return { success: false, message: 'Product id required' };
    return posApi.getRecipe(auth.session.accessToken, menuProductId);
  });

  ipcMain.handle('pos:saveRecipe', async (_event, menuProductId, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    if (!menuProductId) return { success: false, message: 'Product id required' };
    return posApi.saveRecipe(auth.session.accessToken, menuProductId, payload || {});
  });

  ipcMain.handle('pos:getShiftHistory', async (_event, paramsString) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const history = filterRecordsForUser(auth.session.user, localDb.getShiftsHistory());
      return { success: true, data: history };
    } catch (err) {
      return { success: true, data: [] };
    }
  });

  ipcMain.handle('pos:suspendShift', async (_event, shiftId) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    if (!activeShift?.id) activeShift = localDb.getActiveShift();
    if (!activeShift || activeShift.id !== shiftId) {
      return { success: false, message: 'Shift not found locally or cannot suspend' };
    }

    if (auth.session.accessToken && !String(shiftId).startsWith('local-shift-')) {
      const apiRes = await posApi.suspendShift(auth.session.accessToken, shiftId);
      if (apiRes?.status && !isNetworkAccessError(apiRes.message)) {
        return { success: false, message: apiRes.message || 'Could not suspend shift on server' };
      }
    }

    activeShift.status = 'Suspended';
    localDb.saveActiveShift(activeShift);
    localDb.addShiftActionToQueue({ action: 'suspend', shiftId });
    const suspended = { ...activeShift };
    activeShift = null;
    return { success: true, data: suspended };
  });

  ipcMain.handle('pos:recordCashFlow', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const flowId = `cashflow-${Date.now()}`;
    const amount = Number(payload?.amount || 0);
    const flowType = payload?.type || 'in';
    if (activeShift) {
      if (!activeShift.cashFlows) activeShift.cashFlows = [];
      activeShift.cashFlows.push({
        id: flowId,
        amount,
        type: flowType,
        reason: payload?.reason || '',
        timestamp: new Date().toISOString(),
      });
      localDb.saveActiveShift(activeShift);
    }
    localDb.addShiftActionToQueue({ action: 'cashflow', payload });
    try {
      if (amount > 0) {
        localDb.addAccountsEntry({
          type: flowType === 'out' ? 'withdrawal' : 'deposit',
          amount,
          paymentMethod: 'Cash',
          description: payload?.reason || (flowType === 'out' ? 'Cash out' : 'Cash in'),
          sourceRef: `shift-cashflow:${flowId}`,
          locationId: activeShift?.locationId || null,
        });
      }
    } catch (err) {
      console.warn('[accounts] cashflow enqueue failed', err.message);
    }
    return { success: true, message: 'Cash flow recorded locally' };
  });

  // ─── OFFLINE-FIRST: Barcode / QR / SKU lookup from local catalog ─────────
  ipcMain.handle('pos:byBarcode', async (_event, { code, locationId }) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    let needle = String(code || '').replace(/[\x00-\x1F\x7F]/g, '').trim();
    if (!needle) return { success: false, message: 'Barcode is required' };

    let jsonId = '';
    try {
      const parsed = JSON.parse(needle);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        jsonId = String(parsed.sku || parsed.barcode || parsed.id || '').trim();
      }
    } catch {
      /* plain barcode / QR */
    }

    const lookupKeys = [needle];
    if (jsonId && jsonId !== needle) lookupKeys.push(jsonId);

    try { masterSqlite.reloadFromDisk(); } catch { /* ignore */ }
    for (const key of lookupKeys) {
      const local = masterSqlite.findByScanCode(key);
      if (local) return { success: true, data: local };
    }

    for (const key of lookupKeys) {
      const inactive = masterSqlite.findByScanCode(key, true);
      if (inactive) return { success: false, code: 'ITEM_INACTIVE', message: inactive.name + ' is inactive.' };
    }

    const cached = localDb.getProducts() || [];
    const cachedHit = cached.find((p) =>
      lookupKeys.some((key) => {
        const lower = key.toLowerCase();
        return [p.barcode, p.barcodeNumber, p.sku, p.qrCode, p.qr_code]
          .some((v) => String(v || '').trim().toLowerCase() === lower);
      })
    );
    if (cachedHit && cachedHit.isActive !== false && !cachedHit.isDeleted) return { success: true, data: cachedHit };

    return { success: false, message: `No product found for ${needle} — try Sync to refresh catalog` };
  });


  // ─── OFFLINE-FIRST: Hold / retrieve / delete from local JSON ─────────────
  ipcMain.handle('pos:holdSale', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const saved = localDb.addHeldSale(stampScopedPayload(auth, payload));
    return { success: true, data: saved };
  });

  ipcMain.handle('pos:getHeldSales', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return {
      success: true,
      data: filterRecordsForUser(auth.session.user, localDb.getHeldSales()),
    };
  });

  ipcMain.handle('pos:deleteHeldSale', async (_event, id) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    localDb.deleteHeldSale(id);
    return { success: true };
  });


  // Confirmed sales use the direct API. Cloud push only flushes returns and shifts here.
  ipcMain.handle('pos:syncOfflineReturns', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;

    const token = auth.session.accessToken;
    const activeCompany =
      posApi.getActiveCompanyId?.() ||
      resolveCompanyId(auth.session.user, auth.session) ||
      '';
    if (activeCompany) applyApiCompanyContext(activeCompany);

    const returnsQueue = filterRecordsForUser(auth.session.user, localDb.getReturnsQueue());
    const shiftsQueue = localDb.getShiftsQueue();

    const results = { returns: null, shifts: null, errors: [] };
    if (returnsQueue.length > 0) {
      // Ensure every queued return has the correct type flag for backend routing
      const sanitizedReturns = returnsQueue.map((ret) => ({
        ...ret,
        type: 'RETURN',
        companyId: ret.companyId || activeCompany || undefined,
        originalSaleId: ret.originalSaleId || ret.saleId,
        refundMethod: ret.refundMethod || 'Cash',
        reason: ret.reason || 'Customer return',
      }));

      const res = await posApi.syncOfflineReturns(token, sanitizedReturns);
      results.returns = res;
      if (res.success) {
        const returnResults = Array.isArray(res.data) ? res.data : [];
        const syncedIds = returnResults
          .filter((r) => r.status === 'success' || r.status === 'skipped')
          .map((r) => r.id);

        if (syncedIds.length > 0) {
          localDb.removeFromReturnsQueue(syncedIds);
        }

        const failed = returnResults.filter((r) => r.status === 'failed');
        if (failed.length > 0) {
          const reasons = failed.map((r) => r.reason || r.id).join('; ');
          console.error(`[sync] Return failures: ${reasons}`);
          results.errors.push(
            `${failed.length} return(s) failed to sync: ${reasons}`
          );
        }
        console.log(`[sync] ${syncedIds.length}/${returnsQueue.length} return(s) uploaded.`);
      } else {
        results.errors.push(`Returns sync failed: ${res.message}`);
      }
    } else {
      results.returns = { success: true, message: 'No returns to sync.' };
    }

    // Upload shift actions (best-effort — shifts already live on server)
    if (shiftsQueue.length > 0) {
      localDb.clearShiftsQueue();
      results.shifts = { success: true, message: `${shiftsQueue.length} shift action(s) flushed.` };
    } else {
      results.shifts = { success: true, message: 'No shift actions to sync.' };
    }

    const allOk = results.errors.length === 0;
    return {
      success: allOk,
      message: allOk ? 'Sync complete!' : `Sync finished with errors: ${results.errors.join('; ')}`,
      data: results,
    };
  });


  // ─── OFFLINE-FIRST: Queue return locally ─────────────────────────────────
  ipcMain.handle('pos:processReturn', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    if (!activeShift?.id) return { success: false, message: 'Open a shift first' };

    const refundAmount = roundMoney((payload.items || []).reduce(
      (sum, i) => sum + (Number(i.unitPrice) || 0) * (Number(i.quantity) || 0), 0
    ));
    const refundMethod = payload.refundMethod || 'Cash';
    const customerId = String(payload.customerId || '').trim();
    const refundKind = customerTenderKind(refundMethod);
    if ((refundKind === 'STORE_CREDIT' || refundKind === 'ACCOUNT') && !customerId) {
      return { success: false, message: 'Store credit / account refunds need a named customer on the original sale.' };
    }

    // Never refund more than was sold minus what earlier returns already took back.
    try {
      masterSqlite.reloadFromDiskSafe();
      const saleKey = String(payload.originalSaleId || payload.saleId || '');
      const prior = returnedQtyBySale(saleKey);
      for (const item of payload.items || []) {
        const key = returnLineKey(item);
        const sold = Number(item.soldQuantity);
        if (Number.isFinite(sold) && sold > 0) {
          const remaining = sold - (prior.get(key) || 0);
          if ((Number(item.quantity) || 0) > remaining + 1e-6) {
            return { success: false, message: `${item.productName || 'Item'}: only ${Math.max(0, remaining)} left to return.` };
          }
        }
      }
    } catch (err) {
      console.warn('[processReturn] prior-return check skipped:', err.message);
    }

    const enriched = stampScopedPayload(auth, {
      ...payload,
      type: 'RETURN',
      originalSaleId: payload.originalSaleId || payload.saleId,
      refundMethod,
      refundAmount,
      reason: payload.reason || 'Customer return',
      createdAt: new Date().toISOString(),
    });
    const saved = localDb.addReturnToQueue(enriched);

    try {
      const createdBy = currentUserId(auth.session?.user);
      const reference = `Return ${saved.id} (inv ${payload.invoiceNumber || enriched.originalSaleId})`;
      const entries = [];
      if (refundKind === 'STORE_CREDIT') {
        entries.push({ customerId, kind: 'CREDIT', type: 'ISSUE', amount: refundAmount, reference, note: 'Refund issued as store credit', createdBy });
      } else if (refundKind === 'ACCOUNT') {
        entries.push({ customerId, kind: 'ACCOUNT', type: 'REFUND', amount: -refundAmount, reference, note: 'Return credited to account', createdBy });
      }
      const reverse = Math.floor(Number(payload.loyaltyReversed) || 0);
      if (customerId && reverse > 0) {
        const bal = masterSqlite.getCustomerBalances(customerId);
        const take = Math.min(reverse, Math.max(0, Math.floor(bal.points)));
        if (take > 0) entries.push({ customerId, kind: 'POINTS', type: 'REVERSE', points: -take, reference, note: 'Points reversed for returned items', createdBy });
      }
      masterSqlite.addCustomerLedgerEntries(entries);
    } catch (err) {
      console.warn('[processReturn] customer ledger write failed', err.message);
    }
    console.log('[offline] Return queued locally:', saved.id, 'loc=', enriched.locationId);

    // Update stock in local SQLite for "local flow only" desktop app parity
    try {
      masterSqlite.reloadFromDisk();
      // Persist the return transaction locally in SQLite
      masterSqlite.addLocalReturn(saved);

      // Defective / damaged goods are refunded but not put back on the shelf.
      const restockItems = payload.restock === false ? [] : (payload.items || []);
      for (const item of restockItems) {
        const qty = Number(item.quantity) || 0;
        if (qty > 0 && item.productId) {
          // Adjust stock (returned items are added back to inventory)
          const { previousStock, newStock, productName, unit } = masterSqlite.adjustProductStockLocally(item.productId, qty);
          // Log stock movement
          masterSqlite.addStockMovement({
            productId: item.productId,
            productName: productName || item.productName || 'Product',
            type: 'stock_in',
            quantity: qty,
            previousStock,
            newStock,
            unit: unit || 'Pcs',
            unitCost: Number(item.unitPrice) || 0,
            stockType: 'bulk',
            reason: `Sales Return (Original Inv: ${payload.saleId})`,
            reference: saved.id || '',
            notes: 'Restocked via sales return flow.',
            syncStatus: 'SYNCED',
          });
        }
      }
    } catch (sqliteErr) {
      console.error('[processReturn] failed to update local SQLite stock/return:', sqliteErr.message);
    }

    return { success: true, data: saved, message: 'Return saved locally. Will sync on next sync.' };
  });

  /** What earlier returns already took back from one sale (qty per line + points reversed). */
  ipcMain.handle('pos:getReturnSummary', async (_event, saleId) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      masterSqlite.reloadFromDiskSafe();
      const qty = Object.fromEntries(returnedQtyBySale(String(saleId || '')));
      const prior = (masterSqlite.listAllLocalReturns() || [])
        .filter((r) => String(r.originalSaleId || r.saleId || '') === String(saleId || ''));
      return {
        success: true,
        data: {
          returnedQty: qty,
          returnsCount: prior.length,
          refundedTotal: roundMoney(prior.reduce((n, r) => n + (Number(r.refundAmount) || 0), 0)),
          loyaltyReversed: prior.reduce((n, r) => n + (Number(r.loyaltyReversed) || 0), 0),
        },
      };
    } catch (err) {
      return { success: false, message: err.message || 'Could not read earlier returns' };
    }
  });

  ipcMain.handle('pos:listLocalReturns', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return {
      success: true,
      offline: true,
      data: { returns: filterRecordsForUser(auth.session.user, localDb.getReturnsQueue()) },
    };
  });

  ipcMain.handle('pos:clearReturnsQueue', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    // Non-admin: only delete their scoped returns; admin clears all
    if (!isAdminUser(auth.session.user)) {
      const mine = filterRecordsForUser(auth.session.user, localDb.getReturnsQueue());
      localDb.removeFromReturnsQueue(mine.map((r) => r.id));
      return { success: true, message: 'Your queued returns deleted.' };
    }
    localDb.clearReturnsQueue();
    return { success: true, message: 'All queued returns deleted.' };
  });


  ipcMain.handle('pos:getShiftReport', async (_event, shiftId) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;

    try {
      masterSqlite.reloadFromDiskSafe();
      const shiftRows = String(shiftId).startsWith('local-shift-')
        ? masterSqlite.listAllLocalSales()
        : (await onlineSales(auth).list(null, { shiftId })).data;
      const localSales = filterRecordsForUser(auth.session.user, shiftRows)
        .filter(s => !['Cancelled', 'Voided', 'Held'].includes(s.status));

      const currentShift = localDb.getActiveShift();
      const historyShifts = localDb.getShiftsHistory();
      const shiftInfo = (currentShift && String(currentShift.id) === String(shiftId))
        ? currentShift
        : historyShifts.find((s) => String(s.id) === String(shiftId)) || { openingCash: 0, cashFlows: [] };

      const shiftOpenedAt = shiftInfo.openedAt || shiftInfo.createdAt || null;
      const uid = String(auth.session.user?.id || shiftInfo.cashier?.id || shiftInfo.cashierId || '').trim();
      const shiftSales = localSales.filter((s) => {
        if (String(s.shiftId || '') === String(shiftId)) return true;
        // Older queued sales may lack shiftId — attribute by cashier + open time
        if (!s.shiftId && shiftOpenedAt && uid) {
          const sameCashier = String(s.cashierId || s.userId || '') === uid;
          const afterOpen = new Date(s.createdAt || s.created_at || 0) >= new Date(shiftOpenedAt);
          return sameCashier && afterOpen;
        }
        return false;
      });

      let localReturns = [];
      try {
        localReturns = filterRecordsForUser(
          auth.session.user,
          masterSqlite.listAllLocalReturns?.() || []
        );
      } catch {
        localReturns = [];
      }
      const shiftReturns = localReturns.filter(
        (r) => String(r.shiftId || '') === String(shiftId)
          || shiftSales.some((s) => String(s.id) === String(r.saleId || r.originalSaleId || ''))
      );

      const openingCash = Number(shiftInfo.openingCash || 0);
      const cashier = shiftInfo.cashier || auth.session.user || {};
      const cashierName = [cashier.firstName, cashier.lastName].filter(Boolean).join(' ')
        || cashier.email
        || shiftInfo.cashierName
        || 'Cashier';

      let cashSales = 0;
      let cardSales = 0;
      let creditSales = 0;
      let otherSales = 0;
      let totalSales = 0;
      let taxTotal = 0;
      let discountTotal = 0;
      let itemsSold = 0;
      const paymentsBreakdown = {};
      const productTally = new Map();

      const saleAmount = (sale) => {
        const explicit = Number(sale.grandTotal ?? sale.total ?? sale.totalAmount ?? sale.finalTotal ?? 0);
        if (explicit > 0) return explicit;
        const items = sale.items || [];
        return items.reduce((sum, i) => {
          const line = Number(i.lineTotal) || (Number(i.quantity || 1) * Number(i.unitPrice || 0));
          return sum + line;
        }, 0);
      };

      for (const sale of shiftSales) {
        const total = saleAmount(sale);
        totalSales += total;
        taxTotal += Number(sale.taxTotal ?? sale.taxAmount ?? sale.tax ?? 0);
        discountTotal += Number(sale.discountTotal ?? sale.discount ?? sale.discountAmount ?? 0);

        for (const item of sale.items || []) {
          const qty = Number(item.quantity || 0);
          itemsSold += qty;
          const key = String(item.productName || item.name || item.sku || 'Item');
          const cur = productTally.get(key) || { name: key, qty: 0, amount: 0 };
          cur.qty += qty;
          cur.amount += Number(item.lineTotal) || (qty * Number(item.unitPrice || 0));
          productTally.set(key, cur);
        }

        const pays = Array.isArray(sale.payments) && sale.payments.length
          ? sale.payments
          : [{ paymentMethod: sale.paymentMethod || sale.paymentMode || 'Cash', amount: total }];

        // Change handed back comes out of the cash tendered — count only cash kept.
        const tendered = pays.reduce((n, p) => n + (Number(p.amount) || 0), 0);
        let change = Number(sale.changeAmount ?? Math.max(0, tendered - total)) || 0;
        let saleCredit = 0;
        for (const p of pays) {
          const method = String(p.paymentMethod || 'Cash').trim() || 'Cash';
          let amt = Number(p.amount ?? 0) || (pays.length === 1 ? total : 0);
          const m = method.toLowerCase();
          if (m === 'cash' && change > 0) {
            const fromThis = Math.min(change, amt);
            amt -= fromThis;
            change -= fromThis;
          }
          paymentsBreakdown[method] = (paymentsBreakdown[method] || 0) + amt;
          const kind = customerTenderKind(method);
          if (m === 'cash') cashSales += amt;
          else if (m.includes('card')) cardSales += amt;
          else if (kind === 'ACCOUNT') { creditSales += amt; saleCredit += amt; }
          else otherSales += amt;
        }
        if (String(sale.notes || '').toLowerCase().includes('credit sale') && saleCredit === 0) {
          creditSales += total;
        }
      }

      let returnsTotal = 0;
      let returnsCount = 0;
      let cashRefunds = 0;
      for (const r of shiftReturns) {
        returnsCount += 1;
        const amount = Number(r.refundAmount) || (r.items || []).reduce(
          (n, i) => n + (Number(i.unitPrice) || 0) * (Number(i.quantity) || 0), 0
        );
        returnsTotal += amount;
        if (String(r.refundMethod || 'Cash').toLowerCase() === 'cash') cashRefunds += amount;
      }

      let cashIn = 0;
      let cashOut = 0;
      for (const flow of shiftInfo.cashFlows || []) {
        const amt = Number(flow.amount || 0);
        if (flow.type === 'in') cashIn += amt;
        else if (flow.type === 'out') cashOut += amt;
      }

      const expectedCash = openingCash + cashSales - cashRefunds + cashIn - cashOut;
      const topProducts = [...productTally.values()]
        .sort((a, b) => b.qty - a.qty)
        .slice(0, 8);

      const recentSales = shiftSales
        .slice()
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
        .slice(0, 12)
        .map((s) => ({
          id: s.id,
          invoiceNumber: s.invoiceNumber || s.orderNumber || s.id,
          customerName: s.customerName || s.customer?.name || 'Walk-in',
          total: saleAmount(s),
          paymentMethod: (s.payments || []).map((p) => p.paymentMethod).filter(Boolean).join(', ')
            || s.paymentMethod
            || 'Cash',
          createdAt: s.createdAt || s.created_at || null,
          itemsCount: (s.items || []).reduce((n, i) => n + Number(i.quantity || 0), 0),
        }));

      const report = {
        shiftId,
        status: shiftInfo.status || 'Open',
        openedAt: shiftInfo.openedAt || shiftInfo.createdAt || null,
        terminalName: shiftInfo.terminalName || shiftInfo.terminal?.name || '',
        locationName: shiftInfo.locationName || shiftInfo.location?.name || '',
        cashierName,
        openingCash,
        cashSales,
        cardSales,
        creditSales,
        otherSales,
        cashIn,
        cashOut,
        cashRefunds,
        expectedCash,
        totalSales,
        taxTotal,
        discountTotal,
        netSales: Math.max(0, totalSales - returnsTotal),
        salesCount: shiftSales.length,
        itemsSold,
        avgTicket: shiftSales.length ? totalSales / shiftSales.length : 0,
        returnsCount,
        returnsTotal,
        paymentsBreakdown,
        topProducts,
        recentSales,
      };

      return { success: true, data: report };
    } catch (err) {
      console.error('[pos:getShiftReport] failed', err.message);
      return { success: false, message: err.message || 'Could not generate shift report' };
    }
  });

  ipcMain.handle('pos:getDailyReport', async (_event, paramsString) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return posApi.getDailyReport(auth.session.accessToken, paramsString);
  });

  ipcMain.handle('pos:verifyManager', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    // Bypassed/approved locally
    return { success: true, message: 'Verified locally' };
  });

  // ─── OFFLINE-FIRST: Categories from local cache ───────────────────────────
  handle('pos:getCategories', async (_event, paramsString) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      await ensureCatalogOpen(auth.session.user);
      masterSqlite.reloadFromDisk();
      return { success: true, data: masterSqlite.getCategoryTree() };
    } catch (err) {
      console.warn('[pos:getCategories] local read failed:', err.message);
      return { success: false, message: err.message || 'Local catalog unavailable' };
    }
  });


  // ─── LOCAL-ONLY: Customer search from local SQLite/cache ─────────────────
  ipcMain.handle('pos:searchCustomers', async (_event, { q, limit }) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const rawQ = (q || '').trim();
    const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();
    const qNorm = norm(rawQ);
    const tokens = qNorm.split(/\s+/).filter(Boolean);
    const matchCustomer = (c) => {
      if (!tokens.length) return true;
      const hay = [c.name, c.email, c.phone, c.code, c.companyName].map(norm).join(' ');
      const flat = hay.replace(/\s+/g, '');
      return tokens.every((t) => hay.includes(t) || flat.includes(t));
    };
    try {
      masterSqlite.reloadFromDiskSafe();
      const all = masterSqlite.searchCustomers({ query: '', limit: 10000 });
      const source = all.length ? all : (localDb.getCustomers() || []);
      const filtered = tokens.length ? source.filter(matchCustomer) : source;
      return { success: true, data: filtered.slice(0, limit || 20) };
    } catch (err) {
      return { success: false, message: err.message || 'Customer search failed' };
    }
  });


  ipcMain.handle('pos:createCustomer', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    // Save customer locally first; will be synced later
    const created = {
      id: `local-cust-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: payload?.name || '',
      phone: payload?.phone || '',
      email: payload?.email || '',
      companyName: payload?.companyName || '',
      customerType: payload?.customerType || 'regular',
      isActive: true,
      ...payload,
    };
    try {
      const cloud = await posApi.createCustomer(auth.session.accessToken, {
        name: created.name,
        email: created.email || undefined,
        phone: created.phone || undefined,
        company: payload?.company || payload?.companyName || undefined,
        customerType: created.customerType || 'Individual',
        taxId: payload?.taxId,
        notes: payload?.notes,
        creditLimit: payload?.creditLimit,
        creditPolicy: payload?.creditPolicy,
        opticalProfile: payload?.opticalProfile,
        receivableAmount: payload?.receivableAmount,
      });
      if (cloud?.success && cloud.data) {
        Object.assign(created, cloud.data, { opticalProfile: cloud.data.opticalProfile || payload?.opticalProfile || null });
      }
    } catch (cloudErr) {
      console.warn('[pos:createCustomer] cloud save skipped', cloudErr.message);
    }
    try {
      masterSqlite.upsertCustomer(created);
      const cached = localDb.getCustomers() || [];
      localDb.saveCustomers([created, ...cached.filter((c) => (c.id || c._id) !== created.id)]);
      const openingDue = roundMoney(payload?.receivableAmount ?? created.receivableAmount ?? created.openingReceivable ?? 0);
      if (openingDue > 0 && created.id) {
        masterSqlite.getCustomerBalances(created.id);
        setCustomerAccountBalance(created.id, openingDue, 'Opening receivable', currentUserId(auth.session?.user));
      }
    } catch (err) {
      console.warn('[pos:createCustomer] local save failed', err.message);
    }
    return { success: true, data: created };
  });

  async function refreshCustomerCredit(auth) {
    const company = posApi.getActiveCompanyId();
    if (!company || !masterSqlite.isOpenForCompany(company)) return;
    const result = await posApi.customerCredit(auth.session.accessToken);
    if (company !== posApi.getActiveCompanyId() || !masterSqlite.isOpenForCompany(company)) {
      throw new Error('Company changed. Reopen Customers.');
    }
    masterSqlite.reloadFromDiskSafe();
    if (result.success && result.data?.companyId === company) {
      masterSqlite.saveCustomerBases(result.data.baseBalances ?? result.data.legacyBalances);
      masterSqlite.reconcilePosCredit(result.data.invoices);
      if (Array.isArray(result.data.payments)) {
        const localIds = new Set(localDb.getAccountsLedger()
          .filter(row => row.type === 'customer_payment' && row.sourceRef?.startsWith('cust-pay:'))
          .map(row => row.clientId || row.id));
        masterSqlite.reconcilePosPayments(result.data.payments, localIds);
      }
    }
  }

  ipcMain.handle('pos:getCustomerCreditInfo', async (_event, customerId) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      await refreshCustomerCredit(auth);
      const customer = masterSqlite.getCustomerById(customerId);
      let payload = {};
      try { payload = JSON.parse(customer?.payload || '{}'); } catch { payload = {}; }
      const bal = masterSqlite.getCustomerBalances(customerId);
      const creditLimit = Number(payload.creditLimit || payload.credit_limit || 0);
      return {
        success: true,
        data: {
          creditLimit,
          creditPolicy: String(payload.creditPolicy || 'WARN').toUpperCase(),
          outstandingBalance: bal.accountBalance,
          // 0 limit = no limit configured
          availableCredit: creditLimit > 0 ? roundMoney(creditLimit - bal.accountBalance) : null,
          loyaltyPoints: bal.points,
          storeCredit: bal.storeCredit,
        },
      };
    } catch (err) {
      return { success: false, message: err.message || 'Could not read customer balances' };
    }
  });

  /** Customers screen: every customer with live balances and purchase stats. */
  ipcMain.handle('customers:listAccounts', async (_event, params) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      if (params?.page && params.filter !== 'credit') {
        const company = posApi.getActiveCompanyId();
        const result = await posApi.listCustomersPage(auth.session.accessToken,{
          page:params.page,limit:20,search:params.query,
          sortBy:({spent:'totalSpent',owed:'balance',points:'loyaltyPoints',recent:'lastOrderDate'})[params.sort] || 'name',
          sortOrder:params.sort === 'name' ? 'asc':'desc',
          balanceFilter:params.filter === 'owes' ? 'receivable':'',pointsOnly:params.filter === 'points',
        });
        if (company !== posApi.getActiveCompanyId()) throw Error('Company changed');
        if (result.success && result.pagination) {
          return {...result,data:result.data.map(c=>{
            const wallet=masterSqlite.isOpenForCompany(company) && masterSqlite.getCustomerById(c.id)
              ? masterSqlite.getCustomerBalances(c.id) : {};
            return {...c,balances:{points:wallet.points ?? c.loyaltyPoints,storeCredit:wallet.storeCredit ?? 0,
              accountBalance:c.balance},stats:{totalSpent:c.totalSpent,lastVisit:c.lastOrderDate}};
          })};
        }
        if (result.status || result.success || !masterSqlite.isOpenForCompany(company)) return {...result,success:false};
      }
      await refreshCustomerCredit(auth);
      const customers = masterSqlite.searchCustomers({ query: params?.query || '', limit: params?.limit ?? -1 });
      const balances = masterSqlite.getAllCustomerBalances();
      const sales = masterSqlite.listAllLocalSales();
      const rows = customers.map((c) => ({
        ...c,
        balances: balances[c.id] || { points: 0, storeCredit: 0, accountBalance: 0 },
        stats: customerSaleStats(c.id, sales),
      }));
      if (params?.page) {
        const filtered = rows.filter(r=>params.filter==='credit'?r.balances.storeCredit>0:
          params.filter==='owes'?r.balances.accountBalance>0:params.filter==='points'?r.balances.points>0:true);
        const rank=r=>({spent:r.stats.totalSpent,owed:r.balances.accountBalance,points:r.balances.points,
          recent:Date.parse(r.stats.lastVisit || '') || 0})[params.sort] || 0;
        filtered.sort((a,b)=>rank(b)-rank(a) || a.name.localeCompare(b.name));
        const start = (params.page-1)*20;
        return {success:true,local:true,data:filtered.slice(start,start+20),pagination:{
          total:filtered.length,pages:Math.ceil(filtered.length/20),page:params.page,
        }};
      }
      return { success: true, data: rows };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to load customers' };
    }
  });

  ipcMain.handle('customers:getAccount', async (_event, customerId) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      await refreshCustomerCredit(auth);
      const customer = masterSqlite.searchCustomers({ query: '', limit: 1000000 }).find((c) => c.id === customerId);
      if (!customer) return { success: false, message: 'Customer not found' };
      const sales = masterSqlite.listAllLocalSales();
      const mySales = sales
        .filter((s) => String(s.customerId || '') === String(customerId))
        .map((s) => ({
          id: s.id,
          invoiceNumber: s.invoiceNumber || s.id,
          createdAt: s.createdAt,
          grandTotal: roundMoney(saleGrandTotal(s)),
          itemsCount: (s.items || []).reduce((n, i) => n + (Number(i.quantity) || 0), 0),
          payments: (s.payments || []).map((p) => ({ paymentMethod: p.paymentMethod, amount: Number(p.amount) || 0 })),
          loyaltyEarned: Number(s.loyaltyEarned) || 0,
        }));
      const returns = (masterSqlite.listAllLocalReturns() || [])
        .filter((r) => String(r.customerId || '') === String(customerId))
        .map((r) => ({
          id: r.id,
          invoiceNumber: r.invoiceNumber || r.originalSaleId || r.saleId,
          createdAt: r.createdAt,
          refundAmount: Number(r.refundAmount) || roundMoney((r.items || []).reduce((n, i) => n + (Number(i.unitPrice) || 0) * (Number(i.quantity) || 0), 0)),
          refundMethod: r.refundMethod || 'Cash',
        }));
      return {
        success: true,
        data: {
          customer,
          balances: masterSqlite.getCustomerBalances(customerId),
          stats: customerSaleStats(customerId, sales),
          ledger: masterSqlite.listCustomerLedger(customerId, 500),
          sales: mySales,
          returns,
        },
      };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to load customer account' };
    }
  });

  ipcMain.handle('customers:getCloud', async (_event, id) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      if (!id || String(id).startsWith('local-cust-')) {
        masterSqlite.reloadFromDiskSafe();
        const local = masterSqlite.searchCustomers({ query: '', limit: 1_000_000 }).find((c) => c.id === id);
        return local ? { success: true, data: local } : { success: false, message: 'Customer not found' };
      }
      const cloud = await posApi.getCustomer(auth.session.accessToken, id);
      if (cloud?.success && cloud.data) {
        try { masterSqlite.upsertCustomer(cloud.data); } catch (_) { /* local cache is best-effort */ }
      }
      return cloud;
    } catch (err) {
      return { success: false, message: err.message || 'Failed to load customer' };
    }
  });

  ipcMain.handle('pos:getNextCustomerNumber', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      return await posApi.getNextCustomerNumber(auth.session.accessToken);
    } catch (err) {
      return { success: false, message: err.message || 'Failed to generate customer ID' };
    }
  });

  ipcMain.handle('customers:update', async (_event, { id, patch }) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      masterSqlite.reloadFromDiskSafe();
      const allowed = ['name', 'phone', 'email', 'companyName', 'customerType', 'taxId', 'creditLimit', 'creditPolicy', 'creditTerms', 'notes', 'address', 'opticalProfile', 'receivableAmount'];
      const clean = {};
      for (const key of allowed) if (patch && patch[key] !== undefined) clean[key] = patch[key];
      if (clean.creditLimit !== undefined) clean.creditLimit = Math.max(0, Number(clean.creditLimit) || 0);
      if (clean.name !== undefined && !String(clean.name).trim()) return { success: false, message: 'Name is required' };
      const before = masterSqlite.getCustomerById(id);
      const prior = JSON.parse(before?.payload || '{}');
      const priorOpening = Number(prior.receivableAmount ?? prior.openingReceivable) || 0;
      if (clean.receivableAmount !== undefined) masterSqlite.getCustomerBalances(id);
      const updated = masterSqlite.updateCustomerFields(id, clean);
      if (id && !String(id).startsWith('local-cust-')) {
        try {
          const cloud = await posApi.updateCustomer(auth.session.accessToken, id, {
            ...clean,
            company: clean.companyName,
            receivableAmount: clean.receivableAmount,
          });
          if (cloud?.success && cloud.data) {
            try { masterSqlite.upsertCustomer({ ...updated, ...cloud.data }); } catch (_) { /* ignore */ }
          }
        } catch (cloudErr) {
          console.warn('[customers:update] cloud save skipped', cloudErr.message);
        }
      }
      if (clean.receivableAmount !== undefined) {
        const delta = roundMoney(Number(clean.receivableAmount) - priorOpening);
        if (delta) masterSqlite.addCustomerLedgerEntries([{
          customerId: id, kind: 'ACCOUNT', type: 'ADJUST', amount: delta,
          note: 'Opening receivable updated', createdBy: currentUserId(auth.session?.user),
        }]);
      }
      return { success: true, data: { ...updated, balances: masterSqlite.getCustomerBalances(id) } };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to update customer' };
    }
  });

  function setCustomerAccountBalance(customerId, targetAmount, note, createdBy) {
    const target = Math.max(0, roundMoney(targetAmount));
    masterSqlite.getCustomerBalances(customerId);
    const current = masterSqlite.getCustomerBalances(customerId).accountBalance;
    const delta = roundMoney(target - current);
    if (Math.abs(delta) < 0.009) return masterSqlite.getCustomerBalances(customerId);
    masterSqlite.addCustomerLedgerEntries([{
      customerId,
      kind: 'ACCOUNT',
      type: current === 0 && delta > 0 ? 'OPENING' : 'ADJUST',
      amount: delta,
      note: note || 'Balance due adjusted',
      createdBy: createdBy || '',
      reference: `Adjust ${new Date().toISOString().slice(0, 10)}`,
    }]);
    return masterSqlite.getCustomerBalances(customerId);
  }

  /**
   * Manual account actions from the Customers screen:
   *   PAYMENT       — customer pays down their on-account balance (cash/card/…)
   *   ACCOUNT_SET   — set the customer's balance due to a new amount
   *   CREDIT_ISSUE  — issue store credit (goodwill / gift) ; CREDIT_ADJUST ± correction
   *   POINTS_ADJUST — ± points with a reason
   */
  async function postPartyPayment(auth, kind, details) {
    const companyId = localDb.getActiveCompanyId();
    const id = details.id || require('node:crypto').randomUUID();
    const record = {
      ...details, id, clientId: id, companyId,
      type: kind + '_payment',
      party: details.partyName,
      method: details.paymentMethod,
      account: details.paymentMethod,
      debit: kind === 'customer' ? details.amount : 0,
      credit: kind === 'supplier' ? details.amount : 0,
      particular: details.description,
      date: details.transactionDate,
    };
    const response = await posApi.syncPosAccounts(auth.session.accessToken, { records: [record] });
    const result = response.data?.results?.find(row => row.clientId === id);
    if (!response.success || !['success', 'skipped'].includes(result?.status)) {
      throw Error(result?.message || response.message || 'Could not post payment');
    }
    const row = { ...record, date: details.date, syncStatus: 'synced', cloudId: result.cloudId };
    if (companyId === localDb.getActiveCompanyId()) {
      try {
        const ledger = localDb.getAccountsLedger().filter(entry => entry.clientId !== id);
        localDb.saveAccountsLedger([row, ...ledger].slice(0, 5000));
      } catch (error) { console.warn('Payment cache update failed:', error.message); }
    }
    return row;
  }

  ipcMain.handle('customers:postEntry', async (_event, entry) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      masterSqlite.reloadFromDiskSafe();
      const customerId = String(entry?.customerId || '');
      let cust = masterSqlite.getCustomerById(customerId);
      if (!cust) {
        const res = await posApi.getWarehouseCustomer(auth.session.accessToken, customerId).catch(() => null);
        const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
        if (row?.id) cust = row;
      }
      if (!cust) return { success: false, message: 'Customer not found' };
      const action = String(entry?.action || '').toUpperCase();
      const amount = roundMoney(entry?.amount);
      const points = Math.round(Number(entry?.points) || 0);
      const note = String(entry?.note || '').trim();
      const createdBy = currentUserId(auth.session?.user);
      const bal = masterSqlite.getCustomerBalances(customerId);
      const paymentDate = action === 'PAYMENT' ? String(entry?.paymentDate || '') : '';
      if (paymentDate) {
        const parsed = new Date(paymentDate + 'T00:00:00.000Z');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate) || !Number.isFinite(parsed.getTime()) ||
            parsed.toISOString().slice(0,10) !== paymentDate) {
          return { success: false, message: 'Enter a valid payment date' };
        }
      }
      let row;
      if (action === 'PAYMENT') {
        if (!(amount > 0)) return { success: false, message: 'Enter the amount received' };
        await postPartyPayment(auth, 'customer', {
          id: entry.clientId,
          partyId: customerId,
          partyName: cust.name,
          amount,
          paymentMethod: entry.method || 'Cash',
          description: note || 'Customer payment',
          date: paymentDate || new Date().toISOString().slice(0, 10),
          transactionDate: paymentDate ? paymentDate + 'T00:00:00.000Z' : new Date().toISOString(),
          saleEntryId: entry.saleEntryId,
        });
        const statement = await require('./party-ledger.cjs').load(auth.session.accessToken, { kind: 'customer', id: customerId }).catch(() => null);
        const data = statement?.data;
        const accountBalance = data
          ? (data.opening + data.rows.reduce((total, row) => total + row.debit - row.credit, 0)) / 100
          : Number(cust.receivableBalance ?? bal.accountBalance ?? 0) - amount;
        return { success: true, data: { ...bal, accountBalance } };
      } else if (action === 'ACCOUNT_SET') {
        if (amount < 0) return { success: false, message: 'Balance due cannot be negative' };
        if (!note) return { success: false, message: 'A reason is required for adjustments' };
        const balances = setCustomerAccountBalance(customerId, amount, note, createdBy);
        return { success: true, data: balances };
      } else if (action === 'CREDIT_ISSUE') {
        if (!(amount > 0)) return { success: false, message: 'Enter the store credit amount' };
        row = { kind: 'CREDIT', type: 'ISSUE', amount, note: note || 'Store credit issued' };
      } else if (action === 'CREDIT_ADJUST') {
        if (!amount) return { success: false, message: 'Enter the adjustment amount' };
        if (bal.storeCredit + amount < -0.009) return { success: false, message: 'Store credit cannot go below zero' };
        if (!note) return { success: false, message: 'A reason is required for adjustments' };
        row = { kind: 'CREDIT', type: 'ADJUST', amount, note };
      } else if (action === 'POINTS_ADJUST') {
        if (!points) return { success: false, message: 'Enter the points to add or remove' };
        if (bal.points + points < 0) return { success: false, message: 'Points cannot go below zero' };
        if (!note) return { success: false, message: 'A reason is required for adjustments' };
        row = { kind: 'POINTS', type: 'ADJUST', points, note };
      } else {
        return { success: false, message: 'Unknown action' };
      }
      const ledgerId = masterSqlite.addCustomerLedgerEntries([{
        ...row,
        customerId,
        createdBy,
        reference: row.reference || `Manual ${new Date().toISOString().slice(0, 10)}`,
      }]);
      return { success: true, data: masterSqlite.getCustomerBalances(customerId), ledgerId };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to post entry' };
    }
  });

  /** Sales from the server with catalog and return data for report aggregation. */
  ipcMain.handle('reports:getData', async (_event, params) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      masterSqlite.reloadFromDiskSafe();
      const from = params?.from ? new Date(params.from) : new Date(0);
      const to = params?.to ? new Date(params.to) : new Date();
      const inRange = (iso) => {
        const t = new Date(iso || 0).getTime();
        return t >= from.getTime() && t <= to.getTime();
      };
      const result = await onlineSales(auth).list(null, {
        startDate: from.toISOString().slice(0, 10), endDate: to.toISOString().slice(0, 10),
      });
      const sales = filterRecordsForUser(auth.session.user, result.data)
        .filter((s) => inRange(s.createdAt) && !['Cancelled', 'Voided', 'Held'].includes(s.status))
        .map((s) => ({ ...s, grandTotal: roundMoney(saleGrandTotal(s)) }));
      const returns = filterRecordsForUser(auth.session.user, masterSqlite.listAllLocalReturns() || [])
        .filter((r) => inRange(r.createdAt));
      const customers = masterSqlite.searchCustomers({ query: '', limit: 1000000 })
        .map((c) => ({ id: c.id, name: c.name, phone: c.phone }));
      const catNameById = {};
      try {
        for (const c of masterSqlite.getCategoryTree() || []) {
          catNameById[c.id] = c.name || '';
          for (const s of c.children || c.subCategories || []) {
            catNameById[s.id] = s.name || '';
          }
        }
      } catch { /* ignore */ }
      const products = {};
      for (const p of masterSqlite.listProducts() || []) {
        if (!p?.id) continue;
        const catId = p.categoryId || p.category_id || '';
        const subId = p.subcategoryId || p.subcategory_id || '';
        products[p.id] = {
          categoryId: catId,
          subcategoryId: subId,
          categoryName:
            p.categoryName ||
            p.category_name ||
            catNameById[subId] ||
            catNameById[catId] ||
            p.subcategoryName ||
            'Uncategorized',
          costPrice: Number(p.costPrice ?? p.cost_price ?? 0) || 0,
          sellingPrice: Number(p.sellingPrice ?? p.price ?? 0) || 0,
          name: p.name || '',
          sku: p.sku || '',
          barcode: p.barcode || p.barcodeNumber || '',
          supplierName: p.supplierName || p.supplier || '',
          supplierId: p.supplierId || '',
          currentStock: Number(p.currentStock ?? p.current_stock ?? 0) || 0,
          taxRate: Number(p.taxRate ?? p.tax_rate ?? 0) || 0,
        };
      }
      return {
        success: true,
        data: {
          from: from.toISOString(),
          to: to.toISOString(),
          sales,
          returns,
          customers,
          products,
          balances: masterSqlite.getAllCustomerBalances(),
          ledger: masterSqlite.listLedgerBetween(from.toISOString(), to.toISOString()),
        },
      };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to load report data' };
    }
  });

  handle('pos:getReceiptSettings', async () => {
    const auth = requireAuth();
    if (!auth.ok) {
      console.warn('[pos:getReceiptSettings] auth failed:', auth.result?.message);
      return auth.result;
    }
    // Prefer company template from web/cloud admin; fall back to local cache.
    let lastError = '';
    try {
      const live = await posApi.getReceiptSettings(auth.session.accessToken);
      if (live?.success && live.data && typeof live.data === 'object') {
        try {
          localDb.saveReceiptSettings(live.data);
        } catch {
          /* ignore local cache write */
        }
        return { success: true, data: live.data, fromCache: false };
      }
      lastError = (live && live.message) || 'Receipt settings response was empty';
      if (live?.status === 401) {
        return {
          success: false,
          fromCache: false,
          message: lastError || 'API rejected the session token. Please sign out and sign in again.',
          data: null,
        };
      }
      console.warn('[pos:getReceiptSettings] live fetch failed:', lastError, 'status=', live?.status);
    } catch (err) {
      lastError = err.message || 'cloud fetch failed';
      console.warn('[pos:getReceiptSettings] cloud fetch failed', lastError);
    }
    try {
      const settings = localDb.getReceiptSettings();
      return {
        success: true,
        data: settings,
        fromCache: true,
        message: lastError
          ? `Could not reach receipt API (${lastError}). Using last cached template.`
          : 'Showing cached receipt settings.',
      };
    } catch (err) {
      return {
        success: false,
        fromCache: true,
        message: lastError || err.message || 'Could not load receipt settings',
        data: null,
      };
    }
  });

  handle('pos:getDocumentSettings', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const live = await posApi.getDocumentSettings(auth.session.accessToken);
      if (live?.success) return { success: true, data: live.data || {} };
      return { success: false, message: live?.message || 'Could not load document settings', data: null };
    } catch (err) {
      return { success: false, message: err.message || 'Could not load document settings', data: null };
    }
  });

  handle('pos:saveDocumentSettings', async (_event, body) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const settings = body && typeof body === 'object' ? body.settings : null;
    const hasField = typeof body?.field === 'string' && body.field.trim() && Object.hasOwn(body, 'value');
    if (!hasField && (!settings || typeof settings !== 'object' || Array.isArray(settings) || !Object.keys(settings).length)) {
      return { success: false, message: 'Invalid settings payload.' };
    }
    try {
      const live = await posApi.saveDocumentSettings(
        auth.session.accessToken,
        hasField ? { field: body.field.trim(), value: body.value } : { settings }
      );
      if (live?.success) return { success: true, data: live.data || {} };
      return { success: false, message: live?.message || 'Could not save document settings' };
    } catch (err) {
      return { success: false, message: err.message || 'Could not save document settings' };
    }
  });

  handle('pos:getPrintSettings', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const live = await posApi.getPrintSettings(auth.session.accessToken);
      if (live?.success) return { success: true, data: live.data || {} };
      return { success: false, message: live?.message || 'Could not load print settings', data: null };
    } catch (err) {
      return { success: false, message: err.message || 'Could not load print settings', data: null };
    }
  });

  handle('pos:savePrintSettings', async (_event, body) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const mode = body?.salePrintMode;
    if (!['receipt', 'report'].includes(mode)) {
      return { success: false, message: 'Invalid print settings payload.' };
    }
    try {
      const live = await posApi.savePrintSettings(auth.session.accessToken, { salePrintMode: mode });
      if (live?.success) return { success: true, data: live.data || {} };
      return { success: false, message: live?.message || 'Could not save print settings' };
    } catch (err) {
      return { success: false, message: err.message || 'Could not save print settings' };
    }
  });

  handle('pos:getSalesPrintLayout', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const live = await posApi.getSalesPrintLayout(auth.session.accessToken);
      if (live?.success) {
        return { success: true, data: live.data || { layout: null }, fromCache: false };
      }
      return {
        success: false,
        fromCache: true,
        message: live?.message || 'Could not load sales print layout',
        data: null,
      };
    } catch (err) {
      return { success: false, fromCache: true, message: err.message || 'Could not load sales print layout', data: null };
    }
  });

  handle('pos:saveSalesPrintLayout', async (_event, layout) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const next = String(layout || '').trim();
    if (!['classic_sale', 'sales_tax', 'procurement', 'confirmation', 'grid'].includes(next)) {
      return { success: false, message: 'Invalid print layout' };
    }
    try {
      const live = await posApi.saveSalesPrintLayout(auth.session.accessToken, next);
      if (live?.success) return { success: true, data: live.data || { layout: next }, fromCache: false };
      return { success: false, message: live?.message || 'Could not save sales print layout', data: { layout: next } };
    } catch (err) {
      return { success: false, message: err.message || 'Could not save sales print layout', data: { layout: next } };
    }
  });

  ipcMain.handle('pos:getProfile', async (_event, forceRefresh = false) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const user = auth.session.user || {};
    const company = user.company || {};
    const business = user.businessDetails || {};
    const companyName =
      company.name ||
      user.organizationName ||
      business.companyName ||
      [user.firstName, user.lastName].filter(Boolean).join(' ') ||
      'POS';
    const logo =
      company.logo ||
      business.logo ||
      user.logo ||
      '';

    // Prefer live company profile when online
    try {
      if (forceRefresh && auth.session.accessToken) {
        const live = await posApi.getProfile(auth.session.accessToken);
        if (live?.success && live.data) {
          const d = live.data;
          const liveCompany = d.company || {};
          const liveBiz = d.businessDetails || {};
          const cachedUser = {
            ...user,
            ...d,
            company: liveCompany.name ? { ...(user.company || {}), ...liveCompany } : user.company,
            businessDetails: Object.keys(liveBiz).length ? liveBiz : user.businessDetails,
          };
          // Keep the cloud response available for the next offline launch.
          auth.session.user = cachedUser;
          try { authStore.writeSession(userData(), auth.session); } catch (_) { /* cache best effort */ }
          return {
            success: true,
            data: {
              id: d.id || user.id,
              name: [d.firstName || user.firstName, d.lastName || user.lastName]
                .filter(Boolean)
                .join(' ') || 'User',
              email: d.email || user.email || '',
              role: d.role || user.role || 'cashier',
              companyName:
                liveCompany.name ||
                d.organizationName ||
                liveBiz.companyName ||
                companyName,
              reportApiUrl: config.resolveApiUrl(),
              logo: liveCompany.logo || liveBiz.logo || logo || '',
              company: liveCompany.name ? liveCompany : company,
              businessDetails: liveBiz.logo || liveBiz.companyName ? liveBiz : business,
              organizationName: d.organizationName || user.organizationName || '',
            },
          };
        }
      }
    } catch (err) {
      console.warn('[pos:getProfile] live fetch failed, using session:', err.message);
    }

    return {
      success: true,
      data: {
        id: auth.session.userId || auth.session.id || user.id,
        name: [user.firstName, user.lastName].filter(Boolean).join(' ') || 'User',
        email: user.email || '',
        role: user.role || 'cashier',
        companyName,
        reportApiUrl: config.resolveApiUrl(),
        logo,
        company,
        businessDetails: business,
        organizationName: user.organizationName || '',
      },
    };
  });

  ipcMain.handle('pos:getCurrentCompany', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const res = await posApi.getCurrentCompany(auth.session.accessToken);
      if (res?.success && res.data) {
        const prev = auth.session.user || {};
        auth.session.user = {
          ...prev,
          organizationName: res.data.name || prev.organizationName,
          company: { ...(prev.company || {}), ...res.data },
        };
        try { authStore.writeSession(userData(), auth.session); } catch (_) { /* ignore */ }
      }
      return res;
    } catch (err) {
      return { success: false, message: err.message || 'Could not load company' };
    }
  });

  ipcMain.handle('pos:updateCurrentCompany', async (_event, body) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const res = await posApi.updateCurrentCompany(auth.session.accessToken, body || {});
      if (res?.success && res.data) {
        const prev = auth.session.user || {};
        const updatedCompany = { ...(prev.company || {}), ...res.data };
        auth.session.user = {
          ...prev,
          organizationName: updatedCompany.name || prev.organizationName,
          company: updatedCompany,
          businessDetails: { ...(prev.businessDetails || {}), logo: updatedCompany.logo || '' },
        };
        try { authStore.writeSession(userData(), auth.session); } catch (_) { /* ignore */ }
      }
      return res;
    } catch (err) {
      return { success: false, message: err.message || 'Could not update company' };
    }
  });

  // ─── POS Management / Admin IPC Handlers ──────────────────────────────────
  ipcMain.handle('pos:createTerminal', async (_event, payload) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    const body = { ...(payload || {}) };
    if (!String(body.locationId || '').trim()) delete body.locationId;
    const res = await posApi.createTerminal(auth.session.accessToken, body);
    if (res?.success) {
      try {
        await refreshScopedCatalogCaches(auth.session.accessToken, auth.session.user);
      } catch (err) {
        console.warn('[scope] refresh after createTerminal failed:', err.message);
      }
    }
    return res;
  });

  ipcMain.handle('pos:updateTerminal', async (_event, { id, body }) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    const patch = { ...(body || {}) };
    if (Object.prototype.hasOwnProperty.call(patch, 'locationId') && !String(patch.locationId || '').trim()) {
      patch.locationId = null;
    }
    const res = await posApi.updateTerminal(auth.session.accessToken, id, patch);
    if (res?.success) {
      try {
        await refreshScopedCatalogCaches(auth.session.accessToken, auth.session.user);
      } catch (err) {
        console.warn('[scope] refresh after updateTerminal failed:', err.message);
      }
    }
    return res;
  });

  ipcMain.handle('pos:deleteTerminal', async (_event, id) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    const res = await posApi.deleteTerminal(auth.session.accessToken, id);
    if (res?.success) {
      try {
        await refreshScopedCatalogCaches(auth.session.accessToken, auth.session.user);
      } catch (err) {
        console.warn('[scope] refresh after deleteTerminal failed:', err.message);
      }
    }
    return res;
  });

  ipcMain.handle('pos:refreshScopeCache', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const data = await refreshScopedCatalogCaches(auth.session.accessToken, auth.session.user);
      return { success: true, data };
    } catch (err) {
      return { success: false, message: err.message || 'Could not refresh scope cache' };
    }
  });

  ipcMain.handle('pos:listUsers', async () => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    return posApi.listCompanyUsers(auth.session.accessToken);
  });

  ipcMain.handle('pos:assignUserTerminal', async (_event, payload) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    const userId = String(payload?.userId || '').trim();
    if (!userId) return { success: false, message: 'User id is required' };
    const terminalId = payload?.terminalId ? String(payload.terminalId).trim() : null;
    return posApi.updateCompanyUser(auth.session.accessToken, userId, {
      assignedTerminalId: terminalId,
    });
  });

  ipcMain.handle('pos:updateUserPermissions', async (_event, payload) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    const userId = String(payload?.userId || '').trim();
    if (!userId) return { success: false, message: 'User id is required' };
    const permissions = Array.isArray(payload?.permissions) ? payload.permissions : [];
    return posApi.updateUserPermissions(auth.session.accessToken, userId, permissions);
  });

  ipcMain.handle('pos:createUser', async (_event, payload) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    const body = payload && typeof payload === 'object' ? payload : {};
    return posApi.createCompanyUser(auth.session.accessToken, body);
  });

  ipcMain.handle('pos:reopenShift', async (_event, id) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    // Find shift in local history and reopen it locally
    try {
      const history = localDb.getShiftHistory() || [];
      const shift = history.find((s) => s.id === id);
      if (!shift) return { success: false, message: 'Shift not found in local history' };
      shift.status = 'Open';
      shift.reopenedAt = new Date().toISOString();
      const updated = history.map((s) => (s.id === id ? shift : s));
      localDb.saveShiftHistory(updated);
      activeShift = shift;
      localDb.saveActiveShift(activeShift);
      return { success: true, data: shift };
    } catch (err) {
      return { success: false, message: err.message || 'Could not reopen shift' };
    }
  });

  /** Page through GET /api/pos/sales (same as Flutter loadSales). */
  ipcMain.handle('pos:listLocalSales', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    masterSqlite.reloadFromDisk();
    const sales = filterRecordsForUser(auth.session.user, masterSqlite.listAllLocalSales());
    return {
      success: true,
      offline: true,
      data: { sales },
    };
  });

  ipcMain.handle('pos:listSales', async (_event, paramsString) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const result = await onlineSales(auth).list(paramsString);
      if (!paramsString) {
        const byId = new Map(result.data.map(row => [row.id, row]));
        for (const sale of [...masterSqlite.listPendingSales(), ...localDb.getSalesQueue()]) {
          if (!byId.has(sale.id)) byId.set(sale.id, sale);
        }
        result.data = [...byId.values()];
      }
      result.data = filterRecordsForUser(auth.session.user, result.data);
      // Cost is not included on API invoice lines. Use the catalog for the register estimate.
      const costs = new Map(masterSqlite.listProducts().map(p => [p.id, p.costPrice ?? p.cost_price]));
      for (const sale of result.data) {
        for (const item of sale.items || []) item.costPrice ??= costs.get(item.productId);
      }
      return result;
    } catch (err) { return { success: false, message: err.message }; }
  });

  ipcMain.handle('pos:recentSalePrices',async (_,id,limit)=>{
    const auth=requireAuth();
    return auth.ok ? posApi.recentSalePrices(auth.session.accessToken,id,limit) : auth.result;
  });
  ipcMain.handle('pos:getSale', async (_event, id) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const row = await onlineSales(auth).get(id);
      if (!filterRecordsForUser(auth.session.user, [row]).length) throw Error('Sale outside your location.');
      return { success: true, data: row };
    } catch (err) { return { success: false, message: err.message }; }
  });

  ipcMain.handle('pos:updateSale', async (_event, { id, body }) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const row = await onlineSales(auth).get(id);
      if (!filterRecordsForUser(auth.session.user, [row]).length) throw Error('Sale outside your location.');
      if (row.updatedAt !== body.expectedUpdatedAt) throw Error('This invoice changed. Refresh Sales and try again.');
      const inactive = masterSqlite.findInactiveSaleItem(body.items);
      if (inactive) throw Error(inactive + ' is inactive. Remove it before saving.');
      const result = await posApi.updateSale(auth.session.accessToken, id, body);
      if (!result.success) return result;
      const sale = result.data;
      if (sale?.id !== id || sale.companyId !== row.companyId) throw Error('Refresh Sales to verify the update.');
      try {
        masterSqlite.applyConfirmedSaleStock(row.items, 1);
        masterSqlite.applyConfirmedSaleStock(sale.items);
        const reference = row.invoiceNumber || id;
        masterSqlite.reverseLedgerForReference(reference, 'Edited sale ' + reference);
        const entries = buildSaleLedgerEntries({ ...sale, payments: body.payments }, auth);
        masterSqlite.addCustomerLedgerEntries(entries.map(e => ({ ...e, reference })));
        masterSqlite.updateLocalSalePayload(id, sale);
      } catch (err) { console.warn('Refresh catalog and customer balances after edit', err.message); }
      return result;
    } catch (err) { return { success: false, message: err.message }; }
  });

  ipcMain.handle('pos:voidSale', async (_event, { id, body }) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const row = await onlineSales(auth).get(id);
      if (!filterRecordsForUser(auth.session.user, [row]).length) throw Error('Sale outside your location.');
      const result = await posApi.voidSale(auth.session.accessToken, encodeURIComponent(id), body);
      if (result.success) {
        try {
          masterSqlite.applyConfirmedSaleStock(row.items, 1);
          masterSqlite.reverseLedgerForReference(row.invoiceNumber || id, 'Voided sale ' + row.invoiceNumber);
        } catch (err) { console.warn('Refresh the catalog after void', err.message); }
      }
      return result;
    } catch (err) { return { success: false, message: err.message }; }
  });

  handle('pos:listBin', (_event, kind) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return posApi.binRequest(auth.session.accessToken, 'GET', kind);
  });

  handle('pos:changeBin', async (_event, kind, id, restore) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const token = auth.session.accessToken;
    const result = await posApi.binRequest(token, restore ? 'POST' : 'DELETE', kind, id, restore);
    if (result.success && restore) {
      try { await masterSync.syncMasterData(token, undefined, { push: false }); }
      catch (error) { console.warn('Catalog refresh after restore failed:', error.message); }
    }
    return result;
  });

  ipcMain.handle('pos:deleteSale', async (_event, id) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const token = auth.session.accessToken;
    const company = posApi.getActiveCompanyId();
    try {
      const remote = await posApi.getSale(token, encodeURIComponent(id));
      const local = remote.status === 404
        ? [...masterSqlite.listPendingSales(), ...localDb.getSalesQueue()].find(sale => sale.id === id)
        : null;
      const sale = remote.success ? remote.data : local;
      if (sale && !filterRecordsForUser(auth.session.user, [sale]).length) throw Error('Sale outside your location.');
      if (!sale && remote.status !== 404) return remote;
      let result = await posApi.deleteSale(token, id);
      if (result.status === 404 && local && posApi.getActiveCompanyId() === company) {
        const upload = await posApi.uploadLocalSale(token, { ...local, type: 'SALE' });
        const outcome = upload.data?.find?.(row => row.id === id);
        if (!upload.success || !['success', 'skipped'].includes(outcome?.status)) {
          return { success: false, message: outcome?.reason || upload.message };
        }
        result = await posApi.deleteSale(token, id);
      }
      if (result.success && posApi.getActiveCompanyId() === company) {
        try {
          localDb.removeFromSalesQueue([id]);
          masterSqlite.deleteLocalSale(id);
          if (sale?.status === 'Completed') {
            masterSqlite.reverseLedgerForReference(sale.invoiceNumber || id, 'Sale moved to Bin');
          }
          await masterSync.syncMasterData(token, undefined, { push: false });
        } catch (error) { console.warn('Cache refresh after moving sale to Bin failed:', error.message); }
      }
      return result;
    } catch (error) { return { success: false, message: error.message }; }
  });

  ipcMain.handle('pos:deleteAllSales', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;

    try {
      // Delete all sales from local SQLite database
      masterSqlite.reloadFromDiskSafe();
      const allSales = masterSqlite.listAllLocalSales();
      let deletedCount = 0;
      
      for (const sale of allSales) {
        try {
          masterSqlite.deleteLocalSale(sale.id);
          deletedCount++;
        } catch (err) {
          console.error(`Error deleting sale ${sale.id}:`, err.message);
        }
      }
      
      return { success: true, message: `Deleted ${deletedCount} sales from local database` };
    } catch (err) {
      return { success: false, message: err.message || 'Error deleting all sales from local database' };
    }
  });

  ipcMain.handle('pos:convertToInvoice', async (_event, { id, body }) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return { success: true, message: 'Converted locally' };
  });

  ipcMain.handle('pos:getAuditLogs', async (_event, paramsString) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return { success: true, data: [] };
  });

  ipcMain.handle('pos:saveReceiptSettings', async (_event, body) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    const payload = { ...(body || {}) };
    delete payload.askCashReceived;
    try {
      const live = await posApi.saveReceiptSettings(auth.session.accessToken, payload);
      if (!live?.success) {
        return { success: false, message: live?.message || 'Failed to save receipt template' };
      }
      const saved = live.data && typeof live.data === 'object' ? live.data : payload;
      try {
        localDb.saveReceiptSettings(saved);
      } catch {
        /* ignore */
      }
      return {
        success: true,
        data: saved,
        message: 'Receipt template saved. Desktop POS will use this on the next sync / print.',
      };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to save receipt template' };
    }
  });

  ipcMain.handle('sales:enterSales', () => {
    console.log('[desktop] sales:enterSales called, switching to sales.html');
    showSalesScreen();
    return { success: true };
  });

  handle('pos:enterRegister', () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    showRegisterScreen();
    return { success: true };
  });

  handle('pos:enterCategories', () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    showCategoriesScreen();
    return { success: true };
  });

  handle('catalog:list', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    await ensureCatalogOpen(auth.session.user);
    masterSqlite.reloadFromDiskSafe();
    return { success: true, data: masterSqlite.listCatalog() };
  });

  handle('catalog:listSuppliers', async (_event, opts) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    await ensureCatalogOpen(auth.session.user);
    masterSqlite.reloadFromDiskSafe();
    const rows = masterSqlite.listSuppliers(opts || {});
    return { success: true, data: rows };
  });

  handle('catalog:saveSupplier', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    await ensureCatalogOpen(auth.session.user);
    return masterSqlite.saveSupplier(payload || {});
  });

  handle('catalog:deleteSupplier', async (_event, id) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    await ensureCatalogOpen(auth.session.user);
    return masterSqlite.deleteSupplier(id);
  });

  handle('catalog:saveCategory', (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return masterSqlite.saveCategory(payload || {});
  });

  handle('catalog:deleteCategory', (_event, id) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return masterSqlite.deleteCategory(id);
  });

  handle('catalog:saveSubcategory', (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return masterSqlite.saveSubcategory(payload || {});
  });

  handle('catalog:deleteSubcategory', (_event, id) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return masterSqlite.deleteSubcategory(id);
  });

  handle('catalog:listProducts', (_event, options = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    // Same safety: always surface the latest on-disk catalog to the Products page.
    masterSqlite.reloadFromDiskSafe();
    const products = masterSqlite.listProducts().filter(product => !options?.activeOnly || product.isActive === true);
    // Lean sync used to drop costPrice — restore from the full API cache when SQLite has 0
    try {
      const cached = localDb.getProducts() || [];
      if (cached.length) {
        const costById = new Map();
        for (const c of cached) {
          const id = String(c.id || c._id || '');
          const cost = Number(c.costPrice ?? c.cost_price ?? c.landingCost ?? 0);
          if (id && Number.isFinite(cost) && cost > 0) costById.set(id, cost);
        }
        let patched = 0;
        for (const p of products) {
          const id = String(p.id || '');
          if (!(Number(p.costPrice) > 0) && costById.has(id)) {
            const cost = costById.get(id);
            p.costPrice = cost;
            if (typeof masterSqlite.patchProductCost === 'function') {
              masterSqlite.patchProductCost(id, cost);
              patched += 1;
            }
          }
        }
        if (patched) console.log('[catalog:listProducts] backfilled costPrice for', patched, 'products');
      }
    } catch (err) {
      console.warn('[catalog:listProducts] cost backfill skipped', err.message);
    }
    return { success: true, data: products };
  });

  handle('catalog:saveProduct', (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return masterSqlite.saveProduct(payload || {});
  });

  handle('catalog:setProductStatus', async (_event, id, isActive) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    if (typeof isActive !== 'boolean') return { success: false, message: 'Select a valid item status.' };
    const token = auth.session.accessToken;
    const company = posApi.getActiveCompanyId();
    const product = masterSqlite.listProducts().find(row => row.id === id);
    if (!product) return { success: false, message: 'Item unavailable.' };
    let result = await posApi.setItemStatus(token, id, isActive);
    if (posApi.getActiveCompanyId() !== company) return { success: false, message: 'Company changed.' };
    if (result.status === 404 && product.syncId && product.syncId !== id) {
      result = await posApi.setItemStatus(token, product.syncId, isActive);
    }
    if (posApi.getActiveCompanyId() !== company) return { success: false, message: 'Company changed.' };
    if (result.success) return masterSqlite.setCachedProductStatus(id, isActive, result.data.updatedAt);
    if ((result.status === 404 && masterSqlite.isUnsyncedProduct(id)) || !result.status || result.retryable) {
      return masterSqlite.setCachedProductStatus(id, isActive);
    }
    return result;
  });

  handle('catalog:deleteProduct', async (_event, id) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const token = auth.session.accessToken;
    const company = posApi.getActiveCompanyId();
    const syncId = masterSqlite.listProducts().find(product => product.id === id)?.syncId || id;
    let result = await posApi.moveItemToBin(token, id);
    if (result.status === 404 && syncId !== id) result = await posApi.moveItemToBin(token, syncId);
    if (result.status === 404 && masterSqlite.isUnsyncedProduct(id)) {
      await masterSync.pushPendingCatalog(token);
      if (posApi.getActiveCompanyId() !== company) return { success: false, message: 'Company changed' };
      result = await posApi.moveItemToBin(token, syncId);
    }
    if (result.success && posApi.getActiveCompanyId() === company) {
      masterSqlite.confirmProductInBin([id, result.data.id]);
      try { await masterSync.syncMasterData(token, undefined, { push: false }); }
      catch (error) { console.warn('Catalog refresh after moving item to Bin failed:', error.message); }
    }
    return result;
  });

  // ── Local Stock Movements (offline-first inventory receiving) ─────────────
  handle('pos:addStockIn', (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const {
        productId, quantity, unitCost = 0, stockType = 'bulk',
        reason = 'Stock In', stockSourceReason,
        supplierId = null, supplierName = null,
        reference = '', notes = '', boxCount, piecesPerBox,
        unitName = null, productUnitId = null, conversionFactor = 1,
        locationId = null, idempotencyKey = null, batchNumber = null, expiryDate = null,
      } = payload || {};
      if (!productId) return { success: false, message: 'Product ID is required' };

      const factor = Number(conversionFactor) > 0 ? Number(conversionFactor) : 1;
      let enteredQty;
      let baseQty;
      if (stockType === 'box') {
        enteredQty = parseFloat(boxCount) || 0;
        const pcs = parseFloat(piecesPerBox) || factor;
        baseQty = enteredQty * pcs;
      } else {
        enteredQty = parseFloat(quantity);
        baseQty = enteredQty * factor;
      }
      if (!baseQty || isNaN(baseQty) || baseQty <= 0) {
        return { success: false, message: 'Valid quantity is required' };
      }

      const sourceReason = stockSourceReason
        || (String(reason).toLowerCase().includes('opening') ? 'opening_stock' : 'physical_adjustment_in');
      const { previousStock, newStock, productName } = masterSqlite.adjustProductStockLocally(productId, baseQty);
      const product = masterSqlite.listProducts().find(p => p.id === productId);
      const unit = unitName || product?.stockUnitName || product?.stockUnit || 'Pcs';
      const movement = masterSqlite.addStockMovement({
        productId, productName, type: 'stock_in', quantity: baseQty,
        previousStock, newStock, unit, unitCost: parseFloat(unitCost) || 0,
        stockType, reason, supplierId, supplierName, reference, notes,
        sourceReason,
        payload: {
          productId,
          quantity: stockType === 'box' ? enteredQty : enteredQty,
          unitCost,
          stockType,
          stockSourceReason: sourceReason,
          supplierId,
          supplierName,
          reference: reference || '',
          notes,
          boxCount,
          piecesPerBox,
          unitName,
          productUnitId,
          conversionFactor: stockType === 'box' ? (parseFloat(piecesPerBox) || factor) : factor,
          locationId,
          idempotencyKey: idempotencyKey || null,
          batchNumber,
          expiryDate,
          enteredQuantity: enteredQty,
          baseQuantity: baseQty,
        },
      });
      return {
        success: true,
        offline: true,
        data: {
          movement,
          previousStock,
          newStock,
          enteredQuantity: enteredQty,
          baseQuantity: baseQty,
          conversionFactor: factor,
        },
      };
    } catch (err) {
      return { success: false, message: err.message || 'Stock In failed' };
    }
  });

  handle('pos:addStockOut', (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const {
        productId, quantity, unitCost = 0,
        reason = 'Stock Out', reference = '', notes = '',
      } = payload || {};
      if (!productId) return { success: false, message: 'Product ID is required' };
      const qty = parseFloat(quantity);
      if (!qty || isNaN(qty) || qty <= 0) return { success: false, message: 'Valid quantity is required' };

      const { previousStock, newStock, productName } = masterSqlite.adjustProductStockLocally(productId, -qty);
      const product = masterSqlite.listProducts().find(p => p.id === productId);
      const unit = product?.stockUnitName || product?.stockUnit || 'Pcs';
      const movement = masterSqlite.addStockMovement({
        productId, productName, type: 'stock_out', quantity: qty,
        previousStock, newStock, unit, unitCost: parseFloat(unitCost) || 0,
        stockType: 'bulk', reason, reference, notes,
        sourceReason: payload?.stockOutReason || 'physical_adjustment_out',
        payload: {
          productId,
          quantity: qty,
          unitCost,
          stockOutReason: payload?.stockOutReason || 'physical_adjustment_out',
          reason: payload?.stockOutReason || 'physical_adjustment_out',
          reference: reference || '',
          notes,
        },
      });
      return { success: true, data: { movement, previousStock, newStock } };
    } catch (err) {
      return { success: false, message: err.message || 'Stock Out failed' };
    }
  });

  handle('pos:listStockMovements', (_event, params) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const movements = masterSqlite.listStockMovements(params || {});
      return { success: true, data: movements };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to load movements' };
    }
  });

  // ── Sales Orders — local-first (show POS sales from SQLite, fallback API) ──
  ipcMain.handle('sales:getOrders', async (_event, params) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return salesApi.getOrders(auth.session.accessToken, params);
  });

  ipcMain.handle('sales:createOrder', async (_event, data) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    // Bypassed/approved locally
    return { success: true, message: 'Order created locally' };
  });

  ipcMain.handle('sales:updateStatus', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return { success: true, message: 'Status updated locally' };
  });

  ipcMain.handle('sales:cancelOrder', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return { success: true, message: 'Order cancelled locally' };
  });

  ipcMain.handle('sales:deleteOrder', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return { success: true, message: 'Order deleted locally' };
  });

  // ── Customers — local-first ───────────────────────────────────────────────
  ipcMain.handle('customers:list', async (_event, params) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      masterSqlite.reloadFromDiskSafe();
      const local = masterSqlite.searchCustomers({ query: '', limit: params?.limit || 500 });
      return { success: true, data: local };
    } catch (err) {
      console.warn('[customers:list] local read failed', err.message);
      return { success: false, message: err.message || 'Failed to list customers' };
    }
  });

  ipcMain.handle('customers:search', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      masterSqlite.reloadFromDiskSafe();
      const local = masterSqlite.searchCustomers({ query: payload?.q || '', limit: payload?.limit || 20 });
      return { success: true, data: local };
    } catch (err) {
      console.warn('[customers:search] local read failed', err.message);
      return { success: false, message: err.message || 'Failed to search customers' };
    }
  });

  // ── Products — local-first ────────────────────────────────────────────────
  ipcMain.handle('products:list', async (_event, params) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      masterSqlite.reloadFromDiskSafe();
      const local = masterSqlite.listProducts();
      return { success: true, data: local };
    } catch (err) {
      console.warn('[products:list] local read failed', err.message);
      return { success: false, message: err.message || 'Failed to list products' };
    }
  });

  // ── Tax — company profile from web (cached locally, refresh when online) ──
  ipcMain.handle('tax:getContext', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;

    const offlineFallback = () => {
      const cached = localDb.getTaxContext();
      if (cached) return { success: true, data: cached, source: 'cache' };
      return {
        success: true,
        data: localDb.normalizeTaxContext({ enabled: false, configured: false }),
        source: 'default',
      };
    };

    try {
      const token = auth.session?.accessToken;
      if (token) {
        const live = await posApi.fetchTaxContext(token);
        if (live?.success && live.data) {
          localDb.saveTaxContext(live.data);
          return { success: true, data: localDb.getTaxContext(), source: 'live' };
        }
      }
    } catch (err) {
      console.warn('[tax:getContext] live fetch failed', err.message);
    }
    return offlineFallback();
  });

  ipcMain.handle('tax:refreshContext', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const live = await posApi.fetchTaxContext(auth.session.accessToken);
      if (live?.success && live.data) {
        localDb.saveTaxContext(live.data);
        return { success: true, data: localDb.getTaxContext() };
      }
      return { success: false, message: live?.message || 'Could not refresh tax settings' };
    } catch (err) {
      return { success: false, message: err.message || 'Tax refresh failed' };
    }
  });

  ipcMain.handle('tax:setEnabled', async (_event, enabled) => {
    const auth = requireAdmin();
    if (!auth.ok) return auth.result;
    try {
      const live = await posApi.setTaxEnabled(auth.session.accessToken, !!enabled);
      if (!live?.success) {
        return { success: false, message: live?.message || 'Could not update tax setting' };
      }
      const refreshed = await posApi.fetchTaxContext(auth.session.accessToken);
      if (refreshed?.success && refreshed.data) {
        localDb.saveTaxContext(refreshed.data);
        return { success: true, data: localDb.getTaxContext() };
      }
      return { success: true, data: localDb.getTaxContext() };
    } catch (err) {
      return { success: false, message: err.message || 'Tax toggle failed' };
    }
  });

  // ─── Offline sync status (pending queue counts) ───────────────────────────
  handle('pos:getSyncStatus', () => {
    const returns = localDb.getReturnsQueue();
    const shifts = localDb.getShiftsQueue();
    const accountsPending = localDb.getPendingAccounts({ retryFailed: true }).length;
    const accountsFailed = localDb.getAccountsQueue().filter((r) => String(r.syncStatus).toLowerCase() === 'failed').length;
    const total = returns.length + shifts.length;
    let catalogPending = 0;
    let catalogFailed = 0;
    try {
      const pc = masterSqlite.pendingCounts();
      catalogPending = (pc.categories || 0) + (pc.subcategories || 0) + (pc.products || 0) + (pc.suppliers || 0);
      catalogFailed = Number(pc.failed || 0) || 0;
    } catch { /* ignore */ }
    const meta = localDb.getAccountsSyncMeta();
    return {
      success: true,
      data: {
        pendingReturns: returns.length,
        pendingShifts: shifts.length,
        accountsPending,
        failedCount: accountsFailed + catalogFailed,
        catalogFailed,
        totalPending: total,
        catalogPending,
        totalPendingAll: total + catalogPending + accountsPending,
        lastPushAt: meta.lastPushAt || null,
        lastGetAt: meta.lastGetAt || null,
        online: true,
      },
    };
  });

  handle('pos:pushAccountsQueue', async (_event, payload = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      if (!localDb.getPendingAccounts({ retryFailed: !!payload.retryFailed }).length) {
        return { success: true, pushed: 0, skipped: 0, failed: 0, results: [] };
      }
      const online = await posApi.checkConnectivity(auth.session.accessToken);
      if (!online?.online) {
        return { success: false, offline: true, message: online?.message || 'Offline', pushed: 0, failed: 0 };
      }
      return await posAccountsSync.pushAccountsQueue(auth.session.accessToken, {
        retryFailed: !!payload.retryFailed,
      });
    } catch (err) {
      return { success: false, message: err.message || 'Accounts push failed', pushed: 0, failed: 0 };
    }
  });

  handle('pos:pullAccountsFromCloud', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const online = await posApi.checkConnectivity(auth.session.accessToken);
      if (!online?.online) {
        return { success: false, offline: true, message: online?.message || 'Offline', imported: 0 };
      }
      const result = await posAccountsSync.pullAccountsFromCloud(auth.session.accessToken);
      if (result.success) await require('./party-ledger.cjs').refreshViewed(auth.session.accessToken);
      return result;
    } catch (err) {
      return { success: false, message: err.message || 'Accounts get failed', imported: 0 };
    }
  });

  handle('pos:accountsDashboard', async (_event, params = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const today = new Date().toISOString().slice(0, 10);
      const from = params.from || today;
      const to = params.to || today;
      const lines = buildAccountsDaybook({ from, to });
      const allLines = buildAccountsDaybook({});
      const cashAll = runningBook(allLines, 'Cash', 0);
      const bankAll = runningBook(allLines, 'Bank', 0);
      const cashPeriod = runningBook(lines, 'Cash', 0);
      const bankPeriod = runningBook(lines, 'Bank', 0);

      let sales = 0;
      let expenses = 0;
      let otherIncome = 0;
      let refunds = 0;
      let cashSales = 0;
      let cardSales = 0;
      let bankSales = 0;
      for (const l of lines) {
        if (l.account === 'Sales') sales += Number(l.credit) || 0;
        if (l.account === 'Expense') expenses += Number(l.debit) || 0;
        if (l.account === 'Other Income') otherIncome += Number(l.credit) || 0;
        if (l.type === 'refund') refunds += Number(l.credit) || 0;
        if (l.type === 'sale') {
          const m = String(l.method || '').toLowerCase();
          const a = Number(l.debit) || 0;
          if (m.includes('card')) cardSales += a;
          else if (m.includes('bank')) bankSales += a;
          else cashSales += a;
        }
      }

      masterSqlite.reloadFromDiskSafe();
      const balances = masterSqlite.getAllCustomerBalances() || {};
      let receivables = 0;
      for (const b of Object.values(balances)) receivables += Math.max(0, Number(b.accountBalance) || 0);

      const payables = (localDb.getAccountsLedger() || [])
        .filter((r) => r.type === 'supplier_payment')
        .reduce((n, r) => n + (Number(r.amount) || 0), 0);

      const netSales = roundMoney(sales - refunds);
      const profit = roundMoney(netSales + otherIncome - expenses);
      const recent = lines.slice(-12).reverse();
      const shift = localDb.getActiveShift() || {};

      return {
        success: true,
        data: {
          from,
          to,
          cashBalance: cashAll.closing,
          bankBalance: bankAll.closing,
          receivables: roundMoney(receivables),
          payables: roundMoney(payables),
          todayIncome: roundMoney(netSales + otherIncome),
          todayExpenses: roundMoney(expenses),
          profit,
          cashSales: roundMoney(cashSales),
          cardSales: roundMoney(cardSales),
          bankSales: roundMoney(bankSales),
          openingCash: Number(shift.openingCash) || 0,
          pendingAccounts: localDb.getPendingAccounts({ retryFailed: true }).length,
          periodCashIn: cashPeriod.rows.reduce((n, r) => n + (Number(r.debit) || 0), 0),
          periodCashOut: cashPeriod.rows.reduce((n, r) => n + (Number(r.credit) || 0), 0),
          periodBankIn: bankPeriod.rows.reduce((n, r) => n + (Number(r.debit) || 0), 0),
          periodBankOut: bankPeriod.rows.reduce((n, r) => n + (Number(r.credit) || 0), 0),
          recent,
        },
      };
    } catch (err) {
      return { success: false, message: err.message || 'Dashboard failed' };
    }
  });

  handle('pos:accountsList', async (_event, params = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    let rows = localDb.getAccountsLedger().filter((r) => r.type !== 'cloud_ref');
    if (['customer_payment', 'supplier_payment'].includes(params.type)) {
      const companyId = localDb.getActiveCompanyId();
      const result = await posApi.listSyncedPosAccounts(auth.session.accessToken, null, params.type);
      if (companyId !== localDb.getActiveCompanyId()) return { success: false, message: 'Company changed' };
      if (result.success) {
        const byId = new Map(rows.map(row => [row.clientId || row.id, row]));
        for (const row of result.data || []) byId.set(row.clientId, row);
        rows = [...byId.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
      }
    }
    if (params.type) rows = rows.filter((r) => String(r.type) === String(params.type));
    if (params.types && Array.isArray(params.types)) {
      const set = new Set(params.types.map(String));
      rows = rows.filter((r) => set.has(String(r.type)));
    }
    return { success: true, data: rows.slice(0, params.limit || 200) };
  });

  // Payment In / Payment Out — paginated party lists with API balances.
  // The warehouse endpoints return receivableBalance / payableBalance per row.
  handle('pos:paymentParties', async (_event, payload = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const kind = String(payload.kind || '');
    const partyId = String(payload.partyId || '');
    const params = {
      search: String(payload.search || '').trim(),
      page: Math.max(1, Number(payload.page) || 1),
      limit: Math.min(200, Math.max(1, Number(payload.limit) || 50)),
    };
    try {
      if (partyId) {
        const res = kind === 'supplier'
          ? await posApi.getWarehouseSupplier(auth.session.accessToken, partyId)
          : await posApi.getWarehouseCustomer(auth.session.accessToken, partyId);
        if (!res.success) return res;
        const row = Array.isArray(res.data) ? res.data[0] : res.data;
        if (!row?.id) return { success: false, message: 'Party not found.' };
        if (kind === 'supplier') {
          row.payableBalance = Number(row.payableBalance ?? (row.balance < 0 ? -row.balance : 0) ?? 0) || 0;
        } else {
          row.balances = { points: 0, storeCredit: 0, accountBalance: Number(row.receivableBalance ?? row.balance ?? 0) || 0 };
        }
        return { success: true, data: [row] };
      }
      if (kind === 'customer') {
        const res = await posApi.listCustomersPage(auth.session.accessToken, params);
        if (!res.success) return res;
        const rows = Array.isArray(res.data) ? res.data : [];
        return {
          success: true,
          data: rows.map(c => ({
            ...c,
            balances: {
              points: 0,
              storeCredit: 0,
              accountBalance: Number(c.receivableBalance ?? c.balance ?? 0) || 0,
            },
          })),
          pagination: res.pagination,
        };
      }
      if (kind === 'supplier') {
        const res = await posApi.listSuppliersPage(auth.session.accessToken, params);
        if (!res.success) return res;
        const rows = Array.isArray(res.data) ? res.data : [];
        return {
          success: true,
          data: rows.map(s => ({
            ...s,
            payableBalance: Number(s.payableBalance ?? (s.balance < 0 ? -s.balance : 0) ?? 0) || 0,
          })),
          pagination: res.pagination,
        };
      }
      return { success: false, message: 'kind must be customer or supplier' };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to load parties' };
    }
  });

  // Payment In / Payment Out — API-based payment history (no local ledger).
  handle('pos:paymentHistory', async (_event, payload = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const kind = String(payload.kind || '');
    const type = kind === 'supplier' ? 'supplier_payment' : kind === 'customer' ? 'customer_payment' : '';
    if (!type) return { success: false, message: 'kind must be customer or supplier' };
    try {
      const [accounts, purchases] = await Promise.all([
        posApi.listSyncedPosAccounts(auth.session.accessToken, null, type),
        kind === 'supplier' ? posApi.listPurchasePayments(auth.session.accessToken) : Promise.resolve(null),
      ]);
      if (!accounts.success) return accounts;
      if (purchases && !purchases.success) return purchases;
      const rows = [...(accounts.data || [])].map(row => ({ ...row, syncStatus: row.syncStatus || 'synced' }));
      for (const row of purchases?.data || []) {
        rows.push({
          ...row,
          partyId: row.supplierId, partyName: row.supplierName, voucher: row.paymentNumber,
          amount: row.baseAmount ?? row.amount, date: row.paymentDate,
          description: row.notes, syncStatus: 'synced',
        });
      }
      rows.sort((a, b) =>
        String(b.date || b.transactionDate || b.createdAt || '').localeCompare(String(a.date || a.transactionDate || a.createdAt || '')) ||
        String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return { success: true, data: rows };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to load payments' };
    }
  });

  handle('pos:partyLedger', async (_event, payload) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return require('./party-ledger.cjs').load(auth.session.accessToken, payload);
  });

  handle('pos:accountsCreate', async (_event, payload = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const type = String(payload.type || '').toLowerCase();
      if (!type) return { success: false, message: 'Type is required' };
      const amount = Number(payload.amount);
      if (!(amount > 0) && type !== 'daily_closing') {
        return { success: false, message: 'Amount must be greater than zero' };
      }
      if (type === 'customer_payment' || type === 'supplier_payment') {
        const kind = type === 'customer_payment' ? 'customer' : 'supplier';
        let partyId = String(payload.partyId || '');
        if (!partyId && kind === 'supplier') {
          const name = String(payload.partyName || '').trim().toLowerCase();
          const matches = masterSqlite.listSuppliers().filter(supplier => supplier.name.trim().toLowerCase() === name);
          if (matches.length === 1) partyId = matches[0].id;
        }
        if (!partyId) return { success: false, message: 'Select a matching party in Payment In or Payment Out.' };
        const date = String(payload.date || new Date().toISOString()).slice(0, 10);
        const row = await postPartyPayment(auth, kind, {
          ...payload, id: payload.clientId, partyId, amount, date,
          transactionDate: payload.transactionDate || date + 'T00:00:00.000Z',
          paymentMethod: payload.paymentMethod || 'Cash',
        });
        return { success: true, data: row };
      }
      const row = localDb.addAccountsEntry({
        ...payload,
        type,
        amount,
        locationId: payload.locationId || activeShift?.locationId || null,
        companyId: localDb.getActiveCompanyId() || null,
      });
      return { success: true, data: row };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to save accounts entry' };
    }
  });

  for (const operation of ['listPurchases','createPurchase','payPurchase','listPurchasePayments']) {
    handle('pos:' + operation, async (_event, payload = {}) => {
      const auth = requireAuth();
      if (!auth.ok) return auth.result;
      if (operation === 'createPurchase') {
        payload = {...payload,locationId:activeShift?.locationId || payload.locationId || null};
        if (payload.locationId && !filterRecordsForUser(auth.session.user,[payload]).length) {
          return {success:false,message:'Purchase outside your location.'};
        }
      }
      const result = await posApi[operation](auth.session.accessToken,payload);
      if (operation === 'listPurchases' && result.success && Array.isArray(result.data)) {
        result.data = filterRecordsForUser(auth.session.user,result.data);
      }
      return result;
    });
  }

  const supplierPaymentsInProgress = new Set();
  handle('pos:recordSupplierPayment', async (_event, payload = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    const companyId = localDb.getActiveCompanyId();
    const id = String(payload.supplierId || '').trim();
    const amount = roundMoney(payload.amount);
    const date = String(payload.paymentDate || '');
    const transactionDate = new Date(date + 'T00:00:00.000Z');
    if (!companyId || !id || !(amount > 0)) return { success: false, message: 'Select a supplier and enter an amount.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+transactionDate) ||
        transactionDate.toISOString().slice(0,10) !== date) {
      return { success: false, message: 'Enter a valid payment date.' };
    }
    const key = companyId + ':' + id;
    if (supplierPaymentsInProgress.has(key)) return { success: false, message: 'A payment for this supplier is already being recorded.' };
    supplierPaymentsInProgress.add(key);
    try {
      const result = await require('./party-ledger.cjs').load(auth.session.accessToken,{kind:'supplier',id});
      if (!result.success) return result;
      if (localDb.getActiveCompanyId() !== companyId) throw Error('Company changed');
      const { party } = result.data;
      const row = await postPartyPayment(auth, 'supplier', {
        id: payload.clientId,
        amount, partyId: id, partyName: party.name,
        paymentMethod: String(payload.method || 'Cash'),
        description: String(payload.note || '').trim() || 'Supplier payment',
        date, transactionDate: transactionDate.toISOString(), locationId: activeShift?.locationId || null,
      });
      return { success: true, data: row };
    } catch (error) {
      return { success: false, message: error.message || 'Could not record supplier payment' };
    } finally {
      supplierPaymentsInProgress.delete(key);
    }
  });

  handle('pos:accountsSaveClosing', async (_event, payload = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const shift = localDb.getActiveShift() || {};
      let openingCash = Number(payload.openingCash);
      let cashSales = Number(payload.cashSales);
      let cardSales = Number(payload.cardSales);
      let bankSales = Number(payload.bankSales);
      let cashReceived = Number(payload.cashReceived);
      let cashExpenses = Number(payload.cashExpenses);
      let cashWithdrawals = Number(payload.cashWithdrawals);
      let expectedCash = Number(payload.expectedCash);

      if (!Number.isFinite(openingCash)) openingCash = Number(shift.openingCash) || 0;
      const ledger = localDb.getAccountsLedger();
      const today = new Date().toISOString().slice(0, 10);
      if (!Number.isFinite(cashExpenses)) {
        cashExpenses = ledger
          .filter((r) => String(r.date).slice(0, 10) === today && r.type === 'expense' && String(r.paymentMethod || 'Cash').toLowerCase() === 'cash')
          .reduce((n, r) => n + (Number(r.amount) || 0), 0);
      }
      if (!Number.isFinite(cashWithdrawals)) {
        cashWithdrawals = ledger
          .filter((r) => String(r.date).slice(0, 10) === today && (r.type === 'withdrawal' || r.type === 'cash_withdrawal'))
          .reduce((n, r) => n + (Number(r.amount) || 0), 0);
      }
      if (!Number.isFinite(cashReceived)) {
        cashReceived = ledger
          .filter((r) => String(r.date).slice(0, 10) === today && r.type === 'customer_payment' && String(r.paymentMethod || 'Cash').toLowerCase() === 'cash')
          .reduce((n, r) => n + (Number(r.amount) || 0), 0);
      }

      const sales = (masterSqlite.listAllLocalSales() || []).filter((s) => String(s.createdAt || '').slice(0, 10) === today);
      if (!Number.isFinite(cashSales) || !Number.isFinite(cardSales) || !Number.isFinite(bankSales)) {
        cashSales = 0; cardSales = 0; bankSales = 0;
        for (const s of sales) {
          for (const p of s.payments || []) {
            const a = Number(p.amount) || 0;
            const m = String(p.paymentMethod || '').toLowerCase();
            if (m.includes('card')) cardSales += a;
            else if (m.includes('bank')) bankSales += a;
            else if (!(m.includes('credit') || m.includes('account') || m.includes('store'))) cashSales += a;
          }
        }
      }
      if (!Number.isFinite(expectedCash)) {
        expectedCash = openingCash + cashSales + cashReceived - cashExpenses - cashWithdrawals;
      }
      const actualCash = Number(payload.actualCash);
      if (!Number.isFinite(actualCash)) return { success: false, message: 'Enter actual closing cash' };
      const difference = Math.round((actualCash - expectedCash) * 100) / 100;
      const row = localDb.addDailyClosing({
        openingCash,
        cashSales,
        cardSales,
        bankSales,
        cashReceived,
        cashExpenses,
        cashWithdrawals,
        expectedCash,
        actualCash,
        difference,
        notes: payload.notes || '',
        shiftId: shift.id || null,
        date: payload.date || today,
      });
      return { success: true, data: row };
    } catch (err) {
      return { success: false, message: err.message || 'Closing save failed' };
    }
  });

  handle('pos:accountsClosingHistory', async () => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    return { success: true, data: localDb.getAccountsClosingHistory() };
  });

  /** Build unified day-book lines from sales + accounts ledger + returns. */
  function buildAccountsDaybook({ from, to } = {}) {
    const fromTs = from ? new Date(`${from}T00:00:00`).getTime() : 0;
    const toTs = to ? new Date(`${to}T23:59:59.999`).getTime() : Date.now() + 86400000;
    const inRange = (iso) => {
      const t = new Date(iso || 0).getTime();
      return t >= fromTs && t <= toTs;
    };
    const lines = [];

    try { masterSqlite.reloadFromDiskSafe(); } catch { /* ignore */ }
    const sales = masterSqlite.listAllLocalSales() || [];
    for (const s of sales) {
      if (!inRange(s.createdAt)) continue;
      const total = roundMoney(saleGrandTotal(s));
      const inv = s.invoiceNumber || s.id;
      for (const p of s.payments || []) {
        const amt = roundMoney(p.amount);
        if (!(amt > 0)) continue;
        const method = String(p.paymentMethod || 'Cash');
        const m = method.toLowerCase();
        const isCredit = m.includes('credit') || m.includes('account') || m.includes('store');
        lines.push({
          id: `sale:${s.id}:${method}`,
          date: s.createdAt,
          voucher: inv,
          type: isCredit ? 'credit_sale' : 'sale',
          particular: `Sale · ${method}${s.customerName ? ` · ${s.customerName}` : ''}`,
          account: isCredit ? 'Receivable' : (m.includes('card') || m.includes('bank') ? 'Bank' : 'Cash'),
          debit: isCredit ? 0 : amt,
          credit: 0,
          method,
          partyName: s.customerName || '',
          partyId: s.customerId || null,
          source: 'sale',
        });
      }
      // revenue recognition (memo for daybook)
      lines.push({
        id: `sale-rev:${s.id}`,
        date: s.createdAt,
        voucher: inv,
        type: 'sale_revenue',
        particular: `Sales revenue${s.customerName ? ` · ${s.customerName}` : ''}`,
        account: 'Sales',
        debit: 0,
        credit: total,
        method: '',
        partyName: s.customerName || '',
        partyId: s.customerId || null,
        source: 'sale',
      });
    }

    const returns = masterSqlite.listAllLocalReturns() || [];
    for (const r of returns) {
      if (!inRange(r.createdAt)) continue;
      const amt = roundMoney(r.refundAmount || 0);
      if (!(amt > 0)) continue;
      const method = String(r.refundMethod || 'Cash');
      const m = method.toLowerCase();
      lines.push({
        id: `ret:${r.id}`,
        date: r.createdAt,
        voucher: r.invoiceNumber || r.id,
        type: 'refund',
        particular: `Refund · ${method}`,
        account: m.includes('card') || m.includes('bank') ? 'Bank' : 'Cash',
        debit: 0,
        credit: amt,
        method,
        source: 'return',
      });
    }

    const ledger = (localDb.getAccountsLedger() || []).filter((r) => r.type !== 'cloud_ref');
    for (const r of ledger) {
      const dt = r.transactionDate || r.date || r.createdAt;
      if (!inRange(dt)) continue;
      const amt = roundMoney(r.amount);
      const t = String(r.type || '');
      const method = String(r.paymentMethod || 'Cash');
      const m = method.toLowerCase();
      const bankish = m.includes('card') || m.includes('bank');
      let debit = 0;
      let credit = 0;
      let account = 'Cash';
      if (t === 'expense') {
        credit = amt;
        account = bankish ? 'Bank' : 'Cash';
      } else if (t === 'income' || t === 'customer_payment' || t === 'deposit' || t === 'cash_deposit') {
        debit = amt;
        account = bankish ? 'Bank' : 'Cash';
      } else if (t === 'supplier_payment' || t === 'withdrawal' || t === 'cash_withdrawal') {
        credit = amt;
        account = bankish ? 'Bank' : 'Cash';
      } else if (t === 'transfer') {
        const toBank = String(r.direction || 'cash_to_bank') !== 'bank_to_cash';
        lines.push({
          id: `${r.id}:out`,
          date: dt,
          voucher: r.id,
          type: t,
          particular: r.description || r.notes || 'Transfer out',
          account: toBank ? 'Cash' : 'Bank',
          debit: 0,
          credit: amt,
          method,
          partyName: r.partyName || '',
          partyId: r.partyId || null,
          source: 'accounts',
          syncStatus: r.syncStatus,
        });
        lines.push({
          id: `${r.id}:in`,
          date: dt,
          voucher: r.id,
          type: t,
          particular: r.description || r.notes || 'Transfer in',
          account: toBank ? 'Bank' : 'Cash',
          debit: amt,
          credit: 0,
          method,
          partyName: r.partyName || '',
          partyId: r.partyId || null,
          source: 'accounts',
          syncStatus: r.syncStatus,
        });
        continue;
      } else {
        continue;
      }
      lines.push({
        id: r.id,
        date: dt,
        voucher: r.id,
        type: t,
        particular: r.description || r.notes || t,
        account,
        debit,
        credit,
        method,
        category: r.category || '',
        partyName: r.partyName || '',
        partyId: r.partyId || null,
        source: 'accounts',
        syncStatus: r.syncStatus,
      });
      if (t === 'expense') {
        lines.push({
          id: `${r.id}:exp`,
          date: dt,
          voucher: r.id,
          type: 'expense_pl',
          particular: `Expense · ${r.category || 'General'}`,
          account: 'Expense',
          debit: amt,
          credit: 0,
          method,
          category: r.category || '',
          source: 'accounts',
        });
      }
      if (t === 'income') {
        lines.push({
          id: `${r.id}:inc`,
          date: dt,
          voucher: r.id,
          type: 'income_pl',
          particular: `Other income · ${r.category || ''}`,
          account: 'Other Income',
          debit: 0,
          credit: amt,
          method,
          category: r.category || '',
          source: 'accounts',
        });
      }
    }

    lines.sort((a, b) => new Date(a.date) - new Date(b.date));
    return lines;
  }

  function runningBook(lines, accountName, opening = 0) {
    let bal = roundMoney(opening);
    const rows = [];
    for (const l of lines) {
      if (String(l.account) !== accountName) continue;
      bal = roundMoney(bal + (Number(l.debit) || 0) - (Number(l.credit) || 0));
      rows.push({ ...l, balance: bal });
    }
    return { opening: roundMoney(opening), closing: bal, rows };
  }

  handle('pos:accountsDaybook', async (_event, params = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const lines = buildAccountsDaybook(params);
      return { success: true, data: { lines, count: lines.length } };
    } catch (err) {
      return { success: false, message: err.message || 'Day book failed' };
    }
  });

  handle('pos:accountsBook', async (_event, params = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const book = String(params.book || 'cash').toLowerCase();
      const account = book === 'bank' ? 'Bank' : 'Cash';
      const lines = buildAccountsDaybook(params);
      const data = runningBook(lines, account, Number(params.opening) || 0);
      return { success: true, data: { account, ...data } };
    } catch (err) {
      return { success: false, message: err.message || 'Book failed' };
    }
  });

  handle('pos:accountsLedger', async (_event, params = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const kind = String(params.kind || 'cash').toLowerCase();
      const lines = buildAccountsDaybook(params);

      if (kind === 'customer' && params.partyId) {
        masterSqlite.reloadFromDiskSafe();
        const ledger = masterSqlite.listCustomerLedger(params.partyId, 1000) || [];
        const fromTs = params.from ? new Date(`${params.from}T00:00:00`).getTime() : 0;
        const toTs = params.to ? new Date(`${params.to}T23:59:59.999`).getTime() : Date.now() + 86400000;
        let bal = 0;
        const rows = [];
        for (const e of ledger) {
          const dt = e.createdAt || e.date;
          const t = new Date(dt || 0).getTime();
          if (t < fromTs || t > toTs) continue;
          const amt = Number(e.amount) || 0;
          const pts = Number(e.points) || 0;
          if (e.kind === 'ACCOUNT') bal = roundMoney(bal + amt);
          rows.push({
            date: dt,
            particular: e.note || `${e.kind}:${e.type}`,
            reference: e.reference || '',
            debit: amt > 0 ? amt : 0,
            credit: amt < 0 ? Math.abs(amt) : 0,
            points: pts,
            balance: bal,
            kind: e.kind,
            type: e.type,
          });
        }
        const cust = masterSqlite.getCustomerById(params.partyId);
        const balances = masterSqlite.getCustomerBalances(params.partyId);
        return {
          success: true,
          data: {
            title: cust?.name || 'Customer',
            kind: 'customer',
            opening: 0,
            closing: balances.accountBalance,
            balances,
            rows,
          },
        };
      }

      if (kind === 'supplier') {
        const name = String(params.partyName || '').trim().toLowerCase();
        const rows = [];
        let bal = 0;
        for (const l of lines) {
          if (l.type !== 'supplier_payment') continue;
          if (name && String(l.partyName || '').toLowerCase() !== name) continue;
          bal = roundMoney(bal + (Number(l.credit) || 0));
          rows.push({ ...l, balance: bal });
        }
        return {
          success: true,
          data: { title: params.partyName || 'Suppliers', kind: 'supplier', opening: 0, closing: bal, rows },
        };
      }

      const map = {
        cash: 'Cash',
        bank: 'Bank',
        sales: 'Sales',
        expense: 'Expense',
        income: 'Other Income',
      };
      const account = map[kind] || 'Cash';
      const data = runningBook(lines, account, 0);
      return { success: true, data: { title: account, kind, ...data } };
    } catch (err) {
      return { success: false, message: err.message || 'Ledger failed' };
    }
  });

  handle('pos:accountsReport', async (_event, params = {}) => {
    const auth = requireAuth();
    if (!auth.ok) return auth.result;
    try {
      const report = String(params.report || 'profit').toLowerCase();
      const lines = buildAccountsDaybook(params);
      const from = params.from || null;
      const to = params.to || null;

      if (report === 'profit') {
        let sales = 0;
        let otherIncome = 0;
        let expenses = 0;
        let refunds = 0;
        for (const l of lines) {
          if (l.account === 'Sales') sales += Number(l.credit) || 0;
          if (l.account === 'Other Income') otherIncome += Number(l.credit) || 0;
          if (l.account === 'Expense') expenses += Number(l.debit) || 0;
          if (l.type === 'refund') refunds += Number(l.credit) || 0;
        }
        sales = roundMoney(sales);
        otherIncome = roundMoney(otherIncome);
        expenses = roundMoney(expenses);
        refunds = roundMoney(refunds);
        const netSales = roundMoney(sales - refunds);
        const profit = roundMoney(netSales + otherIncome - expenses);
        return {
          success: true,
          data: {
            report: 'profit',
            from,
            to,
            rows: [
              { label: 'Gross sales', amount: sales },
              { label: 'Less: refunds', amount: -refunds },
              { label: 'Net sales', amount: netSales },
              { label: 'Other income', amount: otherIncome },
              { label: 'Less: expenses', amount: -expenses },
              { label: 'Estimated profit', amount: profit, emphasize: true },
            ],
            totals: { sales, refunds, netSales, otherIncome, expenses, profit },
          },
        };
      }

      if (report === 'cashflow') {
        const cash = runningBook(lines, 'Cash', Number(params.openingCash) || 0);
        const bank = runningBook(lines, 'Bank', Number(params.openingBank) || 0);
        return {
          success: true,
          data: {
            report: 'cashflow',
            from,
            to,
            cash,
            bank,
            rows: [
              { label: 'Cash opening', amount: cash.opening },
              { label: 'Cash closing', amount: cash.closing },
              { label: 'Bank opening', amount: bank.opening },
              { label: 'Bank closing', amount: bank.closing },
              { label: 'Net cash movement', amount: roundMoney(cash.closing - cash.opening) },
              { label: 'Net bank movement', amount: roundMoney(bank.closing - bank.opening) },
            ],
          },
        };
      }

      if (report === 'expenses') {
        const byCat = {};
        for (const l of lines) {
          if (l.account !== 'Expense') continue;
          const cat = l.category || 'Uncategorized';
          byCat[cat] = roundMoney((byCat[cat] || 0) + (Number(l.debit) || 0));
        }
        const rows = Object.entries(byCat)
          .map(([label, amount]) => ({ label, amount }))
          .sort((a, b) => b.amount - a.amount);
        const total = rows.reduce((n, r) => n + r.amount, 0);
        return { success: true, data: { report: 'expenses', from, to, rows, total: roundMoney(total) } };
      }

      if (report === 'salesmix') {
        const byMethod = {};
        for (const l of lines) {
          if (l.type !== 'sale' && l.type !== 'credit_sale') continue;
          const m = l.method || 'Other';
          byMethod[m] = roundMoney((byMethod[m] || 0) + (Number(l.debit) || 0));
        }
        // credit sales don't debit cash — count from credit_sale using revenue side
        for (const l of lines) {
          if (l.type !== 'credit_sale') continue;
          // already counted via debit 0 — use particular? Better recount from sales payments in daybook sale lines only
        }
        const rows = Object.entries(byMethod)
          .map(([label, amount]) => ({ label, amount }))
          .sort((a, b) => b.amount - a.amount);
        // Add on-account from credit_sale by looking at sale_revenue paired? Simpler: scan sales again
        let credit = 0;
        for (const l of lines) {
          if (l.type === 'credit_sale') {
            // no debit — skip
          }
        }
        try {
          masterSqlite.reloadFromDiskSafe();
          const fromTs = from ? new Date(`${from}T00:00:00`).getTime() : 0;
          const toTs = to ? new Date(`${to}T23:59:59.999`).getTime() : Date.now() + 86400000;
          for (const s of masterSqlite.listAllLocalSales() || []) {
            const t = new Date(s.createdAt || 0).getTime();
            if (t < fromTs || t > toTs) continue;
            for (const p of s.payments || []) {
              const m = String(p.paymentMethod || '').toLowerCase();
              if (m.includes('credit') || m.includes('account') || m.includes('store')) {
                credit = roundMoney(credit + (Number(p.amount) || 0));
              }
            }
          }
        } catch { /* ignore */ }
        if (credit > 0) rows.push({ label: 'On Account / Credit', amount: credit });
        const total = rows.reduce((n, r) => n + r.amount, 0);
        return { success: true, data: { report: 'salesmix', from, to, rows, total: roundMoney(total) } };
      }

      if (report === 'receivables') {
        masterSqlite.reloadFromDiskSafe();
        const balances = masterSqlite.getAllCustomerBalances() || {};
        const customers = masterSqlite.searchCustomers({ query: '', limit: 100000 }) || [];
        const rows = customers
          .map((c) => ({
            id: c.id,
            label: c.name || c.id,
            phone: c.phone || '',
            amount: roundMoney(balances[c.id]?.accountBalance || 0),
            storeCredit: roundMoney(balances[c.id]?.storeCredit || 0),
          }))
          .filter((r) => r.amount > 0.009)
          .sort((a, b) => b.amount - a.amount);
        const total = rows.reduce((n, r) => n + r.amount, 0);
        return { success: true, data: { report: 'receivables', rows, total: roundMoney(total) } };
      }

      if (report === 'payables') {
        const bySup = {};
        for (const l of lines) {
          if (l.type !== 'supplier_payment') continue;
          const name = l.partyName || 'Supplier';
          bySup[name] = roundMoney((bySup[name] || 0) + (Number(l.credit) || Number(l.amount) || 0));
        }
        // Also from raw ledger amounts
        for (const r of localDb.getAccountsLedger() || []) {
          if (r.type !== 'supplier_payment') continue;
          const dt = r.transactionDate || r.date || r.createdAt;
          const t = new Date(dt || 0).getTime();
          const fromTs = from ? new Date(`${from}T00:00:00`).getTime() : 0;
          const toTs = to ? new Date(`${to}T23:59:59.999`).getTime() : Date.now() + 86400000;
          if (t < fromTs || t > toTs) continue;
          const name = r.partyName || 'Supplier';
          if (!bySup[name]) bySup[name] = 0;
        }
        const rows = Object.entries(bySup)
          .map(([label, amount]) => ({ label, amount }))
          .sort((a, b) => b.amount - a.amount);
        const total = rows.reduce((n, r) => n + r.amount, 0);
        return { success: true, data: { report: 'payables', from, to, rows, total: roundMoney(total), note: 'Payments recorded in POS (not open AP bills)' } };
      }

      // trial / account balances
      const cash = runningBook(lines, 'Cash', 0);
      const bank = runningBook(lines, 'Bank', 0);
      const sales = runningBook(lines, 'Sales', 0);
      const expense = runningBook(lines, 'Expense', 0);
      const income = runningBook(lines, 'Other Income', 0);
      let ar = 0;
      try {
        const balances = masterSqlite.getAllCustomerBalances() || {};
        for (const b of Object.values(balances)) ar += Math.max(0, Number(b.accountBalance) || 0);
      } catch { /* ignore */ }
      return {
        success: true,
        data: {
          report: 'trial',
          from,
          to,
          rows: [
            { label: 'Cash in Hand', debit: Math.max(0, cash.closing), credit: Math.max(0, -cash.closing) },
            { label: 'Bank', debit: Math.max(0, bank.closing), credit: Math.max(0, -bank.closing) },
            { label: 'Accounts Receivable', debit: roundMoney(ar), credit: 0 },
            { label: 'Sales / Revenue', debit: 0, credit: sales.closing },
            { label: 'Other Income', debit: 0, credit: income.closing },
            { label: 'Expenses', debit: expense.closing, credit: 0 },
          ],
        },
      };
    } catch (err) {
      return { success: false, message: err.message || 'Report failed' };
    }
  });

  ipcMain.handle('app:getInfo', () => {
    const machine = machineInfo.collect(app, userData());
    return {
      version: app.getVersion(),
      platform: process.platform,
      packaged: app.isPackaged,
      rendererOrigin,
      ...machine,
    };
  });

  ipcMain.handle('app:openExternal', (_event, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      shell.openExternal(url);
      return true;
    }
    return false;
  });

  // ─── Google Drive backup (local PC only — does not touch cloud API) ───
  ipcMain.handle('backup:getStatus', () => {
    try {
      return { success: true, data: driveBackup.getStatus() };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to read backup status' };
    }
  });

  ipcMain.handle('backup:saveSettings', (_event, payload = {}) => {
    try {
      const patch = {};
      if (typeof payload.enabled === 'boolean') patch.enabled = payload.enabled;
      if (Array.isArray(payload.times)) patch.times = payload.times;
      if (typeof payload.clientId === 'string') patch.clientId = payload.clientId.trim();
      if (typeof payload.clientSecret === 'string' && payload.clientSecret.trim()) {
        patch.clientSecret = payload.clientSecret.trim();
      }
      const data = driveBackup.saveSettings(patch);
      return { success: true, data };
    } catch (err) {
      return { success: false, message: err.message || 'Failed to save backup settings' };
    }
  });

  ipcMain.handle('backup:connect', async () => {
    try {
      const data = await driveBackup.connectDrive();
      return { success: true, data };
    } catch (err) {
      return { success: false, message: err.message || 'Google sign-in failed' };
    }
  });

  ipcMain.handle('backup:disconnect', () => {
    try {
      return { success: true, data: driveBackup.disconnectDrive() };
    } catch (err) {
      return { success: false, message: err.message || 'Disconnect failed' };
    }
  });

  ipcMain.handle('backup:runNow', async () => {
    try {
      const data = await driveBackup.runBackup({ reason: 'manual' });
      return { success: true, data };
    } catch (err) {
      return { success: false, message: err.message || 'Backup failed' };
    }
  });

  ipcMain.handle('backup:list', async () => {
    try {
      const files = await driveBackup.listRemoteBackups();
      return { success: true, data: files };
    } catch (err) {
      return { success: false, message: err.message || 'Could not list Drive backups' };
    }
  });

  ipcMain.handle('backup:restore', async (_event, fileId) => {
    try {
      const data = await driveBackup.runRestore(fileId);
      return { success: true, data };
    } catch (err) {
      return { success: false, message: err.message || 'Restore failed' };
    }
  });

  ipcMain.handle('backup:exportLocal', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow() || mainWindow;
      const defaultName = driveBackup.buildZipName();
      const result = await dialog.showSaveDialog(win || undefined, {
        title: 'Save POS backup file',
        defaultPath: defaultName,
        filters: [{ name: 'POS Backup ZIP', extensions: ['zip'] }],
      });
      if (result.canceled || !result.filePath) {
        return { success: false, cancelled: true, message: 'Save cancelled' };
      }
      const data = await driveBackup.exportLocalBackup(result.filePath);
      return { success: true, data };
    } catch (err) {
      return { success: false, message: err.message || 'Could not save backup file' };
    }
  });

  ipcMain.handle('backup:restoreLocal', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow() || mainWindow;
      const result = await dialog.showOpenDialog(win || undefined, {
        title: 'Restore from local backup file',
        properties: ['openFile'],
        filters: [{ name: 'POS Backup ZIP', extensions: ['zip'] }],
      });
      if (result.canceled || !result.filePaths?.length) {
        return { success: false, cancelled: true, message: 'Open cancelled' };
      }
      const data = await driveBackup.restoreFromLocalFile(result.filePaths[0]);
      return { success: true, data };
    } catch (err) {
      return { success: false, message: err.message || 'Local restore failed' };
    }
  });

  ipcMain.handle('codes:qrSvg', async (_event, { text, size } = {}) => {
    try {
      const QRCode = require('qrcode');
      const value = String(text || '').trim();
      if (!value) return { success: false, message: 'Empty QR value' };
      const px = Math.max(96, Math.min(320, Number(size) || 160));
      const svg = await QRCode.toString(value, {
        type: 'svg',
        width: px,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#000000', light: '#ffffff' },
      });
      return { success: true, svg };
    } catch (err) {
      return { success: false, message: err.message || 'QR render failed' };
    }
  });
}

/** Local JWT expiry poll (no network). Server session-status is once per day. */
const SESSION_LOCAL_CHECK_MS = 60_000;
const SESSION_SERVER_CHECK_MS = 86_400_000; // 1 day
let lastServerSessionCheckAt = 0;

function watchSessionExpiry() {
  if (sessionWatchTimer) clearInterval(sessionWatchTimer);
  sessionWatchTimer = setInterval(async () => {
    const sessionData = authStore.readSession(userData());

    if (sessionData && authStore.isExpired(sessionData)) {
      authStore.clearSession(userData());
      appView?.webContents.send('auth:expired');
      showLoginScreen({
        message: 'Your session expired. Please sign in again.',
        reason: 'SESSION_INVALID',
      });
      return;
    }

    if (!sessionData?.accessToken || pendingForcedLogout) return;

    const now = Date.now();
    if (now - lastServerSessionCheckAt < SESSION_SERVER_CHECK_MS) return;
    lastServerSessionCheckAt = now;

    try {
      const check = await validateSessionAccess(sessionData.accessToken);
      if (!check.ok) {
        // Never force-logout on transient/network noise. Only hard auth failures.
        const hard = ['USER_INACTIVE', 'COMPANY_INACTIVE', 'SUBSCRIPTION_EXPIRED', 'SESSION_EXPIRED'];
        if (hard.includes(String(check.code || '')) || check.code === 'USER_INACTIVE') {
          await forceLogoutWithReason(check.code, check.message);
        } else {
          console.warn('[desktop] session check soft-fail:', check.code, check.message);
        }
      }
    } catch (_) { /* network error — ignore, will retry next cycle */ }
  }, SESSION_LOCAL_CHECK_MS);
}

app.whenReady().then(async () => {
  localDb.initialize(app.getPath('userData'));
  try {
    driveBackup.initialize(app.getPath('userData'), { localDb, masterSqlite });
  } catch (err) {
    console.error('[drive-backup] init failed', err.message);
  }
  const bootSession = authStore.getValidSession(app.getPath('userData'));
  let bootUser = bootSession?.user || null;
  if (bootSession?.accessToken) {
    const bootCompanyId = resolveCompanyId(bootUser, bootSession);
    applyApiCompanyContext(bootCompanyId);
    bootUser = await enrichUserProfile(bootUser, bootSession.accessToken, bootCompanyId);
    if (bootUser) {
      bootUser = {
        ...bootUser,
        companyId: bootCompanyId || resolveCompanyId(bootUser, bootSession),
        activeCompanyId: bootCompanyId || resolveCompanyId(bootUser, bootSession),
      };
      authStore.writeSession(app.getPath('userData'), {
        ...bootSession,
        user: bootUser,
        activeCompanyId: bootUser.companyId,
      });
      applyApiCompanyContext(bootUser.companyId);
    }
  }
  if (bootUser) {
    await switchLocalDataForCompany(bootUser);
  } else {
    try {
      await masterSqlite.open(app.getPath('userData'), { companyId: '_default' });
    } catch (err) {
      console.error('[sqlite] failed to open default catalog', err.message);
    }
  }
  rendererOrigin = config.originOf(config.resolveAppUrl(app.isPackaged));
  console.log('[desktop] API URL:', config.resolveApiUrl());
  applyRendererSecurity();
  try {
    registerIpc();
    console.log('[desktop] IPC handlers ready (pos:syncMasterData, pos:listLocations)');
  } catch (err) {
    console.error('[desktop] registerIpc failed', err);
  }
  buildMenu();
  createSplash();
  createMainWindow();
  registerShortcuts();
  watchSessionExpiry();
  setupAutoUpdate(app).catch(() => { });
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (sessionWatchTimer) clearInterval(sessionWatchTimer);
  try { driveBackup.stop(); } catch { /* ignore */ }
});
