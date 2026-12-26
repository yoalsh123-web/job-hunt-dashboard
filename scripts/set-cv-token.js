// שומר ב-.env את הטוקן שמפעיל את משימת הקו"ח בלחיצה. הטוקן לא מוצג ולא נכנס להיסטוריית הפקודות.
//   npm run set-cv-token -- <task id>
const fs = require('fs');
const path = require('path');
const ENV = path.join(__dirname, '..', '.env');

const id = process.argv[2] || '';
if (!/^trig_\w+$/.test(id)) { console.error('Usage: npm run set-cv-token -- trig_...'); process.exit(1); }
if (!process.stdin.isTTY) { console.error('Run this in a terminal.'); process.exit(1); }

process.stdout.write('Paste the token and press Enter (nothing will be shown): ');
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
let token = '';
process.stdin.on('data', chunk => {
  if (chunk.includes('\u0003')) { console.log('\nCancelled'); process.exit(1); }
  token += chunk;
  if (!/[\r\n]/.test(token)) return;
  process.stdin.setRawMode(false);
  token = token.replace(/\x1b\[20[01]~/g, '').trim();
  // הדבקה כפולה: אין חיווי על המסך, אז קל להדביק פעמיים. שני עותקים זהים נשמרים כאחד
  const half = token.slice(0, token.length / 2);
  if (half + half === token) token = half;
  if (!/^sk-ant-(?!.*sk-ant-)[\w-]{20,}$/.test(token)) { console.log('\nThat does not look like the token (one token that starts with sk-ant-). Nothing was saved.'); process.exit(1); }
  const old = fs.existsSync(ENV) ? fs.readFileSync(ENV, 'utf8').split('\n').filter(l => !/^CV_TASK_(ID|TOKEN)=/.test(l)).join('\n').trimEnd() + '\n' : '';
  fs.writeFileSync(ENV, `${old}CV_TASK_ID=${id}\nCV_TASK_TOKEN=${token}\n`, { mode: 0o600 });
  console.log('\nSAVED');
  process.exit(0);
});
