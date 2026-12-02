const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kobita', {
  reply: (text) => ipcRenderer.invoke('kobita:reply', text),
  stats: () => ipcRenderer.invoke('kobita:stats'),
  lastBook: () => ipcRenderer.invoke('kobita:lastBook'),
  pickImages: () => ipcRenderer.invoke('kobita:pickImages'),
  readPages: (payload) => ipcRenderer.invoke('kobita:readPages', payload),
  getCloud: () => ipcRenderer.invoke('kobita:getCloud'),
  setCloud: (cfg) => ipcRenderer.invoke('kobita:setCloud', cfg),
  onOcrProgress: (fn) => ipcRenderer.on('kobita:ocrProgress', (_e, data) => fn(data)),
});
