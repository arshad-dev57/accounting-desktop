'use strict';

(() => {
  const list = document.getElementById('purchase-register');
  const search = document.getElementById('purchase-search');
  let purchases = [];
  let revision = 0;

  function render() {
    const match = partySearch(search.value);
    const visible = purchases.filter(invoice => match([invoice.invoiceNumber,invoice.supplierName,invoice.supplierInvoiceNo],[]));
    list.innerHTML = `<table class="cust-table">
      <thead><tr><th>Invoice</th><th>Supplier</th><th>Date</th><th class="num">Total</th><th class="num">Payable</th><th>Actions</th></tr></thead>
      <tbody>${visible.map(invoice=>`<tr>
        <td><b>${custEsc(invoice.invoiceNumber)}</b></td><td>${custEsc(invoice.supplierName)}</td><td>${custDate(invoice.invoiceDate)}</td>
        <td class="num">${pkr(invoice.grandTotal)}</td><td class="num">${pkr(invoice.outstanding)}</td>
        <td><button type="button" class="party-text-button" data-purchase="${custEsc(invoice.id)}" data-action="open">Open PDF</button>
        ${Number(invoice.outstanding) > 0 ? `<button type="button" class="party-text-button" data-purchase="${custEsc(invoice.id)}" data-action="pay">Pay supplier</button>` : ''}</td>
      </tr>`).join('') || '<tr><td colspan="6" class="cust-empty">No purchase invoices found.</td></tr>'}</tbody></table>`;
  }

  async function load() {
    const request = ++revision;
    list.textContent = 'Loading purchase invoices…';
    try {
      const result = await api.pos.listPurchases({});
      if (request !== revision) return;
      if (!result?.success) throw Error(result?.message || 'Could not load purchases.');
      purchases = result.data || [];
      render();
    } catch (error) {
      if (request === revision) list.textContent = error.message;
    }
  }

  async function openPdf(invoice) {
    const printData = {
      ...invoice,isPurchase:true,createdAt:invoice.invoiceDate,customerName:invoice.supplierName,
      customerPhone:invoice.supplierPhone,balanceDue:invoice.outstanding,
      payments:[{paymentMethod:Number(invoice.outstanding)>0?'On account':'Cash',amount:invoice.paidAmount}],
      items:(invoice.items || []).map(item=>({...item,unitName:item.product?.stockUnitName || ''})),
    };
    const html = window.PosSalesLayout.buildInvoiceHtml(printData,undefined,salePrintBranding());
    const result = await api.print.a4Html(html,window.PosSalesLayout.paperSize(),'open','Purchase-' + invoice.invoiceNumber);
    if (!result?.ok) throw Error(result?.error || 'Could not open PDF.');
  }

  document.getElementById('purchase-new').onclick = () => openInvoiceEditor(null,'',false,async()=>{
    await load();
    const refreshed = await api.pos.syncMasterData({push:false});
    if (refreshed?.success) await applySyncedCatalog(refreshed);
  },{purchase:true});
  document.getElementById('purchase-refresh').onclick = load;
  document.querySelector('.tab-btn[data-tab="purchases"]').addEventListener('click',load);
  search.oninput = render;
  list.onclick = async event => {
    const button = event.target.closest('[data-purchase]');
    const invoice = button && purchases.find(row=>row.id===button.dataset.purchase);
    if (!invoice) return;
    if (button.dataset.action === 'pay') {
      window.openPaymentOut(invoice.supplierId,invoice.id);
    } else {
      try { await openPdf(invoice); }
      catch (error) { showToast(error.message,'error'); }
    }
  };
})();
