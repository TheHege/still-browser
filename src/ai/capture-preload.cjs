const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) contextBridge.exposeInMainWorld('screenPicker', { request: (action, payload) => ipcRenderer.invoke('still:screen-capture', action, payload) });
