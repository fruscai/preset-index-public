'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, nativeImage } = require('electron');
const { fork } = require('child_process');
const path = require('path');
const fs = require('fs');

const { DEFAULT_ROOTS } = require('./scanner');

let win = null;
let worker = null;

// ---- persisted state -------------------------------------------------------

// Roots and the last index live in the app's own data folder, so the library is
// there instantly on relaunch instead of rescanning every time.
const stateDir = () => app.getPath('userData');
const rootsFile = () => path.join(stateDir(), 'roots.json');
const indexFile = () => path.join(stateDir(), 'index.json');

function readJSON(file, fallback) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const status = fs.fstatSync(fd);
    if (!status.isFile()) return fallback;
    if (status.mode & 0o077) fs.fchmodSync(fd, 0o600);
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } catch {
    return fallback;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function writeJSON(file, data) {
  const parent = path.dirname(file);
  let temporary;
  try {
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    temporary = fs.mkdtempSync(path.join(parent, '.preset-index-'));
    const next = path.join(temporary, 'state.json');
    fs.writeFileSync(next, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    // Same-filesystem rename keeps the previous index usable after a failed write.
    fs.renameSync(next, file);
  } catch {
    console.error('Could not save local preset index state.');
  } finally {
    try {
      if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
    } catch {
      console.error('Could not remove temporary preset index state.');
    }
  }
}

function getRoots() {
  const roots = readJSON(rootsFile(), []);
  return Array.isArray(roots) ? roots : [];
}
const setRoots = (roots) => writeJSON(rootsFile(), roots);

// ---- window ----------------------------------------------------------------

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 720,
    minHeight: 480,
    center: true,
    // Hold the window back until the first paint, then show it and take focus.
    // Without this it can end up drawn on whichever Space was active, or on
    // no Space at all, leaving a running process with no visible window.
    show: false,
    backgroundColor: '#0e0e11',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 20 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
    app.focus({ steal: true });
  });

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('window failed to load:', code, desc);
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (worker) worker.kill();
  if (process.platform !== 'darwin') app.quit();
});

// ---- state and folders -----------------------------------------------------

ipcMain.handle('state:get', () => {
  const cached = readJSON(indexFile(), null);
  return {
    roots: getRoots(),
    home: app.getPath('home'),
    items: cached ? cached.items : null,
    scannedAt: cached ? cached.scannedAt : null,
    stats: cached ? cached.stats : null,
  };
});

ipcMain.handle('folders:add', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Add folders to scan',
    properties: ['openDirectory', 'multiSelections', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths.length) return getRoots();

  const roots = getRoots();
  for (const p of res.filePaths) {
    if (!roots.includes(p)) roots.push(p);
  }
  setRoots(roots);
  return roots;
});

ipcMain.handle('folders:remove', (_e, root) => {
  const roots = getRoots().filter((r) => r !== root);
  setRoots(roots);
  return roots;
});

ipcMain.handle('folders:reset', () => {
  const roots = DEFAULT_ROOTS.slice();
  setRoots(roots);
  return roots;
});

// ---- scanning --------------------------------------------------------------

ipcMain.handle('scan:start', () => {
  if (worker) return { started: false, reason: 'A scan is already running.' };

  const roots = getRoots();
  if (!roots.length) return { started: false, reason: 'Choose at least one folder to scan.' };
  worker = fork(path.join(__dirname, 'scan-worker.js'), [], { stdio: 'ignore' });

  worker.on('message', (msg) => {
    if (!win || win.isDestroyed()) return;

    if (msg.type === 'progress') {
      win.webContents.send('scan:progress', msg);
    } else if (msg.type === 'done') {
      const payload = { items: msg.items, stats: msg.stats, scannedAt: new Date().toISOString() };
      writeJSON(indexFile(), payload);
      win.webContents.send('scan:done', payload);
      worker.kill();
      worker = null;
    } else if (msg.type === 'error') {
      win.webContents.send('scan:error', msg.message);
      worker.kill();
      worker = null;
    }
  });

  worker.on('error', (err) => {
    if (win && !win.isDestroyed()) win.webContents.send('scan:error', err.message);
    worker = null;
  });

  worker.send({ type: 'scan', roots });
  return { started: true, roots };
});

// ---- row actions -----------------------------------------------------------

ipcMain.handle('reveal', (_e, p) => {
  shell.showItemInFolder(p);
});

ipcMain.handle('copy', (_e, text) => {
  clipboard.writeText(text);
});

// Dragging a row out of the window drops the real file into Live, Kontakt,
// Finder, or anywhere else that accepts a file. macOS refuses an empty drag
// icon, so build a small solid swatch rather than shipping an image file.
let dragIcon = null;
function getDragIcon() {
  if (dragIcon) return dragIcon;
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    buf[i * 4 + 0] = 0x3f; // B
    buf[i * 4 + 1] = 0xd2; // G
    buf[i * 4 + 2] = 0xff; // R
    buf[i * 4 + 3] = 0xdd; // A
  }
  dragIcon = nativeImage.createFromBitmap(buf, { width: size, height: size });
  return dragIcon;
}

ipcMain.on('drag', (event, filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return;
  event.sender.startDrag({ file: filePath, icon: getDragIcon() });
});
