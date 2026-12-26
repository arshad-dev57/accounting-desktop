/**
 * User sign-out: ask first, optional Push to Cloud, then logout.
 * Forced session-guard logouts still call api.auth.logout directly.
 */
(function () {
  const api = window.bisonDesktop;
  if (!api?.auth?.logout || window.btConfirmSignOut) return;

  function ensureStyles() {
    if (document.getElementById('bt-signout-style')) return;
    const style = document.createElement('style');
    style.id = 'bt-signout-style';
    style.textContent = `
      #bt-signout {
        position: fixed; inset: 0; z-index: 100000;
        background: rgba(15, 23, 42, 0.55);
        display: flex; align-items: center; justify-content: center;
        padding: 24px;
      }
      #bt-signout .bt-card {
        width: min(440px, 100%);
        background: #fff;
        border-radius: 16px;
        padding: 22px 20px 16px;
        box-shadow: 0 24px 60px rgba(1, 69, 130, 0.22);
        font-family: Inter, system-ui, sans-serif;
      }
      #bt-signout h2 { margin: 0 0 8px; font-size: 18px; color: #0f172a; }
      #bt-signout p { margin: 0 0 16px; font-size: 14px; line-height: 1.5; color: #475569; }
      #bt-signout .bt-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
      #bt-signout button {
        min-height: 40px; border: 0; border-radius: 10px;
        padding: 0 14px; font-weight: 700; font-size: 13px; cursor: pointer;
      }
      #bt-signout .bt-cancel { background: #f1f5f9; color: #334155; }
      #bt-signout .bt-skip { background: #e2e8f0; color: #0f172a; }
      #bt-signout .bt-push { background: #0f766e; color: #fff; }
      #bt-signout .bt-busy { display: flex; align-items: center; gap: 10px; color: #0f172a; font-weight: 600; }
    `;
    document.head.appendChild(style);
  }

  function pendingText(status) {
    const data = status?.data || status || {};
    const total =
      Number(data.totalPending || 0) +
      Number(data.catalogPending || 0) +
      Number(data.accountsPending || 0);
    if (total > 0) {
      return `You have unsynced records on this device. Push to Cloud is optional, then you will be signed out.`;
    }
    return 'Push to Cloud is optional. After that you will be signed out.';
  }

  function closeRoot(root) {
    if (root && root.parentNode) root.parentNode.removeChild(root);
  }

  function askChoice(message) {
    ensureStyles();
    return new Promise((resolve) => {
      const root = document.createElement('div');
      root.id = 'bt-signout';
      root.innerHTML =
        '<div class="bt-card" role="dialog" aria-modal="true">' +
        '<h2>Sign out?</h2><p></p>' +
        '<div class="bt-actions">' +
        '<button type="button" class="bt-cancel">Cancel</button>' +
        '<button type="button" class="bt-skip">Sign out</button>' +
        '<button type="button" class="bt-push">Push to Cloud</button>' +
        '</div></div>';
      root.querySelector('p').textContent = message;
      const finish = (value) => {
        closeRoot(root);
        resolve(value);
      };
      root.querySelector('.bt-cancel').addEventListener('click', () => finish('cancel'));
      root.querySelector('.bt-skip').addEventListener('click', () => finish('signout'));
      root.querySelector('.bt-push').addEventListener('click', () => finish('push'));
      document.body.appendChild(root);
    });
  }

  function showBusy(text) {
    ensureStyles();
    let root = document.getElementById('bt-signout');
    if (!root) {
      root = document.createElement('div');
      root.id = 'bt-signout';
      document.body.appendChild(root);
    }
    root.innerHTML =
      '<div class="bt-card" role="status"><div class="bt-busy"></div></div>';
    root.querySelector('.bt-busy').textContent = text;
    return root;
  }

  async function runPushToCloud() {
    if (typeof window.runPushToCloud === 'function') {
      await window.runPushToCloud();
      return;
    }
    const pos = api.pos || {};
    if (typeof pos.syncOfflineReturns === 'function') {
      try { await pos.syncOfflineReturns(); } catch (_) { /* continue */ }
    }
    if (typeof pos.pushMasterData === 'function') {
      try { await pos.pushMasterData(); } catch (_) { /* continue */ }
    }
    if (typeof pos.pushAccountsQueue === 'function') {
      try { await pos.pushAccountsQueue(); } catch (_) { /* continue */ }
    }
  }

  window.btConfirmSignOut = async function btConfirmSignOut() {
    let message = 'Push to Cloud is optional. After that you will be signed out.';
    try {
      if (typeof api.pos?.getSyncStatus === 'function') {
        message = pendingText(await api.pos.getSyncStatus());
      }
    } catch (_) { /* keep default copy */ }

    const choice = await askChoice(message);
    if (choice === 'cancel') return;

    if (choice === 'push') {
      const busy = showBusy('Pushing to cloud…');
      try {
        await runPushToCloud();
      } catch (_) { /* local queues stay on device */ }
      closeRoot(busy);
    }

    await api.auth.logout();
  };
})();
