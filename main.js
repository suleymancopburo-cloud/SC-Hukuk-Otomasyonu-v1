const { app, BrowserWindow, ipcMain, Notification, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const dgram = require('dgram');
const net = require('net');
const os = require('os');
const fs = require('fs');
const https = require('https');
const http = require('http');

const APP_ID = 'com.schukuk.otomasyon';
const UDP_PORT = 41234;
const TCP_PORT = 41235;

const DEFAULT_DECEASED_SOURCES = [
  { name: 'Karaman MEBİS', url: 'http://web.karaman.bel.tr:571/Mebis/VefatListesi.aspx' },
  { name: 'Karaman Son Dakika', url: 'https://www.karamansondakka.com/vefat-edenler/' },
  { name: 'Karaman Postası', url: 'https://www.karamanpostasi.com/vefat-edenler' },
  { name: 'Karaman Benim', url: 'https://karamanbenim.com/vefat' },
  { name: 'Karaman Haber', url: 'https://www.karamanhaber.com/bugun-3-hemsehrimiz-defnedildi' },
  { name: 'Karaman Gündem', url: 'https://www.karamangundem.com/kmu-rektor-yardimcisi-uysalin-aci-gunu/473945' }
];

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
    width: 1360,
    height: 860,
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

function openMainWindow(targetPage = 'anamenu') {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.close();
    splashWindow = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    sendToRenderer('navigate-page', targetPage);
  }
}

function sendToRenderer(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send(channel, data);
  }
}

function triggerNativeNotification(title, body, targetPage = 'anamenu') {
  try {
    if (Notification.isSupported()) {
      const notif = new Notification({
        title: title || 'SC Hukuk Otomasyonu',
        body: body || '',
        silent: false
      });
      notif.on('click', () => {
        openMainWindow(targetPage || 'anamenu');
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

function fetchUrlText(targetUrl) {
  return new Promise((resolve, reject) => {
    const client = targetUrl.startsWith('https://') ? https : http;
    const req = client.get(targetUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 SC-Hukuk-Otomasyonu' },
      timeout: 12000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(fetchUrlText(new URL(res.headers.location, targetUrl).toString()));
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Zaman aşımı')); });
    req.on('error', reject);
  });
}

async function extractPdfText(pdfPath) {
  const buf = fs.readFileSync(pdfPath);
  try {
    const pdfParse = require('pdf-parse');
    const parsed = await pdfParse(buf);
    if (parsed && parsed.text) return parsed.text;
  } catch (_) {}
  const raw = buf.toString('latin1');
  const matches = raw.match(/[A-Za-zÇçĞğİıÖöŞşÜü\s]{3,}/g) || [];
  return matches.join(' ');
}

function normalizeTr(str) {
  return (str || '')
    .toLowerCase()
    .replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's')
    .replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractNamesFromText(text) {
  const candidates = new Set();
  const lines = (text || '').split(/\r?\n/);
  const nameRegex = /\b([A-ZÇĞİÖŞÜ][a-zçğıöşü]{1,})\s+([A-ZÇĞİÖŞÜ][a-zçğıöşü]{1,})\b/g;

  for (const line of lines) {
    let m;
    while ((m = nameRegex.exec(line)) !== null) {
      const full = `${m[1]} ${m[2]}`.trim();
      if (!/^(Sayfa|Tarih|Tutar|Dosya|Borclu|Borçlu|Vefat|Ilan|İlan|No)$/i.test(m[1])) {
        candidates.add(full);
      }
    }
  }
  return Array.from(candidates);
}

function stripHtml(html) {
  return (html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

app.whenReady().then(() => {
  createWindows();
  startNetworkServices();
  if (app.isPackaged) {
    setupAutoUpdater();
  }
});

ipcMain.on('splash-complete', () => {
  openMainWindow('anamenu');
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

ipcMain.handle('show-notification', async (_event, { title, body, targetPage }) => {
  const shown = triggerNativeNotification(title, body, targetPage || 'anamenu');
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

ipcMain.handle('select-single-pdf', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'PDF Dosyaları', extensions: ['pdf'] }]
  });
  if (result.canceled || !result.filePaths.length) return null;
  const p = result.filePaths[0];
  const text = await extractPdfText(p);
  const names = extractNamesFromText(text);
  return { name: path.basename(p), path: p, names, count: names.length };
});

ipcMain.handle('check-deceased-sources', async (_event, { urls, names, manualNames }) => {
  const pool = Array.from(
    new Set([...(names || []), ...(manualNames || [])].map(s => s.trim()).filter(Boolean))
  );
  if (!pool.length) {
    return { ok: false, message: 'PDF veya manuel listede kontrol edilecek isim bulunamadı.' };
  }

  const sources = (Array.isArray(urls) && urls.length ? urls : DEFAULT_DECEASED_SOURCES.map(x => x.url))
    .map(u => (typeof u === 'string' ? u.trim() : ''))
    .filter(u => u.startsWith('http'));

  const matches = [];
  const errors = [];
  let checkedSources = 0;

  for (const url of sources) {
    try {
      const html = await fetchUrlText(url);
      checkedSources++;
      const plain = stripHtml(html);
      const normPlain = normalizeTr(plain);

      for (const fullName of pool) {
        const normName = normalizeTr(fullName);
        if (normName.length < 4 || !normPlain.includes(normName)) continue;

        const idx = normPlain.indexOf(normName);
        const windowText = plain.slice(Math.max(0, idx - 140), Math.min(plain.length, idx + normName.length + 160));
        const ageMatch = windowText.match(/(?:yaş[ıi]?[:\s]*(\d{1,3})|\((\d{1,3})\)|(\d{1,3})\s*yaşında)/i);
        const age = ageMatch ? (ageMatch[1] || ageMatch[2] || ageMatch[3]) : 'Bilinmiyor';
        const sourceLabel = DEFAULT_DECEASED_SOURCES.find(s => s.url === url)?.name || new URL(url).hostname;

        matches.push({
          id: `${normName}-${age}-${sourceLabel}`,
          name: fullName,
          age,
          sourceName: sourceLabel,
          sourceUrl: url,
          detectedAt: new Date().toLocaleString('tr-TR')
        });
      }
    } catch (err) {
      errors.push(`${new URL(url).hostname}: ${err.message}`);
    }
  }

  return { ok: true, matches, checkedCount: pool.length, checkedSources, errors };
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
