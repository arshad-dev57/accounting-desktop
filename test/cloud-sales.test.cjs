const test = require('node:test');
const assert = require('node:assert/strict');
const {cloudSales, onlineSale} = require('../src/cloud-sales.cjs');
const sale = { id:'sale', terminalId:'terminal', shiftId:'shift', companyId:'company',
  items:[{productId:'tea',quantity:1,unitPrice:100}],
  additionalCharges:{shipping:10}, payments:[{paymentMethod:'Cash',amount:150}],changeAmount:40 };
const client = api => cloudSales(api,'token','company',()=>true);

test('online sale preserves the request ID, separates device products and deducts cash change',async()=>{
  const input={...sale,items:[...sale.items,{productId:'local-prod-1', productName:'Bags',unitPrice:0,quantity:1}]};
  const result=await client({async completeSale(token,body) {
    assert.equal(token,'token');
    assert.equal(body.id,input.id);
    assert.equal(body.isOffline,false);
    assert.equal(body.items[1].productId,null);
    assert.equal(body.items[1].isCustom,true);
    assert.equal(body.payments[0].amount,110);
    return {success:true,data:{sale:{...body,invoiceNumber:'API-123'}}};
  }}).create(input);
  assert.equal(result.invoiceNumber,'API-123');
  assert.equal(input.payments[0].amount,150);
});
test('offline, wrong company, missing confirmation and local credit never complete checkout',async()=>{
  assert.throws(()=>onlineSale({...sale,shiftId:'local-shift-2'}),/online shift/);
  assert.throws(()=>onlineSale({...sale,customerId:'local-cust-A',isCredit:true}),/Sync/);
  for(const reply of [{success:false,message:'Offline'},{success:true,data:{}},{success:true,data:{sale:{...sale,companyId:'other'}}}]) {
    await assert.rejects(client({completeSale:async()=>reply}).create(sale),/Offline|confirmed/);
  }
});
test('register gets every page, checks company, and rejects a partial response',async()=>{
  const first=Array.from({length:200},(_,index)=>({...sale,id:'s'+index}));
  const result=await client({listSales:async(_,q)=>({success:true,data:q.startsWith('page=1')?first:[sale],total:201})}).list();
  assert.equal(result.data.length,201);
  await assert.rejects(client({listSales:async(_,q)=>q.startsWith('page=1')?{success:true,data:first,total:201}:{success:false,message:'offline'}}).list(),/offline/);
  await assert.rejects(client({listSales:async()=>({success:true,data:[{...sale,companyId:'other'}]})}).list(),/confirmed/);
});
test('register rejects company switches during an API request',async()=>{
  let active=true;
  const api=cloudSales({async listSales(){active=false;return {success:true,data:[sale]};}},'token','company',()=>active);
  await assert.rejects(api.list(),/active company/);
});
