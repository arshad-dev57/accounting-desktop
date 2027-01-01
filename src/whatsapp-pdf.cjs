'use strict';

const {app,BrowserWindow,ipcMain,shell,ShareMenu}=require('electron');
const fs=require('node:fs/promises');
const path=require('node:path');
const attachments=new Map();

// A renderer never supplies a path to drag or reveal. Only a window created
// below can access its own generated PDF.
ipcMain.on('invoice-file:action',(event,action)=>{
  const file=attachments.get(event.sender);
  if (!file || event.senderFrame!==event.sender.mainFrame) return;
  if (action==='drag') event.sender.startDrag({file:file.path,icon:file.icon});
  if (action==='show') shell.showItemInFolder(file.path);
  if (action==='share' && process.platform==='darwin')
    new ShareMenu({filePaths:[file.path]}).popup({window:file.win});
});

async function shareInvoiceFile(parent,bytes,filename,phone,text) {
  const dir=await fs.mkdtemp(path.join(app.getPath('temp'),'invoice-pdf-'));
  const file=path.join(dir,filename);
  const cleanup=()=>fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
  let win;
  try {
    await fs.writeFile(file,bytes,{mode:0o600});
    const icon=await app.getFileIcon(file);
    win=new BrowserWindow({width:400,height:300,show:false,alwaysOnTop:true,
      title:'WhatsApp attachment',autoHideMenuBar:true,resizable:false,
      webPreferences:{preload:path.join(__dirname,'invoice-file-preload.cjs'),
        sandbox:true,nodeIntegration:false,contextIsolation:true}});
    const contents=win.webContents;
    contents.setWindowOpenHandler(()=>({action:'deny'}));
    contents.on('will-navigate',event=>event.preventDefault());
    attachments.set(contents,{path:file,icon,win});
    const close=()=>{if(!win.isDestroyed()) win.destroy();};
    const owner=parent?.webContents;
    owner?.once('did-start-navigation',close);
    owner?.once('destroyed',close);
    const timeout=setTimeout(close,30*60*1000);
    win.once('closed',()=>{
      clearTimeout(timeout);
      owner?.removeListener('did-start-navigation',close);
      owner?.removeListener('destroyed',close);
      attachments.delete(contents);
      setTimeout(cleanup,60000).unref();
    });
    await win.loadFile(path.join(__dirname,'renderer','invoice-file.html'),{query:{filename}});
    let digits=String(phone || '').replace(/\D/g,'').replace(/^00/,'');
    if (/^0\d{9,10}$/.test(digits)) digits='92'+digits.slice(1);
    const hasPhone=/^[1-9]\d{6,14}$/.test(digits);
    let url='https://web.whatsapp.com/'+(hasPhone?'send?phone='+digits:'');
    if (text) {
      const encoded=encodeURIComponent(String(text));
      url=hasPhone?url+'&text='+encoded:'https://wa.me/?text='+encoded;
    }
    await shell.openExternal(url);
    win.show();
    return {ok:true};
  } catch(err) {
    if (win && !win.isDestroyed()) win.destroy();
    await cleanup();
    throw err;
  }
}
module.exports={shareInvoiceFile,shareInvoicePdf:shareInvoiceFile};
