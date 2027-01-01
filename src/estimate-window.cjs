'use strict';
const {BrowserWindow,ipcMain,dialog,nativeImage}=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');

module.exports=function registerEstimates({getParent,requireAuth,currentUserId,posApi,localDb,focusSale,isEmbedded}) {
  const KINDS={estimate:'Estimates',salesOrder:'Sales orders',deliveryNote:'Delivery notes'};
  const active=new Map();
  ipcMain.handle('pos:openEstimates',async (_,opts={})=>{
    const auth=requireAuth();
    if(!auth.ok)return auth.result;
    const settingsPage=opts===true||opts?.settingsPage===true;
    const docKind=KINDS[opts?.kind]?opts.kind:'estimate';
    if(active.get(docKind)){active.get(docKind).window.focus();return {success:true};}
    const window=new BrowserWindow({parent:getParent(),modal:true,width:1040,height:800,
      title:KINDS[docKind],autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'estimate-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
    active.set(docKind,{window,kind:docKind,company:posApi.getActiveCompanyId(),user:currentUserId(auth.session.user),settingsPage});
    const closed=new Promise(resolve=>window.once('closed',()=>{active.delete(docKind);resolve();}));
    window.webContents.on('will-navigate',e=>e.preventDefault());
    window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    await window.loadFile(path.join(__dirname,'renderer','estimates','index.html'));
    await closed;
    return {success:true};
  });
  ipcMain.handle('estimate:call',async (event,action,args={})=>{
    try {
      let scope=[...active.values()].find(s=>s.window.webContents===event.sender);
      const auth=requireAuth();
      if(!scope && isEmbedded?.(event.sender) && auth.ok)
        scope={embedded:true,kind:KINDS[args?.kind]?args.kind:'estimate',company:posApi.getActiveCompanyId(),
          user:currentUserId(auth.session.user),window:getParent()};
      if(!scope || !auth.ok ||
          !scope.company || scope.company!==posApi.getActiveCompanyId() || scope.user!==currentUserId(auth.session.user)) throw Error('Reopen Estimates for the active company.');
      const token=auth.session.accessToken;
      const filename='estimate-layout-'+createHash('sha256').update(String(scope.user)).digest('hex')+'.json';
      const ok=data=>({success:true,data});
      switch(action){
        case 'init': return ok({settingsPage:scope.settingsPage,kind:scope.kind,settings:localDb.getEstimateLayout(filename)});
        case 'saveSettings':
          if (!localDb.saveEstimateLayout(filename,args)) throw Error('Could not save layout settings.');
          return ok(true);
        case 'logo': {
          const file=await dialog.showOpenDialog(scope.window,{filters:[{name:'Logo',extensions:['png','jpg','jpeg']}],properties:['openFile']});
          if(file.canceled)return ok(null);
          const location=file.filePaths[0];
          if((await fs.stat(location)).size>5*1024*1024)throw Error('Choose an image smaller than 5 MB.');
          const image=nativeImage.createFromPath(location);
          if(image.isEmpty())throw Error('Choose a PNG or JPEG image.');
          return ok(image.resize({width:Math.min(image.getSize().width,500)}).toDataURL());
        }
        case 'print': scope.window.webContents.print({printBackground:true});return ok(true);
        case 'saleDetail': return posApi.getSale(token,args.id);
        case 'openSale': {
          focusSale?.(String(args.id||''));
          if(!scope.embedded)scope.window.close();
          return ok(true);
        }
        case 'output': {
          const r=await require('./report-output.cjs').outputReport(event,{html:args.html,pageSize:'A4',
            action:['open','save','whatsapp','whatsapp-image','print'].includes(args.output)?args.output:'open',
            name:String(args.name||'Document'),copies:1,phone:args.phone});
          return r?.ok||r?.saved ? ok(r) : {success:false,message:r?.error||'Could not prepare output.'};
        }
        default: {
          const response=await posApi.estimateRequest(token,action,{...args,kind:scope.kind});
          if(scope.company!==posApi.getActiveCompanyId())throw Error('Company changed.');
          return response;
        }
      }
    } catch(e){return {success:false,message:e.message};}
  });
};
