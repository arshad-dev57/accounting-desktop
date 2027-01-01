'use strict';
const { app, BrowserWindow, dialog, shell, ShareMenu } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

// Some native print panels replace the requested media with the printer default.
async function a5Printer(win, parent) {
  const printers = await win.webContents.getPrintersAsync();
  if (!printers.length) {
    return { silent: false, pageSize: { width: 148000, height: 210000 } };
  }
  printers.sort((a,b)=>Number(b.isDefault)-Number(a.isDefault));
  const { response } = await dialog.showMessageBox(parent, {
    type: 'question', message: 'Print on A5 · 148 × 210 mm',
    detail: 'Select a printer loaded with A5 paper.',
    buttons: ['Cancel', ...printers.map(p=>'Print · '+(p.displayName || p.name))],
    cancelId: 0, defaultId: 0,
  });
  if (!response) throw Error('Print cancelled');
  return { deviceName: printers[response-1].name, silent: true,
    pageSize: { width: 148000, height: 210000 } };
}

async function renderReport(html, size, action, parent, copies = 1) {
  const pageSize = size === 'A5' ? 'A5' : 'A4';
  const dir = await fs.mkdtemp(path.join(app.getPath('temp'), 'pos-print-'));
  let win;
  try {
    const file = path.join(dir, 'report.html');
    await fs.writeFile(file, html, { mode: 0o600 });
    win = new BrowserWindow({
      show: false, width: pageSize === 'A5' ? 559 : 794, height: 1123,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await win.loadFile(file);
    if (action === 'print') {
      const options = pageSize === 'A5' ? await a5Printer(win,parent) : { silent:false, pageSize };
      await new Promise((resolve, reject) => win.webContents.print({
        ...options, copies, printBackground: true, margins: { marginType: 'none' },
      }, (ok, reason) => ok ? resolve() : reject(Error(reason || 'Print cancelled'))));
      return;
    }
    return await win.webContents.printToPDF({
      pageSize, preferCSSPageSize: true, printBackground: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    });
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Renders the report HTML to a single tall PNG (whole document, not per-page).
async function renderReportImage(html, size) {
  const width = size === 'A5' ? 559 : 794;
  const dir = await fs.mkdtemp(path.join(app.getPath('temp'), 'pos-print-'));
  let win;
  try {
    const file = path.join(dir, 'report.html');
    await fs.writeFile(file, html, { mode: 0o600 });
    win = new BrowserWindow({
      show: false, width, height: 1123,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await win.loadFile(file);
    const height = await win.webContents
      .executeJavaScript('Math.ceil(document.documentElement.scrollHeight)')
      .catch(() => 1123);
    win.setContentSize(width, Math.max(400, Math.min(12000, height || 1123)));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const image = await win.webContents.capturePage();
    return image.toPNG();
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function outputReport(event, { html, pageSize, action = 'print', name = 'Invoice', copies, phone, text }) {
  if (!html) return { ok: false, error: 'Empty report' };
  try {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (action === 'whatsapp-image') {
      const png = await renderReportImage(html, pageSize);
      const filename = String(name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0,100) + '.png';
      return await require('./whatsapp-pdf.cjs').shareInvoiceFile(parent, png, filename, phone, text);
    }
    const bytes = await renderReport(html, pageSize, action, parent, [2,3].includes(copies) ? copies : 1);
    if (action === 'print') return { ok: true };
    const filename = String(name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0,100) + '.pdf';
    if (action === 'whatsapp') {
      return await require('./whatsapp-pdf.cjs').shareInvoicePdf(parent,bytes,filename,phone);
    }
    if (action === 'open' || (action === 'share' && process.platform === 'darwin')) {
      const dir = await fs.mkdtemp(path.join(app.getPath('temp'), 'pos-share-'));
      const file = path.join(dir, filename);
      await fs.writeFile(file, bytes, { mode: 0o600 });
      setTimeout(() => fs.rm(dir, {recursive:true, force:true}).catch(()=>{}), 3600000).unref();
      if (action === 'open') {
        const error = await shell.openPath(file);
        return error ? { ok: false, error } : { ok: true };
      }
      new ShareMenu({ filePaths: [file] }).popup({ window: parent });
      return { ok: true };
    }
    const output = await dialog.showSaveDialog(parent, {
      defaultPath: filename, filters: [{name:'PDF document', extensions:['pdf']}],
    });
    if (output.canceled) return { ok:false, error:'Cancelled' };
    const file = /\.pdf$/i.test(output.filePath) ? output.filePath : output.filePath + '.pdf';
    await fs.writeFile(file, bytes, { mode: 0o600 });
    if (action === 'share') shell.showItemInFolder(file);
    return { ok:true, saved:true };
  } catch (error) { return { ok:false, error:error.message }; }
}
module.exports = { renderReport, outputReport };
