'use strict';

document.getElementById('new-invoice')?.addEventListener('click',()=>openInvoiceEditor());

function openSaleDetail(id) {
  return editPostedSale(id,true);
}

async function editPostedSale(id,viewOnly=false,{onSaved,onError}={}) {
  try {
    const result = await api.pos.getSale(id);
    if (!result?.success) throw Error(result?.message || 'Could not load invoice.');
    const sale = result.data;
    let reason = '';
    if (sale.status !== 'Completed' || sale.shift?.status !== 'Open' || sale.returns?.length || sale.invoiceId || sale.orderId)
      reason = 'Only completed, unconverted invoices without returns in an open shift can be edited.';
    else if (!sale.payments?.length || sale.payments.some(p=>/points|loyalty|store credit/i.test(p.paymentMethod)))
      reason = 'This payment type cannot be revised here.';
    else if (sale.items.some(i=>i.taxRate || i.batchNumber)) reason = 'Item taxes or batches cannot be revised.';
    await openInvoiceEditor(sale,reason,viewOnly,onSaved);
  } catch (error) {
    if (onError) onError(error);
    else showToast(error.message,'error');
  }
}

async function openInvoiceEditor(sale = null,restriction = '',viewOnly=false,onSaved,{purchase=false,initialCustomer=null}={}) {
  const readOnlyReason=restriction || (viewOnly?'Read only':'');
  if (document.getElementById('invoice-editor')) return;
  const details = sale?.deviceInfo?.invoiceDetails || sale?.invoiceDetails || {};
  const charges = sale?.deviceInfo?.additionalCharges || sale?.additionalCharges || {};
  const dlg = document.createElement('dialog');
  dlg.id = 'invoice-editor';
  const field = (key,value='',min=0,step='0.01') =>
    `<input type="number" name="${key}" aria-label="${key}" min="${min}" step="${step}" value="${value===''?'':Number(value??0)}">`;
  dlg.innerHTML = `<form autocomplete="off">
    <header>${purchase ? 'Purchase' : 'Sale'} <span>${sale?'Edit invoice':'New invoice'}</span><button type="button" class="ie-link" aria-label="Close">✕</button></header>
    <main>
      <div class="ie-party">
        <label>${purchase ? 'Supplier' : 'Customer'}
          <div style="display:flex;gap:6px;align-items:center;">
            <input name="party" placeholder="${purchase ? 'Search supplier' : 'Cash Sale · Search customer'}" style="flex:1;">
            <button type="button" id="ie-add-customer" title="Add new customer" style="white-space:nowrap;padding:9px 11px;">＋ Add</button>
          </div>
          <small></small>
        </label>
        <div class="ie-meta"><div>Invoice Number <b>${escapeHtmlAttr(sale?.invoiceNumber || 'Assigned on save')}</b></div>
        <div>Invoice Date <b>${(sale?srDate(sale):new Date()).toLocaleDateString('en-GB')}</b></div></div>
        <textarea name="billing" placeholder="Billing Address"></textarea>
        <textarea name="shippingAddress" placeholder="Shipping Address"></textarea>
      </div>
      <table><thead><tr><th>#</th><th>Item</th><th>Count</th><th>Qty</th><th>Unit</th><th>Price/unit</th><th>Disc %</th><th>Amount</th></tr></thead>
      <tbody></tbody><tfoot><tr><td></td><td><button type="button" id="ie-add">ADD ROW</button></td><td></td><td></td><td colspan="3">TOTAL</td><td></td></tr></tfoot></table>
      <div class="ie-bottom"><section>
        <label>Payment Type</label><div id="ie-payments"></div>
        <button type="button" class="ie-link" id="ie-split">＋ Add Payment type</button>
        <label>Print copies <select name="copies"><option value="1">Original</option><option value="2">2 copies</option><option value="3">3 copies</option></select></label>
        <div class="ie-delivery-box">
          <h4>Delivery, charges and invoice note</h4>
          <div class="ie-delivery-grid">
            <label>Transport Name <input name="transportName" placeholder="Transport Name"></label>
            <label>Rider Name <input name="riderName" placeholder="Rider Name"></label>
            <label>Delivery Date <input type="date" name="deliveryDate" placeholder="dd/mm/yyyy"></label>
            <label>Delivery Location <input name="deliveryLocation" placeholder="Delivery Location"></label>
            <label>Contact Number <input name="contactNumber" placeholder="Contact Number"></label>
          </div>
        </div>
        <textarea name="notes" placeholder="Invoice note"></textarea>
        <button type="button" id="ie-image">＋ Add image</button>
        <input hidden type="file" accept="image/jpeg,image/png,image/webp" name="attachment">
        <img hidden alt="Invoice attachment" width="80" id="ie-thumb">
        <button type="button" hidden class="ie-link" id="ie-remove-image">Remove image</button>
      </section><section class="ie-costs">
        <label>Discount % ${field('percent')} Rs ${field('discount',sale?.discountTotal)}</label>
        <label>Tax % ${field('taxPct')} Rs ${field('tax',sale?.taxTotal)}</label>
        <label>Shipping (PKR) ${field('shipping',charges.shipping)}</label>
        <label>Packaging (PKR) ${field('packaging',charges.packaging)}</label>
        <label>Adjustment (PKR) ${field('adjustment',charges.adjustment,-999999999)}</label>
        <strong></strong>
      </section></div>
    </main>
    <footer><output></output><b></b><button type="submit">Save</button></footer>
    <div class="ie-results" hidden></div>
  </form>`;
  document.body.append(dlg);
  const form = dlg.querySelector('form');
  const $ = selector => form.querySelector(selector);
  const f = form.elements;
  const num = input => Number(input.value || 0);
  const round = n => Math.round(n*100)/100;
  let busy = false, dirty = false, pending, catalog = [], customer = sale?.customer || initialCustomer;
  if (sale?.customerId && !customer) customer = {id:sale.customerId,name:sale.customerName,phone:sale.customerPhone};
  let creditInfo = null;
  const oldParty = sale?.customerName || customer?.name || '';
  f.party.value = oldParty;
  const address = initialCustomer?.billingAddress || initialCustomer?.address;
  f.billing.value = details.billingAddress || (typeof address==='string' ? address : address?.street) || '';
  f.shippingAddress.value = details.shippingAddress || (typeof initialCustomer?.shippingAddress==='string' ? initialCustomer.shippingAddress : '');
  const deliv = sale?.deviceInfo?.deliveryDetails || details;
  f.transportName.value = deliv.transportName || '';
  f.riderName.value = deliv.riderName || '';
  f.deliveryDate.value = deliv.deliveryDate || '';
  f.deliveryLocation.value = deliv.deliveryLocation || '';
  f.contactNumber.value = deliv.contactNumber || '';
  f.notes.value = sale?.notes || '';
  f.percent.max = 100;
  if (!taxContext?.enabled && !sale?.taxTotal) {
    f.tax.disabled = f.taxPct.disabled = true;
    f.tax.placeholder = 'Tax off';
    f.tax.parentElement.title = 'Tax is disabled for this company';
  }
  if (!sale && taxContext?.enabled && taxContext.pricingModel !== 'inclusive') {
    f.taxPct.value = resolveTaxRate(taxContext.defaultRate) || '';
  }
  function close() {
    if (!busy && (!dirty || confirm('Discard unsaved invoice changes?'))) dlg.close();
  }
  dlg.oncancel = e => { e.preventDefault(); close(); };
  dlg.onclose = () => dlg.remove();
  $('header button').onclick = close;
  const results = $('.ie-results');
  const hide = () => { results.hidden = true; };
  $('main').onscroll = hide;
  function suggest(input,lookup,label,choose,clear) {
    let seq = 0;
    async function search() {
      const request = ++seq;
      const rows = await lookup(input.value.trim());
      if (request !== seq || document.activeElement !== input || !dlg.open) return;
      results.replaceChildren();
      const rect = input.getBoundingClientRect();
      results.style.width = Math.max(300,rect.width)+'px';
      results.style.left = rect.left+'px';
      results.style.top = (rect.bottom+235>innerHeight ? Math.max(0,rect.top-228) : rect.bottom+2)+'px';
      let index = 0;
      for (const row of rows.slice(0,35)) {
        const btn = document.createElement('button');
        btn.type='button';
        btn.textContent=label(row);
        btn.onmousedown=e=>e.preventDefault();
        btn.onclick=()=>{ hide(); dirty=true; choose(row); calculate(); };
        results.append(btn);
      }
      results.hidden = !results.children.length;
      results.firstElementChild?.classList.add('active');
      input.onkeydown = e => {
        if (results.hidden) return;
        if (e.key==='Escape') { e.preventDefault(); hide(); return; }
        if (e.key==='Enter') { e.preventDefault(); results.children[index]?.click(); return; }
        if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        results.children[index].classList.remove('active');
        index=(index+(e.key==='ArrowDown'?1:-1)+results.children.length)%results.children.length;
        results.children[index].classList.add('active');
        results.children[index].scrollIntoView({block:'nearest'});
      };
    }
    input.onfocus=()=>{input.select();search();};
    input.oninput=()=>{hide();clear();search();};
    input.onblur=hide;
  }
  async function balance(c) {
    creditInfo=null;
    $('small').textContent='';
    if (!c?.id || purchase) return;
    const res = await api.pos.getCustomerCreditInfo(c.id).catch(()=>null);
    if (customer!==c || !res?.success) return;
    creditInfo=res.data;
    $('small').textContent='BAL: '+srMoney(creditInfo.outstandingBalance || 0);
  }
  balance(customer);
  if (purchase) {
    dlg.classList.add('ie-purchase');
    dlg.querySelector('header span').textContent = 'New purchase invoice';
    f.party.required = true;
    f.billing.readOnly = true;
    const reference = document.createElement('input');
    reference.name = 'supplierInvoiceNo';
    reference.placeholder = 'Supplier invoice number';
    reference.setAttribute('aria-label','Supplier invoice number');
    f.shippingAddress.replaceWith(reference);
  }
  let cachedCustomers = null;
  suggest(f.party,async q=>{
    if (purchase) {
      if (!cachedCustomers) {
        const result = await api.catalog.listSuppliers();
        cachedCustomers = result?.data || [];
      }
      return cachedCustomers.filter(supplier=>smartMatch([supplier.name,supplier.phone,supplier.code],q)).slice(0,25);
    }
    if (typeof window.searchCustomersSmart === 'function') {
      return [null, ...(await window.searchCustomersSmart(q, 25))];
    }
    if (!cachedCustomers) {
      const all=await api.pos.searchCustomers('',10000).catch(()=>null);
      if (all?.success && Array.isArray(all.data)) cachedCustomers=all.data;
    }
    const local=(cachedCustomers || []).filter(c=>smartMatch([c.name,c.phone,c.email,c.code],q));
    if (!q) return [null,...local.slice(0,25)];
    const res=await api.pos.searchCustomers(q,25).catch(()=>null);
    const merged=new Map(local.map(c=>[String(c.id || c.name),c]));
    for (const c of res?.data || []) merged.set(String(c.id || c.name),c);
    return [null,...Array.from(merged.values()).slice(0,25)];
  },c=>c?[c.name,c.phone].filter(Boolean).join(' · '):'Cash Sale',c=>{
    customer=c;
    f.party.value=c?.name || '';
    const addr=c?.billingAddress || c?.address;
    f.billing.value=typeof addr==='string'?addr:addr?.street || '';
    if (!purchase) f.shippingAddress.value=typeof c?.shippingAddress==='string'?c.shippingAddress:'';
    balance(c);
  },()=>{customer=null;balance(null);});
  $('#ie-add-customer').onclick=()=>{
    const wrap=document.createElement('div');
    wrap.style.cssText='position:fixed;inset:0;background:rgba(15,23,42,0.5);z-index:20;display:flex;align-items:center;justify-content:center;padding:16px;';
    wrap.innerHTML=`<div style="background:#fff;border-radius:12px;padding:18px;width:100%;max-width:380px;box-shadow:0 18px 40px rgba(0,0,0,0.22);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <strong style="font-size:16px;color:#0f172a;">Add Customer</strong>
        <button type="button" data-close style="border:none;background:transparent;font-size:18px;cursor:pointer;color:#64748b;">✕</button>
      </div>
      <div style="display:grid;gap:10px;">
        <label>Name * <input id="ie-c-name" placeholder="Customer name" value="${escapeHtmlAttr(f.party.value.trim())}"></label>
        <label>Phone <input id="ie-c-phone" placeholder="03XX-XXXXXXX"></label>
        <label>Email <input id="ie-c-email" type="email" placeholder="email@example.com"></label>
        <label>Address <input id="ie-c-addr" placeholder="Address"></label>
      </div>
      <p id="ie-c-err" style="color:#dc2626;font-size:12px;margin:8px 0 0;display:none;"></p>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;">
        <button type="button" data-close>Cancel</button>
        <button type="button" id="ie-c-save" style="background:#1585f6;color:#fff;border-color:#1585f6;">Save Customer</button>
      </div>
    </div>`;
    dlg.append(wrap);
    const closeWrap=()=>wrap.remove();
    wrap.querySelectorAll('[data-close]').forEach(b=>b.onclick=closeWrap);
    wrap.onclick=e=>{if(e.target===wrap) closeWrap();};
    const nameInp=wrap.querySelector('#ie-c-name');
    setTimeout(()=>nameInp.focus(),20);
    wrap.querySelector('#ie-c-save').onclick=async()=>{
      const cname=nameInp.value.trim();
      const errEl=wrap.querySelector('#ie-c-err');
      const saveBtn=wrap.querySelector('#ie-c-save');
      if(!cname){errEl.textContent='Customer name is required.';errEl.style.display='block';return;}
      errEl.style.display='none';saveBtn.disabled=true;saveBtn.textContent='Saving…';
      try{
        const addr=wrap.querySelector('#ie-c-addr').value.trim();
        const res=await api.pos.createCustomer({
          name:cname,
          phone:wrap.querySelector('#ie-c-phone').value.trim(),
          email:wrap.querySelector('#ie-c-email').value.trim(),
          address:addr,
        });
        if(!res?.success || !res.data) throw Error(res?.message || 'Could not save customer.');
        const c=res.data;
        cachedCustomers=null;
        window.invalidateCustomerSearchCache?.();
        customer=c;
        f.party.value=c.name || cname;
        f.billing.value=addr || (typeof c.billingAddress==='string'?c.billingAddress:c.address || '');
        dirty=true;
        balance(c);
        closeWrap();
        showToast('Customer saved','success');
      }catch(err){
        saveBtn.disabled=false;saveBtn.textContent='Save Customer';
        errEl.textContent=err.message || 'Could not save customer.';errEl.style.display='block';
      }
    };
  };
  let attachment = '';
  function showAttachment(url) {
    attachment=url;
    $('#ie-thumb').hidden=$('#ie-remove-image').hidden=!url;
    if (url) $('#ie-thumb').src=url;
    else $('#ie-thumb').removeAttribute('src');
  }
  if (/^data:image\/jpeg;base64,/.test(details.attachment)) showAttachment(details.attachment);
  $('#ie-image').onclick=()=>f.attachment.click();
  $('#ie-remove-image').onclick=()=>{showAttachment('');dirty=true;};
  f.attachment.onchange=async()=>{
    const file=f.attachment.files[0];
    if (!file) return;
    f.attachment.value='';
    busy=true;
    try {
      if (file.size>10000000 || !['image/jpeg','image/png','image/webp'].includes(file.type)) throw Error('Choose a JPG, PNG or WebP under 10 MB.');
      const bitmap=await createImageBitmap(file);
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,640/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
      bitmap.close();
      const data=canvas.toDataURL('image/jpeg',0.68);
      if (data.length>180000) throw Error('Choose a smaller image.');
      showAttachment(data);
      dirty=true;
      $('output').textContent='';
    } catch (err) { $('output').textContent=err.message; }
    finally { busy=false; }
  };
  const lines = [];
  const smartMatch = (fields, query) => {
    if (typeof window.matchesSmartSearch === 'function') return window.matchesSmartSearch(fields, query);
    const norm = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();
    const hay = fields.map(norm).join(' ');
    const flat = hay.replace(/\s+/g, '');
    const tokens = norm(query).split(/\s+/).filter(Boolean);
    return !tokens.length || tokens.every(t => hay.includes(t) || flat.includes(t));
  };
  // "Last sale prices" — opens a modal page with every recorded sale price
  // for the item (newest first); picking one fills the row's rate.
  async function openPriceHistory(p, rateInput) {
    const hist = document.createElement('dialog');
    hist.className='ie-price-history';
    hist.innerHTML=`<header><div><h3>Sale price history</h3><small>${escapeHtmlAttr(p.name)}</small></div>
      <button type="button" class="ie-link" aria-label="Close price history">✕</button></header>
      <div class="ie-price-rows"><p class="ie-price-muted">Loading…</p></div>`;
    dlg.append(hist);
    hist.querySelector('.ie-link').onclick=()=>hist.close();
    hist.onclose=()=>hist.remove();
    hist.onclick=e=>{if(e.target===hist)hist.close();};
    hist.showModal();
    const body=hist.querySelector('.ie-price-rows');
    try {
      const res=await api.pos.recentSalePrices(p.id,200);
      if(!hist.open) return;
      if(!res?.success) throw Error(res?.message || 'Could not load prices.');
      body.replaceChildren();
      if(!res.data.length){body.innerHTML='<p class="ie-price-muted">No recorded sales for this item yet.</p>';return;}
      for(const v of res.data){
        const row=document.createElement('button');
        row.type='button'; row.className='ie-price-row';
        row.innerHTML=`<span><b>Invoice #${escapeHtmlAttr(v.invoice)}</b><small>${new Date(v.date).toLocaleDateString('en-GB')}</small></span>
          <b>${srMoney(v.price)}${v.unit?' / '+escapeHtmlAttr(v.unit):''}</b>`;
        row.onclick=()=>{rateInput.value=v.price;rateInput.dispatchEvent(new Event('input',{bubbles:true}));hist.close();};
        body.append(row);
      }
    } catch(e) {
      if(hist.open) body.innerHTML='<p class="ie-price-muted">'+escapeHtmlAttr(e.message||'Unable to load.')+'</p>';
    }
  }

  function addRow(old) {
    const tr = $('tbody').insertRow();
    tr.innerHTML=`<td><button class="ie-link" type="button" title="Remove row">×</button></td>
      <td><input placeholder="Search item, SKU or barcode" aria-label="Item"><small class="ie-offer"></small></td><td></td>
      <td>${field('qty',old?.quantity,0.001,0.001)}</td><td><select aria-label="Unit"><option>NONE</option></select></td>
      <td>${field('rate',old?.unitPrice,0,'any')}</td><td>${field('off',old?.discountPct ?? old?.discount,0,'any')}</td><td></td>`;
    const [name,qty,rate,off]=tr.querySelectorAll('input');
    const desc=document.createElement('textarea');
    desc.placeholder='Item description'; desc.rows=2; desc.setAttribute('aria-label','Item description');
    if (!purchase) name.parentElement.append(desc);
    const unit=tr.querySelector('select');
    const row={tr,name,qty,rate,off,unit,desc};
    off.max=100;
    lines.push(row);
    function selectProduct(p,prior) {
      const u=resolveUom(p || prior);
      const choices=p ? purchase ? [{...p,unitName:u.stockUnit,conversionFactor:1,sellingPrice:Number(p.costPrice || 0)}] : ItemPricing.saleChoices(p) : [];
      const unitChoices=new Map(choices.map(c=>[c.unitName,c]));
      const units=new Map(choices.map(c=>[c.unitName,Number(c.conversionFactor || 1)]));
      if (!p && prior?.unitName) units.clear();
      if (prior?.unitName && !units.has(prior.unitName)) units.set(prior.unitName,Number(prior.conversionFactor || 1));
      unit.replaceChildren(...Array.from(units.keys(),key=>new Option(key,key)));
      unit.value=prior?.unitName || (purchase ? u.stockUnit : u.salesUnit);
      if (purchase) { qty.min=1; qty.step=1; }
      name.value=prior?.productName || p?.name || prior?.name || '';
      desc.value=prior ? (prior.description ?? prior.notes ?? '') : (p?.description || '');
      row.product=p;
      tr.querySelector('.price-history-link')?.remove();
      if (!purchase && p?.id) {
        const link=document.createElement('button');
        link.type='button'; link.className='price-history-link';
        link.textContent='🕘 Last sale prices';
        rate.parentElement.append(link);
        link.onclick=()=>openPriceHistory(p,rate);
      }
      row.original=prior;
      row.units=units;
      row.uom=u;
      function productForUnit() {
        return unitChoices.get(unit.value) || (p && ItemPricing.packaged(p) && unit.value===u.stockUnit ? ItemPricing.piece(p) : p);
      }
      const hint=tr.querySelector('.ie-offer');
      row.hint=()=>{
        const active=productForUnit() || p;
        const parts=[];
        if (p && !purchase) {
          for (const choice of choices) {
            const equation = conversionEquation(u.stockUnit, choice.unitName, Number(choice.conversionFactor));
            if (equation) parts.push(equation);
          }
        } else if (prior?.unitName && prior.stockUnitName) {
          const equation = conversionEquation(prior.stockUnitName, prior.unitName, Number(prior.conversionFactor));
          if (equation) parts.push(equation);
        }
        const eligible=active?.wholesalePrice>0 && active.minWholesaleQty>0;
        const applied=eligible && num(qty)>=active.minWholesaleQty && num(rate)===Number(active.wholesalePrice);
        if (eligible) parts.push('Wholesale '+srMoney(active.wholesalePrice)+' at '+active.minWholesaleQty+'+ '+(active.unitName || u.salesUnit)+(applied?' ✓ Applied':''));
        hint.textContent=parts.join('  ·  ');
        hint.classList.toggle('applied',!!applied);
      };
      let manual=!!prior && (!p || Number(prior.unitPrice)!==ItemPricing.price(productForUnit(),num(qty)));
      function price() {
        const choice=productForUnit();
        if (!choice) return;
        row.productUnitId=choice.productUnitId;
        if (!manual) rate.value=purchase ? Number(p.costPrice || 0) : ItemPricing.price(choice,num(qty));
        rate.title=manual?'Manual price':choice.minWholesaleQty>0 && choice.wholesalePrice>0?
          'Wholesale '+srMoney(choice.wholesalePrice)+' at '+choice.minWholesaleQty+'+':'Retail price';
      }
      rate.oninput=()=>{manual=true;rate.title='Manual price';};
      qty.oninput=price;
      unit.onchange=()=>{manual=false;price();calculate();};
      if (!prior) { qty.value=1;off.value='';price();qty.focus();qty.select(); }
    }
    if (old) selectProduct(catalog.find(p=>p.id===old.productId),old);
    suggest(name,q=>catalog.filter(p=>smartMatch([p.name,p.sku,p.barcode,p.productCode,p.categoryName,p.subcategoryName],q)),
      p=>[p.name,p.sku,srMoney(p.sellingPrice ?? p.price ?? 0)+' / '+resolveUom(p).salesUnit].filter(Boolean).join(' · '),
      p=>selectProduct(p),()=>{row.units=null;tr.querySelector('.price-history-link')?.remove();desc.value='';unit.replaceChildren(new Option('NONE'));qty.value=rate.value=off.value='';});
    tr.querySelector('button').onclick=()=>{
      dirty=true; lines.splice(lines.indexOf(row),1); tr.remove();
      if (!lines.length) addRow();
      calculate();
    };
    return name;
  }
  $('#ie-add').onclick=()=>addRow().focus();
  const paymentRows=[];
  function addPayment(payment={paymentMethod:'Cash'}) {
    const div=document.createElement('div');
    div.className='ie-payment';
    div.innerHTML=`<select aria-label="Payment method"></select>${field('paid',payment.amount)}<button type="button" class="ie-link" title="Remove payment">×</button>`;
    const method=div.querySelector('select'),amount=div.querySelector('input');
    for (const type of purchase ? ['Credit','Cash'] : new Set(['Cash','Card','Bank Transfer','Mobile Wallet','Cheque','Credit',payment.paymentMethod])) method.add(new Option(type));
    method.value=payment.paymentMethod;
    const row={method,amount,payment};
    paymentRows.push(row);
    div.querySelector('button').onclick=()=>{
      if (paymentRows.length===1) return;
      paymentRows.splice(paymentRows.indexOf(row),1);div.remove();dirty=true;calculate();
    };
    $('#ie-payments').append(div);
  }
  $('#ie-split').onclick=()=>{addPayment({paymentMethod:'Card'});dirty=true;calculate();paymentRows[0].amount.select();};
  function calculate() {
    let subtotal=0,count=0,quantity=0;
    const items=[];
    for (const row of lines) {
      const {tr,qty,rate,off,unit,units,product:p,original:prior,uom}=row;
      if (!units) {tr.querySelector('.ie-offer').textContent='';tr.cells[2].textContent=tr.cells[7].textContent='';continue;}
      row.hint();
      const factor=units.get(unit.value);
      const amount=num(qty)*num(rate)*(1-num(off)/100);
      const baseQty=Number((num(qty)*factor).toFixed(3));
      tr.cells[2].textContent=baseQty;
      tr.cells[7].textContent=readOnlyReason && prior?.lineTotal!=null ? Number(prior.lineTotal).toFixed(2) : round(amount).toFixed(2);
      subtotal+=amount;count+=baseQty;quantity+=num(qty);
      items.push({
        productId:prior ? prior.productId : p.id, productName:prior?.productName || p?.name,sku:prior?.sku || p?.sku,
        ...(!purchase && {notes:row.desc.value.trim()}),
        quantity:num(qty),unitPrice:num(rate),discountPct:num(off),unitName:unit.value,
        stockUnitName:prior?.stockUnitName || uom.stockUnit,conversionFactor:factor,salesConversionFactor:factor,
        productUnitId:prior?.unitName===unit.value ? prior.productUnitId : row.productUnitId || null,
        allowFractionalQty:Boolean(prior?.allowFractionalQty || uom.allowFractional),isCustom:!p?.id && !prior?.productId,
      });
    }
    subtotal=round(subtotal);
    const cells=$('tfoot tr').cells;
    cells[2].textContent=Number(count.toFixed(3));cells[3].textContent=Number(quantity.toFixed(3));cells[5].textContent=srMoney(subtotal);
    if (f.percent.value) f.discount.value=round(subtotal*num(f.percent)/100);
    const discountTotal=num(f.discount);
    if (f.taxPct.value) f.tax.value=round((subtotal-discountTotal)*num(f.taxPct)/100);
    const taxTotal=num(f.tax);
    const additionalCharges={shipping:num(f.shipping),packaging:num(f.packaging),adjustment:num(f.adjustment)};
    const grandTotal=round(subtotal-discountTotal+taxTotal+additionalCharges.shipping+additionalCharges.packaging+additionalCharges.adjustment);
    let remaining=grandTotal;
    const payments=paymentRows.map(({method,amount,payment},i)=>{
      amount.readOnly=i===paymentRows.length-1;
      amount.title=amount.readOnly?'Remaining amount is calculated automatically':'';
      if (amount.readOnly && !readOnlyReason) amount.value=Math.max(0,round(remaining));
      remaining-=num(amount);
      return {paymentMethod:method.value,amount:num(amount),reference:payment.paymentMethod===method.value ? payment.reference || '' : ''};
    });
    const credit=round(payments.reduce((n,p)=>n+(p.paymentMethod==='Credit'?p.amount:0),0));
    if (readOnlyReason) {
      $('footer b').textContent='Total '+srMoney(sale.grandTotal ?? grandTotal);
      $('.ie-costs strong').textContent='Balance '+srMoney(srBalance(sale));
      return;
    }
    $('.ie-costs strong').textContent='Balance '+srMoney(credit);
    $('footer b').textContent='Total '+srMoney(grandTotal);
    return {items,subtotal,discountTotal,taxTotal,additionalCharges,grandTotal,payments,paidAmount:round(grandTotal-credit),isCredit:credit>0};
  }
  form.oninput=e=>{
    dirty=true;
    if(e.target===f.discount) f.percent.value='';
    if(e.target===f.tax) f.taxPct.value='';
    calculate();
  };
  form.onkeydown=e=>{if(e.key==='Enter' && e.target.tagName==='INPUT') e.preventDefault();};
  async function save(action) {
    if (readOnlyReason || busy || !form.reportValidity()) return;
    const body=calculate();
    const error=message=>{ $('output').textContent=message; };
    if (!body.items.length || lines.some(r=>!r.units && (r.name.value.trim() || r.qty.value || r.rate.value)))
      return error('Select an item from search for each filled row.');
    if (lines.some(r=>r.units && (!num(r.qty) || !r.rate.value))) return error('Enter a quantity and price for each item.');
    if (lines.some(r=>r.units && r.product && ItemPricing.packaged(r.product) && !Number.isInteger(num(r.qty))))
      return error('Enter a whole number of pieces or packs.');
    if (purchase) {
      if (!customer?.id) return error('Select a supplier.');
      if (body.items.some(item=>!Number.isInteger(item.quantity))) return error('Enter whole stock quantities.');
      const payload = {
        supplierId:customer.id,
        supplierInvoiceNo:f.supplierInvoiceNo.value.trim(),
        payCash:body.payments[0]?.paymentMethod === 'Cash',
        locationId:currentLocationId() || undefined,
        notes:f.notes.value.trim(),
        items:body.items.map(item=>({...item,discount:item.discountPct})),
      };
      const fingerprint=JSON.stringify(payload);
      if (pending?.fingerprint!==fingerprint) pending={fingerprint,id:crypto.randomUUID()};
      busy=true; form.inert=true; error('Saving…');
      try {
        const result=await api.pos.createPurchase({...payload,id:pending.id});
        if (!result?.success || !result.data) throw Error(result?.message || 'Could not save purchase.');
        dlg.close();
        showToast('Purchase invoice saved','success');
        if (onSaved) void onSaved(result.data);
      } catch (err) { error(err.message); }
      finally { busy=false; form.inert=false; }
      return;
    }
    if (!allowsNegativeStock()) {
      const needed = new Map();
      for (const item of body.items) {
        needed.set(item.productId,(needed.get(item.productId)||0)+item.quantity*item.conversionFactor);
      }
      for (const old of sale?.items || []) {
        needed.set(old.productId,(needed.get(old.productId)||0)-old.quantity*(old.conversionFactor || 1));
      }
      for (const {product} of lines) {
        if (!product || isMenuItem(product) || product.trackInventory===false) continue;
        const available = Number(product.currentStock ?? product.availableStock);
        if (needed.get(product.id)>Math.max(0,available)+0.000001) return error('Insufficient stock for '+product.name);
      }
    }
    if (!customer && f.party.value.trim() && (sale?.customerId || f.party.value!==oldParty)) return error('Select a customer from search or leave blank for Cash Sale.');
    if (body.discountTotal>body.subtotal || body.grandTotal<0) return error('Check the discount and adjustment.');
    if (round(body.payments.reduce((s,p)=>s+p.amount,0))!==body.grandTotal) return error('Payments exceed the invoice total.');
    if (body.isCredit && !customer?.id) return error('Select a customer for credit.');
    if (body.isCredit && !creditInfo) return error('Customer credit information unavailable. Reselect the customer.');
    if (body.isCredit && Number(creditInfo.creditLimit)>0) {
      const available=Number(creditInfo.availableCredit || 0)+(sale && sale.customerId===customer.id?srBalance(sale):0);
      if (body.grandTotal-body.paidAmount>available+0.009) {
        const policy=String(creditInfo.creditPolicy || 'WARN').toUpperCase();
        if (policy==='BLOCK') return error('Credit limit exceeded.');
        if (policy!=='ALLOW' && !confirm('Credit limit exceeded. Continue?')) return;
      }
    }
    if (!sale && !activeShift?.id) return error('Open a shift before creating an invoice.');
    if (sale && !confirm('Update this posted invoice and recalculate stock and accounting entries?')) return;
    const sameCustomer=sale && sale.customerId===(customer?.id || null);
    Object.assign(body,{
      customerId:customer?.id || null,customerName:customer?.name || f.party.value.trim() || 'Cash Sale',
      customerPhone:customer?.phone || (sameCustomer?sale.customerPhone:null),customerEmail:customer?.email,
      notes:f.notes.value.trim(),changeAmount:0,
      invoiceDetails:{...details,attachment:attachment || undefined,billingAddress:f.billing.value.trim(),shippingAddress:f.shippingAddress.value.trim(),
        transportName:f.transportName.value.trim(),riderName:f.riderName.value.trim(),deliveryDate:f.deliveryDate.value || '',
        deliveryLocation:f.deliveryLocation.value.trim(),contactNumber:f.contactNumber.value.trim(),
        paymentMethod:body.payments.map(p=>p.paymentMethod).join(' + '),cashChange:0,
        previousBalance:sameCustomer?details.previousBalance:creditInfo?.outstandingBalance,
        availablePoints:creditInfo?.loyaltyPoints},
      deliveryDetails:{transportName:f.transportName.value.trim(),riderName:f.riderName.value.trim(),
        deliveryDate:f.deliveryDate.value || '',deliveryLocation:f.deliveryLocation.value.trim(),
        contactNumber:f.contactNumber.value.trim()},
    });
    if (sale) body.expectedUpdatedAt=sale.updatedAt;
    else {
      Object.assign(body,{terminalId:activeShift.terminalId,shiftId:activeShift.id,locationId:currentLocationId() || undefined,
        loyaltyEarned:customer && window.PosLoyalty?window.PosLoyalty.earnFor(body.grandTotal):0});
      const fingerprint=JSON.stringify(body);
      if (pending?.fingerprint!==fingerprint) pending={fingerprint,id:crypto.randomUUID()};
      body.id=pending.id;
    }
    busy=true;form.inert=true;error('Saving…');
    let saved;
    try {
      const result=sale?await api.pos.updateSale(sale.id,body):await api.pos.completeSale(body);
      if (!result?.success || !result.data) throw Error(result?.message || 'Could not save invoice.');
      saved=result.data.sale || result.data;
    } catch(err) {error(err.message);return;}
    finally {busy=false;form.inert=false;}
    const copies=Number(f.copies.value);
    dlg.close();
    showToast(sale?'Invoice updated':'Invoice created','success');
    if (sale) void loadSalesRegister();
    else void loadCategoryProducts(selectedCategoryId);
    if (onSaved) {
      void Promise.resolve().then(onSaved).catch(error => showToast(error.message,'error'));
    } else {
      await openSaleReceipt({...saved,printCopies:copies});
    }
  }
  form.onsubmit=e=>{e.preventDefault();save();};
  dlg.showModal();
  if (!sale && !purchase) api.pos.getInvoiceSerial().then(res=>{
    if (dlg.open && res?.success && res.data?.preview)
      $('.ie-meta b').textContent = res.data.preview;
  }).catch(()=>{});
  form.inert=true;
  async function loadAvailableItems() {
    const res = await api.catalog.listProducts({ activeOnly: true });
    if (!dlg.open) return;
    if (!res?.success) throw Error(res?.message || 'Could not load items.');
    catalog = (res.data || []).filter(p => p.isActive === true && !p.isDeleted
      && (purchase || (!isIngredientItem(p) && p.showInPos !== false)));
  }
  try {
    await loadAvailableItems();
    void api.pos.syncMasterData({ push: false }).then(result => {
      if (result?.success) return loadAvailableItems();
    }).catch(() => {});
  } catch(err) { $('output').textContent=err.message; }
  form.inert=false;
  for (const item of sale?.items || []) addRow(item);
  while (!readOnlyReason && lines.length<3) addRow();
  if (sale) (sale.payments || []).forEach(addPayment);
  else addPayment(purchase ? {paymentMethod:'Credit'} : undefined);
  calculate();
  if (readOnlyReason) {
    $('header span').textContent='View invoice';
    $('output').textContent=restriction || sale.status;
    dlg.classList.add('ie-view');
    const action=(text,run)=>{
      const btn=document.createElement('button');
      btn.type='button';btn.textContent=text;btn.onclick=run;
      $('footer').append(btn);
    };
    action('Save PDF',()=>outputSalesPdf([sale],'save'));
    if (!restriction) action('Edit',()=>{
      dlg.remove();
      void editPostedSale(sale.id);
    });
    $('main').querySelectorAll('button,select,input,textarea').forEach(el=>el.disabled=true);
    $('footer button[type=submit]').hidden=true;
    for (const btn of form.querySelectorAll('[data-action]')) {
      btn.textContent=({print:'Print',share:'Share',whatsapp:'WhatsApp PDF'})[btn.dataset.action];
      btn.onclick=()=>outputSalesPdf([sale],btn.dataset.action);
    }
  }
}
