
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const ALLOWED_CHANNELS = new Set([
  'window:minimize',
  'window:maximize',
  'window:close',
  'window:isMaximized',
  'auth:saveSession',
  'auth:getSession',
  'auth:clearSession',
  'auth:login',
  'auth:listCompanies',
  'auth:selectCompany',
  'auth:openLogin',
  'auth:logout',
  'auth:checkAccess',
  'app:getInfo',
  'app:openExternal',
  'backup:getStatus',
  'backup:saveSettings',
  'backup:connect',
  'backup:disconnect',
  'backup:runNow',
  'backup:list',
  'backup:restore',
  'backup:exportLocal',
  'backup:restoreLocal',
  'codes:qrSvg',
  'print:showDialog',
  'print:thermalReceipt',
  'print:a4Html',
  'pos:listTerminals',
  'pos:getCurrentShift',
  'pos:getActiveShift',
  'pos:openShift',
  'pos:resumeShift',
  'pos:closeShift',
  'pos:searchProducts',
  'pos:openEstimates',
  'estimate:call',
  'pos:completeSale',
  'pos:enterShift',
  'pos:enterSell',
  'pos:enterRestaurantPos',
  'pos:restaurantKitchenQueue',
  'pos:restaurantReadyQueue',
  'pos:restaurantKitchenStations',
  'pos:restaurantMarkPreparing',
  'pos:restaurantMarkReady',
  'pos:restaurantMarkPaid',
  'pos:restaurantCreateOrder',
  'pos:getShiftHistory',
  'pos:suspendShift',
  'pos:recordCashFlow',
  'pos:byBarcode',
        'pos:holdSale',
  'pos:getHeldSales',
  'pos:deleteHeldSale',
  'pos:syncOfflineReturns',
  'pos:getSyncStatus',
  'pos:pushAccountsQueue',
  'pos:pullAccountsFromCloud',
  'pos:accountsDashboard',
  'pos:accountsList',
  'pos:partyLedger',
  'pos:accountsCreate',
  'pos:listPurchases',
  'pos:createPurchase',
  'pos:payPurchase',
  'pos:listPurchasePayments',
  'pos:recordSupplierPayment',
  'pos:paymentParties',
  'pos:paymentHistory',
  'pos:accountsSaveClosing',
  'pos:accountsClosingHistory',
  'pos:accountsDaybook',
  'pos:accountsBook',
  'pos:accountsLedger',
  'pos:accountsReport',
  'pos:processReturn',
  'pos:listLocalSales',
  'pos:listLocalReturns',
  'pos:getReturnSummary',
  'pos:clearReturnsQueue',
  'pos:getShiftReport',
  'pos:getDailyReport',
  'pos:verifyManager',
  'pos:getCategories',
  'pos:searchCustomers',
  'pos:createCustomer',
  'pos:getNextCustomerNumber',
  'pos:getCustomerCreditInfo',
  'pos:getReceiptSettings',
  'pos:getDocumentSettings',
  'pos:saveDocumentSettings',
  'pos:getPrintSettings',
  'pos:savePrintSettings',
  'pos:getSalesPrintLayout',
  'pos:saveSalesPrintLayout',
  'pos:getInvoiceSerial',
  'pos:saveInvoiceSerial',
  'pos:renumberEmptyInvoices',
  'pos:getRestaurantTokenSettings',
  'pos:saveRestaurantTokenSettings',
  'pos:allocateRestaurantToken',
  'pos:resetRestaurantToken',
  'pos:getProfile',
  'pos:getCurrentCompany',
  'pos:updateCurrentCompany',
  'pos:createTerminal',
  'pos:updateTerminal',
  'pos:deleteTerminal',
  'pos:refreshScopeCache',
  'pos:listUsers',
  'pos:assignUserTerminal',
  'pos:updateUserPermissions',
  'pos:createUser',
  'pos:reopenShift',
  'pos:listSales',
  'pos:getSale',
  'pos:recentSalePrices',
  'pos:updateSale',
  'pos:voidSale',
  'pos:deleteSale',
  'pos:listBin',
  'pos:changeBin',
  'pos:convertToInvoice',
  'pos:deleteAllSales',
  'pos:getAuditLogs',
  'pos:saveReceiptSettings',
  'pos:enterManagement',
  'pos:listLocations',
  'pos:syncMasterData',
  'pos:pushMasterData',
  'pos:syncBidirectional',
  'pos:getMasterSyncStatus',
  'pos:enterRegister',
  'pos:enterCategories',
  'catalog:list',
  'catalog:listSuppliers',
  'catalog:saveSupplier',
  'catalog:deleteSupplier',
  'catalog:saveCategory',
  'catalog:deleteCategory',
  'catalog:saveSubcategory',
  'catalog:deleteSubcategory',
  'catalog:listProducts',
  'catalog:saveProduct',
  'catalog:deleteProduct',
  'catalog:setProductStatus',
  'pos:addStockIn',
  'pos:addStockOut',
  'pos:listStockMovements',
  'pos:getRecipe',
  'pos:saveRecipe',
  'sales:getOrders',
  'sales:createOrder',
  'sales:updateStatus',
  'sales:cancelOrder',
  'sales:deleteOrder',
  'sales:enterSales',
  'customers:list',
  'customers:search',
  'customers:listAccounts',
  'customers:getAccount',
  'customers:getCloud',
  'customers:update',
  'customers:postEntry',
  'reports:getData',
  'products:list',
  'tax:getContext',
  'tax:refreshContext',
  'tax:setEnabled',
  'onesignal:push',
  'onesignal:status',
  'onesignal:getStatus',
]);

function invoke(channel, payload) {
  if (!ALLOWED_CHANNELS.has(channel)) {
    return Promise.reject(new Error(`Blocked IPC channel: ${channel}`));
  }
  return ipcRenderer.invoke(channel, payload);
}

function buildSeedScript(session) {
  if (!session?.accessToken) return '';
  const userJson =
    typeof session.user === 'string'
      ? session.user
      : session.user
        ? JSON.stringify(session.user)
        : '';
  return `(function(){
    try {
      localStorage.setItem('auth_token', ${JSON.stringify(session.accessToken)});
      localStorage.setItem('refresh_token', ${JSON.stringify(session.refreshToken || '')});
      ${userJson ? `localStorage.setItem('user', ${JSON.stringify(userJson)});` : ''}
      localStorage.setItem('has_subscription_access', '1');
    } catch (e) {}
  })();`;
}

function seedRendererSession() {
  try {
    if (typeof location === 'undefined' || location.protocol === 'file:') return;
    const session = ipcRenderer.sendSync('auth:getSessionSync');
    if (!session?.accessToken) return;

    try {
      localStorage.setItem('auth_token', session.accessToken);
      if (session.refreshToken) localStorage.setItem('refresh_token', session.refreshToken);
      if (session.user) {
        localStorage.setItem(
          'user',
          typeof session.user === 'string' ? session.user : JSON.stringify(session.user)
        );
      }
      localStorage.setItem('has_subscription_access', '1');
    } catch {
      // isolated world may throw; page world is set below
    }

    const script = buildSeedScript(session);
    if (script) {
      webFrame.executeJavaScript(script).catch(() => {});
    }
  } catch (err) {
    console.warn('[desktop preload] session seed failed', err?.message || err);
  }
}

seedRendererSession();
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', seedRendererSession);
}

contextBridge.exposeInMainWorld('bisonDesktop', {
  isDesktop: true,
  window: {
    minimize: () => invoke('window:minimize'),
    maximize: () => invoke('window:maximize'),
    close: () => invoke('window:close'),
    isMaximized: () => invoke('window:isMaximized'),
    onMaximizedChange: (callback) => {
      const listener = (_event, value) => callback(Boolean(value));
      ipcRenderer.on('window:maximized', listener);
      return () => ipcRenderer.removeListener('window:maximized', listener);
    },
  },
  auth: {
    login: (email, password) => invoke('auth:login', { email, password }),
    listCompanies: () => invoke('auth:listCompanies'),
    selectCompany: (companyId) => invoke('auth:selectCompany', { companyId }),
    openLogin: () => invoke('auth:openLogin'),
    saveSession: (session) => invoke('auth:saveSession', session),
    getSession: () => invoke('auth:getSession'),
    clearSession: () => invoke('auth:clearSession'),
    logout: (payload) => invoke('auth:logout', payload || null),
    checkAccess: () => invoke('auth:checkAccess'),
    onExpired: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('auth:expired', listener);
      return () => ipcRenderer.removeListener('auth:expired', listener);
    },
    onCompanyInactive: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('auth:company-inactive', listener);
      return () => ipcRenderer.removeListener('auth:company-inactive', listener);
    },
    onAccessDenied: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('auth:access-denied', listener);
      return () => ipcRenderer.removeListener('auth:access-denied', listener);
    },
  },
  pos: {
    listTerminals: () => invoke('pos:listTerminals'),
    listLocations: () => invoke('pos:listLocations'),
    getCurrentShift: () => invoke('pos:getCurrentShift'),
    getActiveShift: () => invoke('pos:getActiveShift'),
    openShift: (payload) => invoke('pos:openShift', payload),
    resumeShift: (shiftId) => invoke('pos:resumeShift', shiftId),
    closeShift: (payload) => invoke('pos:closeShift', payload),
    searchProducts: (query, locationId) =>
      invoke(
        'pos:searchProducts',
        query && typeof query === 'object' && !Array.isArray(query)
          ? query
          : { query, locationId }
      ),
    openEstimates: (settings, kind) => invoke('pos:openEstimates',{settingsPage:settings,kind}),
    completeSale: (payload) => invoke('pos:completeSale', payload),
    enterShift: () => invoke('pos:enterShift'),
    enterSell: () => invoke('pos:enterSell'),
    enterRestaurantPos: (tab) => invoke('pos:enterRestaurantPos', tab),
    restaurantKitchenQueue: (query) => invoke('pos:restaurantKitchenQueue', query || {}),
    restaurantReadyQueue: (query) => invoke('pos:restaurantReadyQueue', query || {}),
    restaurantKitchenStations: () => invoke('pos:restaurantKitchenStations'),
    restaurantMarkPreparing: (payload) => invoke('pos:restaurantMarkPreparing', payload),
    restaurantMarkReady: (payload) => invoke('pos:restaurantMarkReady', payload),
    restaurantMarkPaid: (payload) => invoke('pos:restaurantMarkPaid', payload),
    restaurantCreateOrder: (payload) => invoke('pos:restaurantCreateOrder', payload),
    getRecipe: (menuProductId) => invoke('pos:getRecipe', menuProductId),
    saveRecipe: (menuProductId, payload) => invoke('pos:saveRecipe', menuProductId, payload),
    // Expanded layout methods
    getShiftHistory: (paramsString) => invoke('pos:getShiftHistory', paramsString),
    suspendShift: (shiftId) => invoke('pos:suspendShift', shiftId),
    recordCashFlow: (payload) => invoke('pos:recordCashFlow', payload),
    byBarcode: (code, locationId) => invoke('pos:byBarcode', { code, locationId }),
    holdSale: (payload) => invoke('pos:holdSale', payload),
    getHeldSales: () => invoke('pos:getHeldSales'),
    deleteHeldSale: (id) => invoke('pos:deleteHeldSale', id),
    syncOfflineReturns: () => invoke('pos:syncOfflineReturns'),
    getSyncStatus: () => invoke('pos:getSyncStatus'),
    pushAccountsQueue: (payload) => invoke('pos:pushAccountsQueue', payload || {}),
    pullAccountsFromCloud: () => invoke('pos:pullAccountsFromCloud'),
    accountsDashboard: (params) => invoke('pos:accountsDashboard', params || {}),
    accountsList: (params) => invoke('pos:accountsList', params || {}),
    partyLedger: payload => invoke('pos:partyLedger',payload),
    accountsCreate: (payload) => invoke('pos:accountsCreate', payload),
    listPurchases: (payload) => invoke('pos:listPurchases', payload),
    createPurchase: (payload) => invoke('pos:createPurchase', payload),
    payPurchase: (payload) => invoke('pos:payPurchase', payload),
    listPurchasePayments: (payload) => invoke('pos:listPurchasePayments', payload),
    recordSupplierPayment: (payload) => invoke('pos:recordSupplierPayment', payload),
    paymentParties: (payload) => invoke('pos:paymentParties', payload || {}),
    paymentHistory: (payload) => invoke('pos:paymentHistory', payload || {}),
    accountsSaveClosing: (payload) => invoke('pos:accountsSaveClosing', payload || {}),
    accountsClosingHistory: () => invoke('pos:accountsClosingHistory'),
    accountsDaybook: (params) => invoke('pos:accountsDaybook', params || {}),
    accountsBook: (params) => invoke('pos:accountsBook', params || {}),
    accountsLedger: (params) => invoke('pos:accountsLedger', params || {}),
    accountsReport: (params) => invoke('pos:accountsReport', params || {}),
    processReturn: (payload) => invoke('pos:processReturn', payload),
    listLocalSales: () => invoke('pos:listLocalSales'),
    listLocalReturns: () => invoke('pos:listLocalReturns'),
    getReturnSummary: (saleId) => invoke('pos:getReturnSummary', saleId),
    clearReturnsQueue: () => invoke('pos:clearReturnsQueue'),
    getShiftReport: (shiftId) => invoke('pos:getShiftReport', shiftId),
    getDailyReport: (paramsString) => invoke('pos:getDailyReport', paramsString),
    verifyManager: (payload) => invoke('pos:verifyManager', payload),
    getCategories: (paramsString) => invoke('pos:getCategories', paramsString),
    searchCustomers: (q, limit) => invoke('pos:searchCustomers', { q, limit }),
    createCustomer: (payload) => invoke('pos:createCustomer', payload),
    getNextCustomerNumber: () => invoke('pos:getNextCustomerNumber'),
    getCustomerCreditInfo: (customerId) => invoke('pos:getCustomerCreditInfo', customerId),
    getReceiptSettings: () => invoke('pos:getReceiptSettings'),
    getDocumentSettings: () => invoke('pos:getDocumentSettings'),
    saveDocumentSettings: (body) => invoke('pos:saveDocumentSettings', body),
    getPrintSettings: () => invoke('pos:getPrintSettings'),
    savePrintSettings: (body) => invoke('pos:savePrintSettings', body),
    getSalesPrintLayout: () => invoke('pos:getSalesPrintLayout'),
    saveSalesPrintLayout: (layout) => invoke('pos:saveSalesPrintLayout', layout),
    getInvoiceSerial: () => invoke('pos:getInvoiceSerial'),
    saveInvoiceSerial: (payload) => invoke('pos:saveInvoiceSerial', payload),
    renumberEmptyInvoices: () => invoke('pos:renumberEmptyInvoices'),
    getRestaurantTokenSettings: () => invoke('pos:getRestaurantTokenSettings'),
    saveRestaurantTokenSettings: (payload) => invoke('pos:saveRestaurantTokenSettings', payload),
    allocateRestaurantToken: () => invoke('pos:allocateRestaurantToken'),
    resetRestaurantToken: () => invoke('pos:resetRestaurantToken'),
    getProfile: (forceRefresh = false) => invoke('pos:getProfile', forceRefresh),
    getCurrentCompany: () => invoke('pos:getCurrentCompany'),
    updateCurrentCompany: (body) => invoke('pos:updateCurrentCompany', body),
    // POS Management / Admin APIs
    createTerminal: (body) => invoke('pos:createTerminal', body),
    updateTerminal: (id, body) => invoke('pos:updateTerminal', { id, body }),
    deleteTerminal: (id) => invoke('pos:deleteTerminal', id),
    refreshScopeCache: () => invoke('pos:refreshScopeCache'),
    listUsers: () => invoke('pos:listUsers'),
    assignUserTerminal: (payload) => invoke('pos:assignUserTerminal', payload),
    updateUserPermissions: (payload) => invoke('pos:updateUserPermissions', payload),
    createUser: (payload) => invoke('pos:createUser', payload),
    reopenShift: (id) => invoke('pos:reopenShift', id),
    listSales: (paramsString) => invoke('pos:listSales', paramsString),
    getSale: (id) => invoke('pos:getSale', id),
    recentSalePrices:(id,limit)=>invoke('pos:recentSalePrices',id,limit),
    updateSale: (id, body) => invoke('pos:updateSale', { id, body }),
    voidSale: (id, body) => invoke('pos:voidSale', { id, body }),
    deleteSale: (id) => invoke('pos:deleteSale', id),
    listBin: (kind) => invoke('pos:listBin', kind),
    changeBin: (kind, id, restore) => invoke('pos:changeBin', kind, id, restore),
    convertToInvoice: (id, body) => invoke('pos:convertToInvoice', { id, body }),
    deleteAllSales: () => invoke('pos:deleteAllSales'),
    getAuditLogs: (paramsString) => invoke('pos:getAuditLogs', paramsString),
    saveReceiptSettings: (body) => invoke('pos:saveReceiptSettings', body),
    enterManagement: () => invoke('pos:enterManagement'),
    syncMasterData: (payload) => invoke('pos:syncMasterData', payload),
    syncBidirectional: () => invoke('pos:syncBidirectional'),
    pushMasterData: () => invoke('pos:pushMasterData'),
    getMasterSyncStatus: () => invoke('pos:getMasterSyncStatus'),
    enterRegister: () => invoke('pos:enterRegister'),
    enterCategories: () => invoke('pos:enterCategories'),
    addStockIn: (payload) => invoke('pos:addStockIn', payload),
    addStockOut: (payload) => invoke('pos:addStockOut', payload),
    listStockMovements: (paramsString) => invoke('pos:listStockMovements', paramsString),
  },
  catalog: {
    list: () => invoke('catalog:list'),
    listSuppliers: (opts) => invoke('catalog:listSuppliers', opts),
    saveSupplier: (payload) => invoke('catalog:saveSupplier', payload),
    deleteSupplier: (id) => invoke('catalog:deleteSupplier', id),
    saveCategory: (payload) => invoke('catalog:saveCategory', payload),
    deleteCategory: (id) => invoke('catalog:deleteCategory', id),
    saveSubcategory: (payload) => invoke('catalog:saveSubcategory', payload),
    deleteSubcategory: (id) => invoke('catalog:deleteSubcategory', id),
    listProducts: (options) => invoke('catalog:listProducts', options),
    saveProduct: (payload) => invoke('catalog:saveProduct', payload),
    deleteProduct: (id) => invoke('catalog:deleteProduct', id),
    setProductStatus: (id, active) => invoke('catalog:setProductStatus', id, active),
  },
  sales: {
    getOrders: (params) => invoke('sales:getOrders', params),
    createOrder: (data) => invoke('sales:createOrder', data),
    updateStatus: (id, status, reason) => invoke('sales:updateStatus', { id, status, reason }),
    cancelOrder: (id, reason) => invoke('sales:cancelOrder', { id, reason }),
    deleteOrder: (id) => invoke('sales:deleteOrder', { id }),
    enterSales: () => invoke('sales:enterSales'),
  },
  customers: {
    list: (params) => invoke('customers:list', params),
    search: (q, limit) => invoke('customers:search', { q, limit }),
    listAccounts: (params) => invoke('customers:listAccounts', params),
    getAccount: (id) => invoke('customers:getAccount', id),
    getCloud: (id) => invoke('customers:getCloud', id),
    update: (id, patch) => invoke('customers:update', { id, patch }),
    /** { customerId, action: PAYMENT|ACCOUNT_SET|CREDIT_ISSUE|CREDIT_ADJUST|POINTS_ADJUST, amount?, points?, method?, note? } */
    postEntry: (entry) => invoke('customers:postEntry', entry),
  },
  reports: {
    getData: (params) => invoke('reports:getData', params),
  },
  products: {
    list: (params) => invoke('products:list', params),
  },
  tax: {
    getContext: () => invoke('tax:getContext'),
    refreshContext: () => invoke('tax:refreshContext'),
    setEnabled: (enabled) => invoke('tax:setEnabled', enabled),
  },
  kitchen: {
    onNewOrder: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('kitchen:new-order', listener);
      return () => ipcRenderer.removeListener('kitchen:new-order', listener);
    },
    onNotificationClick: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('kitchen:notification-click', listener);
      return () => ipcRenderer.removeListener('kitchen:notification-click', listener);
    },
    onNotificationsCleared: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('desktop:notifications-cleared', listener);
      return () => ipcRenderer.removeListener('desktop:notifications-cleared', listener);
    },
  },
  onesignal: {
    reportPush: (payload) => ipcRenderer.invoke('onesignal:push', payload),
    reportStatus: (payload) => ipcRenderer.invoke('onesignal:status', payload),
    getStatus: () => ipcRenderer.invoke('onesignal:getStatus'),
  },
  app: {
    getInfo: () => invoke('app:getInfo'),
    openExternal: (url) => invoke('app:openExternal', url),
  },
  backup: {
    getStatus: () => invoke('backup:getStatus'),
    saveSettings: (payload) => invoke('backup:saveSettings', payload),
    connect: () => invoke('backup:connect'),
    disconnect: () => invoke('backup:disconnect'),
    runNow: () => invoke('backup:runNow'),
    list: () => invoke('backup:list'),
    restore: (fileId) => invoke('backup:restore', fileId),
    exportLocal: () => invoke('backup:exportLocal'),
    restoreLocal: () => invoke('backup:restoreLocal'),
  },
  codes: {
    qrSvg: (text, size) => invoke('codes:qrSvg', { text, size }),
  },
  print: {
    showDialog: (options) => invoke('print:showDialog', options),
    /** HTML receipt → mono bitmap → thermal print (solid black like printer self-test). */
    thermalReceipt: (html, widthMm) => invoke('print:thermalReceipt', { html, widthMm }),
    a4Html: (html, pageSize = 'A4', action = 'print', name, copies, phone, text) => invoke('print:a4Html', { html, pageSize, action, name, copies, phone, text }),
  },
});

// Bridge for the embedded order-document pages (estimates / sales orders /
// delivery notes) — also picked up inside their iframes in the sell window.
contextBridge.exposeInMainWorld('estimateDesktop', {
  call: (action, args) => ipcRenderer.invoke('estimate:call', action, args),
});
