'use strict';
const el = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const designs = {classic:'Executive',editorial:'Editorial',letterhead:'Letterhead',minimal:'Minimal',ledger:'Ledger grid',studio:'Studio'};
const fields = {logo:'Logo',contact:'Business contact',address:'Business address',registration:'Tax registration',customer:'Customer contact and address',sku:'Item codes',reference:'Reference',notes:'Notes',terms:'Terms and conditions'};
fields.description='Item descriptions';
const KIND={
  estimate:{plural:'Estimates',single:'estimate',docTitle:'Quotation',date2:'Valid until',prefix:'EST-'},
  salesOrder:{plural:'Sales orders',single:'sales order',docTitle:'Sales Order',date2:'Expected by',prefix:'SO-'},
  deliveryNote:{plural:'Delivery notes',single:'delivery note',docTitle:'Delivery Note',date2:'Expected date',prefix:'DN-'},
};
const embeddedKind=new URLSearchParams(location.search).get('kind');
const embedded=!!embeddedKind;
let kind=KIND[embeddedKind]?embeddedKind:'estimate';
const pending = new Map();
let sequence = 0;
window.estimateReply = (id, result) => {
  const resolve = pending.get(id);
  if (resolve) { pending.delete(id); resolve(result); }
};
async function request(action, args = {}) {
  const bridge=window.estimateDesktop||window.parent?.estimateDesktop;
  const result = bridge ? await bridge.call(action,{kind,...args}) :
    await new Promise(resolve => {
      const id=++sequence;
      pending.set(id,resolve);
      window.EstimateChannel.postMessage(JSON.stringify({id,action,args}));
    });
  if (!result.success) throw Error(result.message || 'Request failed.');
  return result.data;
}
let page='', prefs={}, config={}, current, next, customer, lines=[], requestId, logo='', pickerKind='', searchVersion=0, working=false, editId=null, listStatus='all';
function notice(text='') { el('notice').textContent=text; el('notice').hidden=!text; }
async function run(fn) {
  if (working) return;
  working=true; notice();
  try { await fn(); } catch(e) { notice(e.message); } finally { working=false; }
}
function button(label, fn, primary=false) {
  const node=document.createElement('button');
  node.type='button'; node.textContent=label; if(primary) node.className='primary';
  node.onclick=()=>run(fn); return node;
}
function screen(key,title,actions) {
  page=key;
  for(const id of ['list','editor','detail','settings']) el(id).hidden=id!==key;
  el('heading').textContent=title; el('actions').replaceChildren(...actions); window.scrollTo(0,0);
}
const format=(value,currency='') => [currency,Number(value).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})].filter(Boolean).join(' ');
const day = date => new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,10);
const listButton=()=>button(KIND[kind].plural,list);
const canConvert=()=>kind!=='deliveryNote';
async function list() {
  current=null;
  screen('list',KIND[kind].plural,[button('New '+KIND[kind].single,()=>editor(null),true)]);
  el('rows').textContent='Loading '+KIND[kind].plural.toLowerCase()+'…'; el('more').hidden=true;
  try { await listPage(null); }
  catch(e) { el('rows').replaceChildren(button('Retry',list)); throw e; }
}
async function listPage(before) {
  const data=await request('list',{before,status:listStatus});
  if(!before) el('rows').replaceChildren();
  for(const r of data.rows) {
    // Card tap opens the editor (open docs) or the preview (converted docs);
    // the eye icon always opens the preview.
    const row=document.createElement('div'); row.className='entry'; row.style.cursor='pointer';
    row.innerHTML='<span>'+esc(r.number)+' · '+esc(r.customer)+'<small>'+esc(r.date)+'</small></span><span class="right">'+esc(format(r.total,r.currency))+'<small>'+esc(r.invoiceNumber?'Invoice '+r.invoiceNumber:'Open')+'</small></span>';
    row.onclick=()=>run(()=>r.saleId||r.invoiceNumber?openEstimate(r.id):editEstimate(r.id));
    const eye=document.createElement('button'); eye.type='button'; eye.className='eye'; eye.title='Preview'; eye.textContent='👁';
    eye.onclick=e=>{e.stopPropagation();run(()=>openEstimate(r.id));};
    row.querySelector('.right').prepend(eye);
    el('rows').append(row);
  }
  if(!before && !data.rows.length) el('rows').textContent='No '+KIND[kind].plural.toLowerCase()+' yet.';
  next=data.next; el('more').hidden=!next;
}
function editor(existing) {
  editId=existing?.id||null;
  const d=existing?.document;
  customer=d?{id:d.customer.id,name:d.customer.name}:null;
  lines=(d?.items||[]).map(i=>({productId:i.productId,isCustom:i.isCustom,name:i.productName,units:[],
    productUnitId:i.productUnitId,unit:i.unitName,count:i.count||0,quantity:i.quantity,unitPrice:i.unitPrice,
    discountPct:i.discountPct,taxRate:i.taxRate,notes:i.notes||''}));
  requestId=editId||Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  el('estimateForm').reset();
  el('customer').textContent=customer?.name||'Choose customer';
  el('date').value=d?.date||day(new Date());
  const expiry=new Date(); expiry.setDate(expiry.getDate()+30);
  el('valid').value=d?.validUntil||day(expiry);
  el('billingName').value=d?.billingName||''; el('billingNumber').value=d?.billingNumber||'';
  el('reference').value=d?.reference||'';
  el('discount').value=d?.discountTotal||0; el('shipping').value=d?.shipping||0;
  el('packaging').value=d?.packaging||0; el('adjustment').value=d?.adjustment||0;
  el('notes').value=d?.notes||''; el('terms').value=d?.terms||prefs.defaultTerms||'';
  for(const [id,k] of [['transportName','transportName'],['rider','rider'],['location','location']])
    el(id).value=d?.transport?.[k]||'';
  el('submit').textContent=(editId?'Update ':'Save ')+KIND[kind].single;
  screen('editor',(editId?'Edit ':'New ')+KIND[kind].single,[listButton()]); drawItems();
}
function drawItems() {
  const body=el('items');
  body.replaceChildren();
  const numCell=(line,key,min,max,step,disabled)=>{
    const td=document.createElement('td');const input=document.createElement('input');
    Object.assign(input,{type:'number',min,max,step,value:line[key],required:true,disabled:!!disabled});
    input.setAttribute('aria-label',key);
    input.oninput=()=>{line[key]=input.valueAsNumber||0;totals();};
    td.append(input);return td;
  };
  for(const [index,line] of lines.entries()) {
    const tr=document.createElement('tr');
    const no=document.createElement('td');no.textContent=index+1;tr.append(no);
    const item=document.createElement('td');
    if(line.isCustom) {
      const name=document.createElement('input');
      name.placeholder='Custom item name';name.required=true;name.maxLength=200;name.value=line.name;
      name.oninput=()=>{line.name=name.value;};
      item.append(name);
    } else {
      const b=document.createElement('b');b.textContent=line.name;item.append(b);
    }
    const desc=document.createElement('input');
    desc.className='ie-desc';desc.placeholder='Description';desc.maxLength=1000;desc.value=line.notes||'';
    desc.oninput=()=>{line.notes=desc.value;};
    item.append(desc);tr.append(item);
    tr.append(numCell(line,'quantity',0.001,1e7,'.001'));
    const unit=document.createElement('td');
    if(line.units?.length) {
      const select=document.createElement('select');
      for(const u of line.units) select.add(new Option(u.unitName,u.id,false,u.id===line.productUnitId));
      select.onchange=()=>{
        const u=line.units.find(u=>u.id===select.value);
        Object.assign(line,{productUnitId:u.id,unit:u.unitName,unitPrice:u.rate});drawItems();
      };
      unit.append(select);
    } else unit.textContent=line.unit||'';
    tr.append(unit);
    tr.append(numCell(line,'unitPrice',0,1e10,'.01'));
    tr.append(numCell(line,'discountPct',0,100,'.01'));
    tr.append(numCell(line,'taxRate',0,100,'.0001',!config.taxEnabled));
    const amt=document.createElement('td');amt.className='amt';tr.append(amt);
    const rm=document.createElement('td');
    const rb=button('✕',()=>{lines.splice(index,1);drawItems();});
    rb.className='ie-link';rb.title='Remove row';rm.append(rb);tr.append(rm);
    body.append(tr);
  }
  totals();
}
const round=n=>Math.round(n*100)/100;
function totals() {
  let sub=0,tax=0;
  const rows=el('items').children;
  lines.forEach((l,i)=>{
    const net=l.quantity*l.unitPrice*(1-l.discountPct/100);
    const gross=Number((l.quantity*l.unitPrice).toFixed(2));
    const taxable=gross-Number((gross*l.discountPct/100).toFixed(2));
    sub+=net;tax+=Number((config.inclusive?taxable-taxable/(1+l.taxRate/100):taxable*l.taxRate/100).toFixed(2));
    const cell=rows[i]?.querySelector('.amt');if(cell)cell.textContent=format(net);
  });
  const total=round(round(sub)+(config.inclusive?0:round(tax))-Number(el('discount').value)+Number(el('shipping').value)+Number(el('packaging').value)+Number(el('adjustment').value));
  el('amounts').textContent='Tax '+format(tax)+'  ·  Total '+format(total,config.currency);
  el('grandTotal').textContent=format(total,config.currency);
  el('docTotal').textContent=KIND[kind].docTitle+' total: '+format(total,config.currency);
}
async function searchCatalog() {
  const version=++searchVersion;
  try {
    const records=await request('catalog',{picker:pickerKind,q:el('query').value});
    if(version!==searchVersion || !el('picker').open)return;
    el('options').replaceChildren();
    for(const r of records) {
      const b=button(r.name+' · '+(r.sku||r.phone||r.email||''),()=>{
        if(pickerKind==='customers'){customer=r;el('customer').textContent=r.name;
          if(!el('billingName').value)el('billingName').value=r.name||'';
          if(!el('billingNumber').value)el('billingNumber').value=r.phone||'';
        }
        else {
          const units=(r.productUnits||[]).map(u=>({...u,rate:round(u.sellingPrice??(r.sellingPrice*u.conversionFactor/(r.salesConversionFactor||1)))}));
          const unit=units.find(u=>u.isDefaultSale)||units.find(u=>u.unitName===r.salesUnitName)||units[0];
          lines.push({productId:r.id,name:r.name,units,productUnitId:unit?.id,unit:unit?.unitName||r.salesUnitName||r.stockUnitName,
            quantity:1,unitPrice:unit?.rate??round(r.sellingPrice),discountPct:0,taxRate:config.taxEnabled?r.taxRate:0,notes:r.description||''});
          drawItems();
        }
        el('picker').close();
      });
      b.className='entry'; el('options').append(b);
    }
    if(!records.length)el('options').textContent='No matches.';
  } catch(e) {if(version===searchVersion)el('options').textContent=e.message;}
}
function pick(kind) {
  pickerKind=kind; el('query').value='';el('options').textContent='Loading…';
  el('pickerTitle').textContent=kind==='customers'?'Choose customer':'Choose item';
  el('picker').showModal(); searchCatalog();
}
function imageUrl(url) {return /^(https:\/\/|data:image\/(png|jpeg|webp);base64,)/i.test(url||'')?url:'';}
function address(value) {return typeof value==='string'?value:Object.values(value||{}).filter(v=>typeof v==='string').join(', ');}
function documentHtml(row) {
  const d=row.document, b=d.business,c=d.customer, on=key=>prefs.show?.[key]!==false;
  const logoUrl=imageUrl(prefs.logo||b.logo), name=prefs.firm||b.name;
  const detail=[on('address')&&(prefs.address||b.address),on('contact')&&(prefs.contact||[b.phone,b.email].filter(Boolean).join(' · ')),on('registration')&&(prefs.registration||b.taxRegistrationNumber)].filter(Boolean).join('\n');
  const summary=(label,n)=>'<div><span>'+label+'</span><b>'+format(n)+'</b></div>';
  const t=d.transport||{};
  const transport=[['Transport',t.transportName],['Rider',t.rider],['Location',t.location]]
    .filter(([,v])=>v).map(([k,v])=>esc(k+' '+v)).join(' · ');
  const transportLine=transport?'<p class="muted">'+transport+'</p>':'';
  return '<article class="paper '+(Object.hasOwn(designs,prefs.design)?prefs.design:'classic')+'"><div class="brand"><div>'+(on('logo')&&logoUrl?'<img alt="Business logo" src="'+esc(logoUrl)+'">':'')+'<h2>'+esc(name)+'</h2><p>'+esc(detail)+'</p></div><div><small>'+esc(KIND[kind].docTitle)+'</small><h2>'+esc(row.number)+'</h2></div></div><div class="bill"><div><small>'+(kind==='deliveryNote'?'Deliver to':'Prepared for')+'</small><h2>'+esc(c.name)+'</h2>'+(d.billingName&&d.billingName!==c.name?'<p class="muted">Billing name: '+esc(d.billingName)+'</p>':'')+'<p>'+esc(on('customer')?[d.billingNumber||c.phone,c.email,address(c.address),c.taxId].filter(Boolean).join('\n'):'')+'</p>'+transportLine+'</div><div><p>Issued  '+esc(d.date)+'\n'+esc(KIND[kind].date2)+'  '+esc(d.validUntil)+(on('reference')&&d.reference?'\nReference  '+esc(d.reference):'')+'</p></div></div><table><thead><tr><th>Item</th><th>Qty / unit</th><th>Rate</th><th>Disc %</th><th>Tax %</th><th>Amount</th></tr></thead><tbody>'+d.items.map(l=>'<tr><td>'+esc(l.productName)+(on('sku')?'<small class="muted">'+esc(l.sku)+'</small>':'')+'</td><td>'+esc(l.quantity)+' '+esc(l.unitName)+'</td><td>'+format(l.unitPrice)+'</td><td>'+esc(l.discountPct)+'</td><td>'+esc(l.taxRate)+'</td><td>'+format(l.lineTotal)+'</td></tr>').join('')+'</tbody></table><div class="sum">'+summary('Subtotal',d.subtotal)+summary('Discount',d.discountTotal)+summary(d.inclusive?'Tax included':'Tax',d.taxTotal)+summary('Shipping',d.shipping)+(d.packaging?summary('Packaging',d.packaging):'')+(d.adjustment?summary('Adjustment',d.adjustment):'')+'<div><strong>Total</strong><strong>'+esc(format(d.total,d.currency))+'</strong></div></div><footer>'+esc([on('notes')&&d.notes&&'Notes\n'+d.notes,on('terms')&&d.terms&&'Terms and conditions\n'+d.terms].filter(Boolean).join('\n\n'))+'</footer></article>';
}
const PAPER_CSS=`body{font-family:Arial,Helvetica,sans-serif;color:#203341;margin:24px;font-size:13px}
h2,p{margin:0}.muted{color:#58727d}.brand,.bill,.sum div{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}
.brand{color:#183c52;padding-bottom:18px;border-bottom:3px solid #183c52}.brand h2{font-size:24px}.brand img{max-width:100px;max-height:55px;object-fit:contain}
.brand p,.bill p{white-space:pre-line}.bill{margin:24px 0}.bill small,.brand small{font-size:11px;text-transform:uppercase;letter-spacing:.08em}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:8px 4px;text-align:right;border-bottom:1px solid #d3dfe4}
th:first-child,td:first-child{text-align:left}th{background:#183c52;color:white}.sum{margin:18px 0 18px auto;max-width:290px}
.sum div{padding:3px}.sum strong{font-size:18px;color:#183c52}footer{border-top:1px solid #ccd8dd;padding-top:10px;white-space:pre-line}
@page{size:A4;margin:12mm}`;
function printableHtml(row) {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>'+esc(row.number)+'</title><style>'+PAPER_CSS+'</style></head><body>'
    +documentHtml(row)+'</body></html>';
}
function outputDoc(row,action) { return request('output',{output:action,name:row.number,html:printableHtml(row)}); }
function invoiceHtml(sale) {
  const d=sale.deviceInfo?.invoiceDetails||{};
  const items=sale.items||[];
  return '<article class="paper classic"><div class="brand"><div><h2>Sale invoice</h2></div><div><small>Invoice</small><h2>'+esc(sale.invoiceNumber)+'</h2></div></div>'
    +'<div class="bill"><div><small>Billed to</small><h2>'+esc(d.billingName||sale.customerName||'Customer')+'</h2><p>'+esc(d.billingNumber||'')+'</p></div><div><p>'+esc(String(sale.createdAt||'').slice(0,10))+'</p></div></div>'
    +'<table><thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead><tbody>'
    +items.map(l=>'<tr><td>'+esc(l.productName||l.name)+'</td><td>'+esc(l.quantity)+' '+esc(l.unitName||'')+'</td><td>'+format(l.unitPrice??l.price)+'</td><td>'+format(l.lineTotal)+'</td></tr>').join('')
    +'</tbody></table><div class="sum"><div><strong>Total</strong><strong>'+esc(format(sale.grandTotal,sale.currency||config.currency))+'</strong></div>'
    +'<div><span>Paid</span><b>'+format(sale.paidAmount??0)+'</b></div></div></article>';
}
async function seeInvoice(row) {
  await request('openSale',{id:row.saleId});
}
function display(row) {
  current=row;
  const actions=[listButton(),button('Print',()=>embedded?outputDoc(current,'print'):request('print',{html:el('paper').innerHTML})),
    button('Save PDF',()=>outputDoc(row,'save')),button('WhatsApp image',()=>outputDoc(row,'whatsapp-image')),
    button('WhatsApp PDF',()=>outputDoc(row,'whatsapp'))];
  if(!row.saleId)actions.splice(1,0,button('Edit',()=>editEstimate(row.id)));
  if(row.saleId)actions.splice(1,0,button('See invoice '+(row.invoiceNumber||''),()=>seeInvoice(row)));
  screen('detail',row.number,actions);
  el('paper').innerHTML=documentHtml(row);el('conversion').hidden=!!row.saleId||!canConvert();
  if(prefs.show?.description!==false) el('paper').querySelectorAll('tbody tr').forEach((tr,i)=>{
    const text=row.document.items[i].notes;if(!text)return;
    const note=document.createElement('small');note.className='muted';note.textContent=text;tr.cells[0].append(note);
  });
  el('payment').value='';
  if(row.invoiceNumber)notice('Converted to sale invoice '+row.invoiceNumber);
}
async function openEstimate(id){display(await request('detail',{id}));}
async function editEstimate(id){
  const row=await request('detail',{id});
  if(row.saleId){display(row);return;}
  editor(row);
}
function settings() {
  const back=embedded
    ? button('← Back to Settings',()=>window.parent?.document?.querySelector('.tab-btn[data-tab="settings"]')?.click())
    : (current?button('Back to '+KIND[kind].single,()=>display(current)):listButton());
  screen('settings','Document layout',[back]);
  el('designs').innerHTML=Object.entries(designs).map(([id,title])=>'<label class="choice"><input type="radio" name="design" value="'+id+'" '+((prefs.design||'classic')===id?'checked':'')+'>'+title+'</label>').join('');
  el('switches').innerHTML=Object.entries(fields).map(([id,title])=>'<label><input type="checkbox" id="show-'+id+'" '+(prefs.show?.[id]===false?'':'checked')+'>'+title+'</label>').join('');
  for(const id of ['firm','contact','address','registration','defaultTerms'])el(id).value=prefs[id]||'';
  setLogo(prefs.logo||'');
}
function setLogo(value){logo=imageUrl(value);el('logoPreview').hidden=!logo;if(logo)el('logoPreview').src=logo;}
el('more').onclick=()=>run(()=>listPage(next));
el('customer').onclick=()=>pick('customers');el('add').onclick=()=>pick('products');
el('custom').onclick=()=>{lines.push({isCustom:true,name:'',unit:'Pcs',quantity:1,unitPrice:0,discountPct:0,taxRate:0});drawItems();};
let timer;el('query').oninput=()=>{searchVersion++;clearTimeout(timer);timer=setTimeout(searchCatalog,180);};
el('dismiss').onclick=()=>el('picker').close();
el('discount').oninput=el('shipping').oninput=el('packaging').oninput=el('adjustment').oninput=totals;
el('status').onchange=()=>{listStatus=el('status').value;run(list);};
el('estimateForm').onsubmit=e=>{e.preventDefault();run(async()=>{
  if(!customer||!lines.length)throw Error('Choose a customer and add at least one item.');
  const payload={customerId:customer.id,date:el('date').value,validUntil:el('valid').value,reference:el('reference').value,
    billingName:el('billingName').value,billingNumber:el('billingNumber').value,
    notes:el('notes').value,terms:el('terms').value,discountTotal:Number(el('discount').value),shipping:Number(el('shipping').value),
    packaging:Number(el('packaging').value),adjustment:Number(el('adjustment').value),
    transport:kind==='deliveryNote'?{transportName:el('transportName').value,rider:el('rider').value,location:el('location').value}:undefined,
    items:lines.map(({units,...item})=>({...item,name:item.isCustom?item.name:undefined}))};
  display(editId
    ? await request('update',{id:editId,...payload})
    : await request('create',{requestId,...payload}));
});};
el('convert').onclick=()=>run(async()=>{
  const paymentMethod=el('payment').value;
  if(!paymentMethod)throw Error('Select the payment method before creating the invoice.');
  display(await request('convert',{id:current.id,paymentMethod}));
});
el('upload').onclick=()=>run(async()=>{const url=await request('logo');if(url)setLogo(url);});
el('removeLogo').onclick=()=>setLogo('');
el('settingsForm').onsubmit=e=>{e.preventDefault();run(async()=>{
  const updated={logo,design:document.querySelector('[name=design]:checked').value,show:{}};
  for(const key of Object.keys(fields))updated.show[key]=el('show-'+key).checked;
  for(const key of ['firm','address','contact','registration','defaultTerms'])updated[key]=el(key).value.trim();
  await request('saveSettings',updated);prefs=updated;
  if(embedded)window.parent?.document?.querySelector('.tab-btn[data-tab="settings"]')?.click();
  else if(current)display(current);
  notice('Layout saved on this device.');
});};
run(async()=>{
  const state=await request('init');
  prefs=state.settings||{};
  kind=KIND[state.kind]?state.kind:kind;
  document.title=KIND[kind].plural;
  el('validLabel').childNodes[0].textContent=KIND[kind].date2;
  config=await request('config');
  el('transport').hidden=kind!=='deliveryNote';
  if(embedded){
    window.__estListRefresh=()=>{if(page==='list')run(list);};
    window.__estOpenSettings=settings;
    window.__estConfigRefresh=async()=>{
      try{config=await request('config');if(page==='detail'&&current)display(current);else if(page==='editor')totals();}catch(_){}
    };
  }
  if(state.settingsPage)settings();else await list();
});
