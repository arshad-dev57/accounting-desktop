const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const data = new Map();
const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve('../src/renderer/pos-sales-layout.js'),'utf8'),{
  window, localStorage:{ getItem:key=>data.get(key), setItem:(key,v)=>data.set(key,v) },
});
const layout=window.PosSalesLayout;
const brand={name:'Example & Co',logo:'data:image/png;base64,logo'};
const sale={...layout.sampleSale(),customerName:'<Tea>',paidAmount:5000,grandTotal:6540,
  deviceInfo:{additionalCharges:{shipping:40},invoiceDetails:{transport:{'Rider Name':'Alex'},previousBalance:60,earnedPoints:15}}};
sale.items[0].notes='Cut <to size> & wrap';
for (const size of ['A4','A5']) for (const option of layout.LAYOUTS) {
  test(size+' '+option.label+' includes all invoice fields in combined PDFs',()=>{
    data.set('pos_settings',JSON.stringify({reportPaperSize:size}));
    layout.saveLayout(option.value);
    const html=layout.buildInvoicesHtml([sale,{...sale,invoiceNumber:'INV2'}],undefined,brand);
    assert.equal(layout.loadLayout(),option.value);
    assert.ok(html.includes('Cut &lt;to size&gt; &amp; wrap'));
    for(const value of ['size:'+size,'Example &amp; Co','data:image/png;base64,logo','&lt;Tea&gt;','INV2','Rider Name: Alex','Bill To','Invoice Details','UOM','Net Rate','Six Thousand Five Hundred Forty Rupees only','Payment mode','Shipping','Current Balance','PKR 1600.00']) assert.ok(html.includes(value),value);
    assert.equal((html.match(/class="invoice"/g)||[]).length,2);
  });
}
test('currency words, zero totals and cash change',()=>{
  assert.equal(layout.amountWords(1.25),'One Rupee and Twenty Five Paisa only');
  assert.ok(layout.buildInvoiceHtml({...sale,grandTotal:0},'classic_sale',brand).includes('Zero Rupees only'));
  const html=layout.buildInvoiceHtml({...sale,invoiceDetails:{cashChange:50}},'grid',brand);
  assert.ok(html.includes('PKR 5050.00'));
});
