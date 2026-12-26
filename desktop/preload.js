// preload.js — Puente mínimo y seguro entre el renderer (React) y Electron.
// contextIsolation activado: la web no tiene acceso directo a Node.
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('aplicaDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }
});
