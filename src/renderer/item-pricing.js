'use strict';

const ItemPricing = (() => {
  const itemUnits = [
  'Pcs',
  'Unit',
  'Pair',
  'Dozen',
  'Gross',
  'Set',
  'Pack',
  'Packet',
  'Box',
  'Carton',
  'Case',
  'Bundle',
  'Bag',
  'Sack',
  'Pouch',
  'Strip',
  'Tablet',
  'Capsule',
  'Bottle',
  'Can',
  'Jar',
  'Tin',
  'Tube',
  'Tray',
  'Roll',
  'Sheet',
  'Ream',
  'Pallet',
  'Drum',
  'Barrel',
  'Container',
  'Kit',
  'Lot',
  'Bale',
  'Coil',
  'Pad',
  'Book',
  'mg',
  'g',
  'Kg',
  'Quintal',
  'Tonne',
  'lb',
  'oz',
  'Tola',
  'ml',
  'Litre',
  'Kilolitre',
  'US Gallon',
  'UK Gallon',
  'Cup',
  'Glass',
  'mm',
  'cm',
  'Meter',
  'km',
  'Inch',
  'Foot',
  'Yard',
  'Sq ft',
  'Sq meter',
  'Sq yard',
  'Cubic ft',
  'Cubic meter',
  'Plate',
  'Half Plate',
  'Portion',
  'Karhai',
  'Serving',
  'Slice',
  'Bowl',
  'Scoop',
  'Dish',
  'Minute',
  'Hour',
  'Day',
  'Week',
  'Month',
  'Year',
  'Service',
  'Job',
  'Session',
  'Trip',
];

  const scales = [
  {
    'pcs': 1.0,
    'piece': 1.0,
    'pieces': 1.0,
    'pair': 2.0,
    'dozen': 12.0,
    'gross': 144.0,
  },
  {
    'mg': .001,
    'g': 1.0,
    'gram': 1.0,
    'kg': 1000.0,
    'quintal': 100000.0,
    'tonne': 1000000.0,
    'lb': 453.59237,
    'oz': 28.349523125,
    'tola': 11.6638125,
  },
  {
    'ml': 1.0,
    'l': 1000.0,
    'ltr': 1000.0,
    'litre': 1000.0,
    'liter': 1000.0,
    'kilolitre': 1000000.0,
    'us gallon': 3785.411784,
    'uk gallon': 4546.09,
  },
  {
    'mm': 1.0,
    'cm': 10.0,
    'meter': 1000.0,
    'm': 1000.0,
    'km': 1000000.0,
    'inch': 25.4,
    'foot': 304.8,
    'yard': 914.4,
  },
  {'sq ft': .09290304, 'sq meter': 1.0, 'sq yard': .83612736},
  {'cubic ft': .028316846592, 'cubic meter': 1.0},
  {'minute': 1.0, 'hour': 60.0, 'day': 1440.0, 'week': 10080.0},
  {'plate': 1.0, 'half plate': .5},
];

  function ratio(stock,unit) {
    const a=stock.toLowerCase(), b=unit.toLowerCase();
    if (a===b) return 1;
    for (const scale of scales) if (scale[a] && scale[b]) return scale[b]/scale[a];
    return null;
  }
  function packaged(product) {
    const base = product.stockUnitName || product.stockUnit || 'Pcs';
    const unit = product.salesUnitName || product.salesUnit || product.unitName || base;
    const size = Number(product.salesConversionFactor);
    return /^(pcs?|pieces?)$/i.test(base) && unit.toLowerCase()!==base.toLowerCase() &&
      Number.isInteger(size) && size>1;
  }
  function piece(product) {
    const unit = product.stockUnitName || product.stockUnit || 'Pcs';
    const rows = product.units || product.productUnits;
    const pieceUnit = Array.isArray(rows) && rows.find(row=>row.isActive!==false &&
      row.unitName?.toLowerCase()===unit.toLowerCase() && Number(row.conversionFactor)===1);
    const price = pieceUnit?.allowSale && pieceUnit.sellingPrice!=null ? Number(pieceUnit.sellingPrice) :
      Math.round(Number(product.sellingPrice ?? product.price ?? 0)*100/product.salesConversionFactor)/100;
    return {...product,unitName:unit,salesUnitName:unit,salesUnit:unit,salesConversionFactor:1,
      conversionFactor:1,productUnitId:pieceUnit?.id || null,price,sellingPrice:price,
      loosePiece:true,wholesalePrice:0,minWholesaleQty:0,allowFractionalQty:false};
  }
  function price(product,qty) {
    return Number(product.wholesalePrice)>0 && Number(product.minWholesaleQty)>0 && qty>=Number(product.minWholesaleQty)
      ? Number(product.wholesalePrice) : Number(product.sellingPrice ?? product.price ?? 0);
  }
  function saleChoices(product) {
    if (!product) return [];
    const base = String(product.stockUnitName || product.stockUnit || 'Pcs').trim() || 'Pcs';
    const primaryUnit = String(product.salesUnitName || product.salesUnit || product.unitName || base).trim() || base;
    const primaryFactor = Number(product.salesConversionFactor ?? product.conversionFactor) > 0
      ? Number(product.salesConversionFactor ?? product.conversionFactor) : 1;
    const primaryRetail = Number(product.sellingPrice ?? product.price ?? 0);
    const retailPerBase = primaryFactor > 0 ? primaryRetail / primaryFactor : primaryRetail;
    const wholesalePerBase = Number(product.wholesalePrice) > 0 && primaryFactor > 0
      ? Number(product.wholesalePrice) / primaryFactor : 0;
    const minWholesaleBase = Number(product.minWholesaleQty) > 0
      ? Number(product.minWholesaleQty) * primaryFactor : 0;

    const choices = [];
    const seen = new Set();
    const addChoice = (opt) => {
      const key = String(opt.unitName || '').trim().toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      choices.push(opt);
    };

    addChoice({
      ...product,
      unitName: primaryUnit,
      salesUnitName: primaryUnit,
      salesUnit: primaryUnit,
      stockUnitName: base,
      salesConversionFactor: primaryFactor,
      conversionFactor: primaryFactor,
      sellingPrice: primaryRetail,
      price: primaryRetail,
    });

    const rows = product.units || product.productUnits;
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (!row || row.isActive === false || row.allowSale === false) continue;
        const uName = String(row.unitName || '').trim();
        if (!uName) continue;
        const factor = Number(row.conversionFactor) > 0 ? Number(row.conversionFactor) : 1;
        const unitRetail = row.sellingPrice != null && Number(row.sellingPrice) > 0
          ? Number(row.sellingPrice)
          : Math.round(retailPerBase * factor * 100) / 100;
        const unitWholesale = row.wholesalePrice != null && Number(row.wholesalePrice) > 0
          ? Number(row.wholesalePrice)
          : (wholesalePerBase > 0 ? Math.round(wholesalePerBase * factor * 100) / 100 : 0);
        const unitMinWholesale = row.minWholesaleQty != null && Number(row.minWholesaleQty) > 0
          ? Number(row.minWholesaleQty)
          : (unitWholesale > 0 && minWholesaleBase > 0 ? Math.round((minWholesaleBase / factor) * 1000) / 1000 : 0);
        addChoice({
          ...product,
          unitName: uName,
          salesUnitName: uName,
          salesUnit: uName,
          stockUnitName: base,
          salesConversionFactor: factor,
          conversionFactor: factor,
          productUnitId: row.id || null,
          sellingPrice: unitRetail,
          price: unitRetail,
          wholesalePrice: unitWholesale,
          minWholesaleQty: unitMinWholesale,
          loosePiece: factor === 1 && uName.toLowerCase() === base.toLowerCase(),
        });
      }
    }

    if (primaryUnit.toLowerCase() !== base.toLowerCase() && primaryFactor > 0 && !seen.has(base.toLowerCase())) {
      addChoice(
        packaged(product)
          ? piece(product)
          : {
              ...product,
              unitName: base,
              salesUnitName: base,
              salesUnit: base,
              stockUnitName: base,
              salesConversionFactor: 1,
              conversionFactor: 1,
              productUnitId: null,
              sellingPrice: Math.round(retailPerBase * 100) / 100,
              price: Math.round(retailPerBase * 100) / 100,
              wholesalePrice: 0,
              minWholesaleQty: 0,
              loosePiece: true,
            }
      );
    }

    return choices;
  }
  return {itemUnits,ratio,packaged,piece,price,saleChoices};
})();
if (typeof module !== 'undefined') module.exports = ItemPricing;
