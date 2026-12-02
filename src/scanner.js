'use strict';

// Walks folders and catalogues every preset, patch and instrument file it finds.
// Runs inside scan-worker.js, in its own process, so a slow drive cannot freeze
// the window.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const HOME = os.homedir();

// What counts as a preset, and where vendors hide them, both come from
// registry.json. The notes at the top of that file explain the layout.
// Supporting a new plugin should mean editing data, not editing this file.
const REGISTRY = JSON.parse(fs.readFileSync(path.join(__dirname, 'registry.json'), 'utf8'));

const expand = (p) => (p.startsWith('~') ? path.join(HOME, p.slice(1)) : p);

// Extension -> { format, host, vendor }. `host` is the thing that opens it.
const KINDS = {};
for (const f of REGISTRY.formats) {
  if (!f.ext) continue;   // disabled in registry.json
  KINDS[f.ext.toLowerCase()] = { format: f.format, host: f.host, vendor: f.vendor };
}

const DEFAULT_ROOTS = [
  path.join(HOME, 'Music'),
  path.join(HOME, 'Documents'),
  path.join(HOME, 'Desktop'),
  path.join(HOME, 'Library/Application Support/u-he'),
  path.join(HOME, 'Library/Application Support/Native Instruments'),
  // Vendor locations from the registry. Several sit outside the home folder
  // entirely. /Library/Audio/Presets alone holds Serum, u-he, UAD and Softube.
  ...REGISTRY.searchPaths.map((s) => expand(s.path)),
].filter((p, i, all) => all.indexOf(p) === i);

// A .nicnt file marks a Native Instruments "powered by Kontakt" library. Every
// instrument under it is copy-protected: the .nki is on disk but Kontakt will
// only open it from its own Libraries tab, so dragging one anywhere fails.
// Worth flagging rather than hiding. You own them, they just cannot be loaded
// this way.
const LOCK_MARKER = REGISTRY.lockedLibraryMarker.file;

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.Trash', '.Spotlight-V100', '.fseventsd',
  '.DocumentRevisions-V100', '.TemporaryItems', 'Backups.backupdb',
  '.dropbox.cache', 'Cache', 'Caches',
]);

// Nearly every library has the same shape: a folder named for the product,
// containing a generic "Instruments" or "Presets" folder. So the product name
// is the segment just before that marker. ".../Spitfire Audio - Symphonic
// Strings/Instruments/00. Violins I/x.nki" gives the Spitfire library rather
// than whatever top-level folder the scan started from.
const MARKER = /^(instruments?|presets?|patches|multis|snapshots|banks|programs)$/i;
const GENERIC = /^(library|libraries|content|user|factory|audio|data|files)$/i;

// Roots that vendors own, laid out as <root>/<Vendor>/<Product>/<categories…>.
// /Library/Audio/Presets/FabFilter/FabFilter Timeless 2/Basic/x.ffp should give
// the product, not "Basic". The deepest folder in a vendor tree is a category,
// and category names are generic musical words that read like product names.
const VENDOR_ROOTS = new Set(
  REGISTRY.searchPaths
    .filter((s) => /Audio\/Presets$/.test(s.path))
    .map((s) => expand(s.path))
);

// Which product a preset belongs to: "FabFilter Timeless 2", "Spitfire Audio -
// Symphonic Strings". Distinct from the category folders underneath it.
function productOf(root, filePath) {
  const rel = path.relative(root, path.dirname(filePath));
  if (!rel || rel.startsWith('..')) return path.basename(root);
  const parts = rel.split(path.sep).filter(Boolean);

  if (VENDOR_ROOTS.has(root)) {
    // <Vendor>/<Product>/... with the vendor as a fallback for loose presets.
    const named = parts.filter((p) => !MARKER.test(p) && !GENERIC.test(p));
    return named[1] || named[0] || parts[0] || path.basename(root);
  }

  // Library layout: the folder just above Instruments/ or Presets/.
  for (let i = parts.length - 1; i > 0; i--) {
    if (MARKER.test(parts[i]) && !MARKER.test(parts[i - 1])) return parts[i - 1];
  }
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!MARKER.test(parts[i]) && !GENERIC.test(parts[i])) return parts[i];
  }
  return parts[0] || path.basename(root);
}

// The folder a preset actually sits in, such as "Basic" or "Dance". Useful as a
// category and useless as a product name, so it gets its own field.
function categoryOf(root, filePath) {
  const rel = path.relative(root, path.dirname(filePath));
  if (!rel || rel.startsWith('..')) return '';
  const parts = rel.split(path.sep).filter(Boolean);
  const last = parts[parts.length - 1];
  return !last || MARKER.test(last) || GENERIC.test(last) ? '' : last;
}

// Preset names carry a lot of packaging: "01. ", pack prefixes like
// "MA_DUSK_", underscores standing in for spaces. Strip the packaging for
// display and keep the filename intact for finding the file again.
function cleanName(base) {
  let s = base;

  // Leading index with an explicit separator: "01. ", "3 - ", "12) ", "07_".
  s = s.replace(/^\d{1,3}\s*[.)\-_]\s*/, '');

  // Pack prefixes: runs of SHOUTY_TOKENS_ at the start, e.g. "MA_DUSK_Bass…".
  s = s.replace(/^(?:[A-Z0-9]{2,}_){1,3}/, '');

  s = s.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return s || base;
}

// "Serum 2 Presets" is a folder name; the product is "Serum 2". Library names
// like "Kontakt Factory Library" are left alone, because that is their name.
function cleanProduct(name) {
  return name
    .replace(/^[\s\-_.]+/, '')
    // Packs are often shipped pre-numbered for sort order: "01 Real Places".
    // A digit run only counts as an index if a separator follows it, so names
    // like "8Dio Liberis" survive intact.
    .replace(/^\d{1,3}[\s.)\-_]+/, '')
    .replace(/\s+(Presets?|Patches|Banks)$/i, '')
    .trim() || name;
}

function walk(dir, onFile, stats, locked) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    stats.unreadable++;
    return;
  }

  // The marker sits at the root of a protected library, so everything below
  // this point inherits it.
  if (!locked && entries.some((e) => e.isFile() && e.name.endsWith(LOCK_MARKER))) {
    locked = true;
    stats.lockedLibraries++;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      // Kontakt libraries bury thousands of .wav files beside the instruments;
      // there is nothing to index in there.
      if (/^samples?$/i.test(entry.name)) continue;
      walk(full, onFile, stats, locked);
    } else if (entry.isFile()) {
      stats.seen++;
      const ext = path.extname(entry.name).toLowerCase();
      if (KINDS[ext]) onFile(full, ext, locked);
    }
  }
}

// onProgress({ root, found, seen }) is called as each root finishes.
function scan(roots, onProgress) {
  const items = [];
  const stats = { seen: 0, unreadable: 0, missing: [], lockedLibraries: 0, locked: 0 };

  for (const root of roots) {
    if (!fs.existsSync(root)) {
      stats.missing.push(root);
      continue;
    }
    walk(root, (full, ext, locked) => {
      let size = 0, mtime = 0;
      try {
        const st = fs.statSync(full);
        size = st.size;
        mtime = st.mtimeMs;
      } catch { /* file vanished mid-scan */ }
      items.push({
        n: cleanName(path.basename(full, path.extname(full))),
        fn: path.basename(full),
        p: full,
        e: ext,
        f: KINDS[ext].format,
        h: KINDS[ext].host,
        v: KINDS[ext].vendor,
        l: cleanProduct(productOf(root, full)),
        c: categoryOf(root, full),
        s: size,
        m: Math.round(mtime),
      });
      if (locked) {
        items[items.length - 1].x = 1;
        stats.locked++;
      }
    }, stats, false);

    if (onProgress) onProgress({ root, found: items.length, seen: stats.seen });
  }

  items.sort((a, b) => a.n.localeCompare(b.n, undefined, { sensitivity: 'base' }));
  return { items, stats };
}

// ---- duplicates ------------------------------------------------------------

// Two files are the same file if their bytes match. Hashing every indexed file
// is wasteful, so narrow it in stages: files of a unique size cannot have a twin,
// and among the rest a hash of the first chunk settles nearly every case. Only
// the survivors get read in full.

const HEAD_BYTES = 128 * 1024;

function hashFile(file, limit) {
  const hash = crypto.createHash('sha1');
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = limit || fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, 1024 * 1024));
    let read = 0;
    while (read < size) {
      const got = fs.readSync(fd, buf, 0, Math.min(buf.length, size - read), read);
      if (got <= 0) break;
      hash.update(buf.subarray(0, got));
      read += got;
    }
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already gone */ }
  }
}

function groupBy(list, keyOf) {
  const map = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (key === null || key === undefined) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

// Tags each duplicated item with a group id `g`, and returns a summary. Items
// with no twin are left untouched.
function findDuplicates(items, onProgress) {
  const bySize = groupBy(items.filter((it) => it.s > 0), (it) => it.s);

  const candidates = [];
  for (const group of bySize.values()) {
    if (group.length > 1) candidates.push(group);
  }

  let checked = 0;
  const confirmed = [];

  for (const group of candidates) {
    // Same size but a different first chunk means it is not the same file.
    for (const sameHead of groupBy(group, (it) => hashFile(it.p, HEAD_BYTES)).values()) {
      if (sameHead.length < 2) continue;

      // Small enough that the head hash already read all of it.
      if (sameHead[0].s <= HEAD_BYTES) {
        confirmed.push(sameHead);
        continue;
      }
      for (const sameFull of groupBy(sameHead, (it) => hashFile(it.p)).values()) {
        if (sameFull.length > 1) confirmed.push(sameFull);
      }
    }
    checked += group.length;
    if (onProgress) onProgress({ checked, total: candidates.reduce((n, g) => n + g.length, 0) });
  }

  let copies = 0;
  let reclaimable = 0;
  confirmed.forEach((group, i) => {
    // Oldest copy first, so the one to keep is at the top of each group.
    group.sort((a, b) => a.m - b.m);
    for (const it of group) it.g = i;
    copies += group.length - 1;
    reclaimable += group[0].s * (group.length - 1);
  });

  return { groups: confirmed.length, copies, reclaimable };
}

module.exports = { scan, findDuplicates, DEFAULT_ROOTS, KINDS, HOME };
