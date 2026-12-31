const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/master-sqlite.cjs');

test('credit reconciles per invoice without replacing receipts or opening balances', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'credit-'));
  t.after(async () => { await db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  await db.open(root, { companyId: 'test' });
  db.applyPage({ customers: [{ id:'a',name:'A',outstandingBalance:50 },{id:'b',name:'B'}] });
  const balance = id => db.getCustomerBalances(id).accountBalance;
  const row = { customerId:'a',reference:'INV1',charge:180,refunded:0 };
  db.addCustomerLedgerEntries([{ ...row, kind:'ACCOUNT',type:'CHARGE',amount:180 }]);
  db.reconcilePosCredit([row]);
  assert.equal(balance('a'),230);
  db.addCustomerLedgerEntries([{customerId:'a',kind:'ACCOUNT',type:'PAYMENT',amount:-40}]);
  const mobile = { ...row, reference:'INV2', charge:190 };
  for (let i=0;i<2;i++) db.reconcilePosCredit([row, mobile]);
  assert.equal(db.getAllCustomerBalances().a.accountBalance,380);
  db.reconcilePosCredit([row,{...mobile,customerId:'b',charge:100,refunded:25}]);
  assert.equal(balance('a'),190);
  assert.equal(balance('b'),75);
  db.reconcilePosCredit([]);
  assert.equal(balance('a'),10);
  assert.equal(balance('b'),0);
  // A cloud base supersedes the old 50 opening, but not the -40 POS receipt.
  db.saveCustomerBases({a:2000,b:-100});
  assert.equal(balance('a'),1960);
  assert.equal(db.getAllCustomerBalances().a.accountBalance,1960);
  assert.equal(balance('b'),-100);
  db.saveCustomerBases({a:0});
  assert.equal(balance('a'),-40);
  assert.equal(db.getAllCustomerBalances().a.accountBalance,-40);
});
