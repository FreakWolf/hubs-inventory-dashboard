# Hubs Inventory Adjustment Dashboard

A desktop application built with Electron + React for querying and filtering large inventory adjustment CSV files (1 crore+ rows) with instant search.

## Features

- **Auto-loads from network path** — Automatically picks up the daily CSV from `\\ant.amazon.com\Dept-as\IN-SR\all-channels\Rohit\adjustmentsummery`
- **Smart caching** — Copies the file locally once, skips re-copy if file hasn't changed
- **In-memory ISBN index** — Builds a HashMap index on startup for instant lookups
- **Instant search** — After initial indexing, ISBN searches return results in < 1 second
- **Excel-like multi-select filters** — Checkbox dropdowns in column headers to filter by warehouse, reason code, month, year, etc.
- **Live filtering** — Column filters update results instantly without re-scanning
- **CSV export** — Export filtered results to a new CSV file
- **Portable** — No installation required, runs on any Windows 64-bit machine

## Screenshots

The app has a clean light-mode UI with:
- ISBN input bar at the top
- Stats showing loaded rows, filtered rows, and page info
- Data table with multi-select filter dropdowns in each column header
- Pagination for large result sets

## How It Works

1. **On startup**: App finds the CSV on the network share, copies it locally (with progress bar), then builds an in-memory index mapping each ISBN/ASIN to its rows
2. **On search**: Looks up ISBNs in the pre-built index — instant results
3. **Live filters**: Once data is loaded, column filters (warehouse, reason_code, etc.) work instantly in the browser using the loaded dataset
4. **Caching**: If the network file hasn't changed (same size + date), the local copy is reused on next launch — only re-indexes (~20-30 sec)

## Tech Stack

- **Electron** — Desktop app framework
- **React** — UI
- **Node.js streams** — Efficient CSV parsing without loading entire file into memory during indexing
- **In-memory HashMap** — ISBN-to-rows index for O(1) lookups

## Project Structure

```
inventory-dashboard/
├── main.js              # Electron main process (file handling, indexing, IPC)
├── preload.js           # Context bridge (secure IPC between main & renderer)
├── package.json         # Dependencies and build config
├── .gitignore
└── renderer/
    ├── package.json     # React dependencies
    ├── public/
    │   └── index.html
    └── src/
        ├── App.js       # Main UI component
        ├── index.js     # React entry point
        └── index.css    # Styles
```

## Setup for Development

### Prerequisites
- Node.js v18+

### Install dependencies
```bash
npm run install:all
```

### Run in development mode
```bash
# Terminal 1: Start React dev server
npm run react:dev

# Terminal 2: Start Electron
npm start
```

### Build portable .exe
```bash
# Build React
cd renderer && npm run build && cd ..

# Package as portable Windows app
npx electron-packager . "Hubs Inventory Adjustment Dashboard" --platform=win32 --arch=x64 --out=dist --overwrite --ignore="renderer/src" --ignore="renderer/public" --ignore="renderer/node_modules"
```

The output will be in `dist/Hubs Inventory Adjustment Dashboard-win32-x64/`.

## Usage

1. Double-click `Hubs Inventory Adjustment Dashboard.exe`
2. Wait for initial load (copies from network + indexes — ~3-5 min first time, ~20-30 sec after that)
3. Enter ISBN(s) in the input bar (comma separated) and click **Load Data**
4. Use the **dropdown filters** in column headers to narrow down results
5. Click **Export** to save filtered data as CSV

## Requirements for End Users

- Windows 10/11 (64-bit)
- Network access to `\\ant.amazon.com\Dept-as\IN-SR\all-channels\Rohit\`
- ~2-3 GB free RAM (for indexing 1 crore rows)

## Data Source

The app reads from:
```
\\ant.amazon.com\Dept-as\IN-SR\all-channels\Rohit\adjustmentsummery.csv
```

This file is generated daily by an automated SQL query that pulls inventory adjustment data from `andes.AFTBI_DDL.D_INVENTORY_ADJUSTMENT_ITEMS_P3P_View`.

### Columns
| Column | Description |
|--------|-------------|
| processed_year | Year of the adjustment |
| processed_month | Month of the adjustment |
| warehouse_id | Hub/warehouse code |
| isbn | ASIN/ISBN identifier |
| source_item_id | Source item ID |
| inventory_owner_group_id | Owner group |
| reason_code | Adjustment reason code |
| quantity | Quantity adjusted |

## License

MIT
