// The only bridge between the Tandem page and the desktop app: a few window
// actions and the update state. No file system or process access is exposed
// here; updates take no arguments, so the page can't choose what to download
// or from where. The network is reached only for Oracle connections the
// person saved, at their saved address.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (callback) => {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('tandemDesktop', {
  platform: process.platform,
  info: () => ipcRenderer.invoke('desktop:info'),
  setMaterial: (material) => ipcRenderer.invoke('desktop:set-material', material),
  restart: () => ipcRenderer.invoke('desktop:restart'),
  openFolder: () => ipcRenderer.invoke('desktop:open-folder'),
  restartRuntime: () => ipcRenderer.invoke('desktop:restart-runtime'),
  windowAction: (action) => ipcRenderer.invoke('desktop:window', action),
  onMaximized: listen('desktop:maximized'),
  onWallpaper: listen('desktop:wallpaper'),
  onRuntimeExit: listen('desktop:runtime-exit'),
  // The Cowork sign-in ("Keep me signed in"), encrypted by the operating system.
  secure: Object.freeze({
    get: (name) => ipcRenderer.invoke('desktop:secure-get', name),
    set: (name, value) => ipcRenderer.invoke('desktop:secure-set', name, value),
  }),
  updates: Object.freeze({
    state: () => ipcRenderer.invoke('desktop:updates-state'),
    check: () => ipcRenderer.invoke('desktop:updates-check'),
    install: () => ipcRenderer.invoke('desktop:updates-install'),
    // The "Updating Tandem" window with a made-up update, to see that it shows.
    preview: () => ipcRenderer.invoke('desktop:updates-preview'),
    onState: listen('desktop:updates'),
  }),
  onOpenFile: listen('desktop:open-file'),
  // Oracle connections for the SQL workspace: the app keeps the passwords and
  // sends the SQL to the saved address; the page never gets a password back.
  oracle: Object.freeze({
    list: () => ipcRenderer.invoke('desktop:oracle-list'),
    save: (fields) => ipcRenderer.invoke('desktop:oracle-save', fields),
    remove: (id) => ipcRenderer.invoke('desktop:oracle-remove', id),
    run: (id, body) => ipcRenderer.invoke('desktop:oracle-run', id, body),
  }),
  // Projects on an SSH server: the app shows its own connect window (the page
  // never sees passwords or keys).
  ssh: Object.freeze({
    connect: () => ipcRenderer.invoke('desktop:ssh-connect'),
    disconnect: () => ipcRenderer.invoke('desktop:ssh-disconnect'),
  }),
});
