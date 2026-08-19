import React, { useState, useMemo, useRef, useEffect } from 'react';

function App() {
  const [fileInfo, setFileInfo] = useState(null);
  const [columns, setColumns] = useState([]);
  const [allData, setAllData] = useState([]);
  const [columnFilters, setColumnFilters] = useState({}); // { col: Set of selected values }
  const [isbnInput, setIsbnInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [capped, setCapped] = useState(false);
  const [page, setPage] = useState(1);
  const [autoLoadError, setAutoLoadError] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [loadStatus, setLoadStatus] = useState('');
  const pageSize = 100;

  // Auto-load file on startup
  useEffect(() => {
    if (!window.electronAPI) { setInitializing(false); return; }

    // Listen for progress
    window.electronAPI.onLoadStatus((msg) => {
      setLoadStatus(msg);
    });
    window.electronAPI.onIndexProgress((count) => {
      setLoadStatus(`Indexing... ${Number(count).toLocaleString('en-IN')} rows processed`);
    });

    (async () => {
      const result = await window.electronAPI.autoLoad();
      if (result && !result.error && !result.canceled && result.columns) {
        setFileInfo({ path: result.filePath, indexed: result.indexed, totalRows: result.totalRows, uniqueIsbns: result.uniqueIsbns });
        setColumns(result.columns || []);
      } else if (result && result.error) {
        setAutoLoadError(result.error);
      }
      setInitializing(false);
      setLoadStatus('');
    })();
  }, []);

  if (!window.electronAPI) {
    return (
      <div className="app-container">
        <div className="header">
          <div className="header-left">
            <div className="header-logo">📊</div>
            <h1>Hubs Inventory Adjustment Dashboard</h1>
          </div>
        </div>
        <div className="empty-state">
          <div className="empty-icon">⚠️</div>
          <h2>Electron Required</h2>
          <p>Run this app inside Electron: <code>npm start</code></p>
        </div>
      </div>
    );
  }

  const handleOpenFile = async () => {
    setLoading(true);
    try {
      const result = await window.electronAPI.openFile();
      if (result.canceled) { setLoading(false); return; }
      if (result.error) { alert(result.error); setLoading(false); return; }
      setFileInfo({ path: result.filePath });
      setColumns(result.columns || []);
      setAllData([]);
      setCapped(false);
      setColumnFilters({});
      setIsbnInput('');
      setPage(1);
    } catch (err) { alert(err.message); }
    setLoading(false);
  };

  const handleLoadData = async () => {
    const isbns = isbnInput.split(/[\n,]+/).map((s) => s.trim()).filter((s) => s.length > 0);
    if (isbns.length === 0) { alert('Enter at least one ISBN/ASIN to load data.'); return; }

    setLoading(true);
    setCapped(false);
    setColumnFilters({});
    try {
      const result = await window.electronAPI.queryData({ isbns, page: 1, pageSize: 5000, filters: {} });
      if (result.error) { alert(result.error); setLoading(false); return; }
      setAllData(result.data || []);
      setCapped(result.capped || false);
      setPage(1);
    } catch (err) { alert(err.message); }
    setLoading(false);
  };

  const handleClearAll = () => {
    setColumnFilters({});
    setIsbnInput('');
    setAllData([]);
    setCapped(false);
    setPage(1);
  };

  const handleExport = async () => {
    const isbns = isbnInput.split(/[\n,]+/).map((s) => s.trim()).filter((s) => s.length > 0);
    if (isbns.length === 0) { alert('Enter ISBN/ASIN to export.'); return; }
    const filters = {};
    for (const [col, valSet] of Object.entries(columnFilters)) {
      if (valSet && valSet.size > 0) filters[col] = Array.from(valSet).join(',');
    }
    const result = await window.electronAPI.exportCSV({ isbns, filters });
    if (result && !result.canceled && !result.error) {
      alert(`Exported ${result.matchCount.toLocaleString('en-IN')} rows to:\n${result.outputPath}`);
    } else if (result && result.error) { alert(result.error); }
  };

  const formatNumber = (num) => Number(num).toLocaleString('en-IN');

  // Unique values per column
  const uniqueValues = useMemo(() => {
    if (allData.length === 0) return {};
    const result = {};
    const isbnCol = columns.find((c) => c.toLowerCase() === 'isbn' || c.toLowerCase() === 'asin');
    for (const col of columns) {
      if (col === isbnCol) continue;
      const values = new Set();
      for (const row of allData) {
        const val = (row[col] || '').toString().trim();
        if (val) values.add(val);
      }
      result[col] = Array.from(values).sort();
    }
    return result;
  }, [allData, columns]);

  // Live filtering
  const filteredData = useMemo(() => {
    if (allData.length === 0) return [];
    return allData.filter((row) => {
      for (const [col, selectedSet] of Object.entries(columnFilters)) {
        if (!selectedSet || selectedSet.size === 0) continue;
        const cellVal = (row[col] || '').toString().trim();
        if (!selectedSet.has(cellVal)) return false;
      }
      return true;
    });
  }, [allData, columnFilters]);

  const totalPages = Math.ceil(filteredData.length / pageSize);
  const pageData = filteredData.slice((page - 1) * pageSize, page * pageSize);

  const handleFilterToggle = (col, value) => {
    setColumnFilters((prev) => {
      const current = new Set(prev[col] || []);
      if (current.has(value)) current.delete(value);
      else current.add(value);
      return { ...prev, [col]: current };
    });
    setPage(1);
  };

  const handleSelectAll = (col) => {
    const allVals = uniqueValues[col] || [];
    setColumnFilters((prev) => ({ ...prev, [col]: new Set(allVals) }));
    setPage(1);
  };

  const handleDeselectAll = (col) => {
    setColumnFilters((prev) => ({ ...prev, [col]: new Set() }));
    setPage(1);
  };

  // No file loaded
  if (!fileInfo) {
    if (initializing) {
      return (
        <div className="app-container">
          <div className="header">
            <div className="header-left">
              <div className="header-logo">📊</div>
              <h1>Hubs Inventory Adjustment Dashboard</h1>
            </div>
          </div>
          <div className="loading-overlay">
            <div className="spinner"></div>
            <span className="loading-text">{loadStatus || 'Connecting to file...'}</span>
          </div>
        </div>
      );
    }
    return (
      <div className="app-container">
        <div className="header">
          <div className="header-left">
            <div className="header-logo">📊</div>
            <h1>Hubs Inventory Adjustment Dashboard</h1>
          </div>
        </div>
        <div className="empty-state">
          <div className="empty-icon">📂</div>
          <h2>File Not Found</h2>
          {autoLoadError && <p style={{whiteSpace:'pre-line', fontSize:'0.8rem'}}>{autoLoadError}</p>}
          <button className="btn btn-primary" onClick={handleOpenFile} disabled={loading}>
            📁 Open File Manually
          </button>
        </div>
      </div>
    );
  }

  const isbnCol = columns.find((c) => c.toLowerCase() === 'isbn' || c.toLowerCase() === 'asin');
  const activeFilterCount = Object.values(columnFilters).filter((s) => s && s.size > 0).length;

  return (
    <div className="app-container">
      {/* Header */}
      <div className="header">
        <div className="header-left">
          <div className="header-logo">📊</div>
          <h1>Hubs Inventory Adjustment Dashboard</h1>
        </div>
        <div className="header-actions">
          <div className="file-badge">
            <span className="dot"></span>
            <span>{fileInfo.path.split(/[/\\]/).pop()}</span>
          </div>
          <button className="btn btn-secondary" onClick={handleOpenFile} disabled={loading}>
            Change File
          </button>
        </div>
      </div>

      {/* ISBN Load Bar */}
      <div className="load-bar">
        <div className="load-bar-input">
          <label>ISBN / ASIN</label>
          <input
            type="text"
            placeholder="Enter ISBNs (comma separated)..."
            value={isbnInput}
            onChange={(e) => setIsbnInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleLoadData()}
          />
        </div>
        <button className="btn btn-primary" onClick={handleLoadData} disabled={loading}>
          {loading ? '⏳ Loading...' : '▶ Load Data'}
        </button>
        <button className="btn btn-success" onClick={handleExport} disabled={loading || allData.length === 0}>
          📤 Export
        </button>
        <button className="btn btn-danger" onClick={handleClearAll} disabled={loading}>
          ✕ Clear
        </button>
      </div>

      {/* Stats */}
      {allData.length > 0 && (
        <div className="stats-row">
          <div className="stat-pill">
            <span className="stat-pill-label">Loaded:</span>
            <span className="stat-pill-value">{formatNumber(allData.length)}</span>
          </div>
          <div className="stat-pill">
            <span className="stat-pill-label">Showing:</span>
            <span className="stat-pill-value">{formatNumber(filteredData.length)}</span>
          </div>
          <div className="stat-pill">
            <span className="stat-pill-label">Filters:</span>
            <span className="stat-pill-value">{activeFilterCount}</span>
          </div>
          {totalPages > 0 && (
            <div className="stat-pill">
              <span className="stat-pill-label">Page:</span>
              <span className="stat-pill-value">{page}/{totalPages}</span>
            </div>
          )}
          {capped && <div className="stat-pill stat-pill-warn">⚠️ Capped at 5000</div>}
        </div>
      )}

      {/* Loading */}
      {loading && (
        <div className="loading-overlay">
          <div className="spinner"></div>
          <span className="loading-text">Scanning file...</span>
        </div>
      )}

      {/* Data Table with column filter headers */}
      {!loading && allData.length > 0 && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                {columns.map((col) => (
                  <th key={col}>
                    <div className="th-content">
                      <span>{col}</span>
                      {col !== isbnCol && uniqueValues[col] && uniqueValues[col].length > 0 && (
                        <MultiSelectDropdown
                          options={uniqueValues[col]}
                          selected={columnFilters[col] || new Set()}
                          onToggle={(val) => handleFilterToggle(col, val)}
                          onSelectAll={() => handleSelectAll(col)}
                          onDeselectAll={() => handleDeselectAll(col)}
                        />
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pageData.map((row, rowIdx) => (
                <tr key={rowIdx}>
                  {columns.map((col) => (
                    <td key={col}>{row[col] != null ? String(row[col]) : ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Empty states */}
      {!loading && allData.length === 0 && (
        <div className="empty-state">
          <div className="empty-icon">🔍</div>
          <h2>Ready to Search</h2>
          <p>Enter ISBN/ASIN above and click "Load Data"</p>
        </div>
      )}

      {!loading && allData.length > 0 && filteredData.length === 0 && (
        <div className="empty-state">
          <div className="empty-icon">🚫</div>
          <h2>No Matches</h2>
          <p>No rows match your filters. Clear some filters to see data.</p>
        </div>
      )}

      {/* Pagination */}
      {!loading && totalPages > 1 && (
        <div className="pagination">
          <button className="btn btn-secondary" onClick={() => setPage(1)} disabled={page === 1}>First</button>
          <button className="btn btn-secondary" onClick={() => setPage((p) => p - 1)} disabled={page === 1}>Prev</button>
          <span className="page-info">Page {page} of {totalPages}</span>
          <button className="btn btn-secondary" onClick={() => setPage((p) => p + 1)} disabled={page === totalPages}>Next</button>
          <button className="btn btn-secondary" onClick={() => setPage(totalPages)} disabled={page === totalPages}>Last</button>
        </div>
      )}
    </div>
  );
}

// Excel-like multi-select dropdown with checkboxes
function MultiSelectDropdown({ options, selected, onToggle, onSelectAll, onDeselectAll }) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const ref = useRef(null);

  useEffect(() => {
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setIsOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const filtered = search
    ? options.filter((o) => o.toLowerCase().includes(search.toLowerCase()))
    : options;

  const allSelected = selected.size === options.length && options.length > 0;
  const someSelected = selected.size > 0 && selected.size < options.length;

  return (
    <div className="ms-dropdown" ref={ref}>
      <button
        className={`ms-trigger ${selected.size > 0 ? 'ms-active' : ''}`}
        onClick={() => setIsOpen(!isOpen)}
        title={selected.size > 0 ? `${selected.size} selected` : 'Filter'}
      >
        <span className="ms-icon">▼</span>
        {selected.size > 0 && <span className="ms-badge">{selected.size}</span>}
      </button>

      {isOpen && (
        <div className="ms-panel">
          {/* Search */}
          <div className="ms-search">
            <input
              type="text"
              placeholder="Search..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoFocus
            />
          </div>

          {/* Select All / Deselect */}
          <div className="ms-actions">
            <button onClick={onSelectAll} className="ms-action-btn">Select All</button>
            <button onClick={onDeselectAll} className="ms-action-btn">Clear</button>
          </div>

          {/* Options */}
          <div className="ms-options">
            {filtered.map((opt) => (
              <label key={opt} className="ms-option">
                <input
                  type="checkbox"
                  checked={selected.has(opt)}
                  onChange={() => onToggle(opt)}
                />
                <span className="ms-option-text">{opt}</span>
              </label>
            ))}
            {filtered.length === 0 && (
              <div className="ms-empty">No matches</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
