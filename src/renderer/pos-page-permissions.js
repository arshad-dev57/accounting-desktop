/* Page-wise POS permissions — desktop mirror of the mobile app's
 * `PosPagePermissions`. Admin allots `pos-*` page keys via
 * PUT /api/admin/users/:id/permissions; login applies them to the sidebar.
 */
(function () {
  'use strict';

  const CATALOG = [
    { page: 'pos-dashboard', label: 'Dashboard', cashierDefault: true },
    { page: 'pos-sell', label: 'New Sale', cashierDefault: true },
    { page: 'pos-sales', label: 'Sales', cashierDefault: true },
    { page: 'pos-estimates', label: 'Quotations / Estimates', cashierDefault: true },
    { page: 'pos-sales-orders', label: 'Sales Orders', cashierDefault: true },
    { page: 'pos-delivery-notes', label: 'Delivery Notes', cashierDefault: true },
    { page: 'pos-returns', label: 'Returns', cashierDefault: true },
    { page: 'pos-held', label: 'Held', cashierDefault: true },
    { page: 'pos-customers', label: 'Customers', cashierDefault: true },
    { page: 'pos-suppliers', label: 'Suppliers' },
    { page: 'pos-purchases', label: 'Purchases' },
    { page: 'pos-categories', label: 'Categories' },
    { page: 'pos-products', label: 'Items', cashierDefault: true },
    { page: 'pos-units', label: 'Units' },
    { page: 'pos-inventory', label: 'Inventory / Stock In' },
    { page: 'pos-expiry', label: 'Expiry' },
    { page: 'pos-reports', label: 'Reports', cashierDefault: true },
    { page: 'pos-admin', label: 'POS Admin' },
    { page: 'pos-accounts', label: 'Accounts & Payments' },
    { page: 'pos-restaurant', label: 'Restaurant' },
    { page: 'pos-deals', label: 'Deals', cashierDefault: true },
    { page: 'pos-price-list', label: 'Prices', cashierDefault: true },
    { page: 'pos-settings', label: 'Settings', cashierDefault: true },
    { page: 'pos-profile', label: 'Profile & Company' },
  ];

  // Desktop sidebar `data-tab` → permission page key.
  const TAB_PAGE = {
    'sell': 'pos-sell',
    'ready-orders': 'pos-restaurant',
    'returns': 'pos-returns',
    'held': 'pos-held',
    'customers': 'pos-customers',
    'payment-in': 'pos-accounts',
    'payment-out': 'pos-accounts',
    'suppliers': 'pos-suppliers',
    'sales': 'pos-sales',
    'estimates': 'pos-estimates',
    'sales-orders': 'pos-sales-orders',
    'delivery-notes': 'pos-delivery-notes',
    'purchases': 'pos-purchases',
    'price-list': 'pos-price-list',
    'categories': 'pos-categories',
    'products': 'pos-products',
    'units': 'pos-units',
    'stock': 'pos-inventory',
    'expiry': 'pos-expiry',
    'reports': 'pos-reports',
    'accounts': 'pos-accounts',
    'company': 'pos-profile',
    'settings': 'pos-settings',
  };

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

  function isManagerUser(user) {
    return (
      isAdminUser(user) ||
      String(user?.role || '').toLowerCase().trim() === 'manager'
    );
  }

  function grantedPagesFromUser(user) {
    const raw = user?.permissions;
    if (!Array.isArray(raw)) return new Set();
    const out = new Set();
    for (const item of raw) {
      const page = String(item?.page || '').trim().toLowerCase();
      if (!page) continue;
      const canView =
        page === 'pos-profile' ? item.canView === true : item.canView !== false;
      if (!canView) continue;
      out.add(page);
      // Legacy aliases from older seeds / web roles.
      if (page === 'pos' || page === 'pos-register') {
        out.add('pos-sell');
        out.add('pos-sales');
        out.add('pos-dashboard');
        out.add('pos-price-list');
      }
      if (page === 'pos-sales') {
        out.add('pos-price-list');
        out.add('pos-estimates');
        out.add('pos-sales-orders');
        out.add('pos-delivery-notes');
      }
      if (page === 'pos-management') out.add('pos-admin');
    }
    return out;
  }

  function defaultCashierPages() {
    return new Set(CATALOG.filter((p) => p.cashierDefault).map((p) => p.page));
  }

  function canViewPage(page, user) {
    if (!user) return false;
    const key = String(page || '').trim().toLowerCase();
    if (!key) return false;
    if (key === 'pos-profile') {
      return isAdminUser(user) || grantedPagesFromUser(user).has(key);
    }
    if (isManagerUser(user)) return true;
    const granted = grantedPagesFromUser(user);
    if (!granted.size) return defaultCashierPages().has(key);
    return granted.has(key);
  }

  function canViewTab(tab, user) {
    const page = TAB_PAGE[tab];
    if (!page) return true; // unmapped tab = always visible
    return canViewPage(page, user);
  }

  function toApiPayload(pages) {
    return [...pages].map((page) => ({
      page,
      canView: true,
      canCreate: false,
      canEdit: false,
      canDelete: false,
    }));
  }

  function labelForPage(page) {
    return CATALOG.find((p) => p.page === page)?.label || page;
  }

  window.PosPagePerms = {
    CATALOG,
    TAB_PAGE,
    isAdminUser,
    isManagerUser,
    grantedPagesFromUser,
    defaultCashierPages,
    canViewPage,
    canViewTab,
    toApiPayload,
    labelForPage,
  };
})();
