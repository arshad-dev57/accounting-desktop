const { test } = require('node:test');
const assert = require('node:assert/strict');
const search = require('../src/renderer/party-search.js');

test('customer and supplier search handles names, codes, phone formats and mixed terms', () => {
  const fields = ['Ali Noor', 'Al-Huda Traders', 'SUP-007', 'A.Noor@example.pk', 'کراچی'];
  for (const phone of ['0300-1234567', '+92 (300) 123 4567', '00923001234567', '3001234567']) {
    for (const query of ['','alinoor','ALI   noor','noor ali','alhudatraders','SUP 007','anoor@EXAMPLE.pk',
      '0300 123 4567', '+92-3001234567', '0092 300 1234567', '۰۳۰۰۱۲۳۴۵۶۷', '١٢٣٤٥٦٧', '4567','ali 4567','کرا چی']) {
      assert.ok(search(query)(fields, [phone]), query + ' / ' + phone);
    }
    for (const query of ['ali 8888', '4567 123', 'sup009', 'unknown']) {
      assert.equal(search(query)(fields, [phone]), false, query);
    }
  }
});
