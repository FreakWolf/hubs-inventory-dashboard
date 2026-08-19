const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Auto-load file from default network path
  autoLoad: () => ipcRenderer.invoke('auto-load'),

  // Open file dialog and load CSV into DuckDB
  openFile: () => ipcRenderer.invoke('open-file'),

  // Query data with ISBN filter, column filters, and pagination
  queryData: ({ isbns, page, pageSize, filters }) =>
    ipcRenderer.invoke('query-data', { isbns, page, pageSize, filters }),

  // Export filtered data to CSV
  exportCSV: ({ isbns, filters }) => ipcRenderer.invoke('export-csv', { isbns, filters }),

  // Check if a file is already loaded
  getFileStatus: () => ipcRenderer.invoke('get-file-status'),

  // Listen for progress events
  onLoadStatus: (callback) => ipcRenderer.on('load-status', (_, msg) => callback(msg)),
  onIndexProgress: (callback) => ipcRenderer.on('index-progress', (_, count) => callback(count)),
});
