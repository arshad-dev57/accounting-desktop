'use strict';
const db = require('./local-db.cjs');
const api = require('./pos-api.cjs');
const master = require('./master-sqlite.cjs');
const cents = value => Math.round((Number(value) || 0) * 100);

function historicalKey(row) {
  return JSON.stringify([
    String(row.type || '').trim().toUpperCase(),
    String(row.date || '').slice(0,10),
    String(row.reference || '').trim(),
    row.debit,
    row.credit,
  ]);
}

async function load(token, {kind, id, page, search='', from='', until=''}) {
  if (!['customer','supplier'].includes(kind) || !id) throw Error('Select a party');
  const company = db.getActiveCompanyId();
  if (page) {
    const res = await api.partyLedger(token,kind,id,'',{page,limit:20,search,from,until});
    if (company !== db.getActiveCompanyId()) throw Error('Company changed');
    if (res.success && (!res.data?.pagination || res.data.party?.id !== id)) throw Error('Paged ledger unavailable. Update the backend.');
    return res.success ? {...res,data:{...res.data,checked:new Date().toISOString()}} : res;
  }
  const key = kind + ':' + id;
  const cached = db.readPartyStatements()[key];
  const result = await api.partyLedger(token, kind, id, cached?.version || '');
  if (company !== db.getActiveCompanyId()) throw Error('Company changed');
  if (!result.success && (!cached || [401,403,404].includes(result.status))) return result;
  const data = result.success && !result.data?.unchanged ? result.data : cached;
  if (!data?.rows || data.party.id !== id) throw Error('Statement unavailable');
  if (result.success) {
    data.checked = new Date().toISOString();
    db.savePartyStatements({...db.readPartyStatements(), [key]:data});
  }
  const rows = [...data.rows];
  if (kind === 'customer' && master.isOpen() && !master.hasCustomerBase(id)) {
    const remoteCounts = new Map();
    for (const row of rows) {
      if (!row.type) continue;
      const key = historicalKey(row);
      remoteCounts.set(key,(remoteCounts.get(key) || 0)+1);
    }
    for (const row of master.listHistoricalLedger(id,'CUSTOMER')) {
      const historical = {
        ...row,
        label: row.label || row.type,
        debit: cents(row.debit),
        credit: cents(row.credit),
        items: (row.items || []).map(item => ({...item,amount:cents(item.amount),rate:cents(item.rate)})),
      };
      const key = historicalKey(historical);
      const remoteCount = remoteCounts.get(key) || 0;
      if (remoteCount) remoteCounts.set(key,remoteCount-1);
      else rows.push(historical);
    }
  }
  for (const p of db.getAccountsQueue()) {
    if (p.partyId !== id || p.type !== kind+'_payment' || p.syncStatus === 'synced') continue;
    const uid = 'account:'+(p.clientId || p.id);
    if (rows.some(r=>r.id===uid)) continue;
    const amount = Math.round(p.amount*100);
    rows.push({id:uid, date:p.transactionDate || p.date, label:'Payment · pending sync',
      reference:p.voucher || p.id, debit:kind==='supplier'?amount:0, credit:kind==='customer'?amount:0, pending:true});
  }
  rows.sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
  return {success:true,data:{...data,rows,offline:!result.success}};
}
async function refreshViewed(token) {
  const company = db.getActiveCompanyId();
  for (const statement of Object.values(db.readPartyStatements())) {
    if (db.getActiveCompanyId() !== company) break;
    const result = await load(token, {kind:statement.kind, id:statement.party.id});
    if (result.data?.offline) break;
  }
}
module.exports = {load,refreshViewed};
