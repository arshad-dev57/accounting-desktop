const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const api = require('../src/pos-api.cjs');
const sync = require('../src/master-sync.cjs');
const db = require('../src/master-sqlite.cjs');
const local = require('../src/local-db.cjs');

test('inactive items remain editable in Items and push a versioned reactivation', async t => {
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'item-status-'));
  t.after(async () => { await db.close(); fs.rmSync(dir, {recursive:true,force:true}); });
  await db.open(dir);
  const version = '2026-12-10T00:00:00.000Z';
  const item = {id:'tea',syncId:'tea-sync',name:'Tea',sku:'TEA-1',barcode:'12345',updatedAt:version};
  db.applyPage({products:[{...item,isActive:false,isDeleted:true}]});
  assert.deepEqual(db.missingVersions('products',[['tea',Date.parse(version),'tea-sync',false]]),['tea']);
  db.applyPage({products:[{...item,isActive:false,isDeleted:false}]});
  assert.equal(db.listProducts()[0].isActive,false);
  assert.equal(db.searchProducts({query:'Tea'}).length,0);
  assert.equal(db.findByScanCode('12345'),null);
  assert.equal(db.findInactiveSaleItem([{productId:'tea'}]),'Tea');
  db.saveProduct({...db.listProducts()[0],isActive:true});
  const pending = db.listPendingSync().products[0];
  assert.equal(pending.isActive,true);
  assert.equal(pending.reactivateFrom,version);
  db.saveProduct({...db.listProducts()[0],isActive:false});
  const deactivated = db.listPendingSync().products[0];
  assert.equal(deactivated.isActive,false);
  assert.equal(deactivated.isDeleted,false);
  assert.equal(deactivated.reactivateFrom,undefined);
});

test('version check skips unchanged rows and retries incomplete downloads', async t => {
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'sync-'));
  t.after(async () => { await db.close(); fs.rmSync(dir, {recursive:true,force:true}); });
  await db.open(dir);
  const updatedAt = '2026-12-01T00:00:00.000Z';
  const item = { id:'cloud', name:'Tea', updatedAt, syncStatus:'PENDING' };
  db.applyPage({products:[{...item,syncStatus:"SYNCED"}], nextCursor:'old'});
  assert.equal(db.listPendingSync().products.length,0);
  t.mock.method(api,'checkConnectivity',async()=>({online:true}));
  let fail = true;
  const requested = [];
  t.mock.method(api,'checkCatalog',async (_,body)=>{
    if (!body.ids) return {success:true,data:{nextCursor:'new',changes:{
      products:[['cloud',Date.parse(updatedAt)],['extra',Date.parse(updatedAt)]],
      categories:[],subcategories:[],suppliers:[],customers:[],
    }}};
    requested.push(body.ids);
    return {success:true,data:fail ? [] : [{...item,id:'extra',name:'Coffee'}]};
  });
  const pull = () => sync.refreshCatalog('token','',{push:false});
  assert.equal((await pull()).success,false);
  assert.equal(db.getCursor(),'old');
  fail=false;
  assert.equal((await pull()).changes.products,1);
  assert.equal((await pull()).changes.products,0);
  assert.deepEqual(requested,[['extra'],['extra']]);
  assert.equal(db.listPendingSync().products.length,0);
  db.saveProduct({name:'New',sku:'test',sellingPrice:30});
  const sent = db.listPendingSync();
  assert.equal(sent.products.length,1);
  db.markSynced({pushed:{products:sent.products}}, sent);
  assert.equal(db.listPendingSync().products.length,0);
});

test('hourly sync checks cloud changes after uploading pending rows', async () => {
  const source = fs.readFileSync(require.resolve('../src/renderer/sell.js'),'utf8');
  const calls=[];
  const ctx = vm.createContext({
    cloudSyncBusy:false,posSettings:{enableAutoSync:true},
    runPushToCloud:async()=>{calls.push('push');return true;},
    api:{pos:{syncMasterData:async opts=>{calls.push(opts.push);return {success:true,changes:{products:1}};}}},
    applySyncedCatalog:async()=>calls.push('apply'),appendCloudSyncLog:()=>{},
  });
  vm.runInContext(source.slice(source.indexOf('async function runAutoPushToCloud'),source.indexOf('function saveAutoSyncSettings')),ctx);
  await ctx.runAutoPushToCloud();
  assert.deepEqual(calls,['push',false,'apply']);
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

test('desktop retries stripped photos independently and uploads replacements once after id mapping', async t => {
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'photos-'));
  t.after(async () => { await db.close(); fs.rmSync(dir, {recursive:true,force:true}); });
  await db.open(dir);
  const first = 'data:image/png;base64,YWJj';
  const next = 'data:image/png;base64,ZGVm';
  const product = {name:'Tea', sku:'T1', sellingPrice:10};
  db.saveProduct({...product, image:first});
  const sent = db.listPendingSync();
  assert.equal(sent.products[0].mainImage, '');
  const syncId = sent.products[0].syncId;
  db.markSynced({pushed:{products:[{syncId,cloudId:'cloud'}]}},sent);
  const photos = [];
  let catalog = 0;
  t.mock.method(api,'pushMasterData',async (_, records)=>{
    catalog++;
    return {success:true,data:{pushed:{products:records.products}}};
  });
  const url = 'https://example.org/tea.jpg';
  t.mock.method(api,'uploadProductPhoto',async (_, id, bytes)=>{
    photos.push([id,bytes]);
    return photos.length === 1 ? {success:false,message:'Offline'} : {success:true,data:{url}};
  });
  const push = () => sync.pushPendingCatalog('token');
  assert.equal((await push()).code,'PHOTO_PUSH_FAILED');
  assert.equal(db.pendingCounts().products,1);
  assert.equal((await push()).summary.photos,1);
  assert.equal(catalog,0);
  db.applyPage({products:[{...product,id:'cloud',syncId,mainImage:url,syncStatus:'SYNCED'}]});
  assert.equal((await push()).pushed,false);
  db.saveProduct({...product,id:'cloud',mainImage:next,image:next});
  assert.equal((await push()).summary.photos,1);
  assert.equal((await push()).pushed,false);
  assert.equal(catalog,1);
  assert.deepEqual(photos,[['cloud','YWJj'],['cloud','YWJj'],['cloud','ZGVm']]);
});
