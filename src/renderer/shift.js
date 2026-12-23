const api = window.bisonDesktop;

const userEl = document.getElementById('user');
const listEl = document.getElementById('terminals');
const cashEl = document.getElementById('cash');
const errorEl = document.getElementById('error');
const openBtn = document.getElementById('open');
const logoutBtn = document.getElementById('logout');
const resumeBox = document.getElementById('resume-box');
const resumeBtn = document.getElementById('resume');
const terminalBox = document.getElementById('terminal-box');

let terminals = [];
let selectedId = '';
let suspended = null;
let sessionUser = null;

function showError(message) {
  errorEl.textContent = message || 'Something went wrong';
  errorEl.classList.remove('hidden');
}

function hideError() {
  errorEl.classList.add('hidden');
}

function parseOpeningCash(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, message: 'Opening cash is required. Enter the cash in the drawer before starting.' };
  const amount = Number(text);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, message: 'Opening cash must be greater than zero.' };
  }
  return { ok: true, amount };
}

function renderTerminals() {
  if (!terminals.length) {
    const assignedOnly = !!(sessionUser?.assignedTerminalId);
    listEl.innerHTML = assignedOnly
      ? '<p class="sub">Your assigned terminal is not available. Ask an admin to assign a terminal in POS → Management → Users, then sign in again.</p>'
      : '<p class="sub">No terminals yet. Ask an admin to create one in POS → Management → Terminals (warehouse is optional).</p>';
    openBtn.disabled = true;
    return;
  }
  openBtn.disabled = false;

  // Assigned or single terminal — auto-selected
  const locked = terminals.length === 1 || !!sessionUser?.assignedTerminalId;
  listEl.innerHTML = terminals
    .map(
      (t) => `
      <button class="term ${t.id === selectedId ? 'active' : ''}" data-id="${t.id}" type="button" ${locked ? 'disabled' : ''}>
        <b>${t.name || t.code || 'Terminal'}</b>
        <span>${t.code || ''} ${t.location?.name ? '· ' + t.location.name : '· All inventory'}</span>
      </button>`
    )
    .join('');

  if (!locked) {
    listEl.querySelectorAll('.term').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedId = btn.getAttribute('data-id');
        renderTerminals();
      });
    });
  }
}

async function boot() {
  const session = await api.auth.getSession();
  sessionUser = session?.user || {};
  const user = sessionUser;
  userEl.textContent = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email || '';

  // Show logged-in company name/logo (not generic Bisonstechs)
  try {
    let companyName =
      user.company?.name ||
      user.organizationName ||
      user.businessDetails?.companyName ||
      '';
    let logo = user.company?.logo || user.businessDetails?.logo || '';
    try {
      const prof = await api.pos.getProfile();
      if (prof?.success && prof.data) {
        companyName =
          prof.data.companyName ||
          prof.data.company?.name ||
          prof.data.organizationName ||
          companyName;
        logo = prof.data.logo || prof.data.company?.logo || prof.data.businessDetails?.logo || logo;
      }
    } catch (_) { /* ignore */ }

    const titleEl = document.getElementById('company-title');
    if (titleEl && companyName) titleEl.textContent = companyName;
    const logoEl = document.getElementById('company-logo');
    if (logoEl && logo) {
      logoEl.src = logo;
      logoEl.alt = companyName || 'Company';
    }
    if (companyName) document.title = `${companyName} · Open Shift`;
  } catch (_) { /* ignore */ }

  const syncEl = document.getElementById('sync-status');
  // Show local catalog status immediately — no live sync on startup (use manual Sync button)
  try {
    const statusRes = await api.pos.getMasterSyncStatus();
    if (syncEl) {
      const c = statusRes?.data || {};
      const total = (c.products || 0);
      if (total > 0) {
        syncEl.textContent = `Catalog ready · ${total} products`;
      } else {
        syncEl.textContent = 'Catalog empty — use Sync to load from cloud';
      }
    }
  } catch (err) {
    if (syncEl) syncEl.textContent = 'Local catalog status unavailable';
  }

  const isAdmin = !!(session?.isAdmin || ['admin', 'owner', 'superadmin', 'company_admin'].includes(String(user.role || '').toLowerCase()));
  const adminBtn = document.getElementById('admin');
  if (adminBtn) {
    if (isAdmin) {
      adminBtn.classList.remove('hidden');
      adminBtn.addEventListener('click', () => api.pos.enterManagement());
    } else {
      adminBtn.classList.add('hidden');
    }
  }

  const current = await api.pos.getCurrentShift();
  const shift = current?.data;
  if (shift?.status === 'Open') {
    await api.pos.enterSell();
    return;
  }
  if (shift?.status === 'Suspended') {
    suspended = shift;
    resumeBox.classList.remove('hidden');
    if (terminalBox) terminalBox.classList.add('hidden');
    return;
  }

  const res = await api.pos.listTerminals();
  if (!res?.success) {
    showError(res?.message || 'Could not load terminals');
    return;
  }
  terminals = Array.isArray(res.data) ? res.data : [];
  selectedId = terminals[0]?.id || '';

  // Hint for scoped cashiers
  if (!isAdmin && (terminals.length === 1 || sessionUser?.assignedTerminalId)) {
    const t = terminals[0];
    const scopeLabel = t.location?.name || 'all inventory';
    if (terminalBox) {
      const hint = document.createElement('p');
      hint.className = 'sub';
      hint.style.marginBottom = '8px';
      hint.textContent = sessionUser?.assignedTerminalId
        ? `Your terminal · ${t.name || t.code || 'Terminal'}${t.location?.name ? ` · ${t.location.name}` : ' · all inventory'}`
        : `${t.name || t.code || 'Terminal'} · ${scopeLabel}`;
      terminalBox.insertBefore(hint, listEl);
    }
  }

  renderTerminals();
  if (cashEl) cashEl.focus();
}



openBtn.addEventListener('click', async () => {
  hideError();
  if (!selectedId) {
    showError('Select a terminal');
    return;
  }
  const cashCheck = parseOpeningCash(cashEl.value);
  if (!cashCheck.ok) {
    showError(cashCheck.message);
    cashEl.focus();
    return;
  }
  openBtn.disabled = true;
  try {
    const res = await api.pos.openShift({
      terminalId: selectedId,
      openingCash: cashCheck.amount,
    });
    if (!res?.success) {
      showError(res?.message || 'Could not open shift');
      return;
    }
    await api.pos.enterSell();
  } catch (err) {
    showError(err.message);
  } finally {
    openBtn.disabled = false;
  }
});

resumeBtn.addEventListener('click', async () => {
  if (!suspended?.id) return;
  resumeBtn.disabled = true;
  try {
    const res = await api.pos.resumeShift(suspended.id);
    if (!res?.success) {
      showError(res?.message || 'Could not resume shift');
      return;
    }
    await api.pos.enterSell();
  } catch (err) {
    showError(err.message);
  } finally {
    resumeBtn.disabled = false;
    if (terminalBox) terminalBox.classList.remove('hidden');
  }
});

logoutBtn.addEventListener('click', () => {
  if (typeof window.btConfirmSignOut === 'function') {
    void window.btConfirmSignOut();
    return;
  }
  api.auth.logout();
});

boot().catch((err) => showError(err.message));
