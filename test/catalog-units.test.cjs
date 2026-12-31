const test = require('node:test');
const assert = require('node:assert/strict');
const { catalogUnitEquations } = require('../src/renderer/catalog-units.js');

test('catalog units show distinct raw pack and piece equations', () => {
  const bag = { stockUnitName: 'Bag', units: [{ unitName: 'Pcs', conversionFactor: 1 / 11 }] };
  const pack = { stockUnitName: 'Pcs', salesUnitName: 'Pack', salesConversionFactor: 12 };
  assert.deepEqual(catalogUnitEquations([bag, pack, bag]), [
    '1 Bag', '1 Bag = 11 Pcs', '1 Pack = 12 Pcs', '1 Pcs',
  ]);
});
