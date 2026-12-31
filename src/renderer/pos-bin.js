'use strict';

function bindPosBin(buttonId, kind, onChange) {
  const button = document.getElementById(buttonId);
  if (!button) return;

  button.addEventListener('click', async () => {
    const dialog = document.createElement('dialog');
    dialog.style.cssText = 'width:min(560px,90vw);max-height:80vh;overflow:auto;border:1px solid #ddd;border-radius:12px;padding:20px';
    const heading = document.createElement('h2');
    heading.textContent = kind === 'sales' ? 'Sales Bin' : 'Items Bin';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    close.onclick = () => dialog.close();
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const list = document.createElement('ul');
    list.style.cssText = 'list-style:none;padding:0';
    dialog.append(heading, close, status, list);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();

    async function load() {
      status.textContent = 'Loading Bin…';
      list.replaceChildren();
      try {
        const result = await window.bisonDesktop.pos.listBin(kind);
        if (!result?.success) throw Error(result?.message || 'Could not load Bin');
        status.textContent = result.data.length ? '' : 'Bin is empty.';
        for (const row of result.data) {
          const item = document.createElement('li');
          item.style.cssText = 'padding:12px 0;border-top:1px solid #ddd';
          const label = document.createElement('p');
          label.textContent = row.label + ' · ' + new Date(row.deletedAt).toLocaleDateString();
          item.append(label);
          for (const restore of [true, false]) {
            const action = document.createElement('button');
            action.type = 'button';
            action.textContent = restore ? 'Restore' : 'Delete permanently';
            action.style.marginRight = '8px';
            action.onclick = async () => {
              if (!restore && !confirm('Permanently delete “' + row.label + '”?')) return;
              const actions = [...list.querySelectorAll('button')];
              actions.forEach(control => { control.disabled = true; });
              status.textContent = restore ? 'Restoring…' : 'Deleting…';
              try {
                const changed = await window.bisonDesktop.pos.changeBin(kind, row.entityId, restore);
                if (!changed?.success) throw Error(changed?.message || 'Could not update Bin');
                if (dialog.open) await load();
                await onChange();
              } catch (error) {
                status.textContent = error.message;
              } finally {
                actions.forEach(control => { control.disabled = false; });
              }
            };
            item.append(action);
          }
          list.append(item);
        }
      } catch (error) {
        status.textContent = error.message;
      }
    }

    await load();
  });
}
