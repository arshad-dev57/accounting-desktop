'use strict';
const {ipcRenderer}=require('electron');
window.addEventListener('DOMContentLoaded',()=>{
  const file=document.querySelector('strong');
  file.textContent=new URLSearchParams(location.search).get('filename');
  file.ondragstart=event=>{
    event.preventDefault();
    ipcRenderer.send('invoice-file:action','drag');
  };
  document.querySelector('#folder').onclick=()=>ipcRenderer.send('invoice-file:action','show');
  const share=document.querySelector('#share');
  share.hidden=process.platform!=='darwin';
  share.onclick=()=>ipcRenderer.send('invoice-file:action','share');
});
