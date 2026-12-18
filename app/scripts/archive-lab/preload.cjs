const {contextBridge,ipcRenderer} = require('electron')
contextBridge.exposeInMainWorld('lab',{
  read: bytes=>ipcRenderer.invoke('lab:read',bytes),
  cancel: ()=>ipcRenderer.invoke('lab:cancel'),
  confirm: (job,rows)=>ipcRenderer.invoke('lab:confirm',job,rows),
  list: ()=>ipcRenderer.invoke('lab:list')
})

