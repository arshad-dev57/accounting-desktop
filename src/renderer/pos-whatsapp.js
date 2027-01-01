/* global window, document, localStorage */
/* POS WhatsApp share: Settings toggle + send modal for price list and sales. */

'use strict';

(function (global) {
  function toast(message, type) {
    if (typeof global.showToast === 'function') global.showToast(message, type);
    else console.log('[POS WhatsApp]', message);
  }

  function readSettings() {
    try {
      return JSON.parse(localStorage.getItem('pos_settings') || '{}') || {};
    } catch (_) {
      return {};
    }
  }

  function isEnabled() {
    return readSettings().enableWhatsApp === true;
  }

  function normalizeNumber(raw) {
    let digits = String(raw || '').replace(/[^0-9]/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.startsWith('0') && digits.length >= 10) digits = '92' + digits.slice(1);
    return digits;
  }

  function isValidNumber(digits) {
    return /^[1-9]\d{6,14}$/.test(digits);
  }

  function applyVisibility() {
    const on = isEnabled();
    document.querySelectorAll('[data-whatsapp-action]').forEach((el) => {
      el.style.display = on ? '' : 'none';
    });
  }

  function fillSettingsForm() {
    const toggle = document.getElementById('settings-enable-whatsapp');
    if (toggle) toggle.checked = isEnabled();
    const status = document.getElementById('whatsapp-settings-status');
    if (status) status.textContent = isEnabled() ? 'WhatsApp ON' : 'WhatsApp OFF';
    applyVisibility();
  }

  function saveSettings() {
    const toggle = document.getElementById('settings-enable-whatsapp');
    const next = { ...(global.posSettings && typeof global.posSettings === 'object' ? global.posSettings : {}), ...readSettings() };
    next.enableWhatsApp = !!toggle?.checked;
    localStorage.setItem('pos_settings', JSON.stringify(next));
    if (global.posSettings && typeof global.posSettings === 'object') {
      global.posSettings.enableWhatsApp = next.enableWhatsApp;
    }
    try { global.pushPosSettings?.({ enableWhatsApp: next.enableWhatsApp }); } catch (_) { /* ignore */ }
    fillSettingsForm();
    toast(next.enableWhatsApp ? 'WhatsApp ON' : 'WhatsApp OFF', 'success');
  }

  function closeModal() {
    const modal = document.getElementById('whatsapp-share-modal');
    if (modal) modal.style.display = 'none';
  }

  function openShare(opts) {
    if (!isEnabled()) {
      toast('Enable WhatsApp in Settings first', 'error');
      return;
    }
    const modal = document.getElementById('whatsapp-share-modal');
    if (!modal) return;
    const phoneEl = document.getElementById('whatsapp-share-phone');
    const msgEl = document.getElementById('whatsapp-share-message');
    const titleEl = document.getElementById('whatsapp-share-title');
    const noteEl = document.getElementById('whatsapp-share-note');
    if (titleEl) titleEl.textContent = opts.title || 'Send on WhatsApp';
    if (phoneEl) phoneEl.value = opts.phone || '';
    if (msgEl) msgEl.value = opts.message || '';
    if (noteEl) {
      noteEl.textContent = opts.note || 'WhatsApp chat will open with this message. Attach the Excel/PDF file if needed.';
    }
    modal.dataset.downloadName = opts.downloadName || '';
    modal._download = typeof opts.download === 'function' ? opts.download : null;
    modal.style.display = 'flex';
    phoneEl?.focus();
  }

  async function sendCurrent() {
    const modal = document.getElementById('whatsapp-share-modal');
    const phone = document.getElementById('whatsapp-share-phone')?.value || '';
    const message = String(document.getElementById('whatsapp-share-message')?.value || '').trim();
    const digits = normalizeNumber(phone);
    if (!phone.trim()) {
      toast('Enter a WhatsApp number', 'error');
      return;
    }
    if (!isValidNumber(digits)) {
      toast('Enter a valid WhatsApp number', 'error');
      return;
    }
    if (!message) {
      toast('WhatsApp message is empty', 'error');
      return;
    }
    if (typeof modal?._download === 'function') {
      try {
        if (await modal._download() === false) return;
      } catch (err) {
        toast(err.message || 'Could not prepare the attachment', 'error');
        return;
      }
    }
    const url = 'https://wa.me/' + digits + '?text=' + encodeURIComponent(message);
    try {
      if (global.bisonDesktop?.app?.openExternal) {
        await global.bisonDesktop.app.openExternal(url);
      } else {
        window.open(url, '_blank', 'noopener');
      }
      toast('WhatsApp opened', 'success');
      closeModal();
    } catch (err) {
      toast(err?.message || 'Could not open WhatsApp', 'error');
    }
  }

  function companyName() {
    const profile = global.__posCompanyProfile || {};
    return profile.companyName || profile.company?.name || profile.organizationName
      || document.getElementById('company-brand-name')?.textContent
      || 'Bisonstechs POS';
  }

  // ─── Payment receipt message (company setting, saved on the server) ───
  function receiptMessageStatus(text) {
    const el = document.getElementById('receipt-message-status');
    if (el) el.textContent = text || '';
  }

  async function fillReceiptMessage() {
    const field = document.getElementById('receipt-message-text');
    if (!field || !global.api?.pos?.getDocumentSettings) return;
    try {
      const result = await global.api.pos.getDocumentSettings();
      if (result?.success) {
        field.value = String(result.data?.paymentReceiptMessage || '');
        receiptMessageStatus('');
      } else {
        receiptMessageStatus(result?.message || 'Could not load saved message');
      }
    } catch (err) {
      receiptMessageStatus(err?.message || 'Could not load saved message');
    }
  }

  async function saveReceiptMessage() {
    const field = document.getElementById('receipt-message-text');
    if (!field || !global.api?.pos?.saveDocumentSettings) return;
    receiptMessageStatus('Saving…');
    try {
      const result = await global.api.pos.saveDocumentSettings({
        settings: { paymentReceiptMessage: field.value.trim() },
      });
      receiptMessageStatus(result?.success ? 'Saved' : (result?.message || 'Could not save'));
      if (result?.success) toast('Receipt message saved', 'success');
    } catch (err) {
      receiptMessageStatus(err?.message || 'Could not save');
    }
  }

  function bind() {
    document.getElementById('settings-enable-whatsapp')?.addEventListener('change', saveSettings);
    document.getElementById('btn-save-whatsapp-settings')?.addEventListener('click', saveSettings);
    document.getElementById('btn-save-receipt-message')?.addEventListener('click', saveReceiptMessage);
    fillReceiptMessage();
    document.getElementById('whatsapp-share-close')?.addEventListener('click', closeModal);
    document.getElementById('whatsapp-share-cancel')?.addEventListener('click', closeModal);
    document.getElementById('whatsapp-share-send')?.addEventListener('click', () => { void sendCurrent(); });
    document.getElementById('whatsapp-share-modal')?.addEventListener('click', (e) => {
      if (e.target?.id === 'whatsapp-share-modal') closeModal();
    });
    fillSettingsForm();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();

  global.PosWhatsApp = {
    isEnabled,
    applyVisibility,
    fillSettingsForm,
    saveSettings,
    openShare,
    closeModal,
    companyName,
    normalizeNumber,
  };
})(window);
