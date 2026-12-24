const { app, BrowserWindow, ipcMain, Notification, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const dgram = require('dgram');
const net = require('net');
const os = require('os');

let mainWindow;
const UDP_PORT = 41234;
const TCP_PORT = 41235;
let udpSocket;
let tcpServer;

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

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0f172a',
    title: 'SC Hukuk Otomasyonu',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');
}

app.whenReady().then(() => {
  createWindow();
  startNetworkServices();
});

function startNetworkServices() {
  // 1. UDP Dinleyici (Ağdaki diğer cihazları bulmak için)
  udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udpSocket.on('message', (msg, rinfo) => {
    try {
      const data = JSON.parse(msg.toString());
      if (data.type === 'DISCOVER_PING' && rinfo.address !== getLocalIP()) {
        const reply = JSON.stringify({
          type: 'DISCOVER_PONG',
          name: os.hostname(),
          ip: getLocalIP()
        });
        udpSocket.send(reply, rinfo.port, rinfo.address);
      } else if (data.type === 'DISCOVER_PONG' && rinfo.address !== getLocalIP()) {
        mainWindow.webContents.send('device-found', {
          name: data.name,
          ip: rinfo.address
        });
      }
    } catch (e) {}
  });
  udpSocket.bind(UDP_PORT, () => {
    udpSocket.setBroadcast(true);
  });

  // 2. TCP Sunucu (Mesaj ve Dosya almak için)
  tcpServer = net.createServer((socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      if (buffer.includes('<<EOF_SC>>')) {
        const parts = buffer.split('<<EOF_SC>>');
        try {
          const payload = JSON.parse(parts[0]);
          mainWindow.webContents.send('network-message', payload);
        } catch (e) {}
        buffer = parts.slice(1).join('<<EOF_SC>>');
      }
    });
  });
  tcpServer.listen(TCP_PORT, '0.0.0.0');
}

// Ağda cihaz tara
ipcMain.on('scan-network', () => {
  const message = JSON.stringify({ type: 'DISCOVER_PING', name: os.hostname() });
  udpSocket.send(message, 0, message.length, UDP_PORT, '255.255.255.255');
});

// Diğer bilgisayara mesaj veya dosya gönder
ipcMain.on('send-to-peer', (event, { ip, payload }) => {
  const client = new net.Socket();
  client.connect(TCP_PORT, ip, () => {
    client.write(JSON.stringify(payload) + '<<EOF_SC>>');
    client.end();
  });
  client.on('error', (err) => {
    event.sender.send('network-error', err.message);
  });
});

// Masaüstü bildirimi göster
ipcMain.on('show-notification', (event, { title, body }) => {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
});

// Toplu PDF seçme penceresi
ipcMain.handle('select-pdfs', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF Dosyaları', extensions: ['pdf'] }]
  });
  if (result.canceled) return [];
  return result.filePaths.map((p) => ({
    name: path.basename(p),
    path: p
  }));
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
