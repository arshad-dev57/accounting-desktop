/* global window, document */
/* Customer price list: select items, print, Excel, WhatsApp. */

'use strict';

(function (global) {
  const PAGE_SIZE = 50;
  const state = {
    catalog: [],
    catalogById: new Map(),
    included: new Set(),
    storageKey: '',
    loadVersion: 0,
    categories: [],
    selected: new Set(),
    page: 1,
    pickerPage: 1,
    search: '',
    categoryId: 'all',
  };

  function listedProducts() {
    return [...state.included].reverse().map(id => state.catalogById.get(id)).filter(Boolean);
  }

  function changeMembership(id, include) {
    const next = new Set(state.included);
    if (include) next.add(id);
    else next.delete(id);
    try {
      global.localStorage.setItem(state.storageKey, JSON.stringify([...next]));
    } catch (error) {
      toast('Could not save the price list: ' + error.message, 'error');
      return;
    }
    state.included = next;
    if (include) {
      state.search = '';
      state.categoryId = 'all';
      state.page = 1;
      document.getElementById('price-list-search').value = '';
      document.getElementById('price-list-category').value = 'all';
    } else {
      state.selected.delete(id);
    }
    render();
  }

  function productMatches(product, query) {
    return global.matchesSmartSearch([
      product.name, product.sku, product.barcode, product.productCode,
      product.categoryName, product.subcategoryName,
    ], query);
  }

  function drawPicker(dialog) {
    const query = dialog.querySelector('input').value.trim();
    const results = query ? state.catalog.filter(product => productMatches(product, query)) : state.catalog;
    const pages = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
    state.pickerPage = Math.min(pages, Math.max(1, state.pickerPage));
    const start = (state.pickerPage - 1) * PAGE_SIZE;
    const list = dialog.querySelector('.price-picker-results');
    list.innerHTML = results.slice(start, start + PAGE_SIZE).map(product => {
      const added = state.included.has(String(product.id));
      return `
      <div class="price-picker-row">
        <div><strong>${esc(product.name)}</strong><small>${esc([product.sku, categoryOf(product)].filter(Boolean).join(' · '))}</small></div>
        <span>${esc(pkr(product.sellingPrice ?? product.price))}</span>
        <button type="button" class="btn-nav-action ghost" data-add-price="${esc(product.id)}"
          aria-label="${added ? 'Already added: ' : 'Add '}${esc(product.name)}"${added ? ' disabled' : ''}>${added ? 'Added' : 'Add'}</button>
      </div>`;
    }).join('') || '<div class="sales-empty">No matching items.</div>';
    const range = results.length ? `${start + 1}–${Math.min(start + PAGE_SIZE, results.length)}` : '0';
    dialog.querySelector('.price-picker-count').textContent = `${range} of ${results.length} items` +
      (query ? ` · ${state.catalog.length} in catalog` : '');
    dialog.querySelector('.price-picker-page').textContent = `Page ${state.pickerPage} / ${pages}`;
    dialog.querySelector('[data-picker-page="prev"]').disabled = state.pickerPage === 1;
    dialog.querySelector('[data-picker-page="next"]').disabled = state.pickerPage === pages;
  }

  function toast(message, type) {
    if (typeof global.showToast === 'function') global.showToast(message, type);
    else console.log('[POS Price List]', message);
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function money(n) {
    const v = Number(n);
    return Number.isFinite(v) ? v : 0;
  }

  function pkr(n) {
    return 'PKR ' + money(n).toFixed(2);
  }

  function categoryOf(p) {
    return p.subcategoryName || p.categoryName || p.category || 'Uncategorized';
  }

  function unitOf(p) {
    return p.salesUnitName || p.salesUnit || p.stockUnitName || p.stockUnit || 'Pcs';
  }

  function categoryKey(p) {
    return String(p.categoryId || p.category || '').trim();
  }

  function subcategoryKey(p) {
    return String(p.subcategoryId || p.subCategory || p.subCategoryId || '').trim();
  }

  function isUncategorized(p) {
    return !categoryKey(p) && !subcategoryKey(p) && !String(p.categoryName || '').trim() && !String(p.subcategoryName || '').trim();
  }

  function derivedCategories() {
    const map = new Map();
    listedProducts().forEach((p) => {
      const id = categoryKey(p);
      const name = String(p.categoryName || '').trim();
      if (!id && !name) return;
      const key = id || ('name:' + name);
      if (!map.has(key)) map.set(key, { id: key, name: name || 'Category', subCategories: [] });
      const sid = subcategoryKey(p);
      const sname = String(p.subcategoryName || '').trim();
      if (!sid && !sname) return;
      const parent = map.get(key);
      const subId = sid || ('sub:' + sname);
      if (!parent.subCategories.some((s) => String(s.id) === String(subId))) {
        parent.subCategories.push({ id: subId, name: sname || 'Subcategory' });
      }
    });
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function categoriesForUi() {
    return state.categories.length ? state.categories : derivedCategories();
  }

  function categoryIdsForFilter(categoryId) {
    const ids = new Set([String(categoryId)]);
    const names = new Set();
    categoriesForUi().forEach((cat) => {
      const matchParent = String(cat.id) === String(categoryId) || ('name:' + cat.name) === String(categoryId);
      if (matchParent) {
        if (cat.name) names.add(String(cat.name).toLowerCase());
        (cat.subCategories || cat.children || []).forEach((sub) => {
          if (sub?.id) ids.add(String(sub.id));
          if (sub?.name) names.add(String(sub.name).toLowerCase());
        });
      }
      (cat.subCategories || cat.children || []).forEach((sub) => {
        if (String(sub?.id) === String(categoryId) || ('sub:' + sub?.name) === String(categoryId)) {
          ids.add(String(sub.id));
          if (sub.name) names.add(String(sub.name).toLowerCase());
        }
      });
    });
    return { ids, names };
  }

  function filtered() {
    const q = state.search.trim().toLowerCase();
    const wanted = (state.categoryId !== 'all' && state.categoryId !== 'uncategorized')
      ? categoryIdsForFilter(state.categoryId)
      : null;
    return listedProducts().filter((p) => {
      if (state.categoryId === 'uncategorized' && !isUncategorized(p)) return false;
      if (wanted) {
        const ids = [categoryKey(p), subcategoryKey(p)].filter(Boolean);
        const names = [p.categoryName, p.subcategoryName]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean);
        const idHit = ids.some((id) => wanted.ids.has(id));
        const nameHit = names.some((name) => wanted.names.has(name));
        if (!idHit && !nameHit) return false;
      }
      if (!q) return true;
      return productMatches(p, q);
    });
  }

  function selectedRows() {
    const ids = state.selected;
    const rows = listedProducts();
    return ids.size ? rows.filter((p) => ids.has(String(p.id))) : rows;
  }

  function requireSelection() {
    const rows = selectedRows();
    if (!rows.length) {
      toast('Add items to the price list first', 'error');
      return null;
    }
    return rows;
  }

  function csvCell(value) {
    const s = value == null ? '' : String(value);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function downloadBlob(filename, mime, content) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  }

  function excelXml(rows) {
    const headers = ['Item', 'SKU', 'Barcode', 'Category', 'Unit', 'Selling price'];
    const body = rows.map((p) => [
      p.name || '',
      p.sku || '',
      p.barcode || '',
      categoryOf(p),
      unitOf(p),
      money(p.sellingPrice ?? p.price).toFixed(2),
    ]);
    const xmlRows = [headers, ...body].map((row) => (
      '<Row>' + row.map((cell, i) => {
        const type = i === 5 && row !== headers ? 'Number' : 'String';
        const val = String(cell).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return '<Cell><Data ss:Type="' + type + '">' + val + '</Data></Cell>';
      }).join('') + '</Row>'
    )).join('');
    return '<?xml version="1.0"?>\n<?mso-application progid="Excel.Sheet"?>\n'
      + '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">'
      + '<Worksheet ss:Name="Price List"><Table>' + xmlRows + '</Table></Worksheet></Workbook>';
  }

  function exportExcel(rows) {
    const list = rows || requireSelection();
    if (!list) return false;
    downloadBlob(
      'price-list-' + new Date().toISOString().slice(0, 10) + '.xls',
      'application/vnd.ms-excel',
      excelXml(list)
    );
    toast('Excel exported · ' + list.length + ' item(s)', 'success');
    return true;
  }

  function printHtml(rows) {
    const company = global.PosWhatsApp?.companyName?.() || 'Bisonstechs POS';
    const grouped = {};
    rows.forEach((p) => {
      const cat = categoryOf(p);
      if (!grouped[cat]) grouped[cat] = [];
      grouped[cat].push(p);
    });
    const sections = Object.keys(grouped).sort((a, b) => a.localeCompare(b)).map((cat) => {
      const items = grouped[cat].map((p, i) => (
        '<tr><td>' + (i + 1) + '</td><td>' + esc(p.name) + '</td><td>' + esc(p.sku || '—')
        + '</td><td>' + esc(unitOf(p)) + '</td><td class="num">' + esc(pkr(p.sellingPrice ?? p.price)) + '</td></tr>'
      )).join('');
      return '<h3>' + esc(cat) + '</h3><table><thead><tr><th>#</th><th>Item</th><th>SKU</th><th>Unit</th><th>Selling price</th></tr></thead><tbody>'
        + items + '</tbody></table>';
    }).join('');
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Price List</title><style>'
      + '@page{size:A4 portrait;margin:12mm;} body{font-family:Arial,sans-serif;color:#0f172a;}'
      + 'h1{margin:0 0 4px;font-size:20px;} .muted{color:#64748b;font-size:12px;margin-bottom:14px;}'
      + 'h3{margin:16px 0 6px;font-size:14px;} table{width:100%;border-collapse:collapse;margin-bottom:8px;}'
      + 'th,td{border:1px solid #cbd5e1;padding:6px 8px;font-size:12px;text-align:left;} th{background:#f1f5f9;}'
      + '.num{text-align:right;}</style></head><body>'
      + '<h1>' + esc(company) + '</h1><div class="muted">Price list · ' + rows.length + ' item(s) · '
      + esc(new Date().toLocaleString()) + '</div>' + sections + '</body></html>';
  }

  async function printList() {
    const rows = requireSelection();
    if (!rows) return;
    const html = printHtml(rows);
    if (typeof global.printA4Html === 'function') {
      await global.printA4Html(html, 'Price List');
      return;
    }
    if (global.bisonDesktop?.print?.a4Html) {
      await global.bisonDesktop.print.a4Html(html);
      return;
    }
    toast('Print is unavailable', 'error');
  }

  function whatsappMessage(rows) {
    const company = global.PosWhatsApp?.companyName?.() || 'Bisonstechs POS';
    const lines = rows.map((p) => (p.name || 'Item') + ' · ' + categoryOf(p) + ' · ' + pkr(p.sellingPrice ?? p.price));
    let message = company + ' Price List\n' + lines.join('\n');
    let note = 'WhatsApp chat will open with this price list.';
    if (message.length > 3500) {
      message = company + ' Price List\n' + rows.length + ' item(s).\nExcel file downloaded — attach it in WhatsApp.';
      note = 'List is long, so Excel will download and WhatsApp will open with a short message.';
    }
    return { message, note };
  }

  function sendWhatsApp() {
    const rows = requireSelection();
    if (!rows) return;
    const built = whatsappMessage(rows);
    global.PosWhatsApp?.openShare?.({
      title: 'Send price list on WhatsApp',
      message: built.message,
      note: built.note + ' Excel file will download so you can attach it.',
      download: () => exportExcel(rows),
    });
  }

  function renderCategoryFilter() {
    const sel = document.getElementById('price-list-category');
    if (!sel) return;
    const current = state.categoryId;
    const options = [
      '<option value="all">All categories</option>',
      '<option value="uncategorized">Uncategorized</option>',
    ];
    categoriesForUi().forEach((c) => {
      options.push('<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>');
      (c.subCategories || c.children || []).forEach((sub) => {
        options.push('<option value="' + esc(sub.id) + '">&nbsp;&nbsp;' + esc(c.name) + ' / ' + esc(sub.name) + '</option>');
      });
    });
    sel.innerHTML = options.join('');
    sel.value = current;
  }

  function render() {
    const wrap = document.getElementById('price-list-table');
    const pager = document.getElementById('price-list-pagination');
    const countEl = document.getElementById('price-list-count');
    const selectedEl = document.getElementById('price-list-selected');
    if (!wrap) return;
    const rows = filtered();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE) || 1);
    if (state.page > pages) state.page = pages;
    if (state.page < 1) state.page = 1;
    const start = (state.page - 1) * PAGE_SIZE;
    const pageRows = rows.slice(start, start + PAGE_SIZE);
    const allFilteredSelected = rows.length > 0 && rows.every((p) => state.selected.has(String(p.id)));
    const total = listedProducts().length;
    if (countEl) countEl.textContent = String(total);
    if (selectedEl) selectedEl.textContent = String(state.selected.size);

    wrap.innerHTML = pageRows.length
      ? '<table class="returns-table price-list-table"><thead><tr>'
        + '<th style="width:36px;"><input type="checkbox" id="price-list-select-page"' + (pageRows.every((p) => state.selected.has(String(p.id))) ? ' checked' : '') + ' /></th>'
        + '<th>Item</th><th>SKU</th><th>Category</th><th>Unit</th><th class="num">Selling price</th><th aria-label="Actions"></th>'
        + '</tr></thead><tbody>'
        + pageRows.map((p) => {
          const id = String(p.id);
          return '<tr data-price-id="' + esc(id) + '">'
            + '<td><input type="checkbox" class="price-list-check" data-id="' + esc(id) + '"' + (state.selected.has(id) ? ' checked' : '') + ' /></td>'
            + '<td><b>' + esc(p.name) + '</b></td>'
            + '<td>' + esc(p.sku || '—') + '</td>'
            + '<td>' + esc(categoryOf(p)) + '</td>'
            + '<td>' + esc(unitOf(p)) + '</td>'
            + '<td class="num"><b>' + esc(pkr(p.sellingPrice ?? p.price)) + '</b></td>'
            + '<td><button type="button" class="party-text-button" data-remove-price="' + esc(id) + '">Remove</button></td>'
            + '</tr>';
        }).join('')
        + '</tbody></table>'
      : '<div class="sales-empty">' + (total ? 'No items match these filters.' : 'Add items to build your price list.') + '</div>';

    const selectAll = document.getElementById('price-list-select-all');
    if (selectAll) selectAll.checked = allFilteredSelected;

    wrap.querySelectorAll('.price-list-check').forEach((box) => {
      box.addEventListener('change', () => {
        const id = box.getAttribute('data-id');
        if (box.checked) state.selected.add(id);
        else state.selected.delete(id);
        render();
      });
    });
    document.getElementById('price-list-select-page')?.addEventListener('change', (e) => {
      pageRows.forEach((p) => {
        const id = String(p.id);
        if (e.target.checked) state.selected.add(id);
        else state.selected.delete(id);
      });
      render();
    });

    if (pager) {
      const from = rows.length ? start + 1 : 0;
      const to = Math.min(start + PAGE_SIZE, rows.length);
      pager.innerHTML = '<span>Showing ' + from + ' to ' + to + ' of ' + rows.length + ' items</span>'
        + '<div class="sales-pager-btns">'
        + '<button type="button" data-price-page="prev"' + (state.page <= 1 ? ' disabled' : '') + '>Previous</button>'
        + '<span class="sales-page-label">Page ' + state.page + ' / ' + pages + '</span>'
        + '<button type="button" data-price-page="next"' + (state.page >= pages ? ' disabled' : '') + '>Next</button>'
        + '</div>';
      pager.querySelectorAll('[data-price-page]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.getAttribute('data-price-page') === 'prev') state.page = Math.max(1, state.page - 1);
          else state.page += 1;
          render();
        });
      });
    }
    global.PosWhatsApp?.applyVisibility?.();
  }

  async function load() {
    const version = ++state.loadVersion;
    const addButton = document.getElementById('btn-price-list-add');
    const wrap = document.getElementById('price-list-table');
    if (addButton) addButton.disabled = true;
    state.catalog = [];
    state.catalogById.clear();
    if (wrap) wrap.textContent = 'Loading items…';
    try {
      const api = global.bisonDesktop;
      const session = await api.auth.getSession();
      if (version !== state.loadVersion) return;
      if (!session?.activeCompanyId) throw Error('Select a company to open its price list.');
      const storageKey = 'pos.priceList.v1:' + session.activeCompanyId;
      const [prodRes, catRes] = await Promise.all([
        api.catalog.listProducts(),
        api.catalog.list(),
      ]);
      if (version !== state.loadVersion) return;
      if (!prodRes?.success || !Array.isArray(prodRes.data)) throw Error(prodRes?.message || 'Could not load items.');
      const saved = JSON.parse(global.localStorage.getItem(storageKey) || '[]');
      if (state.storageKey !== storageKey) state.selected.clear();
      state.storageKey = storageKey;
      state.included = new Set(Array.isArray(saved) ? saved.map(String) : []);
      state.catalog = prodRes.data.filter(p => p.id && p.isActive !== false && !global.isIngredientItem?.(p));
      state.catalogById = new Map(state.catalog.map(p => [String(p.id),p]));
      const listedIds = new Set(listedProducts().map(p => String(p.id)));
      state.selected = new Set([...state.selected].filter(id => listedIds.has(id)));
      state.categories = Array.isArray(catRes?.data) ? catRes.data : [];
      renderCategoryFilter();
      render();
      if (addButton) addButton.disabled = false;
    } catch (err) {
      if (version !== state.loadVersion) return;
      if (wrap) wrap.innerHTML = '<div class="sales-empty">' + esc(err.message || 'Could not load price list') + '</div>';
    }
  }

  function bind() {
    const picker = document.getElementById('price-list-picker');
    document.getElementById('btn-price-list-add')?.addEventListener('click', () => {
      const input = picker.querySelector('input');
      input.value = '';
      state.pickerPage = 1;
      drawPicker(picker);
      picker.showModal();
      picker.querySelector('.price-picker-results').scrollTop = 0;
      input.focus();
    });
    picker?.querySelector('input').addEventListener('input', () => {
      state.pickerPage = 1;
      drawPicker(picker);
      picker.querySelector('.price-picker-results').scrollTop = 0;
    });
    picker?.querySelectorAll('[data-picker-page]').forEach(button => button.addEventListener('click', () => {
      state.pickerPage += button.dataset.pickerPage === 'prev' ? -1 : 1;
      drawPicker(picker);
      picker.querySelector('.price-picker-results').scrollTop = 0;
    }));
    picker?.querySelector('.price-picker-results').addEventListener('click', event => {
      const button = event.target.closest('[data-add-price]');
      if (!button || button.disabled) return;
      changeMembership(button.dataset.addPrice, true);
      drawPicker(picker);
      picker.querySelector('input').focus();
    });
    document.getElementById('price-list-table')?.addEventListener('click', event => {
      const button = event.target.closest('[data-remove-price]');
      if (button) changeMembership(button.dataset.removePrice, false);
    });
    document.getElementById('price-list-search')?.addEventListener('input', (e) => {
      state.search = e.target.value || '';
      state.page = 1;
      render();
    });
    document.getElementById('price-list-category')?.addEventListener('change', (e) => {
      state.categoryId = e.target.value || 'all';
      state.page = 1;
      render();
    });
    document.getElementById('price-list-select-all')?.addEventListener('change', (e) => {
      filtered().forEach((p) => {
        const id = String(p.id);
        if (e.target.checked) state.selected.add(id);
        else state.selected.delete(id);
      });
      render();
    });
    document.getElementById('btn-price-list-print')?.addEventListener('click', () => { void printList(); });
    document.getElementById('btn-price-list-excel')?.addEventListener('click', () => { exportExcel(); });
    document.getElementById('btn-price-list-whatsapp')?.addEventListener('click', sendWhatsApp);
    document.getElementById('btn-price-list-clear')?.addEventListener('click', () => {
      state.selected.clear();
      render();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();

  global.PosPriceList = { load, render };
})(window);
