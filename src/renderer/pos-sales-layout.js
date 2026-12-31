/* global window, document, localStorage */
/* Sales invoice / report print layouts — shared fields for all formats. */

'use strict';

(function (global) {
  var KEY = 'pos_sales_print_layout';
  var LAYOUTS = [
    { value: 'classic_sale', label: 'Classic Sale Invoice', description: 'Clean letterhead, ruled items and payment summary' },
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
    return 'classic_sale';
  }

  function saveLayout(layout) {
    var next = isLayout(layout) ? layout : 'classic_sale';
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
      company.name = source?.company?.name || source?.companyName || source?.organizationName || company.name;
      company.logo = source?.company?.logo || source?.logo || source?.businessDetails?.logo || company.logo || global.PosReceipt?.loadReceiptTemplate?.()?.storeLogo || '';
      if (company.logo.startsWith('/') && source?.reportApiUrl) {
        company.logo = new URL(company.logo, source.reportApiUrl).href;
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
    if (item.lineTotal != null || item.total != null) return num(item.lineTotal ?? item.total);
    var qty = lineQty(item);
    var price = linePrice(item);
    var disc = num(item && item.discount);
    var net = (qty * price) - ((disc / 100) * qty * price);
    return net + lineTax(item);
  }

  function saleTotal(sale) {
    if (sale.grandTotal != null || sale.total != null || sale.totalAmount != null) return num(sale.grandTotal ?? sale.total ?? sale.totalAmount);
    return ((sale && sale.items) || []).reduce(function (sum, item) { return sum + lineAmount(item); }, 0);
  }

  function saleSubtotal(sale) {
    var explicit = num(sale && sale.subtotal);
    if (sale.subtotal != null) return explicit;
    return ((sale && sale.items) || []).reduce(function (sum, item) {
      return sum + (lineQty(item) * linePrice(item));
    }, 0);
  }

  function saleTax(sale) {
    var explicit = num(sale && (sale.taxAmount || sale.tax || sale.taxTotal));
    if (sale.taxTotal != null || sale.taxAmount != null || sale.tax != null) return explicit;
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
      '@page{size:'+paperSize()+' portrait;margin:'+(paperSize()==='A5'?'8mm':'12mm')+';}',
      '.invoice+.invoice{break-before:page}.invoice{color:'+ink+';overflow-wrap:anywhere}.info,.summary{display:grid;gap:1.1em;line-height:1.55}.info{grid-template-columns:1fr 1.2fr 1fr;margin:1em 0 1.5em;break-inside:avoid}.summary{grid-template-columns:1fr 1fr;break-inside:avoid;gap:2em}.info h3,.summary h3{font-size:1.04em;margin:.8em 0 .4em}.lines td,.lines th{border-bottom:1px solid '+rule+';padding:.5em .28em}.lines th{border-top:1px solid '+rule+'}.lines td:nth-child(n+3),.lines th:nth-child(n+3){text-align:right}.sum{font-weight:bold;border-block:1px solid '+rule+'}.amounts td{border:none;padding:.18em 0}.amounts td:first-child{width:55%}.notes{white-space:pre-wrap}.brand>div{min-width:0}.brand{break-inside:avoid}',
      layout==='classic_sale'?'.lines th{background:white}':layout==='confirmation'?'.lines th{background:#185b99;color:white}':'',
      paperSize()==='A5'?'.sheet .invoice,.sheet table{font-size:10px}.sheet .brand h1{font-size:16px}.sheet .doc-no{font-size:13px}.sheet .logo{max-height:34px}.sheet{max-width:132mm!important}':'',
      '@media screen{body .sheet{padding:16px}.invoice+.invoice{margin-top:2em;border-top:1px solid #ccc;padding-top:1em}}',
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

  function amountWords(amount) {
    const small = 'Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' ');
    const tens = 'Zero Ten Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ');
    function words(n) {
      if (n < 20) return small[n];
      if (n < 100) return tens[Math.floor(n/10)] + (n%10 ? ' ' + small[n%10] : '');
      for (const [scale, label] of [[1e12,'Trillion'],[1e9,'Billion'],[1e6,'Million'],[1000,'Thousand'],[100,'Hundred']]) {
        if (n >= scale) return words(Math.floor(n/scale)) + ' ' + label + (n%scale ? ' ' + words(n%scale) : '');
      }
    }
    const paisa = Math.round(Math.abs(num(amount))*100);
    const rupees = Math.floor(paisa/100);
    return (amount < 0 ? 'Minus ' : '') + words(rupees) + (rupees === 1 ? ' Rupee' : ' Rupees') +
      (paisa%100 ? ' and ' + words(paisa%100) + ' Paisa' : '') + ' only';
  }

  function invoiceBody(sale, selected, company) {
    const details = sale.invoiceDetails || sale.deviceInfo?.invoiceDetails || {};
    const transport = details.transport || {};
    const charges = sale.additionalCharges || sale.deviceInfo?.additionalCharges || {};
    const items = sale.items || [];
    const total = saleTotal(sale);
    const previous = num(details.previousBalance);
    const received = num(sale.amountPaid ?? sale.paidAmount ?? (sale.payments || [])
      .filter(p=>p.paymentMethod !== 'Credit').reduce((sum,p)=>sum+num(p.amount),0));
    const change = num(details.cashChange ?? sale.changeAmount ?? sale.change);
    const due = Math.max(0,total-received);
    const payment = sale.paymentMethod || details.paymentMethod ||
      (sale.payments || []).map(p=>p.paymentMethod).filter(Boolean).join(' + ') || 'Cash';
    const dt = new Date(sale.createdAt || sale.date);
    const date = isNaN(dt) ? '—' : dt.toLocaleDateString('en-GB');
    const time = isNaN(dt) ? '—' : dt.toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit'});
    const title = sale.isPurchase ? 'Purchase Invoice' : selected === 'sales_tax' ? 'SALES TAX INVOICE' : 'Sale Invoice';
    const header = headerHtml(selected, company, title, 'Invoice No', invoiceNo(sale), 'Date', date);
    const fields = ['Transport Name','Rider Name','Delivery Date','Delivery Location','Contact Number'];
    const row = (label,value,points=false) => '<tr><td>'+esc(label)+'</td><td class="right">'+
      (points ? num(value).toFixed(2) : money(value))+'</td></tr>';
    const qty = items.reduce((n,i)=>n+lineQty(i),0);
    const rows = items.map((item,index)=>{
      const amount = lineAmount(item);
      const count = lineQty(item);
      return '<tr><td>'+(index+1)+'</td><td><b>'+esc(item.productName || item.name)+'</b></td><td>'+count+
        '</td><td>'+esc(item.unitName || item.salesUnit || 'Pcs')+'</td><td>'+money(linePrice(item))+
        '</td><td>'+(count ? amount/count : 0).toFixed(2)+'</td><td>'+money(amount)+'</td></tr>';
    }).join('');
    return '<section class="invoice">'+ header +
      '<div class="info"><div><h3>'+(sale.isPurchase?'Supplier':'Bill To')+'</h3><b>'+esc(customerName(sale))+'</b>'+
      (details.billingAddress?'<br>'+esc(details.billingAddress):'')+
      (details.shippingAddress?'<br>Ship to: '+esc(details.shippingAddress):'')+'<br>Contact No. '+esc(sale.customerPhone || sale.customer?.phone || '—')+'</div>'+
      '<div><h3>Transportation Details</h3>'+fields.map(key=>esc(key)+': '+esc(transport[key] || '—')).join('<br>')+'</div>'+
      '<div class="right"><h3>Invoice Details</h3>Invoice No. '+esc(invoiceNo(sale))+'<br>Date '+date+'<br>Time '+time+'</div></div>'+
      '<table class="lines"><colgroup>'+[5,28,7,9,17,14,20].map(w=>'<col style="width:'+w+'%">').join('')+'</colgroup>'+
      '<thead><tr><th>#</th><th>Item Name</th><th>Qty</th><th>UOM</th><th>Unit Price</th><th>Net Rate</th><th>Amount</th></tr></thead>'+
      '<tbody>'+rows+'<tr class="sum"><td></td><td>Total</td><td>'+Number(qty.toFixed(3))+'</td><td colspan="3"></td><td>'+money(saleSubtotal(sale))+'</td></tr></tbody></table>'+
      '<div class="summary"><div><h3>Invoice Amount In Words</h3>'+esc(amountWords(total))+'<h3>Payment mode</h3>'+esc(payment)+'</div>'+
      '<div><h3>Amounts</h3><table class="amounts">'+row('Sub Total',saleSubtotal(sale))+
      (saleDiscount(sale)?row('Discount',-saleDiscount(sale)):'')+(saleTax(sale)?row('Tax',saleTax(sale)):'')+
      Object.entries(charges).filter(([,v])=>num(v)).map(([k,v])=>row(k.charAt(0).toUpperCase()+k.slice(1),v)).join('')+
      '<tbody class="sum">'+row('Total',total)+'</tbody>'+row(sale.isPurchase?'Paid':'Received',received + (details.cashChange ? change : 0))+
      (change?row('Change',change):'')+row(sale.isPurchase?'Payable':'Balance',due)+(sale.isPurchase?'':row('Previous Balance',previous)+row('Current Balance',previous+due)+
      row('Earned Points',details.earnedPoints ?? sale.loyaltyEarned ?? sale.loyaltyPoints,true)+
      row('Available Points',details.availablePoints,true))+'</table></div></div>'+
      (sale.notes?'<p class="notes">Note: '+esc(sale.notes)+'</p>':'')+'</section>';
  }

  function paperSize() {
    try { return JSON.parse(localStorage.getItem('pos_settings') || '{}').reportPaperSize === 'A5' ? 'A5' : 'A4'; }
    catch { return 'A4'; }
  }

  function wrapDocument(layout, title, body) {
    return '<!DOCTYPE html><html><head><meta charset="utf-8" /><title>' + esc(title) + '</title><style>' +
      pageCss(layout) + '</style></head><body><div class="sheet">' + body + '</div></body></html>';
  }

  function buildInvoicesHtml(sales, layout, branding) {
    const selected = isLayout(layout) ? layout : loadLayout();
    const company = branding || brandingFromReceipt();
    return wrapDocument(selected, sales.every(s=>s.isPurchase) ? 'Purchase Invoice' : 'Sale Invoice', sales.map(s=>invoiceBody(s,selected,company)).join(''));
  }

  function buildInvoiceHtml(sale, layout, branding) {
    return buildInvoicesHtml([sale], layout, branding);
  }

  function buildReportHtml(rows, range, layout, branding) {
    var selected = isLayout(layout) ? layout : loadLayout();
    var company = branding || brandingFromReceipt();
    var list = Array.isArray(rows) ? rows : [];
    var fromLabel = (range && range.from) || 'earliest';
    var toLabel = (range && range.to) || 'now';
    const active = sale => !['Cancelled', 'Voided', 'Held'].includes(sale.status);
    const grand = list.reduce((sum,sale)=>sum+(active(sale) ? saleTotal(sale) : 0),0);
    var bodyRows = list.map(function (sale) {
      return '<tr>' +
        '<td>' + esc(invoiceNo(sale)) + '</td>' +
        '<td>' + esc(saleDate(sale)) + '</td>' +
        '<td>' + esc(customerName(sale)) + '</td>' +
        '<td>' + esc(sale.status || 'Completed') + '</td>' +
        '<td class="right">' + money(saleTotal(sale)) + '</td>' +
        '<td class="right">' + money(active(sale) ? Math.max(0, saleTotal(sale)-num(sale.paidAmount)) : 0) + '</td>' +
      '</tr>';
    }).join('');
    var body =
      headerHtml(selected, company, 'SALES REPORT', 'Period', fromLabel + ' to ' + toLabel, 'Generated', new Date().toLocaleString()) +
      '<p class="muted">Sales: ' + list.length + ' · Format: ' + esc(layoutMeta(selected).label) + '</p>' +
      '<table><thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th>Status</th><th class="right">Total</th><th class="right">Balance</th></tr></thead><tbody>' +
        (bodyRows || '<tr><td colspan="6" class="center muted">No sales in this date range</td></tr>') +
      '</tbody><tfoot><tr><td colspan="4" class="right"><b>GRAND TOTAL</b></td><td class="right"><b>' + money(grand) + '</b></td><td></td></tr></tfoot></table>' +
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
    paperSize, buildInvoicesHtml, amountWords,
    buildInvoiceHtml: buildInvoiceHtml,
    buildReportHtml: buildReportHtml,
    sampleSale: sampleSale,
  };
})(window);
