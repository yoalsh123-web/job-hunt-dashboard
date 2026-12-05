// הרצה ידנית של סורק אתרי הקריירה.
//   npm run scan                  ריצה מלאה, כותבת ל-jobs.db
//   npm run scan -- --dry-run     רק מדפיס מה היה נכנס, בלי לכתוב כלום
//   npm run scan -- --only=Wix,Via  רק חברות מסוימות
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const scanner = require('../lib/scanner');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const only = (args.find(a => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
require('fs').mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'jobs.db'));
db.exec('PRAGMA busy_timeout = 5000');

scanner.scan(db, { dryRun, only: only.length ? only : null }).then(r => {
  console.log(`\n${dryRun ? '[DRY RUN] ' : ''}נכנסו ${r.inserted.length} משרות, ${r.duplicates} כפילויות מול הבוט, ${r.filtered} סוננו, ${r.errors.length} שגיאות`);
  for (const j of r.inserted.sort((a, b) => b.score - a.score)) console.log(`  ${String(j.score).padStart(3)}  ${j.company} | ${j.title} | ${j.location} | ${j.field || '-'}\n       ${j.url}`);
  for (const e of r.errors) console.log('  ✗ ' + e);
});
