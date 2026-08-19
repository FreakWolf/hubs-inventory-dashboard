const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const readline = require('readline');

// Disable GPU acceleration
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('disable-software-rasterizer');
app.commandLine.appendSwitch('no-sandbox');

let mainWindow;
let csvFilePath = null;
let csvHeaders = [];
let isbnColumnIndex = -1;
let isbnIndex = null; // Map of ISBN -> array of row objects (built on load)

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const isDev = !app.isPackaged;
  if (isDev) {
    mainWindow.loadURL('http://localhost:3000');
  } else {
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'build', 'index.html'));
  }
}

/**
 * Parse a delimited line handling quoted fields
 */
function parseLine(line, delimiter) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

/**
 * Detect delimiter from header line (comma, tab, or pipe)
 */
function detectDelimiter(headerLine) {
  const tabCount = (headerLine.match(/\t/g) || []).length;
  const commaCount = (headerLine.match(/,/g) || []).length;
  const pipeCount = (headerLine.match(/\|/g) || []).length;

  if (tabCount > commaCount && tabCount > pipeCount) return '\t';
  if (pipeCount > commaCount && pipeCount > tabCount) return '|';
  return ',';
}

let fileDelimiter = ',';

/**
 * Read just the header line and detect delimiter
 */
function loadFileHeaders(filePath) {
  return new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath, { encoding: 'utf-8', highWaterMark: 1024 });
    let headerLine = '';

    stream.on('data', (chunk) => {
      const newlineIdx = chunk.indexOf('\n');
      if (newlineIdx !== -1) {
        headerLine += chunk.slice(0, newlineIdx);
        stream.destroy();
      } else {
        headerLine += chunk;
      }
    });

    stream.on('close', () => {
      headerLine = headerLine.replace(/\r$/, '');
      fileDelimiter = detectDelimiter(headerLine);
      const headers = parseLine(headerLine, fileDelimiter);
      resolve(headers);
    });

    stream.on('error', reject);
  });
}

/**
 * Build an in-memory index: ISBN -> array of parsed row objects.
 * This takes time once but makes all subsequent searches instant.
 * Progress is sent to renderer.
 */
function buildIndex(filePath, headers, isbnIdx) {
  return new Promise((resolve, reject) => {
    isbnIndex = new Map();
    let lineCount = 0;

    const rl = readline.createInterface({
      input: fs.createReadStream(filePath, { encoding: 'utf-8', highWaterMark: 64 * 1024 }),
      crlfDelay: Infinity,
    });

    let isFirstLine = true;

    rl.on('line', (line) => {
      if (isFirstLine) { isFirstLine = false; return; }
      lineCount++;

      const fields = parseLine(line, fileDelimiter);
      const isbn = (fields[isbnIdx] || '').trim().toUpperCase();

      if (!isbn) return;

      if (!isbnIndex.has(isbn)) {
        isbnIndex.set(isbn, []);
      }

      const row = {};
      for (let i = 0; i < headers.length; i++) {
        row[headers[i]] = fields[i] || '';
      }
      isbnIndex.get(isbn).push(row);

      // Send progress every 500k rows
      if (lineCount % 500000 === 0 && mainWindow) {
        mainWindow.webContents.send('index-progress', lineCount);
      }
    });

    rl.on('close', () => {
      resolve({ totalRows: lineCount, uniqueIsbns: isbnIndex.size });
    });

    rl.on('error', reject);
  });
}

/**
 * Search using the pre-built index — instant lookup.
 */
function searchFromIndex(isbns) {
  if (!isbnIndex) return { data: [], capped: false };

  const results = [];
  const MAX_RESULTS = 5000;

  for (const isbn of isbns) {
    const key = isbn.trim().toUpperCase();
    const rows = isbnIndex.get(key);
    if (rows) {
      for (const row of rows) {
        results.push(row);
        if (results.length >= MAX_RESULTS) {
          return { data: results, capped: true };
        }
      }
    }
  }

  return { data: results, capped: false };
}

/**
 * Stream through CSV and find rows matching ISBNs and/or column filters.
 * filters is an object like { "warehouse_id": "HBL5", "reason_code": "M" }
 */
function searchWithFilters(filePath, headers, isbnIndex, isbns, filters) {
  return new Promise((resolve, reject) => {
    const hasIsbnFilter = isbns && isbns.length > 0;
    const isbnSet = hasIsbnFilter ? new Set(isbns.map((i) => i.trim().toUpperCase())) : null;

    // Build column filter map: { columnIndex: filterValue (uppercase) }
    const columnFilters = [];
    if (filters && typeof filters === 'object') {
      for (const [colName, value] of Object.entries(filters)) {
        if (value && value.trim()) {
          const colIdx = headers.findIndex((h) => h === colName);
          if (colIdx !== -1) {
            // Support comma-separated multiple values per filter
            const values = value.split(',').map((v) => v.trim().toUpperCase()).filter((v) => v);
            if (values.length > 0) {
              columnFilters.push({ index: colIdx, values: new Set(values) });
            }
          }
        }
      }
    }

    const hasAnyFilter = hasIsbnFilter || columnFilters.length > 0;
    if (!hasAnyFilter) {
      return resolve({ data: [], scannedRows: 0, capped: false });
    }

    const results = [];
    let lineCount = 0;
    const MAX_RESULTS = 5000;

    const rl = readline.createInterface({
      input: fs.createReadStream(filePath, { encoding: 'utf-8' }),
      crlfDelay: Infinity,
    });

    let isFirstLine = true;

    rl.on('line', (line) => {
      if (isFirstLine) {
        isFirstLine = false;
        return;
      }

      lineCount++;
      const fields = parseLine(line, fileDelimiter);

      // Check ISBN filter
      if (hasIsbnFilter) {
        const isbn = (fields[isbnIndex] || '').trim().toUpperCase();
        if (!isbnSet.has(isbn)) return;
      }

      // Check column filters
      for (const filter of columnFilters) {
        const fieldVal = (fields[filter.index] || '').trim().toUpperCase();
        if (!filter.values.has(fieldVal)) return;
      }

      // Row passed all filters
      const row = {};
      for (let i = 0; i < headers.length; i++) {
        row[headers[i]] = fields[i] || '';
      }
      results.push(row);

      if (results.length >= MAX_RESULTS) {
        rl.close();
      }
    });

    rl.on('close', () => {
      resolve({ data: results, scannedRows: lineCount, capped: results.length >= MAX_RESULTS });
    });

    rl.on('error', reject);
  });
}

/**
 * Export filtered rows to a new CSV file
 */
function exportFilteredCSV(filePath, headers, isbnIndex, isbns, filters, outputPath) {
  return new Promise((resolve, reject) => {
    const hasIsbnFilter = isbns && isbns.length > 0;
    const isbnSet = hasIsbnFilter ? new Set(isbns.map((i) => i.trim().toUpperCase())) : null;

    const columnFilters = [];
    if (filters && typeof filters === 'object') {
      for (const [colName, value] of Object.entries(filters)) {
        if (value && value.trim()) {
          const colIdx = headers.findIndex((h) => h === colName);
          if (colIdx !== -1) {
            const values = value.split(',').map((v) => v.trim().toUpperCase()).filter((v) => v);
            if (values.length > 0) {
              columnFilters.push({ index: colIdx, values: new Set(values) });
            }
          }
        }
      }
    }

    const writeStream = fs.createWriteStream(outputPath, { encoding: 'utf-8' });
    let matchCount = 0;

    writeStream.write(headers.join(',') + '\n');

    const rl = readline.createInterface({
      input: fs.createReadStream(filePath, { encoding: 'utf-8' }),
      crlfDelay: Infinity,
    });

    let isFirstLine = true;

    rl.on('line', (line) => {
      if (isFirstLine) {
        isFirstLine = false;
        return;
      }

      const fields = parseLine(line, fileDelimiter);

      if (hasIsbnFilter) {
        const isbn = (fields[isbnIndex] || '').trim().toUpperCase();
        if (!isbnSet.has(isbn)) return;
      }

      for (const filter of columnFilters) {
        const fieldVal = (fields[filter.index] || '').trim().toUpperCase();
        if (!filter.values.has(fieldVal)) return;
      }

      writeStream.write(line + '\n');
      matchCount++;
    });

    rl.on('close', () => {
      writeStream.end(() => {
        resolve({ outputPath, matchCount });
      });
    });

    rl.on('error', reject);
  });
}

// --- IPC Handlers ---

// Default network file path (fallback)
const NETWORK_PATH_BASE = '\\\\ant.amazon.com\\Dept-as\\IN-SR\\all-channels\\Rohit\\adjustmentsummery';

// Local cache directory
const CACHE_DIR = path.join(os.homedir(), '.hubs-inventory-cache');
if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

const CACHE_META_FILE = path.join(CACHE_DIR, 'meta.json');

function loadCacheMeta() {
  try {
    if (fs.existsSync(CACHE_META_FILE)) return JSON.parse(fs.readFileSync(CACHE_META_FILE, 'utf-8'));
  } catch (e) {}
  return {};
}

function saveCacheMeta(meta) {
  try { fs.writeFileSync(CACHE_META_FILE, JSON.stringify(meta)); } catch (e) {}
}

/**
 * Copy file with progress reporting.
 * Returns the local file path.
 */
function copyWithProgress(src, dest) {
  return new Promise((resolve, reject) => {
    const stat = fs.statSync(src);
    const totalBytes = stat.size;
    let copiedBytes = 0;
    let lastPercent = 0;

    const readStream = fs.createReadStream(src, { highWaterMark: 1024 * 1024 }); // 1MB chunks
    const writeStream = fs.createWriteStream(dest);

    readStream.on('data', (chunk) => {
      copiedBytes += chunk.length;
      const percent = Math.round((copiedBytes / totalBytes) * 100);
      if (percent !== lastPercent) {
        lastPercent = percent;
        if (mainWindow) {
          mainWindow.webContents.send('load-status',
            `Copying file locally... ${percent}% (${Math.round(copiedBytes / 1024 / 1024)}MB / ${Math.round(totalBytes / 1024 / 1024)}MB)`
          );
        }
      }
    });

    readStream.on('error', reject);
    writeStream.on('error', reject);

    writeStream.on('finish', () => resolve(dest));

    readStream.pipe(writeStream);
  });
}

/**
 * Find the network file (try extensions)
 */
function findNetworkFile() {
  const extensions = ['.csv', '.txt', '.tsv', ''];
  for (const ext of extensions) {
    const tryPath = NETWORK_PATH_BASE + ext;
    if (fs.existsSync(tryPath)) return tryPath;
  }
  return null;
}

/**
 * Check if local cache is still valid (same file size and modified date)
 */
function isCacheValid(networkPath) {
  const meta = loadCacheMeta();
  if (!meta.localPath || !meta.networkSize || !meta.networkMtime) return false;
  if (!fs.existsSync(meta.localPath)) return false;

  try {
    const netStat = fs.statSync(networkPath);
    return (
      meta.networkSize === netStat.size &&
      meta.networkMtime === netStat.mtime.toISOString()
    );
  } catch (e) {
    return false;
  }
}

// Auto-load: use cache if valid, otherwise copy from network
async function autoLoadFile() {
  // 1. Find the network file
  const networkPath = findNetworkFile();

  if (!networkPath) {
    return { error: 'Network file not found.\nPath: ' + NETWORK_PATH_BASE + '(.csv/.txt/.tsv)\n\nMake sure you are connected to the network.\nOr click "Open File" to load manually.' };
  }

  // 2. Check if we have a valid local cache
  if (isCacheValid(networkPath)) {
    const meta = loadCacheMeta();
    if (mainWindow) mainWindow.webContents.send('load-status', 'Using cached file. Building index...');
    try {
      return await loadAndIndex(meta.localPath);
    } catch (err) {
      // Cache corrupted, re-copy
    }
  }

  // 3. Copy from network with progress
  try {
    const netStat = fs.statSync(networkPath);
    const ext = path.extname(networkPath) || '.csv';
    const localPath = path.join(CACHE_DIR, 'adjustmentsummery' + ext);

    if (mainWindow) mainWindow.webContents.send('load-status', 'Copying file from network (first time / file updated)...');

    await copyWithProgress(networkPath, localPath);

    // Save cache metadata
    saveCacheMeta({
      localPath,
      networkPath,
      networkSize: netStat.size,
      networkMtime: netStat.mtime.toISOString(),
      cachedAt: new Date().toISOString(),
    });

    if (mainWindow) mainWindow.webContents.send('load-status', 'Building index...');
    return await loadAndIndex(localPath);
  } catch (err) {
    return { error: 'Failed to copy/load file:\n' + err.message + '\n\nClick "Open File" to load manually.' };
  }
}

async function loadAndIndex(filePath) {
  const headers = await loadFileHeaders(filePath);
  isbnColumnIndex = headers.findIndex(
    (h) => h.toLowerCase() === 'isbn' || h.toLowerCase() === 'asin'
  );
  if (isbnColumnIndex === -1) {
    throw new Error('No "isbn" or "asin" column found.\nColumns: ' + headers.join(', '));
  }
  csvFilePath = filePath;
  csvHeaders = headers;

  const indexResult = await buildIndex(filePath, headers, isbnColumnIndex);
  return { columns: headers, filePath, canceled: false, indexed: true, ...indexResult };
}

ipcMain.handle('auto-load', async () => {
  return await autoLoadFile();
});

ipcMain.handle('open-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: 'CSV Files', extensions: ['csv', 'txt', 'tsv'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }

  try {
    if (mainWindow) mainWindow.webContents.send('load-status', 'Building index...');
    const loadResult = await loadAndIndex(result.filePaths[0]);

    // Save as cache so next time it opens fast
    const stat = fs.statSync(result.filePaths[0]);
    saveCacheMeta({
      localPath: result.filePaths[0],
      networkPath: result.filePaths[0],
      networkSize: stat.size,
      networkMtime: stat.mtime.toISOString(),
      cachedAt: new Date().toISOString(),
    });

    return loadResult;
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('query-data', async (event, { isbns, page, pageSize, filters }) => {
  try {
    if (!csvFilePath) return { error: 'No file loaded' };

    if ((!isbns || isbns.length === 0) && (!filters || Object.keys(filters).length === 0)) {
      return { data: [], total: 0, page: 1, pageSize, totalPages: 0 };
    }

    let result;

    // Use index for instant search if available
    if (isbnIndex && isbns && isbns.length > 0) {
      result = searchFromIndex(isbns);
    } else {
      result = await searchWithFilters(csvFilePath, csvHeaders, isbnColumnIndex, isbns, filters);
    }

    // Paginate the results
    const start = (page - 1) * pageSize;
    const end = start + pageSize;
    const pageData = result.data.slice(start, end);
    const total = result.data.length;

    return {
      data: pageData,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      capped: result.capped,
    };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('export-csv', async (event, { isbns, filters }) => {
  if (!csvFilePath) return { error: 'No file loaded' };

  const hasIsbns = isbns && isbns.length > 0;
  const hasFilters = filters && Object.values(filters).some((v) => v && v.trim());
  if (!hasIsbns && !hasFilters) return { error: 'No filters specified for export' };

  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: 'filtered_inventory.csv',
    filters: [{ name: 'CSV Files', extensions: ['csv'] }],
  });

  if (result.canceled) return { canceled: true };

  try {
    const exportResult = await exportFilteredCSV(
      csvFilePath, csvHeaders, isbnColumnIndex, isbns, filters, result.filePath
    );
    return exportResult;
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('get-file-status', () => {
  return { loaded: !!csvFilePath, filePath: csvFilePath };
});

// --- App Lifecycle ---

app.whenReady().then(() => {
  createWindow();
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
