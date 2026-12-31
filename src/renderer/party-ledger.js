'use strict';
(() => {
  const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = n => (n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const day = value => new Date(value).toLocaleDateString('sv-SE');
  const date = value => new Date(value).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'});
  function period(data, from, to) {
    if (data.pagination) return {...data.summary,rows:data.rows};
    const sign = data.kind==='customer'?1:-1;
    let opening=data.opening, debit=0, credit=0;
    const rows=[];
    for (const row of data.rows) {
      const key=day(row.date);
      if (from && key<from) opening+=sign*(row.debit-row.credit);
      else if (!to || key<=to) {
        debit+=row.debit;
        credit+=row.credit;
        rows.push({...row,balance:opening+sign*(debit-credit)});
      }
    }
    return {rows,opening,debit,credit,closing:opening+sign*(debit-credit)};
  }

  function editableSaleId(data, row) {
    if (data.kind !== 'customer' || row.historical || !row.id?.startsWith('sale:')) return '';
    return row.id.slice(5);
  }

  function transactionStatement(data, row) {
    const sign = data.kind === 'customer' ? 1 : -1;
    return { ...data, pagination:null, opening: row.balance - sign * (row.debit - row.credit), rows: [row] };
  }

  const css=`
  .pl{font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#182e46;background:white;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
  .pl *{box-sizing:border-box}.pl h1,.pl h2,.pl p{margin:0}
  .pl header,.pl .identity,.pl footer{display:flex;align-items:flex-start;justify-content:space-between;gap:18px}
  .pl header{border-bottom:3px solid #087f79;padding-bottom:18px}.pl h1{font-size:24px;letter-spacing:-.7px}
  .pl h2{font-size:19px}.pl small,.pl .meta{display:block;color:#576c82;font-size:12px}
  .pl .tag{font-size:10px;font-weight:750;text-transform:uppercase;letter-spacing:1.6px;color:#08756f}
  .pl .identity{margin:18px 0}.pl .right{text-align:right}
  .pl .metrics{display:grid;grid-template-columns:repeat(4,1fr);border-radius:10px;overflow:hidden;background:#eff4f8;margin-bottom:20px}
  .pl .metrics>div{padding:14px}.pl .metrics b{font-size:17px;display:block;margin-top:4px}
  .pl .metrics>div:last-child{background:#12334a;color:white}.pl .metrics>div:last-child small{color:#c0e5e1}
  .pl table{border-collapse:collapse;width:100%;font:inherit;font-size:13px;table-layout:fixed}
  .pl th,.pl td{border-bottom:1px solid #dbe4ec;text-align:right;padding:10px 6px;vertical-align:top}
  .pl th{background:#e6edf2;font-size:11px;text-transform:uppercase;letter-spacing:.5px}
  .pl tr>:nth-child(-n+2){text-align:left}.pl tr>:nth-child(2){width:34%}
  .pl tr:last-child.total{background:#eef8f6;color:#115b58;font-weight:700}
  .pl footer{margin-top:20px;border-top:1px solid #c6d4df;padding-top:12px;font-size:11px;color:#536b7e}
  .pl details summary{cursor:pointer;color:#08756f}.pl .warn{padding:9px;background:#fff5dc;color:#805000;margin-bottom:10px}
  @media print{body{margin:0}.pl{font-size:10pt;-webkit-print-color-adjust:exact}.pl table{font-size:9pt}.pl .metrics b{font-size:12pt}.pl tr,.pl footer,.pl .metrics{break-inside:avoid}.pl thead{display:table-header-group}.pl details{display:none}}
  `;
  function report(data,from,to,interactive=false,showItems=false) {
    const {party,company,kind,currency}=data;
    const s=period(data,from,to);
    const customer=kind==='customer';
    const due=customer?'Receivable':'Payable';
    const range=from||to? (from || 'Start')+' to '+(to || 'Latest'):'All dates';
    const summary=[['Opening',s.opening],['Debits',s.debit],['Credits',s.credit],[due,s.closing]];
    return `<div class="pl"><header><div><div class="tag">${customer?'Customer':'Supplier'} ledger</div><h1>${esc(company)}</h1></div>
      <div class="right"><b>Account statement</b><small>${esc(range)} · ${esc(currency)}</small></div></header>
      <div class="identity"><div><h2>${esc(party.name)}</h2><p class="meta">${esc([party.phone,party.email].filter(Boolean).join(' · '))}</p></div>
      <div class="right"><small>As of ${date(data.checked)}</small>${data.pagination?.total ?? s.rows.length} entries</div></div>
      ${data.offline||data.rows.some(r=>r.pending)?'<div class="warn">'+(data.offline?'Saved copy. ':'')+(data.rows.some(r=>r.pending)?'Includes unconfirmed payments.':'')+'</div>':''}
      <div class="metrics">${summary.map(([k,n])=>`<div><small>${k}</small><b>${money(n)}</b></div>`).join('')}</div>
      <table><thead><tr><th>Date</th><th>Transaction / reference</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead><tbody>
      ${s.rows.map((r,index)=>{
        const saleId = editableSaleId(data,r);
        const lines = r.items?.map(i=>`<small>${esc(i.name)} · ${esc(i.qty)} ${esc(i.unit)} · ${money(i.amount)}</small>`).join('');
        return `<tr${interactive && saleId?` data-party-row="${index}"`:''}><td>${date(r.date)}</td><td>
        ${interactive && saleId?`<button type="button" class="party-text-button" title="Edit invoice">${esc(r.label)}</button>`:`<b>${esc(r.label)}</b>`}
        <small>${esc(r.reference)}</small>
        ${lines?(showItems?lines:`<details><summary>${r.items.length} invoice lines</summary>${lines}</details>`):''}</td>
        <td>${r.debit?money(r.debit):'—'}</td><td>${r.credit?money(r.credit):'—'}</td><td><b>${money(r.balance)}</b></td></tr>`;
      }).join('')||'<tr><td colspan="5">No transactions in this period.</td></tr>'}
      <tr class="total"><td></td><td>Closing balance</td><td>${money(s.debit)}</td><td>${money(s.credit)}</td><td>${money(s.closing)}</td></tr></tbody></table>
      <footer><span>${customer?'Positive balances are due from the customer.':'Positive balances are due to the supplier.'}</span><span>Generated ${date(Date.now())}</span></footer></div>`;
  }

  function pager(data) {
    const p = data.pagination;
    return `<button data-step="-1" ${p.page<=1?'disabled':''}>Previous</button>
      Page ${p.page} of ${p.pages} <button data-step="1" ${p.hasNext?'':'disabled'}>Next</button>`;
  }
  async function loadLedger(kind,id,options={}) {
    const result = await api.pos.partyLedger({kind,id,...options});
    if (!result?.success) throw Error(result?.message || 'Ledger unavailable');
    return result.data;
  }

  async function outputStatement(data,action,from='',to='',row=null) {
    if (data.pagination && !row) data=await loadLedger(data.kind,data.party.id);
    const statement = row ? transactionStatement(data,row) : data;
    const html = `<!doctype html><meta charset="utf-8"><style>@page{size:A4;margin:14mm}${css}</style>${report(statement,from,to,false,!!row)}`;
    const name = row ? 'Transaction-' + (row.reference || date(row.date)) : 'Ledger-' + data.party.name;
    const result = await api.print.a4Html(html,'A4',action,name,1,data.party.phone || '');
    if (!result.ok && !/cancel/i.test(result.error || '')) throw Error(result.error || 'PDF unavailable');
    if (result.saved) showToast(action === 'share' ? 'PDF saved and shown in its folder.' : 'PDF saved','success');
  }

  async function outputTransaction(data,row,action) {
    const id = editableSaleId(data,row);
    if (!id) return outputStatement(data,action,'','',row);
    const result = await api.pos.getSale(id);
    if (!result?.success || !result.data) throw Error(result?.message || 'Invoice unavailable');
    const sale = result.data;
    return outputSalesPdf([{...sale,customerPhone:sale.customerPhone || sale.customer?.phone || data.party.phone}],action);
  }

  function actionMenu(anchor,actions) {
    const menu = document.createElement('div');
    menu.className = 'sr-pop sr-actions';
    menu.popover = 'auto';
    for (const [label,run] of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.onclick = async () => {
        menu.hidePopover();
        try { await run(); }
        catch (error) { showToast(error.message,'error'); }
      };
      menu.append(button);
    }
    menu.ontoggle = event => { if (event.newState === 'closed') menu.remove(); };
    (anchor.closest('dialog') || document.body).append(menu);
    menu.showPopover();
    const rect = anchor.getBoundingClientRect();
    menu.style.left = Math.max(5,rect.right-menu.offsetWidth)+'px';
    menu.style.top = (rect.bottom+menu.offsetHeight+6<innerHeight ? rect.bottom+4 : Math.max(5,rect.top-menu.offsetHeight-4))+'px';
    menu.querySelector('button').focus({preventScroll:true});
  }

  window.showPartyActionMenu = actionMenu;

  function transactionRows(data,query='') {
    const rows = period(data,'','').rows.reverse();
    return rows.filter(row => [editableSaleId(data,row) ? 'Sale' : '',row.label,row.reference,...(row.items || []).map(item=>item.name)]
      .some(value => String(value ?? '').toLowerCase().includes(query)));
  }

  function chooseTransaction(customer,onUpdated,ledger) {
    const picker = document.createElement('dialog');
    picker.className = 'party-add-dialog';
    picker.setAttribute('aria-label','Add transaction');
    const go = tab => document.querySelector(`.tab-btn[data-tab="${tab}"]`).click();
    const groups = [
      ['Sale transactions', [
        ['▤','Sale invoice',()=>{ go('sales'); return openInvoiceEditor(null,'',false,onUpdated,{initialCustomer:customer}); }],
        ['↙','Payment In',()=>window.openPaymentIn(customer.id)],
        ['↶','Credit note / Sale return',()=>go('returns')],
        ['▦','POS',()=>startSaleForCustomer(customer)],
      ]],
      ['Purchase transactions', [
        ['▤','Purchase',()=>{ go('purchases'); document.getElementById('purchase-new').click(); }],
        ['↗','Payment Out',()=>window.openPaymentOut()],
      ]],
    ];
    for (const [title,actions] of groups) {
      const heading = document.createElement('h3');
      heading.textContent = title;
      const grid = document.createElement('div');
      grid.className = 'party-add-grid';
      for (const [icon,label,run] of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.innerHTML = `<span aria-hidden="true">${icon}</span>${label}`;
        button.onclick = async () => {
          picker.close();
          ledger?.close();
          try { await run(); } catch (error) { showToast(error.message,'error'); }
        };
        grid.append(button);
      }
      picker.append(heading,grid);
    }
    const close = document.createElement('button');
    close.className = 'party-add-close';
    close.textContent = '✕';
    close.setAttribute('aria-label','Close transaction menu');
    close.onclick = () => picker.close();
    picker.append(close);
    picker.onclose = () => picker.remove();
    document.body.append(picker);
    picker.showModal();
  }

  window.mountCustomerTransactions = (panel,customer,onUpdated) => {
    const customerId = customer.id;
    panel.innerHTML = `
      <div class="party-transactions-head">
        <h4>Transactions</h4>
        <div class="party-transactions-tools">
          <input type="search" class="inp-search" placeholder="Search transactions" aria-label="Search transactions">
          <button type="button" class="btn-nav-action" data-add>＋ Add</button>
          <button type="button" class="party-kebab" data-ledger-menu title="Ledger options" aria-label="Ledger options">⋮</button>
        </div>
      </div>
      <div class="party-transactions-list" aria-live="polite"></div>`;
    const list = panel.querySelector('.party-transactions-list');
    const search = panel.querySelector('input');
    panel.querySelector('[data-add]').onclick = () => chooseTransaction(customer,onUpdated);
    const ledgerMenu = panel.querySelector('[data-ledger-menu]');
    let data;
    let rows = [];
    let page=1, request=0, timer;
    function draw(){
      if (!data) return;
      rows = [...data.rows].reverse();
      list.innerHTML = `
        ${data.offline ? '<p class="party-transactions-note">Showing saved transactions.</p>' : ''}
        <table class="cust-table party-transactions-table">
          <thead><tr><th>Transaction</th><th>Reference</th><th>Date</th><th class="num">Amount (${esc(data.currency)})</th><th class="num">Balance (${esc(data.currency)})</th><th aria-label="Actions"></th></tr></thead>
          <tbody>
            ${rows.map((row,index)=>{
              const saleId = editableSaleId(data,row);
              const label = esc(saleId ? 'Sale' : row.label);
              return `<tr data-party-row="${index}"${saleId?' class="party-editable"':''}>
                <td>${saleId?`<button type="button" class="party-text-button" title="Edit invoice">${label}</button>`:`<b>${label}</b>`}${row.pending?'<small>Pending sync</small>':''}</td>
                <td>${esc(row.reference || '—')}</td><td>${date(row.date)}</td>
                <td class="num${row.credit ? ' party-credit' : ''}">${money(row.total ?? (row.debit || row.credit))}</td>
                <td class="num">${money(row.balance)}</td>
                <td><button type="button" class="party-kebab" data-row-menu aria-label="Actions for ${esc(row.reference || row.label)}">⋮</button></td>
              </tr>`;
            }).join('') || '<tr><td colspan="6" class="cust-empty">No matching transactions.</td></tr>'}
          </tbody>
        </table>${pager(data)}`;
    }
    async function load(){
      const revision=++request;
      ledgerMenu.disabled = true;
      list.textContent = 'Loading transactions…';
      try {
        const next = await loadLedger('customer',customerId,{page,search:search.value.trim()});
        if (!panel.isConnected || revision!==request) return;
        data=next; page=data.pagination.page;
        ledgerMenu.disabled = false;
        draw();
      } catch (error) {
        if (revision!==request) return;
        list.innerHTML = `<div class="cust-empty">${esc(error.message)} <button type="button" class="party-text-button" data-retry>Retry</button></div>`;
      }
    }
    search.oninput = ()=>{page=1;clearTimeout(timer);timer=setTimeout(load,180);};
    const openLedger = () => window.openPartyLedger('customer',customerId,onUpdated,customer);
    ledgerMenu.onclick = () => actionMenu(ledgerMenu,[
      ['View ledger',openLedger],
      ['Print ledger',()=>outputStatement(data,'print')],
      ['Save ledger PDF',()=>outputStatement(data,'save')],
      ['Share ledger PDF',()=>outputStatement(data,'share')],
      ['Ledger PDF via WhatsApp',()=>outputStatement(data,'whatsapp')],
      ['Ledger image via WhatsApp',()=>outputStatement(data,'whatsapp-image')],
    ]);
    list.onclick = event => {
      if (event.target.dataset.step) {page+=Number(event.target.dataset.step);return load();}
      if (event.target.closest('[data-retry]')) return load();
      const element = event.target.closest('tr[data-party-row]');
      if (!element) return;
      const row = rows[Number(element.dataset.partyRow)];
      const saleId = editableSaleId(data,row);
      const anchor = event.target.closest('[data-row-menu]');
      const edit = () => editPostedSale(saleId,false,{onSaved:onUpdated});
      if (!anchor) {
        if (saleId) void edit();
        return;
      }
      const title = saleId ? 'invoice' : 'transaction';
      actionMenu(anchor,[
        ...(saleId ? [['Edit invoice',edit]] : []),
        ['View ledger',openLedger],
        [`Open ${title} PDF`,()=>outputTransaction(data,row,'open')],
        [`Save ${title} PDF`,()=>outputTransaction(data,row,'save')],
        [`Share ${title} PDF`,()=>outputTransaction(data,row,'share')],
        [`${saleId ? 'Invoice' : 'Transaction'} PDF via WhatsApp`,()=>outputTransaction(data,row,'whatsapp')],
        [`${saleId ? 'Invoice' : 'Transaction'} image via WhatsApp`,()=>outputTransaction(data,row,'whatsapp-image')],
      ]);
    };
    void load();
  };

  window.openPartyLedger=async(kind,id,onUpdated,customer)=>{
    const modal=document.createElement('dialog');
    modal.style.cssText='width:min(1050px,96vw);max-height:92vh;padding:0;border:0;border-radius:18px;box-shadow:0 20px 90px #102b4650';
    modal.innerHTML=`<style>${css}
      dialog:has(.pl-tools)::backdrop{background:#0c233d88}
      .pl-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:14px 20px;background:#f4f7fa;position:sticky;top:0;border-bottom:1px solid #dbe4ec;z-index:3}
      .pl-tools button,.pl-tools input{padding:8px 10px;border:1px solid #ccd8e2;border-radius:7px;color:#17344d;background:white;font:600 13px system-ui;cursor:pointer}
      .pl-tools label{font:12px system-ui;color:#395269}.pl-tools [data-do=whatsapp]{background:#08786a;color:white}
      .pl-tools button:hover{box-shadow:0 0 0 2px #9cd8dc}
      </style><div class="pl-tools"><label>From <input type="date"></label><label>To <input type="date"></label>
      ${customer?'<button data-do="add">＋ Add</button>':''}<button data-do="reset">All dates</button><button data-do="refresh">Refresh</button>
      ${kind==='supplier'?'<button data-do="pay">Record payment</button>':''}
      <button data-do="print">Print</button><button data-do="save">Save PDF</button><button data-do="share">Share</button>
      <button data-do="whatsapp">WhatsApp</button><button data-do="close" aria-label="Close ledger">✕</button></div>
      <div class="pl-error" role="alert" style="padding:0 20px;color:#b91c1c"></div>
      <div style="padding:26px" class="pl-body">Loading ledger…</div>`;
    document.body.appendChild(modal);
    modal.onclose=()=>modal.remove();
    modal.showModal();
    const [from,to]=modal.querySelectorAll('input');
    const body=modal.querySelector('.pl-body');
    const errorMessage=modal.querySelector('.pl-error');
    let data;
    let rows=[];
    let page=1, request=0;
    function draw(){
      if(!data) return;
      rows=period(data,from.value,to.value).rows;
      body.innerHTML=from.value && to.value && from.value>to.value?'Choose a valid date range.':report(data,from.value,to.value,true)+pager(data);
    }
    from.onchange=to.onchange=()=>{page=1;load();};
    async function load(){
      const revision=++request;
      errorMessage.textContent='';
      data=null;body.textContent='Checking cloud ledger…';
      try {
        const end=to.value?new Date(to.value+'T00:00:00'):null;
        if(end) end.setDate(end.getDate()+1);
        const next=await loadLedger(kind,id,{page,from:from.value?new Date(from.value+'T00:00:00').toISOString():'',until:end?.toISOString() || ''});
        if(revision!==request)return;
        data=next;page=data.pagination.page;draw();
      } catch(e){if(revision===request)body.textContent=e.message;}
    }
    function supplierPayment(){
      const form=document.createElement('dialog');
      form.style.cssText='padding:24px;border:0;border-radius:14px;width:390px;max-width:92vw;color:#14344b';
      form.innerHTML=`<form style="display:grid;gap:14px"><b>Record supplier payment</b>
        <span>${esc(data.party.name)} · ${esc(data.currency)}</span>
        <label>Amount <input name="amount" type="number" required min="0.01" step="0.01"></label>
        <label>Method <select name="method"><option>Cash</option><option>Bank</option></select></label>
        <label>Reference <input name="reference" maxlength="100"></label>
        <small>This records a payment already made. Push to Cloud uploads the entry.</small>
        <div><button type="button" class="btn-nav-action ghost">Cancel</button>
        <button type="submit" class="btn-nav-action">Save payment</button></div></form>`;
      modal.appendChild(form);
      form.onclose=()=>form.remove();
      form.querySelector('button').onclick=()=>form.close();
      const paymentId = crypto.randomUUID();
      form.onsubmit=async event=>{
        event.preventDefault();
        const values=new FormData(event.target);
        const save=form.querySelector('[type=submit]');
        if(save.disabled)return;
        save.disabled=true;
        try{
          const result=await api.pos.accountsCreate({type:'supplier_payment',partyId:id,clientId:paymentId,
            partyName:data.party.name,amount:Number(values.get('amount')),date:new Date().toISOString(),
            paymentMethod:values.get('method'),description:values.get('reference')||'Supplier payment'});
          if(!result.success)throw Error(result.message);
          form.close();
          await load();
        } catch(err){save.disabled=false;window.alert(err.message);}
      };
      form.showModal();
    }
    modal.onclick=async e=>{
      if(e.target.dataset.step){page+=Number(e.target.dataset.step);return load();}
      const saleRow=e.target.closest('tr[data-party-row]');
      if (saleRow && !e.target.closest('details')) {
        const saleId=editableSaleId(data,rows[Number(saleRow.dataset.partyRow)]);
        errorMessage.textContent='';
        return editPostedSale(saleId,false,{
          onError: error => { errorMessage.textContent=error.message; },
          onSaved: async()=>{
            if (modal.open) await load();
            await onUpdated?.();
          },
        });
      }
      const action=e.target.dataset.do;
      if(!action) return;
      if(action==='add')return chooseTransaction(customer,onUpdated,modal);
      if(action==='close')return modal.close();
      if(action==='refresh')return load();
      if(action==='reset'){from.value=to.value='';page=1;return load();}
      if(!data||!body.querySelector('.pl'))return;
      if(action==='pay')return supplierPayment();
      if(action==='whatsapp')return actionMenu(e.target,[
        ['Send as PDF',()=>outputStatement(data,'whatsapp',from.value,to.value)],
        ['Send as image',()=>outputStatement(data,'whatsapp-image',from.value,to.value)],
      ]);
      e.target.disabled=true;
      try {
        await outputStatement(data,action,from.value,to.value);
      }catch(err){window.alert(err.message);}finally{e.target.disabled=false;}
    };
    await load();
  };
})();
