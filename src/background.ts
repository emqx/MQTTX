import 'reflect-metadata' // Required by TypoORM.
;('use strict')
import { app, protocol, BrowserWindow, ipcMain, shell, Menu, safeStorage } from 'electron'
import { createProtocol } from 'vue-cli-plugin-electron-builder/lib'
import { quitAndRenameLogger } from './utils/logger'
import { defaultWindowSize, restoreWindowState, saveWindowState } from './utils/windowStateManager'
import rebuildDatabase from './database/rebuildDatabase'
import { createUpdateWindow, autoDownload } from './main/updateDownloader'
import { migrateDataIfNeeded } from './main/appDataPath'
import { getCurrentLang } from './main/updateChecker'
import getMenuTemplate from './main/getMenuTemplate'
import newWindow from './main/newWindow'
import installCLI from './main/installCLI'
import { isAllowedExternalUrl } from './main/externalUrl'
import { onSystemThemeChanged } from './main/systemTheme'
import useConnection, { initOptionModel } from '@/database/useConnection'
import useServices from '@/database/useServices'
import { dialog } from 'electron'
import ORMConfig from './database/database.config'
import version from '@/version'
import { initialize } from '@electron/remote/main'
import { initMCPHandlers, cleanupMCPConnections } from './main/ai/mcp/MCPManager'
import { getEnableHardwareAccelerationSetting } from '@/utils/settings'
import { canUseSafeStorage, decryptAPIKey, encryptAPIKey, migrateAPIKey } from '@/utils/apiKey'
import { pathReady } from './main/pathReady'
import { DiagnosticError, diagnose, installToolkit, type DoctorOptions } from '../cli/src/lib/toolkit'

console.log('[ENV] Node.js version:', process.versions.node)
console.log('[ENV] Electron version:', process.versions.electron)
console.log('[ENV] Chrome version:', process.versions.chrome)

declare const __static: string

const Store = require('electron-store')
const electronStore = new Store()
let theme: Theme = 'light'
let autoCheckUpdate = true
const isDevelopment: boolean = process.env.NODE_ENV !== 'production'
const isMac: boolean = process.platform === 'darwin'

const getHardwareAccelerationSetting = (): boolean => {
  return getEnableHardwareAccelerationSetting(electronStore)
}

const enableHardwareAccelerationBySetting = getHardwareAccelerationSetting()

// Hardware acceleration must be configured before the app is ready, so this
// setting is read from electron-store instead of the database settings table.
// Call app.disableHardwareAcceleration() when enableHardwareAcceleration is false
if (!enableHardwareAccelerationBySetting) {
  app.disableHardwareAcceleration()
  console.log('[GPU] Hardware acceleration disabled')
} else {
  console.log('[GPU] Hardware acceleration enabled')
}

// Keep a global reference of the window object, if you don't, the window will
// be closed automatically when the JavaScript object is garbage collected.
let win: BrowserWindow | null

let menu: Menu | null
let dbReady: Promise<void>
ipcMain.handle('db-ready', () => dbReady)
ipcMain.handle('diagnose-connection', async (_, options: DoctorOptions) => {
  await pathReady
  try {
    return await diagnose(options)
  } catch (error) {
    if (error instanceof DiagnosticError) {
      return { error: error.code, message: error.message, exitCode: error.exitCode }
    }
    throw error
  }
})
ipcMain.handle('install-toolkit', async ({ sender }) => {
  await pathReady
  try {
    await installToolkit((percent) => {
      if (!sender.isDestroyed()) sender.send('toolkit-progress', percent)
    })
    return null
  } catch (error) {
    if (error instanceof DiagnosticError) {
      return { error: error.code, message: error.message }
    }
    throw error
  }
})
ipcMain.on('get-shared-data', (event) => {
  // @ts-ignore - global.sharedData is attached during database initialization.
  event.returnValue = { ...global.sharedData }
})

// Scheme must be registered before the app is ready
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { secure: true, standard: true } }])

const { ConnectionInit, ConnectionDestroy } = useConnection()

// Flag to track if connections have been destroyed
let connectionsDestroyed = false

function handleIpcMessages() {
  ipcMain.on('setting', (event: Electron.IpcMainEvent, ...args: any[]) => {
    event.sender.send('setting', ...args)
    const [settingType, lang] = args
    if (settingType === 'lang' && win) {
      menu = Menu.buildFromTemplate(getMenuTemplate(win, lang))
      Menu.setApplicationMenu(menu)
    }
  })
  ipcMain.on('clickUpdate', (event: Electron.IpcMainEvent) => {
    event.sender.send('clickUpdate')
  })
  ipcMain.on('streamExportData', async (event: Electron.IpcMainEvent, ...args: any[]) => {
    const [filename, format, connectionId] = args
    if (win) {
      const { streamExportData } = await import('./main/streamExportData')
      await streamExportData(win, {
        filename,
        format,
        connectionId,
        onProgress: (progress: number) => {
          event.sender.send('exportProgress', progress)
        },
      })
    }
  })

  ipcMain.on('exportTextData', (event: Electron.IpcMainEvent, ...args: any[]) => {
    const [filename, content, type] = args
    if (win) {
      // Simple text file saver for single message exports
      dialog
        .showSaveDialog(win, {
          title: 'Save file',
          defaultPath: `${filename}.${type}`,
        })
        .then((result) => {
          if (result.filePath) {
            require('fs').writeFile(result.filePath, content, 'utf8', (err: any) => {
              if (err) {
                dialog.showMessageBox({
                  type: 'error',
                  title: 'System',
                  message: `An error occurred creating the file ${err.message}`,
                })
              } else {
                event.sender.send('saved')
              }
            })
          }
        })
    }
  })
  ipcMain.on('newWindow', (event: Electron.IpcMainEvent, ...args: any[]) => {
    if (win) {
      const id = args[0]
      newWindow(id, { isMac, theme, static: __static, path: '/new_window' })
    }
  })
  ipcMain.on('getWindowSize', (event: Electron.IpcMainEvent, ...args: any[]) => {
    if (win) {
      event.sender.send('getWindowSize', win.getBounds())
    }
  })
  ipcMain.on('startDownloadProgress', (event, updateDetail) => {
    getCurrentLang().then((lang) => {
      autoDownload(event, updateDetail, lang)
    })
  })
  ipcMain.on('showMsg', (event) => {
    dialog.showMessageBox({
      type: 'info',
      title: '',
      buttons: ['OK'],
      message: 'There are currently no updates available.',
    })
  })
  ipcMain.on('rebuildDatabase', (event) => {
    try {
      rebuildDatabase(ORMConfig.database as string)
      app.relaunch()
      app.exit()
    } catch (error) {
      const err = error as unknown as Error
      dialog.showMessageBox({
        type: 'error',
        title: 'Rebuild Database Error',
        message: 'An error occurred while rebuilding the database.',
        detail: err.message,
      })
    }
  })
  ipcMain.on('installCLI', () => {
    if (win) {
      installCLI(win)
    }
  })
  ipcMain.handle('apiKey:encrypt', (_, plain: string) => encryptAPIKey(plain))
  ipcMain.handle('apiKey:decrypt', (_, stored: string) => decryptAPIKey(stored))
  ipcMain.handle('proxy:encrypt', (_, password: string) => {
    if (!canUseSafeStorage()) return null
    return safeStorage.encryptString(password).toString('base64')
  })
  ipcMain.handle('proxy:decrypt', (_, encrypted: string) => safeStorage.decryptString(Buffer.from(encrypted, 'base64')))
  // Initialize MCP handlers
  initMCPHandlers()
}

// handle event when APP quit
function beforeAppQuit() {
  // close all log appender and rename log file with date
  quitAndRenameLogger()

  // close all SQLite connection - only if not already destroyed
  if (!connectionsDestroyed) {
    connectionsDestroyed = true
    ConnectionDestroy()
  }

  // cleanup MCP connections
  cleanupMCPConnections()

  // quit APP
  app.quit()
}

async function initializeDatabase() {
  // Check and migrate data if needed (fixes Windows %APPDATA% redirect issue)
  try {
    const migrationResult = await migrateDataIfNeeded('MQTTX.db')
    if (migrationResult.migrated) {
      console.log('[Migration] Data migration completed successfully')
    } else if (!migrationResult.success) {
      console.warn('[Migration] Data migration failed but will continue:', migrationResult.error)
    }
  } catch (migrationError) {
    console.warn('[Migration] Data migration error, continuing with startup:', migrationError)
  }

  // Init tables and connect to local database.
  try {
    await ConnectionInit({ doMigrations: true } as initOptionModel)
    const { settingService } = useServices()
    await settingService.set()
    const setting = await settingService.get()
    let storedAPIKey = setting?.openAIAPIKey
    try {
      const migrated = storedAPIKey ? migrateAPIKey(storedAPIKey) : null
      if (migrated) {
        await settingService.update({ openAIAPIKey: migrated })
        storedAPIKey = migrated
      }
    } catch (migrationError) {
      // A keychain failure must not block startup; the legacy value stays readable
      console.warn('[Settings] Failed to migrate the AI API key to safeStorage:', migrationError)
    }
    if (setting) {
      theme = setting.currentTheme
      autoCheckUpdate = setting.autoCheck
      //@ts-ignore - global.sharedData is attached at runtime during app init
      global.sharedData = {
        currentTheme: setting.currentTheme,
        currentLang: setting.currentLang,
        autoCheck: setting.autoCheck,
        autoResub: setting.autoResub,
        maxReconnectTimes: setting.maxReconnectTimes,
        syncOsTheme: setting.syncOsTheme,
        multiTopics: setting.multiTopics,
        jsonHighlight: setting.jsonHighlight,
        enableAgent: setting.enableAgent,
        openAIAPIHost: setting.openAIAPIHost,
        openAIAPIKey: storedAPIKey,
        model: setting.model,
        logLevel: setting.logLevel,
        ignoreQoS0Message: setting.ignoreQoS0Message,
        topicWhitespaceDetection: electronStore.get('settings.topicWhitespaceDetection', false),
        decompressGzip: electronStore.get('settings.decompressGzip', false),
        enableHardwareAcceleration: enableHardwareAccelerationBySetting,
      }
    }
  } catch (error) {
    const err = error as unknown as Error
    console.error('ConnectionInit error:', err.toString())
    //@ts-ignore - global.sharedData is attached at runtime during app init
    global.sharedData = {
      connectDatabaseFailMessage: err.message,
      currentTheme: 'light',
      currentLang: 'en',
      syncOsTheme: false,
      topicWhitespaceDetection: electronStore.get('settings.topicWhitespaceDetection', false),
      decompressGzip: electronStore.get('settings.decompressGzip', false),
      enableHardwareAcceleration: enableHardwareAccelerationBySetting,
    }
  }
}

async function createWindow() {
  const getBackgroundColor = () => (theme === 'dark' ? '#232323' : theme === 'night' ? '#212328' : '#ffffff')
  // Load the renderer while migrations and settings initialize; reveal it with the saved theme.
  win = new BrowserWindow({
    ...defaultWindowSize,
    show: false,
    webPreferences: {
      devTools: true,
      webSecurity: false,
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
    },
    titleBarStyle: isMac ? 'hidden' : 'default',
    backgroundColor: getBackgroundColor(),
    icon: `${__static}/icons/${process.platform === 'win32' ? 'app.ico' : '512x512.png'}`,
  })

  initialize()
  if (win) {
    require('@electron/remote/main').enable(win.webContents)
  }

  if (process.env.WEBPACK_DEV_SERVER_URL) {
    // Load the url of the dev server if in development mode
    win.loadURL(process.env.WEBPACK_DEV_SERVER_URL as string)
    if (!process.env.IS_TEST) {
      win.webContents.openDevTools()
    }
  } else {
    createProtocol('app')
    // Load the index.html when not in development
    win.loadURL('app://./index.html')
  }

  win.on('close', (e) => {
    // When the window is in full-screen mode, exit full-screen before closing.
    // This ensures that we save the normal (non-full-screen) window bounds.
    // Otherwise, the saved state would be the full-screen bounds,
    // causing the window to restore to full-screen dimensions (covering the entire screen)
    // after leaving full-screen mode in a subsequent launch.
    const mainWindow = win!
    if (mainWindow.isFullScreen()) {
      e.preventDefault()
      mainWindow.once('leave-full-screen', () => {
        saveWindowState(mainWindow)
        mainWindow.close()
      })
      mainWindow.setFullScreen(false)
    } else {
      saveWindowState(mainWindow)
      console.log('App closed')
      beforeAppQuit()
    }
  })
  await dbReady
  if (!win || win.isDestroyed()) return
  win.setBackgroundColor(getBackgroundColor())
  // Restore window state
  restoreWindowState(win)

  // Theme change
  onSystemThemeChanged(async (theme) => {
    // @ts-ignore - global.sharedData is attached during database initialization.
    if (global.sharedData.syncOsTheme) {
      win?.webContents.send('setting', 'theme', theme)
    }
  })
  // Menu Manger
  // @ts-ignore - global.sharedData is attached at runtime during app init
  const templateMenu = getMenuTemplate(win, global.sharedData.currentLang)
  menu = Menu.buildFromTemplate(templateMenu)
  Menu.setApplicationMenu(menu)

  win.show()
  if (electronStore.get('isVersion') !== version) {
    createUpdateWindow()
    electronStore.set('isVersion', version)
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on('ready', async () => {
  dbReady = initializeDatabase()
  handleIpcMessages()
  // Install Vue Devtools on development mode
  if (isDevelopment && !process.env.IS_TEST) {
    try {
      const installExtension = require('electron-devtools-installer').default
      await installExtension('iaajmlceplecbljialhhkmedjlpdblhp')
      console.log('Vue Devtools installed successfully')
    } catch (e) {
      console.error('Vue Devtools failed to install:', e)
    }
  }
  createWindow()
})

// Quit when all windows are closed.
app.on('window-all-closed', () => {
  // On macOS it is common for applications and their menu bar
  // to stay active until the user quits explicitly with Cmd + Q
  if (!isMac) {
    beforeAppQuit()
  }
})

app.on('activate', () => {
  // On macOS it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (win === null) {
    createWindow()
  }
})

// Disabled create new window
app.on('web-contents-created', (event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url)
    } else {
      console.log(`Blocked opening of unsafe URL: ${url}`)
    }

    return { action: 'deny' }
  })

  // Only same-document (hash) navigation stays in the app window
  contents.on('will-navigate', (event, url) => {
    if (url.split('#')[0] === contents.getURL().split('#')[0]) {
      return
    }

    event.preventDefault()
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url)
    } else {
      console.log(`Blocked navigation to unsafe URL: ${url}`)
    }
  })
})

// Exit cleanly on request from parent process in development mode.
if (isDevelopment) {
  if (process.platform === 'win32') {
    process.on('message', (data) => {
      if (data === 'graceful-exit') {
        beforeAppQuit()
      }
    })
  } else {
    process.on('SIGTERM', () => {
      beforeAppQuit()
    })
  }
}
