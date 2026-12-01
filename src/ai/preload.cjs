const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) contextBridge.exposeInMainWorld('localAI', {
  request: (action, payload) => ipcRenderer.invoke('still:ai', action, payload),
  onEvent: callback => { const listener = (_event, data) => callback(data); ipcRenderer.on('still:ai-event', listener); return () => ipcRenderer.removeListener('still:ai-event', listener); }
});
