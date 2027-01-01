const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('estimateDesktop',{call:(action,args)=>ipcRenderer.invoke('estimate:call',action,args)});
