'use strict';

function chooseItemSupplier(suppliers, selectedId) {
  const dialog = document.createElement('dialog');
  dialog.className = 'item-supplier-picker';
  dialog.setAttribute('aria-label', 'Select supplier');
  dialog.innerHTML = `
    <header><h2>Select supplier</h2><button type="button" data-close aria-label="Close">✕</button></header>
    <div class="isp-search"><input type="search" aria-label="Search suppliers" placeholder="Search by name, phone or code">
    <button type="button" data-add>+ New supplier</button></div>
    <div class="isp-list"></div>
    <form hidden>
      <label>Supplier name<input name="name" required maxlength="160"></label>
      <label>Phone (optional)<input name="phone" type="tel"></label>
      <p role="status"></p>
      <footer><button type="button" data-back>Back to suppliers</button><button type="submit">Save and select</button></footer>
    </form>`;
  const search = dialog.querySelector('input[type=search]');
  const list = dialog.querySelector('.isp-list');
  const form = dialog.querySelector('form');
  const searchRow = dialog.querySelector('.isp-search');
  const rows = suppliers.filter(row => row.id || row._id).slice()
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  let selection;
  let saving = false;
  let loading = false;
  let visible = [];
  let rendered = 0;

  function choose(row) {
    selection = row;
    dialog.close();
  }

  function appendRows() {
    const fragment = document.createDocumentFragment();
    for (const supplier of visible.slice(rendered, rendered + 60)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'isp-row';
      const name = document.createElement('strong');
      name.textContent = supplier.name || supplier.companyName;
      const phone = document.createElement('small');
      phone.textContent = supplier.phone || supplier.code || '';
      row.append(name, phone);
      if (String(supplier.id || supplier._id) === String(selectedId)) {
        row.setAttribute('aria-current', 'true');
      }
      row.onclick = () => choose(supplier);
      fragment.append(row);
      rendered++;
    }
    list.append(fragment);
  }

  function filter() {
    const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const matches = window.partySearch?.(search.value);
    visible = rows.filter(row => matches
      ? matches([row.name, row.companyName, row.code, row.email], [row.phone, row.mobile])
      : terms.every(term => [row.name, row.companyName, row.phone, row.code, row.email]
          .some(value => String(value || '').toLowerCase().includes(term))));
    list.replaceChildren();
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'isp-row';
    clear.textContent = 'No supplier';
    clear.onclick = () => choose({});
    list.append(clear);
    rendered = 0;
    list.scrollTop = 0;
    appendRows();
    if (!visible.length) list.append(loading ? 'Loading suppliers…' : 'No matching suppliers.');
  }

  search.oninput = filter;
  list.onscroll = () => {
    if (list.scrollHeight - list.scrollTop - list.clientHeight < 160) appendRows();
  };
  dialog.querySelector('[data-close]').onclick = () => { if (!saving) dialog.close(); };
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.querySelector('[data-add]').onclick = () => {
    form.hidden = false;
    list.hidden = searchRow.hidden = true;
    form.elements.name.value = search.value.trim();
    form.elements.name.focus();
  };
  form.querySelector('[data-back]').onclick = () => {
    if (saving) return;
    form.hidden = true;
    list.hidden = searchRow.hidden = false;
    search.focus();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || !form.reportValidity()) return;
    const name = form.elements.name.value.trim();
    const status = form.querySelector('p');
    if (!name) { status.textContent = 'Enter a supplier name.'; return; }
    saving = true;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    status.textContent = 'Saving supplier…';
    try {
      const result = await window.bisonDesktop.catalog.saveSupplier({ name, phone: form.elements.phone.value.trim() });
      if (!result?.success || !result.data?.id) throw Error(result?.message || 'Could not save supplier.');
      choose(result.data);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      saving = submit.disabled = false;
    }
  };

  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(selection);
    }, { once: true });
    document.body.append(dialog);
    if (!rows.length) {
      loading = true;
      window.bisonDesktop.catalog.listSuppliers().then(result => {
        if (result?.success) {
          rows.push(...result.data.filter(row => row.id || row._id));
          rows.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        }
      }).catch(() => {}).finally(() => {
        loading = false;
        if (dialog.open) filter();
      });
    }
    filter();
    dialog.showModal();
    search.focus({ preventScroll: true });
  });
}
