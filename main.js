const { app, BrowserWindow, ipcMain, Notification, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const dgram = require('dgram');
const net = require('net');
const os = require('os');

const APP_ID = 'com.schukuk.otomasyon';
const UDP_PORT = 41234;
const TCP_PORT = 41235;

let mainWindow;
let splashWindow;
let udpSocket;
let tcpServer;

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

function createWindows() {
  splashWindow = new BrowserWindow({
    width: 800,
    height: 450,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    center: true,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  splashWindow.loadFile('splash.html');
  splashWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.show();
    }
  });

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0f172a',
    title: 'SC Hukuk Otomasyonu',
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');
}

function openMainWindow() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.close();
    splashWindow = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
  }
}

function sendToRenderer(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send(channel, data);
  }
}

function triggerNativeNotification(title, body) {
  try {
    if (Notification.isSupported()) {
      const notif = new Notification({
        title: title || 'SC Hukuk Otomasyonu',
        body: body || '',
        silent: false
      });
      notif.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
      });
      notif.show();
      return true;
    }
  } catch (err) {
    console.error('Bildirim hatası:', err);
  }
  return false;
}

function setupAutoUpdater() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    sendToRenderer('update-status', { state: 'checking', message: 'GitHub güncellemeleri kontrol ediliyor...' });
  });

  autoUpdater.on('update-available', (info) => {
    sendToRenderer('update-status', {
      state: 'available',
      version: info.version,
      notes: typeof info.releaseNotes === 'string' ? info.releaseNotes : '',
      message: `Yeni sürüm bulundu: v${info.version}`
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    sendToRenderer('update-status', {
      state: 'up-to-date',
      version: info.version,
      message: `Uygulama güncel (v${info.version}).`
    });
  });

  autoUpdater.on('download-progress', (progress) => {
    sendToRenderer('update-status', {
      state: 'downloading',
      percent: Math.round(progress.percent),
      message: `Güncelleme indiriliyor: %${Math.round(progress.percent)}`
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    sendToRenderer('update-status', {
      state: 'downloaded',
      version: info.version,
      message: `v${info.version} indirildi. Kurmak için yeniden başlatın.`
    });
  });

  autoUpdater.on('error', (err) => {
    sendToRenderer('update-status', {
      state: 'error',
      message: `Güncelleme hatası: ${err.message}`
    });
  });
}

function startNetworkServices() {
  udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  udpSocket.on('message', (msg, rinfo) => {
    try {
      const data = JSON.parse(msg.toString());
      const myIp = getLocalIP();
      if (data.type === 'DISCOVER_PING' && rinfo.address !== myIp) {
        const reply = JSON.stringify({
          type: 'DISCOVER_PONG',
          name: data.profileName || os.hostname(),
          hostname: os.hostname(),
          ip: myIp
        });
        udpSocket.send(reply, rinfo.port, rinfo.address);
      } else if (data.type === 'DISCOVER_PONG' && rinfo.address !== myIp) {
        sendToRenderer('device-found', {
          name: data.name || data.hostname,
          ip: rinfo.address
        });
      }
    } catch (_) {}
  });

  udpSocket.on('error', (err) => {
    sendToRenderer('network-error', 'UDP Hatası: ' + err.message);
  });

  udpSocket.bind(UDP_PORT, () => {
    try {
      udpSocket.setBroadcast(true);
    } catch (_) {}
  });

  tcpServer = net.createServer((socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      while (buffer.includes('<<EOF_SC>>')) {
        const idx = buffer.indexOf('<<EOF_SC>>');
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + '<<EOF_SC>>'.length);
        try {
          const payload = JSON.parse(raw);
          sendToRenderer('network-message', payload);
        } catch (_) {}
      }
    });
    socket.on('error', () => {});
  });

  tcpServer.on('error', (err) => {
    sendToRenderer('network-error', 'TCP Sunucu Hatası: ' + err.message);
  });

  tcpServer.listen(TCP_PORT, '0.0.0.0');
}

app.whenReady().then(() => {
  createWindows();
  startNetworkServices();
  if (app.isPackaged) {
    setupAutoUpdater();
  }
});

ipcMain.on('splash-complete', () => {
  openMainWindow();
});

ipcMain.handle('check-for-updates', async () => {
  if (!app.isPackaged) {
    return { ok: false, message: 'Geliştirme modunda güncelleme denetlenmez; kurulu Setup (.exe) sürümünde çalışır.' };
  }
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
});

ipcMain.handle('download-update', async () => {
  if (!app.isPackaged) return { ok: false };
  try {
    await autoUpdater.downloadUpdate();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
});

ipcMain.on('install-update-now', () => {
  if (app.isPackaged) {
    autoUpdater.quitAndInstall(false, true);
  }
});

ipcMain.on('scan-network', (event, { profileName } = {}) => {
  if (!udpSocket) return;
  const message = JSON.stringify({
    type: 'DISCOVER_PING',
    name: os.hostname(),
    profileName: profileName || os.hostname()
  });
  udpSocket.send(message, 0, message.length, UDP_PORT, '255.255.255.255', (err) => {
    if (err) event.sender.send('network-error', 'Tarama hatası: ' + err.message);
  });
});

ipcMain.on('send-to-peer', (event, { ip, payload }) => {
  const client = new net.Socket();
  client.setTimeout(5000);

  client.connect(TCP_PORT, ip, () => {
    client.write(JSON.stringify(payload) + '<<EOF_SC>>');
    client.end();
    event.sender.send('network-sent', { ip, id: payload.id || null });
  });

  client.on('timeout', () => {
    client.destroy();
    event.sender.send('network-error', `${ip} adresine bağlanılamadı (zaman aşımı).`);
  });

  client.on('error', (err) => {
    event.sender.send('network-error', `Gönderim hatası (${ip}): ${err.message}`);
  });
});

ipcMain.handle('show-notification', async (event, { title, body }) => {
  const shown = triggerNativeNotification(title, body);
  return { shown, supported: Notification.isSupported() };
});

ipcMain.handle('select-pdfs', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF Dosyaları', extensions: ['pdf'] }]
  });
  if (result.canceled) return [];
  return result.filePaths.map((p) => ({
    id: Date.now() + '-' + Math.random().toString(36).slice(2, 7),
    name: path.basename(p),
    path: p
  }));
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
