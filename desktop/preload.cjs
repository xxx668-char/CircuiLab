const {contextBridge,ipcRenderer,webUtils}=require('electron')
window.addEventListener('error',e=>ipcRenderer.send('page-error',e.message))
window.addEventListener('unhandledrejection',e=>ipcRenderer.send('page-error',String(e.reason)))
contextBridge.exposeInMainWorld('circuilab',Object.freeze({
  openProject:dir=>ipcRenderer.invoke('project',!!dir),
  openPath:targetDir=>ipcRenderer.invoke('open-path',targetDir),
  pathForFile:file=>webUtils.getPathForFile(file),
  theme:ipcRenderer.sendSync('read-theme'),
  setTheme:value=>ipcRenderer.send('set-theme',value)
}))
