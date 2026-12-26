const test=require('node:test');
const assert=require('node:assert/strict');
const pricing=require('../src/renderer/item-pricing.js');
const pack={stockUnitName:'Pcs',salesUnitName:'Pack',salesConversionFactor:12,sellingPrice:120,wholesalePrice:96,minWholesaleQty:3};
test('Pack wholesale starts at the threshold and loose pieces retain retail pricing',()=>{
  assert.equal(pricing.packaged(pack),true);
  assert.equal(pricing.price(pack,3),96);
  assert.equal(pricing.price(pack,2),120);
  const piece=pricing.piece(pack);
  assert.equal(pricing.price(piece,20),10);
  assert.equal(piece.conversionFactor,1);
  assert.equal(pricing.packaged(piece),false);
});
test('Explicit piece price and packaging ID override the derived price',()=>{
  const piece=pricing.piece({...pack,units:[{id:'one',unitName:'Pcs',conversionFactor:1,allowSale:true,sellingPrice:13}]});
  assert.equal(piece.sellingPrice,13);
  assert.equal(piece.productUnitId,'one');
});
test('Known ratios and custom pack sizes',()=>{
  assert.equal(pricing.ratio('Pcs','Dozen'),12);
  assert.equal(pricing.ratio('g','Kg'),1000);
  assert.equal(pricing.ratio('Pcs','Pack'),null);
  assert.equal(pricing.packaged({...pack,salesConversionFactor:2.5}),false);
});

test('saleChoices exposes box, pcs, fractional weight units, and unit-level wholesale prices',()=>{
  const choices=pricing.saleChoices({
    ...pack,
    salesUnitName:'Box',
    units:[{id:'u-carton',unitName:'Carton',conversionFactor:24,allowSale:true,sellingPrice:230,wholesalePrice:210,minWholesaleQty:2}],
  });
  assert.deepEqual(choices.map(c=>[c.unitName,c.conversionFactor,c.sellingPrice,c.wholesalePrice]),[
    ['Box',12,120,96],
    ['Carton',24,230,210],
    ['Pcs',1,10,0],
  ]);
  const weightChoices=pricing.saleChoices({stockUnitName:'g',salesUnitName:'Kg',salesConversionFactor:1000,sellingPrice:500,wholesalePrice:450,minWholesaleQty:5});
  assert.deepEqual(weightChoices.map(c=>[c.unitName,c.conversionFactor,c.sellingPrice]),[
    ['Kg',1000,500],
    ['g',1,0.5],
  ]);
});

test('Saved pricing and units survive SQLite reopen and are sent in catalog sync',async t=>{
  const fs=require('node:fs');
  const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'item-prices-'));
  const db=require('../src/master-sqlite.cjs');
  t.after(async()=>{await db.close();fs.rmSync(dir,{recursive:true,force:true});});
  await db.open(dir);
  assert.equal(db.saveProduct({...pack,name:'Tea',sku:'Tea-1'}).success,true);
  await db.close();
  await db.open(dir);
  for (const row of [db.listProducts()[0],db.listPendingSync().products[0]]) {
    for (const [key,value] of Object.entries(pack)) assert.equal(row[key],value,key);
  }
});
