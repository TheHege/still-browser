const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame && location.protocol === 'file:') contextBridge.exposeInMainWorld('stillLocale', {
  language: ipcRenderer.sendSync('still:locale') || 'ru',
  onChange: callback => { ipcRenderer.on('still:language', (_event, value) => callback(value)); }
});

if (process.isMainFrame) contextBridge.exposeInMainWorld('screenPicker', { request: (action, payload) => ipcRenderer.invoke('still:screen-capture', action, payload) });
