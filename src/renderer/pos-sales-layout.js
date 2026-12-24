/* global window, document, localStorage */
/* Sales invoice / report print layouts — same 4 formats as web Settings → Sales Layout. */

'use strict';

(function (global) {
  var KEY = 'pos_sales_print_layout';
  var LAYOUTS = [
    { value: 'sales_tax', label: 'Sales Tax Invoice', description: 'Existing tax invoice format' },
    { value: 'procurement', label: 'Procurement', description: 'Monochrome letterhead and a prominent document number' },
    { value: 'confirmation', label: 'Confirmation', description: 'Navy letterhead with a blue items table' },
    { value: 'grid', label: 'Grid Report', description: 'Shaded headings and bordered sections' },
  ];
  var VALID = LAYOUTS.map(function (item) { return item.value; });

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function num(value) {
    var n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  function money(value) {
    return 'PKR ' + num(value).toFixed(2);
  }

  function isLayout(value) {
    return VALID.indexOf(String(value || '')) !== -1;
  }

  function loadLayout() {
    try {
      var raw = localStorage.getItem(KEY);
      if (isLayout(raw)) return raw;
      if (raw) {
        var parsed = JSON.parse(raw);
        if (isLayout(parsed)) return parsed;
        if (parsed && isLayout(parsed.layout)) return parsed.layout;
      }
    } catch (e) { /* ignore */ }
    return 'sales_tax';
  }

  function saveLayout(layout) {
    var next = isLayout(layout) ? layout : 'sales_tax';
    try {
      localStorage.setItem(KEY, next);
    } catch (e) { /* ignore quota */ }
    try {
      global.dispatchEvent(new CustomEvent('pos:sales-layout-changed', { detail: next }));
    } catch (e) { /* ignore */ }
    return next;
  }

  function brandingFromReceipt(profile) {
    var company = { name: 'POS', address: '', phone: '', logo: '', taxId: '' };
    try {
      var source = profile || global.__posCompanyProfile || null;
      if (global.PosReceipt && typeof global.PosReceipt.resolveReceiptCompany === 'function') {
        company = Object.assign(company, global.PosReceipt.resolveReceiptCompany(source) || {});
      } else if (global.PosReceipt && typeof global.PosReceipt.loadReceiptTemplate === 'function') {
        var tpl = global.PosReceipt.loadReceiptTemplate() || {};
        company.name = tpl.storeName || company.name;
        company.address = tpl.storeAddress || '';
        company.phone = tpl.phone || '';
        company.logo = tpl.showLogo === false ? '' : (tpl.storeLogo || '');
        company.taxId = tpl.taxId || '';
      }
      if (!company.name || company.name === 'POS') {
        var brand = document.getElementById('company-brand-name') || document.querySelector('.top-brand b');
        var brandName = brand && String(brand.textContent || '').trim();
        if (brandName) company.name = brandName.replace(/\s·\s(Optical|Restaurant).*$/, '');
      }
    } catch (e) { /* ignore */ }
    return company;
  }

  function saleDate(sale) {
    var ts = (sale && (sale.createdAt || sale.created_at || sale.date || sale.orderDate)) || '';
    if (!ts) return '—';
    try { return new Date(ts).toLocaleString(); } catch (e) { return String(ts); }
  }

  function invoiceNo(sale) {
    return (sale && (sale.invoiceNumber || sale.orderNumber || sale.id)) || '—';
  }

  function customerName(sale) {
    return (sale && (sale.customerName || (sale.customer && sale.customer.name))) || 'Walk-in Customer';
  }

  function cashierName(sale) {
    var c = (sale && ((sale.shift && sale.shift.cashier) || sale.cashier)) || {};
    if (c.firstName || c.lastName) return [c.firstName, c.lastName].filter(Boolean).join(' ');
    return (sale && (sale.cashierName || sale.cashierId || sale.userId)) || 'Staff';
  }

  function lineQty(item) {
    return num(item && (item.quantity || item.qty) || 1);
  }

  function linePrice(item) {
    return num(item && (item.unitPrice || item.price));
  }

  function lineTaxRate(item) {
    return num(item && item.taxRate);
  }

  function lineTax(item) {
    var qty = lineQty(item);
    var price = linePrice(item);
    var disc = num(item && item.discount);
    var net = (qty * price) - ((disc / 100) * qty * price);
    return net * (lineTaxRate(item) / 100);
  }

  function lineAmount(item) {
    var explicit = num(item && item.lineTotal);
    if (explicit > 0 && !item.taxRate) return explicit;
    var qty = lineQty(item);
    var price = linePrice(item);
    var disc = num(item && item.discount);
    var net = (qty * price) - ((disc / 100) * qty * price);
    return net + lineTax(item);
  }

  function saleTotal(sale) {
    var explicit = num(sale && (sale.grandTotal || sale.total || sale.totalAmount));
    if (explicit > 0) return explicit;
    return ((sale && sale.items) || []).reduce(function (sum, item) { return sum + lineAmount(item); }, 0);
  }

  function saleSubtotal(sale) {
    var explicit = num(sale && sale.subtotal);
    if (explicit > 0) return explicit;
    return ((sale && sale.items) || []).reduce(function (sum, item) {
      return sum + (lineQty(item) * linePrice(item));
    }, 0);
  }

  function saleTax(sale) {
    var explicit = num(sale && (sale.taxAmount || sale.tax || sale.taxTotal));
    if (explicit > 0) return explicit;
    return ((sale && sale.items) || []).reduce(function (sum, item) { return sum + lineTax(item); }, 0);
  }

  function saleDiscount(sale) {
    return num(sale && (sale.discountTotal || sale.discount || sale.totalDiscount));
  }

  function layoutMeta(layout) {
    return LAYOUTS.find(function (item) { return item.value === layout; }) || LAYOUTS[0];
  }

  function pageCss(layout) {
    var ink = layout === 'confirmation' ? '#102f55' : '#181818';
    var rule = layout === 'confirmation' ? '#14538b' : '#454545';
    var shade = layout === 'confirmation' ? '#cddfee' : '#d5d5d5';
    var border = layout === 'grid' || layout === 'sales_tax' ? '1px solid ' + rule : '0';
    return [
      '*{box-sizing:border-box;}',
      '@page{size:A4 portrait;margin:12mm;}',
      'html,body{margin:0;padding:0;width:100%;color:#181818;font-family:Arial,Helvetica,sans-serif;font-size:12px;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact;}',
      '.sheet{width:100%;max-width:186mm;margin:0 auto;padding:0;}',
      '.muted{color:#555;}',
      '.right{text-align:right;}',
      '.center{text-align:center;}',
      'table{width:100%;border-collapse:collapse;table-layout:fixed;}',
      'th,td{padding:6px 7px;vertical-align:top;border:' + border + ';overflow-wrap:anywhere;word-break:break-word;}',
      'th{background:' + (layout === 'procurement' ? 'transparent' : shade) + ';color:' + ink + ';font-weight:700;text-align:left;}',
      '.brand{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;}',
      '.brand h1{margin:0;font-size:' + (layout === 'procurement' ? '22px' : '20px') + ';color:' + ink + ';}',
      '.doc-no{font-size:18px;font-weight:800;color:' + ink + ';}',
      '.rule{border:0;border-top:2px solid ' + rule + ';margin:10px 0 14px;}',
      '.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;}',
      '.box{border:1px solid ' + rule + ';padding:8px 10px;}',
      '.box h3{margin:0 0 6px;font-size:12px;color:' + ink + ';}',
      '.totals{width:280px;max-width:100%;margin-left:auto;margin-top:12px;}',
      '.totals td{border:0;padding:3px 0;}',
      '.sign{margin-top:28px;display:flex;justify-content:space-between;}',
      '.foot{margin-top:18px;font-size:11px;color:#555;text-align:center;}',
      '.logo{max-height:46px;max-width:140px;object-fit:contain;}',
      '@media print{html,body{width:auto;background:#fff;} .sheet{max-width:none;width:100%;} tr{break-inside:avoid;page-break-inside:avoid;}}',
      layout === 'sales_tax' ? '.tax-title{letter-spacing:1px;text-transform:uppercase;}' : '',
    ].join('');
  }

  function headerHtml(layout, company, title, numberLabel, number, dateLabel, dateValue) {
    var logo = company.logo ? '<img class="logo" src="' + esc(company.logo) + '" alt="" />' : '';
    if (layout === 'sales_tax') {
      return (
        '<div class="brand">' +
          '<div>' + logo +
            '<h1 class="tax-title">' + esc(company.name) + '</h1>' +
            '<div class="muted">' + esc(company.address) + (company.phone ? '<br/>' + esc(company.phone) : '') +
            (company.taxId ? '<br/>NTN / Tax ID: ' + esc(company.taxId) : '') + '</div>' +
          '</div>' +
          '<div class="right"><div class="doc-no">' + esc(title) + '</div><div>' + esc(numberLabel) + ': <b>' + esc(number) + '</b></div><div>' + esc(dateLabel) + ': ' + esc(dateValue) + '</div></div>' +
        '</div><hr class="rule" />'
      );
    }
    if (layout === 'procurement') {
      return (
        '<div class="brand"><div><h1>' + esc(company.name) + '</h1><div class="muted">' + esc(company.address) + '</div></div>' +
        '<div class="right">' + logo + '<div class="doc-no">' + esc(number) + '</div><div class="muted">' + esc(title) + '</div></div></div><hr class="rule" />'
      );
    }
    if (layout === 'confirmation') {
      return (
        '<div class="brand" style="background:#102f55;color:#fff;padding:12px 14px;margin:-4px -4px 14px;">' +
          '<div>' + logo + '<h1 style="color:#fff;">' + esc(company.name) + '</h1><div>' + esc(company.address) + '</div></div>' +
          '<div class="right"><div class="doc-no" style="color:#fff;">' + esc(title) + '</div><div>' + esc(numberLabel) + ' ' + esc(number) + '</div><div>' + esc(dateValue) + '</div></div>' +
        '</div>'
      );
    }
    return (
      '<div class="brand"><div>' + logo + '<h1>' + esc(company.name) + '</h1><div class="muted">' + esc(company.address) + '</div></div>' +
      '<div class="right"><div class="doc-no">' + esc(title) + '</div><div>' + esc(numberLabel) + ': <b>' + esc(number) + '</b></div><div>' + esc(dateValue) + '</div></div></div><hr class="rule" />'
    );
  }

  function invoiceTable(layout, sale) {
    var items = (sale && sale.items) || [];
    var head;
    if (layout === 'procurement') head = ['Item', 'Material', 'Description', 'Quantity', 'Unit Price', 'Tax', 'Amount'];
    else if (layout === 'confirmation') head = ['Item Number', 'Description', 'Quantity', 'Unit', 'Unit Price', 'Tax', 'Amount'];
    else if (layout === 'grid') head = ['Line', 'Item / Description', 'UOM', 'Quantity', 'Price', 'Tax %', 'Tax', 'Amount'];
    else head = ['#', 'Description', 'Qty', 'Price', 'Value', 'Rate %', 'Tax', 'Amount'];

    var rows = items.map(function (item, index) {
      var name = item.productName || item.name || '—';
      var sku = item.sku || '';
      var unit = item.unitName || item.salesUnitName || 'Pcs';
      var qty = lineQty(item);
      var price = linePrice(item);
      var tax = lineTax(item);
      var amount = lineAmount(item);
      var value = qty * price;
      if (layout === 'procurement') {
        return '<tr><td>' + String((index + 1) * 10).padStart(5, '0') + '</td><td>' + esc(sku) + '</td><td>' + esc(name) +
          '</td><td class="right">' + qty + ' ' + esc(unit) + '</td><td class="right">' + money(price) +
          '</td><td class="right">' + money(tax) + '</td><td class="right">' + money(amount) + '</td></tr>';
      }
      if (layout === 'confirmation') {
        return '<tr><td>' + esc(sku || String(index + 1)) + '</td><td>' + esc(name) + '</td><td class="right">' + qty +
          '</td><td>' + esc(unit) + '</td><td class="right">' + money(price) + '</td><td class="right">' + money(tax) +
          '</td><td class="right">' + money(amount) + '</td></tr>';
      }
      if (layout === 'grid') {
        return '<tr><td>' + (index + 1) + '</td><td>' + esc([sku, name].filter(Boolean).join(' / ')) + '</td><td>' + esc(unit) +
          '</td><td class="right">' + qty + '</td><td class="right">' + money(price) + '</td><td class="right">' + lineTaxRate(item) +
          '%</td><td class="right">' + money(tax) + '</td><td class="right">' + money(amount) + '</td></tr>';
      }
      return '<tr><td>' + (index + 1) + '</td><td>' + esc(name) + (sku ? '<div class="muted">' + esc(sku) + '</div>' : '') +
        '</td><td class="right">' + qty + '</td><td class="right">' + money(price) + '</td><td class="right">' + money(value) +
        '</td><td class="right">' + lineTaxRate(item) + '%</td><td class="right">' + money(tax) +
        '</td><td class="right">' + money(amount) + '</td></tr>';
    }).join('');

    return '<table><thead><tr>' + head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
      '</tr></thead><tbody>' + (rows || '<tr><td colspan="' + head.length + '" class="center muted">No items</td></tr>') +
      '</tbody></table>';
  }

  function totalsHtml(sale) {
    var discount = saleDiscount(sale);
    var tax = saleTax(sale);
    return (
      '<table class="totals">' +
        '<tr><td>Subtotal</td><td class="right">' + money(saleSubtotal(sale)) + '</td></tr>' +
        (discount > 0 ? '<tr><td>Discount</td><td class="right">-' + money(discount) + '</td></tr>' : '') +
        (tax > 0 ? '<tr><td>Tax</td><td class="right">' + money(tax) + '</td></tr>' : '') +
        '<tr><td><b>Grand Total</b></td><td class="right"><b>' + money(saleTotal(sale)) + '</b></td></tr>' +
      '</table>'
    );
  }

  function paymentsHtml(sale) {
    var rows = ((sale && sale.payments) || []).map(function (p) {
      return '<tr><td>' + esc(p.paymentMethod || '—') + '</td><td class="right">' + money(p.amount || 0) + '</td></tr>';
    }).join('');
    if (!rows) return '';
    return '<h3 style="margin:16px 0 6px;">Payments</h3><table><thead><tr><th>Method</th><th class="right">Amount</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  function wrapDocument(layout, title, body) {
    return '<!DOCTYPE html><html><head><meta charset="utf-8" /><title>' + esc(title) + '</title><style>' +
      pageCss(layout) + '</style></head><body><div class="sheet">' + body + '</div></body></html>';
  }

  function buildInvoiceHtml(sale, layout, branding) {
    var selected = isLayout(layout) ? layout : loadLayout();
    var company = branding || brandingFromReceipt();
    var title = selected === 'sales_tax' ? 'SALES TAX INVOICE' : 'SALES INVOICE';
    var body =
      headerHtml(selected, company, title, 'Invoice No', invoiceNo(sale), 'Date', saleDate(sale)) +
      '<div class="pair">' +
        '<div class="box"><h3>Customer</h3><div>' + esc(customerName(sale)) + '</div>' +
          (sale && sale.customerPhone ? '<div class="muted">' + esc(sale.customerPhone) + '</div>' : '') +
        '</div>' +
        '<div class="box"><h3>Invoice details</h3>' +
          '<div>Cashier: ' + esc(cashierName(sale)) + '</div>' +
          '<div>Date: ' + esc(saleDate(sale)) + '</div>' +
          '<div>Format: ' + esc(layoutMeta(selected).label) + '</div>' +
        '</div>' +
      '</div>' +
      invoiceTable(selected, sale) +
      totalsHtml(sale) +
      paymentsHtml(sale) +
      '<div class="sign"><div>Customer signature</div><div>Authorized signature</div></div>' +
      '<div class="foot">Generated ' + esc(new Date().toLocaleString()) + '</div>';
    return wrapDocument(selected, 'Invoice ' + invoiceNo(sale), body);
  }

  function buildReportHtml(rows, range, layout, branding) {
    var selected = isLayout(layout) ? layout : loadLayout();
    var company = branding || brandingFromReceipt();
    var list = Array.isArray(rows) ? rows : [];
    var fromLabel = (range && range.from) || 'earliest';
    var toLabel = (range && range.to) || 'now';
    var grand = list.reduce(function (sum, sale) { return sum + saleTotal(sale); }, 0);
    var bodyRows = list.map(function (sale) {
      return '<tr>' +
        '<td>' + esc(invoiceNo(sale)) + '</td>' +
        '<td>' + esc(saleDate(sale)) + '</td>' +
        '<td>' + esc(customerName(sale)) + '</td>' +
        '<td class="right">' + money(saleTotal(sale)) + '</td>' +
        '<td>' + esc(cashierName(sale)) + '</td>' +
      '</tr>';
    }).join('');
    var body =
      headerHtml(selected, company, 'SALES REPORT', 'Period', fromLabel + ' to ' + toLabel, 'Generated', new Date().toLocaleString()) +
      '<p class="muted">Sales: ' + list.length + ' · Format: ' + esc(layoutMeta(selected).label) + '</p>' +
      '<table><thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th class="right">Total</th><th>Cashier</th></tr></thead><tbody>' +
        (bodyRows || '<tr><td colspan="5" class="center muted">No sales in this date range</td></tr>') +
      '</tbody><tfoot><tr><td colspan="3" class="right"><b>GRAND TOTAL</b></td><td class="right"><b>' + money(grand) + '</b></td><td></td></tr></tfoot></table>' +
      '<div class="foot">POS Sales Report</div>';
    return wrapDocument(selected, 'Sales Report', body);
  }

  function sampleSale() {
    return {
      invoiceNumber: 'INV000123',
      createdAt: new Date().toISOString(),
      customerName: 'Sample Customer',
      customerPhone: '0300-0000000',
      cashierName: 'Cashier',
      items: [
        { productName: 'Packing cartons', sku: 'CTN-100', quantity: 12, unitName: 'Pcs', unitPrice: 500, taxRate: 0, lineTotal: 6000 },
        { productName: 'Packing tape', sku: 'TPE-48', quantity: 5, unitName: 'Pcs', unitPrice: 100, taxRate: 0, lineTotal: 500 },
      ],
      payments: [{ paymentMethod: 'Cash', amount: 6500 }],
      subtotal: 6500,
      grandTotal: 6500,
    };
  }

  global.PosSalesLayout = {
    LAYOUTS: LAYOUTS,
    isLayout: isLayout,
    loadLayout: loadLayout,
    saveLayout: saveLayout,
    brandingFromReceipt: brandingFromReceipt,
    buildInvoiceHtml: buildInvoiceHtml,
    buildReportHtml: buildReportHtml,
    sampleSale: sampleSale,
  };
})(window);
