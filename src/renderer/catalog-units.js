'use strict';

function conversionEquation(base, unit, factor) {
  if (!base || !unit || base.toLowerCase() === unit.toLowerCase() || !Number.isFinite(factor) || factor <= 0) return '';
  const quantity = value => Number(value.toFixed(6)).toString();
  return factor < 1
    ? `1 ${base} = ${quantity(1 / factor)} ${unit}`
    : `1 ${unit} = ${quantity(factor)} ${base}`;
}

function catalogUnitEquations(products) {
  const equations = new Set();
  for (const product of products) {
    const base = String(product.stockUnitName || product.stockUnit || 'Pcs').trim();
    if (!base) continue;
    equations.add('1 ' + base);
    const add = (name, factor) => {
      const unit = String(name || '').trim();
      const equation = conversionEquation(base, unit, factor);
      if (equation) equations.add(equation);
    };
    const units = product.units || product.productUnits;
    if (Array.isArray(units)) {
      for (const row of units) {
        if (row?.isActive !== false) add(row?.unitName, Number(row?.conversionFactor));
      }
    }
    add(product.salesUnitName || product.salesUnit, Number(product.salesConversionFactor ?? product.conversionFactor ?? 1));
    add(product.purchaseUnitName || product.purchaseUnit, Number(product.purchaseConversionFactor));
  }
  return [...equations].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function bindCatalogUnits(view) {
  const search = view.querySelector('[data-unit-search]');
  const list = view.querySelector('[data-unit-list]');
  const status = view.querySelector('[data-unit-status]');
  let units = [];
  let request = 0;

  function render() {
    const query = search.value.trim().toLowerCase();
    const matching = units.filter(unit => unit.toLowerCase().includes(query));
    const rows = matching.map(unit => {
      const row = document.createElement('li');
      row.textContent = unit;
      return row;
    });
    list.replaceChildren(...rows);
    status.textContent = matching.length ? '' : 'No units found.';
  }

  async function load(sync = false) {
    const current = ++request;
    status.textContent = 'Loading units…';
    try {
      if (sync) await window.bisonDesktop.pos.syncMasterData({ push: false });
      const result = await window.bisonDesktop.catalog.listProducts();
      if (current !== request) return;
      if (!result?.success || !Array.isArray(result.data)) throw Error(result?.message || 'Could not load units.');
      units = catalogUnitEquations(result.data);
      render();
    } catch (error) {
      if (current === request) status.textContent = error.message;
    }
  }

  search.addEventListener('input', render);
  view.querySelector('[data-unit-refresh]').addEventListener('click', () => load(true));
  return { load };
}

function fillItemCategoryFilter(select, products) {
  const categories = new Map();
  for (const product of products) {
    const id = product.categoryId;
    const name = product.categoryName || product.category?.name;
    if (id && name) categories.set(id, name);
    const subId = product.subcategoryId || product.subCategoryId;
    const subName = product.subcategoryName || product.subCategoryName;
    if (subId && subName) categories.set(subId, subName);
  }
  const old = select.value;
  select.replaceChildren(new Option('All categories', ''), ...[...categories]
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([id, name]) => new Option(name, id)));
  if (categories.has(old)) select.value = old;
}

if (typeof module !== 'undefined') module.exports = { catalogUnitEquations, conversionEquation };
