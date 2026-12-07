// Simple Electron mock for testing environment
const sharedData = {}
module.exports = {
  BrowserWindow: {
    fromWebContents: () => null,
  },
  getGlobal: () => sharedData,
  nativeTheme: {
    shouldUseDarkColors: false,
    on: () => {},
    removeListener: () => {},
  },
  ipcMain: {
    handle: () => {},
  },
  ipcRenderer: {
    on: () => {},
    once: () => {},
    invoke: () => Promise.resolve({}),
    send: () => {},
    sendSync: () => ({ ...sharedData }),
    removeListener: () => {},
    removeAllListeners: () => {},
  },
  remote: {
    dialog: {
      showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: ['/mock/path'] }),
      showSaveDialog: () => Promise.resolve({ canceled: false, filePath: '/mock/path' }),
    },
    app: {
      getPath: () => '/mock/path',
    },
  },
  dialog: {
    showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: ['/mock/path'] }),
    showSaveDialog: () => Promise.resolve({ canceled: false, filePath: '/mock/path' }),
  },
  app: {
    getPath: () => '/mock/path',
    commandLine: {
      hasSwitch: () => false,
    },
  },
}
