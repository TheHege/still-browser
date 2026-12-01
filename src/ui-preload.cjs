const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('still', {
  onPopover: callback => { ipcRenderer.on('still:popover', (_event, data) => callback(data)); },
  onAddressChoice: callback => { ipcRenderer.on('still:address-choice', (_event, value) => callback(value)); },
  command: (name, payload) => ipcRenderer.invoke('still:command', name, payload),
  onState: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('still:state', listener);
    return () => ipcRenderer.removeListener('still:state', listener);
  },
  onAddressFocus: callback => {
    ipcRenderer.on('still:focus-address', () => callback());
  }
});
