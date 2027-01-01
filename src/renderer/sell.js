
'use strict';
window.__bootSteps = ['sell.js loaded'];
window.addEventListener('error', (event) => {
  window.__bootSteps.push('ERROR: ' + event.message + ' @ ' + event.filename + ':' + event.lineno);
  console.error('[POS JS Error]', event.message, event.filename, event.lineno);
});
window.addEventListener('unhandledrejection', (event) => {
  window.__bootSteps.push('UNHANDLED REJECTION: ' + (event.reason?.message || event.reason));
});

const api = window.bisonDesktop;

function isAdminRole(role) {
  const r = String(role || '').toLowerCase().trim();
  return r === 'admin' || r === 'owner' || r === 'superadmin' || r === 'company_admin';
}

function isManagerRole(role) {
  const r = String(role || '').toLowerCase().trim();
  return isAdminRole(r) || r === 'manager';
}

function isKitchenRole(role) {
  return String(role || '').toLowerCase().trim() === 'kitchen';
}

function resolvePosMode(user) {
  return String(user?.posMode || user?.company?.posMode || 'retail').toLowerCase();
}

function restaurantMoney(n) {
  return `$${Number(n || 0).toFixed(2)}`;
}

function restaurantFmtTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

let isRestaurantPos = false;
let isOpticalPos = false;
const restaurantOrderVersions = new Map();
const restaurantReadyFilters = {
  tableLabel: '',
  orderType: '',
  ticketNumber: '',
};

function restaurantWaiterName(order) {
  const w = order?.waiter;
  if (!w) return '';
  return `${w.firstName || ''} ${w.lastName || ''}`.trim();
}

function restaurantOrderTypeLabel(type) {
  if (type === 'takeaway') return 'Takeaway';
  if (type === 'delivery') return 'Delivery';
  return 'Dine in';
}

window.showToast = showToast;
function showToast(message, type = 'info') {
  console.log('[POS]', message);
  try {
    let toast = document.getElementById('pos-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'pos-toast';
      toast.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:4000;padding:10px 18px;border-radius:6px;color:#fff;font-size:13px;box-shadow:0 2px 10px rgba(0,0,0,0.3);max-width:90%;';
      document.body.appendChild(toast);
    }
    toast.style.background = type === 'error' ? '#dc2626' : (type === 'success' ? '#15803d' : '#334155');
    toast.textContent = String(message);
    toast.style.display = 'block';
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { toast.style.display = 'none'; }, 3500);
  } catch (err) {
    console.log('[POS toast fallback]', message);
  }
}

function currentLocationId() {
  // Optional stamp from active terminal only — catalog is company-wide
  return currentTerminal?.locationId || currentTerminal?.location?.id || '';
}

function applyCompanyBranding(profile) {
  const name =
    profile?.companyName ||
    profile?.company?.name ||
    profile?.organizationName ||
    profile?.businessDetails?.companyName ||
    profile?.businessDetails?.businessName ||
    '';
  const logo =
    profile?.logo ||
    profile?.company?.logo ||
    profile?.businessDetails?.logo ||
    '';

  const brandEl = document.getElementById('company-brand-name') || document.querySelector('.top-brand b');
  if (brandEl && name) {
    brandEl.textContent = name;
  }

  const logoEl = document.getElementById('company-logo');
  if (logoEl) {
    if (logo) {
      logoEl.src = logo;
      logoEl.alt = name || 'Company';
      logoEl.classList.remove('hidden');
    } else {
      logoEl.removeAttribute('src');
      logoEl.classList.add('hidden');
    }
  }

  try {
    document.title = name ? `${name} POS` : 'POS';
    localStorage.setItem('pos.companyBranding', JSON.stringify({ name, logo }));
  } catch (_) { /* ignore */ }
}

async function initLocationPicker() {
  // Warehouse location picker removed — POS is company-scoped
}

function applySelectedLocation(id) {
  selectedLocation = currentTerminal?.location || (id ? { id } : {});
}

async function onLocationChanged() {
  // no-op: catalog is always company-wide
}

// State management
let activeShift = null;
let currentCashier = null;
let currentTerminal = null;
let selectedLocation = null;
let locationList = [];
let companyProfile = null;
let taxContext = null;

let categories = [];
let activeParent = null;
let subcategories = [];
let selectedCategoryId = 'All';
let products = [];
let productPage = 1;
const PRODUCT_PAGE_SIZE = 48;
let cart = [];
let selectedCustomer = null;
let customerCreditInfo = null;
let overallDiscount = 0;
let cartDiscountAmount = 0;
let discountMode = 'pct';
let heldSaleId = null;
let heldSalesCache = [];

let payments = [];
let focusedPaymentIndex = 0;
let submittingSale = false;
let pendingSaleRequest = null;
let lastSale = null;

let posSettings = {
  enableBarcodeScanner: true,
  enablePaymentTerminal: false,
  autoPrintOnSale: false,
  salePrintMode: 'receipt',
  reportPaperSize: 'A4',
  loyaltyEnabled: true,
  allowNegativeStock: false,
  enableAutoSync: false,
  enableWhatsApp: false,
};
window.posSettings = posSettings;

const AUTO_PUSH_INTERVAL_MS = 60 * 60 * 1000;
let autoPushTimer = null;
let autoPushNextAt = 0;
let cloudSyncBusy = false;

const liveClockEl = document.getElementById('live-clock');
const cashierMetaEl = document.getElementById('cashier-meta');
const terminalBadgeEl = document.getElementById('terminal-badge');
const offlineBadgeEl = document.getElementById('offline-badge');

const tabButtons = document.querySelectorAll('.tab-btn');
const viewPanels = document.querySelectorAll('.view-panel');

const productSearchInp = document.getElementById('product-search');
const categoriesTabsBar = document.getElementById('categories-tabs-bar');
const mainCategoriesGrid = document.getElementById('main-categories-grid');
const productsGrid = document.getElementById('products-grid');

const cartQtyCountEl = document.getElementById('cart-qty-count');
const btnClearCart = document.getElementById('btn-clear-cart');
const customerSearchInp = document.getElementById('customer-search-input');
const customerDropdown = document.getElementById('customer-dropdown-results');
const custCreditInfoCard = document.getElementById('cust-credit-info-card');

const customLineNameInp = document.getElementById('custom-line-name');
const customLineDescInp = document.getElementById('custom-line-desc');
const customLinePriceInp = document.getElementById('custom-line-price');
const customLineQtyInp = document.getElementById('custom-line-qty');
const btnAddCustomLine = document.getElementById('btn-add-custom-line');

const cartItemsListContainer = document.getElementById('cart-items-list-container');
const cartSubtotalEl = document.getElementById('cart-subtotal');
const cartDiscountValueEl = document.getElementById('cart-discount-value');
const taxSummaryRow = document.getElementById('tax-summary-row');
const taxRegimeLabel = document.getElementById('tax-regime-label');
const cartTaxValueEl = document.getElementById('cart-tax-value');
const cartGrandTotalEl = document.getElementById('cart-grand-total');
const btnCheckoutTrigger = document.getElementById('btn-checkout-trigger');
const checkoutGrandTotalEl = document.getElementById('checkout-grand-total');
const btnHoldSaleTrigger = document.getElementById('btn-hold-sale-trigger');
const btnKickDrawer = document.getElementById('btn-kick-drawer');
const modalCloseShift = document.getElementById('modal-close-shift');
const modalCashFlow = document.getElementById('modal-cash-flow');
const checkoutModalOverlay = document.getElementById('checkout-modal-overlay');
const modalAddCustomer = document.getElementById('modal-add-customer');
const modalReceipt = document.getElementById('modal-receipt');
const modalManagerPin = document.getElementById('modal-manager-pin');

let customerSearchTimeout = null;

function receiptTpl() {
  return window.PosReceipt ? window.PosReceipt.loadReceiptTemplate() : {};
}

function isAskCashReceived() {
  return !!receiptTpl().askCashReceived;
}

function shouldAskCashReceived() {
  if (!isAskCashReceived()) return false;
  const method = String(payments[0]?.paymentMethod || 'Cash').toLowerCase();
  return method === 'cash';
}

function setReceiptSyncStatus(text) {
  const el = document.getElementById('receipt-sync-status');
  if (el) el.textContent = text || '';
}

function fillReceiptSettingsForm() {
  const tpl = receiptTpl();
  const ask = document.getElementById('rset-ask-cash');
  if (ask) ask.checked = !!tpl.askCashReceived;
}

function saveReceiptSettings() {
  if (!window.PosReceipt) {
    alert('Receipt helper not loaded');
    return;
  }
  const ask = document.getElementById('rset-ask-cash');
  window.PosReceipt.saveReceiptTemplate({ askCashReceived: !!ask?.checked });
  alert('Local checkout option saved');
}

function invSerialPreviewFromForm() {
  const prefix = String(document.getElementById('inv-serial-prefix')?.value || '').trim();
  let next = Math.floor(Number(document.getElementById('inv-serial-next')?.value || 1));
  if (!Number.isFinite(next) || next < 1) next = 1;
  let pad = Math.floor(Number(document.getElementById('inv-serial-pad')?.value || 1));
  if (!Number.isFinite(pad) || pad < 1) pad = 1;
  if (pad > 12) pad = 12;
  return `${prefix}${String(next).padStart(pad, '0')}`;
}

function refreshInvSerialPreview() {
  const el = document.getElementById('inv-serial-preview');
  if (el) el.textContent = invSerialPreviewFromForm();
}

async function loadInvoiceSerialSettings() {
  try {
    const res = await api.pos.getInvoiceSerial();
    const status = document.getElementById('invoice-serial-status');
    if (!res?.success || !res.data) {
      status.textContent = res?.message || 'Could not load company numbering.';
      return;
    }
    status.textContent = '';
    const d = res.data;
    const prefix = document.getElementById('inv-serial-prefix');
    const next = document.getElementById('inv-serial-next');
    const pad = document.getElementById('inv-serial-pad');
    if (prefix) prefix.value = d.prefix || '';
    if (next) next.value = String(d.nextNumber || 1);
    if (pad) pad.value = String(d.padLength || 1);
    refreshInvSerialPreview();
  } catch (err) {
    console.warn('[invoice serial] load failed', err);
  }
}

async function saveInvoiceSerialSettings() {
  const status = document.getElementById('invoice-serial-status');
  try {
    const res = await api.pos.saveInvoiceSerial({
      prefix: document.getElementById('inv-serial-prefix')?.value || '',
      nextNumber: Number(document.getElementById('inv-serial-next')?.value || 1),
      padLength: Number(document.getElementById('inv-serial-pad')?.value || 1),
    });
    if (!res?.success) {
      if (status) status.textContent = res?.message || 'Could not save serial settings';
      showToast(res?.message || 'Could not save serial settings', 'error');
      return;
    }
    if (res.data) {
      const d = res.data;
      const prefix = document.getElementById('inv-serial-prefix');
      const next = document.getElementById('inv-serial-next');
      const pad = document.getElementById('inv-serial-pad');
      if (prefix) prefix.value = d.prefix || '';
      if (next) next.value = String(d.nextNumber || 1);
      if (pad) pad.value = String(d.padLength || 1);
      refreshInvSerialPreview();
    }
    if (status) status.textContent = `Saved. Next receipt: ${res.data?.preview || invSerialPreviewFromForm()}`;
    showToast('Invoice serial settings saved', 'success');
  } catch (err) {
    if (status) status.textContent = err.message || 'Save failed';
    showToast(err.message || 'Could not save serial settings', 'error');
  }
}

async function renumberEmptyInvoices() {
  if (!confirm('Assign proper serial numbers to sales that have empty or temporary invoice numbers (POS-L-…)? Existing proper numbers are left unchanged.')) {
    return;
  }
  const status = document.getElementById('invoice-serial-status');
  try {
    const res = await api.pos.renumberEmptyInvoices();
    if (!res?.success) {
      showToast(res?.message || 'Renumber failed', 'error');
      return;
    }
    if (status) status.textContent = res.message || 'Done';
    showToast(res.message || 'Invoices updated', 'success');
    await loadInvoiceSerialSettings();
    try { loadSalesRegister(); } catch { /* ignore */ }
  } catch (err) {
    showToast(err.message || 'Renumber failed', 'error');
  }
}

async function syncReceiptSettingsFromWeb(opts = {}) {
  const quiet = !!opts.quiet;
  if (!window.PosReceipt?.syncReceiptTemplateFromCloud) {
    if (!quiet) alert('Receipt sync is unavailable');
    return false;
  }
  setReceiptSyncStatus('Syncing…');
  try {
    const res = await window.PosReceipt.syncReceiptTemplateFromCloud();
    fillReceiptSettingsForm();
    if (res?.success && !res.fromCache) {
      setReceiptSyncStatus('Synced from web admin');
      if (!quiet) showToast('Receipt template synced from web', 'success');
      return true;
    }
    setReceiptSyncStatus(res?.message || 'Sync failed — check API connection');
    if (!quiet) showToast(res?.message || 'Could not sync receipt template from web', 'error');
    return false;
  } catch (err) {
    setReceiptSyncStatus(err?.message || 'Sync failed');
    if (!quiet) showToast(err?.message || 'Could not sync receipt template', 'error');
    return false;
  }
}

function loadLocalSettings() {
  try {
    const raw = localStorage.getItem('pos_settings');
    if (raw) {
      posSettings = { ...posSettings, ...JSON.parse(raw) };
    }
  } catch (e) {
    console.warn('[POS Settings] Load failed', e);
  }
  window.posSettings = posSettings;

  // Wire to Settings form (scanner/terminal stay on by default; UI removed)
  const thermal = document.getElementById('settings-enable-thermal');
  if (thermal) thermal.checked = !!posSettings.autoPrintOnSale;
  fillPrintModeSettingsForm();
  fillAutoSyncSettingsForm();
  try { window.PosWhatsApp?.fillSettingsForm?.(); } catch (_) { /* ignore */ }
  fillStockSettingsForm();
  fillSalesLayoutSettingsForm();
  fillReceiptSettingsForm();
  void loadInvoiceSerialSettings();
  if (isRestaurantPos) void loadRestaurantTokenSettings();
  else hideRestaurantTokenSettings();
  void syncReceiptSettingsFromWeb({ quiet: true });
}

function hideRestaurantTokenSettings() {
  document.getElementById('restaurant-token-card')?.classList.add('hidden');
}

function showRestaurantTokenSettings() {
  document.getElementById('restaurant-token-card')?.classList.remove('hidden');
}

function showSettingsSection(sectionId) {
  if (sectionId==='numbers') void loadInvoiceSerialSettings();
  const id = String(sectionId || 'printing').trim() || 'printing';
  document.querySelectorAll('.settings-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-settings-section') === id);
  });
  document.querySelectorAll('.settings-section').forEach((panel) => {
    panel.classList.toggle('active', panel.getAttribute('data-settings-section') === id);
  });
  try {
    document.getElementById(`settings-section-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (_) { /* ignore */ }
}

function setupSettingsNav() {
  const nav = document.getElementById('settings-nav');
  if (!nav || nav.dataset.bound === '1') return;
  nav.dataset.bound = '1';
  document.getElementById('btn-pull-company-settings')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Pulling…';
    await pullCompanySettings({ quiet: false });
    btn.disabled = false;
    btn.textContent = label;
  });
  nav.querySelectorAll('.settings-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      showSettingsSection(btn.getAttribute('data-settings-section'));
    });
  });
}

function updateTokenFlowStatus(saved) {
  const status = document.getElementById('token-settings-status');
  const badge = document.getElementById('token-flow-badge');
  const enabled = !!saved?.enabled;
  if (badge) {
    badge.textContent = enabled ? 'ON' : 'OFF';
    badge.style.background = enabled ? '#dcfce7' : '#fee2e2';
    badge.style.color = enabled ? '#166534' : '#991b1b';
  }
  if (status) {
    status.textContent = enabled
      ? `Token flow ON · next ${saved.preview || tokenPreviewFromForm()} · Save token settings after any change`
      : 'Token flow OFF · turn on “Enable token flow”, then click Save token settings';
  }
  const fields = document.getElementById('token-settings-fields');
  if (fields) fields.style.opacity = enabled ? '1' : '0.72';
}

function salePrintMode() {
  return posSettings.salePrintMode === 'report' ? 'report' : 'receipt';
}

function salePrintBranding() {
  return window.PosSalesLayout.brandingFromReceipt(companyProfile);
}

function fillPrintModeSettingsForm() {
  const mode = salePrintMode();
  document.getElementById('report-paper-size').value = posSettings.reportPaperSize;
  document.querySelectorAll('input[name="sale-print-mode"]').forEach((input) => {
    input.checked = input.value === mode;
    input.closest('.sale-print-mode-card')?.classList.toggle('active', input.checked);
  });
  const help = document.getElementById('settings-auto-print-help');
  if (help) {
    help.textContent = mode === 'report'
      ? 'Checkout prints the selected report on the saved paper size.'
      : 'Checkout prints the thermal customer receipt.';
  }
  const status = document.getElementById('sale-print-mode-status');
  if (status) {
    status.textContent = mode === 'report'
      ? 'Selected: Report · ' + posSettings.reportPaperSize + ' · Settings → Reports'
      : 'Selected: Receipt · thermal printer · current bill format';
  }
}

function saveLocalSettings() {
  const thermal = document.getElementById('settings-enable-thermal');
  if (thermal) posSettings.autoPrintOnSale = !!thermal.checked;
  const selectedMode = document.querySelector('input[name="sale-print-mode"]:checked');
  posSettings.reportPaperSize = document.getElementById('report-paper-size').value === 'A5' ? 'A5' : 'A4';
  posSettings.salePrintMode = selectedMode?.value === 'report' ? 'report' : 'receipt';
  // Keep scanner enabled unless explicitly disabled in stored settings
  if (posSettings.enableBarcodeScanner == null) posSettings.enableBarcodeScanner = true;

  localStorage.setItem('pos_settings', JSON.stringify(posSettings));
  fillPrintModeSettingsForm();
  renderSalesLayoutPreview(selectedSalesLayout());
  pushCompanySettings(
    { autoPrintOnSale: posSettings.autoPrintOnSale, reportPaperSize: posSettings.reportPaperSize },
    { salePrintMode: posSettings.salePrintMode }
  );
  showToast(
    salePrintMode() === 'report'
      ? 'Print settings saved · ' + posSettings.reportPaperSize + ' report'
      : 'Print settings saved · sales print on the thermal receipt printer',
    'success'
  );
}

// ─── Company settings sync (API + local cache) ───────────────────────────────
// Settings are shared per company through the server. Saves write locally and
// push to the API; pulls fetch the cloud copy and merge it into pos_settings.

const SYNCED_DOC_KEYS = [
  'reportPaperSize', 'enableWhatsApp', 'autoPrintOnSale', 'enableBarcodeScanner',
  'enablePaymentTerminal', 'enableAutoSync', 'loyaltyEnabled',
  'saleEntryMode', 'postSalePrintFlow',
];
const PULLED_DOC_KEYS = [...SYNCED_DOC_KEYS, 'allowNegativeStock'];

function pushCompanySettings(patch, { salePrintMode: mode } = {}) {
  if (!api?.pos?.saveDocumentSettings) return;
  const settings = {};
  for (const key of SYNCED_DOC_KEYS) {
    if (Object.hasOwn(patch, key)) settings[key] = patch[key];
  }
  if (typeof patch.allowNegativeStock === 'boolean') {
    api.pos.saveDocumentSettings({ field: 'allowNegativeStock', value: patch.allowNegativeStock }).then((res) => {
      if (res && res.success === false) {
        showToast(res.message || 'Settings saved locally · cloud update failed', 'error');
      }
    }).catch(() => {});
  }
  if (Object.keys(settings).length) {
    api.pos.saveDocumentSettings({ settings }).then((res) => {
      if (res && res.success === false) {
        showToast(res.message || 'Settings saved locally · cloud update failed', 'error');
      }
    }).catch(() => {});
  }
  if (mode != null && api.pos.savePrintSettings) {
    api.pos.savePrintSettings({ salePrintMode: mode }).then((res) => {
      if (res && res.success === false) {
        showToast(res.message || 'Print mode saved locally · cloud update failed', 'error');
      }
    }).catch(() => {});
  }
}
window.pushPosSettings = pushCompanySettings;

async function pullCompanySettings({ quiet = false } = {}) {
  try {
    const [docRes, printRes] = await Promise.all([
      api.pos.getDocumentSettings?.() ?? Promise.resolve(null),
      api.pos.getPrintSettings?.() ?? Promise.resolve(null),
    ]);
    if (!docRes?.success) {
      if (!quiet) showToast(docRes?.message || 'Could not pull settings — check connection', 'error');
      return false;
    }
    const data = docRes.data || {};
    for (const key of PULLED_DOC_KEYS) {
      if (data[key] !== undefined) posSettings[key] = data[key];
    }
    if (typeof data.loyaltyRule?.enabled === 'boolean') {
      posSettings.loyaltyEnabled = data.loyaltyRule.enabled;
    }
    const mode = printRes?.data?.salePrintMode;
    if (mode === 'receipt' || mode === 'report') posSettings.salePrintMode = mode;
    localStorage.setItem('pos_settings', JSON.stringify(posSettings));
    fillPrintModeSettingsForm();
    fillAutoSyncSettingsForm();
    fillStockSettingsForm();
    fillSalesLayoutSettingsForm();
    try { window.PosWhatsApp?.fillSettingsForm?.(); } catch (_) { /* ignore */ }
    void syncReceiptSettingsFromWeb({ quiet: true });
    void loadInvoiceSerialSettings();
    if (isRestaurantPos) void loadRestaurantTokenSettings();
    document.querySelectorAll('iframe.doc-frame').forEach((f) => {
      try { f.contentWindow?.__estConfigRefresh?.(); } catch (_) { /* cross-frame safe-guard */ }
    });
    if (!quiet) showToast('Company settings pulled from cloud', 'success');
    return true;
  } catch (err) {
    if (!quiet) showToast('Could not pull settings — check connection', 'error');
    return false;
  }
}

function allowsNegativeStock() {
  return posSettings.allowNegativeStock === true;
}

function selectedSalesLayout() {
  const checked = document.querySelector('input[name="sales-print-layout"]:checked');
  if (checked && window.PosSalesLayout?.isLayout(checked.value)) return checked.value;
  return window.PosSalesLayout?.loadLayout?.() || 'classic_sale';
}

function renderSalesLayoutPreview(layout) {
  const frame = document.getElementById('sales-layout-preview-frame');
  if (!frame || !window.PosSalesLayout) return;
  const html = window.PosSalesLayout.buildInvoiceHtml(
    window.PosSalesLayout.sampleSale(),
    layout || selectedSalesLayout(),
    salePrintBranding()
  );
  frame.srcdoc = html;
}

function fillSalesLayoutSettingsForm() {
  const wrap = document.getElementById('sales-layout-options');
  if (!wrap || !window.PosSalesLayout) return;
  const current = window.PosSalesLayout.loadLayout();
  wrap.innerHTML = window.PosSalesLayout.LAYOUTS.map((option) => `
    <label class="sales-layout-card${option.value === current ? ' active' : ''}">
      <input type="radio" name="sales-print-layout" value="${option.value}" ${option.value === current ? 'checked' : ''} />
      <span>
        <b>${option.label}</b>
        <small>${option.description}</small>
      </span>
    </label>
  `).join('');
  wrap.querySelectorAll('input[name="sales-print-layout"]').forEach((input) => {
    input.addEventListener('change', () => {
      wrap.querySelectorAll('.sales-layout-card').forEach((card) => {
        card.classList.toggle('active', card.querySelector('input')?.checked);
      });
      renderSalesLayoutPreview(input.value);
      const statusEl = document.getElementById('sales-layout-status');
      const meta = window.PosSalesLayout.LAYOUTS.find((item) => item.value === input.value);
      if (statusEl) statusEl.textContent = `Selected format: ${meta?.label || input.value} (save to keep)`;
    });
  });
  const status = document.getElementById('sales-layout-status');
  if (status) {
    const meta = window.PosSalesLayout.LAYOUTS.find((item) => item.value === current);
    status.textContent = `Current format: ${meta?.label || current}`;
  }
  renderSalesLayoutPreview(current);
}

async function saveSalesLayoutSettings() {
  if (!window.PosSalesLayout) {
    showToast('Sales layout helper unavailable', 'error');
    return;
  }
  const layout = window.PosSalesLayout.saveLayout(selectedSalesLayout());
  fillSalesLayoutSettingsForm();
  const meta = window.PosSalesLayout.LAYOUTS.find((item) => item.value === layout);
  showToast(`Sales report format saved: ${meta?.label || layout}`, 'success');
  try {
    const res = await api.pos.saveSalesPrintLayout(layout);
    const status = document.getElementById('sales-layout-status');
    if (res?.success) {
      if (status) status.textContent = `Saved on this PC and web · ${meta?.label || layout}`;
    } else if (status) {
      status.textContent = `Saved on this PC · web sync skipped (${res?.message || 'offline'})`;
    }
  } catch (err) {
    const status = document.getElementById('sales-layout-status');
    if (status) status.textContent = `Saved on this PC · web sync skipped (${err.message || 'offline'})`;
  }
}

async function syncSalesLayoutFromWeb(opts = {}) {
  const quiet = !!opts.quiet;
  try {
    const res = await api.pos.getSalesPrintLayout();
    const layout = res?.data?.layout;
    if (res?.success && window.PosSalesLayout?.isLayout(layout)) {
      window.PosSalesLayout.saveLayout(layout);
      fillSalesLayoutSettingsForm();
      if (!quiet) showToast('Sales report format synced from web', 'success');
      return true;
    }
    if (!quiet) showToast(res?.message || 'No web sales layout saved yet — using this PC format', 'info');
    return false;
  } catch (err) {
    if (!quiet) showToast(err.message || 'Could not sync sales layout from web', 'error');
    return false;
  }
}

function fillStockSettingsForm() {
  const toggle = document.getElementById('settings-allow-negative-stock');
  if (toggle) toggle.checked = allowsNegativeStock();
  const status = document.getElementById('stock-settings-status');
  if (status) {
    status.textContent = allowsNegativeStock()
      ? 'Negative stock on · sales can continue when stock is unavailable'
      : 'Negative stock off · out-of-stock items cannot be sold';
  }
}

function saveStockSettings() {
  const toggle = document.getElementById('settings-allow-negative-stock');
  posSettings.allowNegativeStock = !!toggle?.checked;
  localStorage.setItem('pos_settings', JSON.stringify(posSettings));
  pushCompanySettings({ allowNegativeStock: posSettings.allowNegativeStock });
  fillStockSettingsForm();
  try { renderProducts(); } catch (_) { /* sell grid may not be mounted yet */ }
  showToast(
    allowsNegativeStock()
      ? 'Negative stock allowed on Sell page'
      : 'Negative stock blocked on Sell page',
    'success'
  );
}

function tokenPreviewFromForm() {
  const prefix = String(document.getElementById('token-prefix')?.value || 'T').trim() || 'T';
  let next = Math.floor(Number(document.getElementById('token-next')?.value || 1));
  if (!Number.isFinite(next) || next < 1) next = 1;
  let pad = Math.floor(Number(document.getElementById('token-pad')?.value || 3));
  if (!Number.isFinite(pad) || pad < 1) pad = 3;
  if (pad > 8) pad = 8;
  return `${prefix}${String(next).padStart(pad, '0')}`;
}

function refreshTokenPreview() {
  const el = document.getElementById('token-preview');
  if (el) el.textContent = tokenPreviewFromForm();
}

function tokenDesignFromForm() {
  return {
    paperWidthMm: Number(document.getElementById('token-paper-width')?.value) === 58 ? 58 : 80,
    showLogo: !!document.getElementById('token-show-logo')?.checked,
    showAddress: !!document.getElementById('token-show-address')?.checked,
    showPhone: !!document.getElementById('token-show-phone')?.checked,
    showDateTime: !!document.getElementById('token-show-datetime')?.checked,
    showTable: !!document.getElementById('token-show-table')?.checked,
    showTicket: !!document.getElementById('token-show-ticket')?.checked,
    showItemsOnCustomer: !!document.getElementById('token-show-items-customer')?.checked,
    showCashier: !!document.getElementById('token-show-cashier')?.checked,
    headerCustomer: document.getElementById('token-header-customer')?.value || 'CUSTOMER TOKEN',
    headerKitchen: document.getElementById('token-header-kitchen')?.value || 'KITCHEN TOKEN / KOT',
    copyLabel: document.getElementById('token-copy-label')?.value || '',
    customerMessage: document.getElementById('token-customer-message')?.value || '',
    customerHint: document.getElementById('token-customer-hint')?.value || '',
    footerText: document.getElementById('token-footer-text')?.value || '',
    poweredBy: document.getElementById('token-powered-by')?.value || '',
  };
}

function tokenSettingsPayloadFromForm() {
  const printCustomer = !!document.getElementById('token-print-customer')?.checked;
  const printKitchen = !!document.getElementById('token-print-kitchen')?.checked;
  // If either print option is on, treat token flow as enabled (avoids "I checked print customer but nothing prints")
  const enabled =
    !!document.getElementById('token-enabled')?.checked || printCustomer || printKitchen;
  return {
    enabled,
    printCustomer,
    printKitchen,
    prefix: document.getElementById('token-prefix')?.value || 'T',
    nextNumber: Number(document.getElementById('token-next')?.value || 1),
    padLength: Number(document.getElementById('token-pad')?.value || 3),
    resetMode: document.getElementById('token-reset-mode')?.value || 'daily',
    resetHour: Number(document.getElementById('token-reset-hour')?.value || 0),
    ...tokenDesignFromForm(),
  };
}

function applyRestaurantTokenSettingsToForm(d) {
  if (!d) return;
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (['stockUnit','purchaseUnit','salesUnit'].includes(id) && value && ![...el.options].some(o=>o.value===value))
    el.add(new Option(value,value));
  if (el.type === 'checkbox') el.checked = !!val;
    else el.value = val == null ? '' : String(val);
  };
  set('token-enabled', d.enabled);
  set('token-print-customer', d.printCustomer !== false);
  set('token-print-kitchen', d.printKitchen !== false);
  set('token-prefix', d.prefix || 'T');
  set('token-next', d.nextNumber || 1);
  set('token-pad', d.padLength || 3);
  set('token-reset-mode', d.resetMode || 'daily');
  set('token-reset-hour', d.resetHour ?? 0);
  set('token-paper-width', Number(d.paperWidthMm) === 58 ? 58 : 80);
  set('token-header-customer', d.headerCustomer || 'CUSTOMER TOKEN');
  set('token-header-kitchen', d.headerKitchen || 'KITCHEN TOKEN / KOT');
  set('token-copy-label', d.copyLabel ?? 'TOKEN COPY');
  set('token-customer-message', d.customerMessage ?? 'Please wait for your order');
  set('token-customer-hint', d.customerHint ?? 'Show this token when collecting');
  set('token-footer-text', d.footerText ?? 'Thank you!');
  set('token-powered-by', d.poweredBy ?? 'Powered by BisonTechs POS');
  set('token-show-logo', d.showLogo !== false);
  set('token-show-address', d.showAddress !== false);
  set('token-show-phone', d.showPhone !== false);
  set('token-show-datetime', d.showDateTime !== false);
  set('token-show-table', d.showTable !== false);
  set('token-show-ticket', d.showTicket !== false);
  set('token-show-items-customer', !!d.showItemsOnCustomer);
  set('token-show-cashier', !!d.showCashier);
  refreshTokenPreview();
}

let cachedTokenDesign = null;
/** Last checkout token payload — reprint from receipt Print button if needed */
let lastSaleTokenPrint = null;

async function loadRestaurantTokenSettings() {
  if (!isRestaurantPos) {
    hideRestaurantTokenSettings();
    return;
  }
  showRestaurantTokenSettings();
  try {
    const res = await api.pos.getRestaurantTokenSettings();
    if (!res?.success || !res.data) {
      updateTokenFlowStatus({ enabled: false });
      return;
    }
    applyRestaurantTokenSettingsToForm(res.data);
    cachedTokenDesign = { ...res.data };
    updateTokenFlowStatus(res.data);
  } catch (err) {
    console.warn('[token settings] load failed', err);
    updateTokenFlowStatus({ enabled: false });
  }
}

async function saveRestaurantTokenSettings() {
  if (!isRestaurantPos) {
    showToast('Token flow is only available in Restaurant POS', 'error');
    return;
  }
  const status = document.getElementById('token-settings-status');
  try {
    const payload = tokenSettingsPayloadFromForm();
    // Master checkbox is the source of truth when saving from the form
    const master = document.getElementById('token-enabled');
    if (master) payload.enabled = !!master.checked;
    // If enabling with no print targets, default customer token on
    if (payload.enabled && !payload.printCustomer && !payload.printKitchen) {
      payload.printCustomer = true;
      const pc = document.getElementById('token-print-customer');
      if (pc) pc.checked = true;
    }
    const res = await api.pos.saveRestaurantTokenSettings(payload);
    if (!res?.success) {
      if (status) status.textContent = res?.message || 'Could not save';
      showToast(res?.message || 'Could not save token settings', 'error');
      return;
    }
    applyRestaurantTokenSettingsToForm(res.data);
    cachedTokenDesign = { ...res.data };
    updateTokenFlowStatus({ ...res.data, preview: res.data?.preview });
    showToast(
      res.data?.enabled
        ? `Token flow ON — next ${res.data.preview || tokenPreviewFromForm()}`
        : 'Token flow OFF — checkout will use receipt only',
      'success'
    );
  } catch (err) {
    if (status) status.textContent = err.message || 'Save failed';
    showToast(err.message || 'Could not save token settings', 'error');
  }
}

async function resetRestaurantTokenNow() {
  if (!isRestaurantPos) {
    showToast('Token flow is only available in Restaurant POS', 'error');
    return;
  }
  if (!confirm('Reset token counter to 1 for a new sequence?')) return;
  const status = document.getElementById('token-settings-status');
  try {
    const res = await api.pos.resetRestaurantToken();
    if (!res?.success) {
      showToast(res?.message || 'Reset failed', 'error');
      return;
    }
    await loadRestaurantTokenSettings();
    if (status) status.textContent = res.message || 'Token counter reset';
    showToast(res.message || 'Token counter reset', 'success');
  } catch (err) {
    showToast(err.message || 'Reset failed', 'error');
  }
}

function resolveTokenDesign(override) {
  const fromForm = tokenDesignFromForm();
  return {
    ...(cachedTokenDesign || {}),
    ...fromForm,
    ...(override || {}),
  };
}

function buildTokenPrintParts(tokenPayload, designOverride) {
  const tpl = window.PosReceipt.loadReceiptTemplate();
  const design = resolveTokenDesign(designOverride || tokenPayload.design);
  const company = window.PosReceipt.resolveReceiptCompany(companyProfile, tpl);
  // Same thermal path as sales receipt (exact page height = content length only)
  const widthMm = Number(design.paperWidthMm) === 58 ? 58 : 80;
  return { tpl, design, company, widthMm };
}

function printRestaurantTokens(tokenPayload) {
  if (!window.PosReceipt?.buildTokenHtml || !window.PosReceipt?.printHtmlAsReceipt) {
    showToast('Token printer helper unavailable', 'error');
    return;
  }
  const { tpl, design, company, widthMm } = buildTokenPrintParts(tokenPayload);
  const cashierName = (cashierMetaEl?.textContent || '').replace(/^Cashier:\s*/i, '').trim();
  const jobs = [];

  // Customer first — cashiers expect the guest slip; kitchen follows via print queue
  if (tokenPayload.printCustomer) {
    jobs.push(
      window.PosReceipt.buildTokenHtml(
        { ...tokenPayload, kind: 'customer', cashierName },
        company,
        tpl,
        design
      )
    );
  }
  if (tokenPayload.printKitchen) {
    jobs.push(
      window.PosReceipt.buildTokenHtml(
        { ...tokenPayload, kind: 'kitchen', cashierName },
        company,
        tpl,
        design
      )
    );
  }

  jobs.forEach((html, idx) => {
    // Stagger only the *start* — PosReceipt queue also serializes overlapping jobs
    setTimeout(() => window.PosReceipt.printHtmlAsReceipt(html, widthMm), idx * 900);
  });
}

/**
 * Allocate + print restaurant tokens when settings allow.
 * Used by Send to Kitchen and by direct restaurant checkout (takeaway / pay-now).
 * Returns token number string or '' if disabled / failed.
 */
async function allocateAndPrintRestaurantTokens({
  ticketNumber = '',
  tableLabel = '',
  orderType = 'dine_in',
  notes = '',
  lines = [],
  printKitchen,
  printCustomer,
} = {}) {
  try {
    const tokenRes = await api.pos.allocateRestaurantToken();
    if (!tokenRes?.success || !tokenRes.data?.tokenNumber) {
      if (tokenRes?.code === 'TOKEN_DISABLED') return '';
      console.warn('[token] allocate failed', tokenRes?.message || tokenRes);
      return '';
    }
    const tokenLabel = tokenRes.data.tokenNumber;
    if (tokenRes.data.settings) cachedTokenDesign = { ...tokenRes.data.settings };
    const wantCustomer =
      printCustomer !== undefined ? !!printCustomer : tokenRes.data.printCustomer !== false;
    const wantKitchen =
      printKitchen !== undefined ? !!printKitchen : tokenRes.data.printKitchen !== false;
    printRestaurantTokens({
      tokenNumber: tokenLabel,
      ticketNumber,
      tableLabel,
      orderType,
      notes,
      lines,
      itemCount: lines.reduce((n, l) => n + Number(l.quantity || 0), 0),
      at: Date.now(),
      printCustomer: wantCustomer,
      printKitchen: wantKitchen,
      design: tokenRes.data.settings || cachedTokenDesign,
    });
    return tokenLabel;
  } catch (tokenErr) {
    if (tokenErr?.code !== 'TOKEN_DISABLED') {
      console.warn('[token] print skipped', tokenErr);
    }
    return '';
  }
}

function previewCustomerToken() {
  if (!isRestaurantPos) {
    showToast('Token flow is only available in Restaurant POS', 'error');
    return;
  }
  if (!window.PosReceipt?.buildTokenHtml) {
    showToast('Token preview unavailable', 'error');
    return;
  }
  const panel = document.getElementById('token-preview-panel');
  const { tpl, design, company } = buildTokenPrintParts({});
  const html = window.PosReceipt.buildTokenHtml(
    {
      kind: 'customer',
      tokenNumber: tokenPreviewFromForm(),
      tableLabel: 'T1',
      orderType: 'dine_in',
      ticketNumber: '12',
      itemCount: 3,
      lines: [
        { productName: 'Chicken Biryani', quantity: 2 },
        { productName: 'Fresh Juice', quantity: 1 },
      ],
      at: Date.now(),
      cashierName: (cashierMetaEl?.textContent || '').replace(/^Cashier:\s*/i, '').trim() || 'Cashier',
    },
    company,
    tpl,
    design
  );
  if (panel) {
    panel.classList.remove('hidden');
    panel.innerHTML = html;
  }
}

document.getElementById('report-paper-size').addEventListener('change', () => {
  document.querySelector('[name="sale-print-mode"][value="report"]').click();
});
document.getElementById('btn-save-settings').addEventListener('click', saveLocalSettings);
document.querySelectorAll('input[name="sale-print-mode"]').forEach((input) => {
  input.addEventListener('change', () => {
    document.querySelectorAll('.sale-print-mode-card').forEach((card) => {
      card.classList.toggle('active', !!card.querySelector('input')?.checked);
    });
    const previewMode = input.value === 'report' ? 'report' : 'receipt';
    const help = document.getElementById('settings-auto-print-help');
    if (help) {
      help.textContent = previewMode === 'report'
        ? 'Checkout prints the selected report on the saved paper size.'
        : 'Checkout prints the thermal customer receipt.';
    }
  });
});
document.getElementById('btn-save-stock-settings')?.addEventListener('click', saveStockSettings);
document.getElementById('btn-save-sales-layout')?.addEventListener('click', () => { void saveSalesLayoutSettings(); });
document.getElementById('btn-preview-sales-layout')?.addEventListener('click', () => { renderSalesLayoutPreview(selectedSalesLayout()); });
document.getElementById('btn-sync-sales-layout')?.addEventListener('click', () => { void syncSalesLayoutFromWeb({ quiet: false }); });
document.getElementById('btn-save-receipt-settings')?.addEventListener('click', saveReceiptSettings);
document.getElementById('btn-sync-receipt-settings')?.addEventListener('click', () => {
  void syncReceiptSettingsFromWeb({ quiet: false });
});
document.getElementById('btn-save-invoice-serial')?.addEventListener('click', () => {
  void saveInvoiceSerialSettings();
});
document.getElementById('btn-renumber-invoices')?.addEventListener('click', () => {
  void renumberEmptyInvoices();
});
['inv-serial-prefix', 'inv-serial-next', 'inv-serial-pad'].forEach((id) => {
  document.getElementById(id)?.addEventListener('input', refreshInvSerialPreview);
});
document.getElementById('btn-save-token-settings')?.addEventListener('click', () => {
  void saveRestaurantTokenSettings();
});
document.getElementById('btn-preview-token')?.addEventListener('click', () => {
  previewCustomerToken();
});
document.getElementById('btn-reset-token-now')?.addEventListener('click', () => {
  void resetRestaurantTokenNow();
});
['token-prefix', 'token-next', 'token-pad'].forEach((id) => {
  document.getElementById(id)?.addEventListener('input', refreshTokenPreview);
});
// Keep master "Enable token flow" in sync when print options are toggled
['token-print-customer', 'token-print-kitchen'].forEach((id) => {
  document.getElementById(id)?.addEventListener('change', (e) => {
    const master = document.getElementById('token-enabled');
    if (!master) return;
    if (e.target?.checked) master.checked = true;
    else if (
      !document.getElementById('token-print-customer')?.checked &&
      !document.getElementById('token-print-kitchen')?.checked
    ) {
      master.checked = false;
    }
    const status = document.getElementById('token-settings-status');
    if (status) status.textContent = 'Unsaved changes — click Save token settings';
  });
});
document.getElementById('token-enabled')?.addEventListener('change', (e) => {
  const on = !!e.target?.checked;
  if (on) {
    const pc = document.getElementById('token-print-customer');
    const pk = document.getElementById('token-print-kitchen');
    if (pc && !pc.checked && pk && !pk.checked) pc.checked = true;
  }
  const status = document.getElementById('token-settings-status');
  if (status) {
    status.textContent = on
      ? 'Enable checked — click Save token settings to turn flow ON'
      : 'Enable unchecked — click Save token settings to turn flow OFF (receipt only)';
  }
});

function specItem(label, value) {
  return `<div class="spec-item"><span>${label}</span><b>${value || '—'}</b></div>`;
}

async function loadMachineInfo() {
  const osEl = document.getElementById('machine-os');
  const specsEl = document.getElementById('machine-specs');
  const storageEl = document.getElementById('app-storage-specs');
  if (!osEl || !specsEl) return;
  try {
    const info = await api.app.getInfo();
    const pc = info.computer || {};
    const mem = pc.memory || {};
    const disk = info.disk || {};
    const store = info.storage || {};
    osEl.textContent = `${pc.platform || ''} ${pc.osRelease || ''} · ${pc.arch || ''}`.trim();
    specsEl.innerHTML = [
      specItem('Computer', pc.hostname),
      specItem('User', pc.username),
      specItem('Processor', pc.cpu),
      specItem('CPU cores', pc.cores),
      specItem('Memory', `${mem.usedLabel || '—'} / ${mem.totalLabel || '—'}`),
      specItem('App version', info.version || info.app?.version),
    ].join('');
    const diskPct = Math.min(100, Number(disk.percentUsed) || 0);
    const memPct = Math.min(100, Number(mem.percentUsed) || 0);
    document.getElementById('disk-used-label').textContent = `${disk.usedLabel || '—'} (${diskPct}%)`;
    document.getElementById('disk-free-label').textContent = `Free ${disk.freeLabel || '—'}`;
    document.getElementById('disk-total-label').textContent = `Total ${disk.totalLabel || '—'}`;
    document.getElementById('disk-used-bar').style.width = `${diskPct}%`;
    document.getElementById('mem-used-label').textContent = `${mem.usedLabel || '—'} (${memPct}%)`;
    document.getElementById('mem-free-label').textContent = `Free ${mem.freeLabel || '—'}`;
    document.getElementById('mem-total-label').textContent = `Total ${mem.totalLabel || '—'}`;
    document.getElementById('mem-used-bar').style.width = `${memPct}%`;
    document.getElementById('app-data-used').textContent = store.appDataLabel || '—';
    document.getElementById('app-install-size').textContent = store.installLabel || '—';
    if (storageEl) {
      storageEl.innerHTML = [
        specItem('Product catalog', store.catalogLabel),
        specItem('Offline cache', store.cacheLabel),
        specItem('Pending queues', store.queueLabel),
        specItem('Session / window', store.sessionLabel),
      ].join('');
    }
    const pathEl = document.getElementById('app-data-path');
    if (pathEl) pathEl.textContent = store.userDataPath || '';
  } catch (err) {
    osEl.textContent = err.message || 'Could not read machine details';
  }
  try { await loadDriveBackupSettings(); } catch (e) { console.warn('backup settings', e); }
}

function formatBackupWhen(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function renderBackupStatus(data) {
  const guideEl = document.getElementById('backup-guide');
  const statusEl = document.getElementById('backup-status-line');
  if (guideEl && data?.guide?.points) {
    guideEl.innerHTML = `<b>${data.guide.title || 'Guide'}</b><ol>${data.guide.points.map((p) => `<li>${p}</li>`).join('')}</ol>`;
  }
  if (statusEl) {
    const conn = data.connected
      ? `Connected as <b>${data.accountEmail || 'Google account'}</b>`
      : 'Not connected to Google Drive';
    const oauth = data.hasOAuthConfig ? 'OAuth credentials ready' : 'OAuth Client ID/Secret missing';
    const last = data.lastBackupAt
      ? `Last backup: ${formatBackupWhen(data.lastBackupAt)} (${data.lastBackupStatus || '—'})`
      : 'No backup yet';
    const err = data.lastBackupError ? `<br><span style="color:#b91c1c;">${data.lastBackupError}</span>` : '';
    statusEl.innerHTML = `${conn} · ${oauth}<br>${last}${err}<br>Drive folder: <b>${data.folderName || 'Bisonstechs POS Backups'}</b>`;
  }
  const en = document.getElementById('backup-enabled');
  if (en) en.checked = Boolean(data.enabled);
  const times = data.times || ['08:00', '14:00', '22:00'];
  ['backup-time-1', 'backup-time-2', 'backup-time-3'].forEach((id, i) => {
    const el = document.getElementById(id);
    if (el) el.value = times[i] || '';
  });
  const cid = document.getElementById('backup-client-id');
  if (cid && data.clientId) cid.value = data.clientId;
}

async function loadDriveBackupSettings() {
  if (!api?.backup?.getStatus) return;
  const res = await api.backup.getStatus();
  if (!res?.success) throw new Error(res?.message || 'Failed to load backup settings');
  renderBackupStatus(res.data || {});
}

async function saveDriveBackupSettings() {
  const times = [
    document.getElementById('backup-time-1')?.value,
    document.getElementById('backup-time-2')?.value,
    document.getElementById('backup-time-3')?.value,
  ].filter(Boolean);
  const payload = {
    enabled: Boolean(document.getElementById('backup-enabled')?.checked),
    times,
    clientId: document.getElementById('backup-client-id')?.value || '',
  };
  const secret = document.getElementById('backup-client-secret')?.value || '';
  if (secret.trim()) payload.clientSecret = secret.trim();
  const res = await api.backup.saveSettings(payload);
  if (!res?.success) {
    alert(res?.message || 'Failed to save');
    return;
  }
  if (document.getElementById('backup-client-secret')) {
    document.getElementById('backup-client-secret').value = '';
  }
  renderBackupStatus(res.data || {});
  alert('Backup settings saved on this computer');
}

async function connectGoogleDrive() {
  const statusEl = document.getElementById('backup-status-line');
  if (statusEl) statusEl.textContent = 'Opening Google sign-in in your browser…';
  const res = await api.backup.connect();
  if (!res?.success) {
    alert(res?.message || 'Google connect failed');
    await loadDriveBackupSettings();
    return;
  }
  renderBackupStatus(res.data || {});
  alert('Google Drive connected');
}

async function disconnectGoogleDrive() {
  if (!confirm('Disconnect Google Drive from this POS?')) return;
  const res = await api.backup.disconnect();
  if (!res?.success) {
    alert(res?.message || 'Disconnect failed');
    return;
  }
  renderBackupStatus(res.data || {});
}

async function runBackupNow() {
  const statusEl = document.getElementById('backup-status-line');
  if (statusEl) statusEl.textContent = 'Uploading backup to Google Drive…';
  const res = await api.backup.runNow();
  if (!res?.success) {
    alert(res?.message || 'Backup failed');
    await loadDriveBackupSettings();
    return;
  }
  await loadDriveBackupSettings();
  alert('Backup uploaded to Google Drive');
}

async function refreshDriveBackupList() {
  const select = document.getElementById('backup-restore-select');
  if (!select) return;
  select.innerHTML = '<option value="">Loading…</option>';
  const res = await api.backup.list();
  if (!res?.success) {
    select.innerHTML = '<option value="">— Failed to load —</option>';
    alert(res?.message || 'Could not list backups');
    return;
  }
  const files = res.data || [];
  if (!files.length) {
    select.innerHTML = '<option value="">— No backups found —</option>';
    return;
  }
  select.innerHTML = files
    .map((f) => {
      const when = formatBackupWhen(f.createdTime || f.modifiedTime);
      const sizeKb = f.size ? `${Math.round(f.size / 1024)} KB` : '';
      return `<option value="${f.id}">${when} — ${f.name}${sizeKb ? ` (${sizeKb})` : ''}</option>`;
    })
    .join('');
}

async function restoreSelectedBackup() {
  const fileId = document.getElementById('backup-restore-select')?.value;
  if (!fileId) {
    alert('Select a backup from the list first');
    return;
  }
  const ok = confirm(
    'Restore this backup?\n\nThis overwrites POS data on THIS computer only.\nYour cloud/Railway server will NOT change.\nA local safety zip is created first when possible.'
  );
  if (!ok) return;
  const statusEl = document.getElementById('backup-status-line');
  if (statusEl) statusEl.textContent = 'Restoring from Google Drive…';
  const res = await api.backup.restore(fileId);
  if (!res?.success) {
    alert(res?.message || 'Restore failed');
    await loadDriveBackupSettings();
    return;
  }
  alert(res.data?.message || 'Restore complete. Reloading…');
  window.location.reload();
}

async function downloadLocalBackupFile() {
  const statusEl = document.getElementById('local-backup-status');
  if (statusEl) statusEl.textContent = 'Creating complete backup zip…';
  const res = await api.backup.exportLocal();
  if (res?.cancelled) {
    if (statusEl) statusEl.textContent = 'Download cancelled.';
    return;
  }
  if (!res?.success) {
    if (statusEl) statusEl.textContent = res?.message || 'Download failed';
    alert(res?.message || 'Could not save backup file');
    return;
  }
  const name = res.data?.fileName || 'backup.zip';
  const where = res.data?.path || '';
  if (statusEl) {
    statusEl.innerHTML = `Saved: <b>${name}</b>${where ? `<br><span style="word-break:break-all;">${where}</span>` : ''}`;
  }
  await loadDriveBackupSettings().catch(() => {});
  const inc = res.data?.manifest?.includes || {};
  const bits = [
    inc.sqliteMasterDb ? 'products/stock/customers/sales DB' : null,
    inc.salesQueue ? 'sales queue' : null,
    inc.categoriesCache ? 'categories' : null,
    inc.customersCache ? 'customers' : null,
    inc.heldSales ? 'held sales' : null,
    inc.accounts ? 'accounts' : null,
  ].filter(Boolean);
  alert(
    `Complete backup downloaded.\n\n${name}\n\nIncludes: ${bits.join(', ') || 'company POS data'}.\nReports rebuild after restore.\n\nKeep this .zip safe — restore later from Settings → Backup.`
  );
}

async function restoreFromLocalBackupFile() {
  const ok = confirm(
    'Restore from a local backup file?\n\nThis overwrites POS data on THIS computer only.\nYour cloud/Railway server will NOT change.\nA safety backup is created first when possible.'
  );
  if (!ok) return;
  const statusEl = document.getElementById('local-backup-status');
  if (statusEl) statusEl.textContent = 'Select backup .zip file…';
  const res = await api.backup.restoreLocal();
  if (res?.cancelled) {
    if (statusEl) statusEl.textContent = 'Restore cancelled.';
    return;
  }
  if (!res?.success) {
    if (statusEl) statusEl.textContent = res?.message || 'Restore failed';
    alert(res?.message || 'Could not restore from file');
    return;
  }
  if (statusEl) statusEl.textContent = res.data?.message || 'Restore complete';
  alert(res.data?.message || 'Local backup restored. Reloading…');
  window.location.reload();
}

document.getElementById('btn-backup-save')?.addEventListener('click', () => {
  saveDriveBackupSettings().catch((e) => alert(e.message || 'Save failed'));
});
document.getElementById('btn-backup-connect')?.addEventListener('click', () => {
  connectGoogleDrive().catch((e) => alert(e.message || 'Connect failed'));
});
document.getElementById('btn-backup-disconnect')?.addEventListener('click', () => {
  disconnectGoogleDrive().catch((e) => alert(e.message || 'Disconnect failed'));
});
document.getElementById('btn-backup-now')?.addEventListener('click', () => {
  runBackupNow().catch((e) => alert(e.message || 'Backup failed'));
});
document.getElementById('btn-backup-refresh-list')?.addEventListener('click', () => {
  refreshDriveBackupList().catch((e) => alert(e.message || 'List failed'));
});
document.getElementById('btn-backup-restore')?.addEventListener('click', () => {
  restoreSelectedBackup().catch((e) => alert(e.message || 'Restore failed'));
});
document.getElementById('btn-backup-download')?.addEventListener('click', () => {
  downloadLocalBackupFile().catch((e) => alert(e.message || 'Download failed'));
});
document.getElementById('btn-backup-restore-file')?.addEventListener('click', () => {
  restoreFromLocalBackupFile().catch((e) => alert(e.message || 'Restore failed'));
});

// Boot Check
async function boot() {
  window.__bootSteps.push('boot start');
  try { loadLocalSettings(); } catch (e) { window.__bootSteps.push('loadLocalSettings err: ' + e.message); }
  try { startAutoPushScheduler(); } catch (e) { window.__bootSteps.push('startAutoPushScheduler err: ' + e.message); }

  await setupRestaurantUi();
  await setupOpticalUi();

  // 1. Get shift
  window.__bootSteps.push('calling getCurrentShift');
  const res = await api.pos.getCurrentShift();
  if (!res?.success || !res?.data || res.data.status !== 'Open') {
    // If no active shift, redirect to shift gate
    window.location.href = './shift.html';
    return;
  }

  activeShift = res.data;
  window.__bootSteps.push('getCurrentShift done: ' + res.success + ' ' + res.data?.status);
  currentCashier = activeShift.cashier || {};
  currentTerminal = activeShift.terminal || {};
  void pullCompanySettings({ quiet: true });
  selectedLocation = currentTerminal.location || {};
  window.__bootSteps.push('shift context ready');

  // Don't auto-sync on boot - let user manually sync or sync in background
  // This prevents app from getting stuck on slow network
  window.__bootSteps.push('about to getProfile');

  // Apply cached company branding immediately before live network call
  try {
    const cached = JSON.parse(localStorage.getItem('pos.companyBranding') || 'null');
    if (cached && (cached.name || cached.logo)) applyCompanyBranding(cached);
  } catch (_) { /* ignore */ }

  // Get Company profile info
  const profRes = await api.pos.getProfile();
  window.__bootSteps.push('getProfile done: ' + profRes?.success);
  if (profRes?.success) {
    companyProfile = profRes.data;
    window.__posCompanyProfile = companyProfile;
    applyCompanyBranding(companyProfile);
  }

  try {
    const session = await api.auth.getSession();
    const user = session?.user || {};
    window.__posUser = user;
    applyNavPermissions(user);
    const admin = !!session?.isAdmin || isAdminRole(user.role);
    const mgmtBtn = document.getElementById('btn-pos-admin');
    if (mgmtBtn && admin) {
      mgmtBtn.classList.remove('hidden');
      if (!mgmtBtn.dataset.bound) {
        mgmtBtn.dataset.bound = '1';
        mgmtBtn.addEventListener('click', () => api.pos.enterManagement());
      }
    }
  } catch {
    /* ignore */
  }

  // Get Tax context (company Tax Compliance from web → local cache)
  const taxRes = await api.tax.getContext();
  window.__bootSteps.push('getTaxContext done: ' + taxRes?.success + ' enabled=' + taxRes?.data?.enabled);
  if (taxRes?.success) {
    taxContext = taxRes.data;
  } else {
    taxContext = { enabled: false, configured: false };
  }
  applyCompanyTaxUi();
  window.__bootSteps.push('about loadCategories');

  // Set top information
  cashierMetaEl.textContent = `Cashier: ${[currentCashier.firstName, currentCashier.lastName].filter(Boolean).join(' ') || currentCashier.email || 'Cashier'}`;

  terminalBadgeEl.textContent = currentTerminal.location?.name
    ? `${currentTerminal.name || 'Terminal'} · ${currentTerminal.location.name}`
    : `${currentTerminal.name || 'Terminal'} · All inventory`;

  setInterval(() => {
    const d = new Date();
    liveClockEl.textContent = d.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  }, 1000);

  setupTabs();
  try { setupSettingsNav(); } catch (e) { console.warn('setupSettingsNav', e); }

  const stashed = readStashedCatalog();
  if (stashed && stashed.length) {
    categories = stashed;
    renderCategoryLayout();
  }
  await loadCategories();

  try { await loadHeldSales(); } catch (e) { console.warn('loadHeldSales', e); }
  updateOfflineCount();
}

async function setupRestaurantUi() {
  let session;
  try {
    session = await api.auth.getSession();
  } catch {
    return;
  }
  const user = session?.user || {};
  if (resolvePosMode(user) !== 'restaurant') return;

  isRestaurantPos = true;
  applyRestaurantBranding(user);
  showRestaurantTokenSettings();
  void loadRestaurantTokenSettings();

  if (isKitchenRole(user.role)) {
    await api.pos.enterRestaurantPos('kitchen');
    return;
  }

  document.getElementById('tab-btn-ready-orders')?.classList.remove('hidden');
  const readyTabLabel = document.querySelector('#tab-btn-ready-orders span');
  if (readyTabLabel) readyTabLabel.textContent = 'Ready orders';

  const kitchenBtn = document.getElementById('btn-kitchen-display');
  if (kitchenBtn && isManagerRole(user.role)) {
    kitchenBtn.classList.remove('hidden');
    kitchenBtn.addEventListener('click', () => api.pos.enterRestaurantPos('kitchen'));
  }

  document.getElementById('btn-send-kitchen')?.addEventListener('click', () => {
    sendCartToKitchen().catch((err) => showToast(err.message, 'error'));
  });

  document.getElementById('btn-refresh-ready-orders')?.addEventListener('click', () => {
    refreshRestaurantReadyOrders().catch((err) => showToast(err.message, 'error'));
  });

  ['ready-filter-table', 'ready-filter-type', 'ready-filter-ticket'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', () => {
      restaurantReadyFilters.tableLabel =
        document.getElementById('ready-filter-table')?.value?.trim() || '';
      restaurantReadyFilters.orderType =
        document.getElementById('ready-filter-type')?.value || '';
      restaurantReadyFilters.ticketNumber =
        document.getElementById('ready-filter-ticket')?.value?.trim() || '';
      refreshRestaurantReadyOrders().catch(() => {});
    });
  });

  document.getElementById('ready-orders-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action="pay-ready"]');
    if (!btn || btn.disabled) return;
    await payRestaurantReadyOrder(btn);
  });

}

async function setupOpticalUi() {
  let session;
  try {
    session = await api.auth.getSession();
  } catch {
    return;
  }
  const user = session?.user || {};
  if (resolvePosMode(user) !== 'optical') return;
  isOpticalPos = true;
  document.documentElement.classList.add('pos-mode-optical');
  document.body.classList.add('pos-mode-optical');
  const brand = document.getElementById('company-brand-name') || document.querySelector('.top-brand b');
  const companyName =
    companyProfile?.companyName ||
    companyProfile?.company?.name ||
    companyProfile?.organizationName ||
    '';
  if (brand) brand.textContent = companyName ? `${companyName} · Optical` : 'Optical POS';
  const search = document.getElementById('customer-search-input');
  if (search) search.placeholder = 'Search customer (name, phone, Rx)...';
  const opticalWrap = document.getElementById('pf-optical-wrap');
  if (opticalWrap) opticalWrap.style.display = 'block';
  const nameInp = document.getElementById('pf-name');
  if (nameInp && !nameInp.placeholder) nameInp.placeholder = 'e.g., Ray-Ban Aviator / Daily lenses';
}

function opticalEnabled() {
  return !!isOpticalPos;
}

function renderSelectedCustomerOptical(customer) {
  const card = document.getElementById('cust-optical-card');
  if (!card) return;
  if (!opticalEnabled()) {
    card.classList.add('hidden');
    card.innerHTML = '';
    return;
  }
  const html = window.OpticalProfile ? window.OpticalProfile.detailHtml(customer?.opticalProfile) : '';
  card.innerHTML = html;
  card.classList.toggle('hidden', !html);
}

function applyRestaurantBranding(user) {
  document.documentElement.classList.add('pos-mode-restaurant');
  document.body.classList.add('pos-mode-restaurant');
  const brand = document.getElementById('company-brand-name') || document.querySelector('.top-brand b');
  const companyName =
    companyProfile?.companyName ||
    companyProfile?.company?.name ||
    companyProfile?.organizationName ||
    '';
  if (brand) brand.textContent = companyName ? `${companyName} · Restaurant` : 'Restaurant POS';
  document.getElementById('restaurant-mode-badge')?.classList.remove('hidden');
  document.getElementById('restaurant-order-panel')?.classList.remove('hidden');

  const sellTab = document.querySelector('.tab-btn[data-tab="sell"] span');
  if (sellTab) sellTab.textContent = 'New order';

  // Product → Item wording in restaurant POS
  const productsTab = document.querySelector('.tab-btn[data-tab="products"] span');
  if (productsTab) productsTab.textContent = 'Items';
  const productsHeading = document.querySelector('#tab-products h2');
  if (productsHeading) {
    const countEl = document.getElementById('prod-total-count');
    productsHeading.textContent = 'Items ';
    if (countEl) productsHeading.appendChild(countEl);
  }
  const prodAdd = document.getElementById('prod-add');
  if (prodAdd) prodAdd.textContent = '+ Add Item';
  const prodFormTitle = document.getElementById('prod-form-title');
  if (prodFormTitle) prodFormTitle.textContent = 'Add Item';
  const saveProdBtn = document.querySelector('#prod-form button[type="submit"]');
  if (saveProdBtn) saveProdBtn.textContent = 'Save Item';
  document.querySelectorAll('#tab-stock label').forEach((el) => {
    if (/Select Product/i.test(el.textContent || '')) el.textContent = 'Select Item *';
  });
  const stockPickerLabel = document.getElementById('stock-product-picker-label');
  if (stockPickerLabel && /product/i.test(stockPickerLabel.textContent || '')) {
    stockPickerLabel.textContent = 'Choose item…';
  }
  const stockPickerTitle = document.querySelector('#modal-stock-product-picker h3');
  if (stockPickerTitle) stockPickerTitle.textContent = 'Select item';
  const syncMsg = document.getElementById('sync-overlay-msg');
  if (syncMsg) syncMsg.textContent = 'Pulling latest categories, items and customers from the cloud.';
  document.querySelectorAll('#pf-name').forEach((inp) => {
    if (inp.placeholder) inp.placeholder = 'e.g., Chicken Karhai';
  });
  document.querySelectorAll('label.pf-label').forEach((el) => {
    const t = el.textContent || '';
    if (/^Product Name/i.test(t)) el.textContent = 'Item Name *';
    else if (/^Product QR/i.test(t)) el.textContent = 'Item QR';
    else if (/^Product Type/i.test(t)) el.textContent = 'Item Kind';
    else if (/^Product Images/i.test(t)) el.textContent = 'Item Images';
  });

  const tableInp = document.getElementById('restaurant-table');
  if (tableInp && !tableInp.value) tableInp.value = '1';
}

function newRestaurantClientRequestId() {
  return `pos-d-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function sendCartToKitchen() {
  if (!isRestaurantPos) return;
  if (!cart.length) {
    showToast('Add at least one item to the cart', 'error');
    return;
  }

  const btn = document.getElementById('btn-send-kitchen');
  const prevLabel = btn?.textContent || 'Send to Kitchen';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Sending to kitchen…';
  }

  try {
    const lines = cart.map((item) => ({
      productId: item.productId || null,
      productName: item.productName,
      sku: item.sku || '',
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      notes: item.lineNotes || '',
    }));

    const res = await api.pos.restaurantCreateOrder({
      tableLabel: document.getElementById('restaurant-table')?.value?.trim() || '',
      orderType: document.getElementById('restaurant-order-type')?.value || 'dine_in',
      notes: document.getElementById('restaurant-notes')?.value?.trim() || '',
      locationId: currentLocationId() || undefined,
      shiftId: activeShift?.id || undefined,
      terminalId: activeShift?.terminalId || undefined,
      clientRequestId: newRestaurantClientRequestId(),
      lines,
    });

    if (!res?.success) {
      throw new Error(res?.message || 'Could not send order to kitchen');
    }

    const ticket = res.data?.ticketNumber ?? res.data?.ticket ?? '—';
    const tableLabel = document.getElementById('restaurant-table')?.value?.trim() || '';
    const orderType = document.getElementById('restaurant-order-type')?.value || 'dine_in';
    const notes = document.getElementById('restaurant-notes')?.value?.trim() || '';
    const orderLines = lines.map((l) => ({ ...l }));

    // Restaurant token flow (optional — Settings → Restaurant token)
    const tokenLabel = await allocateAndPrintRestaurantTokens({
      ticketNumber: ticket,
      tableLabel,
      orderType,
      notes,
      lines: orderLines,
    });

    showToast(
      tokenLabel
        ? `Sent to kitchen · Token ${tokenLabel} · Ticket #${ticket}`
        : `Sent to kitchen · Ticket #${ticket}`,
      'success'
    );
    cart.length = 0;
    renderCartList();
    if (typeof renderProducts === 'function') renderProducts();
    const notesEl = document.getElementById('restaurant-notes');
    if (notesEl) notesEl.value = '';
  } catch (err) {
    showToast(err.message || 'Could not send order to kitchen', 'error');
  } finally {
    if (btn) {
      btn.textContent = prevLabel;
      btn.disabled = cart.length === 0;
    }
  }
}

function renderRestaurantReadyOrders(orders) {
  const root = document.getElementById('ready-orders-list');
  if (!root) return;

  let list = orders || [];
  if (restaurantReadyFilters.tableLabel) {
    const q = restaurantReadyFilters.tableLabel.toLowerCase();
    list = list.filter((o) => String(o.tableLabel || '').toLowerCase().includes(q));
  }
  if (restaurantReadyFilters.orderType) {
    list = list.filter((o) => o.orderType === restaurantReadyFilters.orderType);
  }
  if (restaurantReadyFilters.ticketNumber) {
    list = list.filter((o) =>
      String(o.ticketNumber || '').includes(restaurantReadyFilters.ticketNumber)
    );
  }

  if (!list.length) {
    root.innerHTML =
      '<div style="padding:32px;text-align:center;color:var(--muted);">No orders ready for payment.</div>';
    return;
  }

  root.innerHTML = list
    .map((o) => {
      restaurantOrderVersions.set(o.id, o.version);
      const t = o.timing || {};
      const waiter = restaurantWaiterName(o);
      const served = o.servedAt ? ' · Served' : '';
      return `
    <div class="ready-order-card" data-id="${o.id}" data-version="${o.version || ''}">
      <div class="ticket-head">
        <div>
          <b>Ticket #${o.ticketNumber || '—'} · ${o.tableLabel ? `Table ${o.tableLabel}` : restaurantOrderTypeLabel(o.orderType)}</b>
          <div style="font-size:12px;color:var(--muted);">
            Ready ${restaurantFmtTime(o.readyAt)}
            ${waiter ? ` · ${waiter}` : ''}${served}
            ${t.totalMinutes != null ? ` · ${t.totalMinutes} min total` : ''}
          </div>
        </div>
        <span class="badge-ready">${o.servedAt ? 'SERVED' : 'READY'}</span>
      </div>
      <div class="lines">${(o.lines || [])
        .map((l) => `<div>${l.quantity}× ${l.productName} — ${restaurantMoney(l.lineTotal)}</div>`)
        .join('')}</div>
      <div><strong>Total: ${restaurantMoney(o.grandTotal)}</strong></div>
      <div class="pay-row">
        <label style="font-size:12px;font-weight:600;">Cash received</label>
        <input type="number" min="0" step="0.01" ${isAskCashReceived() ? 'value="" placeholder="Customer paid"' : `value="${Number(o.grandTotal || 0).toFixed(2)}"`} data-cash="${o.id}" />
        <button type="button" class="btn-pay-ready" data-action="pay-ready" data-id="${o.id}">Take payment</button>
      </div>
    </div>`;
    })
    .join('');
}

async function refreshRestaurantReadyOrders() {
  const query = {};
  if (restaurantReadyFilters.tableLabel) query.tableLabel = restaurantReadyFilters.tableLabel;
  if (restaurantReadyFilters.orderType) query.orderType = restaurantReadyFilters.orderType;
  const res = await api.pos.restaurantReadyQueue(query);
  if (res?.success) renderRestaurantReadyOrders(res.data || []);
}

async function payRestaurantReadyOrder(btn) {
  const orderId = btn.dataset.id;
  const card = btn.closest('.ready-order-card');
  const cashInp = card?.querySelector(`input[data-cash="${orderId}"]`);
  const paid = parseFloat(cashInp?.value || '0') || 0;

  const readyRes = await api.pos.restaurantReadyQueue();
  const order = (readyRes?.data || []).find((o) => o.id === orderId);
  if (!order) {
    showToast('Order no longer ready', 'error');
    return;
  }
  if (paid < Number(order.grandTotal || 0)) {
    showToast(`Need at least ${restaurantMoney(order.grandTotal)}`, 'error');
    return;
  }
  if (!activeShift?.terminalId) {
    showToast('Open shift first', 'error');
    return;
  }

  btn.disabled = true;
  try {
    const saleId = 'POS-R-' + order.id;
    const payload = {
      id: saleId,
      terminalId: activeShift.terminalId,
      shiftId: activeShift.id,
      locationId: activeShift.locationId || currentLocationId() || undefined,
      invoiceNumber: '', // serial from Settings → Invoice / receipt serial
      customerName: order.tableLabel ? `Table ${order.tableLabel}` : 'Restaurant guest',
      restaurantOrderId: order.id,
      items: (order.lines || []).map((l) => ({
        productId: l.productId,
        productName: l.productName,
        sku: l.sku || '',
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discount: 0,
        taxRate: 0,
      })),
      payments: [{ paymentMethod: 'Cash', amount: paid, reference: '' }],
      discountTotal: 0,
      taxTotal: Number(order.taxTotal || 0),
      notes: `Restaurant ticket #${order.ticketNumber || ''}`,
    };

    const localRes = await api.pos.completeSale(payload);
    if (!localRes?.success) {
      showToast(localRes?.message || 'Could not confirm sale online', 'error');
      return;
    }

    const markRes = await api.pos.restaurantMarkPaid({
      orderId,
      posSaleId: saleId,
      expectedVersion: restaurantOrderVersions.get(orderId) ?? order.version,
      paymentIdempotencyKey: saleId,
    });
    if (!markRes?.success) {
      console.warn('Sale confirmed but order update failed:', markRes?.message);
    }

    const saleData = localRes.data || payload;
    const grandTotal = Number(order.grandTotal || 0);
    const subtotal = (order.lines || []).reduce(
      (sum, l) => sum + Number(l.lineTotal || (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0)),
      0
    );

    openSaleReceipt(saleData, {
      subtotal,
      grandTotal,
      taxTotal: Number(order.taxTotal || 0),
      discountTotal: 0,
      paidAmount: paid,
      changeAmount: Math.max(0, paid - grandTotal),
      payments: payload.payments,
      notes: `Restaurant ticket #${order.ticketNumber || ''}${order.tableLabel ? ` · Table ${order.tableLabel}` : ''}`.trim(),
      receiptTitle: 'RESTAURANT RECEIPT',
    });

    showToast('Payment confirmed. Receipt ready.', 'success');
    await refreshRestaurantReadyOrders();
    updateOfflineCount();
  } finally {
    btn.disabled = false;
  }
}

function applyCompanyTaxUi() {
  const enabled = Boolean(taxContext?.enabled);
  const taxRow = document.getElementById('tax-summary-row');
  if (taxRow && !enabled) taxRow.style.display = 'none';

  const taxFields = document.getElementById('pf-tax-fields');
  if (taxFields) taxFields.style.display = enabled ? 'contents' : 'none';

  const banner = document.getElementById('tax-status-banner');
  if (banner) {
    if (enabled) {
      const rate = resolveTaxRate(taxContext?.defaultRate);
      banner.style.display = 'block';
      banner.textContent = `Company tax ON · ${taxContext.regime || 'Tax'} · default ${rate}% (${taxContext.pricingModel || 'exclusive'})`;
    } else {
      banner.style.display = 'none';
    }
  }
}

async function refreshCompanyTaxContext() {
  try {
    const res = typeof api.tax.refreshContext === 'function'
      ? await api.tax.refreshContext()
      : await api.tax.getContext();
    if (res?.success && res.data) {
      taxContext = res.data;
      applyCompanyTaxUi();
      calculateTotals();
    }
  } catch (err) {
    console.warn('[tax] refresh failed', err);
  }
}

function applyNavPermissions(user) {
  const perms = window.PosPagePerms;
  if (!perms || !user) return;
  tabButtons.forEach((btn) => {
    const tab = btn.getAttribute('data-tab');
    btn.classList.toggle('perm-hidden', !perms.canViewTab(tab, user));
  });
  const pillGate = [
    ['open-estimates', 'pos-estimates'],
    ['open-sales-orders', 'pos-sales-orders'],
    ['open-delivery-notes', 'pos-delivery-notes'],
  ];
  for (const [id, page] of pillGate) {
    document.getElementById(id)?.classList.toggle('perm-hidden', !perms.canViewPage(page, user));
  }
  // If the active tab just became hidden, land on the first allowed tab.
  const active = document.querySelector('.tab-btn.active[data-tab]');
  if (active && active.classList.contains('perm-hidden')) {
    document
      .querySelector('.tab-btn[data-tab]:not(.perm-hidden):not(.hidden)')
      ?.click();
  }
}

function setupTabs() {
  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-tab');
      if (!targetTab) return;
      if (
        window.__posUser &&
        !window.PosPagePerms?.canViewTab(targetTab, window.__posUser)
      ) {
        showToast('You do not have permission for this page', 'error');
        return;
      }

      tabButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      viewPanels.forEach(panel => {
        panel.classList.remove('active');
        if (panel.id === `tab-${targetTab}`) {
          panel.classList.add('active');
        }
      });

      // Embedded order-document pages: lazy-load the frame once, then refresh
      // its register list whenever the tab is re-opened.
      const docFrame = document.querySelector(`#tab-${targetTab} iframe.doc-frame`);
      if (docFrame) {
        if (docFrame.dataset.src) {
          docFrame.src = docFrame.dataset.src;
          delete docFrame.dataset.src;
        } else {
          docFrame.contentWindow?.__estListRefresh?.();
        }
      }

      if (targetTab === 'reports') { try { loadReportsTab(); } catch (e) { console.warn('loadReportsTab not defined', e); } }
      if (targetTab === 'sales') { try { loadSalesRegister(); } catch (e) { console.warn('loadSalesRegister not defined', e); } }
      if (targetTab === 'price-list') { try { window.PosPriceList?.load?.(); } catch (e) { console.warn('PosPriceList load', e); } }
      if (targetTab === 'held') { try { loadHeldSales(); } catch (e) { console.warn('loadHeldSales not defined', e); } }
      if (targetTab === 'categories') { try { loadLocalCatalog(); } catch (e) { console.warn('loadLocalCatalog not defined', e); } }
      if (targetTab === 'units') catalogUnitsView.load(true);
      if (targetTab === 'products') {
        loadLocalProducts().catch(error => console.warn('Could not load item catalog', error));
        api.pos.syncMasterData({ push: false }).then(result => {
          if (result?.success && result.changes?.products) return afterProductChange();
        }).catch(error => console.warn('Could not refresh item catalog', error));
      }
      if (targetTab === 'company') { try { void loadCompanyTab(); } catch (e) { console.warn('loadCompanyTab', e); } }
      if (targetTab === 'settings') {
        try { setupSettingsNav(); } catch (e) { console.warn('setupSettingsNav', e); }
        try { showSettingsSection('printing'); } catch (e) { console.warn('showSettingsSection', e); }
        try { fillReceiptSettingsForm(); } catch (e) { console.warn('fillReceiptSettingsForm not defined', e); }
        try { fillPrintModeSettingsForm(); } catch (e) { console.warn('fillPrintModeSettingsForm not defined', e); }
        try { fillStockSettingsForm(); } catch (e) { console.warn('fillStockSettingsForm not defined', e); }
        try { fillAutoSyncSettingsForm(); } catch (e) { console.warn('fillAutoSyncSettingsForm not defined', e); }
        try { window.PosWhatsApp?.fillSettingsForm?.(); } catch (e) { console.warn('fillWhatsAppSettingsForm', e); }
        try { fillSalesLayoutSettingsForm(); } catch (e) { console.warn('fillSalesLayoutSettingsForm not defined', e); }
        // Keep the chosen desktop layout until the operator explicitly syncs it.
        try { void loadInvoiceSerialSettings(); } catch (e) { console.warn('loadInvoiceSerialSettings not defined', e); }
        try {
          if (isRestaurantPos) void loadRestaurantTokenSettings();
          else hideRestaurantTokenSettings();
        } catch (e) { console.warn('loadRestaurantTokenSettings not defined', e); }
        try { void updateOfflineCount(); } catch (e) { console.warn('updateOfflineCount', e); }
      }
      if (targetTab === 'accounts') {
        try {
          if (typeof window.PosAccounts?.refresh === 'function') {
            void window.PosAccounts.refresh();
          } else {
            console.warn('[accounts] PosAccounts not loaded — check pos-accounts.js');
          }
        } catch (e) { console.warn('PosAccounts.refresh', e); }
      }
      if (targetTab === 'suppliers') {
        try {
          if (typeof window.PosSuppliers?.load === 'function') {
            void window.PosSuppliers.load();
          }
        } catch (e) { console.warn('PosSuppliers.load', e); }
      }
      if (targetTab === 'stock') { try { loadStockPanel(); } catch (e) { console.warn('loadStockPanel not defined', e); } }
      if (targetTab === 'expiry') { try { loadExpiryPanel(); } catch (e) { console.warn('loadExpiryPanel not defined', e); } }
      if (targetTab === 'returns') { try { loadReturnHistory(); } catch (e) { console.warn('loadReturnHistory not defined', e); } }
      if (targetTab === 'ready-orders') { try { refreshRestaurantReadyOrders(); } catch (e) { console.warn('refreshRestaurantReadyOrders not defined', e); } }
      if (targetTab === 'sell') {
        setTimeout(() => productSearchInp?.focus(), 50);
      }
    });
  });
}

function appendCloudSyncLog(line, tone = 'info') {
  const log = document.getElementById('cloud-sync-log');
  if (!log) return;
  if (log.querySelector('.settings-muted') && log.children.length === 1) log.innerHTML = '';
  const row = document.createElement('div');
  row.style.marginBottom = '4px';
  row.style.color = tone === 'error' ? '#b91c1c' : tone === 'success' ? '#047857' : '#334155';
  row.textContent = `${new Date().toLocaleTimeString()} · ${line}`;
  log.prepend(row);
}

function setCloudSyncMsg(text) {
  const el = document.getElementById('cloud-sync-status-msg');
  if (el) el.textContent = text || '';
}

function formatSyncTs(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return '—';
  }
}

// Offline sync helper — updates Settings → Cloud Synchronization KPIs
async function updateOfflineCount() {
  try {
    const res = await api.pos.getSyncStatus();
    const data = res?.data || {};
    const pending =
      Number(data.totalPendingAll || 0) ||
      Number(data.pendingReturns || 0) +
        Number(data.pendingShifts || 0) +
        Number(data.catalogPending || 0) +
        Number(data.accountsPending || 0);
    const failed = Number(data.failedCount || data.catalogFailed || 0);
    const pendingEl = document.getElementById('cloud-sync-pending');
    const failedEl = document.getElementById('cloud-sync-failed');
    const connEl = document.getElementById('cloud-sync-connection');
    const lastPushEl = document.getElementById('cloud-sync-last-push');
    const lastGetEl = document.getElementById('cloud-sync-last-get');
    if (pendingEl) pendingEl.textContent = String(pending);
    if (failedEl) failedEl.textContent = String(failed);
    if (lastPushEl) lastPushEl.textContent = formatSyncTs(data.lastPushAt || localStorage.getItem('pos_last_push_at'));
    if (lastGetEl) lastGetEl.textContent = formatSyncTs(data.lastGetAt || localStorage.getItem('pos_last_get_at'));
    if (connEl) {
      connEl.textContent = data.online === false ? 'Offline' : 'Online / ready';
      connEl.style.color = data.online === false ? '#b91c1c' : '#047857';
    }
  } catch (err) {
    console.warn('[sync] getSyncStatus error:', err);
    const connEl = document.getElementById('cloud-sync-connection');
    if (connEl) {
      connEl.textContent = 'Unknown';
      connEl.style.color = '#b45309';
    }
  }
}

function startCloudButtonLoading(id, label) {
  const button = document.getElementById(id);
  if (!button) return () => {};
  const original = button.textContent;
  const spinner = document.createElement('span');
  spinner.className = 'spinner-sm';
  spinner.setAttribute('aria-hidden', 'true');
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.replaceChildren(spinner, ' ' + label);
  return () => {
    button.textContent = original;
    button.removeAttribute('aria-busy');
    button.disabled = false;
  };
}

async function runPushToCloud({ retryFailed = false, quiet = false } = {}) {
  if (cloudSyncBusy) {
    if (!quiet) showToast('Sync already running', 'info');
    return false;
  }
  cloudSyncBusy = true;
  const finishLoading = retryFailed
    ? startCloudButtonLoading('btn-retry-failed-sync', 'Retrying…')
    : startCloudButtonLoading('btn-push-to-cloud', 'Pushing…');
  setCloudSyncMsg(retryFailed ? 'Retrying failed uploads…' : (quiet ? 'Auto pushing local records to cloud…' : 'Pushing local records to cloud…'));
  appendCloudSyncLog(retryFailed ? 'Retry failed started' : (quiet ? 'Auto Push to Cloud started' : 'Push to Cloud started'));

  try {
    setCloudSyncMsg('Uploading returns, catalog and accounts…');
    const upload = async (name, send) => {
      try {
        return await send();
      } catch (error) {
        appendCloudSyncLog(`${name}: ${error.message || 'failed'}`, 'error');
        return { success: false, message: error.message };
      }
    };
    const [returnsPush, catalogPush, accountsPush] = await Promise.all([
      upload('Returns', () => api.pos.syncOfflineReturns()),
      upload('Catalog', () => api.pos.pushMasterData()),
      upload('Accounts', () => api.pos.pushAccountsQueue({ retryFailed })),
    ]);
    const offline = [returnsPush, catalogPush, accountsPush].find(r => r?.offline || r?.code === 'OFFLINE');
    if (offline) {
      const offlineMsg = offline.message || 'Cannot reach the API server.';
      if (!quiet) showToast('Check your connection and try again.', 'error');
      setCloudSyncMsg(offlineMsg);
      appendCloudSyncLog(offlineMsg, 'error');
      return false;
    }

    const returnResults = Array.isArray(returnsPush?.data?.returns?.data) ? returnsPush.data.returns.data : [];
    const retOk = returnResults.filter((r) => r.status === 'success' || r.status === 'skipped').length;
    const retFailList = returnResults.filter((r) => r.status === 'failed');
    const retFail = retFailList.length || Number(returnsPush?.success === false);
    const catSummary = catalogPush?.summary || catalogPush?.data?.summary || {};
    const catPushed = Number(catSummary.productsCreated || 0)
      + Number(catSummary.productsUpdated || 0)
      + Number(catSummary.categoriesCreated || 0)
      + Number(catSummary.categoriesUpdated || 0)
      + Number(catSummary.subcategoriesCreated || 0)
      + Number(catSummary.subcategoriesUpdated || 0)
      || Number(catalogPush?.data?.pushed || 0);
    const stockPushed = Number(catalogPush?.summary?.stockMovements || catalogPush?.stockPush?.pushed || 0);
    const stockFailed = Number(catalogPush?.summary?.failed || 0) && catalogPush?.code === 'STOCK_PUSH_FAILED'
      ? Number(catalogPush?.summary?.failed || 0)
      : Number(catalogPush?.stockPush?.failed || 0);
    const accPushed = Number(accountsPush?.pushed || accountsPush?.data?.pushed || 0);
    const accFailed = Number(accountsPush?.failed || accountsPush?.data?.failed || (accountsPush?.success === false ? 1 : 0));

    if (catalogPush && catalogPush.success === false) {
      const failMsg = catalogPush.message || 'Catalog / stock push failed';
      if (!quiet) showToast(catalogPush.code === 'PHOTO_PUSH_FAILED' ? 'Photo upload failed. Check the sync log.' : 'Upload incomplete. Please try again.', 'error');
      setCloudSyncMsg(failMsg);
      appendCloudSyncLog(failMsg, 'error');
      return false;
    }

    const failed = retFail + accFailed + Math.max(stockFailed, Number(catSummary.failed || 0));
    const summary = `Push done · returns ${retOk}/${returnResults.length}, catalog ${catPushed}, photos ${catSummary.photos || 0}, stock ${stockPushed}, accounts ${accPushed}${failed ? ` · failed ${failed}` : ''}`;
    localStorage.setItem('pos_last_push_at', new Date().toISOString());
    if (!quiet || failed) showToast(failed ? 'Upload incomplete. Please try again.' : 'Data uploaded successfully.', failed ? 'error' : 'success');
    setCloudSyncMsg(summary);
    appendCloudSyncLog(summary, failed ? 'error' : 'success');
    for (const result of [returnsPush, accountsPush]) {
      if (result?.success === false && result.message) appendCloudSyncLog(result.message, 'error');
    }
    try { await refreshLocalSuppliers(); } catch (_) { /* ignore */ }
    if (typeof window.PosSuppliers?.load === 'function'
        && document.getElementById('tab-suppliers')?.classList.contains('active')) {
      try { await window.PosSuppliers.load(); } catch (_) { /* ignore */ }
    }
    return !failed;
  } catch (err) {
    if (!quiet) showToast('Upload failed. Please try again.', 'error');
    setCloudSyncMsg(err.message || 'Push failed');
    appendCloudSyncLog(err.message || 'Push failed', 'error');
    return false;
  } finally {
    cloudSyncBusy = false;
    finishLoading();
    await updateOfflineCount();
  }
}

async function runGetFromCloud() {
  if (cloudSyncBusy) {
    showToast('Sync already running', 'info');
    return;
  }
  cloudSyncBusy = true;
  const finishLoading = startCloudButtonLoading('btn-get-from-cloud', 'Getting…');
  setCloudSyncMsg('Downloading cloud records…');
  appendCloudSyncLog('Get from Cloud started');

  try {
    setCloudSyncMsg('Downloading catalog and accounts…');
    const [catalog, accountsGet] = await Promise.all([
      api.pos.syncMasterData({ refresh: true, skipReload: true, push: false })
        .catch(error => ({ success: false, message: error.message })),
      api.pos.pullAccountsFromCloud()
        .catch(error => ({ success: false, message: error.message })),
    ]);
    if (accountsGet?.success === false) {
      appendCloudSyncLog(`Accounts get: ${accountsGet.message || 'failed'}`, 'error');
    }

    if (catalog?.offline || catalog?.code === 'OFFLINE') {
      const offlineMsg = catalog?.message || 'Cannot reach the API server. Get skipped.';
      showToast('Check your connection and try again.', 'error');
      setCloudSyncMsg(offlineMsg);
      appendCloudSyncLog(offlineMsg, 'error');
      return;
    }

    if (catalog?.success) {
      const n = catalog.changes?.products || 0;
      const c = (catalog.changes?.categories || 0) + (catalog.changes?.subcategories || 0);

      const accN = Number(accountsGet?.imported || 0);
      const summary = `Received ${c} category and ${n} product changes${accN ? `, ${accN} accounts refs` : ''}`;
      localStorage.setItem('pos_last_get_at', new Date().toISOString());
      const partial = accountsGet?.success === false;
      const message = partial ? summary + ' · accounts incomplete' : summary;
      showToast(partial ? 'Download incomplete. Please try again.' : 'Data downloaded successfully.', partial ? 'error' : 'success');
      setCloudSyncMsg(message);
      appendCloudSyncLog(message, partial ? 'error' : 'success');
      await applySyncedCatalog(catalog);
      try { await refreshLocalSuppliers(); } catch (_) { /* ignore */ }
      try { await refreshCompanyTaxContext(); } catch (_) { /* ignore */ }
      if (typeof window.PosAccounts?.refresh === 'function'
          && document.getElementById('tab-accounts')?.classList.contains('active')) {
        try { await window.PosAccounts.refresh(); } catch (_) { /* ignore */ }
      }
      if (typeof window.PosSuppliers?.load === 'function'
          && document.getElementById('tab-suppliers')?.classList.contains('active')) {
        try { await window.PosSuppliers.load(); } catch (_) { /* ignore */ }
      }
      return;
    }
    setCloudSyncMsg(catalog?.message || 'Get incomplete');
    showToast('Download incomplete. Please try again.', 'error');
    appendCloudSyncLog(catalog?.message || 'Get incomplete', 'error');
  } catch (err) {
    showToast('Download failed. Please try again.', 'error');
    setCloudSyncMsg(err.message || 'Get failed');
    appendCloudSyncLog(err.message || 'Get failed', 'error');
  } finally {
    cloudSyncBusy = false;
    finishLoading();
    await updateOfflineCount();
  }
}

function fillAutoSyncSettingsForm() {
  const toggle = document.getElementById('settings-enable-auto-sync');
  if (toggle) toggle.checked = posSettings.enableAutoSync === true;
  const status = document.getElementById('auto-sync-status');
  if (!status) return;
  if (posSettings.enableAutoSync === true) {
    const next = autoPushNextAt ? new Date(autoPushNextAt).toLocaleTimeString() : '1 hour';
    status.textContent = `Auto sync ON · next upload and download around ${next}`;
  } else {
    status.textContent = 'Auto sync OFF';
  }
}

function stopAutoPushScheduler() {
  if (autoPushTimer) {
    clearInterval(autoPushTimer);
    autoPushTimer = null;
  }
  autoPushNextAt = 0;
  window.__autoPushNextAt = 0;
  window.__autoPushIntervalMs = null;
}

function startAutoPushScheduler() {
  stopAutoPushScheduler();
  if (posSettings.enableAutoSync !== true) {
    fillAutoSyncSettingsForm();
    return;
  }
  autoPushNextAt = Date.now() + AUTO_PUSH_INTERVAL_MS;
  autoPushTimer = setInterval(() => {
    autoPushNextAt = Date.now() + AUTO_PUSH_INTERVAL_MS;
    fillAutoSyncSettingsForm();
    void runAutoPushToCloud();
  }, AUTO_PUSH_INTERVAL_MS);
  window.__autoPushIntervalMs = AUTO_PUSH_INTERVAL_MS;
  window.__autoPushNextAt = autoPushNextAt;
  fillAutoSyncSettingsForm();
  appendCloudSyncLog('Auto sync ON');
}

async function runAutoPushToCloud() {
  if (posSettings.enableAutoSync !== true) return;
  if (cloudSyncBusy) {
    appendCloudSyncLog('Auto push skipped · sync already running');
    return;
  }
  if (!await runPushToCloud({ quiet: true }) || cloudSyncBusy) return;
  cloudSyncBusy = true;
  try {
    const result = await api.pos.syncMasterData({
      refresh: true, skipReload: true, push: false,
    });
    if (!result.success) throw new Error(result.message || 'Catalog download failed');
    if (Object.values(result.changes || {}).some(Boolean)) await applySyncedCatalog(result);
    appendCloudSyncLog(`Auto sync received ${result.changes?.products || 0} product changes`);
  } catch (err) {
    appendCloudSyncLog(err.message, 'error');
  } finally {
    cloudSyncBusy = false;
  }
}

function saveAutoSyncSettings() {
  const toggle = document.getElementById('settings-enable-auto-sync');
  posSettings.enableAutoSync = !!toggle?.checked;
  localStorage.setItem('pos_settings', JSON.stringify(posSettings));
  pushCompanySettings({ enableAutoSync: posSettings.enableAutoSync });
  startAutoPushScheduler();
  showToast(posSettings.enableAutoSync ? 'Auto sync ON' : 'Auto sync OFF', 'success');
}

window.runPushToCloud = runPushToCloud;

(function wireCloudSyncSettings() {
  document.getElementById('btn-push-to-cloud')?.addEventListener('click', () => {
    void runPushToCloud();
  });
  document.getElementById('btn-get-from-cloud')?.addEventListener('click', () => {
    void runGetFromCloud();
  });
  document.getElementById('btn-retry-failed-sync')?.addEventListener('click', () => {
    void runPushToCloud({ retryFailed: true });
  });
  document.getElementById('btn-save-auto-sync')?.addEventListener('click', saveAutoSyncSettings);
  document.getElementById('settings-enable-auto-sync')?.addEventListener('change', saveAutoSyncSettings);
})();


function categoryIdOf(cat) {
  return String(cat?.id || cat?._id || '');
}

function categoryChildren(cat) {
  return (cat?.children || cat?.subCategories || []).filter(c => !!categoryIdOf(c));
}

function rootCategories(tree) {
  if (!tree || !tree.length) return [];
  const hasNested = tree.some(c => categoryChildren(c).length > 0);
  if (hasNested) return tree.filter(c => !!categoryIdOf(c));
  return tree.filter(c => !c.parentId && !!categoryIdOf(c));
}

function unwrapCategoryTree(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.tree)) return res.tree;
  if (Array.isArray(res?.data?.data)) return res.data.data;
  return [];
}

function readStashedCatalog() {
  try {
    const raw = sessionStorage.getItem('pos_synced_catalog');
    if (!raw) return null;
    sessionStorage.removeItem('pos_synced_catalog');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function applySyncedCatalog(catalog) {
  let tree = unwrapCategoryTree(catalog);
  if (!tree.length) {
    const res = await api.pos.getCategories('tree=true');
    tree = unwrapCategoryTree(res);
  }
  categories = tree;
  try {
    sessionStorage.setItem('pos_synced_catalog', JSON.stringify(tree));
  } catch { /* ignore quota */ }
  activeParent = null;
  subcategories = [];
  selectedCategoryId = 'All';
  products = [];
  if (productSearchInp) productSearchInp.value = '';
  renderCategoryLayout();
}

async function loadCategories() {
  // Load from local SQLite first
  let res = await api.catalog.list();
  let tree = Array.isArray(res?.data) ? res.data : [];

  // If local is empty, show a message — user should use Sync button to load from cloud
  if (!tree.length) {
    console.warn('[POS] Local catalog empty — use Sync button to load from cloud');
    // Leave tree empty; the empty state will be rendered below
  }


  // Never blank the grid on a transient failure — keep whatever categories we
  // already have rendered (stash/local replica) instead of showing an empty page.
  if (tree.length || !categories.length) {
    categories = tree;
  }
  renderCategoryLayout();
}

function renderCategoryLayout() {
  if (!categoriesTabsBar || !mainCategoriesGrid || !productsGrid) return;
  categoriesTabsBar.innerHTML = '';

  if (activeParent) {
    const crumbsContainer = document.createElement('div');
    crumbsContainer.className = 'crumbs-container';
    crumbsContainer.style.display = 'flex';
    crumbsContainer.style.alignItems = 'center';
    crumbsContainer.style.gap = '6px';
    crumbsContainer.style.marginBottom = '8px';
    crumbsContainer.style.flexWrap = 'wrap';

    const rootCrumb = document.createElement('span');
    rootCrumb.className = 'category-crumb';
    rootCrumb.innerHTML = '<span style="color: var(--brand); font-weight: bold; cursor: pointer;">Categories</span>';
    rootCrumb.addEventListener('click', goToCategories);
    crumbsContainer.appendChild(rootCrumb);

    const separator = document.createElement('span');
    separator.textContent = '>';
    separator.style.color = '#cbd5e1';
    crumbsContainer.appendChild(separator);

    const parentCrumb = document.createElement('span');
    parentCrumb.className = 'category-crumb active';
    parentCrumb.textContent = activeParent.name;
    crumbsContainer.appendChild(parentCrumb);

    const selectedSub = subcategories.find(c => categoryIdOf(c) === selectedCategoryId);
    if (selectedSub) {
      const sep2 = document.createElement('span');
      sep2.textContent = '>';
      sep2.style.color = '#cbd5e1';
      crumbsContainer.appendChild(sep2);

      const subCrumb = document.createElement('span');
      subCrumb.className = 'category-crumb active';
      subCrumb.textContent = selectedSub.name;
      crumbsContainer.appendChild(subCrumb);
    }

    categoriesTabsBar.appendChild(crumbsContainer);

    const pills = [{ id: categoryIdOf(activeParent), name: 'All' }, ...subcategories];
    const tabsRow = document.createElement('div');
    tabsRow.className = 'subcategories-tabs-row';
    tabsRow.style.display = 'flex';
    tabsRow.style.gap = '8px';
    tabsRow.style.overflowX = 'auto';
    tabsRow.style.paddingBottom = '8px';
    tabsRow.style.width = '100%';

    pills.forEach((cat) => {
      const catId = categoryIdOf(cat);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `category-tab-btn ${selectedCategoryId === catId ? 'selected' : ''}`;
      const img = categoryImageOf(cat);
      const imgSrc = String(img).replace(/"/g, '&quot;');
      btn.innerHTML = img
        ? `<img class="cat-tab-thumb" src="${imgSrc}" alt="" referrerpolicy="no-referrer" onerror="this.remove()" /><span>${escapeHtmlAttr(cat.name || '')}</span>`
        : escapeHtmlAttr(cat.name || '');
      btn.addEventListener('click', () => handleCategorySelect(catId));
      tabsRow.appendChild(btn);
    });
    categoriesTabsBar.appendChild(tabsRow);

    // Hide categories grid, show products grid
    mainCategoriesGrid.style.display = 'none';
    productsGrid.style.display = 'grid';

  } else {
    categoriesTabsBar.innerHTML = `<span class="category-crumb active">All Categories</span>`;

    mainCategoriesGrid.innerHTML = '';
    const mains = rootCategories(categories);

    const allCard = document.createElement('div');
    allCard.className = 'category-card';
    makeSellCardFocusable(allCard);
    allCard.innerHTML = `
      <div class="category-card-img">
        <span style="font-size:32px; color: var(--brand);">🗂️</span>
      </div>
      <span class="category-card-name"><b>All</b></span>
    `;
    allCard.addEventListener('click', () => openAllCategory());
    mainCategoriesGrid.appendChild(allCard);

    mains.forEach(cat => {
      const card = document.createElement('div');
      card.className = 'category-card';
      makeSellCardFocusable(card);
      const img = categoryImageOf(cat);
      const imgSrc = String(img).replace(/"/g, '&quot;');
      card.innerHTML = `
        <div class="category-card-img">
          ${img ? `<img src="${imgSrc}" alt="${escapeHtmlAttr(cat.name || '')}" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.nextElementSibling.style.display='inline';" />` : ''}
          <span style="font-size:32px; color: var(--brand); ${img ? 'display:none;' : ''}">📁</span>
        </div>
        <span class="category-card-name"><b>${escapeHtmlAttr(cat.name || '')}</b></span>
      `;
      card.addEventListener('click', () => openMainCategory(cat));
      mainCategoriesGrid.appendChild(card);
    });

    productsGrid.style.display = 'none';
    mainCategoriesGrid.style.display = 'grid';
  }
}

function categoryImageOf(cat) {
  if (!cat || typeof cat !== 'object') return '';
  return String(cat.mainImage || cat.image || cat.imageUrl || '').trim();
}

function productCategoryIds(p) {
  return [
    p?.categoryId,
    p?.category_id,
    p?.category,
    p?.subcategoryId,
    p?.subcategory_id,
    p?.subCategory,
    p?.subCategoryId,
  ]
    .map((v) => String(v || '').trim())
    .filter((v) => v && v !== 'All');
}

function categoryFilterIds(categoryId) {
  const ids = new Set([String(categoryId)]);
  const root = (categories || []).find((c) => categoryIdOf(c) === String(categoryId));
  if (root) {
    categoryChildren(root).forEach((child) => {
      const id = categoryIdOf(child);
      if (id) ids.add(id);
    });
  }
  return ids;
}

function productMatchesCategory(p, categoryId) {
  if (!categoryId || categoryId === 'All') return true;
  const wanted = categoryFilterIds(categoryId);
  return productCategoryIds(p).some((id) => wanted.has(id));
}

function openAllCategory() {
  activeParent = { id: 'All', name: 'All' };
  subcategories = [];
  selectedCategoryId = 'All';
  if (productSearchInp) productSearchInp.value = '';
  renderCategoryLayout();
  loadCategoryProducts('All');
}

function openMainCategory(cat) {
  const kids = categoryChildren(cat);
  activeParent = cat;
  subcategories = kids;
  selectedCategoryId = categoryIdOf(cat);
  productSearchInp.value = '';
  renderCategoryLayout();
  loadCategoryProducts(selectedCategoryId);
}

function goToCategories() {
  activeParent = null;
  subcategories = [];
  selectedCategoryId = 'All';
  productSearchInp.value = '';
  products = [];
  renderCategoryLayout();
}

function handleCategorySelect(catId) {
  selectedCategoryId = catId;
  renderCategoryLayout();
  loadCategoryProducts(catId);
}

async function loadCategoryProducts(categoryId) {
  const locationId = currentLocationId() || '';

  productsGrid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; color: var(--muted); padding: 48px;"><span class="spinner-sm" style="border-top-color: var(--brand); width: 24px; height: 24px;"></span> Loading products...</div>';

  // Load from local SQLite first
  let res = await api.catalog.listProducts();
  let productList = Array.isArray(res?.data) ? res.data : [];
  if (res?.success && Array.isArray(res.data)) localProducts = res.data;
  if (productSearchInp?.value.trim() || categoryId !== selectedCategoryId) return;

  const localCount = productList.length;
  productList = productList.filter(isSellableProduct);

  // All includes every sellable item, including those saved without a category.
  // A specific category only shows items assigned to it or its subcategories.
  if (categoryId && categoryId !== 'All') {
    productList = productList.filter((p) => productMatchesCategory(p, categoryId));
  }

  if (productList.length) {
    products = productList;
    productPage = 1;
    renderProducts();
  } else if (!localCount) {
    console.warn('[POS] Local products empty — use Sync button to load from cloud');
    productsGrid.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--muted); padding: 24px;">No products found — use Sync to load from cloud</div>`;
  } else {
    products = [];
    productPage = 1;
    renderProducts();
  }
}

const EXPIRY_NEAR_DAYS = 30;

function parseProductExpiryDate(p = {}) {
  if (!(p.hasExpiry || p.isExpiryManaged || p.expiryDate)) return null;
  const raw = p.expiryDate;
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  d.setHours(0, 0, 0, 0);
  return d;
}

function getExpiryStatus(p = {}, nearDays = EXPIRY_NEAR_DAYS) {
  const exp = parseProductExpiryDate(p);
  if (!exp) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const daysLeft = Math.floor((exp.getTime() - today.getTime()) / 86400000);
  if (daysLeft < 0) {
    return { state: 'expired', daysLeft, label: 'Expired', date: exp };
  }
  if (daysLeft <= nearDays) {
    return {
      state: 'near',
      daysLeft,
      label: daysLeft === 0 ? 'Expires today' : `Expires in ${daysLeft}d`,
      date: exp,
    };
  }
  return { state: 'ok', daysLeft, label: `Exp ${formatExpiryDate(exp)}`, date: exp };
}

function formatExpiryDate(d) {
  if (!d) return '—';
  try {
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return String(d);
  }
}

function makeSellCardFocusable(card) {
  card.tabIndex = 0;
  card.dataset.sellCard = '';
  card.setAttribute('role', 'button');
}

function renderProducts() {
  productsGrid.innerHTML = '';
  mainCategoriesGrid.style.display = 'none';
  productsGrid.style.display = 'grid';

  if (products.length === 0) {
    productsGrid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; color: var(--muted); padding: 48px;">
        <span style="font-size: 40px; opacity: 0.5;">📦</span>
        <p style="margin-top: 8px;">No products found</p>
        <button type="button" class="btn-clear-cart" style="display: inline-block; margin-top: 12px; background-color: var(--brand); color: #fff; padding: 6px 12px; border-radius: 6px; border: none; cursor: pointer;" id="btn-back-to-categories-empty">Back to Categories</button>
      </div>
    `;
    document.getElementById('btn-back-to-categories-empty').addEventListener('click', goToCategories);
    return;
  }

  // Go back button inside products view to quickly reset
  const backCard = document.createElement('div');
  backCard.className = 'prod-card';
  backCard.style.justifyContent = 'center';
  backCard.style.alignItems = 'center';
  backCard.innerHTML = `
    <span style="font-size: 28px;">📂</span>
    <b>All Categories</b>
  `;
  backCard.addEventListener('click', goToCategories);
  productsGrid.appendChild(backCard);

  const sellable = products.filter(isSellableProduct);
  const totalPages = Math.max(1, Math.ceil(sellable.length / PRODUCT_PAGE_SIZE));
  if (productPage > totalPages) productPage = totalPages;
  if (productPage < 1) productPage = 1;
  const pageStart = (productPage - 1) * PRODUCT_PAGE_SIZE;
  const pageItems = sellable.slice(pageStart, pageStart + PRODUCT_PAGE_SIZE);

  pageItems.forEach(p => {
    const card = document.createElement('div');
    const expiry = getExpiryStatus(p);
    const menu = isMenuItem(p);
    const maxQty = maxSellable(p);
    const unavailable = !menu && maxQty <= 0 && !(ItemPricing.packaged(p) && maxSellable(ItemPricing.piece(p))>0);
    // MENU_ITEM without recipe stays sellable; server enforces ingredient shortages on KOT
    const menuUnavailable = Boolean(p.posUnavailable === true || p.recipeUnavailable === true);
    makeSellCardFocusable(card);
    card.dataset.sellProduct = '';
    card.className = `prod-card${unavailable || menuUnavailable ? ' unavailable' : ''}${menu ? ' menu-item' : ''}`;
    if (expiry?.state === 'expired') card.classList.add('expiry-expired');
    else if (expiry?.state === 'near') card.classList.add('expiry-near');
    const img = p.mainImage || p.image || '';
    const imgSrc = String(img).replace(/"/g, '&quot;');
    const expiryBadge = (expiry && (expiry.state === 'near' || expiry.state === 'expired'))
      ? `<div class="prod-expiry-badge ${expiry.state}">${expiry.label}</div>`
      : '';
    const stockHtml = menu
      ? (menuUnavailable
        ? `<div class="prod-card-stock" style="color:#ef4444;">Unavailable</div>`
        : `<div class="prod-card-stock" style="color:#64748b;">Made to order</div>`)
      : (p.trackInventory === false
        ? ''
        : `<div class="prod-card-stock" style="color: ${p.currentStock <= 0 ? '#ef4444' : p.currentStock <= 5 ? '#f59e0b' : '#10b981'}">
        Stock: ${p.currentStock || 0}
      </div>`);
    const inCart = cart.find((c) => c.productId === p.id);
    const qtyControls = isRestaurantPos && inCart
      ? `<div class="prod-qty-controls" data-prod-id="${escapeHtmlAttr(p.id)}">
           <button type="button" class="prod-qty-btn" data-qty-delta="-1">−</button>
           <span>${inCart.quantity}</span>
           <button type="button" class="prod-qty-btn" data-qty-delta="1">+</button>
         </div>`
      : `<button type="button" class="prod-add-btn">${isRestaurantPos ? 'Add to Dish' : 'Add'}</button>`;
    card.innerHTML = `
      <div class="prod-card-img">
        ${img ? `<img src="${imgSrc}" alt="${escapeHtmlAttr(p.name || '')}" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.nextElementSibling.style.display='inline';" />` : ''}
        <span style="font-size: 28px; ${img ? 'display: none;' : ''}">${menu ? '🍽' : '📦'}</span>
      </div>
      <b>${escapeHtmlAttr(p.name || '')}</b>
      ${isRestaurantPos || !p.description ? '' : `<span class="prod-card-desc">${escapeHtmlAttr(p.description)}</span>`}
      <div class="prod-card-price">${pkr(p.sellingPrice)}${isRestaurantPos ? ` <small style="font-weight:600;color:#64748b;">/ ${escapeHtmlAttr(p.salesUnitName || p.salesUnit || p.stockUnitName || p.stockUnit || 'Pcs')}</small>` : ''}</div>
      ${ItemPricing.packaged(p)?`<small>${escapeHtmlAttr(p.salesUnitName)} · ${pkr(ItemPricing.piece(p).sellingPrice)} / Pcs</small>`:''}
      ${p.wholesalePrice>0 && p.minWholesaleQty>0?`<small style="color:#047857">Wholesale ${pkr(p.wholesalePrice)} at ${Number(p.minWholesaleQty)}+</small>`:''}
      ${stockHtml}
      ${expiryBadge}
      ${isRestaurantPos ? qtyControls : ''}
    `;
    card.addEventListener('click', (e) => {
      const qtyBtn = e.target.closest('[data-qty-delta]');
      if (qtyBtn) {
        e.stopPropagation();
        const delta = Number(qtyBtn.getAttribute('data-qty-delta')) || 0;
        const line = cart.find((c) => c.productId === p.id);
        if (!line) return;
        const next = normalizeCartQty(line.quantity + delta);
        if (next <= 0) {
          cart = cart.filter((c) => c.productId !== p.id);
          renderCartList();
          renderProducts();
          return;
        }
        commitProductQtyToCart(p, next, 'edit');
        renderProducts();
        return;
      }
      if (unavailable || menuUnavailable) {
        showToast(menu ? `${p.name} is Unavailable` : `Cannot add ${p.name} - Out of stock!`, 'error');
        return;
      }
      if (expiry?.state === 'expired') {
        const ok = window.confirm(`${p.name} is EXPIRED (${formatExpiryDate(expiry.date)}). Add to cart anyway?`);
        if (!ok) return;
      } else if (expiry?.state === 'near') {
        showToast(`${p.name}: ${expiry.label}`, 'error');
      }
      if (isRestaurantPos) {
        commitProductQtyToCart(p, 1, 'add');
        renderProducts();
        return;
      }
      addProductToCart(p);
    });
    productsGrid.appendChild(card);
  });

  if (sellable.length > PRODUCT_PAGE_SIZE) {
    const pager = document.createElement('div');
    pager.style.cssText = 'grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 4px 4px;color:var(--muted);font-size:13px;';
    const from = pageStart + 1;
    const to = Math.min(pageStart + PRODUCT_PAGE_SIZE, sellable.length);
    pager.innerHTML = `
      <span>Showing ${from}–${to} of ${sellable.length} items</span>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn-clear-cart" id="btn-prod-page-prev" ${productPage <= 1 ? 'disabled' : ''} style="padding:6px 12px;border-radius:6px;border:1px solid var(--line);background:#fff;cursor:pointer;">Previous</button>
        <span>Page ${productPage} / ${totalPages}</span>
        <button type="button" class="btn-clear-cart" id="btn-prod-page-next" ${productPage >= totalPages ? 'disabled' : ''} style="padding:6px 12px;border-radius:6px;border:1px solid var(--line);background:#fff;cursor:pointer;">Next</button>
      </div>
    `;
    productsGrid.appendChild(pager);
    pager.querySelector('#btn-prod-page-prev')?.addEventListener('click', () => {
      if (productPage <= 1) return;
      productPage -= 1;
      renderProducts();
    });
    pager.querySelector('#btn-prod-page-next')?.addEventListener('click', () => {
      if (productPage >= totalPages) return;
      productPage += 1;
      renderProducts();
    });
  }
}

function matchesSmartSearch(fields, query) {
  const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();
  const qNorm = norm(query);
  if (!qNorm) return true;
  const hay = (Array.isArray(fields) ? fields : [fields]).map(norm).join(' ');
  const flat = hay.replace(/\s+/g, '');
  const tokens = qNorm.split(/\s+/).filter(Boolean);
  return tokens.every((t) => hay.includes(t) || flat.includes(t));
}
window.matchesSmartSearch = matchesSmartSearch;

// Live item search and barcode entry share the same field.
let itemSearchTimeout;
productSearchInp?.addEventListener('input', () => {
  const query = productSearchInp.value.trim();
  clearTimeout(itemSearchTimeout);
  setScanStatus('');
  if (!query) {
    if (activeParent) void loadCategoryProducts(selectedCategoryId);
    else renderCategoryLayout();
    return;
  }

  itemSearchTimeout = setTimeout(async () => {
    const catalog = await api.catalog.listProducts().catch(() => null);
    if (productSearchInp.value.trim() !== query) return;
    if (catalog?.success && Array.isArray(catalog.data)) localProducts = catalog.data;
    const categoryId = activeParent ? selectedCategoryId : 'All';
    const matches = product => isSellableProduct(product) && productMatchesCategory(product,categoryId);
    const localHits = localProducts.filter(p => matches(p) && matchesSmartSearch([
      p.name,p.sku,p.barcode,p.barcodeNumber,p.qrCode,p.qr_code,p.productCode,
      p.categoryName,p.subcategoryName,p.tags,
    ],query));
    products = localHits;
    productPage = 1;
    renderProducts();

    const result = await api.pos.searchProducts({
      query, categoryId, limit:'50', locationId:currentLocationId() || '',
    }).catch(() => null);
    if (productSearchInp.value.trim() !== query || categoryId !== (activeParent ? selectedCategoryId : 'All')) return;
    if (result?.success && Array.isArray(result.data)) {
      const merged = new Map(localHits.map(p=>[String(p.id),p]));
      const inactive = new Set(localProducts.filter(p=>p.isActive === false || p.isDeleted).map(p=>String(p.id)));
      for (const product of result.data) {
        if (matches(product) && !inactive.has(String(product.id)) && !merged.has(String(product.id))) {
          merged.set(String(product.id),product);
        }
      }
      products = [...merged.values()];
      productPage = 1;
      renderProducts();
    }
  },150);
});

function playScanBeep(ok = true) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = ok ? 980 : 240;
    gain.gain.value = 0.05;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, ok ? 80 : 160);
  } catch { /* ignore */ }
}

function setScanStatus(message, kind = '') {
  const wrap = document.getElementById('barcode-scan-status');
  const text = document.getElementById('barcode-scan-status-text');
  if (text) text.textContent = message;
  if (wrap) {
    wrap.hidden = !message;
    wrap.className = `scan-status ${kind}`.trim();
  }
}

function isSellTabActive() {
  return document.getElementById('tab-sell')?.classList.contains('active');
}

function isProductsTabActive() {
  return document.getElementById('tab-products')?.classList.contains('active');
}

function isStockTabActive() {
  return document.getElementById('tab-stock')?.classList.contains('active');
}

function isReturnsTabActive() {
  return document.getElementById('tab-returns')?.classList.contains('active');
}

function isPosOverlayOpen() {
  if (document.querySelector('dialog[open], :popover-open')) return true;
  return [
    'checkout-modal-overlay',
    'modal-close-shift',
    'modal-cash-flow',
    'modal-add-customer',
    'modal-receipt',
    'modal-manager-pin',
    'cat-overlay',
    'prod-overlay',
    'prod-quick-overlay',
    'pos-qty-prompt',
  ].some((id) => {
    const el = document.getElementById(id);
    if (!el) return false;
    const display = window.getComputedStyle(el).display;
    return display && display !== 'none';
  });
}

function normalizeScanInput(code) {
  if (typeof window.normalizeScanCode === 'function') return window.normalizeScanCode(code);
  return String(code || '').replace(/[\x00-\x1F\x7F]/g, '').trim();
}

function routeScannedCode(code) {
  const trimmed = normalizeScanInput(code);
  if (!trimmed) return;

  if (isReturnsTabActive()) {
    const searchInp = document.getElementById('return-search-invoice');
    if (searchInp) {
      searchInp.value = trimmed;
      document.getElementById('btn-search-return')?.click();
    }
    return;
  }
  if (isProductsTabActive()) {
    const scanInp = document.getElementById('prod-barcode-scan');
    const searchInp = document.getElementById('prod-search');
    if (searchInp) {
      searchInp.value = trimmed;
      renderLocalProducts();
    }
    if (scanInp) {
      scanInp.style.borderColor = '#22c55e';
      scanInp.style.background = '#f0fdf4';
      setTimeout(() => { scanInp.style.borderColor = ''; scanInp.style.background = '#fff'; }, 800);
    }
    return;
  }
  if (isStockTabActive()) {
    const pickerScan = document.getElementById('stock-picker-scan');
    const matched = findStockProductByCode(trimmed);
    if (isStockProductPickerOpen() && pickerScan) {
      pickerScan.value = trimmed;
      pickerScan.style.borderColor = '#22c55e';
      pickerScan.style.background = '#f0fdf4';
      setTimeout(() => { pickerScan.style.borderColor = ''; pickerScan.style.background = '#fff'; }, 800);
    }
    if (matched) {
      applyStockProductSelection(matched);
      closeStockProductPicker();
      showStockFormAlert('Product matched successfully!', 'success');
    } else {
      if (!isStockProductPickerOpen()) openStockProductPicker();
      stockPickerQuery = trimmed;
      stockPickerPage = 1;
      const searchInp = document.getElementById('stock-picker-search');
      if (searchInp) searchInp.value = trimmed;
      renderStockProductList(stockPickerQuery);
      showStockFormAlert(`No local product found for barcode/SKU: ${trimmed}`, 'error');
    }
    return;
  }
  void applyScannedCode(trimmed);
}

function findProductByScanCodeLocal(code) {
  const needle = normalizeScanInput(code).toLowerCase();
  if (!needle) return null;
  const pools = [];
  if (Array.isArray(products) && products.length) pools.push(products);
  if (typeof localProducts !== 'undefined' && Array.isArray(localProducts) && localProducts.length) {
    pools.push(localProducts);
  }
  for (const pool of pools) {
    const hit = pool.find((p) => isSellableProduct(p) &&
      [p.barcode, p.barcodeNumber, p.sku, p.qrCode, p.qr_code]
        .some((v) => String(v || '').trim().toLowerCase() === needle)
    );
    if (hit) return hit;
  }
  return null;
}

async function applyScannedCode(code) {
  const trimmed = normalizeScanInput(code);
  if (!trimmed) return;
  if (posSettings.enableBarcodeScanner === false) return;
  setScanStatus(`Looking up ${trimmed}…`);
  try {
    const locationId = currentLocationId() || '';
    const res = await api.pos.byBarcode(trimmed, locationId);
    if (res?.code === 'ITEM_INACTIVE') throw Error(res.message);
    let product = res?.success ? res.data : null;
    if (!isSellableProduct(product)) product = findProductByScanCodeLocal(trimmed);
    if (!product) {
      playScanBeep(false);
      setScanStatus(`No product found for ${trimmed}`, 'error');
      productSearchInp?.focus();
      return;
    }
    if (productSearchInp?.value.trim() === trimmed) {
      productSearchInp.value = '';
      productSearchInp.dispatchEvent(new Event('input'));
    }
    // Qty modal owns focus until closed — do not steal focus back to scan box here
    playScanBeep(true);
    setScanStatus(`Found ${product.name} — enter quantity`, 'ok');
    addProductToCart(product);
  } catch (err) {
    playScanBeep(false);
    setScanStatus(err.message || 'Scan failed', 'error');
    productSearchInp?.focus();
  }
}

function attachHidBarcodeScanner() {
  let buffer = '';
  let timer = null;
  const MIN_LEN = 3;
  // Fallback for wedge scanners that do not send Enter; must be long enough for full code
  const IDLE_MS = 450;
  const scanFieldIdleTimers = new WeakMap();
  let searchScanTimer;
  let searchScanLength = 0;
  let lastSearchKey = 0;

  const clearBuffer = () => {
    buffer = '';
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flushBuffer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const code = buffer.trim();
    buffer = '';
    if (code.length < MIN_LEN) return;
    routeScannedCode(code);
  };

  const submitScanField = (el) => {
    if (!el) return;
    const typed = normalizeScanInput(el.value);
    if (typed.length < MIN_LEN) return;
    el.value = '';
    clearBuffer();
    const pending = scanFieldIdleTimers.get(el);
    if (pending) {
      clearTimeout(pending);
      scanFieldIdleTimers.delete(el);
    }
    routeScannedCode(typed);
  };

  // Scanners that dump into the focused scan box but omit Enter/suffix
  document.querySelectorAll('[data-pos-scan="1"]').forEach((el) => {
    el.addEventListener('input', () => {
      if (posSettings.enableBarcodeScanner === false) return;
      const pending = scanFieldIdleTimers.get(el);
      if (pending) clearTimeout(pending);
      const value = String(el.value || '').trim();
      if (value.length < MIN_LEN) return;
      scanFieldIdleTimers.set(el, setTimeout(() => submitScanField(el), IDLE_MS));
    });
  });

  document.addEventListener('keydown', (e) => {
    if (posSettings.enableBarcodeScanner === false) return;
    const onScanTab = isSellTabActive() || isProductsTabActive() || isStockTabActive() || isReturnsTabActive();
    if (!onScanTab || isPosOverlayOpen()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const target = e.target;
    const tag = String(target?.tagName || '').toLowerCase();
    const isScanField = target?.dataset?.posScan === '1';

    if (tag === 'textarea') return;

    const isEnter = e.key === 'Enter' || e.key === 'NumpadEnter';

    if (target === productSearchInp) {
      clearTimeout(searchScanTimer);
      if (e.key.length === 1 && !e.repeat && !e.isComposing) {
        searchScanLength = e.timeStamp - lastSearchKey < 35 ? searchScanLength + 1 : 1;
        lastSearchKey = e.timeStamp;
        if (searchScanLength >= MIN_LEN) {
          searchScanTimer = setTimeout(() => {
            searchScanLength = 0;
            if (document.activeElement !== productSearchInp || !isSellTabActive() || isPosOverlayOpen()) return;
            const code = productSearchInp.value.trim();
            if (findProductByScanCodeLocal(code)) routeScannedCode(code);
          }, IDLE_MS);
        }
        return;
      }
      if (isEnter && searchScanLength >= MIN_LEN && e.timeStamp - lastSearchKey < 35 && target.value.trim()) {
        e.preventDefault();
        routeScannedCode(target.value);
      }
      searchScanLength = 0;
      return;
    }

    // Dedicated scan inputs: use the field value on Enter (most reliable for USB scanners)
    if (isScanField) {
      if (isEnter || e.key === 'Tab') {
        const typed = String(target.value || '').trim();
        if (!typed) return;
        e.preventDefault();
        e.stopPropagation();
        submitScanField(target);
      }
      return;
    }

    // Normal text/search/number fields (product search, qty, etc.): never treat as HID wedge
    if (tag === 'input' || tag === 'select') {
      clearBuffer();
      return;
    }

    if (isEnter || e.key === 'Tab') {
      if (buffer.trim().length >= MIN_LEN) {
        e.preventDefault();
        e.stopPropagation();
        flushBuffer();
      } else {
        clearBuffer();
      }
      return;
    }

    if (e.key.length !== 1) return;

    buffer += e.key;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flushBuffer, IDLE_MS);
  }, true);
}

attachHidBarcodeScanner();
document.addEventListener('keydown', event => {
  if (!isSellTabActive() || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (isPosOverlayOpen()) return;
  const shortcuts = {
    F2: () => { productSearchInp.focus(); productSearchInp.select(); },
    F4: () => document.getElementById('new-invoice')?.click(),
    F8: () => { document.activeElement?.blur(); btnHoldSaleTrigger?.click(); },
    F9: () => { document.activeElement?.blur(); btnCheckoutTrigger?.click(); },
  };
  if (Object.hasOwn(shortcuts,event.key)) {
    event.preventDefault();
    if (!event.repeat) shortcuts[event.key]();
    return;
  }
  const target = event.target;
  if (target === productSearchInp && event.key === 'Escape') {
    if (!productSearchInp.value) return;
    event.preventDefault();
    productSearchInp.value = '';
    productSearchInp.dispatchEvent(new Event('input'));
    return;
  }
  const card = target.closest?.('[data-sell-card]');
  if (target !== productSearchInp && !card) return;
  if (card && target !== card && target.closest('button, input, select, textarea, a')) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const cards = [...document.querySelectorAll('#tab-sell [data-sell-card]')].filter(node => node.getClientRects().length);
    const index = card ? cards.indexOf(card) + (event.key === 'ArrowDown' ? 1 : -1) : 0;
    if (cards.length) {
      event.preventDefault();
      (cards[index] || productSearchInp).focus();
    }
    return;
  }
  if (card && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    card.click();
    return;
  }
  if (target === productSearchInp && event.key === 'Enter' && productSearchInp.value.trim()) {
    event.preventDefault();
    const code = productSearchInp.value.trim();
    if (posSettings.enableBarcodeScanner !== false &&
        (findProductByScanCodeLocal(code) || /^[0-9]{3,}$/.test(code))) {
      void applyScannedCode(code);
    } else {
      productsGrid.querySelector('[data-sell-product]')?.click();
    }
  }
});
setTimeout(() => { if (isSellTabActive()) productSearchInp?.focus(); }, 200);

// ─── CART persistence ────────────────────────────────────────────────────────
const POS_CURRENCY = 'PKR';

function money(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
}

/** Display money amounts in PKR across POS UI */
function pkr(n) {
  return `${POS_CURRENCY} ${money(n).toFixed(2)}`;
}

function lineAmount(item) {
  const price = money(item.unitPrice ?? item.price);
  const qty = money(item.quantity);
  return price * qty;
}

function invoiceCharges() {
  return Object.fromEntries(Array.from(document.querySelectorAll('[data-charge]'), input =>
    [input.dataset.charge, Math.round(money(input.value) * 100) / 100]));
}

function calculateTotals() {
  const subtotal = cart.reduce((acc, item) => acc + lineAmount(item), 0);

  // Discounts: line discount % first, then the order discount on what is left.
  const itemDiscountTotal = cart.reduce(
    (acc, item) => acc + (lineAmount(item) * Math.min(100, money(item.discount))) / 100, 0
  );
  const afterItemDiscounts = Math.max(0, subtotal - itemDiscountTotal);
  let orderDiscount = 0;
  if (discountMode === 'pct') {
    orderDiscount = (afterItemDiscounts * money(overallDiscount)) / 100;
  } else {
    orderDiscount = Math.min(money(cartDiscountAmount), afterItemDiscounts);
  }
  const discountTotal = money((itemDiscountTotal + orderDiscount).toFixed(2));
  // Share of the order discount each line carries (keeps tax on the discounted price)
  const orderDiscountShare = afterItemDiscounts > 0 ? orderDiscount / afterItemDiscounts : 0;

  // Calculate tax
  let taxTotal = 0;
  const regime = taxContext?.regime || 'GST';
  const pricingModel = taxContext?.pricingModel || 'exclusive';

  cart.forEach(item => {
    // calculate line-item tax
    const linePrice = lineAmount(item);
    const lineDisc = (linePrice * Math.min(100, money(item.discount))) / 100;
    const netLinePrice = (linePrice - lineDisc) * (1 - orderDiscountShare);

    let lineTax = 0;
    if (taxContext?.enabled) {
      const rate = resolveTaxRate(item.taxRate);
      if (pricingModel === 'inclusive') {
        lineTax = netLinePrice - (netLinePrice / (1 + (rate / 100)));
      } else {
        lineTax = (netLinePrice * rate) / 100;
      }
    }
    item.taxAmount = money(lineTax);
    taxTotal += item.taxAmount;
  });

  const finalTax = money(taxTotal.toFixed(2));

  let grandTotal;
  const charges = invoiceCharges();
  // Keep the same rounding boundaries as the API invoice computation.
  grandTotal = Number(afterItemDiscounts.toFixed(2)) - Number(orderDiscount.toFixed(2))
    + (pricingModel === 'inclusive' ? 0 : finalTax)
    + Object.values(charges).reduce((n, value) => n + value, 0);
  grandTotal = money(Math.max(0, grandTotal).toFixed(2));

  // update DOM
  const qtyTotal = money(cart.reduce((acc, item) => acc + money(item.quantity), 0));
  if (cartQtyCountEl) cartQtyCountEl.textContent = qtyTotal;
  const itemsQtyEl = document.getElementById('cart-items-qty-total');
  if (itemsQtyEl) itemsQtyEl.textContent = String(qtyTotal);
  if (cartSubtotalEl) cartSubtotalEl.textContent = `${pkr(subtotal)}`;
  if (cartDiscountValueEl) cartDiscountValueEl.textContent = `-${pkr(discountTotal)}`;

  if (taxContext?.enabled && finalTax > 0) {
    if (taxSummaryRow) taxSummaryRow.style.display = 'flex';
    if (taxRegimeLabel) taxRegimeLabel.textContent = `${regime}${pricingModel === 'inclusive' ? ' (incl.)' : ''}`;
    if (cartTaxValueEl) cartTaxValueEl.textContent = `${pkr(finalTax)}`;
  } else if (taxSummaryRow) {
    taxSummaryRow.style.display = 'none';
  }

  if (cartGrandTotalEl) cartGrandTotalEl.textContent = `${pkr(grandTotal)}`;
  if (checkoutGrandTotalEl) checkoutGrandTotalEl.textContent = `${pkr(grandTotal)}`;

  const disabled = cart.length === 0;
  if (btnCheckoutTrigger) btnCheckoutTrigger.disabled = disabled;
  const btnCreditSale = document.getElementById('btn-credit-sale-trigger');
  if (btnCreditSale) btnCreditSale.disabled = disabled;
  if (btnHoldSaleTrigger) btnHoldSaleTrigger.disabled = disabled;
  if (btnClearCart) btnClearCart.style.display = disabled ? 'none' : 'block';
  const btnSendKitchen = document.getElementById('btn-send-kitchen');
  if (btnSendKitchen && isRestaurantPos) btnSendKitchen.disabled = disabled;

  return { subtotal, discountTotal, taxTotal: finalTax, grandTotal, charges,
    netSubtotal: Number(afterItemDiscounts.toFixed(2)), orderDiscount: Number(orderDiscount.toFixed(2)) };
}

function resolveTaxRate(raw) {
  if (raw == null || raw === '') return 0;
  if (typeof raw === 'object') {
    raw = raw.rate ?? raw.value ?? raw.percentage ?? raw.taxRate ?? 0;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function isFractionalUnitName(unit) {
  const u = String(unit || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!u) return false;
  if (/^(KG|KGS|G|GS|GRAM|GRAMS|KILOGRAM|KILOGRAMS|LTR|L|LITRE|LITER|LITRES|LITERS|ML|M|MTR|METER|METRE)$/.test(u)) return true;
  return u.includes('KILO') || u.includes('GRAM') || u.includes('LITR') || u.includes('MILLI') || u.includes('METR');
}

function weightQuickAmounts(unit) {
  const u = String(unit || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (u === 'G' || u.includes('GRAM')) return [50, 100, 250, 500, 750, 1000];
  if (u === 'ML' || u.includes('MILLI')) return [50, 100, 250, 500, 750, 1000];
  return [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 5];
}

function formatSellQty(qty, unit) {
  const n = Number(qty) || 0;
  const text = Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
  const u = String(unit || '').trim();
  return u ? `${text} ${u}` : text;
}

function resolveUom(p = {}) {
  const stockUnit = String(p.stockUnitName || p.stockUnit || 'Pcs').trim() || 'Pcs';
  const salesUnit = String(p.salesUnitName || p.salesUnit || p.unitName || stockUnit).trim() || stockUnit;
  const salesFactor = Number(p.salesConversionFactor) > 0 ? Number(p.salesConversionFactor) : 1;
  const allowFractional = Boolean(
    p.allowFractionalQty || isFractionalUnitName(stockUnit) || isFractionalUnitName(salesUnit)
  );
  return { stockUnit, salesUnit, salesFactor, allowFractional, step: allowFractional ? 0.1 : 1 };
}

/** POS keeps 3 decimals so 1.5 KG works even if product was saved as Pcs. */
function normalizeCartQty(qty) {
  const n = Number(qty);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1000) / 1000;
}

function resolveItemType(p) {
  return String(p?.itemType || 'READY_ITEM').toUpperCase().trim() || 'READY_ITEM';
}

function isMenuItem(p) {
  return resolveItemType(p) === 'MENU_ITEM';
}

function isIngredientItem(p) {
  return resolveItemType(p) === 'INGREDIENT' || p?.showInPos === false;
}

function maxSellable(p, ignoreLine = null) {
  const uom = resolveUom(p);
  // MENU_ITEM / untracked: do not gate on own SKU stock (recipe checked server-side on KOT)
  if (isMenuItem(p) || p?.trackInventory === false) {
    return 999999;
  }
  if (allowsNegativeStock()) return 999999;
  const avail = Number(p.availableStock ?? p.currentStock ?? 0) || 0;
  if (uom.salesFactor <= 0) return 0;
  const otherUnits = cart.filter(line=>line !== ignoreLine && line.productId===(p.productId || p.id) && line.unitName!==uom.salesUnit)
    .reduce((sum,line)=>sum+line.quantity*Number(line.conversionFactor || 1),0);
  const remaining = Math.max(0,(avail-otherUnits)/uom.salesFactor);
  return ItemPricing.packaged(p) ? Math.floor(remaining) : normalizeCartQty(remaining);
}

function isSellableProduct(p) {
  return !!p && p.isActive !== false && !p.isDeleted && p.showInPos !== false &&
    !(isIngredientItem(p) && resolveItemType(p) === 'INGREDIENT');
}

function commitProductQtyToCart(p, rawQty, mode = 'add', editLine = null) {
  if (!isSellableProduct(p)) {
    showToast(`${p.name} is unavailable for sale`, 'error');
    return false;
  }
  const uom = resolveUom(p);
  const maxQty = maxSellable(p, editLine);
  const qty = normalizeCartQty(rawQty);
  if ((ItemPricing.packaged(p) || p.loosePiece) && !Number.isInteger(qty)) {
    showToast('Enter a whole number of pieces or packs','error');
    return false;
  }

  if (maxQty <= 0) {
    showToast(
      isMenuItem(p)
        ? `${p.name} is Unavailable (check recipe ingredients)`
        : `Cannot add ${p.name} - Out of stock!`,
      'error'
    );
    return false;
  }
  if (qty <= 0) {
    showToast(`Enter a valid quantity in ${uom.salesUnit}`, 'error');
    return false;
  }
  if (qty > maxQty + 1e-9) {
    showToast(`Only ${formatSellQty(maxQty, uom.salesUnit)} available`, 'error');
    return false;
  }

  const fractional = uom.allowFractional || Math.abs(qty - Math.round(qty)) > 1e-9;
  const serialNumber = String(p.serialNumber || p._pendingSerial || '').trim() || null;
  // Serial-managed lines stay separate per serial
  const existing = editLine || (serialNumber
    ? cart.find((item) => item.productId === p.id && item.serialNumber === serialNumber)
    : cart.find((item) => item.productId === p.id && item.unitName===uom.salesUnit && !item.serialNumber));
  if (existing) {
    const nextQty = mode === 'edit' ? qty : normalizeCartQty(existing.quantity + qty);
    if (nextQty > maxQty + 1e-9) {
      showToast(`Cannot add more. Stock limit reached for ${p.name}!`, 'error');
      return false;
    }
    existing.quantity = nextQty;
    existing.unitName = uom.salesUnit;
    existing.stockUnitName = uom.stockUnit;
    existing.salesConversionFactor = uom.salesFactor;
    existing.conversionFactor = uom.salesFactor;
    existing.retailPrice = Number(p.sellingPrice ?? p.price ?? 0);
    existing.wholesalePrice = Number(p.wholesalePrice || 0);
    existing.minWholesaleQty = Number(p.minWholesaleQty || 0);
    existing.loosePiece = p.loosePiece;
    existing.productUnitId = p.productUnitId || null;
    if (!existing.manualPriceOverride) existing.unitPrice = ItemPricing.price(p, nextQty);
    existing.allowFractionalQty = fractional || Boolean(existing.allowFractionalQty);
    if (serialNumber) existing.serialNumber = serialNumber;
    existing.lineTotal = existing.quantity * existing.unitPrice;
  } else {
    const rate = resolveTaxRate(p.taxRate)
      || (taxContext?.enabled ? resolveTaxRate(taxContext.defaultRate) : 0);
    const unitPrice = ItemPricing.price(p,qty);
    cart.push({
      retailPrice:Number(p.sellingPrice ?? p.price ?? 0),
      wholesalePrice:Number(p.wholesalePrice || 0),minWholesaleQty:Number(p.minWholesaleQty || 0),
      loosePiece:p.loosePiece,productUnitId:p.productUnitId || null,trackInventory:p.trackInventory,itemType:p.itemType,
      productId: p.id,
      productName: p.name,
      description: p.description || '',
      sku: p.sku || '',
      quantity: qty,
      unitPrice,
      discount: 0,
      taxRate: taxContext?.enabled ? rate : 0,
      taxAmount: 0,
      lineTotal: unitPrice * qty,
      currentStock: p.currentStock ?? p.availableStock ?? 0,
      availableStock: p.availableStock ?? p.currentStock ?? 0,
      unitName: uom.salesUnit,
      stockUnitName: uom.stockUnit,
      salesConversionFactor: uom.salesFactor,
      conversionFactor: uom.salesFactor,
      allowFractionalQty: fractional,
      serialNumber,
      batchNumber: p.batchNumber || null,
      expiryDate: p.expiryDate || null,
      isCustom: false,
    });
  }
  renderCartList();
  return true;
}

function promptProductQty(p, mode = 'add', pack = null, editLine = null) {
  const rootProduct = pack || (mode === 'edit'
    ? (localProducts.find((lp) => lp.id === p.productId) || p)
    : p);
  const choices = ItemPricing.saleChoices(rootProduct);
  if (!pack && choices.length > 1) {
    pack = rootProduct;
    if (mode === 'add' && maxSellable(p) < 1) {
      const fallback = choices.find((c) => maxSellable(c) >= (resolveUom(c).allowFractional ? 0.001 : 1));
      if (fallback) p = fallback;
    }
  }
  if (mode === 'edit' && !editLine) {
    editLine = cart.find((item) => item === p) || cart.find((item) => item.productId === p.productId && item.unitName === (p.unitName || resolveUom(p).salesUnit));
  }
  const uom = resolveUom(p);
  const maxQty = maxSellable(p, editLine);
  if (maxQty <= 0) {
    showToast(`Cannot add ${p.name} - Out of stock!`, 'error');
    setScanStatus(`${p.name} is out of stock`, 'error');
    setTimeout(() => productSearchInp?.focus(), 40);
    return;
  }

  document.getElementById('pos-qty-prompt')?.remove();
  const existing = editLine || cart.find((item) => item.productId === (p.productId || p.id) && item.unitName===uom.salesUnit);
  const quick = uom.allowFractional ? weightQuickAmounts(uom.salesUnit) : [1, 2, 3, 5, 10];
  const initial = mode === 'edit' && existing ? String(existing.quantity) : (uom.allowFractional ? '' : '1');

  const overlay = document.createElement('div');
  overlay.id = 'pos-qty-prompt';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:20px;width:100%;max-width:360px;box-shadow:0 20px 50px rgba(0,0,0,0.25);">
      <h3 style="margin:0 0 4px;font-size:18px;color:#0f172a;">${mode === 'edit' ? 'Edit quantity' : 'Enter quantity'}</h3>
      <p style="margin:0 0 12px;color:#64748b;font-size:13px;">${p.name || ''}</p>
      <p style="margin:0 0 12px;color:#94a3b8;font-size:12px;">
        Price ${pkr(Number(p.sellingPrice || p.price || 0))} / ${uom.salesUnit}
        · Available ${formatSellQty(allowsNegativeStock() ? (Number(p.availableStock ?? p.currentStock ?? 0) || 0) : maxQty, uom.salesUnit)}${allowsNegativeStock() ? ' · negative stock allowed' : ''}
      </p>
      <div style="display:flex;gap:8px;margin-bottom:12px;">
        <input id="pos-qty-input" type="number" min="0.001" step="0.001" inputmode="decimal"
          value="${initial}" placeholder="${uom.allowFractional ? 'e.g. 1.5' : 'e.g. 1'}"
          style="flex:1;border:2px solid #014582;border-radius:12px;padding:12px;font-size:24px;font-weight:700;text-align:center;outline:none;" />
        <div style="min-width:56px;display:flex;align-items:center;justify-content:center;background:#e0f2fe;color:#014582;border-radius:12px;font-weight:700;font-size:13px;">
          ${uom.salesUnit}
        </div>
      </div>
      <div id="pos-qty-quick" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;"></div>
      <p id="pos-qty-error" style="display:none;color:#dc2626;font-size:12px;margin:0 0 10px;"></p>
      <div style="display:flex;gap:8px;">
        <button type="button" id="pos-qty-cancel" style="flex:1;padding:10px;border:1px solid #e2e8f0;border-radius:12px;background:#fff;font-weight:600;cursor:pointer;">Cancel</button>
        <button type="button" id="pos-qty-ok" style="flex:1;padding:10px;border:none;border-radius:12px;background:#014582;color:#fff;font-weight:700;cursor:pointer;">
          ${mode === 'edit' ? 'Update' : 'Add to cart'}
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const input = overlay.querySelector('#pos-qty-input');
  if (choices.length > 1) {
    const picker=document.createElement('select');
    picker.className='pf-select';
    picker.style.marginBottom='12px';
    const currentUnit = (p.unitName || resolveUom(p).salesUnit).toLowerCase();
    choices.forEach((choice,index)=>{
      const option=new Option(resolveUom(choice).salesUnit+' · '+pkr(choice.sellingPrice),index);
      option.disabled=maxSellable(choice)<(resolveUom(choice).allowFractional ? 0.001 : 1);
      picker.add(option);
    });
    const idx = choices.findIndex((c) => resolveUom(c).salesUnit.toLowerCase() === currentUnit);
    picker.selectedIndex = idx >= 0 ? idx : 0;
    picker.onchange=()=>promptProductQty(choices[picker.selectedIndex],mode,pack,editLine);
    input.parentElement.before(picker);
    const equations = catalogUnitEquations([rootProduct]).filter(line => line.includes(' = '));
    if (equations.length) {
      const hint = document.createElement('p');
      hint.className = 'ie-offer';
      hint.textContent = equations.join(' · ');
      picker.after(hint);
    }
  }
  const pricePreview=document.createElement('p');
  pricePreview.style.cssText='font-size:13px;color:#027863;font-weight:600';
  input.parentElement.after(pricePreview);
  const previewQty=()=>{
    const total=Number(input.value)+(mode==='add'?Number(existing?.quantity || 0):0);
    pricePreview.textContent='Rate '+pkr(ItemPricing.price(p,total))+
      (p.wholesalePrice>0 && p.minWholesaleQty>0?' · Wholesale '+pkr(p.wholesalePrice)+' at '+p.minWholesaleQty+'+':'');
  };
  input.addEventListener('input',previewQty);
  previewQty();
  const errEl = overlay.querySelector('#pos-qty-error');
  const quickEl = overlay.querySelector('#pos-qty-quick');
  quick.forEach((q) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = formatSellQty(q, uom.salesUnit);
    btn.style.cssText = 'padding:6px 10px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;';
    btn.addEventListener('click', () => {
      input.value = String(q);
      previewQty();
      errEl.style.display = 'none';
      input.focus();
    });
    quickEl.appendChild(btn);
  });

  const openedAt = Date.now();
  const ENTER_GUARD_MS = 280;

  const close = () => {
    overlay.remove();
    setTimeout(() => productSearchInp?.focus(), 40);
  };
  const submit = () => {
    const ok = commitProductQtyToCart(p, parseFloat(input.value), mode, editLine);
    if (ok) close();
    else {
      errEl.textContent = allowsNegativeStock()
        ? `Enter a valid qty in ${uom.salesUnit}`
        : `Enter a valid qty in ${uom.salesUnit} (max ${formatSellQty(maxQty, uom.salesUnit)})`;
      errEl.style.display = 'block';
    }
  };

  overlay.querySelector('#pos-qty-cancel').addEventListener('click', close);
  overlay.querySelector('#pos-qty-ok').addEventListener('click', submit);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'NumpadEnter') {
      e.preventDefault();
      if (Date.now() - openedAt < ENTER_GUARD_MS) return;
      submit();
    }
    if (e.key === 'Escape') close();
  });
  setTimeout(() => { input.focus(); input.select(); }, 30);
}

function addProductToCart(p) {
  if (!isSellableProduct(p)) return;
  if (p?.isSerialManaged) {
    const serial = window.prompt(`Enter serial number for ${p.name || 'product'}:`, '');
    if (serial == null) return;
    const value = String(serial).trim();
    if (!value) {
      showToast('Serial number is required for this product', 'error');
      return;
    }
    promptProductQty({ ...p, serialNumber: value, _pendingSerial: value }, 'add');
    return;
  }
  promptProductQty(p, 'add');
}

function bindSalePriceInput(input,item,inCheckout=false) {
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      input.blur();
    }
  });
  input.addEventListener('change', () => {
    const price = input.valueAsNumber;
    if (!Number.isFinite(price) || price < 0 || !input.validity.valid) {
      input.value = Number(item.unitPrice).toFixed(2);
      showToast('Enter a valid unit price with up to two decimal places.', 'error');
      return;
    }
    if (price === item.unitPrice) return;
    const previousTotal = inCheckout ? calculateTotals().grandTotal : 0;
    item.manualPriceOverride = true;
    item.unitPrice = price;
    item.lineTotal = item.quantity * price;
    renderCartList();
    if (!inCheckout) return;
    const total = calculateTotals().grandTotal;
    if (payments.length === 1 && !shouldAskCashReceived() &&
        !isStoreCreditMethod(payments[0].paymentMethod) && !isPointsMethod(payments[0].paymentMethod) &&
        Math.abs(payments[0].amount - previousTotal) < 0.009) {
      payments[0].amount = total;
      renderPaymentSplitRows();
    }
    document.getElementById('checkout-modal-total').textContent = pkr(total);
    updateCheckoutChange();
  });
}

function renderCartList() {
  cartItemsListContainer.innerHTML = '';

  cart.forEach((item, index) => {
    if (!item.manualPriceOverride && item.retailPrice!=null && item.minWholesaleQty>0 && item.wholesalePrice>0) {
      item.unitPrice=ItemPricing.price({...item,sellingPrice:item.retailPrice},item.quantity);
      item.lineTotal=item.quantity*item.unitPrice;
    }
    const row = document.createElement('div');
    row.className = 'cart-item-row';
    row.innerHTML = `
      <div class="cart-item-row-top">
        <div class="cart-item-info">
          <b>${item.productName}</b>
          ${item.description ? `<span class="cart-item-desc">${escapeHtmlAttr(item.description)}</span>` : ''}
          <span>${formatSellQty(item.quantity, item.unitName || 'Pcs')} × ${pkr(item.unitPrice)}${!item.manualPriceOverride && item.minWholesaleQty>0 && item.wholesalePrice>0 && item.quantity>=item.minWholesaleQty?" · Wholesale":""}${item.serialNumber ? ` · S/N ${item.serialNumber}` : ''}</span>
        </div>
        <div class="cart-item-summary">
          <strong class="cart-item-total">${pkr(Number(item.unitPrice || 0) * Number(item.quantity || 0))}</strong>
          <button type="button" class="btn-remove-item" aria-label="Remove ${escapeHtmlAttr(item.productName)}" title="Remove item">✕</button>
        </div>
      </div>
      <div class="cart-item-controls">
        <div class="cart-item-field cart-item-quantity">
          <span>Quantity</span>
          <div class="cart-item-qty">
            <button type="button" class="btn-qty btn-minus" aria-label="Decrease quantity">−</button>
            <button type="button" class="btn-edit-qty" title="Edit quantity">
              ${formatSellQty(item.quantity, item.unitName || 'Pcs')}
            </button>
            <button type="button" class="btn-qty btn-plus" aria-label="Increase quantity">+</button>
          </div>
        </div>
        <label class="cart-item-field">Unit price
          <input type="number" class="inp-item-price" min="0" step="0.01" value="${Number(item.unitPrice).toFixed(2)}">
        </label>
        <label class="cart-item-field">Discount %
          <input type="number" class="inp-item-disc" value="${item.discount || 0}" min="0" max="100">
        </label>
      </div>
    `;

    // Wire listeners
    const step = resolveUom(item).step;
    row.querySelector('.btn-minus').addEventListener('click', () => {
      const next = normalizeCartQty(item.quantity - step);
      if (next > 0) {
        item.quantity = next;
        item.lineTotal = item.quantity * item.unitPrice;
      } else {
        cart.splice(index, 1);
      }
      renderCartList();
    });

    row.querySelector('.btn-plus').addEventListener('click', () => {
      const maxQty = maxSellable(item);
      const next = normalizeCartQty(item.quantity + step);
      if (!item.isCustom && next > maxQty + 1e-9) {
        showToast(`Stock limit for ${item.productName}`, 'error');
        return;
      }
      item.quantity = next;
      item.allowFractionalQty = Boolean(item.allowFractionalQty) || Math.abs(next - Math.round(next)) > 1e-9;
      item.lineTotal = item.quantity * item.unitPrice;
      renderCartList();
    });

    row.querySelector('.btn-edit-qty')?.addEventListener('click', () => {
      if (item.isCustom) return;
      promptProductQty({
        id: item.productId,
        name: item.productName,
        sku: item.sku,
        sellingPrice: item.retailPrice ?? item.unitPrice,
        minWholesaleQty:item.minWholesaleQty, wholesalePrice:item.wholesalePrice,loosePiece:item.loosePiece,
        trackInventory:item.trackInventory,itemType:item.itemType,
        currentStock: item.currentStock,
        availableStock: item.availableStock,
        taxRate: item.taxRate,
        salesUnitName: item.unitName,
        stockUnitName: item.stockUnitName,
        salesConversionFactor: item.salesConversionFactor,
        allowFractionalQty: item.allowFractionalQty,
      }, 'edit');
    });

    bindSalePriceInput(row.querySelector('.inp-item-price'),item);
    row.querySelector('.inp-item-disc').addEventListener('change', (e) => {
      const val = parseFloat(e.target.value) || 0;
      item.discount = Math.min(Math.max(0, val), 100);
      calculateTotals();
    });

    row.querySelector('.btn-remove-item').addEventListener('click', () => {
      cart.splice(index, 1);
      renderCartList();
    });

    cartItemsListContainer.appendChild(row);
  });

  calculateTotals();
}

function parseCustomPrice() {
  const raw = String(customLinePriceInp?.value || '').replace(/[^0-9.]/g, '');
  const price = parseFloat(raw);
  return Number.isFinite(price) ? price : 0;
}

function parseCustomQty() {
  const qty = Math.max(0.001, parseFloat(String(customLineQtyInp?.value || '1')) || 1);
  return Number.isFinite(qty) && qty > 0 ? qty : 1;
}

function updateCustomLinePreview() {
  const el = document.getElementById('custom-line-total');
  if (!el) return;
  const price = parseCustomPrice();
  const qty = parseCustomQty();
  el.textContent = `${pkr(price * qty)}`;
}

if (customLinePriceInp) customLinePriceInp.addEventListener('input', updateCustomLinePreview);
if (customLineQtyInp) customLineQtyInp.addEventListener('input', updateCustomLinePreview);
if (customLineNameInp) {
  customLineNameInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') btnAddCustomLine?.click();
  });
}
if (customLinePriceInp) {
  customLinePriceInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') btnAddCustomLine?.click();
  });
}
if (customLineQtyInp) {
  customLineQtyInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') btnAddCustomLine?.click();
  });
}
if (customLineDescInp) {
  customLineDescInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') btnAddCustomLine?.click();
  });
}
updateCustomLinePreview();

btnAddCustomLine?.addEventListener('click', () => {
  const name = (customLineNameInp?.value || '').trim();
  const price = parseCustomPrice();
  const qty = parseCustomQty();

  if (!name) {
    alert('Please enter an item name.');
    return;
  }
  if (price <= 0) {
    alert('Please enter a price greater than 0.');
    customLinePriceInp?.focus();
    return;
  }

  cart.push({
    productId: `custom-${Date.now()}`,
    productName: name,
    description: (customLineDescInp?.value || '').trim(),
    sku: 'CUSTOM',
    quantity: qty,
    unitPrice: price,
    discount: 0,
    taxRate: taxContext?.enabled ? resolveTaxRate(taxContext?.defaultRate) : 0,
    taxAmount: 0,
    lineTotal: price * qty,
    currentStock: 9999,
    isCustom: true
  });

  customLineNameInp.value = '';
  if (customLineDescInp) customLineDescInp.value = '';
  customLinePriceInp.value = '';
  customLineQtyInp.value = '1';
  updateCustomLinePreview();
  renderCartList();
});

// Clear Cart button
btnClearCart.addEventListener('click', () => {
  clearCartState();
});

// Overall discount inputs
document.getElementById('cart-discount-mode').addEventListener('change', (e) => {
  discountMode = e.target.value;
  calculateTotals();
});

document.getElementById('cart-discount-input').addEventListener('input', (e) => {
  const val = parseFloat(e.target.value) || 0;
  if (discountMode === 'pct') {
    overallDiscount = val;
  } else {
    cartDiscountAmount = val;
  }
  calculateTotals();
});

let cachedCustomersList = null;
window.invalidateCustomerSearchCache = () => { cachedCustomersList = null; };
async function searchCustomersSmart(query, limit = 25) {
  const q = String(query || '').trim();
  if (!cachedCustomersList) {
    try {
      const allRes = await api.pos.searchCustomers('', 10000);
      if (allRes?.success && Array.isArray(allRes.data)) cachedCustomersList = allRes.data;
    } catch (_) { /* ignore */ }
  }
  const localHits = (cachedCustomersList || []).filter((c) =>
    matchesSmartSearch([c.name, c.phone, c.email, c.code], q)
  );
  if (!q) return localHits.slice(0, limit);
  const res = await api.pos.searchCustomers(q, limit).catch(() => null);
  const merged = new Map();
  for (const c of localHits) merged.set(String(c.id || c.name), c);
  if (res?.success && Array.isArray(res.data)) {
    for (const c of res.data) merged.set(String(c.id || c.name), c);
  }
  return Array.from(merged.values()).slice(0, limit);
}
window.searchCustomersSmart = searchCustomersSmart;

// ─── CUSTOMERS AUTCOMPLETE ───────────────────────────────────────────────────
customerSearchInp.addEventListener('input', () => {
  const query = customerSearchInp.value.trim();
  if (customerSearchTimeout) clearTimeout(customerSearchTimeout);

  if (query.length < 1) {
    customerDropdown.style.display = 'none';
    return;
  }

  customerSearchTimeout = setTimeout(async () => {
    const rows = await searchCustomersSmart(query, 15);
    customerDropdown.innerHTML = '';

    if (rows.length > 0) {
      rows.forEach(c => {
        const item = document.createElement('div');
        item.className = 'cust-item';
        const rx = window.OpticalProfile ? window.OpticalProfile.summary(c.opticalProfile) : '';
        item.innerHTML = `
          <b>${c.name}</b>
          <span>Phone: ${c.phone || 'N/A'} | Email: ${c.email || 'N/A'}</span>
          ${rx ? `<span>${rx}</span>` : ''}
        `;
        item.addEventListener('click', () => {
          selectCustomer(c);
        });
        customerDropdown.appendChild(item);
      });
      customerDropdown.appendChild(createAddNewCustomerBtn(query));
      customerDropdown.style.display = 'block';
    } else {
      customerDropdown.appendChild(createAddNewCustomerBtn(query));
      customerDropdown.style.display = 'block';
    }
  }, 300);
});

function openAddCustomerModal(prefillName = '') {
  if (customerDropdown) customerDropdown.style.display = 'none';
  const nameEl = document.getElementById('cust-new-name');
  if (nameEl) nameEl.value = String(prefillName || '').trim();
  const opticalBox = document.getElementById('cust-new-optical');
  const limitedBox = document.getElementById('cust-new-limited');
  const typeWrap = document.getElementById('cust-new-type-wrap');
  const modalBox = document.querySelector('#modal-add-customer .modal-box');
  const scroll = document.getElementById('cust-new-scroll');
  const optical = opticalEnabled() && window.OpticalProfile;
  if (limitedBox) limitedBox.classList.toggle('hidden', !!optical);
  if (typeWrap) typeWrap.classList.toggle('hidden', !optical);
  if (opticalBox) {
    if (optical) {
      opticalBox.classList.remove('hidden');
      opticalBox.innerHTML = window.OpticalProfile.formHtml();
      if (modalBox) modalBox.style.width = '720px';
      if (scroll) scroll.style.maxHeight = '62vh';
    } else {
      opticalBox.classList.add('hidden');
      opticalBox.innerHTML = '';
      if (modalBox) modalBox.style.width = '480px';
      if (scroll) scroll.style.maxHeight = '480px';
    }
  }
  const recvEl = document.getElementById('cust-new-receivable');
  if (recvEl) recvEl.value = '';
  const taxEl = document.getElementById('cust-new-tax');
  if (taxEl) taxEl.value = '';
  const limitEl = document.getElementById('cust-new-limit');
  if (limitEl) limitEl.value = '';
  const policyEl = document.getElementById('cust-new-policy');
  if (policyEl) policyEl.value = 'WARN';
  if (modalAddCustomer) modalAddCustomer.style.display = 'flex';
  const idEl = document.getElementById('cust-new-id');
  if (idEl) idEl.value = 'Auto-generated';
  if (api.pos.getNextCustomerNumber) {
    api.pos.getNextCustomerNumber().then((res) => {
      if (idEl && res?.data?.customerNumber) idEl.value = res.data.customerNumber;
    }).catch(() => {});
  }
  setTimeout(() => nameEl?.focus(), 50);
}

function createAddNewCustomerBtn(query) {
  const btn = document.createElement('div');
  btn.className = 'cust-item';
  btn.style.textAlign = 'center';
  btn.style.fontWeight = 'bold';
  btn.style.color = 'var(--brand)';
  btn.innerHTML = `+ Add "${query}" as New Customer`;
  btn.addEventListener('click', () => openAddCustomerModal(query));
  return btn;
}

document.getElementById('btn-add-customer-sale')?.addEventListener('click', () => {
  openAddCustomerModal(customerSearchInp?.value || '');
});

async function selectCustomer(c) {
  selectedCustomer = c;
  customerCreditInfo = null;
  customerSearchInp.value = c.name;
  customerDropdown.style.display = 'none';
  custCreditInfoCard.style.display = 'none';
  renderSelectedCustomerOptical(c);
  await refreshCustomerCreditInfo();
}

/** Load points / store credit / balance due for the selected customer into the cart card. */
async function refreshCustomerCreditInfo() {
  const cust = selectedCustomer;
  if (!cust?.id) return;
  try {
    const res = await api.pos.getCustomerCreditInfo(cust.id);
    if (selectedCustomer !== cust || !res?.success) return;
    customerCreditInfo = res.data;
    const info = res.data;
    const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    setText('cc-store-credit', pkr(info.storeCredit));
    setText('cc-owed', pkr(info.outstandingBalance));
    setText('cc-avail', info.availableCredit == null ? 'No limit' : pkr(info.availableCredit));
    custCreditInfoCard.style.display = 'block';
  } catch (err) {
    console.warn('[POS] customer balances unavailable', err);
  }
}

// Click anywhere closes autocomplete customer dropdown
document.addEventListener('click', (e) => {
  if (!customerSearchInp.contains(e.target) && !customerDropdown.contains(e.target)) {
    customerDropdown.style.display = 'none';
  }
});

// Add customer modal handling
document.getElementById('btn-add-customer-cancel').addEventListener('click', () => modalAddCustomer.style.display = 'none');
document.getElementById('btn-add-customer-no').addEventListener('click', () => modalAddCustomer.style.display = 'none');
document.getElementById('btn-add-customer-yes').addEventListener('click', async () => {
  const name = document.getElementById('cust-new-name').value.trim();
  const email = document.getElementById('cust-new-email').value.trim();
  const phone = document.getElementById('cust-new-phone').value.trim();
  const company = document.getElementById('cust-new-company').value.trim();
  const type = document.getElementById('cust-new-type')?.value || 'Individual';

  if (!name) {
    alert('Customer name is required!');
    return;
  }

  const receivableAmount = Number(document.getElementById('cust-new-receivable')?.value || 0) || 0;
  const payload = {
    name,
    email: email || undefined,
    phone: phone || undefined,
    company: company || undefined,
    companyName: company || undefined,
    customerType: type,
    receivableAmount
  };
  if (opticalEnabled() && window.OpticalProfile) {
    const opticalRoot = document.getElementById('cust-new-optical');
    if (opticalRoot) payload.opticalProfile = window.OpticalProfile.readForm(opticalRoot);
  } else {
    payload.taxId = document.getElementById('cust-new-tax')?.value.trim() || undefined;
    payload.creditLimit = Number(document.getElementById('cust-new-limit')?.value || 0) || 0;
    payload.creditPolicy = document.getElementById('cust-new-policy')?.value || 'WARN';
  }

  const res = await api.pos.createCustomer(payload);
  if (res?.success && res.data) {
    selectCustomer(res.data);
    modalAddCustomer.style.display = 'none';
  } else {
    alert(res?.message || 'Could not create customer');
  }
});

/** On-account ("Credit") tender — not store credit, which is the customer's own balance. */
function isCreditMethod(method) {
  const m = String(method || '').toLowerCase();
  return m.includes('credit') && !m.includes('store credit');
}

function isStoreCreditMethod(method) {
  return String(method || '').toLowerCase().includes('store credit');
}

function isPointsMethod(method) {
  const m = String(method || '').toLowerCase();
  return m.includes('loyalty') || m.includes('points');
}

function saleHasCredit() {
  return payments.some((p) => isCreditMethod(p.paymentMethod) && money(p.amount) > 0);
}

function canSellOnCredit(amount) {
  if (!selectedCustomer?.id) {
    alert('Select a customer first to sell on credit.');
    return false;
  }
  const limit = money(customerCreditInfo?.creditLimit);
  const available = money(customerCreditInfo?.availableCredit);
  if (limit > 0 && amount > available + 0.009) {
    const policy = String(customerCreditInfo?.creditPolicy || 'WARN').toUpperCase();
    if (policy === 'BLOCK') {
      alert(`Credit limit exceeded. Available: ${pkr(available)}`);
      return false;
    }
    if (policy !== 'ALLOW' && !confirm(`This takes ${selectedCustomer.name} over the credit limit (available ${pkr(available)}). Continue?`)) {
      return false;
    }
  }
  return true;
}

// ─── Customer wallet at checkout (store credit + loyalty points) ─────────────
function walletAmounts() {
  const p = { storeCredit: 0, pointsAmount: 0, points: 0 };
  payments.forEach((pmt) => {
    if (isStoreCreditMethod(pmt.paymentMethod)) p.storeCredit += money(pmt.amount);
    if (isPointsMethod(pmt.paymentMethod)) {
      p.pointsAmount += money(pmt.amount);
      p.points += money(pmt.points);
    }
  });
  return p;
}

/** Points earned = loyalty rule on what the customer actually paid (not on points/credit used). */
function loyaltyEarnedForSale(grandTotal) {
  if (!selectedCustomer?.id || !window.PosLoyalty) return 0;
  const used = walletAmounts();
  return window.PosLoyalty.earnFor(Math.max(0, grandTotal - used.storeCredit - used.pointsAmount));
}

/** Most the customer may pay with points on this bill, in currency. */
function maxPointsAmount(grandTotal) {
  if (!window.PosLoyalty || !customerCreditInfo) return 0;
  return window.PosLoyalty.maxRedeemAmount(money(customerCreditInfo.loyaltyPoints), grandTotal);
}

function syncPointsForPayment(pmt) {
  if (!isPointsMethod(pmt.paymentMethod) || !window.PosLoyalty) return;
  pmt.points = window.PosLoyalty.pointsForAmount(pmt.amount);
}

function renderCheckoutWallet() {
  const box = document.getElementById('checkout-wallet');
  if (!box) return;
  const info = customerCreditInfo;
  const loyalty = window.PosLoyalty ? window.PosLoyalty.get() : { enabled: false };
  if (!selectedCustomer?.id || !info) {
    box.style.display = 'none';
    return;
  }
  const totals = calculateTotals();
  const credit = money(info.storeCredit);
  const pts = money(info.loyaltyPoints);
  const maxPts = loyalty.enabled ? maxPointsAmount(totals.grandTotal) : 0;
  const earn = loyalty.enabled ? loyaltyEarnedForSale(totals.grandTotal) : 0;
  box.style.display = 'block';
  document.getElementById('checkout-wallet-info').innerHTML = `
    <span>Store credit <b>${pkr(credit)}</b></span>
    ${loyalty.enabled ? `<span>Points <b>${pts}</b>${pts ? ` ≈ ${pkr(window.PosLoyalty.pointsValue(pts))}` : ''}</span>` : ''}
    <span>Balance due <b>${pkr(info.outstandingBalance)}</b></span>`;
  const btnCredit = document.getElementById('btn-pay-store-credit');
  const btnPts = document.getElementById('btn-pay-points');
  const used = walletAmounts();
  btnCredit.disabled = credit <= 0 || used.storeCredit > 0;
  btnCredit.textContent = credit > 0 ? `Use store credit (${pkr(Math.min(credit, totals.grandTotal))})` : 'No store credit';
  btnPts.style.display = loyalty.enabled ? '' : 'none';
  btnPts.disabled = maxPts <= 0 || used.pointsAmount > 0;
  btnPts.textContent = maxPts > 0
    ? `Redeem ${window.PosLoyalty.pointsForAmount(maxPts)} pts (${pkr(maxPts)})`
    : (pts > 0 && loyalty.minRedeemPoints > pts ? `Min ${loyalty.minRedeemPoints} pts to redeem` : 'No points to redeem');
  document.getElementById('checkout-wallet-earn').textContent = earn > 0 ? `Customer earns ${earn} points on this sale` : '';
}

/** Put a wallet tender first and give the rest to the existing cash/card line. */
function applyWalletTender(method, amount, points) {
  if (!(amount > 0)) return;
  const totals = calculateTotals();
  const others = payments.filter((p) => p.paymentMethod !== method);
  const tender = { paymentMethod: method, amount: Math.round(amount * 100) / 100, reference: '' };
  if (points != null) tender.points = points;
  const remaining = Math.max(0, Math.round((totals.grandTotal - tender.amount - others
    .filter((p) => isStoreCreditMethod(p.paymentMethod) || isPointsMethod(p.paymentMethod))
    .reduce((n, p) => n + money(p.amount), 0)) * 100) / 100);
  const wallet = others.filter((p) => isStoreCreditMethod(p.paymentMethod) || isPointsMethod(p.paymentMethod));
  const rest = others.filter((p) => !isStoreCreditMethod(p.paymentMethod) && !isPointsMethod(p.paymentMethod));
  const main = rest[0] || { paymentMethod: 'Cash', amount: 0, reference: '' };
  main.amount = remaining;
  payments = [...wallet, tender, ...(remaining > 0 ? [main] : []), ...rest.slice(1)];
  focusedPaymentIndex = payments.length - 1;
  renderPaymentSplitRows();
  updateCheckoutChange();
}

document.getElementById('btn-pay-store-credit')?.addEventListener('click', () => {
  const totals = calculateTotals();
  const used = walletAmounts();
  const amount = Math.min(money(customerCreditInfo?.storeCredit), totals.grandTotal - used.pointsAmount);
  applyWalletTender('Store Credit', amount);
});

document.getElementById('btn-pay-points')?.addEventListener('click', () => {
  const totals = calculateTotals();
  const used = walletAmounts();
  const amount = Math.min(maxPointsAmount(totals.grandTotal), totals.grandTotal - used.storeCredit);
  applyWalletTender('Loyalty Points', amount, window.PosLoyalty.pointsForAmount(amount));
});

/** Wallet tenders must stay within the customer's balance and the program rules. */
function validateWalletTenders(grandTotal) {
  const used = walletAmounts();
  if ((used.storeCredit || used.pointsAmount) && !selectedCustomer?.id) {
    return 'Select a customer to use store credit or loyalty points.';
  }
  if (used.storeCredit > money(customerCreditInfo?.storeCredit) + 0.009) {
    return `Store credit available is only ${pkr(customerCreditInfo?.storeCredit)}.`;
  }
  if (used.pointsAmount > 0) {
    const max = maxPointsAmount(grandTotal);
    if (used.pointsAmount > max + 0.009) {
      return max > 0
        ? `Points can cover at most ${pkr(max)} of this bill.`
        : 'This customer has no redeemable points for this bill.';
    }
  }
  if (used.storeCredit + used.pointsAmount > grandTotal + 0.009) {
    return 'Store credit and points cannot be more than the bill total.';
  }
  return '';
}

function highlightPayQuick(method) {
  document.querySelectorAll('.pay-quick').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-method') === method);
  });
}

function cashReceivedStartAmount(method, grandTotal) {
  if (isAskCashReceived() && String(method || 'Cash').toLowerCase() === 'cash') return 0;
  return grandTotal;
}

function setCheckoutMethod(method) {
  const totals = calculateTotals();
  if (isCreditMethod(method) && !canSellOnCredit(totals.grandTotal)) return;
  payments = [{
    paymentMethod: method,
    amount: cashReceivedStartAmount(method, totals.grandTotal),
    reference: '',
  }];
  focusedPaymentIndex = 0;
  renderPaymentSplitRows();
  updateCheckoutChange();
}

function openCheckout(method) {
  if (!cart.length) return;
  const priceLines = document.getElementById('checkout-price-lines');
  priceLines.innerHTML = cart.map(item => `<label>
    <span>${escapeHtmlAttr(item.productName)}</span>
    <input type="number" aria-label="Unit price for ${escapeHtmlAttr(item.productName)}" min="0" step="0.01" value="${Number(item.unitPrice).toFixed(2)}">
  </label>`).join('');
  priceLines.querySelectorAll('input').forEach((input,index)=>bindSalePriceInput(input,cart[index],true));
  const totals = calculateTotals();
  if (isCreditMethod(method) && !canSellOnCredit(totals.grandTotal)) return;

  const custEl = document.getElementById('checkout-customer-label');
  if (custEl) custEl.textContent = selectedCustomer?.name || 'Walk-in Customer';
  document.getElementById('checkout-modal-total').textContent = `${pkr(totals.grandTotal)}`;

  const payMethod = method || 'Cash';
  payments = [{
    paymentMethod: payMethod,
    amount: cashReceivedStartAmount(payMethod, totals.grandTotal),
    reference: '',
  }];
  focusedPaymentIndex = 0;
  renderPaymentSplitRows();
  updateCheckoutChange();
  checkoutModalOverlay.style.display = 'flex';
  // Balances may have moved since the customer was picked (another sale, a return)
  if (selectedCustomer?.id) refreshCustomerCreditInfo().then(updateCheckoutChange);
  if (shouldAskCashReceived()) {
    setTimeout(() => {
      const inp = document.querySelector('.pay-amount-inp');
      if (inp) {
        inp.focus();
        inp.select();
      }
    }, 30);
  }
}

btnCheckoutTrigger.addEventListener('click', () => openCheckout('Cash'));
document.getElementById('btn-credit-sale-trigger')?.addEventListener('click', () => openCheckout('Credit'));
document.querySelectorAll('.pay-quick').forEach((btn) => {
  btn.addEventListener('click', () => setCheckoutMethod(btn.getAttribute('data-method')));
});

function renderPaymentSplitRows() {
  const container = document.getElementById('payments-split-list');
  container.innerHTML = '';

  payments.forEach((pmt, idx) => {
    const row = document.createElement('div');
    row.className = 'payment-row';
    const askCash = shouldAskCashReceived() && idx === 0;
    const amountVal = askCash && Number(pmt.amount) === 0 ? '' : Number(pmt.amount || 0).toFixed(2);
    row.innerHTML = `
      <select class="pay-method-sel" data-idx="${idx}" style="flex:1;">
        <option value="Cash" ${pmt.paymentMethod === 'Cash' ? 'selected' : ''}>Cash</option>
        <option value="Card" ${pmt.paymentMethod === 'Card' ? 'selected' : ''}>Card</option>
        <option value="Bank Transfer" ${pmt.paymentMethod === 'Bank Transfer' ? 'selected' : ''}>Bank Transfer</option>
        <option value="Mobile Wallet" ${pmt.paymentMethod === 'Mobile Wallet' ? 'selected' : ''}>Mobile Wallet</option>
        <option value="Cheque" ${pmt.paymentMethod === 'Cheque' ? 'selected' : ''}>Cheque</option>
        <option value="Credit" ${pmt.paymentMethod === 'Credit' ? 'selected' : ''}>Credit (on account)</option>
        ${selectedCustomer?.id ? `
        <option value="Store Credit" ${pmt.paymentMethod === 'Store Credit' ? 'selected' : ''}>Store Credit</option>
        ${window.PosLoyalty?.get().enabled ? `<option value="Loyalty Points" ${pmt.paymentMethod === 'Loyalty Points' ? 'selected' : ''}>Loyalty Points</option>` : ''}` : ''}
      </select>
      <input type="number" class="pay-amount-inp" data-idx="${idx}" value="${amountVal}" step="0.01" min="0" style="width:120px;" placeholder="${askCash ? 'Customer paid' : ''}" />
      ${payments.length > 1 ? `<button style="background:transparent;border:none;color:#ef4444;cursor:pointer;" class="btn-remove-pay" data-idx="${idx}">✕</button>` : ''}
    `;

    // Focus selector
    const amountInp = row.querySelector('.pay-amount-inp');
    amountInp.addEventListener('focus', () => {
      focusedPaymentIndex = idx;
    });

    amountInp.addEventListener('input', (e) => {
      pmt.amount = parseFloat(e.target.value) || 0;
      syncPointsForPayment(pmt);
      updateCheckoutChange();
    });

    row.querySelector('.pay-method-sel').addEventListener('change', (e) => {
      const method = e.target.value;
      if (isCreditMethod(method) && !canSellOnCredit(calculateTotals().grandTotal)) {
        e.target.value = pmt.paymentMethod;
        return;
      }
      pmt.paymentMethod = method;
      syncPointsForPayment(pmt);
      updateCheckoutChange();
    });

    if (payments.length > 1) {
      row.querySelector('.btn-remove-pay').addEventListener('click', () => {
        payments.splice(idx, 1);
        focusedPaymentIndex = 0;
        renderPaymentSplitRows();
        updateCheckoutChange();
      });
    }

    container.appendChild(row);
  });
}

document.querySelectorAll('[data-charge]').forEach(input => input.addEventListener('input', () => {
  const total = calculateTotals().grandTotal;
  document.getElementById('checkout-modal-total').textContent = pkr(total);
  if (payments.length === 1 && !shouldAskCashReceived()) {
    payments[0].amount = total;
    renderPaymentSplitRows();
  }
  updateCheckoutChange();
}));

function updateCheckoutChange() {
  const totals = calculateTotals();
  const paidTotal = payments.reduce((acc, p) => acc + p.amount, 0);
  const diff = paidTotal - totals.grandTotal;
  const credit = saleHasCredit();
  const askCash = shouldAskCashReceived();

  const label = document.getElementById('checkout-change-label');
  const value = document.getElementById('checkout-modal-change');
  const note = document.getElementById('checkout-credit-note');
  const tenderPanel = document.getElementById('checkout-cash-received-panel');
  const primary = payments[0]?.paymentMethod || 'Cash';
  highlightPayQuick(isCreditMethod(primary) ? 'Credit' : primary === 'Card' ? 'Card' : 'Cash');
  if (note) note.style.display = credit ? 'block' : 'none';
  if (tenderPanel) tenderPanel.classList.toggle('open', askCash && !credit);

  if (credit && diff >= -0.009) {
    label.textContent = 'On account:';
    value.textContent = `${pkr(totals.grandTotal)}`;
    value.style.color = '#0f766e';
  } else if (diff >= 0) {
    label.textContent = askCash ? 'Change / remaining:' : 'Change Due:';
    value.textContent = `${pkr(diff)}`;
    value.style.color = '#10b981';
  } else {
    label.textContent = askCash ? 'Still needed:' : 'Still Owed:';
    value.textContent = `${pkr(Math.abs(diff))}`;
    value.style.color = '#ef4444';
  }

  const billEl = document.getElementById('checkout-tender-bill');
  const recEl = document.getElementById('checkout-tender-received');
  const remainEl = document.getElementById('checkout-tender-remain');
  const remainLabel = document.getElementById('checkout-tender-remain-label');
  const remainBox = document.getElementById('checkout-tender-remain-box');
  renderCheckoutWallet();
  if (billEl) billEl.textContent = pkr(totals.grandTotal);
  if (recEl) recEl.textContent = pkr(paidTotal);
  if (remainEl) remainEl.textContent = pkr(Math.abs(diff));
  if (remainLabel) remainLabel.textContent = diff >= 0 ? 'Change' : 'Still needed';
  if (remainBox) remainBox.classList.toggle('owed', diff < 0);
}

// Add split payment line
document.getElementById('btn-add-split-payment').addEventListener('click', () => {
  const totals = calculateTotals();
  const paid = payments.reduce((acc, p) => acc + p.amount, 0);
  const remaining = Math.max(0, totals.grandTotal - paid);

  payments.push({ paymentMethod: 'Card', amount: remaining, reference: '' });
  focusedPaymentIndex = payments.length - 1;
  renderPaymentSplitRows();
  updateCheckoutChange();
});

// Set exact amount
document.getElementById('btn-checkout-set-exact').addEventListener('click', () => {
  const totals = calculateTotals();
  payments = [{ paymentMethod: payments[0]?.paymentMethod || 'Cash', amount: totals.grandTotal, reference: '' }];
  focusedPaymentIndex = 0;
  renderPaymentSplitRows();
  updateCheckoutChange();
});

// Keyboard helper click
const keyButtons = document.querySelectorAll('.keypad-btn');
keyButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    const char = btn.textContent.trim();
    const activeInp = document.querySelectorAll('.pay-amount-inp')[focusedPaymentIndex];
    if (!activeInp) return;

    let currentVal = activeInp.value;
    if (char === '⌫') {
      currentVal = currentVal.slice(0, -1);
    } else {
      if (currentVal === '0.00' || currentVal === '0') currentVal = '';
      currentVal += char;
    }

    activeInp.value = currentVal;
    payments[focusedPaymentIndex].amount = parseFloat(currentVal) || 0;
    updateCheckoutChange();
  });
});

document.getElementById('btn-checkout-close').addEventListener('click', () => {
  checkoutModalOverlay.style.display = 'none';
});

// Submit Complete Sale
document.getElementById('btn-checkout-submit').addEventListener('click', submitCompleteSale);

async function submitCompleteSale() {
  const totals = calculateTotals();
  const paidTotal = payments.reduce((acc, p) => acc + p.amount, 0);

  if (saleHasCredit() && !canSellOnCredit(totals.grandTotal)) return;

  const walletError = validateWalletTenders(totals.grandTotal);
  if (walletError) {
    alert(walletError);
    return;
  }
  payments.forEach(syncPointsForPayment);

  if (shouldAskCashReceived() && paidTotal <= 0) {
    alert('Enter how much the customer paid.');
    return;
  }

  if (totals.charges.shipping < 0 || totals.charges.packaging < 0) {
    alert('Shipping and packaging must be zero or more.');
    return;
  }
  if (paidTotal + 0.001 < totals.grandTotal) {
    alert(`Insufficient payment. Need ${pkr(totals.grandTotal)}, got ${pkr(paidTotal)}`);
    return;
  }

  if (submittingSale) return;
  const pricingModel = taxContext?.pricingModel || 'exclusive';

  const payload = {
    terminalId: activeShift.terminalId,
    locationId: currentLocationId() || undefined,
    shiftId: activeShift.id,
    isCredit: saleHasCredit(),
    additionalCharges: totals.charges,
    invoiceDetails: {
      transport: Object.fromEntries(Array.from(document.querySelectorAll('[data-transport]'), input =>
        [input.dataset.transport, input.value.trim()])),
      paymentMethod: payments.map(p => p.paymentMethod).join(' + '),
      previousBalance: customerCreditInfo?.outstandingBalance,
      availablePoints: customerCreditInfo?.loyaltyPoints,
      cashChange: Number(Math.max(0, paidTotal - totals.grandTotal).toFixed(2)),
    },
    customerName: selectedCustomer ? selectedCustomer.name : 'Walk-in Customer',
    customerPhone: selectedCustomer ? selectedCustomer.phone : null,
    customerEmail: selectedCustomer ? selectedCustomer.email : null,
    customerId: selectedCustomer ? selectedCustomer.id : null,
    items: cart.map(i => ({
      productId: i.isCustom ? null : i.productId,
      productName: i.productName,
      notes: i.description || i.lineNotes || i.notes || null,
      sku: i.sku,
      quantity: i.quantity,
      unitName: i.unitName || 'Pcs',
      conversionFactor: i.conversionFactor ?? i.salesConversionFactor ?? 1,
      salesConversionFactor: i.conversionFactor ?? i.salesConversionFactor ?? 1,
      productUnitId: i.productUnitId || null,
      allowFractionalQty: Boolean(i.allowFractionalQty),
      stockUnitName: i.stockUnitName || i.unitName || 'Pcs',
      unitPrice: i.unitPrice,
      discountPct: money(i.discount),
      taxRate: resolveTaxRate(i.taxRate),
      pricingModel,
      taxType: pricingModel === 'inclusive' ? 'Inclusive' : 'Exclusive',
      isCustom: i.isCustom
    })),
    payments: payments.map(p => ({
      paymentMethod: isCreditMethod(p.paymentMethod) ? 'Credit' : p.paymentMethod,
      amount: p.amount,
      reference: p.reference || '',
      ...(isPointsMethod(p.paymentMethod) ? { points: money(p.points) } : {}),
    })),
    subtotal: totals.netSubtotal,
    discountTotal: totals.orderDiscount,
    taxTotal: totals.taxTotal,
    grandTotal: totals.grandTotal,
    paidAmount: paidTotal,
    changeAmount: Math.max(0, paidTotal - totals.grandTotal),
    loyaltyEarned: loyaltyEarnedForSale(totals.grandTotal),
    cashierName: (cashierMetaEl?.textContent || '').replace('Cashier: ', '').trim(),
    notes: document.getElementById('invoice-note').value.trim()
  };

  const fingerprint = JSON.stringify(payload);
  if (pendingSaleRequest?.fingerprint !== fingerprint) {
    pendingSaleRequest = { fingerprint, id: crypto.randomUUID() };
  }
  let res;
  const checkout = document.getElementById('checkout-modal-overlay');
  submittingSale = true;
  checkout.inert = true;
  try {
    res = await api.pos.completeSale({ ...payload, id: pendingSaleRequest.id });
  } catch (error) {
    alert('Could not confirm this sale. Check Sales before retrying. ' + error.message);
    return;
  } finally {
    submittingSale = false;
    checkout.inert = false;
  }

  if (res?.success && res.data) {
    const saleData = res.data.sale || res.data;
    const snapItems = (Array.isArray(saleData?.items) && saleData.items.length ? saleData.items : cart).map((i) => ({
      ...i,
      productName: i.productName || i.name,
      quantity: Number(i.quantity) || 0,
      unitPrice: Number(i.unitPrice) || 0,
      discount: resolveTaxRate(i.discount),
      taxRate: resolveTaxRate(i.taxRate),
      lineTotal: i.lineTotal != null ? Number(i.lineTotal) : ((Number(i.quantity) || 0) * (Number(i.unitPrice) || 0)),
    }));

    // Restaurant takeaway / pay-now: allocate + print customer token with the sale.
    // Skip if sale already came from a kitchen ticket (token printed on Send to Kitchen).
    let checkoutTokenLabel = '';
    let pendingTokenPrint = null;
    if (isRestaurantPos && !payload.restaurantOrderId) {
      try {
        const tokenRes = await api.pos.allocateRestaurantToken();
        console.log('[token] checkout allocate', tokenRes);
        if (tokenRes?.success && tokenRes.data?.tokenNumber) {
          checkoutTokenLabel = tokenRes.data.tokenNumber;
          if (tokenRes.data.settings) cachedTokenDesign = { ...tokenRes.data.settings };
          const tokenLines = snapItems.map((i) => ({
            productId: i.productId || null,
            productName: i.productName,
            sku: i.sku || '',
            quantity: i.quantity,
            unitPrice: i.unitPrice,
            notes: i.lineNotes || '',
          }));
          pendingTokenPrint = {
            tokenNumber: checkoutTokenLabel,
            ticketNumber: saleData.invoiceNumber || saleData.orderNumber || '',
            tableLabel: document.getElementById('restaurant-table')?.value?.trim() || '',
            orderType: document.getElementById('restaurant-order-type')?.value || 'dine_in',
            notes: document.getElementById('restaurant-notes')?.value?.trim() || payload.notes || '',
            lines: tokenLines,
            itemCount: tokenLines.reduce((n, l) => n + Number(l.quantity || 0), 0),
            at: Date.now(),
            printCustomer: tokenRes.data.printCustomer !== false,
            // Sale checkout: customer token ONLY (once). Kitchen/KOT prints on Send to Kitchen.
            printKitchen: false,
            design: tokenRes.data.settings || cachedTokenDesign,
          };
        } else if (tokenRes?.code === 'TOKEN_DISABLED') {
          // Token flow intentionally OFF — receipt-only checkout is fine
          console.log('[token] skipped (disabled in Settings)');
        } else if (tokenRes && !tokenRes.success) {
          console.warn('[token] allocate skipped', tokenRes.message);
        }
      } catch (tokenErr) {
        console.warn('[token] checkout allocate skipped', tokenErr);
      }
    }

    checkoutModalOverlay.style.display = 'none';

    // If this was a recalled held sale, remove it from held queue
    if (heldSaleId) {
      try { await api.pos.deleteHeldSale(heldSaleId); } catch (_) { /* ignore */ }
      heldSaleId = null;
      try { void loadHeldSales(); } catch (_) { /* ignore */ }
    }

    // Clear cart immediately
    clearCartState();

    // Reflect only the confirmed movement. Saving the product would queue a second stock upload.
    for (const item of payload.items) {
      const product = products.find(p => p.id === item.productId);
      if (!product || product.trackInventory === false) continue;
      const delta = item.quantity * item.conversionFactor;
      for (const key of ['currentStock', 'availableStock']) {
        if (product[key] == null) continue;
        const next = Number(product[key]) - delta;
        product[key] = allowsNegativeStock() ? next : Math.max(0, next);
      }
    }
    renderProducts();

    openSaleReceipt(saleData, {
      items: snapItems,
      payments: saleData.payments || payload.payments,
      subtotal: saleData.subtotal ?? payload.subtotal,
      discountTotal: saleData.discountTotal ?? payload.discountTotal,
      taxTotal: saleData.taxTotal ?? payload.taxTotal,
      grandTotal: saleData.grandTotal ?? payload.grandTotal,
      paidAmount: saleData.paidAmount ?? paidTotal,
      changeAmount: payload.changeAmount,
      tokenNumber: checkoutTokenLabel || undefined,
      notes: payload.notes,
    });

    if (pendingTokenPrint) {
      lastSaleTokenPrint = pendingTokenPrint;
      // Print customer token right away (customer first). Print queue serializes with receipt.
      printRestaurantTokens(pendingTokenPrint);
      showToast(`Customer token ${checkoutTokenLabel} — printing…`, 'success');
    }
  } else {
    alert(res?.message || 'Completed sale API error');
  }
}

// ─── RECEIPT LAYOUT RENDERING ─────────────────────────────────────────────────
function buildLastSaleFromRecord(saleData, extras = {}) {
  const sourceItems = extras.items || saleData?.items || [];
  const items = sourceItems.map((i) => ({
    ...i,
    productName: i.productName || i.name,
    quantity: Number(i.quantity) || 0,
    unitPrice: Number(i.unitPrice) || 0,
    discount: Number(i.discount) || 0,
    taxRate: Number(i.taxRate) || 0,
    lineTotal:
      i.lineTotal != null ? Number(i.lineTotal) : (Number(i.quantity) || 0) * (Number(i.unitPrice) || 0),
  }));
  const subtotal =
    extras.subtotal ?? saleData.subtotal ??
    items.reduce((sum, i) => sum + (Number(i.lineTotal) || 0), 0);
  const grandTotal =
    extras.grandTotal ?? Number(saleData.grandTotal ?? saleData.totalAmount ?? subtotal);
  const payments = extras.payments || saleData?.payments || [];
  const paidAmount =
    extras.paidAmount ?? saleData.paidAmount ??
    payments.reduce((acc, p) => acc + Number(p.amount || 0), 0);

  return {
    ...saleData,
    items,
    payments,
    subtotal,
    discountTotal: extras.discountTotal ?? (Number(saleData.discountTotal) || 0),
    taxTotal: extras.taxTotal ?? (Number(saleData.taxTotal) || 0),
    grandTotal,
    totalAmount: grandTotal,
    paidAmount,
    changeAmount: extras.changeAmount ?? Math.max(0, paidAmount - grandTotal),
    cashierName:
      extras.cashierName ||
      (cashierMetaEl?.textContent || '').replace('Cashier: ', '') ||
      'Staff',
    terminalName: extras.terminalName || terminalBadgeEl?.textContent || '',
    createdAt: saleData.createdAt || new Date().toISOString(),
    notes: extras.notes ?? saleData.notes,
    receiptTitle: extras.receiptTitle,
    customerName: extras.customerName ?? saleData.customerName,
    loyaltyPoints: extras.loyaltyPoints ?? saleData.loyaltyEarned ?? saleData.loyaltyPoints ?? 0,
    tokenNumber: extras.tokenNumber ?? saleData.tokenNumber ?? '',
  };
}

async function openSaleReceipt(saleData, extras = {}) {
  lastSale = buildLastSaleFromRecord(saleData, extras);
  try {
    await syncReceiptSettingsFromWeb({ quiet: true });
  } catch {
    /* keep cached template */
  }
  renderReceipt();
  updateReceiptTokenBanner(lastSale?.tokenNumber);
  modalReceipt.style.display = 'flex';
  if (posSettings.autoPrintOnSale) {
    setTimeout(() => {
      document.getElementById('btn-receipt-print')?.click();
    }, 350);
  }
}

function updateReceiptTokenBanner(tokenNumber) {
  const banner = document.getElementById('receipt-token-banner');
  if (!banner) return;
  if (tokenNumber) {
    banner.classList.remove('hidden');
    banner.style.display = 'flex';
    banner.innerHTML = `<span>Customer token</span><b style="font-size:22px;letter-spacing:1px;">${escapeHtmlAttr(String(tokenNumber))}</b>
      <button type="button" class="btn-add-custom" id="btn-reprint-token" style="margin-left:auto;padding:6px 10px;font-size:12px;">Print token again</button>`;
    banner.querySelector('#btn-reprint-token')?.addEventListener('click', () => {
      if (lastSaleTokenPrint) {
        printRestaurantTokens({ ...lastSaleTokenPrint, printKitchen: false, printCustomer: true });
        showToast(`Printing token ${tokenNumber}`, 'success');
      } else {
        showToast('No token payload to reprint', 'error');
      }
    });
  } else {
    banner.classList.add('hidden');
    banner.style.display = 'none';
    banner.innerHTML = '';
  }
}

function saleInvoicePayload(sale) {
  return Object.assign({}, sale, {
    subtotal: sale.subtotal ?? calculateTotalsFor(sale),
    grandTotal: sale.totalAmount ?? sale.grandTotal ?? calculateTotalsFor(sale),
    paidAmount: sale.paidAmount ?? sale.amountPaid,
    changeAmount: sale.changeAmount || 0,
  });
}

function buildSaleReportHtml(sale) {
  if (!window.PosSalesLayout?.buildInvoiceHtml) return '';
  return window.PosSalesLayout.buildInvoiceHtml(
    saleInvoicePayload(sale),
    window.PosSalesLayout.loadLayout(),
    salePrintBranding()
  );
}

window.printA4Html = printA4Html;
async function printA4Html(html, title, copies = 1) {
  if (!html) {
    showToast('Report format unavailable', 'error');
    return false;
  }
  if (window.bisonDesktop?.print?.a4Html) {
    try {
      const res = await window.bisonDesktop.print.a4Html(html, window.PosSalesLayout.paperSize(), 'print', title, copies);
      if (res?.ok) return true;
      if (/cancel/i.test(String(res?.error || ''))) return false;
      showToast(res?.error || 'Report printing failed', 'error');
      return false;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    }
  }
  const w = window.open('', '_blank', 'width=900,height=720');
  if (!w) {
    showToast('Popup blocked. Please allow popups for this app.', 'error');
    return false;
  }
  w.document.write(html);
  w.document.close();
  w.document.title = title || 'A4 Report';
  w.focus();
  w.print();
  return true;
}

async function printSaleA4Report(sale) {
  return printA4Html(buildSaleReportHtml(sale), 'Invoice ' + (sale?.invoiceNumber || sale?.id || ''), sale?.printCopies);
}

function updateReceiptPrintUi() {
  const modalBox = document.querySelector('#modal-receipt .receipt-modal-box');
  const paper = document.getElementById('receipt-paper-box');
  const printBtn = document.getElementById('btn-receipt-print');
  const reportMode = salePrintMode() === 'report';
  modalBox?.classList.toggle('a4-preview', reportMode);
  paper?.classList.toggle('a4-preview', reportMode);
  if (printBtn) printBtn.textContent = reportMode ? 'Print Report · ' + window.PosSalesLayout.paperSize() : 'Print Receipt';
}

function renderReceipt() {
  const box = document.getElementById('receipt-paper-box');
  if (!lastSale) return;
  updateReceiptPrintUi();
  if (salePrintMode() === 'report') {
    const html = buildSaleReportHtml(lastSale);
    if (html) {
      box.innerHTML = '<iframe title="Sale report preview"></iframe>';
      const frame = box.querySelector('iframe');
      if (frame) frame.srcdoc = html;
      return;
    }
  }
  try {
    const tpl = window.PosReceipt
      ? window.PosReceipt.loadReceiptTemplate()
      : null;
    let t = tpl;
    const company = window.PosReceipt
      ? window.PosReceipt.resolveReceiptCompany(companyProfile, tpl)
      : (companyProfile || { name: 'BisonTechs POS', email: '', phone: '', address: {} });
    const s = saleInvoicePayload(lastSale);
    if (window.PosReceipt) {
      const html = window.PosReceipt.buildReceiptHtml(s, company, t);
      // Wrap with proper class for printReceiptNode
      box.innerHTML = '<div class="pos-receipt-paper">' + html + '</div>';
      return;
    }
  } catch (err) {
    console.error('[POS] renderReceipt error', err);
  }
  // Fallback (legacy) if PosReceipt is unavailable
  legacyRenderReceipt();
}

function legacyRenderReceipt() {
  const box = document.getElementById('receipt-paper-box');
  if (!lastSale) return;
  const company = companyProfile || {};
  const companyName =
    company.companyName ||
    company.company?.name ||
    company.organizationName ||
    company.name ||
    'POS';
  const addr = company.address || company.company?.address || company.businessDetails?.address || {};
  const dateStr = new Date(lastSale.createdAt || lastSale.orderDate || Date.now()).toLocaleString();
  let itemsHtml = '';
  lastSale.items.forEach(i => {
    const lineTotal = i.lineTotal || (i.unitPrice * i.quantity);
    itemsHtml += `<div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>${i.productName || i.name} x ${formatSellQty(i.quantity, i.unitName || 'Pcs')}</span><span>${pkr(lineTotal)}</span></div>`;
  });
  let paymentsHtml = '';
  lastSale.payments.forEach(p => {
    paymentsHtml += `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>Payment (${p.paymentMethod})</span><span>${pkr(p.amount)}</span></div>`;
  });
  const finalTax = Number(lastSale.taxTotal || 0);
  const grandTotal = Number(lastSale.totalAmount || lastSale.grandTotal || 0);
  const change = Number(lastSale.changeAmount || 0);
  box.innerHTML = `
    <div style="text-align:center;border-bottom:1px dashed #ccc;padding-bottom:12px;margin-bottom:12px;"><h3 style="margin:0;font-size:16px;">${companyName}</h3>
      <div style="font-size:11px;color:#555;margin-top:4px;">${addr.street || ''} ${addr.city || ''} ${addr.state || ''}<br/>Phone: ${company.phone || company.company?.phone || 'N/A'} | Email: ${company.email || company.company?.email || 'N/A'}</div></div>
    <div style="font-size:11px;border-bottom:1px dashed #ccc;padding-bottom:8px;margin-bottom:8px;"><b>Invoice:</b> ${lastSale.invoiceNumber || lastSale.orderNumber || 'Draft'}<br/><b>Date:</b> ${dateStr}<br/><b>Cashier:</b> ${lastSale.cashierName || 'Staff'}<br/><b>Customer:</b> ${lastSale.customerName || 'Walk-in Customer'}</div>
    <div style="border-bottom:1px dashed #ccc;padding-bottom:8px;margin-bottom:8px;">${itemsHtml}</div>
    <div style="border-bottom:1px dashed #ccc;padding-bottom:8px;margin-bottom:8px;font-size:11px;">
      <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><span>${pkr(lastSale.subtotal || grandTotal)}</span></div>
      ${lastSale.discountTotal > 0 ? `<div style="display:flex;justify-content:space-between;color:#d97706;"><span>Discount</span><span>-${pkr(lastSale.discountTotal)}</span></div>` : ''}
      ${finalTax > 0 ? `<div style="display:flex;justify-content:space-between;"><span>GST</span><span>${pkr(finalTax)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:bold;margin-top:4px;"><span>Total</span><span>${pkr(grandTotal)}</span></div></div>
    <div style="border-bottom:1px dashed #ccc;padding-bottom:8px;margin-bottom:8px;">${paymentsHtml}<div style="display:flex;justify-content:space-between;font-size:11px;font-weight:bold;margin-top:2px;"><span>Change Return</span><span>${pkr(change)}</span></div></div>
    <div style="text-align:center;font-size:10px;color:#777;margin-top:8px;">Thank you for shopping with us!</div>`;
}

function calculateTotalsFor(sale) {
  if (!sale || !Array.isArray(sale.items)) return 0;
  return sale.items.reduce((sum, i) => sum + (Number(i.lineTotal) || (Number(i.quantity || 0) * Number(i.unitPrice || 0))), 0);
}

document.getElementById('btn-receipt-close').addEventListener('click', () => modalReceipt.style.display = 'none');
document.getElementById('btn-receipt-new-sale').addEventListener('click', () => modalReceipt.style.display = 'none');
document.getElementById('btn-receipt-print').addEventListener('click', () => {
  try {
    if (salePrintMode() === 'report') {
      if (lastSale) void printSaleA4Report(lastSale).then(ok => {
        if (ok) modalReceipt.style.display = 'none';
      });
      return;
    }
    const receiptBox = document.getElementById('receipt-paper-box');
    const tpl = window.PosReceipt ? window.PosReceipt.loadReceiptTemplate() : { thermalPaperWidthMm: 80 };
    const widthMm = tpl.thermalPaperWidthMm || 80;
    
    if (window.PosReceipt && typeof window.PosReceipt.printReceiptNode === 'function') {
      window.PosReceipt.printReceiptNode(receiptBox, widthMm);
    } else {
      // Fallback to window.print()
      window.print();
    }
    // Close modal after print
    setTimeout(() => {
      modalReceipt.style.display = 'none';
    }, 1000);
  } catch (err) {
    console.error('[POS] Print error', err);
    window.print();
    setTimeout(() => {
      modalReceipt.style.display = 'none';
    }, 1000);
  }
});

document.getElementById('btn-receipt-email').addEventListener('click', () => {
  // Email feature not implemented in Electron - prompt() not supported
  showToast('Email feature not available in desktop app', 'info');
});

// ─── HOLD / HELD SALES ──────────────────────────────────────────────────────
function updateHeldBanner() {
  const banner = document.getElementById('cart-held-banner');
  if (!banner) return;
  banner.classList.toggle('visible', Boolean(heldSaleId));
}

function updateHeldBadge(count) {
  const badge = document.getElementById('held-count-badge');
  if (!badge) return;
  const n = Number(count) || 0;
  badge.textContent = String(n);
  badge.classList.toggle('hidden', n <= 0);
}

function heldSaleTotal(sale) {
  if (sale?.grandTotal != null) return Number(sale.grandTotal) || 0;
  const items = sale?.items || [];
  const subtotal = items.reduce((sum, i) => {
    const line = i.lineTotal != null
      ? Number(i.lineTotal)
      : (Number(i.quantity) || 0) * (Number(i.unitPrice) || 0);
    return sum + (Number.isFinite(line) ? line : 0);
  }, 0);
  return Math.max(0, subtotal - (Number(sale?.discountTotal) || 0) + (Number(sale?.taxTotal) || 0));
}

function clearCartState() {
  pendingSaleRequest = null;
  document.querySelectorAll('#invoice-extra input').forEach(input => { input.value = ''; });
  document.getElementById('invoice-extra').open = false;
  cart = [];
  selectedCustomer = null;
  customerCreditInfo = null;
  overallDiscount = 0;
  cartDiscountAmount = 0;
  heldSaleId = null;
  const discInp = document.getElementById('cart-discount-input');
  if (discInp) discInp.value = 0;
  if (customerSearchInp) customerSearchInp.value = '';
  if (custCreditInfoCard) custCreditInfoCard.style.display = 'none';
  renderSelectedCustomerOptical(null);
  updateHeldBanner();
  renderCartList();
}

async function loadHeldSales() {
  const listEl = document.getElementById('held-sales-list');
  if (listEl) {
    listEl.innerHTML = '<div class="held-empty"><div class="held-empty-icon">⏸️</div><p>Loading held sales…</p></div>';
  }
  try {
    const res = await api.pos.getHeldSales();
    heldSalesCache = Array.isArray(res?.data) ? res.data : [];
  } catch (err) {
    heldSalesCache = [];
    console.warn('[held] load failed', err);
  }
  updateHeldBadge(heldSalesCache.length);
  renderHeldSalesList();
}

function renderHeldSalesList() {
  const listEl = document.getElementById('held-sales-list');
  if (!listEl) return;

  if (!heldSalesCache.length) {
    listEl.innerHTML = `
      <div class="held-empty">
        <div class="held-empty-icon">⏸️</div>
        <p>No held sales</p>
        <p style="font-size:12px;margin-top:6px;">To park a cart, choose Sell → Hold Sale.</p>
      </div>`;
    return;
  }

  listEl.innerHTML = heldSalesCache.map((sale) => {
    const id = sale.id;
    const itemCount = sale.items?.length || 0;
    const when = sale.createdAt
      ? new Date(sale.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '—';
    const label = sale.invoiceNumber || String(id || '').slice(0, 12);
    const cust = sale.customerName || 'Walk-in Customer';
    return `
      <div class="held-sale-card" data-held-id="${id}">
        <div class="held-meta">
          <b>${label}</b>
          <span>${cust} · ${itemCount} item${itemCount === 1 ? '' : 's'} · ${when}</span>
        </div>
        <div class="held-right">
          <div class="held-amount">
            <b>${pkr(heldSaleTotal(sale))}</b>
            <small>Parked</small>
          </div>
          <button type="button" class="btn-recall" data-action="recall">Recall</button>
          <button type="button" class="btn-delete-held" data-action="delete">Delete</button>
        </div>
      </div>`;
  }).join('');

  listEl.querySelectorAll('.held-sale-card').forEach((card) => {
    const id = card.getAttribute('data-held-id');
    const sale = heldSalesCache.find((s) => String(s.id) === String(id));
    card.querySelector('[data-action="recall"]')?.addEventListener('click', () => {
      if (sale) recallHeldSale(sale);
    });
    card.querySelector('[data-action="delete"]')?.addEventListener('click', () => {
      if (sale) deleteHeldSaleById(sale.id);
    });
  });
}

function recallHeldSale(sale) {
  if (!sale?.items?.length) {
    showToast('Held sale has no items', 'error');
    return;
  }
  if (cart.length > 0 && !confirm('Replace the current cart with this held sale?')) {
    return;
  }

  cart = sale.items.map((item) => {
    const qty = Number(item.quantity) || 0;
    const unitPrice = Number(item.unitPrice) || 0;
    const discount = Number(item.discount) || 0;
    const taxRate = resolveTaxRate(item.taxRate);
    const lineTotal = item.lineTotal != null ? Number(item.lineTotal) : qty * unitPrice;
    const isCustom = !item.productId || item.sku === 'CUSTOM' || item.isCustom;
    return {
      productId: item.productId || `custom-${item.productName}-${unitPrice}`,
      productName: item.productName,
      sku: item.sku || (isCustom ? 'CUSTOM' : ''),
      isCustom: Boolean(isCustom),
      quantity: qty,
      unitPrice,
      manualPriceOverride: Boolean(item.manualPriceOverride),
      discount,
      taxRate,
      taxAmount: Number(item.taxAmount) || 0,
      lineTotal,
      currentStock: item.currentStock != null ? Number(item.currentStock) : qty,
      availableStock: item.availableStock != null ? Number(item.availableStock) : qty,
      unitName: item.unitName || 'Pcs',
      stockUnitName: item.stockUnitName || item.unitName || 'Pcs',
      salesConversionFactor: item.conversionFactor ?? item.salesConversionFactor ?? 1,
      conversionFactor: item.conversionFactor ?? item.salesConversionFactor ?? 1,
      allowFractionalQty: Boolean(item.allowFractionalQty) || Math.abs(qty - Math.round(qty)) > 1e-9,
      description: item.description || null,
      serialNumber: item.serialNumber || null,
      batchNumber: item.batchNumber || null,
      expiryDate: item.expiryDate || null,
    };
  });

  selectedCustomer = sale.customerId
    ? {
        id: sale.customerId,
        name: sale.customerName || 'Customer',
        phone: sale.customerPhone || null,
        email: sale.customerEmail || null,
      }
    : null;
  customerCreditInfo = null;
  heldSaleId = sale.id;
  overallDiscount = 0;
  cartDiscountAmount = Number(sale.discountTotal) || 0;
  discountMode = cartDiscountAmount > 0 ? 'amount' : 'pct';
  const modeEl = document.getElementById('cart-discount-mode');
  const discInp = document.getElementById('cart-discount-input');
  if (modeEl) modeEl.value = discountMode;
  if (discInp) discInp.value = cartDiscountAmount > 0 ? cartDiscountAmount : 0;
  if (customerSearchInp) customerSearchInp.value = selectedCustomer?.name || '';
  if (custCreditInfoCard) custCreditInfoCard.style.display = 'none';
  if (selectedCustomer?.id) refreshCustomerCreditInfo();

  updateHeldBanner();
  renderCartList();

  // Switch to Sell tab
  document.querySelector('.tab-btn[data-tab="sell"]')?.click();
  showToast('Held sale recalled into cart', 'success');
}

async function deleteHeldSaleById(id) {
  if (!id) return;
  if (!confirm('Delete this held sale?')) return;
  try {
    const res = await api.pos.deleteHeldSale(id);
    if (!res?.success) {
      showToast(res?.message || 'Could not delete held sale', 'error');
      return;
    }
    if (String(heldSaleId) === String(id)) {
      heldSaleId = null;
      updateHeldBanner();
    }
    await loadHeldSales();
    showToast('Held sale deleted', 'success');
  } catch (err) {
    showToast(err?.message || 'Could not delete held sale', 'error');
  }
}

btnHoldSaleTrigger.addEventListener('click', async () => {
  if (cart.length === 0) return;
  const totals = calculateTotals();

  // Re-parking an already-recalled held sale: replace the old park
  if (heldSaleId) {
    try { await api.pos.deleteHeldSale(heldSaleId); } catch (_) { /* ignore */ }
  }

  const payload = {
    terminalId: activeShift.terminalId,
    customerId: selectedCustomer?.id || null,
    customerName: selectedCustomer ? selectedCustomer.name : 'Walk-in Customer',
    customerPhone: selectedCustomer ? selectedCustomer.phone : null,
    customerEmail: selectedCustomer ? selectedCustomer.email : null,
    items: cart.map(i => ({
      productId: i.isCustom ? null : i.productId,
      productName: i.productName,
      sku: i.isCustom ? 'CUSTOM' : i.sku,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      manualPriceOverride: Boolean(i.manualPriceOverride),
      discount: i.discount,
      taxRate: i.taxRate,
      taxAmount: i.taxAmount || 0,
      lineTotal: i.lineTotal,
      unitName: i.unitName || 'Pcs',
      stockUnitName: i.stockUnitName || i.unitName || 'Pcs',
      conversionFactor: i.conversionFactor ?? i.salesConversionFactor ?? 1,
      salesConversionFactor: i.conversionFactor ?? i.salesConversionFactor ?? 1,
      allowFractionalQty: Boolean(i.allowFractionalQty),
      isCustom: Boolean(i.isCustom),
      description: i.description || null,
      serialNumber: i.serialNumber || null,
      batchNumber: i.batchNumber || null,
      expiryDate: i.expiryDate || null,
      currentStock: i.currentStock,
    })),
    subtotal: totals.subtotal,
    discountTotal: totals.discountTotal,
    taxTotal: totals.taxTotal,
    grandTotal: totals.grandTotal,
  };

  const res = await api.pos.holdSale(payload);
  if (res?.success) {
    clearCartState();
    await loadHeldSales();
    showToast('Sale parked. Recall it from the Held tab.', 'success');
  } else {
    alert(res?.message || 'Could not park sale');
  }
});

document.getElementById('btn-refresh-held')?.addEventListener('click', () => {
  loadHeldSales();
});

// ─── CLOSE SHIFT / CASH FLOW MODALS ───────────────────────────────────────────
document.getElementById('btn-trigger-close-shift').addEventListener('click', () => {
  document.getElementById('close-shift-actual-cash').value = '';
  document.getElementById('close-shift-notes').value = '';
  modalCloseShift.style.display = 'flex';
});

document.getElementById('btn-close-shift-cancel').addEventListener('click', () => modalCloseShift.style.display = 'none');
document.getElementById('btn-close-shift-no').addEventListener('click', () => modalCloseShift.style.display = 'none');
document.getElementById('btn-close-shift-yes').addEventListener('click', async () => {
  const actualStr = document.getElementById('close-shift-actual-cash').value;
  const notes = document.getElementById('close-shift-notes').value;

  if (!actualStr) {
    alert('Please enter counted cash in drawer!');
    return;
  }

  const actualCash = parseFloat(actualStr);
  const res = await api.pos.closeShift({ actualCash, notes });
  if (res?.success) {
    modalCloseShift.style.display = 'none';
    window.location.href = './shift.html';
  } else {
    alert(res?.message || 'Shift close failed');
  }
});

// Cash Flow
document.getElementById('btn-cash-flow').addEventListener('click', () => {
  document.getElementById('cash-flow-amount').value = '';
  document.getElementById('cash-flow-reason').value = '';
  modalCashFlow.style.display = 'flex';
});

document.getElementById('btn-cash-flow-cancel').addEventListener('click', () => modalCashFlow.style.display = 'none');
document.getElementById('btn-cash-flow-no').addEventListener('click', () => modalCashFlow.style.display = 'none');
document.getElementById('btn-cash-flow-yes').addEventListener('click', async () => {
  const type = document.getElementById('cash-flow-type').value;
  const amountStr = document.getElementById('cash-flow-amount').value;
  const reason = document.getElementById('cash-flow-reason').value.trim();

  if (!amountStr || parseFloat(amountStr) <= 0) {
    alert('Please enter valid amount!');
    return;
  }
  if (!reason) {
    alert('Please enter reason for transaction!');
    return;
  }

  const payload = {
    shiftId: activeShift.id,
    type,
    amount: parseFloat(amountStr),
    reason
  };

  const res = await api.pos.recordCashFlow(payload);
  if (res?.success) {
    alert('Cash entry recorded successfully!');
    modalCashFlow.style.display = 'none';
  } else {
    alert(res?.message || 'Failed to record entry');
  }
});

// Suspend shift
document.getElementById('btn-suspend-shift').addEventListener('click', async () => {
  if (!confirm('Are you sure you want to suspend this shift? You can resume later.')) return;
  const res = await api.pos.suspendShift(activeShift.id);
  if (res?.success) {
    window.location.href = './shift.html';
  } else {
    alert(res?.message || 'Failed to suspend shift');
  }
});

// Kick drawer
if (btnKickDrawer) {
  btnKickDrawer.addEventListener('click', () => {
    alert('Cash drawer kick command sent!');
  });
}

// ─── T2: RETURNS TAB (offline-first) ──────────────────────────────────────────
function returnLineKey(item) {
  return String(item?.productId || item?.productName || item?.name || '').trim().toLowerCase();
}

/** Refund the way the customer paid (retail standard), unless that tender can't be refunded. */
function defaultRefundMethod(sale) {
  const pays = Array.isArray(sale.payments) ? sale.payments : [];
  const main = pays.slice().sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))[0];
  const m = String(main?.paymentMethod || 'Cash').toLowerCase();
  if (m.includes('store credit') || m.includes('loyalty')) return 'Store Credit';
  if (m.includes('credit') || m.includes('on account')) return 'Credit to Account';
  if (m.includes('card')) return 'Card';
  if (m.includes('bank')) return 'Bank Transfer';
  return 'Cash';
}

async function renderReturnForm(sale, sourceLabel) {
  const wrap = document.getElementById('returns-list-wrap');
  const invNo = sale.invoiceNumber || sale.orderNumber || sale.id || '—';
  const saleId = sale.id || sale._id;
  const customerId = sale.customerId || sale.customer?.id || '';
  const customerName = sale.customerName || (sale.customer && sale.customer.name) || 'Walk-in Customer';

  // Cloud list rows can come without line items — fetch the full sale first.
  if (!(Array.isArray(sale.items) && sale.items.length) && saleId) {
    try {
      const full = await api.pos.getSale(saleId);
      if (full?.success && full.data?.items?.length) sale = { ...sale, ...full.data };
    } catch { /* keep what we have */ }
  }
  const items = Array.isArray(sale.items) ? sale.items : [];

  let summary = { returnedQty: {}, returnsCount: 0, refundedTotal: 0, loyaltyReversed: 0 };
  try {
    const res = await api.pos.getReturnSummary(saleId);
    if (res?.success && res.data) summary = res.data;
  } catch { /* first return */ }

  const lines = items.map((i) => {
    const sold = money(i.quantity);
    const already = money(summary.returnedQty?.[returnLineKey(i)]);
    const remaining = Math.max(0, Math.round((sold - already) * 1000) / 1000);
    return { item: i, sold, already, remaining };
  });
  const anyLeft = lines.some((l) => l.remaining > 0);
  const saleTotal = money(sale.grandTotal || sale.totalAmount) || lines.reduce((n, l) => n + l.sold * money(l.item.unitPrice), 0);
  const earned = Math.floor(money(sale.loyaltyEarned));
  const pointsLeftToReverse = Math.max(0, earned - money(summary.loyaltyReversed));
  const refundDefault = defaultRefundMethod(sale);
  const hasCustomer = Boolean(customerId);

  const methodOption = (value, label, enabled = true) =>
    `<option value="${value}" ${value === refundDefault ? 'selected' : ''} ${enabled ? '' : 'disabled'}>${label}</option>`;

  wrap.innerHTML = `
      <div class="ret-card">
        <div class="ret-head">
          <div>
            <div class="ret-inv">Invoice ${escapeHtmlAttr(invNo)}</div>
            <div class="ret-meta">
              ${escapeHtmlAttr(customerName)} · ${new Date(sale.orderDate || sale.createdAt || Date.now()).toLocaleString()} · Source: ${sourceLabel}
              ${summary.returnsCount ? ` · <b style="color:#b45309;">${summary.returnsCount} earlier return(s), ${pkr(summary.refundedTotal)} refunded</b>` : ''}
            </div>
          </div>
          <div class="ret-total"><span>Sale total</span><b>${pkr(saleTotal)}</b></div>
        </div>
        ${anyLeft ? '' : '<div class="ret-banner">Every item on this receipt has already been returned.</div>'}
        <table class="returns-table">
          <thead>
            <tr>
              <th>Item</th>
              <th style="text-align:right;">Sold</th>
              <th style="text-align:right;">Returned</th>
              <th style="text-align:right;">Unit price</th>
              <th style="text-align:center;">Return qty</th>
              <th style="text-align:right;">Refund</th>
            </tr>
          </thead>
          <tbody>
            ${lines.map((l, idx) => `
              <tr class="${l.remaining > 0 ? '' : 'ret-done'}">
                <td><b>${escapeHtmlAttr(l.item.productName || l.item.name || 'Item')}</b>${l.item.sku ? `<div class="ret-sku">${escapeHtmlAttr(l.item.sku)}</div>` : ''}</td>
                <td style="text-align:right;">${l.sold} ${escapeHtmlAttr(l.item.unitName || 'Pcs')}</td>
                <td style="text-align:right;">${l.already || '—'}</td>
                <td style="text-align:right;">${pkr(l.item.unitPrice)}</td>
                <td style="text-align:center;">
                  <div class="ret-qty">
                    <button type="button" class="ret-step" data-idx="${idx}" data-step="-1" ${l.remaining > 0 ? '' : 'disabled'}>−</button>
                    <input type="number" class="return-qty-inp" data-idx="${idx}" value="${l.remaining}" min="0" max="${l.remaining}" step="${l.item.allowFractionalQty ? '0.001' : '1'}" ${l.remaining > 0 ? '' : 'disabled'} />
                    <button type="button" class="ret-step" data-idx="${idx}" data-step="1" ${l.remaining > 0 ? '' : 'disabled'}>+</button>
                  </div>
                  <div class="ret-sku">of ${l.remaining} left</div>
                </td>
                <td style="text-align:right;font-weight:700;" class="ret-line-total" data-idx="${idx}">${pkr(l.remaining * money(l.item.unitPrice))}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        <div class="ret-actions-row">
          <button type="button" class="btn-nav-action ghost" id="btn-return-all" ${anyLeft ? '' : 'disabled'}>Return all</button>
          <button type="button" class="btn-nav-action ghost" id="btn-return-none" ${anyLeft ? '' : 'disabled'}>Clear</button>
          <div style="flex:1;"></div>
          <div class="ret-summary">
            <div>Items: <b id="ret-sum-qty">0</b></div>
            ${pointsLeftToReverse ? `<div>Points reversed: <b id="ret-sum-points">0</b></div>` : ''}
            <div class="ret-sum-total">Refund: <b id="ret-sum-total">${pkr(0)}</b></div>
          </div>
        </div>

        <div class="ret-options">
          <label>Refund method
            <select id="refund-method-select">
              ${methodOption('Cash', 'Cash')}
              ${methodOption('Card', 'Card')}
              ${methodOption('Bank Transfer', 'Bank Transfer')}
              ${methodOption('Store Credit', hasCustomer ? 'Store Credit (customer balance)' : 'Store Credit — needs a customer', hasCustomer)}
              ${methodOption('Credit to Account', hasCustomer ? 'Reduce amount owed (on account)' : 'On account — needs a customer', hasCustomer)}
            </select>
          </label>
          <label>Reason
            <select id="return-reason-select">
              <option value="Customer return">Customer return / changed mind</option>
              <option value="Defective item">Defective / damaged</option>
              <option value="Wrong item">Wrong item supplied</option>
              <option value="Overcharged">Overcharged</option>
              <option value="Other">Other</option>
            </select>
          </label>
          <label class="ret-restock"><input type="checkbox" id="return-restock" checked /> Put items back in stock</label>
        </div>

        <button class="btn-add-custom" id="btn-submit-refund" style="margin-top:14px;background-color:#ef4444;" ${anyLeft ? '' : 'disabled'}>Process Refund</button>
      </div>
    `;

  const qtyInputs = Array.from(wrap.querySelectorAll('.return-qty-inp'));
  const clampQty = (inp) => {
    const l = lines[Number(inp.dataset.idx)];
    let v = parseFloat(inp.value);
    if (!Number.isFinite(v) || v < 0) v = 0;
    if (v > l.remaining) v = l.remaining;
    if (!l.item.allowFractionalQty) v = Math.floor(v);
    return v;
  };
  const pointsToReverse = (refund) => {
    if (!pointsLeftToReverse || !(saleTotal > 0)) return 0;
    return Math.min(pointsLeftToReverse, Math.round(earned * (refund / saleTotal)));
  };
  const refresh = () => {
    let qtySum = 0;
    let refund = 0;
    qtyInputs.forEach((inp) => {
      const l = lines[Number(inp.dataset.idx)];
      const q = clampQty(inp);
      qtySum += q;
      refund += q * money(l.item.unitPrice);
      const cell = wrap.querySelector(`.ret-line-total[data-idx="${inp.dataset.idx}"]`);
      if (cell) cell.textContent = pkr(q * money(l.item.unitPrice));
    });
    document.getElementById('ret-sum-qty').textContent = String(Math.round(qtySum * 1000) / 1000);
    document.getElementById('ret-sum-total').textContent = pkr(refund);
    const pts = document.getElementById('ret-sum-points');
    if (pts) pts.textContent = String(pointsToReverse(refund));
    return refund;
  };
  document.getElementById('return-reason-select')?.addEventListener('change', (e) => {
    const restockBox = document.getElementById('return-restock');
    if (restockBox) restockBox.checked = e.target.value !== 'Defective item';
  });
  qtyInputs.forEach((inp) => {
    inp.addEventListener('input', refresh);
    inp.addEventListener('change', () => { inp.value = clampQty(inp); refresh(); });
  });
  wrap.querySelectorAll('.ret-step').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = qtyInputs.find((i) => i.dataset.idx === btn.dataset.idx);
      if (!inp) return;
      inp.value = Math.max(0, (parseFloat(inp.value) || 0) + Number(btn.dataset.step));
      inp.value = clampQty(inp);
      refresh();
    });
  });
  document.getElementById('btn-return-all')?.addEventListener('click', () => {
    qtyInputs.forEach((inp) => { inp.value = lines[Number(inp.dataset.idx)].remaining; });
    refresh();
  });
  document.getElementById('btn-return-none')?.addEventListener('click', () => {
    qtyInputs.forEach((inp) => { inp.value = 0; });
    refresh();
  });
  refresh();

  const submitBtn = document.getElementById('btn-submit-refund');
  submitBtn.addEventListener('click', async () => {
    const refundItems = [];
    qtyInputs.forEach((inp) => {
      const qty = clampQty(inp);
      if (qty <= 0) return;
      const l = lines[Number(inp.dataset.idx)];
      refundItems.push({
        productId: l.item.productId,
        productName: l.item.productName || l.item.name,
        sku: l.item.sku || '',
        quantity: qty,
        soldQuantity: l.sold,
        unitName: l.item.unitName || 'Pcs',
        unitPrice: money(l.item.unitPrice),
      });
    });

    if (refundItems.length === 0) {
      alert('Set a return quantity for at least one item.');
      return;
    }

    const refundMethod = document.getElementById('refund-method-select')?.value || 'Cash';
    const reason = document.getElementById('return-reason-select')?.value || 'Customer return';
    const restock = document.getElementById('return-restock')?.checked !== false;
    const refundTotal = refundItems.reduce((sum, r) => sum + r.unitPrice * r.quantity, 0);
    const loyaltyReversed = pointsToReverse(refundTotal);

    if (!confirm(`Refund ${pkr(refundTotal)} by ${refundMethod}?`)) return;

    const payload = {
      saleId,
      originalSaleId: saleId,
      invoiceNumber: invNo,
      customerId: customerId || null,
      customerName,
      items: refundItems,
      refundMethod,
      reason,
      restock,
      loyaltyReversed,
      cashierName: (cashierMetaEl?.textContent || '').replace('Cashier: ', '').trim(),
      type: 'RETURN',
    };

    submitBtn.disabled = true;
    const retRes = await api.pos.processReturn(payload);
    submitBtn.disabled = false;
    if (retRes?.success) {
      try {
        await loadLocalProducts();
      } catch (e) {
        console.warn('[returns] failed to refresh products:', e);
      }

      lastSale = {
        receiptTitle: 'RETURN RECEIPT',
        invoiceNumber: 'RET-' + String(invNo) + '-' + String(Date.now()).slice(-4),
        originalInvoice: invNo,
        createdAt: new Date().toISOString(),
        customerName,
        items: refundItems,
        subtotal: refundTotal,
        taxTotal: 0,
        discountTotal: 0,
        grandTotal: refundTotal,
        payments: [{ paymentMethod: refundMethod + ' Refund', amount: refundTotal }],
        paidAmount: refundTotal,
        changeAmount: 0,
        notes: [reason, loyaltyReversed ? `${loyaltyReversed} loyalty points reversed` : ''].filter(Boolean).join(' · '),
        status: 'RETURNED',
      };
      renderReceipt();
      modalReceipt.style.display = 'flex';
      wrap.innerHTML = `<div class="ret-ok">Refund of <b>${pkr(refundTotal)}</b> recorded (${escapeHtmlAttr(refundMethod)}). It will sync to the cloud on next sync.</div>`;
      loadReturnHistory();
    } else {
      alert(retRes?.message || 'Refund failed');
    }
  });
}

async function loadReturnHistory() {
  const wrap = document.getElementById('returns-history-wrap');
  if (!wrap) return;
  wrap.innerHTML = '<div style="color:var(--muted)">Loading returns history...</div>';

  try {
    const res = await api.pos.listLocalReturns();
    const list = res?.data?.returns || [];
    if (list.length === 0) {
      wrap.innerHTML = '<div style="color:var(--muted);font-size:14px;">No returns recorded yet.</div>';
      return;
    }

    let html = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <span style="font-size:13px;font-weight:600;color:var(--muted);">${list.length} return(s) in local queue</span>
        <button id="btn-delete-all-returns" style="padding:5px 12px;background:#ef4444;color:#fff;border:none;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">Delete All</button>
      </div>
      <table class="returns-table">
        <thead>
          <tr>
            <th>Return ID</th>
            <th>Orig Invoice</th>
            <th>Date</th>
            <th>Refunded Items</th>
            <th>Total Amount</th>
          </tr>
        </thead>
        <tbody>
    `;

    list.forEach(r => {
      const dateStr = new Date(r.createdAt || Date.now()).toLocaleString();
      const itemsStr = (r.items || []).map(i => `${i.productName || i.name} (${i.quantity})`).join(', ');
      const total = Number(r.refundAmount) || (r.items || []).reduce((sum, item) => sum + (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0), 0);
      html += `
        <tr>
          <td><span style="font-family:monospace;font-weight:700;">${r.id}</span></td>
          <td><b>${r.saleId || '—'}</b></td>
          <td>${dateStr}</td>
          <td><span style="font-size:12px;color:var(--muted);" title="${itemsStr}">${itemsStr}</span></td>
          <td style="font-weight:700;color:#ef4444;">-${pkr(total)}</td>
        </tr>
      `;
    });

    html += `
        </tbody>
      </table>
    `;
    wrap.innerHTML = html;

    document.getElementById('btn-delete-all-returns')?.addEventListener('click', async () => {
      if (!confirm(`Delete all ${list.length} queued return(s) from local storage? This cannot be undone.`)) return;
      const delRes = await api.pos.clearReturnsQueue();
      if (delRes?.success) {
        showToast('All local returns deleted.', 'success');
        loadReturnHistory();
      } else {
        showToast(delRes?.message || 'Delete failed', 'error');
      }
    });

  } catch (err) {
    wrap.innerHTML = `<div style="color:#ef4444;">Failed to load returns history: ${err.message || err}</div>`;
  }
}

function saleMatchesReturnScan(sale, scanned) {
  if (window.PosReceipt && typeof window.PosReceipt.saleMatchesReceiptScan === 'function') {
    return window.PosReceipt.saleMatchesReceiptScan(sale, scanned);
  }
  const n = (v) => String(v || '').trim().toLowerCase();
  const inv = String(scanned || '').trim();
  if (!inv || !sale) return false;
  return (
    n(sale.invoiceNumber) === n(inv) ||
    n(sale.orderNumber) === n(inv) ||
    n(sale.id) === n(inv) ||
    n(sale._id) === n(inv)
  );
}

async function searchReturnByCode(rawCode) {
  const inv = String(rawCode || '').trim();
  const searchInp = document.getElementById('return-search-invoice');
  if (searchInp) searchInp.value = inv;
  if (!inv) return;

  const wrap = document.getElementById('returns-list-wrap');
  if (!wrap) return;
  wrap.innerHTML = '<div style="color:var(--muted)">Searching transaction...</div>';

  // OFFLINE-FIRST: match full invoice OR receipt barcode digits (what Code128 prints).
  try {
    const local = await api.pos.listLocalSales();
    const localSales = local?.data?.sales || [];
    const localHit = localSales.find((s) => saleMatchesReturnScan(s, inv));
    if (localHit) {
      renderReturnForm(localHit, 'local');
      return;
    }
  } catch { /* local read failed — fall through */ }

  // Recent POS sales (synced) — same flexible barcode match
  try {
    const posRes = await api.pos.listSales('page=1&limit=100');
    const posSales = posRes?.data?.sales || posRes?.data || [];
    if (Array.isArray(posSales)) {
      const posHit = posSales.find((s) => saleMatchesReturnScan(s, inv));
      if (posHit) {
        renderReturnForm(posHit, 'cloud');
        return;
      }
    }
  } catch { /* ignore */ }

  // Cloud order search (full invoice / partial). Also try POS-L-<digits> if scan was numeric.
  const dig = inv.replace(/\D/g, '').replace(/^0+/, '');
  const queries = [inv];
  if (dig && dig !== inv) queries.push(dig);
  if (dig && !/^pos-l-/i.test(inv)) queries.push(`POS-L-${dig}`);

  for (const q of queries) {
    try {
      const res = await api.sales.getOrders({ search: q, limit: 25 });
      const rows = Array.isArray(res?.data)
        ? res.data
        : (res?.data?.orders || res?.data?.sales || []);
      if (!(res?.success && Array.isArray(rows) && rows.length)) continue;
      const hit = rows.find((s) => saleMatchesReturnScan(s, inv));
      if (hit) {
        renderReturnForm(hit, 'cloud');
        return;
      }
    } catch { /* try next query */ }
  }

  wrap.innerHTML = '<div style="color:#ef4444;">Transaction not found! Scan the receipt barcode or type the full invoice (e.g. POS-L-…).</div>';
}

document.getElementById('btn-scan-return').addEventListener('click', () => {
  if (typeof window.openCodeScanner === 'function') {
    window.openCodeScanner({
      title: 'Scan Receipt Barcode',
      onScan: (code) => {
        searchReturnByCode(code);
      },
    });
  } else {
    showToast('Scanner not available', 'error');
  }
});

// USB Scanner support - Enter submits the scanned code (do NOT clear before search)
const returnSearchInp = document.getElementById('return-search-invoice');
if (returnSearchInp) {
  returnSearchInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const code = returnSearchInp.value.trim();
      if (code.length > 0) searchReturnByCode(code);
    }
  });
}

// Auto-focus the input when Returns tab is opened
document.querySelector('.tab-btn[data-tab="returns"]')?.addEventListener('click', () => {
  setTimeout(() => {
    const searchInp = document.getElementById('return-search-invoice');
    if (searchInp) {
      searchInp.focus();
      searchInp.value = '';
    }
  }, 100);
});

document.getElementById('btn-search-return').addEventListener('click', async () => {
  const inv = document.getElementById('return-search-invoice').value.trim();
  await searchReturnByCode(inv);
});

function saleMoney(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
}

function saleFmt(n) {
  return pkr(n);
}

function saleCashier(sale) {
  const c = sale.shift?.cashier || sale.cashier || sale.createdBy || {};
  if (c.firstName || c.lastName) {
    return [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || 'Staff';
  }
  if (sale.cashierName) return sale.cashierName;
  if (sale.cashierId) return sale.cashierId;
  if (sale.userId) return sale.userId;
  return 'Staff';
}

function saleLineTotal(item) {
  if (item.lineTotal != null) return saleMoney(item.lineTotal);
  const line = (saleMoney(item.quantity || 1) * saleMoney(item.unitPrice));
  const disc = saleMoney(item.discount || 0);
  const taxRate = saleMoney(item.taxRate || 0);
  const net = line - (disc / 100) * line;
  const tax = net * (taxRate / 100);
  return net + tax;
}

function saleTotalOf(sale) {
  // Prefer an explicit grand total if the payload carries one
  const explicit = sale.grandTotal ?? sale.total ?? sale.totalAmount;
  if (['Cancelled', 'Voided', 'Held'].includes(sale.status)) return 0;
  if (explicit != null) return saleMoney(explicit);
  // Otherwise compute from line items (qty * unitPrice, minus discount, plus tax)
  const items = sale.items || [];
  if (items.length) return items.reduce((sum, i) => sum + saleLineTotal(i), 0);
  return saleMoney(sale.amount || sale.subtotal || 0);
}

function saleDateFormat(sale) {
  const ts = sale.createdAt || sale.created_at || sale.date || sale.orderDate;
  if (!ts) return '—';
  try { return new Date(ts).toLocaleString(); } catch { return '—'; }
}

function saleIsCredit(sale) {
  return (sale.payments || []).some((p) => isCreditMethod(p.paymentMethod))
    || String(sale.notes || '').toLowerCase().includes('credit sale');
}

// ─── Sales register filter state & helpers ────────────────────────────────────
let sales = [];
let salesFilter = { search: '', from: '', to: '' };
let salesSelectedIds = new Set();

let salesRegisterPage = 1;
let salesRegisterPageSize = 25;

const sr = id => document.getElementById(id);
const srPaths = {
  search:'M17 17l5 5 M19 10a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  chart:'M2 21V12h6v9zm6 0V8h6v13zm6 0V3h6v18z',
  refresh:'M21 4v6h-6 M21 10a9 9 0 1 0-1 7',
  printer:'M6 9V3h12v6 M6 17H2V9h20v8h-4 M6 14h12v7H6z M17 11.5h1',
  share:'M2 21Q4 9 13 8V3l9 9-9 8v-5Q7 15 2 21Z',
  more:'M12 4v1m0 6v1m0 6v1',
  filter:'M2 4h20l-8 9v8l-4-2v-6Z',
  gear:'M9 3l1-2h4l1 3 3 1 3 1 1 4-2 2 2 3-2 4h-4l-2 3h-4l-2-3H4l-2-4 2-3-2-3 2-4h4z M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0'
};
function srIcon(key,size=20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${key==='more'?4:2}" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${srPaths[key]}"/></svg>`;
}
const srMoneyFormat = new Intl.NumberFormat('en-PK',{maximumFractionDigits:2});
const srMoney = amount => 'Rs ' + srMoneyFormat.format(amount);
const srDate = sale => new Date(sale.createdAt || sale.created_at || sale.date || sale.orderDate);
const srFirm = sale => sale.company?.companyName || sale.company?.name || sale.companyName || companyProfile?.companyName || 'Current firm';
function srBalance(sale) {
  const paid = sale.amountPaid ?? sale.paidAmount ?? (sale.payments || [])
    .filter(p=>!isCreditMethod(p.paymentMethod)).reduce((sum,p)=>sum+saleMoney(p.amount),0);
  return Math.max(0,saleTotalOf(sale)-saleMoney(paid));
}
const srColumns = ['Date','Invoice no','Party Name','Transaction','Payment Type','Amount','Balance'];
const srFilters = new Map();
function srCells(s) {
  const mobile = /android|ios|mobile/i.test([s.source,s.deviceInfo?.platform,s.deviceInfo?.os].join(' '));
  return [srDate(s).toLocaleDateString('en-GB'),s.invoiceNumber || s.orderNumber || s.id,
    s.customerName || s.customer?.name || 'Cash Sale',
    ['Cancelled','Voided','Held'].includes(s.status) ? s.status : mobile ? 'Mobile POS Sale' : 'Sale',
    s.payments?.length ? salePayLabel(s) : s.paymentMethod || '—',srMoney(saleTotalOf(s)),srMoney(srBalance(s))];
}
function srOptions(id,read) {
  const select = sr(id), value = select.value;
  select.length = 1;
  for (const key of [...new Set(sales.map(read))].sort()) select.add(new Option(key,key));
  select.value = value;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}
function srPeriod() {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  const range = {
    'This Month':[new Date(y,m,1),new Date(y,m+1,0)],
    'Last Month':[new Date(y,m-1,1),new Date(y,m,0)],
    'Today':[now,now], 'This Year':[new Date(y,0,1),new Date(y,11,31)], 'All Dates':[]
  }[sr('sr-period').value];
  if (!range) return srFrom.focus();
  salesFilter.from = srFrom.value = range[0]?.toLocaleDateString('sv-SE') || '';
  salesFilter.to = srTo.value = range[1]?.toLocaleDateString('sv-SE') || '';
}
function srTrend(total) {
  const el = sr('sr-trend');
  el.replaceChildren();
  if (sr('sr-period').value !== 'This Month') return;
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  const from = new Date(y,m-1,1), to = new Date(y,m,1);
  const last = sales.filter(s=>srDate(s)>=from && srDate(s)<to && saleMatchesFilter(s,true))
    .reduce((n,s)=>n+saleTotalOf(s),0);
  const change = last ? Math.round((total-last)*100/last) : null;
  const badge = document.createElement('span');
  if (change<0) badge.className='down';
  badge.textContent = change==null ? (total ? 'New' : '—') : Math.abs(change)+'% '+(change<0?'↘':change>0?'↗':'');
  el.append(badge,'vs last month');
}
function srRefilter() {
  salesRegisterPage = 1;
  loadSalesRegister(false);
}
function srFilterColumn(button) {
  const index = Number(button.dataset.column);
  const pop = document.createElement('form');
  pop.popover = 'auto';
  pop.className = 'sr-pop';
  pop.innerHTML = '<input placeholder="Filter '+srColumns[index]+'"><button>Apply</button><button type="reset">Clear</button>';
  const input = pop.querySelector('input');
  input.value = srFilters.get(index) || '';
  pop.onsubmit = pop.onreset = event => {
    event.preventDefault();
    const value = event.type==='reset' ? '' : input.value.trim().toLowerCase();
    if (value) srFilters.set(index,value);
    else srFilters.delete(index);
    pop.hidePopover();
    srRefilter();
  };
  pop.ontoggle = event => { if (event.newState==='closed') pop.remove(); };
  document.body.append(pop);
  pop.showPopover();
  const box = button.getBoundingClientRect();
  pop.style.left = Math.max(4,Math.min(box.left,innerWidth-pop.offsetWidth-6))+'px';
  pop.style.top = Math.min(box.bottom+5,innerHeight-pop.offsetHeight-6)+'px';
  input.select();
}

function saleMatchesFilter(sale, ignoreDates = false) {
  if (sr('sr-user').value && sr('sr-user').value !== String(saleCashier(sale))) return false;
  if (sr('sr-firm').value && sr('sr-firm').value !== srFirm(sale)) return false;
  if (ignoreDates !== true) {
    const date = srDate(sale).toLocaleDateString('sv-SE');
    if (salesFilter.from && date < salesFilter.from || salesFilter.to && date > salesFilter.to) return false;
  }
  const term = salesFilter.search.toLowerCase().replace(/\s/g,'');
  if (!term && !srFilters.size) return true;
  const cells = srCells(sale);
  for (const [index,value] of srFilters) {
    if (!String(cells[index]).toLowerCase().includes(value)) return false;
  }
  return !term || [...cells,...(sale.items||[]).flatMap(i=>[i.productName || i.name,i.sku])]
    .some(v=>String(v||'').toLowerCase().replace(/\s/g,'').includes(term));
}

function saleItemsSummary(sale) {
  const items = sale.items || [];
  if (!items.length) return '—';
  if (items.length === 1) return items[0].productName || items[0].name || '1 item';
  const first = items[0].productName || items[0].name || 'Item';
  return `${first} +${items.length - 1}`;
}

function saleQtyTotal(sale) {
  return (sale.items || []).reduce((n, i) => n + saleMoney(i.quantity || 1), 0);
}

function saleCostOf(sale) {
  return (sale.items || []).reduce((n, i) => {
    const qty = saleMoney(i.quantity || 1);
    const cost = saleMoney(i.costPrice ?? i.cost ?? i.product?.costPrice) * (Number(i.conversionFactor) || 1);
    return n + qty * cost;
  }, 0);
}

function saleDiscountOf(sale) {
  return saleMoney(sale.discountTotal ?? sale.discount ?? 0);
}

function saleTaxOf(sale) {
  return saleMoney(sale.taxTotal ?? sale.tax ?? 0);
}

function saleProfitOf(sale) {
  if (['Cancelled', 'Voided', 'Held'].includes(sale.status)) return 0;
  return saleTotalOf(sale) - saleTaxOf(sale) - saleCostOf(sale);
}

function salePayLabel(sale) {
  if (saleIsCredit(sale)) return 'Credit';
  return (sale.payments || []).map((p) => p.paymentMethod).filter(Boolean).join(', ') || '—';
}

function renderSalesTable(list) {
  const listWrap = document.getElementById('sales-list-table');
  const pager = document.getElementById('sales-pagination');
  if (!listWrap) return;
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / salesRegisterPageSize));
  if (salesRegisterPage > pages) salesRegisterPage = pages;
  const start = (salesRegisterPage - 1) * salesRegisterPageSize;
  const pageRows = list.slice(start, start + salesRegisterPageSize);

  const allFilteredSelected = list.length > 0 && list.every((s) => salesSelectedIds.has(String(s.id)));
  const selectAll = document.getElementById('sales-select-all');
  if (selectAll) selectAll.checked = allFilteredSelected;
  const selectedCount = document.getElementById('sales-selected-count');
  if (selectedCount) selectedCount.textContent = String(salesSelectedIds.size);

  listWrap.innerHTML = `<table class="sales-register-table"><thead><tr>
    <th><input type="checkbox" title="Select page" id="sales-select-page" ${pageRows.length && pageRows.every(s=>salesSelectedIds.has(String(s.id)))?'checked':''}></th>
    ${srColumns.map((name,i)=>`<th><button data-column="${i}" class="${srFilters.has(i)?'active':''}" title="Filter ${name}">${srIcon('filter',14)}</button>${name}</th>`).join('')}
    <th>Actions</th></tr></thead><tbody>
    ${pageRows.map(s=>{
      const id = escapeHtmlAttr(s.id);
      return `<tr data-sale-id="${id}">
        <td><input class="sales-row-check" type="checkbox" title="Select invoice" data-id="${id}" ${salesSelectedIds.has(String(s.id))?'checked':''}></td>
        ${srCells(s).map((v,i)=>`<td class="${i>=5?'num':''}">${i===1?`<a class="sales-inv-link" href="#">${escapeHtmlAttr(v)}</a>`:escapeHtmlAttr(v)}</td>`).join('')}
        <td><button data-output="print" title="Print invoice">${srIcon('printer')}</button>
        <button data-output="share" title="Share invoice">${srIcon('share')}</button>
        <button data-more aria-haspopup="true" title="More actions">${srIcon('more')}</button></td></tr>`;
    }).join('')}</tbody></table>${total?'':'<div class="sales-empty">No sales match these filters.</div>'}`;
  listWrap.querySelectorAll('[data-column]').forEach(btn=>btn.onclick=()=>srFilterColumn(btn));
  if (pager) {
    const from = total ? start + 1 : 0;
    const to = Math.min(start + salesRegisterPageSize, total);
    pager.innerHTML = `
      <span>Showing ${from} to ${to} of ${total} entries</span>
      <div class="sales-pager-btns">
        <button type="button" data-sales-page="prev" ${salesRegisterPage <= 1 ? 'disabled' : ''}>Previous</button>
        <span class="sales-page-label">Page ${salesRegisterPage} / ${pages}</span>
        <button type="button" data-sales-page="next" ${salesRegisterPage >= pages ? 'disabled' : ''}>Next</button>
      </div>`;
    pager.querySelectorAll('[data-sales-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.salesPage === 'prev') salesRegisterPage = Math.max(1, salesRegisterPage - 1);
        else salesRegisterPage += 1;
        renderSalesTable(list);
      });
    });
  }

  listWrap.querySelectorAll('.sales-row-check').forEach((box) => {
    box.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('change', () => {
      const id = String(box.getAttribute('data-id') || '');
      if (box.checked) salesSelectedIds.add(id);
      else salesSelectedIds.delete(id);
      renderSalesTable(list);
    });
  });
  document.getElementById('sales-select-page')?.addEventListener('click', (e) => e.stopPropagation());
  document.getElementById('sales-select-page')?.addEventListener('change', (e) => {
    pageRows.forEach((s) => {
      const id = String(s.id);
      if (e.target.checked) salesSelectedIds.add(id);
      else salesSelectedIds.delete(id);
    });
    renderSalesTable(list);
  });

  listWrap.querySelectorAll('tr[data-sale-id]').forEach((row) => {
    row.addEventListener('click', event => {
      event.preventDefault();
      const more = event.target.closest('[data-more]');
      if (more) return saleActionMenu(more,pageRows.find(s=>String(s.id)===row.dataset.saleId));
      const action = event.target.closest('[data-output]')?.dataset.output;
      if (action) return outputSalesPdf([pageRows.find(s=>String(s.id)===row.dataset.saleId)],action);
      openSaleDetail(row.dataset.saleId);
    });
  });
  try { window.PosWhatsApp?.applyVisibility?.(); } catch (_) { /* ignore */ }
}

function selectedSalesRows() {
  return sales.filter((s) => salesSelectedIds.has(String(s.id)));
}

async function outputSalesPdf(rows, action, register = false, copies = 1) {
  if (!rows.length) {
    showToast('Select sales first', 'error');
    return false;
  }
  try {
    const name = register ? 'Sales-register' : rows.length === 1
      ? 'Invoice-' + rows[0].invoiceNumber : 'Invoices-' + rows.length;
    const html = register ? buildSalesReportHtml(rows, currentSalesReportRange())
      : window.PosSalesLayout.buildInvoicesHtml(rows, undefined, salePrintBranding());
    const phone = action.startsWith('whatsapp') && rows.length===1 ? rows[0].customerPhone || rows[0].customer?.phone : '';
    const result = await api.print.a4Html(html, window.PosSalesLayout.paperSize(), action, name, copies, phone);
    if (!result.ok && !/cancel/i.test(result.error)) showToast(result.error || 'PDF unavailable', 'error');
    if (result.saved) showToast(action === 'share' ? 'PDF saved. Share the selected file from its folder.' : 'PDF saved', 'success');
    return result.ok;
  } catch (error) {
    showToast(error.message, 'error');
    return false;
  }
}

function shareSalesOnWhatsApp(rows = selectedSalesRows()) {
  if (!rows.length) return showToast('Select sales first', 'error');
  return outputSalesPdf(rows,'whatsapp');
}

function saleActionMenu(anchor, sale) {
  const menu = document.createElement('div');
  menu.className = 'sr-pop sr-actions';
  menu.popover = 'auto';
  const actions = {
    Edit: () => editPostedSale(sale.id),
    Delete: () => deleteSale(sale.id),
    View: () => openSaleDetail(sale.id),
    'Open PDF': () => outputSalesPdf([sale], 'open'),
    Print: () => outputSalesPdf([sale], 'print'),
    Share: () => outputSalesPdf([sale], 'share'),
    ...(window.PosWhatsApp?.isEnabled()?{
      'WhatsApp PDF':()=>shareSalesOnWhatsApp([sale]),
      'WhatsApp image':()=>outputSalesPdf([sale],'whatsapp-image'),
    }:{}),
  };
  for (const [name,run] of Object.entries(actions)) {
    const button = document.createElement('button');
    button.textContent = name;
    if (name === 'Delete') button.className = 'danger';
    button.disabled = ['Delete','Edit'].includes(name) && sale.status !== 'Completed';
    button.onclick = () => { menu.hidePopover(); run(); };
    menu.append(button);
  }
  menu.ontoggle = e => { if (e.newState === 'closed') menu.remove(); };
  document.body.append(menu);
  menu.showPopover();
  const rect = anchor.getBoundingClientRect();
  menu.style.left = Math.max(5,rect.right-menu.offsetWidth)+'px';
  menu.style.top = (rect.bottom+menu.offsetHeight+6<innerHeight ? rect.bottom+4 : Math.max(5,rect.top-menu.offsetHeight-4))+'px';
  menu.querySelector('button:enabled').focus({preventScroll:true});
}

async function deleteSale(id) {
  if (!id) {
    alert('No sale selected for deletion.');
    return;
  }
  
  if (!confirm('Move this sale to the company Bin?')) return;
  
  try {
    const res = await api.pos.deleteSale(id);
    if (res?.success) {
      alert('Sale moved to Bin.');

      loadSalesRegister();
    } else {
      alert(res?.message || 'Failed to delete sale');
    }
  } catch (err) {
    alert('Error deleting sale: ' + err.message);
  }
}

function salesReportRows() {
  return sales.filter(saleMatchesFilter)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

function buildSalesReportHtml(rows, range) {
  return window.PosSalesLayout.buildReportHtml(rows, range, undefined, salePrintBranding());
}

function currentSalesReportRange() {
  return { from: salesFilter.from || '', to: salesFilter.to || '' };
}

function outputRegister(action) {
  const selected = selectedSalesRows();
  return selected.length ? outputSalesPdf(selected, action) : outputSalesPdf(salesReportRows(), action, true);
}

let registerRequest = 0;
async function loadSalesRegister(refresh = true) {
  const listWrap = document.getElementById('sales-list-table');
  if (!listWrap) return;
  try {
    if (refresh) {
      const request = ++registerRequest;
      sales = [];
      salesSelectedIds.clear();
      renderSalesTable([]);
      for (const key of ['count', 'total', 'profit', 'credit', 'paid']) {
        document.getElementById('sales-kpi-' + key).textContent = '—';
      }
      listWrap.textContent = 'Loading sales from the server…';
      const result = await api.pos.listSales();
      if (request !== registerRequest) return;
      if (!result?.success || !Array.isArray(result.data)) throw Error(result?.message || 'Could not load sales');
      sales = result.data;
      srOptions('sr-user',saleCashier);
      srOptions('sr-firm',srFirm);
    }

    // Apply search + date-range filters to the loaded sales.
    const visible = sales.filter(saleMatchesFilter);
    const ids = new Set(visible.map(s => String(s.id)));
    salesSelectedIds = new Set([...salesSelectedIds].filter(id => ids.has(id)));

    const total = visible.reduce((sum, s) => sum + saleTotalOf(s), 0);
    const profit = visible.reduce((sum, s) => sum + saleProfitOf(s), 0);
    const credit = visible.reduce((sum,s)=>sum+srBalance(s),0);
    sr('sales-kpi-paid').textContent = srMoney(total-credit);
    srTrend(total);
    document.getElementById('sales-kpi-count').textContent = String(visible.length);
    document.getElementById('sales-kpi-total').textContent = srMoney(total);
    const profitEl = document.getElementById('sales-kpi-profit');
    if (profitEl) profitEl.textContent = saleFmt(profit);
    document.getElementById('sales-kpi-credit').textContent = srMoney(credit);

    renderSalesTable(visible);
  } catch (err) {
    listWrap.textContent = (err.message || 'Could not load sales') + ' · Use Refresh to retry.';
  }
}

var localCatalog = [];
var localSuppliers = [];
let catTab = 'cats';
let catEditing = null;

async function refreshLocalSuppliers() {
  try {
    const suppRes = await api.catalog.listSuppliers();
    localSuppliers = Array.isArray(suppRes?.data) ? suppRes.data : [];
  } catch (err) {
    console.warn('[suppliers] refresh failed', err);
    localSuppliers = [];
  }
  return localSuppliers;
}
window.refreshLocalSuppliers = refreshLocalSuppliers;

function renderLocalCatalog() {
  const wrap = document.getElementById('cat-table');
  if (!wrap) return;
  const q = String(document.getElementById('cat-search')?.value || '').toLowerCase();
  const catThumb = (row) => {
    const img = row?.mainImage || row?.image || '';
    if (!img) return '📁';
    return `<img src="${escapeHtmlAttr(img)}" alt="" style="width:32px;height:32px;object-fit:cover;border-radius:8px;vertical-align:middle;" referrerpolicy="no-referrer" onerror="this.outerHTML='📁'" />`;
  };
  if (catTab === 'cats') {
    const rows = localCatalog.filter((c) => `${c.name} ${c.code} ${c.description}`.toLowerCase().includes(q));
    wrap.innerHTML = rows.length ? `<table class="returns-table"><thead><tr><th></th><th>Name</th><th>Code</th><th>Description</th><th>Subs</th><th style="width:100px;text-align:right;padding-right:24px;">Actions</th></tr></thead><tbody>${rows.map((c) => `<tr data-cat-row-id="${c.id}" style="cursor:pointer;">
        <td>${catThumb(c)}</td><td><b>${c.name}</b></td><td>${c.code || '—'}</td><td>${c.description || '—'}</td>
        <td>${(c.subCategories || []).length}</td>
        <td style="text-align:right;padding-right:20px;"><button type="button" class="icon-btn" data-edit-cat="${c.id}" title="Edit">✎</button> <button type="button" class="icon-btn del" data-del-cat="${c.id}" title="Delete">🗑</button></td>
      </tr>`).join('')
      }</tbody></table>` : '<div style="padding:24px;text-align:center;color:var(--muted);">No categories found</div>';
  } else {
    const rows = [];
    localCatalog.forEach((c) => (c.subCategories || []).forEach((s) => rows.push({ ...s, parentName: c.name, parentId: c.id })));
    const filtered = rows.filter((r) => `${r.name} ${r.code} ${r.parentName}`.toLowerCase().includes(q));
    wrap.innerHTML = filtered.length ? `<table class="returns-table"><thead><tr><th></th><th>Name</th><th>Code</th><th>Parent</th><th>Description</th><th style="width:100px;text-align:right;padding-right:24px;">Actions</th></tr></thead><tbody>${filtered.map((s) => `<tr data-sub-row-id="${s.id}" data-parent-id="${s.parentId}" style="cursor:pointer;">
        <td>${catThumb(s)}</td><td><b>${s.name}</b></td><td>${s.code || '—'}</td><td>${s.parentName}</td><td>${s.description || '—'}</td>
        <td style="text-align:right;padding-right:20px;"><button type="button" class="icon-btn" data-edit-sub="${s.id}" data-parent="${s.parentId}" title="Edit">✎</button> <button type="button" class="icon-btn del" data-del-sub="${s.id}" title="Delete">🗑</button></td>
      </tr>`).join('')
      }</tbody></table>` : '<div style="padding:24px;text-align:center;color:var(--muted);">No subcategories found</div>';
  }
}

async function loadLocalCatalog() {
  const res = await api.catalog.list();
  localCatalog = Array.isArray(res?.data) ? res.data : [];
  await refreshLocalSuppliers();
  renderLocalCatalog();
}

function setCatImagePreview(url) {
  const preview = document.getElementById('cat-f-image-preview');
  const img = document.getElementById('cat-f-image-preview-img');
  const value = String(url || '').trim();
  if (preview && img) {
    if (value) {
      img.src = value;
      preview.style.display = 'block';
    } else {
      img.removeAttribute('src');
      preview.style.display = 'none';
    }
  }
  const inp = document.getElementById('cat-f-image');
  if (inp && inp.value !== value) inp.value = value;
}

function openCatForm(kind, row) {
  catEditing = { kind, row };
  document.getElementById('cat-form-error').textContent = '';
  document.getElementById('cat-form-title').textContent = kind === 'cats' ? (row ? 'Edit Category' : 'Add Category') : (row ? 'Edit Subcategory' : 'Add Subcategory');
  document.getElementById('cat-parent-field').style.display = kind === 'subs' ? 'block' : 'none';
  document.getElementById('cat-f-parent').innerHTML = localCatalog.map((c) =>
    `<option value="${c.id}" ${c.id === (row?.categoryId || row?.parentId) ? 'selected' : ''}>${c.name}</option>`
  ).join('');
  document.getElementById('cat-f-name').value = row?.name || '';
  document.getElementById('cat-f-code').value = row?.code || '';
  document.getElementById('cat-f-desc').value = row?.description || '';
  setCatImagePreview(row?.mainImage || row?.image || '');
  document.getElementById('cat-overlay').style.display = 'flex';
}

function closeCatForm() {
  document.getElementById('cat-overlay').style.display = 'none';
  catEditing = null;
  setCatImagePreview('');
}

function initCatalogPanel() {
  document.querySelectorAll('.cat-subtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      catTab = btn.getAttribute('data-cat-tab');
      document.querySelectorAll('.cat-subtab').forEach((b) => b.classList.toggle('active', b === btn));
      document.getElementById('cat-add').textContent = catTab === 'cats' ? '+ Add Category' : '+ Add Subcategory';
      renderLocalCatalog();
    });
  });
  document.getElementById('cat-search')?.addEventListener('input', renderLocalCatalog);
  document.getElementById('cat-add')?.addEventListener('click', () => openCatForm(catTab, null));
  document.getElementById('cat-form-cancel')?.addEventListener('click', closeCatForm);
  document.getElementById('cat-form-no')?.addEventListener('click', closeCatForm);
  document.getElementById('cat-table')?.addEventListener('click', async (e) => {
    const editCat = e.target.closest('[data-edit-cat]');
    const delCat = e.target.closest('[data-del-cat]');
    const editSub = e.target.closest('[data-edit-sub]');
    const delSub = e.target.closest('[data-del-sub]');

    if (editCat) {
      openCatForm('cats', localCatalog.find((c) => c.id === editCat.getAttribute('data-edit-cat')));
      return;
    }
    if (delCat && confirm('Delete this category and its subcategories?')) {
      await api.catalog.deleteCategory(delCat.getAttribute('data-del-cat'));
      await loadLocalCatalog();
      loadCategories();
      return;
    }
    if (editSub) {
      const parent = localCatalog.find((c) => c.id === editSub.getAttribute('data-parent'));
      const row = (parent?.subCategories || []).find((s) => s.id === editSub.getAttribute('data-edit-sub'));
      openCatForm('subs', row);
      return;
    }
    if (delSub && confirm('Delete this subcategory?')) {
      await api.catalog.deleteSubcategory(delSub.getAttribute('data-del-sub'));
      await loadLocalCatalog();
      loadCategories();
      return;
    }

    // Row click fallback (open edit modal)
    const catRow = e.target.closest('[data-cat-row-id]');
    const subRow = e.target.closest('[data-sub-row-id]');
    if (catRow) {
      openCatForm('cats', localCatalog.find((c) => c.id === catRow.getAttribute('data-cat-row-id')));
    } else if (subRow) {
      const parent = localCatalog.find((c) => c.id === subRow.getAttribute('data-parent-id'));
      const row = (parent?.subCategories || []).find((s) => s.id === subRow.getAttribute('data-sub-row-id'));
      openCatForm('subs', row);
    }
  });
  document.getElementById('cat-f-image')?.addEventListener('input', (e) => {
    setCatImagePreview(e.target.value);
  });
  document.getElementById('cat-f-image-pick')?.addEventListener('click', () => {
    document.getElementById('cat-f-image-file')?.click();
  });
  document.getElementById('cat-f-image-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setCatImagePreview(reader.result);
    reader.readAsDataURL(file);
    e.target.value = '';
  });
  document.getElementById('cat-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('cat-f-name').value.trim();
    const code = document.getElementById('cat-f-code').value.trim();
    const description = document.getElementById('cat-f-desc').value.trim();
    const parentId = document.getElementById('cat-f-parent').value;
    const image = document.getElementById('cat-f-image')?.value?.trim() || '';
    if (!name) {
      document.getElementById('cat-form-error').textContent = 'Name is required';
      return;
    }
    const payload = { id: catEditing?.row?.id, name, code, description, image, mainImage: image };
    const res = catEditing?.kind === 'subs'
      ? await api.catalog.saveSubcategory({ ...payload, categoryId: parentId })
      : await api.catalog.saveCategory(payload);
    if (!res?.success) {
      document.getElementById('cat-form-error').textContent = res?.message || 'Save failed';
      return;
    }
    closeCatForm();
    await loadLocalCatalog();
    loadCategories();
  });
}

initCatalogPanel();

let localProducts = [];
let prodEditing = null;
let prodImages = [];

function pf(id) {
  return document.getElementById('pf-' + id);
}
function pfVal(id) {
  return String(pf(id)?.value || '').trim();
}
function pfNum(id) {
  const n = Number(pf(id)?.value);
  return Number.isFinite(n) ? n : 0;
}
function pfBool(id) {
  return !!pf(id)?.checked;
}
function setPf(id, value) {
  const el = pf(id);
  if (!el) return;
  if (['stockUnit','purchaseUnit','salesUnit'].includes(id) && value && ![...el.options].some(o=>o.value===value))
    el.add(new Option(value,value));
  if (el.type === 'checkbox') el.checked = !!value;
  else el.value = value == null ? '' : String(value);
  if (id === 'barcode' || id === 'qrCode') {
    void refreshProductCodePreviews();
  }
}

let _prodCodePreviewTimer = null;
async function refreshProductCodePreviews() {
  const codes = window.PosProductCodes;
  const bcEl = document.getElementById('pf-barcode-preview');
  const qrEl = document.getElementById('pf-qr-preview');
  if (!codes) {
    if (bcEl) bcEl.innerHTML = pfVal('barcode') ? `<b>${pfVal('barcode')}</b>` : '';
    if (qrEl) qrEl.innerHTML = pfVal('qrCode') ? `<b>${pfVal('qrCode')}</b>` : '';
    return;
  }
  if (bcEl) bcEl.innerHTML = codes.productBarcodeSvg(pfVal('barcode'), 340);
  if (!qrEl) return;
  refreshProductCodePreviews._tok = (refreshProductCodePreviews._tok || 0) + 1;
  const token = refreshProductCodePreviews._tok;
  // Debounce QR IPC while typing
  clearTimeout(_prodCodePreviewTimer);
  await new Promise((r) => {
    _prodCodePreviewTimer = setTimeout(r, 180);
  });
  if (token !== refreshProductCodePreviews._tok) return;
  qrEl.innerHTML = await codes.productQrSvg(pfVal('qrCode'), 148);
}
function firstVal(row, keys, fallback = '') {
  for (const key of keys) {
    const value = row?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return fallback;
}
function dateVal(value) {
  if (!value) return '';
  return String(value).slice(0, 10);
}
// Reuse the product controls so editing retains existing desktop-only metadata.
function setupItemSections() {
  const body=document.querySelector('#prod-form .prod-form-body');
  const pane=key=>body.querySelector('[data-pane="'+key+'"]');
  const group=(key,title,subtitle,fields)=>{
    const section=document.createElement('section');
    section.className='item-section';
    section.id='item-'+key;
    section.innerHTML='<div class="pf-span"><h3>'+title+'</h3><p>'+subtitle+'</p></div>';
    for (const field of fields) section.append(typeof field==='string'?pf(field).parentElement:field);
    body.append(section);
    return section;
  };
  const codes=document.createElement('details');
  codes.className='pf-span item-codes';
  codes.innerHTML='<summary>Barcode &amp; QR code</summary><div></div>';
  codes.lastElementChild.append(pf('barcode').parentElement,pf('qrCode').parentElement);
  const photo=pf('image-preview').parentElement;
  photo.querySelector('.pf-label').textContent='Product photo';
  const auto=document.createElement('button');
  auto.type='button';auto.id='pf-sku-auto';auto.textContent='Auto';auto.className='btn-nav-action ghost';
  const sku=pf('sku');
  const skuBox=document.createElement('div');
  skuBox.className='select-add';
  sku.before(skuBox);skuBox.append(sku,auto);
  group('basic','Basic Information','Name, SKU, item type and product photo',[
    photo,codes,'name',skuBox.parentElement,'productType',pf('item-type-wrap'),pf('optical-wrap'),pf('show-in-pos-wrap'),'description',
  ]);
  const profit=document.createElement('div');
  profit.id='pf-profit';profit.className='pf-span';
  const breakdown=document.createElement('div');
  breakdown.id='pf-price-breakdown';breakdown.className='pf-span';
  breakdown.style.cssText='padding:10px 12px;border-radius:10px;background:#f0f9ff;border:1px solid #bae6fd;font-size:12.5px;line-height:1.8;color:#0c4a6e;';
  breakdown.hidden=true;
  const minStock=pf('minimumStock').parentElement;
  minStock.classList.remove('pf-stock-fields');
  minStock.querySelector('label').textContent='Minimum Stock (Low-stock Alert)';
  group('pricing','Pricing & Stock','Cost per stock unit and selling price per sale unit',[
    pf('unitSummary').parentElement,'stockUnit','salesUnit','salesConversionFactor',pf('menu-sell-fields'),
    'costPrice','sellingPrice',breakdown,profit,'taxRate',pf('wholesaleEnabled').closest('.pf-span'),
    'currentStock',minStock,
  ]);
  const recipe=pane('recipe');
  recipe.className='item-section';recipe.id='item-recipe';body.append(recipe);
  const supplier=pf('supplier').parentElement;
  supplier.classList.add('pf-span');
  pf('category').closest('.select-add').parentElement.querySelector('label').textContent='Category';
  group('category','Category & Supplier','Classify the item and link a preferred supplier',[
    pf('category').closest('.select-add').parentElement,pf('subCategory').closest('.select-add').parentElement,supplier,
  ]);
  group('expiry','Expiry & Batch','Optional expiry date and batch tracking',[
    'hasExpiry','isExpiryManaged','expiryDate','batchNumber',
  ]);
  pf('expiryDate').parentElement.classList.remove('pf-span');
  pf('expiryDate').nextElementSibling.hidden=true;
  pf('hasExpiry').nextElementSibling.textContent='Track Expiry & Batch';
  pf('isExpiryManaged').nextElementSibling.textContent='Expiry Managed Alerts';
  body.querySelectorAll('.prod-pane input, .prod-pane select, .prod-pane textarea').forEach(el=>el.disabled=true);
  pf('costPrice').oninput=previewItemPricing;
}
function showProdTab(tabId) {
  const body=document.querySelector('#prod-form .prod-form-body');
  const panel=document.getElementById('item-'+tabId);
  if (!panel || tabId==='basic') body.scrollTop=0;
  else body.scrollTop+=panel.getBoundingClientRect().top-body.getBoundingClientRect().top-42;
}
function fillProductCats(selectedCat, selectedSub) {
  const catSel = pf('category');
  const subSel = pf('subCategory');
  if (!catSel || !subSel) return;
  catSel.innerHTML = `<option value="">Select category</option>` + localCatalog.map((c) =>
    `<option value="${c.id}" ${c.id === selectedCat ? 'selected' : ''}>${c.name}</option>`
  ).join('');
  const parent = localCatalog.find((c) => c.id === (selectedCat || catSel.value));
  const subs = parent?.subCategories || [];
  subSel.innerHTML = `<option value="">${catSel.value ? 'Select subcategory' : 'Select category first'}</option>` + subs.map((s) =>
    `<option value="${s.id}" ${s.id === selectedSub ? 'selected' : ''}>${s.name}</option>`
  ).join('');
  const addSub = document.getElementById('pf-add-subcategory');
  if (addSub) addSub.disabled = !catSel.value;
}

function fillProductSuppliers(selectedId, savedName = '') {
  const field = pf('supplier');
  field.value = String(selectedId || '');
  const supplier = localSuppliers.find(row => String(row.id || row._id) === field.value);
  pf('supplier-pick').textContent = supplier?.name || savedName || 'Select supplier…';
}

function previewItemPricing() {
  const unit=pfVal('salesUnit'), stock=pfVal('stockUnit'), factor=pfNum('salesConversionFactor');
  const wholesale=pfBool('wholesaleEnabled');
  pf('wholesaleFields').hidden=!wholesale;
  pf('wholesaleHint').textContent='Applies at '+(pfNum('minWholesaleQty') || '…')+' '+unit+' or more.';
  const retail=pfNum('sellingPrice'), cost=pfNum('costPrice'), profit=retail-cost*factor;
  pf('profit').textContent='Estimated Profit    '+pkr(profit)+' ('+(retail?profit/retail*100:0).toFixed(1)+'%)';
  pf('profit').classList.toggle('loss',profit<0);
  pf('profit').hidden=!retail;
  const breakdown=pf('price-breakdown');
  if (breakdown) {
    const parts=[];
    const convert=stock!==unit && factor>0;
    if (cost>0) {
      parts.push('<b>Cost</b>: '+pkr(cost)+' / '+stock+(convert ? ' = '+pkr(cost*factor)+' / '+unit : ''));
    }
    if (retail>0) {
      parts.push('<b>Sell</b>: '+pkr(retail)+' / '+unit+(convert ? ' = '+pkr(retail/factor)+' / '+stock : ''));
    }
    breakdown.innerHTML=parts.join('<br>');
    breakdown.hidden=!parts.length;
  }
  pf('costPrice').previousElementSibling.textContent='Cost / '+stock;
  pf('sellingPrice').previousElementSibling.textContent='Price / '+unit+' *';
  pf('currentStock').previousElementSibling.textContent='Current Stock ('+stock+')';
  pf('salesConversionFactor').parentElement.hidden=stock===unit;
  pf('salesConversionFactor').parentElement.classList.add('pf-span');
  pf('salesConversionFactor').previousElementSibling.textContent='1 '+unit+' equals how many '+stock+'?';
  if (isRestaurantPos && pfVal('itemType')==='MENU_ITEM') return;
  const product={stockUnitName:stock,salesUnitName:unit,salesConversionFactor:factor,sellingPrice:pfNum('sellingPrice')};
  const pack=ItemPricing.packaged(product);
  pf('price-unit-hint').textContent='Selling price per '+unit;
  pf('unitSummary').textContent=factor>0 ? '1 '+unit+' = '+factor+' '+stock+
    (pack?' · '+pkr(ItemPricing.piece(product).sellingPrice)+' / '+stock+' · '+pkr(product.sellingPrice)+' / '+unit:'') : 'Enter a conversion factor';
  pf('salesConversionFactor').readOnly=stock===unit;
}
function wireItemPricing() {
  for (const key of ['stockUnit','salesUnit','purchaseUnit']) {
    const select=pf(key);
    for (const unit of ItemPricing.itemUnits) {
      if (![...select.options].some(opt=>opt.value===unit)) select.add(new Option(unit,unit));
    }
  }
  pf('usePack').onclick=()=>{
    if (pfVal('stockUnit')!=='Pcs') {
      setPf('purchaseUnit','Pcs');
      setPf('purchaseConversionFactor',1);
    }
    setPf('stockUnit','Pcs');setPf('salesUnit','Pack');setPf('allowFractionalQty',false);
    setPf('salesConversionFactor','');pf('salesConversionFactor').focus();previewItemPricing();
  };
  let previousStock;
  pf('stockUnit').onfocus=()=>{previousStock=pfVal('stockUnit');};
  for (const key of ['stockUnit','salesUnit','purchaseUnit']) pf(key).onchange=()=>{
    if(key==='stockUnit' && previousStock===pfVal('salesUnit')) setPf('salesUnit',pfVal('stockUnit'));
    previousStock=pfVal('stockUnit');
    for (const type of ['sales','purchase']) {
      if (type==='purchase') {
        if (!prodEditing) { setPf('purchaseUnit',pfVal('stockUnit'));setPf('purchaseConversionFactor',1); }
        continue;
      }
      if (key!=='stockUnit' && key!==type+'Unit') continue;
      const value=ItemPricing.ratio(pfVal('stockUnit'),pfVal(type+'Unit'));
      setPf(type+'ConversionFactor',value===null?'':Number(value.toFixed(9)));
    }
    previewItemPricing();
  };
  for (const key of ['sellingPrice','salesConversionFactor','wholesaleEnabled','minWholesaleQty'])
    pf(key).addEventListener('input',previewItemPricing);
  pf('supplier-pick').onclick = async () => {
    const choice = await chooseItemSupplier(localSuppliers, pfVal('supplier'));
    if (!choice) return;
    const id = String(choice.id || choice._id || '');
    if (id && !localSuppliers.some(row => String(row.id || row._id) === id)) localSuppliers.push(choice);
    fillProductSuppliers(id, choice.name);
  };
}

const PROD_PAGE_SIZE = 50;
let prodListPage = 1;
const prodSelected = new Set();
let prodPageIds = [];

function renderProdBulkBar() {
  const bar = document.getElementById('prod-bulk-bar');
  if (!bar) return;
  const n = prodSelected.size;
  bar.style.display = n ? 'flex' : 'none';
  const count = document.getElementById('prod-bulk-count');
  if (count) count.textContent = `${n} selected`;
}

async function applyProdBulkStatus(isActive) {
  const ids = [...prodSelected];
  if (!ids.length) return;
  const btn = document.getElementById(isActive ? 'prod-bulk-activate' : 'prod-bulk-deactivate');
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  let ok = 0, failed = 0, pending = 0;
  for (const id of ids) {
    try {
      const result = await api.catalog.setProductStatus(id, isActive);
      if (result?.success) { ok += 1; if (result.data?.pending) pending += 1; }
      else failed += 1;
    } catch { failed += 1; }
  }
  if (btn) btn.disabled = false;
  prodSelected.clear();
  renderProdBulkBar();
  await afterProductChange();
  const note = pending ? ` · ${pending} saved locally (cloud sync pending)` : '';
  showToast(
    `${ok} item(s) ${isActive ? 'activated' : 'deactivated'}${failed ? ` · ${failed} failed` : ''}${note}`,
    failed ? 'error' : 'success',
  );
}

function filteredLocalProducts() {
  const q = String(document.getElementById('prod-search')?.value || '').trim();
  const status = document.getElementById('prod-status-filter')?.value || 'all';
  const category = document.getElementById('prod-category-filter')?.value || '';
  return (localProducts || []).filter((p) => {
    if (status !== 'all' && (p.isActive === false) !== (status === 'inactive')) return false;
    if (category && ![p.categoryId, p.subcategoryId || p.subCategoryId].includes(category)) return false;
    if (!q) return true;
    return matchesSmartSearch([
      p.name,
      p.sku,
      p.barcode,
      p.barcodeNumber,
      p.qrCode,
      p.qr_code,
      p.categoryName,
      p.subcategoryName,
      p.tags,
    ], q);
  });
}

function renderProdPagination(total) {
  const pager = document.getElementById('prod-pagination');
  if (!pager) return;
  const pages = Math.max(1, Math.ceil(total / PROD_PAGE_SIZE));
  if (prodListPage > pages) prodListPage = pages;
  if (prodListPage < 1) prodListPage = 1;
  const start = total ? (prodListPage - 1) * PROD_PAGE_SIZE : 0;
  const from = total ? start + 1 : 0;
  const to = Math.min(start + PROD_PAGE_SIZE, total);
  pager.innerHTML = `
      <span>Showing ${from} to ${to} of ${total} items · 50 per page</span>
      <div class="sales-pager-btns">
        <button type="button" data-prod-page="prev" ${prodListPage <= 1 ? 'disabled' : ''}>Previous</button>
        <span class="sales-page-label">Page ${prodListPage} / ${pages}</span>
        <button type="button" data-prod-page="next" ${prodListPage >= pages ? 'disabled' : ''}>Next</button>
      </div>`;
  pager.querySelectorAll('[data-prod-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.prodPage === 'prev') prodListPage = Math.max(1, prodListPage - 1);
      else prodListPage += 1;
      renderLocalProducts();
    });
  });
}

function renderLocalProducts() {
  const wrap = document.getElementById('prod-table');
  if (!wrap) return;
  const countEl = document.getElementById('prod-total-count');
  if (countEl) countEl.textContent = String((localProducts || []).length);
  const filtered = filteredLocalProducts();
  const pages = Math.max(1, Math.ceil(filtered.length / PROD_PAGE_SIZE) || 1);
  if (prodListPage > pages) prodListPage = pages;
  if (prodListPage < 1) prodListPage = 1;
  const start = (prodListPage - 1) * PROD_PAGE_SIZE;
  const rows = filtered.slice(start, start + PROD_PAGE_SIZE);
  prodPageIds = rows.map((p) => p.id);
  wrap.innerHTML = rows.length ? `<table class="returns-table"><thead><tr><th style="width:34px;"><input type="checkbox" id="prod-check-all" ${rows.every(p => prodSelected.has(p.id)) ? 'checked' : ''} aria-label="Select all on page"></th><th>Name</th><th>SKU</th><th>Barcode</th><th>Category</th><th>Price</th><th>Stock</th><th>Status</th><th style="width:100px;text-align:right;padding-right:24px;">Actions</th></tr></thead><tbody>${rows.map((p) => `<tr data-prod-row-id="${p.id}" style="cursor:pointer;">
      <td><input type="checkbox" data-prod-check="${escapeHtmlAttr(p.id)}" ${prodSelected.has(p.id) ? 'checked' : ''} aria-label="Select item"></td>
      <td><b>${p.name}</b></td>
      <td>${p.sku || '—'}</td>
      <td>${p.barcode || '—'}</td>
      <td>${p.subcategoryName || p.categoryName || '—'}</td>
      <td>${pkr(p.sellingPrice)}</td>
      <td>${Number(p.currentStock || 0)} ${escapeHtmlAttr(p.stockUnitName || p.stockUnit || 'Pcs')}<br>
        <small>${catalogUnitEquations([p]).filter(value => value.includes(' = ')).map(escapeHtmlAttr).join(' · ')}</small></td>
      <td>${p.isActive === false ? 'Inactive' : 'Active'}
        <button type="button" class="icon-btn" data-status-prod="${p.id}">${p.isActive === false ? 'Activate' : 'Deactivate'}</button>
      </td>
      <td style="text-align:right;padding-right:20px;"><button type="button" class="icon-btn" data-edit-prod="${p.id}" title="Edit">✎</button> <button type="button" class="icon-btn del" data-del-prod="${p.id}" title="Delete">🗑</button></td>
    </tr>`).join('')
    }</tbody></table>` : '<div style="padding:24px;text-align:center;color:var(--muted);">No items found</div>';
  renderProdPagination(filtered.length);
}

document.getElementById('prod-category-filter').addEventListener('change', () => {
  prodListPage = 1;
  renderLocalProducts();
});
const catalogUnitsView = bindCatalogUnits(document.getElementById('tab-units'));

document.getElementById('prod-status-filter')?.addEventListener('change', () => {
  prodListPage = 1;
  renderLocalProducts();
});

async function loadLocalProducts() {
  if (!localCatalog.length) {
    try { await loadLocalCatalog(); } catch (_) { /* ignore */ }
  }
  const res = await api.catalog.listProducts();
  localProducts = Array.isArray(res?.data) ? res.data : [];
  fillItemCategoryFilter(document.getElementById('prod-category-filter'), localProducts);
  renderLocalProducts();
}

async function afterProductChange() {
  await loadLocalProducts();
  try { await loadCategoryProducts(selectedCategoryId || 'All'); } catch (_) { /* ignore */ }
}

function openQuickAddItemModal() {
  document.getElementById('pos-quick-item-modal')?.remove();
  const units = (window.ItemPricing?.itemUnits || ItemPricing?.itemUnits || ['Pcs', 'Pack', 'Box', 'Kg', 'g', 'Litre', 'ml']);
  const unitOptions = units.map((u) => `<option value="${escapeHtmlAttr(u)}">${escapeHtmlAttr(u)}</option>`).join('');
  let photoData = '';

  const overlay = document.createElement('div');
  overlay.id = 'pos-quick-item-modal';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:20px;width:100%;max-width:420px;box-shadow:0 20px 50px rgba(0,0,0,0.25);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <h3 style="margin:0;font-size:18px;color:#0f172a;">Add Item</h3>
        <button type="button" id="qi-close" style="border:none;background:transparent;font-size:18px;cursor:pointer;color:#64748b;">✕</button>
      </div>
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;">
        <img id="qi-photo-img" alt="" style="width:56px;height:56px;border-radius:12px;object-fit:cover;border:1px solid #e2e8f0;display:none;" />
        <div id="qi-photo-ph" style="width:56px;height:56px;border-radius:12px;background:#f1f5f9;color:#64748b;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;border:1px dashed #cbd5e1;">Photo</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input type="file" id="qi-photo-file" accept="image/png,image/jpeg,image/webp" class="hidden" />
          <button type="button" id="qi-photo-btn" class="btn-add-customer-inline">Choose Photo</button>
          <button type="button" id="qi-photo-clear" class="btn-nav-action ghost" style="display:none;color:#dc2626;">Remove</button>
        </div>
      </div>
      <div style="display:grid;gap:10px;">
        <div>
          <label class="pf-label">Item Name *</label>
          <input id="qi-name" class="pf-input" placeholder="e.g. Mineral Water 500ml" />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <div>
            <label class="pf-label">Stock Unit</label>
            <select id="qi-stock-unit" class="pf-select">${unitOptions}</select>
          </div>
          <div>
            <label class="pf-label">Sale Unit</label>
            <select id="qi-sale-unit" class="pf-select">${unitOptions}</select>
          </div>
        </div>
        <div id="qi-factor-wrap" style="display:none;">
          <label id="qi-factor-label" class="pf-label">1 Sale Unit equals how many Stock Units?</label>
          <input id="qi-factor" type="number" min="0.001" step="any" class="pf-input" value="1" />
        </div>
        <div>
          <label class="pf-label">Selling Price *</label>
          <input id="qi-price" type="number" min="0.01" step="any" class="pf-input" placeholder="0.00" />
        </div>
      </div>
      <p id="qi-error" style="color:#dc2626;font-size:12px;margin:10px 0 0;display:none;"></p>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px;">
        <button type="button" id="qi-cancel" class="btn-nav-action ghost">Cancel</button>
        <button type="button" id="qi-save" class="btn-add-custom" style="padding:10px 20px;">Save Item</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const nameEl = overlay.querySelector('#qi-name');
  const stockEl = overlay.querySelector('#qi-stock-unit');
  const saleEl = overlay.querySelector('#qi-sale-unit');
  const factorWrap = overlay.querySelector('#qi-factor-wrap');
  const factorLabel = overlay.querySelector('#qi-factor-label');
  const factorEl = overlay.querySelector('#qi-factor');
  const priceEl = overlay.querySelector('#qi-price');
  const errEl = overlay.querySelector('#qi-error');
  const saveBtn = overlay.querySelector('#qi-save');
  const fileInp = overlay.querySelector('#qi-photo-file');
  const photoImg = overlay.querySelector('#qi-photo-img');
  const photoPh = overlay.querySelector('#qi-photo-ph');
  const photoClear = overlay.querySelector('#qi-photo-clear');

  stockEl.value = 'Pcs';
  saleEl.value = 'Pcs';

  function syncUnits(changed) {
    if (changed === 'stock' && stockEl.dataset.prev === saleEl.value) {
      saleEl.value = stockEl.value;
    }
    stockEl.dataset.prev = stockEl.value;
    const same = stockEl.value === saleEl.value;
    factorWrap.style.display = same ? 'none' : 'block';
    factorLabel.textContent = `1 ${saleEl.value} equals how many ${stockEl.value}?`;
    if (same) {
      factorEl.value = '1';
    } else {
      const r = ItemPricing.ratio(stockEl.value, saleEl.value);
      factorEl.value = r !== null ? String(Number(r.toFixed(9))) : '';
    }
  }
  stockEl.dataset.prev = 'Pcs';
  stockEl.addEventListener('change', () => syncUnits('stock'));
  saleEl.addEventListener('change', () => syncUnits('sale'));

  overlay.querySelector('#qi-photo-btn').addEventListener('click', () => fileInp.click());
  photoClear.addEventListener('click', () => {
    photoData = '';
    photoImg.style.display = 'none';
    photoImg.removeAttribute('src');
    photoPh.style.display = 'flex';
    photoClear.style.display = 'none';
  });
  fileInp.addEventListener('change', async () => {
    const file = fileInp.files?.[0];
    fileInp.value = '';
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      photoData = canvas.toDataURL('image/jpeg', 0.8);
      photoImg.src = photoData;
      photoImg.style.display = 'block';
      photoPh.style.display = 'none';
      photoClear.style.display = 'inline-flex';
    } catch (err) {
      errEl.textContent = err.message || 'Could not load image';
      errEl.style.display = 'block';
    }
  });

  const close = () => overlay.remove();
  overlay.querySelector('#qi-close').addEventListener('click', close);
  overlay.querySelector('#qi-cancel').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

  saveBtn.addEventListener('click', async () => {
    const name = nameEl.value.trim();
    const price = parseFloat(priceEl.value);
    const stockUnit = stockEl.value || 'Pcs';
    const salesUnit = saleEl.value || stockUnit;
    const factor = stockUnit === salesUnit ? 1 : parseFloat(factorEl.value);
    const showErr = (m) => { errEl.textContent = m; errEl.style.display = 'block'; };

    if (!name) return showErr('Item name is required.');
    if (!Number.isFinite(factor) || factor <= 0) return showErr('Enter a valid conversion factor.');
    if (!Number.isFinite(price) || price <= 0) return showErr('Selling price must be greater than zero.');

    errEl.style.display = 'none';
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    const stamp = Date.now();
    const payload = {
      name,
      sku: `POS-${stamp}`,
      productType: 'Finished Good',
      itemType: isRestaurantPos ? 'MENU_ITEM' : 'READY_ITEM',
      showInPos: true,
      isActive: true,
      trackInventory: false,
      costPrice: 0,
      sellingPrice: price,
      price,
      stockQuantity: 0,
      currentStock: 0,
      availableStock: 0,
      unit: stockUnit,
      stockUnit,
      stockUnitName: stockUnit,
      purchaseUnit: stockUnit,
      purchaseUnitName: stockUnit,
      purchaseConversionFactor: 1,
      salesUnit,
      salesUnitName: salesUnit,
      salesConversionFactor: factor,
      allowFractionalQty: isWeightLikeUnit(stockUnit) || isWeightLikeUnit(salesUnit),
      currency: 'PKR',
      images: photoData ? [photoData] : [],
      image: photoData || '',
    };
    try {
      const res = await api.catalog.saveProduct(payload);
      if (!res?.success) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Item';
        return showErr(res?.message || 'Failed to save item.');
      }
      close();
      await afterProductChange();
      showToast('Item saved', 'success');
    } catch (err) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Item';
      showErr(err.message || 'Failed to save item.');
    }
  });

  setTimeout(() => nameEl.focus(), 30);
}

document.getElementById('btn-add-item-sale')?.addEventListener('click', () => {
  openQuickAddItemModal();
});

// ─── Company Profile Tab ──────────────────────────────────────────────────────
let companyTabData = null;
let companyTabEditing = false;
let companyLogoDraft = '';

function renderCompanyLogoPreview(logo, name) {
  const img = document.getElementById('comp-logo-img');
  const fb = document.getElementById('comp-logo-fallback');
  if (!img || !fb) return;
  const v = String(logo || '').trim();
  if (v) {
    img.src = v;
    img.style.display = 'block';
    fb.style.display = 'none';
  } else {
    img.removeAttribute('src');
    img.style.display = 'none';
    fb.textContent = (String(name || 'C').trim()[0] || 'C').toUpperCase();
    fb.style.display = 'flex';
  }
}

function setCompanyEditMode(editing) {
  companyTabEditing = editing;
  for (const id of ['comp-name', 'comp-email', 'comp-phone', 'comp-website', 'comp-tax', 'comp-biztype', 'comp-address']) {
    const el = document.getElementById(id);
    if (el) el.disabled = !editing;
  }
  const show = (id, yes) => {
    const el = document.getElementById(id);
    if (el) el.style.display = yes ? (id === 'comp-save-row' ? 'flex' : 'inline-flex') : 'none';
  };
  show('comp-edit-btn', !editing);
  show('comp-cancel-btn', editing);
  show('comp-logo-pick', editing);
  show('comp-logo-clear', editing && !!companyLogoDraft);
  show('comp-save-row', editing);
}

function fillCompanyTabForm(c) {
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || ''; };
  const txt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val || '—'; };
  set('comp-name', c.name || c.companyName || '');
  set('comp-email', c.email || '');
  set('comp-phone', c.phone || '');
  set('comp-website', c.website || c.websiteLink || '');
  set('comp-tax', c.taxRegistrationNumber || '');
  set('comp-biztype', c.businessType || '');
  set('comp-address', typeof c.address === 'string' ? c.address : '');
  companyLogoDraft = String(c.logo || '').trim();
  txt('comp-head-name', c.name || c.companyName || 'Company');
  txt('comp-head-email', c.email || 'No company email');
  txt('comp-pos-mode', c.posMode || 'retail');
  txt('comp-plan', c.subscriptionPlan || '—');
  txt('comp-plan-status', c.subscriptionStatus || '—');
  renderCompanyLogoPreview(companyLogoDraft, c.name || c.companyName || 'C');
}

async function loadCompanyTab() {
  const msg = document.getElementById('comp-status-msg');
  if (msg) msg.textContent = '';
  setCompanyEditMode(false);
  // Opening the page is local-only. Cloud refresh is deliberately manual
  // through the Refresh button so the user controls when network data is read.
  companyTabData = companyProfile?.company || companyProfile || {};
  fillCompanyTabForm(companyTabData);
}

async function refreshCompanyTabFromCloud() {
  const btn = document.getElementById('comp-refresh-btn');
  const msg = document.getElementById('comp-status-msg');
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  if (msg) msg.textContent = 'Refreshing profile from cloud…';
  try {
    // Both endpoints are intentional. The first refreshes the signed-in user
    // profile and its logo, while the second refreshes the active company.
    const [profile, company] = await Promise.all([
      api.pos.getProfile(true),
      api.pos.getCurrentCompany(),
    ]);
    if (company?.success && company.data) {
      companyTabData = company.data;
      fillCompanyTabForm(companyTabData);
    }
    if (profile?.success && profile.data) {
      companyProfile = profile.data;
      window.__posCompanyProfile = companyProfile;
      applyCompanyBranding(companyProfile);
    }
    if (!company?.success && !profile?.success) throw new Error('Cloud refresh failed');
    if (msg) msg.textContent = 'Profile refreshed successfully.';
    showToast('Profile refreshed successfully', 'success');
  } catch (err) {
    if (msg) msg.textContent = err.message || 'Could not refresh profile.';
    showToast('Profile refresh failed. Please try again.', 'error');
  } finally {
    btn.disabled = false;
  }
}

(function wireCompanyTab() {
  const fileInp = document.getElementById('comp-logo-file');
  document.getElementById('comp-refresh-btn')?.addEventListener('click', refreshCompanyTabFromCloud);
  document.getElementById('comp-edit-btn')?.addEventListener('click', () => setCompanyEditMode(true));
  document.getElementById('comp-cancel-btn')?.addEventListener('click', () => {
    if (companyTabData) fillCompanyTabForm(companyTabData);
    setCompanyEditMode(false);
    const msg = document.getElementById('comp-status-msg');
    if (msg) msg.textContent = '';
  });
  document.getElementById('comp-logo-pick')?.addEventListener('click', () => fileInp?.click());
  document.getElementById('comp-logo-clear')?.addEventListener('click', () => {
    companyLogoDraft = '';
    renderCompanyLogoPreview('', document.getElementById('comp-name')?.value);
    setCompanyEditMode(true);
  });
  fileInp?.addEventListener('change', async () => {
    const file = fileInp.files?.[0];
    fileInp.value = '';
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      companyLogoDraft = canvas.toDataURL('image/jpeg', 0.8);
      renderCompanyLogoPreview(companyLogoDraft, document.getElementById('comp-name')?.value);
      setCompanyEditMode(true);
    } catch (err) {
      showToast(err.message || 'Could not read image', 'error');
    }
  });
  document.getElementById('comp-save-btn')?.addEventListener('click', async () => {
    const name = document.getElementById('comp-name')?.value.trim() || '';
    const msg = document.getElementById('comp-status-msg');
    if (!name) {
      if (msg) msg.textContent = 'Company name is required.';
      return;
    }
    if (msg) msg.textContent = 'Saving…';
    const payload = {
      name,
      email: document.getElementById('comp-email')?.value.trim() || '',
      phone: document.getElementById('comp-phone')?.value.trim() || '',
      website: document.getElementById('comp-website')?.value.trim() || '',
      taxRegistrationNumber: document.getElementById('comp-tax')?.value.trim() || '',
      businessType: document.getElementById('comp-biztype')?.value.trim() || '',
      address: document.getElementById('comp-address')?.value.trim() || '',
      logo: companyLogoDraft,
    };
    const res = await api.pos.updateCurrentCompany(payload);
    if (!res?.success) {
      if (msg) msg.textContent = res?.message || 'Failed to save company details.';
      return;
    }
    companyTabData = res.data || payload;
    companyProfile = {
      ...(companyProfile || {}),
      companyName: companyTabData.name || name,
      logo: companyTabData.logo ?? companyLogoDraft,
      company: companyTabData,
    };
    window.__posCompanyProfile = companyProfile;
    applyCompanyBranding(companyProfile);
    fillCompanyTabForm(companyTabData);
    setCompanyEditMode(false);
    if (msg) msg.textContent = 'Company details updated.';
    showToast('Company details updated', 'success');
  });
})();

// ─── Products page barcode scan ───────────────────────────────────────────────
(function wireProductBarcodeScan() {
  const scanInp = document.getElementById('prod-barcode-scan');
  const searchInp = document.getElementById('prod-search');
  if (!scanInp) return;

  function applyProductBarcode(code) {
    const trimmed = normalizeScanInput(code);
    if (!trimmed) return;
    // Push scanned value into the search field so renderLocalProducts() picks it up
    if (searchInp) {
      searchInp.value = trimmed;
      searchInp.dispatchEvent(new Event('input'));
    }
    // Flash the scan input green for feedback
    scanInp.value = '';
    scanInp.style.borderColor = '#22c55e';
    scanInp.style.background = '#f0fdf4';
    setTimeout(() => {
      scanInp.style.borderColor = '';
      scanInp.style.background = '#fff';
    }, 800);
  }

  // Enter key on the scan input
  scanInp.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    applyProductBarcode(scanInp.value);
  });

  // Clear search when scan field is cleared
  scanInp.addEventListener('input', () => {
    if (!scanInp.value.trim() && searchInp && searchInp.value) {
      searchInp.value = '';
      prodListPage = 1;
      renderLocalProducts();
    }
  });
})();

const PF_TEXT = [
  'name', 'sku', 'barcode', 'qrCode', 'productType', 'itemType', 'description', 'tags',
  'costPrice', 'sellingPrice', 'landingCost', 'currency', 'taxRate', 'taxType',
  'stockUnit', 'purchaseUnit', 'salesUnit', 'purchaseConversionFactor', 'salesConversionFactor',
  'currentStock', 'minimumStock', 'maximumStock',
  'brand', 'modelNumber', 'supplier', 'supplierSku', 'leadTime', 'reorderPoint',
  'rackLocation', 'zone', 'palletNumber', 'shelfNumber', 'storageCondition', 'tempMin', 'tempMax',
  'weight', 'weightUnit', 'length', 'width', 'height', 'dimensionUnit', 'color', 'size', 'material', 'finish',
  'expiryDate', 'manufacturingDate', 'batchNumber', 'shelfLife', 'bulkUnit', 'defaultBatchQuantity',
  'hsCode', 'countryOfOrigin', 'shippingClass', 'freightClass', 'stackingLimit', 'unNumber', 'handlingInstructions',
  'videoUrl', 'warrantyPeriod', 'warrantyUnit', 'returnDays', 'notes',
];
const PF_BOOL = [
  'isActive', 'hasExpiry', 'isBatchManaged', 'isSerialManaged', 'isExpiryManaged',
  'isBulkManaged', 'hasIndividualTracking', 'dangerousGoods', 'isReturnable', 'allowFractionalQty',
  'showInPos',
];

let recipeDraftRows = [];

function menuSoldByUnit() {
  return String(document.getElementById('pf-menuSoldBy')?.value || pfVal('salesUnit') || 'Pcs').trim() || 'Pcs';
}

function isWeightLikeUnit(unit) {
  const u = String(unit || '').toLowerCase();
  return ['kg', 'g', 'gram', 'grams', 'litre', 'liter', 'ltr', 'ml', 'karhai'].some((x) => u === x || u.includes(x));
}

function updateMenuPricePreview() {
  if (!isRestaurantPos || pfVal('itemType')!=='MENU_ITEM') return previewItemPricing();
  const hint = document.getElementById('pf-price-unit-hint');
  const preview = document.getElementById('pf-menu-price-preview');
  const unit = menuSoldByUnit();
  const price = pfNum('sellingPrice');
  if (hint) hint.textContent = `Price per ${unit}`;
  if (preview) {
    preview.textContent = Number.isFinite(price)
      ? `Price: ${pkr(price)} / ${unit}`
      : `Price: — / ${unit}`;
  }
}

function syncRestaurantProductFormUi() {
  const restaurant = !!isRestaurantPos;
  const itemTypeWrap = document.getElementById('pf-item-type-wrap');
  const showInPosWrap = document.getElementById('pf-show-in-pos-wrap');
  const recipeTab = document.getElementById('prod-tab-recipe');
  const menuSell = document.getElementById('pf-menu-sell-fields');
  if (itemTypeWrap) itemTypeWrap.style.display = restaurant ? 'block' : 'none';
  if (showInPosWrap) showInPosWrap.style.display = restaurant?'flex':'none';
  pf('track-wrap').style.display=restaurant?'none':'flex';
  const itemType = String(pfVal('itemType') || 'READY_ITEM').toUpperCase();
  const isMenu = restaurant && itemType === 'MENU_ITEM';
  document.getElementById('item-recipe').style.display=isMenu?'grid':'none';
  if (recipeTab) recipeTab.style.display = isMenu ? '' : 'none';
  if (menuSell) menuSell.style.display = isMenu ? 'block' : 'none';
  document.querySelectorAll('.pf-stock-fields').forEach((el) => {
    el.style.display = isMenu ? 'none' : '';
  });
  // Barcode block still useful for READY_ITEM; hide for MENU_ITEM in restaurant
  const barcodeBlock = document.getElementById('pf-barcode')?.closest('.pf-span');
  if (barcodeBlock && restaurant) barcodeBlock.style.display = isMenu ? 'none' : '';

  if (isMenu) {
    // Keep sold-by in sync with salesUnit used by POS cart
    const soldBy = document.getElementById('pf-menuSoldBy');
    const currentSales = pfVal('salesUnit') || 'Pcs';
    if (soldBy) {
      // Ensure option exists for legacy values
      if (currentSales && ![...soldBy.options].some((o) => o.value === currentSales)) {
        const opt = document.createElement('option');
        opt.value = currentSales;
        opt.textContent = currentSales;
        soldBy.appendChild(opt);
      }
      if (!soldBy.value || soldBy.value === 'Pcs') {
        // only force when empty-ish first open; prefer existing sales unit
        if (currentSales) soldBy.value = currentSales;
      }
    }
    const frac = document.getElementById('pf-menuAllowFractional');
    if (frac && !frac.dataset.userTouched) {
      frac.checked = pfBool('allowFractionalQty') || isWeightLikeUnit(menuSoldByUnit());
    }
    updateMenuPricePreview();
  } else {
    const hint = document.getElementById('pf-price-unit-hint');
    if (hint) hint.textContent = 'Price per piece / unit';
  }
}

function applyMenuSoldByToFormFields() {
  const unit = menuSoldByUnit();
  setPf('salesUnit', unit);
  setPf('stockUnit', unit);
  setPf('purchaseUnit', unit);
  setPf('salesConversionFactor', '1');
  setPf('purchaseConversionFactor', '1');
  const frac = document.getElementById('pf-menuAllowFractional');
  const allowFrac = frac ? !!frac.checked : isWeightLikeUnit(unit);
  setPf('allowFractionalQty', allowFrac);
  updateMenuPricePreview();
}

function ingredientOptionsHtml(selectedId) {
  const list = (localProducts || []).filter((p) => {
    const t = resolveItemType(p);
    return t === 'INGREDIENT' || t === 'READY_ITEM' || p.trackInventory !== false;
  });
  return `<option value="">Select ingredient…</option>` + list.map((p) =>
    `<option value="${escapeHtmlAttr(p.id)}" ${String(p.id) === String(selectedId || '') ? 'selected' : ''}>${escapeHtmlAttr(p.name || '')}</option>`
  ).join('');
}

function renderRecipeDraft() {
  const wrap = document.getElementById('recipe-items-list');
  const banner = document.getElementById('recipe-cost-banner');
  if (!wrap) return;
  if (!recipeDraftRows.length) {
    wrap.innerHTML = '<div style="color:var(--muted);font-size:12px;">No ingredients yet.</div>';
  } else {
    wrap.innerHTML = recipeDraftRows.map((row, idx) => `
      <div class="recipe-row" data-idx="${idx}" style="display:grid;grid-template-columns:1.6fr 0.7fr 0.6fr auto;gap:8px;align-items:center;">
        <select class="pf-select recipe-ing">${ingredientOptionsHtml(row.ingredientProductId)}</select>
        <input class="pf-input recipe-qty" type="number" min="0.0001" step="any" value="${escapeHtmlAttr(row.quantity || 1)}" placeholder="Qty" />
        <input class="pf-input recipe-uom" value="${escapeHtmlAttr(row.uom || 'Pcs')}" placeholder="UOM" />
        <button type="button" class="icon-btn recipe-del" title="Remove">🗑</button>
      </div>
    `).join('');
  }
  let cost = 0;
  recipeDraftRows.forEach((row) => {
    const ing = (localProducts || []).find((p) => String(p.id) === String(row.ingredientProductId));
    const unit = Number(ing?.costPrice || ing?.averageCost || 0);
    cost += unit * (Number(row.quantity) || 0);
  });
  if (banner) banner.textContent = `Recipe cost: ${pkr(cost)}`;
}

function readRecipeDraftFromDom() {
  const rows = [];
  document.querySelectorAll('#recipe-items-list .recipe-row').forEach((el) => {
    rows.push({
      ingredientProductId: el.querySelector('.recipe-ing')?.value || '',
      quantity: Number(el.querySelector('.recipe-qty')?.value) || 0,
      uom: el.querySelector('.recipe-uom')?.value || 'Pcs',
    });
  });
  recipeDraftRows = rows;
}

async function loadRecipeForProduct(productId) {
  recipeDraftRows = [];
  if (!productId || !api?.pos?.getRecipe) {
    renderRecipeDraft();
    return;
  }
  try {
    const res = await api.pos.getRecipe(productId);
    const items = res?.data?.items || [];
    recipeDraftRows = items.map((it) => ({
      ingredientProductId: it.ingredientProductId,
      quantity: it.quantity,
      uom: it.uom || 'Pcs',
    }));
  } catch (_) { /* offline / missing */ }
  renderRecipeDraft();
}

async function saveRecipeForProduct(productId) {
  if (!productId || !api?.pos?.saveRecipe) return;
  readRecipeDraftFromDom();
  const items = recipeDraftRows.filter((r) => r.ingredientProductId && Number(r.quantity) > 0);
  await api.pos.saveRecipe(productId, { items });
}

function renderProdImages() {
  const wrap = document.getElementById('pf-image-preview');
  if (!wrap) return;
  wrap.innerHTML = '';
  prodImages.forEach((url, idx) => {
    const box = document.createElement('div');
    box.className = 'pf-img';
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Product';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '✕';
    btn.addEventListener('click', () => {
      prodImages.splice(idx, 1);
      renderProdImages();
    });
    box.appendChild(img);
    box.appendChild(btn);
    wrap.appendChild(box);
  });
}

function addProdImage(url) {
  const value = String(url || '').trim();
  if (!value || prodImages.includes(value) || prodImages.length >= 5) return;
  prodImages.push(value);
  renderProdImages();
}

function addCustomRow(name = '', value = '') {
  const wrap = document.getElementById('pf-custom-rows');
  if (!wrap) return;
  const row = document.createElement('div');
  row.className = 'pf-custom-row';
  const nameInput = document.createElement('input');
  nameInput.className = 'pf-input pf-custom-name';
  nameInput.placeholder = 'Attribute name';
  nameInput.value = name;
  const valueInput = document.createElement('input');
  valueInput.className = 'pf-input pf-custom-value';
  valueInput.placeholder = 'Value';
  valueInput.value = value;
  const del = document.createElement('button');
  del.type = 'button';
  del.textContent = '✕';
  del.addEventListener('click', () => row.remove());
  row.appendChild(nameInput);
  row.appendChild(valueInput);
  row.appendChild(del);
  wrap.appendChild(row);
}

function collectCustomFields() {
  return Array.from(document.querySelectorAll('#pf-custom-rows .pf-custom-row')).map((row) => ({
    name: row.querySelector('.pf-custom-name')?.value.trim() || '',
    value: row.querySelector('.pf-custom-value')?.value.trim() || '',
  })).filter((item) => item.name || item.value);
}

function resetProdForm() {
  PF_TEXT.forEach((id) => setPf(id, ''));
  PF_BOOL.forEach((id) => setPf(id, false));
  setPf('isActive', true);
  setPf('isReturnable', true);
  setPf('productType', 'Finished Good');
  setPf('itemType', isRestaurantPos ? 'MENU_ITEM' : 'READY_ITEM');
  setPf('showInPos', true);
  setPf('currency', 'PKR');
  setPf('taxType', taxContext?.pricingModel === 'inclusive' ? 'Inclusive' : 'Exclusive');
  setPf('taxRate', taxContext?.enabled ? resolveTaxRate(taxContext.defaultRate) : 0);
  setPf('stockUnit', 'Pcs');
  setPf('purchaseUnit', 'Pcs');
  setPf('salesUnit', 'Pcs');
  setPf('purchaseConversionFactor', '1');
  setPf('salesConversionFactor', '1');
  setPf('allowFractionalQty', false);
  setPf('weightUnit', 'KG');
  setPf('dimensionUnit', 'cm');
  setPf('countryOfOrigin', 'Pakistan');
  setPf('bulkUnit', 'Bale');
  setPf('warrantyUnit', 'Months');
  prodImages = [];
  recipeDraftRows = [];
  renderProdImages();
  renderRecipeDraft();
  const customWrap = document.getElementById('pf-custom-rows');
  if (customWrap) customWrap.innerHTML = '';
  applyCompanyTaxUi();
  syncRestaurantProductFormUi();
  const opticalWrap = document.getElementById('pf-optical-wrap');
  if (opticalWrap) opticalWrap.style.display = opticalEnabled() ? 'block' : 'none';
  showProdTab('basic');
  void refreshProductCodePreviews();
}

function openProdForm(row) {
  prodEditing = row || null;
  resetProdForm();
  setPf('trackInventory',row?.trackInventory!==false);
  setPf('wholesaleEnabled',row?.wholesalePrice>0 && row?.minWholesaleQty>0);
  setPf('wholesalePrice',row?.wholesalePrice || '');
  setPf('minWholesaleQty',row?.minWholesaleQty || '');
  const err = document.getElementById('prod-form-error');
  const title = document.getElementById('prod-form-title');
  if (err) err.textContent = '';
  if (title) {
    title.textContent = row ? 'Edit Item' : 'Add Item';
  }
  const parentId = firstVal(row, ['category', 'categoryId']);
  const subId = firstVal(row, ['subCategory', 'subcategoryId', 'subCategoryId']);
  fillProductCats(parentId, subId);
  fillProductSuppliers(row?.supplierId, row?.supplierName);
  if (!row) {
    syncExpiryFormSections();
    syncRestaurantProductFormUi();
    recipeDraftRows = [];
    renderRecipeDraft();
    openProdFormPage();
    void refreshProductCodePreviews();
    return;
  }
  setPf('name', row.name || '');
  setPf('sku', row.sku || '');
  setPf('barcode', firstVal(row, ['barcode', 'barcodeNumber']));
  setPf('qrCode', firstVal(row, ['qrCode']));
  setPf('productType', ['Service','Raw Material'].includes(row.productType)?row.productType:'Finished Good');
  setPf('itemType', firstVal(row, ['itemType'], isRestaurantPos ? 'MENU_ITEM' : 'READY_ITEM'));
  setPf('showInPos', row.showInPos !== false);
  setPf('description', row.description || '');
  setPf('tags', Array.isArray(row.tags) ? row.tags.join(', ') : (row.tags || ''));
  const opticalTag = (Array.isArray(row.tags) ? row.tags : String(row.tags || '').split(',')).map((t) => String(t).trim()).find((t) => /^optical:/i.test(t));
  setPf('opticalType', opticalTag ? opticalTag.split(':')[1] : '');
  setPf('isActive', row.isActive !== false);
  setPf('costPrice', firstVal(row, ['costPrice']));
  setPf('sellingPrice', firstVal(row, ['sellingPrice', 'price']));
  setPf('landingCost', firstVal(row, ['landingCost']));
  setPf('currency', firstVal(row, ['currency', 'currencyCode'], 'PKR'));
  setPf('taxRate', firstVal(row, ['taxRate']));
  setPf('taxType', firstVal(row, ['taxType', 'taxTypeName'], 'Exclusive'));
  setPf('stockUnit', firstVal(row, ['stockUnit', 'stockUnitName'], 'Pcs'));
  setPf('purchaseUnit', firstVal(row, ['purchaseUnit', 'purchaseUnitName'], firstVal(row, ['stockUnit', 'stockUnitName'], 'Pcs')));
  setPf('salesUnit', firstVal(row, ['salesUnit', 'salesUnitName'], firstVal(row, ['stockUnit', 'stockUnitName'], 'Pcs')));
  setPf('purchaseConversionFactor', firstVal(row, ['purchaseConversionFactor'], 1));
  setPf('salesConversionFactor', firstVal(row, ['salesConversionFactor'], 1));
  setPf('allowFractionalQty', !!row.allowFractionalQty);
  {
    const soldBy = document.getElementById('pf-menuSoldBy');
    const unit = firstVal(row, ['salesUnit', 'salesUnitName', 'stockUnit', 'stockUnitName'], 'Pcs');
    if (soldBy) {
      if (unit && ![...soldBy.options].some((o) => o.value === unit)) {
        const opt = document.createElement('option');
        opt.value = unit;
        opt.textContent = unit;
        soldBy.appendChild(opt);
      }
      soldBy.value = unit || 'Pcs';
    }
    const frac = document.getElementById('pf-menuAllowFractional');
    if (frac) {
      frac.checked = !!row.allowFractionalQty || isWeightLikeUnit(unit);
      delete frac.dataset.userTouched;
    }
  }
  setPf('currentStock', firstVal(row, ['currentStock']));
  setPf('minimumStock', firstVal(row, ['minimumStock']));
  setPf('maximumStock', firstVal(row, ['maximumStock']));
  setPf('brand', firstVal(row, ['brand', 'brandName']));
  setPf('modelNumber', firstVal(row, ['modelNumber']));
  setPf('supplierSku', firstVal(row, ['supplierSku']));
  setPf('leadTime', firstVal(row, ['leadTime', 'leadTimeDays']));
  setPf('reorderPoint', firstVal(row, ['reorderPoint']));
  setPf('rackLocation', firstVal(row, ['rackLocation', 'rackLocationName']));
  setPf('zone', firstVal(row, ['zone', 'zoneName']));
  setPf('palletNumber', firstVal(row, ['palletNumber']));
  setPf('shelfNumber', firstVal(row, ['shelfNumber']));
  setPf('storageCondition', firstVal(row, ['storageCondition', 'storageConditionName']));
  setPf('tempMin', firstVal(row, ['tempMin', 'temperatureMin']));
  setPf('tempMax', firstVal(row, ['tempMax', 'temperatureMax']));
  setPf('weight', firstVal(row, ['weight']));
  setPf('weightUnit', firstVal(row, ['weightUnit', 'weightUnitName'], 'KG'));
  setPf('length', firstVal(row, ['length']));
  setPf('width', firstVal(row, ['width']));
  setPf('height', firstVal(row, ['height']));
  setPf('dimensionUnit', firstVal(row, ['dimensionUnit'], 'cm'));
  setPf('color', firstVal(row, ['color']));
  setPf('size', firstVal(row, ['size']));
  setPf('material', firstVal(row, ['material']));
  setPf('finish', firstVal(row, ['finish']));
  setPf('hasExpiry', !!row.hasExpiry);
  setPf('isBatchManaged', !!row.isBatchManaged);
  setPf('isSerialManaged', !!row.isSerialManaged);
  setPf('isExpiryManaged', !!row.isExpiryManaged);
  setPf('expiryDate', dateVal(row.expiryDate));
  setPf('manufacturingDate', dateVal(row.manufacturingDate));
  setPf('batchNumber', firstVal(row, ['batchNumber']));
  setPf('shelfLife', firstVal(row, ['shelfLife', 'shelfLifeDays']));
  setPf('isBulkManaged', !!row.isBulkManaged);
  setPf('hasIndividualTracking', !!row.hasIndividualTracking);
  setPf('bulkUnit', firstVal(row, ['bulkUnit'], 'Bale'));
  setPf('defaultBatchQuantity', firstVal(row, ['defaultBatchQuantity', 'defaultQuantityPerBatch']));
  setPf('hsCode', firstVal(row, ['hsCode']));
  setPf('countryOfOrigin', firstVal(row, ['countryOfOrigin', 'countryOfOriginName'], 'Pakistan'));
  setPf('shippingClass', firstVal(row, ['shippingClass']));
  setPf('freightClass', firstVal(row, ['freightClass']));
  setPf('stackingLimit', firstVal(row, ['stackingLimit']));
  setPf('dangerousGoods', !!row.dangerousGoods);
  setPf('unNumber', firstVal(row, ['unNumber']));
  setPf('handlingInstructions', firstVal(row, ['handlingInstructions']));
  setPf('videoUrl', firstVal(row, ['videoUrl']));
  setPf('warrantyPeriod', firstVal(row, ['warrantyPeriod']));
  setPf('warrantyUnit', firstVal(row, ['warrantyUnit'], 'Months'));
  setPf('isReturnable', row.isReturnable !== false);
  setPf('returnDays', firstVal(row, ['returnDays'], '7'));
  setPf('notes', firstVal(row, ['notes']));
  const images = Array.isArray(row.images) ? row.images : [row.mainImage || row.image];
  prodImages = images.filter(Boolean).slice(0, 5);
  renderProdImages();
  const custom = Array.isArray(row.customFields) ? row.customFields : [];
  custom.forEach((item) => addCustomRow(item.name || item.key || '', item.value || ''));
  syncExpiryFormSections();
  syncRestaurantProductFormUi();
  void loadRecipeForProduct(row.id);
  openProdFormPage();
  void refreshProductCodePreviews();
}

function openProdFormPage() {
  pf('currentStock').readOnly=!!prodEditing;
  pf('currentStock').nextElementSibling.textContent=prodEditing?'Use Stock In to adjust inventory.':'Opening quantity in stock units';
  document.getElementById('prod-form-save').textContent=prodEditing?'Update Item':'Save Item';
  document.querySelector('.item-codes').open=!!(pfVal('barcode') || pfVal('qrCode'));
  document.querySelector('#prod-form .prod-form-body').scrollTop=0;
  previewItemPricing();
  const overlay = document.getElementById('prod-overlay');
  if (!overlay) return;
  overlay.classList.add('prod-page-overlay', 'is-open');
  overlay.style.display = 'flex';
  const list = document.getElementById('prod-list-view');
  if (list) list.style.display = 'none';
}

function syncExpiryFormSections() {
  const hasExpiry = pfBool('hasExpiry');
  const isBatch = pfBool('isBatchManaged');
  const isSerial = pfBool('isSerialManaged');
  const expiryFields = document.getElementById('pf-expiry-fields');
  const batchFields = document.getElementById('pf-batch-fields');
  const serialFields = document.getElementById('pf-serial-fields');
  if (expiryFields) expiryFields.style.display = hasExpiry ? 'block' : 'none';
  if (batchFields) batchFields.style.display = isBatch ? 'block' : 'none';
  if (serialFields) serialFields.style.display = isSerial ? 'block' : 'none';
  for (const key of ['isExpiryManaged','expiryDate','batchNumber'])
    pf(key).parentElement.style.display=hasExpiry?(key==='isExpiryManaged'?'flex':'block'):'none';
}

function autoCalcExpiryFromShelfLife() {
  if (!pfBool('hasExpiry')) return;
  const mfg = pfVal('manufacturingDate');
  const shelf = Number(pfVal('shelfLife'));
  if (!mfg || !Number.isFinite(shelf) || shelf <= 0) return;
  const d = new Date(mfg);
  if (Number.isNaN(d.getTime())) return;
  d.setDate(d.getDate() + Math.floor(shelf));
  const iso = d.toISOString().slice(0, 10);
  setPf('expiryDate', iso);
}

function closeProdForm() {
  document.getElementById('prod-quick-overlay').style.display = 'none';
  const overlay = document.getElementById('prod-overlay');
  if (overlay) {
    overlay.classList.remove('is-open');
    overlay.style.display = 'none';
  }
  const list = document.getElementById('prod-list-view');
  if (list) list.style.display = '';
  prodEditing = null;
}

function collectProductForm() {
  const tags = pfVal('tags');
  const payload = {
    id: prodEditing?.id,
    name: pfVal('name'),
    sku: pfVal('sku'),
    barcode: pfVal('barcode'),
    barcodeNumber: pfVal('barcode'),
    qrCode: pfVal('qrCode'),
    productType: pfVal('productType')==='Finished Good' && ['Physical','Digital'].includes(prodEditing?.productType) ? prodEditing.productType : pfVal('productType'),
    itemType: isRestaurantPos ? (pfVal('itemType') || 'MENU_ITEM') : 'READY_ITEM',
    showInPos: pfBool('showInPos'),
    trackInventory: (() => {
      if (!isRestaurantPos) return pfBool('trackInventory');
      const t = String(pfVal('itemType') || 'READY_ITEM').toUpperCase();
      if (t === 'MENU_ITEM' || t === 'MODIFIER') return false;
      return true;
    })(),
    description: pfVal('description'),
    tags: (() => {
      const list = tags ? tags.split(',').map((t) => t.trim()).filter(Boolean) : [];
      const opticalType = opticalEnabled() ? pfVal('opticalType') : '';
      const cleaned = list.filter((t) => !/^optical:/i.test(t));
      if (opticalType) cleaned.push(`optical:${opticalType}`);
      return cleaned;
    })(),
    isActive: pfBool('isActive'),
    costPrice: pfNum('costPrice'),
    sellingPrice: pfNum('sellingPrice'),
    wholesalePrice: pfBool('wholesaleEnabled')?pfNum('wholesalePrice'):0,
    minWholesaleQty: pfBool('wholesaleEnabled')?pfNum('minWholesaleQty'):0,
    price: pfNum('sellingPrice'),
    landingCost: pfNum('landingCost'),
    currency: pfVal('currency') || 'PKR',
    currencyCode: pfVal('currency') || 'PKR',
    taxRate: pfNum('taxRate'),
    taxType: taxContext?.enabled ? (pfVal('taxType') || (taxContext.pricingModel === 'inclusive' ? 'Inclusive' : 'Exclusive')) : '',
    taxTypeName: taxContext?.enabled ? (pfVal('taxType') || (taxContext.pricingModel === 'inclusive' ? 'Inclusive' : 'Exclusive')) : '',
    stockUnit: (() => {
      if (isRestaurantPos && String(pfVal('itemType') || '').toUpperCase() === 'MENU_ITEM') {
        applyMenuSoldByToFormFields();
        return menuSoldByUnit();
      }
      return pfVal('stockUnit');
    })(),
    stockUnitName: (() => {
      if (isRestaurantPos && String(pfVal('itemType') || '').toUpperCase() === 'MENU_ITEM') {
        return menuSoldByUnit();
      }
      return pfVal('stockUnit');
    })(),
    purchaseUnit: (() => {
      if (isRestaurantPos && String(pfVal('itemType') || '').toUpperCase() === 'MENU_ITEM') {
        return menuSoldByUnit();
      }
      return pfVal('purchaseUnit') || pfVal('stockUnit');
    })(),
    purchaseUnitName: (() => {
      if (isRestaurantPos && String(pfVal('itemType') || '').toUpperCase() === 'MENU_ITEM') {
        return menuSoldByUnit();
      }
      return pfVal('purchaseUnit') || pfVal('stockUnit');
    })(),
    salesUnit: (() => {
      if (isRestaurantPos && String(pfVal('itemType') || '').toUpperCase() === 'MENU_ITEM') {
        return menuSoldByUnit();
      }
      return pfVal('salesUnit') || pfVal('stockUnit');
    })(),
    salesUnitName: (() => {
      if (isRestaurantPos && String(pfVal('itemType') || '').toUpperCase() === 'MENU_ITEM') {
        return menuSoldByUnit();
      }
      return pfVal('salesUnit') || pfVal('stockUnit');
    })(),
    purchaseConversionFactor: pfNum('purchaseConversionFactor') || 1,
    salesConversionFactor: pfNum('salesConversionFactor') || 1,
    allowFractionalQty: (() => {
      if (isRestaurantPos && String(pfVal('itemType') || '').toUpperCase() === 'MENU_ITEM') {
        return !!document.getElementById('pf-menuAllowFractional')?.checked || isWeightLikeUnit(menuSoldByUnit());
      }
      return pfBool('allowFractionalQty');
    })(),
    currentStock: pfNum('currentStock'),
    minimumStock: pfNum('minimumStock'),
    maximumStock: pfNum('maximumStock'),
    category: pfVal('category') || null,
    categoryId: pfVal('category') || null,
    subCategory: pfVal('subCategory') || null,
    subcategoryId: pfVal('subCategory') || null,
    brand: pfVal('brand'),
    brandName: pfVal('brand'),
    modelNumber: pfVal('modelNumber'),
    supplierId: pfVal('supplier') || null,
    supplier: localSuppliers.find((s) => String(s.id || s._id) === pfVal('supplier'))?.name || pfVal('supplier'),
    supplierName: localSuppliers.find((s) => String(s.id || s._id) === pfVal('supplier'))?.name || pfVal('supplier'),
    supplierSku: pfVal('supplierSku'),
    leadTime: pfVal('leadTime'),
    leadTimeDays: pfNum('leadTime'),
    reorderPoint: pfNum('reorderPoint'),
    rackLocation: pfVal('rackLocation'),
    rackLocationName: pfVal('rackLocation'),
    zone: pfVal('zone'),
    zoneName: pfVal('zone'),
    palletNumber: pfVal('palletNumber'),
    shelfNumber: pfVal('shelfNumber'),
    storageCondition: pfVal('storageCondition'),
    storageConditionName: pfVal('storageCondition'),
    tempMin: pfVal('tempMin'),
    temperatureMin: pfVal('tempMin'),
    tempMax: pfVal('tempMax'),
    temperatureMax: pfVal('tempMax'),
    weight: pfVal('weight'),
    weightUnit: pfVal('weightUnit'),
    weightUnitName: pfVal('weightUnit'),
    length: pfVal('length'),
    width: pfVal('width'),
    height: pfVal('height'),
    dimensionUnit: pfVal('dimensionUnit'),
    color: pfVal('color'),
    size: pfVal('size'),
    material: pfVal('material'),
    finish: pfVal('finish'),
    hasExpiry: pfBool('hasExpiry'),
    isBatchManaged: pfBool('isBatchManaged'),
    isSerialManaged: pfBool('isSerialManaged'),
    isExpiryManaged: pfBool('hasExpiry') && pfBool('isExpiryManaged'),
    expiryDate: pfBool('hasExpiry') ? (pfVal('expiryDate') || null) : null,
    manufacturingDate: pfBool('hasExpiry') ? (pfVal('manufacturingDate') || null) : null,
    batchNumber: pfBool('hasExpiry') || pfBool('isBatchManaged') ? pfVal('batchNumber') || null : null,
    shelfLife: pfBool('hasExpiry') ? pfVal('shelfLife') : '',
    shelfLifeDays: pfBool('hasExpiry') ? pfNum('shelfLife') : 0,
    isBulkManaged: pfBool('isBulkManaged'),
    hasIndividualTracking: pfBool('hasIndividualTracking'),
    bulkUnit: pfVal('bulkUnit'),
    defaultBatchQuantity: pfVal('defaultBatchQuantity'),
    defaultQuantityPerBatch: pfNum('defaultBatchQuantity'),
    hsCode: pfVal('hsCode'),
    countryOfOrigin: pfVal('countryOfOrigin'),
    countryOfOriginName: pfVal('countryOfOrigin'),
    shippingClass: pfVal('shippingClass'),
    freightClass: pfVal('freightClass'),
    stackingLimit: pfVal('stackingLimit'),
    dangerousGoods: pfBool('dangerousGoods'),
    unNumber: pfVal('unNumber'),
    handlingInstructions: pfVal('handlingInstructions'),
    images: prodImages.slice(),
    mainImage: prodImages[0] || '',
    image: prodImages[0] || '',
    videoUrl: pfVal('videoUrl'),
    customFields: collectCustomFields(),
    warrantyPeriod: pfVal('warrantyPeriod'),
    warrantyUnit: pfVal('warrantyUnit') || 'Months',
    isReturnable: pfBool('isReturnable'),
    returnDays: pfNum('returnDays'),
    notes: pfVal('notes'),
  };
  if (!payload.qrCode && payload.sku) payload.qrCode = payload.sku;
  if (!payload.barcode && payload.sku) {
    payload.barcode = payload.sku;
    payload.barcodeNumber = payload.sku;
  }
  return payload;
}

function initProductPanel() {
  setupItemSections();
  wireItemPricing();
  pf('sku-auto').onclick=()=>{setPf('sku','');ensurePfSku();};
  document.getElementById('prod-search')?.addEventListener('input', () => {
    prodListPage = 1;
    renderLocalProducts();
  });
  document.getElementById('prod-add')?.addEventListener('click', () => openProdForm(null));
  document.getElementById('prod-form-cancel')?.addEventListener('click', closeProdForm);
  document.getElementById('prod-form-no')?.addEventListener('click', closeProdForm);
  document.getElementById('prod-tabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-prod-tab]');
    if (tab) showProdTab(tab.getAttribute('data-prod-tab'));
  });
  pf('category')?.addEventListener('change', () => {
    fillProductCats(pfVal('category'), '');
  });
  let prodQuickKind = 'category';
  function openProdQuick(kind) {
    if (kind === 'subcategory' && !pfVal('category')) {
      alert('Select a category first');
      return;
    }
    prodQuickKind = kind;
    document.getElementById('prod-quick-title').textContent =
      kind === 'subcategory' ? 'Add sub-category' : 'Add category';
    document.getElementById('prod-quick-name').value = '';
    document.getElementById('prod-quick-error').textContent = '';
    document.getElementById('prod-quick-overlay').style.display = 'flex';
    setTimeout(() => document.getElementById('prod-quick-name').focus(), 30);
  }
  function closeProdQuick() {
    document.getElementById('prod-quick-overlay').style.display = 'none';
  }
  async function saveProdQuick() {
    const name = document.getElementById('prod-quick-name').value.trim();
    const err = document.getElementById('prod-quick-error');
    if (!name) {
      err.textContent = 'Name is required';
      return;
    }
    const parentId = pfVal('category');
    if (prodQuickKind === 'subcategory' && !parentId) {
      err.textContent = 'Select a category first';
      return;
    }
    err.textContent = '';
    const res = prodQuickKind === 'subcategory'
      ? await api.catalog.saveSubcategory({ name, categoryId: parentId })
      : await api.catalog.saveCategory({ name });
    if (!res?.success) {
      err.textContent = res?.message || 'Save failed';
      return;
    }
    const createdId = String(res?.data?.id || res?.data?._id || '');
    await loadLocalCatalog();
    if (typeof loadCategories === 'function') loadCategories();
    if (prodQuickKind === 'category') fillProductCats(createdId, '');
    else fillProductCats(parentId, createdId);
    closeProdQuick();
  }
  document.getElementById('pf-add-category')?.addEventListener('click', () => openProdQuick('category'));
  document.getElementById('pf-add-subcategory')?.addEventListener('click', () => openProdQuick('subcategory'));
  document.getElementById('pf-stockUnit')?.addEventListener('change', () => {
    const stock = pfVal('stockUnit') || 'Pcs';
    if (!pfVal('purchaseUnit')) setPf('purchaseUnit', stock);
    if (!pfVal('salesUnit')) setPf('salesUnit', stock);
  });
  pf('hasExpiry').addEventListener('change',()=>setPf('isExpiryManaged',pfBool('hasExpiry')));
  ['hasExpiry', 'isBatchManaged', 'isSerialManaged'].forEach((id) => {
    document.getElementById(`pf-${id}`)?.addEventListener('change', () => syncExpiryFormSections());
  });
  document.getElementById('pf-manufacturingDate')?.addEventListener('change', autoCalcExpiryFromShelfLife);
  document.getElementById('pf-shelfLife')?.addEventListener('input', autoCalcExpiryFromShelfLife);
  document.getElementById('pf-shelfLife')?.addEventListener('change', autoCalcExpiryFromShelfLife);
  document.getElementById('prod-quick-cancel')?.addEventListener('click', closeProdQuick);
  document.getElementById('prod-quick-save')?.addEventListener('click', () => { void saveProdQuick(); });
  document.getElementById('prod-quick-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void saveProdQuick();
    }
  });
  function ensurePfSku() {
    let sku = pfVal('sku');
    if (sku) return sku;
    const name = pfVal('name') || 'PRD';
    const prefix = name.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase() || 'PRD';
    sku = `${prefix}-${Date.now().toString().slice(-6)}`;
    setPf('sku', sku);
    return sku;
  }

  document.getElementById('pf-barcode-scan')?.addEventListener('click', () => {
    const apply = (raw) => {
      const code = window.PosProductCodes
        ? window.PosProductCodes.normalizeProductCode(raw)
        : normalizeScanInput(raw);
      setPf('barcode', code);
    };
    if (typeof window.openCodeScanner === 'function') {
      window.openCodeScanner({
        title: 'Scan barcode',
        onScan: apply,
      });
      return;
    }
    const code = prompt('Scan or enter barcode:');
    if (code) apply(code);
  });
  document.getElementById('pf-barcode-auto')?.addEventListener('click', () => {
    setPf('barcode', ensurePfSku());
  });
  document.getElementById('pf-qr-scan')?.addEventListener('click', () => {
    const apply = (raw) => {
      const code = window.PosProductCodes
        ? window.PosProductCodes.normalizeProductCode(raw)
        : normalizeScanInput(raw);
      setPf('qrCode', code);
    };
    if (typeof window.openCodeScanner === 'function') {
      window.openCodeScanner({
        title: 'Scan QR / barcode',
        onScan: apply,
      });
      return;
    }
    showToast('Use barcode scanner or enter QR code manually in the field', 'info');
  });
  document.getElementById('pf-qr-from-sku')?.addEventListener('click', () => {
    setPf('qrCode', ensurePfSku());
  });
  document.getElementById('pf-barcode')?.addEventListener('input', () => {
    void refreshProductCodePreviews();
  });
  document.getElementById('pf-barcode')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const code = normalizeScanInput(e.target.value);
      setPf('barcode', code);
    }
  });
  document.getElementById('pf-qrCode')?.addEventListener('input', () => {
    void refreshProductCodePreviews();
  });
  document.getElementById('pf-qrCode')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const code = normalizeScanInput(e.target.value);
      setPf('qrCode', code);
    }
  });
  document.getElementById('pf-image-add-url')?.addEventListener('click', () => {
    addProdImage(pfVal('imageUrl'));
    setPf('imageUrl', '');
  });
  document.getElementById('pf-image-pick')?.addEventListener('click', () => {
    document.getElementById('pf-image-files')?.click();
  });
  document.getElementById('pf-image-files')?.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    files.slice(0, Math.max(0, 5 - prodImages.length)).forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => addProdImage(reader.result);
      reader.readAsDataURL(file);
    });
    e.target.value = '';
  });
  document.getElementById('pf-custom-add')?.addEventListener('click', () => addCustomRow());
  document.getElementById('prod-bulk-activate')?.addEventListener('click', () => applyProdBulkStatus(true));
  document.getElementById('prod-bulk-deactivate')?.addEventListener('click', () => applyProdBulkStatus(false));
  document.getElementById('prod-bulk-clear')?.addEventListener('click', () => {
    prodSelected.clear();
    renderProdBulkBar();
    renderLocalProducts();
  });
  document.getElementById('prod-table')?.addEventListener('click', async (e) => {
    const checkAll = e.target.closest('#prod-check-all');
    if (checkAll) {
      if (checkAll.checked) prodPageIds.forEach((id) => prodSelected.add(id));
      else prodPageIds.forEach((id) => prodSelected.delete(id));
      renderProdBulkBar();
      return;
    }
    const check = e.target.closest('[data-prod-check]');
    if (check) {
      const id = check.dataset.prodCheck;
      if (check.checked) prodSelected.add(id);
      else prodSelected.delete(id);
      renderProdBulkBar();
      e.stopPropagation();
      return;
    }
    const statusButton = e.target.closest('[data-status-prod]');
    if (statusButton) {
      const product = localProducts.find(row => row.id === statusButton.dataset.statusProd);
      if (!product || statusButton.disabled) return;
      statusButton.disabled = true;
      try {
        const result = await api.catalog.setProductStatus(product.id, product.isActive === false);
        if (!result?.success) throw Error(result?.message || 'Could not update item status');
        await afterProductChange();
        showToast(result.data?.pending ? 'Item status saved locally. Sync pending.' : 'Item status updated');
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        statusButton.disabled = false;
      }
      return;
    }
    const editBtn = e.target.closest('[data-edit-prod]');
    const delBtn = e.target.closest('[data-del-prod]');
    if (editBtn) {
      openProdForm(localProducts.find((p) => p.id === editBtn.getAttribute('data-edit-prod')));
      return;
    }
    if (delBtn && confirm('Move this item to the company Bin?')) {
      const result = await api.catalog.deleteProduct(delBtn.getAttribute('data-del-prod'));
      if (!result?.success) return alert(result?.message || 'Could not move item to Bin');
      prodSelected.delete(delBtn.getAttribute('data-del-prod'));
      renderProdBulkBar();
      await afterProductChange();
      return;
    }

    // Row click fallback (open edit modal)
    const prodRow = e.target.closest('[data-prod-row-id]');
    if (prodRow) {
      openProdForm(localProducts.find((p) => p.id === prodRow.getAttribute('data-prod-row-id')));
    }
  });
  document.getElementById('prod-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    ensurePfSku();
    const payload = collectProductForm();
    const err = document.getElementById('prod-form-error');
    if (!payload.name) {
      if (err) err.textContent = 'Item name is required';
      showProdTab('basic');
      return;
    }
    const pack=/^(pcs?|pieces?)$/i.test(payload.stockUnitName) && payload.salesUnitName!==payload.stockUnitName;
    let pricingError='';
    if (pfBool('wholesaleEnabled') && !(payload.minWholesaleQty>0 && payload.wholesalePrice>0))
      pricingError='Enter a positive wholesale price and minimum quantity.';
    else if (pack && (!Number.isInteger(payload.salesConversionFactor) || payload.salesConversionFactor<2))
      pricingError='Enter at least two whole pieces per '+payload.salesUnitName+'.';
    else if (payload.itemType!=='MENU_ITEM' && pfNum('salesConversionFactor')<=0)
      pricingError='Enter a sale conversion factor.';
    if (pricingError) {
      err.textContent=pricingError;
      showProdTab('pricing');
      return;
    }
    if (!Number.isFinite(payload.costPrice) || payload.costPrice < 0) {
      if (err) err.textContent = 'Enter a valid cost price';
      showProdTab('pricing');
      return;
    }
    if (!Number.isFinite(payload.sellingPrice) || payload.sellingPrice <= 0) {
      if (err) err.textContent = 'Selling price must be greater than zero';
      showProdTab('pricing');
      return;
    }
    if (payload.hasExpiry && !payload.expiryDate) {
      if (err) err.textContent = 'Expiry date is required when Has Expiry is enabled';
      showProdTab('expiry');
      return;
    }
    const res = await api.catalog.saveProduct(payload);
    if (!res?.success) {
      if (err) err.textContent = res?.message || 'Save failed';
      return;
    }
    const savedId = res?.data?.id || payload.id;
    if (isRestaurantPos && payload.itemType === 'MENU_ITEM' && savedId) {
      try {
        await saveRecipeForProduct(savedId);
      } catch (recipeErr) {
        if (err) err.textContent = recipeErr.message || 'Product saved but recipe failed';
        await afterProductChange();
        return;
      }
    }
    closeProdForm();
    await afterProductChange();
  });

  document.getElementById('pf-itemType')?.addEventListener('change', () => {
    const t = String(pfVal('itemType') || 'READY_ITEM').toUpperCase();
    if (t === 'INGREDIENT') setPf('showInPos', false);
    else if (t === 'MENU_ITEM' || t === 'READY_ITEM' || t === 'MODIFIER') setPf('showInPos', true);
    syncRestaurantProductFormUi();
  });
  document.getElementById('pf-menuSoldBy')?.addEventListener('change', () => {
    const unit = menuSoldByUnit();
    const frac = document.getElementById('pf-menuAllowFractional');
    if (frac && !frac.dataset.userTouched) {
      frac.checked = isWeightLikeUnit(unit);
    }
    applyMenuSoldByToFormFields();
  });
  document.getElementById('pf-menuAllowFractional')?.addEventListener('change', (e) => {
    e.target.dataset.userTouched = '1';
    applyMenuSoldByToFormFields();
  });
  document.getElementById('pf-sellingPrice')?.addEventListener('input', updateMenuPricePreview);
  document.getElementById('btn-add-recipe-row')?.addEventListener('click', () => {
    readRecipeDraftFromDom();
    recipeDraftRows.push({ ingredientProductId: '', quantity: 1, uom: 'Pcs' });
    renderRecipeDraft();
  });
  document.getElementById('recipe-items-list')?.addEventListener('click', (e) => {
    if (!e.target.closest('.recipe-del')) return;
    readRecipeDraftFromDom();
    const row = e.target.closest('.recipe-row');
    const idx = Number(row?.getAttribute('data-idx'));
    if (!Number.isFinite(idx)) return;
    recipeDraftRows.splice(idx, 1);
    renderRecipeDraft();
  });
  document.getElementById('recipe-items-list')?.addEventListener('change', () => {
    readRecipeDraftFromDom();
    renderRecipeDraft();
  });
}

initProductPanel();

document.getElementById('logout')?.addEventListener('click', () => {
  if (typeof window.btConfirmSignOut === 'function') {
    void window.btConfirmSignOut();
    return;
  }
  api?.auth?.logout();
});
// ─── Sales register: search + date range + print/pdf ───────────────────────
const srSearch = document.getElementById('sales-search');
const srFrom = document.getElementById('sales-date-from');
const srTo = document.getElementById('sales-date-to');
srPeriod();
sr('sr-period').onchange = () => { srPeriod(); srRefilter(); };
sr('sr-user').onchange = sr('sr-firm').onchange = srRefilter;
sr('sr-views').onbeforetoggle = () => {
  const box = document.querySelector('[popovertarget="sr-views"]').getBoundingClientRect();
  sr('sr-views').style.left = box.left+'px';
  sr('sr-views').style.top = box.bottom+'px';
};
sr('sr-find').onclick = () => srSearch.focus();
sr('sr-export').onclick = exportSalesRegisterCsv;
sr('sr-chart').onclick = () => { sr('sr-stats').hidden = !sr('sr-stats').hidden; };
document.querySelectorAll('#tab-sales [data-go]').forEach(btn=>{
  btn.onclick = () => {
    sr('sr-views').hidePopover();
    document.querySelector('.tab-btn[data-tab="'+btn.dataset.go+'"]')?.click();
  };
});
document.querySelectorAll('#tab-sales [data-icon]').forEach(el=>{ el.innerHTML=srIcon(el.dataset.icon); });
srSearch?.addEventListener('input', () => {
  salesFilter.search = srSearch.value || '';
  salesRegisterPage = 1;
  loadSalesRegister(false);
});
srFrom?.addEventListener('change', () => {
  sr('sr-period').value = 'Custom';
  salesFilter.from = srFrom.value || '';
  salesRegisterPage = 1;
  loadSalesRegister(false);
});
srTo?.addEventListener('change', () => {
  sr('sr-period').value = 'Custom';
  salesFilter.to = srTo.value || '';
  salesRegisterPage = 1;
  loadSalesRegister(false);
});
document.getElementById('sales-page-size')?.addEventListener('change', (e) => {
  salesRegisterPageSize = Number(e.target.value) || 25;
  salesRegisterPage = 1;
  loadSalesRegister(false);
});
document.getElementById('btn-sales-print')?.addEventListener('click', () => outputRegister('print'));
document.getElementById('btn-sales-pdf')?.addEventListener('click', () => outputRegister('save'));
document.getElementById('btn-sales-refresh').addEventListener('click', () => loadSalesRegister());
document.getElementById('btn-sales-share').addEventListener('click', () => outputSalesPdf(selectedSalesRows(), 'share'));
document.getElementById('btn-receipt-pdf').addEventListener('click', () => lastSale && outputSalesPdf([lastSale], 'save'));
document.getElementById('btn-receipt-share').addEventListener('click', () => lastSale && outputSalesPdf([lastSale], 'share'));
document.getElementById('btn-receipt-whatsapp').addEventListener('click', () => lastSale && shareSalesOnWhatsApp([lastSale]));
document.getElementById('sales-select-all')?.addEventListener('change', (e) => {
  const visible = sales.filter(saleMatchesFilter);
  visible.forEach((s) => {
    const id = String(s.id);
    if (e.target.checked) salesSelectedIds.add(id);
    else salesSelectedIds.delete(id);
  });
  renderSalesTable(visible);
});
document.getElementById('btn-sales-whatsapp')?.addEventListener('click', () => shareSalesOnWhatsApp());

function exportSalesRegisterCsv() {
  const rows = sales.filter(saleMatchesFilter);
  if (!rows.length) {
    showToast('No sales to export', 'error');
    return;
  }
  const header = ['Invoice', 'Date', 'Customer', 'Items', 'Qty', 'Discount', 'Tax', 'Total', 'Est. profit', 'Payment', 'Cashier'];
  const body = rows.map((s) => [
    s.invoiceNumber || s.orderNumber || s.id || '',
    saleDateFormat(s),
    s.customerName || s.customer?.name || 'Walk-in',
    (s.items || []).map((i) => `${i.productName || i.name || ''} x${i.quantity || 1}`).join('; '),
    saleQtyTotal(s),
    saleDiscountOf(s),
    saleTaxOf(s),
    saleTotalOf(s),
    saleProfitOf(s),
    salePayLabel(s),
    saleCashier(s),
  ]);
  const csv = [header, ...body].map((row) => row.map((v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n');
  const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sales-register-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  showToast(`Exported ${rows.length} sale(s)`, 'success');
}
window.addEventListener('DOMContentLoaded', () => {
  boot()
    .then(() => {
      initStockPanel();
      initExpiryPanel();
    })
    .catch((err) => {
      console.error('[POS Boot Error]', err);
      alert('Could not initialize POS system: ' + err.message);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// STOCK IN (Offline Inventory Receiving & Costing Flow) LOGIC
// ═══════════════════════════════════════════════════════════════════════════

let stockSelectedProduct = null;
let stockMovementsList = [];
let stockPickerPage = 1;
const STOCK_PICKER_PAGE_SIZE = 20;
let stockPickerQuery = '';

function isStockProductPickerOpen() {
  const modal = document.getElementById('modal-stock-product-picker');
  return !!(modal && modal.style.display === 'flex');
}

function openStockProductPicker() {
  const modal = document.getElementById('modal-stock-product-picker');
  if (!modal) return;
  stockPickerPage = 1;
  stockPickerQuery = '';
  const searchInp = document.getElementById('stock-picker-search');
  const scanInp = document.getElementById('stock-picker-scan');
  if (searchInp) searchInp.value = '';
  if (scanInp) scanInp.value = '';
  modal.style.display = 'flex';
  renderStockProductList();
  setTimeout(() => {
    (scanInp || searchInp)?.focus();
  }, 50);
}

function closeStockProductPicker() {
  const modal = document.getElementById('modal-stock-product-picker');
  if (modal) modal.style.display = 'none';
}

function findStockProductByCode(code) {
  const needle = normalizeScanInput(code);
  if (!needle) return null;
  return (localProducts || []).find((p) =>
    [p.barcode, p.barcodeNumber, p.sku, p.qrCode, p.qr_code]
      .some((v) => String(v || '').trim() === needle)
  ) || null;
}

function filterStockProducts(query = '') {
  const q = String(query || '').toLowerCase().trim();
  return (localProducts || []).filter((p) => {
    if (!q) return true;
    const hay = [
      p.name,
      p.sku,
      p.barcode,
      p.barcodeNumber,
      p.qrCode,
      p.qr_code,
    ]
      .map((v) => String(v || '').toLowerCase())
      .join(' ');
    return hay.includes(q);
  });
}

// Initialize Stock In listeners & setup
function initStockPanel() {
  const form = document.getElementById('stock-movement-form');
  if (!form) return;

  const openPickerBtn = document.getElementById('btn-open-stock-product-picker');
  const closePickerBtn = document.getElementById('btn-close-stock-product-picker');
  const pickerModal = document.getElementById('modal-stock-product-picker');
  const searchInp = document.getElementById('stock-picker-search');
  const scanInp = document.getElementById('stock-picker-scan');
  const productList = document.getElementById('stock-product-list');
  const prevBtn = document.getElementById('stock-picker-prev');
  const nextBtn = document.getElementById('stock-picker-next');
  const typeSelect = document.getElementById('stock-type-select');
  const bulkQtyInp = document.getElementById('stock-qty-input');
  const boxCountInp = document.getElementById('stock-box-count-input');
  const pcsPerBoxInp = document.getElementById('stock-pieces-per-box-input');
  const costInp = document.getElementById('stock-cost-input');
  const reasonSelect = document.getElementById('stock-reason-select');
  const supplierSelect = document.getElementById('stock-supplier-select');
  const refInp = document.getElementById('stock-reference-input');
  const notesInp = document.getElementById('stock-notes-input');
  const submitBtn = document.getElementById('btn-submit-stock');

  openPickerBtn?.addEventListener('click', () => openStockProductPicker());
  closePickerBtn?.addEventListener('click', () => closeStockProductPicker());
  pickerModal?.addEventListener('click', (e) => {
    if (e.target === pickerModal) closeStockProductPicker();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isStockProductPickerOpen()) {
      e.preventDefault();
      closeStockProductPicker();
    }
  });

  // Search across ALL products; list still pages 20 at a time
  searchInp?.addEventListener('input', () => {
    stockPickerQuery = searchInp.value || '';
    stockPickerPage = 1;
    renderStockProductList(stockPickerQuery);
  });

  // Hardware scanner / Enter on scan field → match in ALL products
  scanInp?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = normalizeScanInput(scanInp.value);
    scanInp.value = '';
    if (!code) return;
    const matched = findStockProductByCode(code);
    if (matched) {
      applyStockProductSelection(matched);
      closeStockProductPicker();
      showStockFormAlert('Product matched successfully!', 'success');
      return;
    }
    // Fall back to text search so partial codes still filter the full catalog
    stockPickerQuery = code;
    stockPickerPage = 1;
    if (searchInp) searchInp.value = code;
    renderStockProductList(stockPickerQuery);
    showStockFormAlert(`No exact barcode/SKU match for: ${code}`, 'error');
  });

  productList?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-product-id]');
    if (!btn) return;
    const id = String(btn.getAttribute('data-product-id') || '');
    const prod = (localProducts || []).find((p) => String(p.id) === id || String(p._id || '') === id);
    if (!prod) {
      showStockFormAlert('Product not found in local catalog', 'error');
      return;
    }
    applyStockProductSelection(prod);
    closeStockProductPicker();
  });

  prevBtn?.addEventListener('click', () => {
    if (stockPickerPage <= 1) return;
    stockPickerPage -= 1;
    renderStockProductList(stockPickerQuery);
  });
  nextBtn?.addEventListener('click', () => {
    const total = filterStockProducts(stockPickerQuery).length;
    const pages = Math.max(1, Math.ceil(total / STOCK_PICKER_PAGE_SIZE));
    if (stockPickerPage >= pages) return;
    stockPickerPage += 1;
    renderStockProductList(stockPickerQuery);
  });

  // Stock Type format switch (Bulk vs Box)
  typeSelect.addEventListener('change', () => {
    const format = typeSelect.value;
    const bulkGroup = document.getElementById('stock-bulk-qty-group');
    const boxGroup = document.getElementById('stock-box-qty-group');
    const calcQtyDisp = document.getElementById('stock-calc-qty-display');

    if (format === 'box') {
      bulkGroup.style.display = 'none';
      boxGroup.style.display = 'flex';
      calcQtyDisp.style.display = 'block';
    } else {
      bulkGroup.style.display = 'flex';
      boxGroup.style.display = 'none';
      calcQtyDisp.style.display = 'none';
    }
    recalculateStockFormTotal();
  });

  // Quantity and cost change listeners
  bulkQtyInp.addEventListener('input', recalculateStockFormTotal);
  boxCountInp.addEventListener('input', recalculateStockFormTotal);
  pcsPerBoxInp.addEventListener('input', recalculateStockFormTotal);
  costInp.addEventListener('input', recalculateStockFormTotal);

  const syncStockReasonUi = () => {
    const needsSupplier = reasonSelect?.value === 'supplier_credit';
    const label = document.getElementById('stock-supplier-label');
    if (label) label.textContent = needsSupplier ? 'Supplier *' : 'Supplier';
  };
  reasonSelect?.addEventListener('change', syncStockReasonUi);
  syncStockReasonUi();

  // 6. Form submit handler
  submitBtn.addEventListener('click', async () => {
    try {
      if (!stockSelectedProduct) {
        showStockFormAlert('Please select a product first', 'error');
        return;
      }

      const format = typeSelect.value;
      let quantity = 0;
      let boxCountVal = null;
      let piecesPerBoxVal = null;

      if (format === 'box') {
        const boxes = parseFloat(boxCountInp.value);
        const pieces = parseFloat(pcsPerBoxInp.value);
        if (isNaN(boxes) || boxes <= 0 || isNaN(pieces) || pieces <= 0) {
          showStockFormAlert('Please enter valid Box Count and Pieces per Box', 'error');
          return;
        }
        quantity = boxes * pieces;
        boxCountVal = boxes;
        piecesPerBoxVal = pieces;
      } else {
        const qty = parseFloat(bulkQtyInp.value);
        if (isNaN(qty) || qty <= 0) {
          showStockFormAlert('Please enter a valid quantity', 'error');
          return;
        }
        quantity = qty;
      }

      const cost = parseFloat(costInp.value);
      if (isNaN(cost) || cost < 0) {
        showStockFormAlert('Please enter a valid unit cost', 'error');
        return;
      }

      const reason = reasonSelect.value;
      const supplierId = supplierSelect.value || null;
      const supplierName = supplierId
        ? (localSuppliers.find(s => String(s.id || s._id) === supplierId)?.name || '')
        : null;

      if (reason === 'supplier_credit' && !supplierId) {
        showStockFormAlert('Please select a supplier for Purchase from Supplier', 'error');
        return;
      }
      if (reason === 'opening_stock' && stockSelectedProduct.openingStockPosted) {
        showStockFormAlert('Opening stock already posted for this product. Use Stock Adjustment / Add.', 'error');
        return;
      }

      const reference = refInp.value.trim();
      const notes = notesInp.value.trim();

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';

      const purchaseUnit = stockSelectedProduct.purchaseUnitName
        || stockSelectedProduct.purchaseUnit
        || stockSelectedProduct.stockUnitName
        || stockSelectedProduct.stockUnit
        || 'Pcs';
      const purchaseFactor = Number(stockSelectedProduct.purchaseConversionFactor) > 0
        ? Number(stockSelectedProduct.purchaseConversionFactor)
        : 1;
      const batchNumber = document.getElementById('stock-batch-input')?.value?.trim() || null;
      const expiryDate = document.getElementById('stock-expiry-input')?.value || null;
      if ((stockSelectedProduct.hasExpiry || stockSelectedProduct.isExpiryManaged) && !expiryDate) {
        showStockFormAlert('Expiry date is required for this product', 'error');
        return;
      }
      if (stockSelectedProduct.isBatchManaged && !batchNumber) {
        showStockFormAlert('Batch number is required for this product', 'error');
        return;
      }

      const payload = {
        productId: stockSelectedProduct.id || stockSelectedProduct._id,
        quantity: format === 'box' ? quantity : (parseFloat(bulkQtyInp.value) || quantity),
        unitCost: cost,
        stockType: format,
        stockSourceReason: reason,
        reason: getReasonLabel(reason),
        supplierId,
        supplierName,
        reference,
        notes,
        boxCount: boxCountVal,
        piecesPerBox: piecesPerBoxVal,
        unitName: format === 'box' ? null : purchaseUnit,
        conversionFactor: format === 'box' ? piecesPerBoxVal : purchaseFactor,
        locationId: currentLocationId?.() || undefined,
        idempotencyKey: `stockin-${stockSelectedProduct.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        batchNumber,
        expiryDate,
      };

      const res = await api.pos.addStockIn(payload);
      if (res && res.success) {
        showToast('Stock saved locally. Push to Cloud to sync.', 'success');
        showStockFormAlert('Stock updated on this device. Push to Cloud when you want it on the server.', 'success');

        // Keep product expiry/batch in local catalog so Sell + Expiry pages pick the date
        if (expiryDate || batchNumber) {
          try {
            await api.catalog.saveProduct({
              ...stockSelectedProduct,
              hasExpiry: stockSelectedProduct.hasExpiry || !!expiryDate,
              isExpiryManaged: stockSelectedProduct.isExpiryManaged || stockSelectedProduct.hasExpiry || !!expiryDate,
              isBatchManaged: stockSelectedProduct.isBatchManaged || !!batchNumber,
              expiryDate: expiryDate || stockSelectedProduct.expiryDate || null,
              batchNumber: batchNumber || stockSelectedProduct.batchNumber || null,
            });
          } catch (e) {
            console.warn('Could not update product expiry/batch after stock-in', e);
          }
        }

        // Reset form
        bulkQtyInp.value = '';
        boxCountInp.value = '';
        pcsPerBoxInp.value = '';
        refInp.value = '';
        notesInp.value = '';
        const batchInp = document.getElementById('stock-batch-input');
        const expiryInp = document.getElementById('stock-expiry-input');
        if (batchInp) batchInp.value = '';
        if (expiryInp) expiryInp.value = '';

        // Reload products cache to reflect stock change locally
        if (typeof loadLocalProducts === 'function') {
          await loadLocalProducts();
        }

        // Refresh stock panel data
        await loadStockPanel();
      } else {
        showStockFormAlert(res.message || 'Failed to save stock movement', 'error');
      }
    } catch (err) {
      showStockFormAlert(err.message || 'Error executing stock transaction', 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Save Stock In';
    }
  });
}

function applyStockProductSelection(prod) {
  if (!prod) return;
  stockSelectedProduct = prod;

  const id = String(prod.id || prod._id || '');
  const productSelect = document.getElementById('stock-product-select');
  if (productSelect) productSelect.value = id;

  document.querySelectorAll('#stock-product-list .stock-product-item').forEach((el) => {
    el.classList.toggle('active', String(el.getAttribute('data-product-id') || '') === id);
  });

  const label = document.getElementById('stock-product-picker-label');
  if (label) {
    label.textContent = prod.name || 'Product';
  }

  const banner = document.getElementById('stock-selected-banner');
  if (banner) {
    banner.style.display = 'block';
    banner.textContent = `Selected: ${prod.name || 'Product'}${prod.sku ? ` · SKU ${prod.sku}` : ''}`;
  }

  onStockProductSelected(prod);
}

function resolveProductUnitCost(prod) {
  const raw = prod?.costPrice ?? prod?.cost_price ?? prod?.landingCost ?? prod?.purchasePrice ?? prod?.purchase_price;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function onStockProductSelected(prod) {
  if (!prod) return;

  const unitLabel = document.getElementById('stock-unit-label');
  const preview = document.getElementById('stock-unit-preview');
  const stockUnit = prod.stockUnitName || prod.stockUnit || 'Pcs';
  const purchaseUnit = prod.purchaseUnitName || prod.purchaseUnit || stockUnit;
  const factor = Number(prod.purchaseConversionFactor) > 0 ? Number(prod.purchaseConversionFactor) : 1;

  if (unitLabel) {
    unitLabel.textContent = purchaseUnit;
    unitLabel.style.display = 'inline-block';
  }
  if (preview) {
    preview.textContent = purchaseUnit.toLowerCase() === stockUnit.toLowerCase()
      ? `Quantity in ${stockUnit}`
      : `1 ${purchaseUnit} = ${factor} ${stockUnit}`;
  }

  const costInp = document.getElementById('stock-cost-input');
  if (costInp) {
    costInp.value = String(resolveProductUnitCost(prod));
  }

  const showBatch = !!(prod.isBatchManaged || prod.batchNumber);
  const showExpiry = !!(prod.hasExpiry || prod.isExpiryManaged || prod.expiryDate);
  const group = document.getElementById('stock-batch-expiry-group');
  const batchField = document.getElementById('stock-batch-field');
  const expiryField = document.getElementById('stock-expiry-field');
  const batchInp = document.getElementById('stock-batch-input');
  const expiryInp = document.getElementById('stock-expiry-input');
  if (group) {
    group.style.display = (showBatch || showExpiry) ? 'flex' : 'none';
  }
  if (batchField) batchField.style.display = showBatch ? 'block' : 'none';
  if (expiryField) expiryField.style.display = showExpiry ? 'block' : 'none';
  if (batchInp) batchInp.value = showBatch ? String(prod.batchNumber || '') : '';
  if (expiryInp) {
    const raw = prod.expiryDate ? String(prod.expiryDate).slice(0, 10) : '';
    expiryInp.value = showExpiry ? raw : '';
  }

  const reasonSelect = document.getElementById('stock-reason-select');
  const openingOpt = reasonSelect?.querySelector('option[value="opening_stock"]');
  const openingPosted = prod.openingStockPosted === true;
  if (openingOpt) openingOpt.disabled = openingPosted;
  if (reasonSelect && openingPosted && reasonSelect.value === 'opening_stock') {
    reasonSelect.value = 'physical_adjustment_in';
  }

  recalculateStockFormTotal();
}

function recalculateStockFormTotal() {
  const format = document.getElementById('stock-type-select').value;
  const bulkQty = parseFloat(document.getElementById('stock-qty-input').value) || 0;
  const boxCount = parseFloat(document.getElementById('stock-box-count-input').value) || 0;
  const pcsPerBox = parseFloat(document.getElementById('stock-pieces-per-box-input').value) || 0;
  const cost = parseFloat(document.getElementById('stock-cost-input').value) || 0;

  let qty = 0;
  if (format === 'box') {
    qty = boxCount * pcsPerBox;
    const calcVal = document.getElementById('stock-calc-qty-val');
    if (calcVal) calcVal.textContent = qty;
  } else {
    qty = bulkQty;
  }

  const total = qty * cost;
  const totalValDisp = document.getElementById('stock-total-value');
  if (totalValDisp) {
    totalValDisp.textContent = `${pkr(total)}`;
  }
}

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderStockProductList(query = stockPickerQuery) {
  const list = document.getElementById('stock-product-list');
  const select = document.getElementById('stock-product-select');
  const countEl = document.getElementById('stock-picker-count');
  const pageLabel = document.getElementById('stock-picker-page-label');
  const prevBtn = document.getElementById('stock-picker-prev');
  const nextBtn = document.getElementById('stock-picker-next');
  if (!list) return;

  stockPickerQuery = query;
  const prevId = stockSelectedProduct
    ? String(stockSelectedProduct.id || stockSelectedProduct._id || '')
    : '';
  const filtered = filterStockProducts(query);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / STOCK_PICKER_PAGE_SIZE) || 1);
  if (stockPickerPage > pages) stockPickerPage = pages;
  if (stockPickerPage < 1) stockPickerPage = 1;
  const start = (stockPickerPage - 1) * STOCK_PICKER_PAGE_SIZE;
  const shown = filtered.slice(start, start + STOCK_PICKER_PAGE_SIZE);

  if (countEl) {
    countEl.textContent = total
      ? `${total} product${total === 1 ? '' : 's'} · showing ${shown.length}`
      : '0 products';
  }
  if (pageLabel) pageLabel.textContent = `Page ${stockPickerPage} / ${pages}`;
  if (prevBtn) prevBtn.disabled = stockPickerPage <= 1;
  if (nextBtn) nextBtn.disabled = stockPickerPage >= pages;

  if (!filtered.length) {
    list.innerHTML = `<button type="button" class="stock-product-item" disabled>No matching products</button>`;
    if (select) select.innerHTML = `<option value="">No matching products</option>`;
    return;
  }

  list.innerHTML = shown.map((p) => {
    const id = String(p.id || p._id || '');
    const unit = p.stockUnitName || p.stockUnit || 'Pcs';
    const stockStr = p.currentStock != null ? `${p.currentStock} ${unit}` : `0 ${unit}`;
    const active = prevId && prevId === id ? ' active' : '';
    return `<button type="button" class="stock-product-item${active}" data-product-id="${escapeHtmlAttr(id)}" role="option">
      ${escapeHtmlAttr(p.name || 'Unnamed')}
      <span class="meta">SKU: ${escapeHtmlAttr(p.sku || 'N/A')} · Stock: ${escapeHtmlAttr(stockStr)} · Cost: ${escapeHtmlAttr(pkr(resolveProductUnitCost(p)))}</span>
    </button>`;
  }).join('');

  if (select) {
    select.innerHTML = shown.map((p) => {
      const id = String(p.id || p._id || '');
      return `<option value="${escapeHtmlAttr(id)}">${escapeHtmlAttr(p.name || '')}</option>`;
    }).join('');
    if (prevId) select.value = prevId;
  }
}

function getReasonLabel(reason) {
  switch (reason) {
    case 'opening_stock': return 'Opening Stock';
    case 'supplier_credit': return 'Purchase from Supplier (Pay Later)';
    case 'physical_adjustment_in': return 'Stock Adjustment / Add';
    case 'owner_contribution': return 'Owner Contribution';
    case 'free_sample': return 'Free / Sample / Gift';
    case 'cash_purchase': return 'Cash / Bank Purchase';
    case 'transfer_in': return 'Transfer In';
    default: return 'Stock In';
  }
}

function showStockFormAlert(msg, type = 'error') {
  const alertEl = document.getElementById('stock-form-alert');
  if (!alertEl) return;
  alertEl.className = `stock-alert ${type}`;
  alertEl.textContent = msg;
  alertEl.style.display = 'block';
  if (type === 'success') {
    setTimeout(() => { alertEl.style.display = 'none'; }, 5000);
  }
}

// Loads product lists, suppliers, and movements list
async function loadStockPanel() {
  try {
    // Refresh products (listProducts also backfills cost from API cache when SQLite cost is 0)
    if (typeof loadLocalProducts === 'function') {
      await loadLocalProducts();
    }

    // Refresh picker list from full local catalog (keeps current search/page)
    renderStockProductList(stockPickerQuery || document.getElementById('stock-picker-search')?.value || '');

    // Fill suppliers dropdown
    const supSelect = document.getElementById('stock-supplier-select');
    if (supSelect) {
      const suppliers = Array.isArray(localSuppliers) ? localSuppliers : [];
      supSelect.innerHTML = `<option value="">Select supplier...</option>` + suppliers.map(s =>
        `<option value="${escapeHtmlAttr(s.id || s._id)}">${escapeHtmlAttr(s.name)}</option>`
      ).join('');
    }

    // Fetch stock movements from SQLite
    const res = await api.pos.listStockMovements({ limit: 100 });
    if (res && res.success) {
      stockMovementsList = res.data || [];
      renderStockMovementsHistory();
    }
  } catch (err) {
    console.error('Error loading stock panel data:', err);
  }
}

function renderStockMovementsHistory() {
  const body = document.getElementById('stock-history-table-body');
  if (!body) return;

  if (!stockMovementsList.length) {
    body.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:30px; color:var(--muted);">No stock movements recorded yet.</td></tr>`;
    return;
  }

  body.innerHTML = stockMovementsList.map(m => {
    const dateStr = new Date(m.createdAt).toLocaleString();
    const costStr = m.unitCost != null ? pkr(m.unitCost) : pkr(0);
    const totalStr = m.totalCost != null ? pkr(m.totalCost) : pkr(0);
    const typeBadge = m.type === 'stock_in'
      ? `<span class="badge-type in">Stock In</span>`
      : `<span class="badge-type out">Stock Out</span>`;

    const qtyStr = `${m.quantity} ${m.unit || 'Pcs'}`;
    const qtySign = m.type === 'stock_out' ? '-' : '+';
    const afterStr = m.newStock != null ? `${m.newStock} ${m.unit || 'Pcs'}` : '—';
    const supplierStr = m.supplierName || '—';
    const formatStr = m.stockType === 'box' ? 'Boxed' : 'Bulk';

    return `
      <tr>
        <td>${dateStr}</td>
        <td><strong>${m.productName}</strong></td>
        <td>${m.reason || 'Stock Adjust'}</td>
        <td>${formatStr}</td>
        <td>${typeBadge} <strong>${qtySign}${qtyStr}</strong></td>
        <td>${afterStr}</td>
        <td>${costStr}</td>
        <td><strong>${totalStr}</strong></td>
        <td>${supplierStr}</td>
      </tr>
    `;
  }).join('');
}

// ─── Expiry Tracking panel ───────────────────────────────────────────────────
let expiryFilter = 'near';

function getExpiryTrackedProducts() {
  const list = Array.isArray(localProducts) ? localProducts : [];
  return list
    .filter((p) => p && (p.hasExpiry || p.isExpiryManaged || p.expiryDate) && p.isActive !== false)
    .map((p) => {
      const status = getExpiryStatus(p);
      return { product: p, status };
    })
    .filter((row) => row.status);
}

async function loadExpiryPanel() {
  try {
    if (typeof loadLocalProducts === 'function') {
      await loadLocalProducts();
    }
  } catch (e) {
    console.warn('loadExpiryPanel products refresh failed', e);
  }
  renderExpiryPanel();
}

function renderExpiryPanel() {
  const rows = getExpiryTrackedProducts();
  const expired = rows.filter((r) => r.status.state === 'expired');
  const near = rows.filter((r) => r.status.state === 'near');
  const trackedEl = document.getElementById('expiry-count-tracked');
  const nearEl = document.getElementById('expiry-count-near');
  const expiredEl = document.getElementById('expiry-count-expired');
  if (trackedEl) trackedEl.textContent = String(rows.length);
  if (nearEl) nearEl.textContent = String(near.length);
  if (expiredEl) expiredEl.textContent = String(expired.length);

  document.querySelectorAll('[data-expiry-filter]').forEach((btn) => {
    const f = btn.getAttribute('data-expiry-filter');
    btn.classList.toggle('accent', f === expiryFilter);
    btn.classList.toggle('ghost', f !== expiryFilter);
  });

  let shown = rows;
  if (expiryFilter === 'near') shown = near;
  else if (expiryFilter === 'expired') shown = expired;

  shown = [...shown].sort((a, b) => (a.status.daysLeft ?? 0) - (b.status.daysLeft ?? 0));

  const body = document.getElementById('expiry-table-body');
  if (!body) return;
  if (!shown.length) {
    body.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:28px;">No ${expiryFilter === 'all' ? 'expiry-tracked' : expiryFilter === 'near' ? 'near-expiry' : 'expired'} products</td></tr>`;
    return;
  }

  body.innerHTML = shown.map(({ product: p, status }) => {
    const badgeColor = status.state === 'expired'
      ? 'background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;'
      : status.state === 'near'
        ? 'background:#fff7ed;color:#c2410c;border:1px solid #fed7aa;'
        : 'background:#f0fdf4;color:#15803d;border:1px solid #bbf7d0;';
    const daysLabel = status.daysLeft < 0
      ? `${Math.abs(status.daysLeft)}d ago`
      : String(status.daysLeft);
    return `<tr>
      <td>
        <strong>${escapeHtmlAttr(p.name || '')}</strong>
        <div style="font-size:11px;color:var(--muted);">SKU: ${escapeHtmlAttr(p.sku || 'N/A')}</div>
      </td>
      <td>${escapeHtmlAttr(p.batchNumber || '—')}</td>
      <td style="text-align:right;">${escapeHtmlAttr(String(p.currentStock ?? 0))} ${escapeHtmlAttr(p.stockUnitName || p.stockUnit || 'Pcs')}</td>
      <td>${escapeHtmlAttr(formatExpiryDate(status.date))}</td>
      <td style="text-align:right;font-weight:700;">${escapeHtmlAttr(daysLabel)}</td>
      <td><span style="display:inline-block;padding:3px 8px;border-radius:999px;font-size:11px;font-weight:700;${badgeColor}">${escapeHtmlAttr(status.label)}</span></td>
    </tr>`;
  }).join('');
}

function initExpiryPanel() {
  document.getElementById('btn-refresh-expiry')?.addEventListener('click', () => {
    void loadExpiryPanel();
  });
  document.querySelectorAll('[data-expiry-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      expiryFilter = btn.getAttribute('data-expiry-filter') || 'near';
      renderExpiryPanel();
    });
  });
}



bindPosBin('sales-bin', 'sales', loadSalesRegister);

bindPosBin('items-bin', 'items', afterProductChange);

const openDocumentTab = tab => () =>
  document.querySelector(`.tab-btn[data-tab="${tab}"]`)?.click();
document.getElementById('open-estimates')?.addEventListener('click', openDocumentTab('estimates'));
document.getElementById('open-sales-orders')?.addEventListener('click', openDocumentTab('sales-orders'));
document.getElementById('open-delivery-notes')?.addEventListener('click', openDocumentTab('delivery-notes'));
document.getElementById('estimate-settings')?.addEventListener('click', () => {
  openDocumentTab('estimates')();
  const frame = document.querySelector('#tab-estimates iframe.doc-frame');
  if (!frame) return;
  let tries = 30;
  const open = () => {
    if (frame.contentWindow?.__estOpenSettings) frame.contentWindow.__estOpenSettings();
    else if (tries-- > 0) setTimeout(open, 150);
  };
  open();
});
