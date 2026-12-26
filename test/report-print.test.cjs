const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const os = require('node:os');

async function print(size, response, printers = [{name:'printer-1', displayName:'Front desk'}]) {
  const calls = [];
  const electron = {
    app: { getPath: () => os.tmpdir() },
    dialog: { showMessageBox: async (_,options) => {
      assert.match(options.message,/A5/);
      return {response};
    }},
    BrowserWindow: class {
      static fromWebContents() { return {}; }
      webContents = {
        setWindowOpenHandler() {},
        getPrintersAsync: async () => printers,
        print(options, cb) { calls.push(options); cb(true); },
      };
      async loadFile() {}
      isDestroyed() { return false; }
      destroy() {}
    },
  };
  const mock = {exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/report-output.cjs'),'utf8'),{
    module:mock,require:key=>key==='electron'?electron:require(key),
  });
  const result=await mock.exports.outputReport({}, {html:'Invoice',pageSize:size,copies:2});
  return {calls,result};
}
test('A5 confirms the chosen printer and sends the physical paper dimensions',async()=>{
  const {calls,result}=await print('A5',1);
  assert.equal(result.ok,true);
  assert.equal(calls.length,1);
  assert.equal(calls[0].deviceName,'printer-1');
  assert.equal(calls[0].silent,true);
  assert.equal(calls[0].copies,2);
  assert.equal(calls[0].pageSize.width,148000);
  assert.equal(calls[0].pageSize.height,210000);
});
test('A5 cancellation cancels print, and missing printers open native A5 print dialog',async()=>{
  const cancelled = await print('A5',0);
  assert.equal(cancelled.result.ok,false);
  assert.equal(cancelled.calls.length,0);

  const noPrinters = await print('A5',1,[]);
  assert.equal(noPrinters.result.ok,true);
  assert.equal(noPrinters.calls.length,1);
  assert.equal(noPrinters.calls[0].silent,false);
  assert.equal(noPrinters.calls[0].pageSize.width,148000);
  assert.equal(noPrinters.calls[0].pageSize.height,210000);
});
test('A4 keeps the native dialog', async()=>{
  const {calls}=await print('A4');
  assert.equal(calls[0].pageSize,'A4');
  assert.equal(calls[0].silent,false);
});
