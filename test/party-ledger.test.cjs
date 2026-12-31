const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const api = require('../src/pos-api.cjs');
const db = require('../src/local-db.cjs');
const master = require('../src/master-sqlite.cjs');
const {load} = require('../src/party-ledger.cjs');
const code = fs.readFileSync(require.resolve('../src/renderer/party-ledger.js'),'utf8');
const context = {window:{}};
vm.runInNewContext(code.replace('window.openPartyLedger=', 'Object.assign(window,{report,period,transactionRows,transactionStatement,editableSaleId});window.openPartyLedger='),context);

const data={company:'Test & Company',kind:'customer',currency:'PKR',party:{id:'a',name:'A <B>'},
  opening:500,checked:'2026-12-20T12:00:00',rows:[
    {label:'POS invoice',date:'2026-12-04T12:00:00',reference:'<script>',debit:10000,credit:0},
    {label:'Receipt',date:'2026-12-06T12:00:00',debit:0,credit:2000}
  ]};
test('print HTML escapes input and rolls invoices before the start into opening',()=>{
  const {period,report}=context.window;
  const s=period(data,'2026-12-05','2026-12-06');
  assert.equal(s.opening,10500);
  assert.equal(s.closing,8500);
  assert.equal(period({...data,kind:'supplier'},'','').closing,-7500);
  const html=report(data,'','');
  assert.match(html,/A &lt;B&gt;/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/85.00/);
});

test('live sale controls stay on screen and a selected transaction retains its statement balance',()=>{
  const {editableSaleId,report,transactionRows,transactionStatement}=context.window;
  const ledger={...data,rows:[
    {...data.rows[0],id:'sale:s1',items:[{name:'Blue <paper>',qty:2,unit:'Pc',amount:10000}]},
    {...data.rows[1],id:'receipt:s1'},
  ]};
  const [sale]=transactionRows(ledger,'blue');
  assert.equal(editableSaleId(ledger,sale),'s1');
  assert.equal(editableSaleId(ledger,{...sale,historical:true}),'');
  assert.equal(editableSaleId({...ledger,kind:'supplier'},sale),'');
  const selected=transactionStatement(ledger,sale);
  assert.equal(selected.opening,500);
  assert.equal(selected.rows.length,1);
  assert.match(report(ledger,'','',true),/data-party-row="0"/);
  const pdf=report(selected,'','',false,true);
  assert.match(pdf,/Blue &lt;paper&gt;/);
  assert.match(pdf,/105\.00/);
  assert.doesNotMatch(pdf,/data-party-row|Receipt/);
});

test('local historical amounts use cents and matching cloud history is listed once',async t=>{
  t.mock.method(db,'getActiveCompanyId',()=> 'company-a');
  t.mock.method(db,'readPartyStatements',()=> ({}));
  t.mock.method(db,'savePartyStatements',()=>{});
  t.mock.method(db,'getAccountsQueue',()=>[]);
  t.mock.method(master,'isOpen',()=>true);
  const hasBase=t.mock.method(master,'hasCustomerBase',()=>false);
  const historical={id:'local-history',date:'2026-12-04',type:'SALE',reference:'1',
    debit:120.25,credit:0,historical:true,items:[{name:'Pens',amount:120.25,rate:60.125}]};
  t.mock.method(master,'listHistoricalLedger',()=>[historical,{...historical,id:'local-new',reference:'2'}]);
  const remote={id:'remote-history',date:'2026-12-04T00:00:00Z',type:'SALE',reference:'1',debit:12025,credit:0};
  t.mock.method(api,'partyLedger',async()=>({success:true,data:{...data,rows:[remote]}}));
  const result=await load('test',{kind:'customer',id:'a'});
  assert.deepEqual(result.data.rows.map(row=>[row.id,row.debit]),[['remote-history',12025],['local-new',12025]]);
  assert.equal(result.data.rows[1].items[0].amount,12025);
  hasBase.mock.mockImplementation(()=>true);
  const afterReplacement=await load('test',{kind:'customer',id:'a'});
  assert.deepEqual(afterReplacement.data.rows.map(row=>row.id),['remote-history']);
});
test('cached party statement deduplicates an acknowledged payment and stays company scoped',async t=>{
  let cache={};
  t.mock.method(db,'getActiveCompanyId',()=> 'company-a');
  t.mock.method(db,'readPartyStatements',()=>cache);
  t.mock.method(db,'savePartyStatements',v=>{cache=v;});
  t.mock.method(db,'getAccountsQueue',()=>[{partyId:'a',clientId:'receipt',type:'customer_payment',amount:20,date:'2026-12-06'}]);
  const remote=structuredClone(data);
  remote.rows[1].id='account:receipt';
  const req={kind:'customer',id:'a'};
  let offline=false;
  t.mock.method(api,'partyLedger',async()=>offline?{success:false,status:503}:{success:true,data:remote});
  assert.equal((await load('test',req)).data.rows.length,2);
  offline=true;
  const copy=await load('test',req);
  assert.equal(copy.data.offline,true);
  assert.equal(copy.data.rows.length,2);
  assert.equal((await load('test',{kind:'customer',id:'b'})).success,false);
});
