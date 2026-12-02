'use strict';

// Runs the scan in its own process so a slow external drive can't freeze the
// window. Talks to main.js over the standard fork channel.

const { scan, findDuplicates } = require('./scanner');

process.on('message', (msg) => {
  if (!msg || msg.type !== 'scan') return;
  try {
    const { items, stats } = scan(msg.roots, (p) => {
      process.send({ type: 'progress', ...p });
    });

    process.send({ type: 'progress', phase: 'duplicates', found: items.length, seen: stats.seen });
    stats.duplicates = findDuplicates(items);

    process.send({ type: 'done', items, stats });
  } catch (err) {
    process.send({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
});
