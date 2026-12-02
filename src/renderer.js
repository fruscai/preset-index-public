'use strict';

const LIMIT = 400;   // rows drawn at once; searching narrows well below this

const COLORS = {
  'Kontakt':      'var(--kontakt)',
  'Ableton Live': 'var(--live)',
  'Serum':        'var(--serum)',
  'Massive':      'var(--massive)',
  'u-he':         'var(--uhe)',
  'VST2 plugin':  'var(--vst2)',
  'VST3 plugin':  'var(--vst3)',
  'Audio Unit':   'var(--au)',
};
const colorOf = (host) => COLORS[host] || 'var(--other)';

// Full format names don't fit the tag; these are what they're called in practice.
const SHORT = {
  'Kontakt instrument': 'NKI',
  'Kontakt multi':      'NKM',
  'Kontakt snapshot':   'SNAP',
  'Live device preset': 'ADV',
  'Live rack':          'ADG',
  'VST2 preset':        'FXP',
  'VST2 bank':          'FXB',
  'VST3 preset':        'VST3',
  'AU preset':          'AU',
  'Serum preset':       'SERUM',
  'Massive patch':      'NMSV',
  'u-he preset':        'U-HE',
};

const $ = (id) => document.getElementById(id);

const el = {
  q: $('q'), rows: $('rows'), hosts: $('hosts'), libs: $('libs'), folders: $('folders'),
  sub: $('sub'), status: $('status'), scanned: $('scanned'), toast: $('toast'),
  welcome: $('welcome'), scanning: $('scanning'), none: $('none'), failed: $('failed'),
  failMsg: $('failMsg'), progress: $('progress'), welcomeFolders: $('welcomeFolders'),
  rescan: $('rescan'), firstScan: $('firstScan'), retry: $('retry'),
  addFolder: $('addFolder'), resetFolders: $('resetFolders'),
  rowhead: $('rowhead'), cleanupGroup: $('cleanupGroup'), dupToggle: $('dupToggle'),
  dupCount: $('dupCount'), dupNote: $('dupNote'),
  lockToggle: $('lockToggle'), lockCount: $('lockCount'), lockNote: $('lockNote'),
};

let items = [];
let roots = [];
let home = '';
let selected = null;
let duplicates = null;
let dupOnly = false;
let hideLocked = false;
let sortKey = 'n';
let sortDir = 1;   // 1 asc, -1 desc
const activeHosts = new Set();
const activeLibs = new Set();

// ---- helpers ---------------------------------------------------------------

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Mark hits on the raw string first, escape it, then swap the markers for tags.
// Doing it in that order stops a term like "amp" landing inside an HTML entity.
function highlight(text, terms) {
  if (!terms.length) return escapeHtml(text);
  let out = text;
  for (const t of terms) {
    const re = new RegExp('(' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
    out = out.replace(re, '$1');
  }
  return escapeHtml(out).split('').join('<mark>').split('').join('</mark>');
}

const shortPath = (p) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p);
const fmtDate = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');

function fmtSize(bytes) {
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + ' GB';
  if (bytes >= 1048576) return Math.round(bytes / 1048576) + ' MB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
  return bytes + ' B';
}

let toastTimer;
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), 1100);
}

function show(which) {
  for (const name of ['rows', 'welcome', 'scanning', 'none', 'failed']) {
    el[name].hidden = name !== which;
  }
  // Column labels belong to the list, not the empty states.
  el.rowhead.hidden = which !== 'rows';
}

// ---- sidebar ---------------------------------------------------------------

function tally(key) {
  const counts = {};
  for (const it of items) counts[it[key]] = (counts[it[key]] || 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1]);
}

function buildFilter(box, entries, set, colored) {
  box.innerHTML = '';
  for (const [name, count] of entries) {
    const row = document.createElement('div');
    row.className = 'item';
    row.style.setProperty('--c', colored ? colorOf(name) : 'var(--other)');
    row.title = name;
    row.innerHTML = '<span class="dot"></span><span class="label"></span>'
      + '<span class="n">' + count.toLocaleString() + '</span>';
    row.querySelector('.label').textContent = name;
    row.onclick = () => {
      set.has(name) ? set.delete(name) : set.add(name);
      row.classList.toggle('on');
      render();
    };
    box.appendChild(row);
  }
}

function buildSidebar() {
  activeHosts.clear();
  activeLibs.clear();
  buildFilter(el.hosts, tally('h'), activeHosts, true);
  buildFilter(el.libs, tally('l').slice(0, 24), activeLibs, false);
}

function buildFolders() {
  el.folders.innerHTML = '';
  for (const root of roots) {
    const row = document.createElement('div');
    row.className = 'folder';
    row.title = root;
    const label = document.createElement('span');
    label.textContent = shortPath(root);
    const remove = document.createElement('a');
    remove.textContent = '×';
    remove.title = 'Remove';
    remove.onclick = async () => {
      roots = await window.api.removeRoot(root);
      buildFolders();
    };
    row.append(label, remove);
    el.folders.appendChild(row);
  }
  el.welcomeFolders.textContent = roots.map(shortPath).join('   ·   ');
  el.firstScan.textContent = roots.length ? 'Scan selected folders' : 'Choose folders and scan';
}

// ---- list ------------------------------------------------------------------

function render() {
  if (!items.length) return;

  const terms = el.q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);

  let out = items;
  if (dupOnly) out = out.filter((it) => it.g !== undefined);
  if (hideLocked) out = out.filter((it) => !it.x);
  if (activeHosts.size) out = out.filter((it) => activeHosts.has(it.h));
  if (activeLibs.size) out = out.filter((it) => activeLibs.has(it.l));
  if (terms.length) {
    out = out.filter((it) => {
      const hay = (it.n + ' ' + it.fn + ' ' + it.l + ' ' + it.c + ' ' + it.f + ' ' + it.p).toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }

  const total = out.length;

  if (!total) {
    show('none');
    el.status.textContent = 'no results';
    return;
  }

  // Copies of the same file need to sit together to be any use, oldest first so
  // the one worth keeping heads each group. Otherwise honour the column sort.
  out = dupOnly
    ? out.slice().sort((a, b) => (a.g - b.g) || (a.m - b.m))
    : out.slice().sort(compare);

  el.rows.innerHTML = out.slice(0, LIMIT).map((it) => `
    <div class="row${it.x ? ' locked' : ''}" draggable="true" style="--c:${colorOf(it.h)}" data-path="${escapeHtml(it.p)}">
      <div>
        <div class="title">${highlight(it.n, terms)}${it.x ? '<span class="lock" title="Copy-protected Native Instruments library. Only loads from Kontakt\'s Libraries tab">locked</span>' : ''}</div>
        <div class="path">${escapeHtml(shortPath(it.p))}</div>
      </div>
      <div>
        <div class="fname">${highlight(it.fn, terms)}</div>
      </div>
      <div>
        <div class="lib">${escapeHtml(it.l)}</div>
        ${it.c && it.c !== it.l ? `<div class="cat">${escapeHtml(it.c)}</div>` : ""}
      </div>
      <div class="tag">${SHORT[it.f] || escapeHtml(it.f)}</div>
      <div class="date">${fmtDate(it.m)}</div>
    </div>`).join('');

  show('rows');
  el.rows.parentElement.scrollTop = 0;
  selected = null;

  const label = total > LIMIT
    ? LIMIT + ' of ' + total.toLocaleString() + ' so far, keep typing'
    : total.toLocaleString() + (total === 1 ? ' result' : ' results');

  el.status.textContent = dupOnly && duplicates
    ? label + ' · ' + duplicates.groups + ' groups · ' + fmtSize(duplicates.reclaimable) + ' recoverable'
    : label;
}

// ---- sorting ---------------------------------------------------------------

function compare(a, b) {
  const x = a[sortKey], y = b[sortKey];
  if (typeof x === 'number' || typeof y === 'number') {
    return ((x || 0) - (y || 0)) * sortDir;
  }
  return String(x || '').localeCompare(String(y || ''), undefined,
    { sensitivity: 'base', numeric: true }) * sortDir;
}

function paintSortHeader() {
  for (const cell of el.rowhead.querySelectorAll('[data-sort]')) {
    const on = cell.dataset.sort === sortKey;
    cell.classList.toggle('sorted', on);
    cell.classList.toggle('asc', on && sortDir === 1);
    cell.classList.toggle('desc', on && sortDir === -1);
  }
}

for (const cell of el.rowhead.querySelectorAll('[data-sort]')) {
  cell.onclick = () => {
    const key = cell.dataset.sort;
    // Same column flips direction; a new column starts ascending, except dates
    // where newest-first is what you actually want.
    sortDir = key === sortKey ? -sortDir : (key === 'm' ? -1 : 1);
    sortKey = key;
    paintSortHeader();
    render();
  };
}

paintSortHeader();

// ---- row interaction -------------------------------------------------------

el.rows.addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  if (selected) selected.classList.remove('sel');
  row.classList.add('sel');
  selected = row;
});

// Double-click opens the enclosing folder in Finder.
el.rows.addEventListener('dblclick', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  window.api.reveal(row.dataset.path);
});

// Dragging a row hands the real file to whatever you drop it on, whether that is
// Live, Kontakt or Finder. Electron takes over the drag, so the browser's own
// drag is cancelled first.
el.rows.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  e.preventDefault();
  window.api.startDrag(row.dataset.path);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    el.q.value = '';
    render();
    el.q.focus();
    return;
  }
  // Cmd-C copies the selected path.
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && selected) {
    window.api.copy(selected.dataset.path);
    toast('Path copied');
    return;
  }
  // Any other typing goes to the search box, wherever focus happens to be.
  if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && document.activeElement !== el.q) {
    el.q.focus();
  }
});

let debounce;
el.q.addEventListener('input', () => {
  clearTimeout(debounce);
  debounce = setTimeout(render, 80);
});

// ---- scanning --------------------------------------------------------------

function setIndex(payload) {
  items = payload.items || [];
  const stats = payload.stats || {};
  duplicates = stats.duplicates || null;
  dupOnly = false;
  hideLocked = false;
  el.dupToggle.classList.remove('on');
  el.lockToggle.classList.remove('on');

  if (stats.locked > 0) {
    el.lockToggle.hidden = false;
    el.lockNote.hidden = false;
    el.lockCount.textContent = stats.locked.toLocaleString();
    el.lockNote.textContent = stats.lockedLibraries
      + ' copy-protected Kontakt libraries · these only load from Kontakt’s Libraries tab';
  } else {
    el.lockToggle.hidden = true;
    el.lockNote.hidden = true;
  }

  el.sub.textContent = items.length.toLocaleString() + ' presets';
  el.scanned.textContent = payload.scannedAt ? 'scanned ' + payload.scannedAt.slice(0, 10) : '';
  el.q.disabled = false;

  if ((duplicates && duplicates.copies > 0) || stats.locked > 0) {
    el.cleanupGroup.hidden = false;
    const hasDupes = duplicates && duplicates.copies > 0;
    el.dupToggle.hidden = !hasDupes;
    el.dupNote.hidden = !hasDupes;
    if (hasDupes) {
      el.dupCount.textContent = duplicates.copies.toLocaleString();
      el.dupNote.textContent = duplicates.groups + ' files exist in more than one place · '
        + fmtSize(duplicates.reclaimable) + ' recoverable';
    }
  } else {
    el.cleanupGroup.hidden = true;
  }

  buildSidebar();
  el.q.value = '';
  render();
}

el.lockToggle.onclick = () => {
  hideLocked = !hideLocked;
  el.lockToggle.classList.toggle('on');
  render();
};

el.dupToggle.onclick = () => {
  dupOnly = !dupOnly;
  el.dupToggle.classList.toggle('on');
  render();
};

async function startScan() {
  show('scanning');
  el.progress.textContent = 'starting…';
  el.rescan.disabled = true;
  el.status.textContent = 'scanning';
  const res = await window.api.startScan();
  if (!res.started) {
    el.rescan.disabled = false;
    toast(res.reason || 'Already scanning');
  }
}

window.api.onProgress((p) => {
  el.progress.textContent = p.phase === 'duplicates'
    ? 'comparing ' + p.found.toLocaleString() + ' files for duplicates…'
    : p.found.toLocaleString() + ' found · ' + p.seen.toLocaleString() + ' files checked\n'
      + shortPath(p.root);
});

window.api.onDone((payload) => {
  el.rescan.disabled = false;
  setIndex(payload);
  if (payload.stats && payload.stats.missing && payload.stats.missing.length) {
    toast(payload.stats.missing.length + ' folder(s) not found');
  }
});

window.api.onError((message) => {
  el.rescan.disabled = false;
  el.failMsg.textContent = message;
  show('failed');
  el.status.textContent = 'scan failed';
});

el.rescan.onclick = startScan;
el.firstScan.onclick = async () => {
  if (!roots.length) {
    roots = await window.api.addFolders();
    buildFolders();
    if (!roots.length) return;
  }
  await startScan();
};
el.retry.onclick = startScan;

el.addFolder.onclick = async () => {
  roots = await window.api.addFolders();
  buildFolders();
};

el.resetFolders.onclick = async () => {
  roots = await window.api.resetRoots();
  buildFolders();
};

// ---- boot ------------------------------------------------------------------

(async function init() {
  const state = await window.api.getState();
  home = state.home;
  roots = state.roots;
  buildFolders();

  if (state.items && state.items.length) {
    setIndex({ items: state.items, scannedAt: state.scannedAt, stats: state.stats });
  } else {
    show('welcome');
    el.status.textContent = 'no index yet';
  }
})();
