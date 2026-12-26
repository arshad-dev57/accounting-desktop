const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../src/pos-api.cjs');

test('catalog verifies all 5301 IDs and rejects incomplete downloads', async t => {
  let mode = 'normal';
  t.mock.method(global, 'fetch', async url => {
    const q = new URL(url).searchParams;
    assert.equal(q.get('sortBy'), 'id');
    assert.equal(q.get('sortOrder'), 'asc');
    assert.equal(q.get('includeInactiveIds'), 'true');
    const page = Number(q.get('page'));
    const size = Number(q.get('limit'));
    const start = (page - 1) * size;
    if (page === 2 && mode === 'failure') return Response.json({}, { status: 503 });
    const total = mode === 'changed' && page > 1 ? 5302 : 5301;
    const data = Array.from({ length: Math.min(size, 5301 - start) }, (_, i) => ({ id: String(start + i) }));
    if (page === 2 && mode === 'duplicate') data[0].id = '0';
    return Response.json({
      data, pagination: { page, total, hasNext: start + size < total },
      inactiveProducts: page === 1 ? [{ id: 'archived' }] : undefined,
    });
  });
  const res = await api.fetchAllProducts('test');
  assert.equal(res.data.length, 5301);
  assert.deepEqual(res.inactiveProducts, [{ id: 'archived' }]);
  for (mode of ['duplicate', 'failure', 'changed']) {
    const partial = await api.fetchAllProducts('test');
    assert.equal(partial.success, false);
    assert.equal(partial.data, undefined);
  }
});

test('explicit deactivations archive stale rows and preserve recent edits', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const db = require('../src/master-sqlite.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pos-catalog-'));
  t.after(async () => {
    await db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await db.open(root, { companyId: 'test' });
  const old = '2026-01-01T00:00:00Z';
  const recent = '2026-03-01T00:00:00Z';
  db.applyPage({ products: [
    { id: 'stale', name: 'Stale', syncStatus: 'FAILED', updatedAt: old },
    { id: 'edit', name: 'Local', syncStatus: 'PENDING', updatedAt: recent },
    { id: 'local', name: 'Local only', syncStatus: 'PENDING', updatedAt: old },
    { id: 'retired', name: 'Retired', updatedAt: old },
  ] });
  const inactiveProducts = ['stale', 'edit', 'retired'].map(id => ({ id, updatedAt: '2026-02-01T00:00:00Z' }));
  for (let i = 0; i < 2; i++) {
    db.applyPage({ inactiveProducts, products: [{ id: 'new', name: 'New' }] });
    assert.equal(db.counts().products, 3);
    assert.equal(db.pendingCounts().products, 2);
  }
});
