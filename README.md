# Preset Index

Search every preset on your drives from one window. Kontakt, Ableton, Serum, FabFilter, Valhalla,
any VST or AU that writes presets as files.

Local only. The scanner reads preset files without modifying them. The app saves selected folders and index metadata to its local application data directory.

## Why

No DAW browser searches across all preset formats at once, and there is no convention for where
presets live. FabFilter uses Documents. Soundtoys uses `/Users/Shared`. Valhalla uses three folders.
`/Library/Audio/Presets` holds Serum, u-he, UAD and Softube, and is a different folder from
`~/Library/Audio/Presets`.

So the formats and the places to look are data in `src/registry.json`. Adding a plugin is one line.

## Run from source

This is a macOS-oriented Electron project. Install Node.js and npm (a supported LTS version is recommended), then run:

```sh
git clone https://github.com/fruscai/preset-index-public.git
cd preset-index-public
npm ci
npm start
```

The lockfile provides dependencies for the source checkout. These setup commands have not been executed in this documentation review. There is no automated test script or downloadable release in the repository.

On first launch, choose the folders to scan. The index saves to `~/Library/Application Support/preset-index/`,
so later launches open straight into the list. The Defaults button adds the predefined locations when selected.

`npm run dist` builds a double-clickable app. Not run yet, treat as untested.

## Use

Type to search. Words match name, filename, product, category or path, in any order.

Click a column header to sort, click again to reverse.

Name is cleaned for display. Filename shows the original file name.

Drag a row into Live, Kontakt or Finder and it drops the real file. Double-click reveals in Finder.
Cmd-C copies the path. Escape clears the search.

## Locked Kontakt libraries

Libraries carrying a `.nicnt` file are copy protected. The `.nki` is on disk, but Kontakt only opens
it from its own Libraries tab, so dragging one does nothing.

## Duplicates

Compared by content, so a renamed copy is still caught. Unique sizes are skipped, a hash of the
first 128 KB settles most of the rest, and only survivors are read in full. The counts depend on the folders you select. Nothing is deleted.

## Files

`src/main.js` window, folder picker, reveal, drag out, saved state.
`src/scanner.js` walks folders, identifies presets, works out products, flags locks, finds duplicates.
`src/scan-worker.js` runs the scan in its own process.
`src/renderer.js` search, filter, sort, list.
`src/index.html` layout.
`src/registry.json` formats and search paths.

## Limits

Product names are guessed from folder shape. Vendor folders run vendor, product, category. Sample
libraries put the product directly above `Instruments` or `Presets`. Anything following neither
shape falls back to the folder nearest the file, and that guess is sometimes wrong.

UAD stores settings inside its own system rather than on disk, so those cannot be indexed at all.

## Contributing

Check the scanner and worker before starting Electron. Use a small disposable preset folder with two files of the same name in separate subfolders. Report which rows appear and whether each opens the correct location. These syntax checks do not launch the app.

From the repository root, run the following check in a POSIX shell.

```sh
node --check src/scanner.js && node --check src/scan-worker.js && node --check src/main.js
```
