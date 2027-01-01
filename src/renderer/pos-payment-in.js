'use strict';

function bindPaymentRegister(outgoing) {
  const prefix = outgoing ? 'payment-out' : 'payment-in';
  const partyLabel = outgoing ? 'Supplier' : 'Customer';
  const amountLabel = outgoing ? 'Paid' : 'Received';
  const titleLabel = outgoing ? 'Payment Out' : 'Payment In';
  const get = id => document.getElementById(prefix + '-' + id);
  const dialog = get('dialog');
  const form = get('form');
  const fields = form.elements;
  const search = get('search');
  const list = get('customers');
  const history = get('history');
  const status = get('status');
  const registerStatus = get('register-status');
  const period = get('period');
  const from = get('from');
  const to = get('to');
  const method = get('method');
  const registerSearch = get('register-search');
  const dateKey = date => date.toLocaleDateString('sv-SE');
  const paymentDate = row => String(row.date || row.transactionDate || row.createdAt || '').slice(0,10);
  const reference = row => row.voucher || row.clientId || row.id || row.cloudId || '—';
  const displayDate = key => /^\d{4}-\d{2}-\d{2}$/.test(key)
    ? new Date(key + 'T00:00:00').toLocaleDateString('en-GB') : '—';
  let customers = [];
  let selectedId = '';
  let busy = false;
  let customerRequest = 0;
  let historyRequest = 0;
  let payments = [];
  let visible = [];
  let supplierLedger = null;
  let supplierBalances = {};
  let balanceRequest = 0;
  let pendingInvoice = '';
  let paymentRequest;
  let listOpen = false;
  let partyPage = 0;
  let partyHasNext = false;
  let partyLoading = false;
  let searchTimer = 0;
  const invoicePicker = outgoing ? get('invoice') : null;
  const selectedInvoice = () => invoicePicker?.selectedOptions[0] || null;

  function setRegisterStatus(message) {
    registerStatus.textContent = message;
    registerStatus.hidden = !message;
  }

  function setPeriod() {
    const now = new Date();
    const year = now.getFullYear(), month = now.getMonth();
    if (period.value === 'month') {
      from.value = dateKey(new Date(year,month,1));
      to.value = dateKey(new Date(year,month + 1,0));
    } else if (period.value === 'previous') {
      from.value = dateKey(new Date(year,month - 1,1));
      to.value = dateKey(new Date(year,month,0));
    } else if (period.value === 'today') {
      from.value = to.value = dateKey(now);
    } else if (period.value === 'all') {
      from.value = to.value = '';
    }
    drawHistory();
  }

  function drawHistory() {
    const validRange = !from.value || !to.value || from.value <= to.value;
    const matches = partySearch(registerSearch.value);
    visible = validRange ? payments.filter(row => {
      const date = paymentDate(row);
      return (!from.value || date >= from.value) && (!to.value || date <= to.value) &&
        (!method.value || row.paymentMethod === method.value) &&
        matches([reference(row),row.partyName,row.paymentMethod,row.description,row.amount],[]);
    }) : [];
    const total = visible.reduce((sum,row) => sum + Math.round(money(row.amount) * 100),0) / 100;
    get('total').textContent = pkr(total);
    get('count').textContent = visible.length + (visible.length === 1 ? ' payment' : ' payments');
    for (const id of ['export','print']) get(id).disabled = !visible.length;
    history.innerHTML = `
      <table class="cust-table payment-in-table">
        <thead><tr><th>Date</th><th>Reference</th><th>${partyLabel}</th><th class="num">${amountLabel}</th><th>Payment method</th><th>Sync</th><th>Actions</th></tr></thead>
        <tbody>${visible.map((row,index) => `<tr data-payment-index="${index}">
          <td>${displayDate(paymentDate(row))}</td><td>${custEsc(reference(row))}</td>
          <td><b>${custEsc(row.partyName || '—')}</b></td><td class="num">${pkr(row.amount)}</td>
          <td>${custEsc(row.paymentMethod || '—')}</td>
          <td>${row.syncStatus === 'synced' ? 'Synced' : row.syncStatus === 'failed' ? 'Sync failed' : 'Pending'}</td>
          <td><div class="payment-in-row-actions">
            <button type="button" class="party-text-button" data-output="print">Print</button>
            <button type="button" class="party-text-button" data-output="share">Share PDF</button>
            <button type="button" class="party-kebab" data-output="menu" aria-label="More receipt options">⋮</button>
          </div></td>
        </tr>`).join('') || '<tr><td colspan="7" class="cust-empty">' +
          (validRange ? 'No payments match these filters.' : 'Choose an end date on or after the start date.') +
          '</td></tr>'}</tbody>
      </table>`;
  }

  async function loadHistory() {
    const request = ++historyRequest;
    setRegisterStatus('Loading payments…');
    try {
      const result = await api.pos.paymentHistory({kind:outgoing ? 'supplier' : 'customer'});
      if (request !== historyRequest) return;
      if (!result?.success) throw Error(result?.message || 'Could not load payments');
      payments = [...(result.data || [])].sort((a,b) =>
        paymentDate(b).localeCompare(paymentDate(a)) || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      );
      const selectedMethod = method.value;
      const methods = [...new Set(payments.map(row => row.paymentMethod).filter(Boolean))].sort();
      method.replaceChildren(new Option('All payment methods',''), ...methods.map(value => new Option(value,value)));
      method.value = methods.includes(selectedMethod) ? selectedMethod : '';
      setRegisterStatus('');
      drawHistory();
    } catch (error) {
      if (request === historyRequest) setRegisterStatus(error.message);
    }
  }

  function selectedCustomer() {
    return customers.find(customer => customer.id === selectedId);
  }

  function balanceFor(customer) {
    if (!outgoing) return money(customer?.balances?.accountBalance);
    if (!customer || supplierLedger?.party.id !== customer.id) return null;
    return (supplierLedger.opening + supplierLedger.rows.reduce((total,row)=>total+row.credit-row.debit,0))/100;
  }

  async function fetchPartyPage(reset) {
    if (partyLoading || (!reset && !partyHasNext)) return;
    const query = search.value.trim();
    const page = reset ? 1 : partyPage + 1;
    if (reset) { partyPage = 0; partyHasNext = false; }
    partyLoading = true;
    drawCustomers();
    try {
      const result = await api.pos.paymentParties({kind:outgoing ? 'supplier' : 'customer',search:query,page,limit:50});
      if (dialog.hidden || search.value.trim() !== query) return;
      if (!result?.success) throw Error(result?.message || 'Could not load ' + (outgoing ? 'suppliers' : 'customers'));
      const rows = result.data || [];
      customers = reset ? rows : customers.concat(rows.filter(row => !customers.some(c => String(c.id) === String(row.id))));
      if (outgoing) for (const s of rows) supplierBalances[String(s.id)] = money(s.payableBalance ?? s.totalOutstanding ?? 0);
      partyPage = page;
      partyHasNext = result.pagination ? !!result.pagination.hasNext : rows.length === 50;
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      partyLoading = false;
      drawCustomers();
    }
  }

  function drawCustomers() {
    if (selectedCustomer() || !listOpen) {
      list.hidden = true;
      return;
    }
    list.hidden = false;
    const footer = partyLoading ? '<div class="cust-empty">Loading…</div>'
      : partyHasNext ? '<div class="cust-empty">Scroll down for more…</div>' : '';
    list.innerHTML = (customers.map(customer => {
      const balance = outgoing ? supplierBalances[customer.id] : balanceFor(customer);
      return `
      <button type="button" class="payment-in-party" data-customer-id="${custEsc(customer.id)}">
        <span><b>${custEsc(customer.name)}</b><small>${custEsc(customer.phone || customer.customerNumber || '')}</small></span>
        ${balance == null ? '' : `<strong>${pkr(balance)}</strong>`}
      </button>`;
    }).join('') + footer) || `<div class="cust-empty">No matching ${outgoing ? 'suppliers' : 'customers'}.</div>`;
  }

  function drawForm() {
    const customer = selectedCustomer();
    const balance = balanceFor(customer);
    get('party').textContent = customer?.name || '';
    get('party').hidden = !customer;
    get('balance').textContent = customer && balance !== null
      ? (outgoing ? 'Payable balance ' : 'Balance due ') + pkr(balance) + (supplierLedger?.offline ? ' · Saved balance' : '') : '';
    const invoice = selectedInvoice();
    const linked = !!invoice?.value;
    fields.amount.max = Math.max(0,linked ? Math.min(balance,Number(invoice.dataset.due)) : balance).toFixed(2);
    fields.method.disabled = linked;
    if (linked) fields.method.value = 'Cash';
    for (const button of form.querySelectorAll('[type=submit]')) button.disabled = busy || !customer || balance <= 0;
    get('close').disabled = busy;
  }

  async function selectCustomer(id) {
    selectedId = id;
    supplierLedger = null;
    paymentRequest = null;
    listOpen = false;
    invoicePicker?.replaceChildren(new Option('General supplier payment',''));
    const request = ++balanceRequest;
    status.textContent = '';
    const customer = selectedCustomer();
    search.value = customer?.name || '';
    const balance = balanceFor(customer);
    fields.amount.value = balance > 0 ? balance.toFixed(2) : '';
    drawCustomers();
    drawForm();
    if (!customer) return;
    if (!outgoing) {
      status.textContent = 'Loading customer balance…';
      try {
        const result = await api.pos.partyLedger({kind:'customer',id});
        if (request !== balanceRequest || dialog.hidden) return;
        if (!result?.success || result.data?.party.id !== id) throw Error(result?.message || 'Could not load customer balance');
        const { opening, rows } = result.data;
        customer.balances = { ...customer.balances,
          accountBalance: (opening + rows.reduce((sum, row) => sum + row.debit - row.credit, 0)) / 100,
        };
        const due = balanceFor(customer);
        fields.amount.value = due > 0 ? due.toFixed(2) : '';
        status.textContent = '';
        drawForm();
      } catch (error) {
        if (request === balanceRequest && !dialog.hidden) status.textContent = error.message;
      }
      return;
    }
    status.textContent = 'Loading payable balance…';
    try {
      const [result,purchases] = await Promise.all([
        api.pos.partyLedger({kind:'supplier',id}),
        api.pos.listPurchases({supplierId:id,unpaid:'true'}),
      ]);
      if (request !== balanceRequest || dialog.hidden) return;
      if (!result?.success || result.data?.party.id !== id) throw Error(result?.message || 'Could not load payable balance');
      if (!purchases?.success) throw Error(purchases?.message || 'Could not load outstanding purchase invoices.');
      supplierLedger = result.data;
      for (const invoice of [...(purchases.data || [])].reverse()) {
        if (Number(invoice.exchangeRate || 1) !== 1 || (invoice.currencyId && invoice.baseCurrencyId && invoice.currencyId !== invoice.baseCurrencyId)) continue;
        const option = new Option(invoice.invoiceNumber + ' · ' + pkr(invoice.outstanding),invoice.id);
        option.dataset.due = invoice.outstanding;
        invoicePicker.add(option);
      }
      if (invoicePicker.options.length > 1) invoicePicker.selectedIndex = 1;
      if (pendingInvoice && [...invoicePicker.options].some(option=>option.value===pendingInvoice)) {
        invoicePicker.value = pendingInvoice;
      }
      pendingInvoice = '';
      const payable = balanceFor(customer);
      const due = selectedInvoice()?.value ? Math.min(payable,Number(selectedInvoice().dataset.due)) : payable;
      fields.amount.value = due > 0 ? due.toFixed(2) : '';
      status.textContent = payable > 0 ? '' : 'This supplier has no outstanding payable balance.';
      drawForm();
    } catch (error) {
      if (request === balanceRequest && !dialog.hidden) status.textContent = error.message;
    }
  }

  function resetForm() {
    form.reset();
    fields.date.value = fields.date.max = dateKey(new Date());
    selectCustomer('');
  }

  async function openForm(customerId='',invoiceId='') {
    if (!dialog.hidden || busy) return;
    const request = ++customerRequest;
    customers = [];
    supplierBalances = {};
    resetForm();
    pendingInvoice = invoiceId;
    list.hidden = true;
    status.textContent = '';
    dialog.hidden = false;
    dialog.scrollIntoView({block:'nearest'});
    search.focus();
    await fetchPartyPage(true);
    if (request !== customerRequest || dialog.hidden) return;
    if (customerId && !customers.some(c => String(c.id) === String(customerId))) {
      const single = await api.pos.paymentParties({kind:outgoing ? 'supplier' : 'customer',partyId:customerId});
      if (request !== customerRequest || dialog.hidden) return;
      if (single?.success && single.data?.length) {
        customers = [...single.data,...customers];
        if (outgoing) for (const s of single.data) supplierBalances[String(s.id)] = money(s.payableBalance ?? 0);
      }
    }
    if (customerId) selectCustomer(customerId);
    else drawCustomers();
  }

  function receiptDocument(row) {
    const title = titleLabel + ' receipt';
    let company = { name: custCompanyName(), logo: '', phone: '', email: '', address: '' };
    try {
      const tpl = window.PosReceipt?.loadReceiptTemplate?.() || {};
      const resolved = window.PosReceipt?.resolveReceiptCompany?.(
        typeof companyProfile !== 'undefined' ? companyProfile : null, tpl
      );
      if (resolved && typeof resolved === 'object') company = { ...company, ...resolved };
    } catch (_) { /* ignore */ }
    const accent = outgoing ? '#C0392B' : '#0F6E63';
    const accentSoft = outgoing ? '#FAEDEB' : '#E8F4F2';
    const statusText = outgoing ? 'PAID' : 'RECEIVED';
    const contact = [company.phone, company.email].filter(Boolean).join('  ·  ');
    const words = window.PosSalesLayout?.amountWords?.(money(row.amount)) || '';
    const logoHtml = company.logo
      ? `<img src="${custEsc(company.logo)}" alt="" style="width:34px;height:34px;object-fit:contain;"/>`
      : `<span style="font-size:18px;font-weight:800;color:#146bb5;">${custEsc((company.name || 'B')[0].toUpperCase())}</span>`;
    const initial = (row.partyName || 'P').trim()[0].toUpperCase();
    return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${custEsc(title)}</title>
      <style>
        *{box-sizing:border-box;margin:0;}
        body{font-family:Arial,Helvetica,sans-serif;color:#1D2B36;width:480px;max-width:100%;margin:0 auto;background:#fff;font-size:12px;}
        @page{size:480px auto;margin:0;}
        .band{background:#1D2B36;color:#fff;display:flex;align-items:center;gap:12px;padding:16px 26px;}
        .band .logo{width:44px;height:44px;border-radius:50%;background:#fff;display:flex;align-items:center;justify-content:center;overflow:hidden;flex:none;}
        .band .name{flex:1;font-size:15.5px;font-weight:800;letter-spacing:.4px;}
        .band .doc{font-size:10.5px;font-weight:800;letter-spacing:1.4px;color:#B9C7D2;}
        .band .sub{font-size:9px;color:#B9C7D2;margin-top:2px;}
        .title-row{display:flex;align-items:flex-start;justify-content:space-between;padding:18px 26px 0;}
        .title-row h1{font-size:20px;color:#1D2B36;}
        .title-row .meta{font-size:10.5px;color:#5B6B78;margin-top:3px;}
        .badge{background:${accent};color:#fff;font-size:9px;font-weight:800;letter-spacing:1.2px;padding:4px 12px;border-radius:20px;margin-top:4px;}
        .party{display:flex;align-items:center;gap:10px;margin:16px 26px 0;padding:10px 14px;background:#F4F7FA;border-radius:8px;}
        .party .avatar{width:30px;height:30px;border-radius:50%;background:#fff;border:1px solid #DDE5EC;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:800;color:#146bb5;flex:none;}
        .party small{display:block;font-size:7.5px;letter-spacing:.8px;font-weight:800;color:#5B6B78;}
        .party b{font-size:13px;}
        .grid{display:flex;margin:12px 26px 0;border:1px solid #DDE5EC;border-radius:8px;padding:10px 14px;}
        .grid>div{flex:1;}
        .grid small{display:block;font-size:7.5px;letter-spacing:.8px;font-weight:800;color:#5B6B78;margin-bottom:2px;}
        .grid b{font-size:11px;}
        .amount{margin:12px 26px 0;border:1.2px solid ${accent};border-radius:8px;overflow:hidden;}
        .amount .top{display:flex;align-items:center;justify-content:space-between;background:${accentSoft};padding:12px 14px;}
        .amount small{font-size:8.5px;letter-spacing:1px;font-weight:800;color:${accent};}
        .amount .val{font-size:19px;font-weight:800;color:${accent};}
        .amount .words{padding:8px 14px;font-size:9.5px;color:#5B6B78;}
        .note{padding:10px 26px 0;font-size:10px;}
        .note small{font-size:7.5px;letter-spacing:.8px;font-weight:800;color:#5B6B78;margin-right:8px;}
        .foot{display:flex;align-items:flex-end;justify-content:space-between;padding:26px 26px 10px;font-size:9.5px;color:#5B6B78;}
        .foot .via{text-align:right;font-size:7px;letter-spacing:.8px;font-weight:800;}
        .foot .via b{display:block;font-size:10px;letter-spacing:0;color:#146bb5;margin-top:2px;}
        .bar{height:6px;background:${accent};}
      </style></head><body>
        <div class="band">
          <div class="logo">${logoHtml}</div>
          <div class="name"><div>${custEsc(company.name || 'Store')}</div>${contact ? `<div class="sub">${custEsc(contact)}</div>` : ''}</div>
          <div class="doc">${outgoing ? 'PAYMENT VOUCHER' : 'PAYMENT RECEIPT'}</div>
        </div>
        <div class="title-row">
          <div><h1>${outgoing ? 'Payment Out' : 'Payment In'}</h1>
            <div class="meta">Voucher ${custEsc(reference(row))} &nbsp;·&nbsp; ${custEsc(displayDate(paymentDate(row)))}</div></div>
          <div class="badge">${statusText}</div>
        </div>
        <div class="party">
          <div class="avatar">${custEsc(initial)}</div>
          <div><small>${outgoing ? 'PAID TO' : 'RECEIVED FROM'}</small><b>${custEsc(row.partyName || partyLabel)}</b></div>
        </div>
        <div class="grid">
          <div><small>REFERENCE</small><b>${custEsc(reference(row))}</b></div>
          <div><small>PAYMENT METHOD</small><b>${custEsc(row.paymentMethod || '—')}</b></div>
          <div><small>DATE</small><b>${custEsc(displayDate(paymentDate(row)))}</b></div>
        </div>
        <div class="amount">
          <div class="top"><small>${outgoing ? 'AMOUNT PAID' : 'AMOUNT RECEIVED'}</small><span class="val">${pkr(row.amount)}</span></div>
          ${words ? `<div class="words">IN WORDS &nbsp;·&nbsp; ${custEsc(words)}</div>` : ''}
        </div>
        ${row.description ? `<div class="note"><small>NOTE</small>${custEsc(row.description)}</div>` : ''}
        <div class="foot">
          <div>${outgoing ? 'Payment recorded successfully.' : 'Thank you for your payment.'}</div>
          <div class="via">SENT VIA<b>BisonsTechs</b></div>
        </div>
        <div class="bar"></div>
      </body></html>`;
  }

  let docSettingsPromise = null;
  async function documentSettings() {
    if (!docSettingsPromise) {
      docSettingsPromise = Promise.resolve(api.pos.getDocumentSettings?.())
        .then(result => result?.success && result.data && typeof result.data === 'object' ? result.data : {})
        .catch(() => ({}));
    }
    return docSettingsPromise;
  }

  // Text caption shared with the receipt image. Template comes from
  // Settings → WhatsApp → Payment receipt message (pos_documents), with
  // {amount} {party} {business} placeholders; a default is used when empty.
  async function receiptMessage(row) {
    const settings = await documentSettings();
    const template = String(settings.paymentReceiptMessage || '').trim()
      || (outgoing
        ? 'Payment paid {amount} to {party} — {business}'
        : 'Payment received {amount} from {party} — {business}');
    return Object.entries({
      '{amount}': pkr(row.amount),
      '{party}': String(row.partyName || partyLabel),
      '{business}': custCompanyName(),
    }).reduce((text,[key,value]) => text.split(key).join(value), template);
  }

  async function outputPdf(action,row) {
    try {
      const title = row ? titleLabel + ' receipt' : titleLabel + ' register';
      const details = row ? null : `
        <p>${from.value || to.value ? (from.value ? displayDate(from.value) : 'Start') + ' to ' + (to.value ? displayDate(to.value) : 'Latest') : 'All dates'} · ${custEsc(get('total').textContent)}</p>
        <table><thead><tr><th>Date</th><th>Reference</th><th>${partyLabel}</th><th>Method</th><th>${amountLabel}</th></tr></thead>
        <tbody>${visible.map(payment => `<tr><td>${displayDate(paymentDate(payment))}</td><td>${custEsc(reference(payment))}</td>
          <td>${custEsc(payment.partyName)}</td><td>${custEsc(payment.paymentMethod)}</td><td class="num">${pkr(payment.amount)}</td></tr>`).join('')}</tbody></table>`;
      const html = row ? receiptDocument(row)
        : customerDocumentHtml(title,`<h1>${custEsc(custCompanyName())}</h1><p>${title}</p>${details}`);
      let phone = '';
      if (action.startsWith('whatsapp') && row?.partyId) {
        const result = await api.pos.paymentParties({kind:outgoing ? 'supplier' : 'customer',partyId:row.partyId});
        phone = result?.data?.[0]?.phone || '';
      }
      const caption = action === 'whatsapp-image' && row ? await receiptMessage(row) : '';
      const result = await api.print.a4Html(html,'A4',action,row ? 'Receipt-' + reference(row) : prefix,1,phone,caption);
      if (!result.ok && !/cancel/i.test(result.error || '')) throw Error(result.error || 'Could not prepare PDF');
      if (result.saved) setRegisterStatus('PDF saved.');
    } catch (error) {
      setRegisterStatus(error.message);
    }
  }

  // Receipt preview shown right after a payment is recorded. Actions mirror
  // the register row menu: print, save PDF, WhatsApp image (with the settings
  // message as caption) and WhatsApp PDF.
  let receiptOverlay = null;
  function closeReceiptDialog() {
    receiptOverlay?.remove();
    receiptOverlay = null;
  }
  function showReceiptDialog(row) {
    closeReceiptDialog();
    receiptOverlay = document.createElement('div');
    receiptOverlay.className = 'pay-receipt-overlay';
    receiptOverlay.innerHTML = `
      <div class="pay-receipt-card" role="dialog" aria-modal="true" aria-label="${titleLabel} receipt">
        <header><h3>${titleLabel} receipt</h3>
          <button type="button" class="cust-close" data-close aria-label="Close receipt">✕</button></header>
        <iframe class="pay-receipt-frame" title="Receipt preview" sandbox=""></iframe>
        <footer>
          <button type="button" class="payment-in-secondary" data-act="print">Print</button>
          <button type="button" class="payment-in-secondary" data-act="save">Save PDF</button>
          <button type="button" class="payment-in-secondary" data-act="whatsapp">WhatsApp PDF</button>
          <button type="button" class="payment-in-secondary" data-act="whatsapp-image" data-whatsapp-action>WhatsApp image</button>
          <button type="button" class="payment-in-primary" data-close>Done</button>
        </footer>
      </div>`;
    receiptOverlay.querySelector('.pay-receipt-frame').srcdoc = receiptDocument(row);
    receiptOverlay.addEventListener('click', event => {
      if (event.target === receiptOverlay || event.target.closest('[data-close]')) {
        closeReceiptDialog();
        return;
      }
      const button = event.target.closest('[data-act]');
      if (button) void outputPdf(button.dataset.act, row);
    });
    document.body.appendChild(receiptOverlay);
    window.PosWhatsApp?.applyVisibility?.();
  }

  function exportCsv() {
    const cell = value => {
      const raw = String(value ?? '');
      const safe = /^[\t\r\n]|^\s*[=+@-]/.test(raw) ? "'" + raw : raw;
      return '"' + safe.replaceAll('"','""') + '"';
    };
    const rows = [['Date','Reference',partyLabel,'Payment method',amountLabel],
      ...visible.map(row => [paymentDate(row),reference(row),row.partyName,row.paymentMethod,money(row.amount).toFixed(2)])];
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    link.download = prefix + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),1000);
  }

  list.onmousedown = event => event.preventDefault();
  list.onclick = event => {
    const button = event.target.closest('[data-customer-id]');
    if (button && !busy) selectCustomer(button.dataset.customerId);
  };
  list.onscroll = () => {
    if (!partyLoading && partyHasNext && list.scrollTop + list.clientHeight >= list.scrollHeight - 80) fetchPartyPage(false);
  };
  search.onblur = () => {
    listOpen = false;
    drawCustomers();
  };
  search.oninput = () => {
    listOpen = true;
    selectedId = '';
    balanceRequest++;
    supplierLedger = null;
    status.textContent = '';
    fields.amount.value = '';
    drawCustomers();
    drawForm();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => fetchPartyPage(true),250);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const customer = selectedCustomer();
    if (busy || !customer || !(balanceFor(customer) > 0) || !form.reportValidity()) return;
    const keepOpen = event.submitter?.value === 'new';
    const entry = {
      amount:Number(fields.amount.value),
      method:fields.method.value, note:fields.note.value.trim(), paymentDate:fields.date.value,
    };
    const invoiceId = invoicePicker?.value;
    busy = true;
    status.textContent = 'Recording payment…';
    drawForm();
    try {
      const linkedPayment = {...entry,supplierId:customer.id,invoiceId,notes:entry.note};
      const fingerprint = JSON.stringify(linkedPayment);
      if (paymentRequest?.fingerprint !== fingerprint) paymentRequest = {fingerprint,id:crypto.randomUUID()};
      const result = outgoing
        ? invoiceId ? await api.pos.payPurchase({...linkedPayment,id:paymentRequest.id})
          : await api.pos.recordSupplierPayment({...entry,supplierId:customer.id,clientId:paymentRequest.id})
        : await api.customers.postEntry({...entry,customerId:customer.id,action:'PAYMENT',clientId:paymentRequest.id});
      if (!result?.success) throw Error(result?.message || 'Could not record payment');
      const receiptRow = {
        partyName: customer.name,
        partyId: customer.id,
        amount: entry.amount,
        paymentMethod: entry.method,
        description: entry.note,
        date: entry.paymentDate,
        clientId: paymentRequest.id,
      };
      paymentRequest = null;
      if (!outgoing) customer.balances = result.data;
      if (keepOpen) {
        resetForm();
        search.focus();
        status.textContent = 'Payment recorded.';
      } else {
        dialog.hidden = true;
        showToast('Payment recorded.','success');
      }
      showReceiptDialog(receiptRow);
      void loadHistory();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      drawForm();
    }
  };

  history.onclick = event => {
    const button = event.target.closest('[data-output]');
    const row = button && visible[Number(button.closest('[data-payment-index]').dataset.paymentIndex)];
    if (!row) return;
    if (button.dataset.output === 'menu') {
      window.showPartyActionMenu(button,[
        ['Open receipt PDF',()=>outputPdf('open',row)],
        ['Save receipt PDF',()=>outputPdf('save',row)],
        ['WhatsApp receipt PDF',()=>outputPdf('whatsapp',row)],
        ['WhatsApp receipt image',()=>outputPdf('whatsapp-image',row)],
      ]);
    } else {
      void outputPdf(button.dataset.output,row);
    }
  };
  dialog.onkeydown = event => { if (event.key === 'Escape' && !busy) dialog.hidden = true; };
  get('close').onclick = () => { if (!busy) dialog.hidden = true; };
  get('add').onclick = () => {
    if (dialog.hidden) void openForm();
    else if (!busy) dialog.hidden = true;
  };
  get('refresh').onclick = loadHistory;
  get('export').onclick = exportCsv;
  get('print').onclick = () => outputPdf('print');
  period.onchange = setPeriod;
  if (invoicePicker) invoicePicker.onchange = () => {
    drawForm();
    fields.amount.value = Number(fields.amount.max) > 0 ? fields.amount.max : '';
  };
  from.onchange = to.onchange = () => { period.value = 'custom'; drawHistory(); };
  method.onchange = registerSearch.oninput = drawHistory;
  const tab = document.querySelector(`.tab-btn[data-tab="${prefix}"]`);
  tab.addEventListener('click',loadHistory);
  setPeriod();
  return (id,invoiceId) => { tab.click(); void openForm(id,invoiceId); };
}

(() => {
  const target = document.getElementById('tab-payment-out');
  const cloneForOut = element => {
    const clone = element.cloneNode(true);
    for (const node of [clone,...clone.querySelectorAll('[id], [aria-labelledby]')]) {
      if (node.id) node.id = node.id.replace('payment-in','payment-out');
      const label = node.getAttribute('aria-labelledby');
      if (label) node.setAttribute('aria-labelledby',label.replace('payment-in','payment-out'));
    }
    return clone;
  };
  target.append(cloneForOut(document.querySelector('#tab-payment-in .payment-in-page')));
  const dialog = target.querySelector('#payment-out-dialog');
  target.querySelector('h2').textContent = 'Payment Out';
  target.querySelector('#payment-out-add').textContent = '+ Add Payment-Out';
  target.querySelector('.payment-in-total span').textContent = 'Total paid';
  dialog.querySelector('h2').textContent = 'New Payment-Out';
  dialog.querySelector('.payment-in-entry label').firstChild.textContent = 'Supplier ';
  dialog.querySelector('[name="amount"]').parentElement.firstChild.textContent = 'Amount paid ';
  dialog.querySelector('#payment-out-search').placeholder = 'Search supplier name, phone or code';
  const invoiceLabel = document.createElement('label');
  invoiceLabel.textContent = 'Apply payment to';
  const invoicePicker = document.createElement('select');
  invoicePicker.id = 'payment-out-invoice';
  invoiceLabel.append(invoicePicker);
  dialog.querySelector('[name="method"]').closest('label').before(invoiceLabel);
  window.openPaymentIn = bindPaymentRegister(false);
  window.openPaymentOut = bindPaymentRegister(true);
})();
