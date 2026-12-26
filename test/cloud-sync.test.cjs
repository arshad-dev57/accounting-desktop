const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const api = require('../src/pos-api.cjs');
const sync = require('../src/master-sync.cjs');
const db = require('../src/master-sqlite.cjs');
const local = require('../src/local-db.cjs');

test('full refresh downloads the live catalog once, including cursor failure recovery', async t => {
  const stub = (obj, key, fn) => t.mock.method(obj, key, fn);
  const noop = () => {};
  stub(api, 'checkConnectivity', async () => ({online:true}));
  let fail = false;
  stub(api,'pullMasterData', async () => fail ? {success:false} : {success:true,data:{hasMore:false}});
  stub(db,'getCursor',()=> '');
  stub(db,'counts',()=>({products:0}));
  stub(db,'snapshotLocalPosOverlays',()=>({}));
  stub(db,'restoreLocalPosOverlays',noop);
  stub(db,'getCategoryTree',()=>[]);
  stub(db,'applyPage',noop);
  stub(local,'saveProducts',noop);
  const calls = ['fetchAllProducts','fetchAllCustomers','fetchAllSuppliers','fetchAllCategories']
    .map(name=>stub(api,name,async()=>({success:true,data:name==='fetchAllProducts'?[{id:'1',name:'Test'}]:[]})));
  for (let n=1;n<=2;n++) {
    fail = n===2;
    const result = await sync.refreshCatalog('token','',{push:false});
    assert.equal(result.success,true);
    for(const call of calls) assert.equal(call.mock.callCount(),n);
  }
});

test('manual, retry and scheduled push only upload returns, catalog and accounts', async () => {
  const source = fs.readFileSync(require.resolve('../src/renderer/sell.js'),'utf8');
  const calls = [];
  const noop = () => {};
  const pos = new Proxy({}, {get:(_,method)=>async args=>{
    calls.push(method);
    if(method==='syncMasterData') assert.equal(args.push,false);
    return {success:true,counts:{}};
  }});
  const ctx = vm.createContext({
    api:{pos},cloudSyncBusy:false,document:{getElementById:()=>null},
    window:{},localStorage:{setItem:noop},setCloudSyncMsg:noop,appendCloudSyncLog:noop,
    showToast:noop,refreshLocalSuppliers:noop,updateOfflineCount:noop,
    applySyncedCatalog:noop,refreshCompanyTaxContext:noop,
  });
  vm.runInContext(source.slice(source.indexOf('function startCloudButtonLoading'),source.indexOf('function fillAutoSyncSettingsForm')),ctx);
  for (const opts of [{},{quiet:true},{retryFailed:true}]) {
    assert.equal(await ctx.runPushToCloud(opts),true);
    assert.deepEqual(calls.splice(0),['syncOfflineReturns','pushMasterData','pushAccountsQueue']);
  }
  await ctx.runGetFromCloud();
  assert.deepEqual(calls,['syncMasterData','pullAccountsFromCloud']);
});

test('returns IPC skips the sales queue, leaves failed returns for retry and never downloads a catalog',async t=>{
  const source=fs.readFileSync(require.resolve('../src/main.cjs'),'utf8');
  const start=source.indexOf("ipcMain.handle('pos:syncOfflineReturns'");
  let handler,uploaded,removed;
  const queued=[{id:'r1',saleId:'original'},{id:'r2',saleId:'original'}];
  t.mock.method(global,'fetch',async (_,options)=>{
    uploaded=JSON.parse(options.body);
    return Response.json({success:true,data:[{id:'r1',status:'success'},{id:'r2',status:'failed'}]});
  });
  vm.runInNewContext(source.slice(start,source.indexOf("ipcMain.handle('pos:processReturn'",start)),{
    ipcMain:{handle:(_,fn)=>handler=fn},requireAuth:()=>({ok:true,session:{accessToken:'test'}}),
    posApi:api,resolveCompanyId:()=> 'company',applyApiCompanyContext:()=>{},
    filterRecordsForUser:(_,rows)=>rows, localDb:{
      getReturnsQueue:()=>queued,getShiftsQueue:()=>[],removeFromReturnsQueue:ids=>removed=ids,
    },
  });
  const result=await handler();
  assert.equal(result.success,false);
  assert.deepEqual(Object.keys(uploaded),['returns']);
  assert.deepEqual(uploaded.returns.map(row=>row.type),['RETURN','RETURN']);
  assert.deepEqual(Array.from(removed),['r1']);
});
