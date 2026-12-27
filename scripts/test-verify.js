// בדיקות לבדיקת הקו"ח מול מאגר הידע (נתונים מומצאים)
const assert = require('assert');
const { verifySources, claimIssues, toolLevels } = require('../lib/verify');
const kb = `# מאגר
### פרויקטים
- Built a Node.js service with SQLite that reads 9 feeds and saved 1,200 records.
### כישורים וכלים
- **דאטא:** SQL (SQL Server), Python (pandas, NumPy), Excel מתקדם, Power BI.
- **כלים:** monday.com (לוחות, Gantt), Git/GitHub.
### רמת שליטה בכלים
> הסבר
| כלי | רמה |
|---|---|
| SQL | קורס |
| SQL Server | קורס |
| Power BI | היכרות |
| Docker | לא לכתוב |
| Flask | עם AI |
| Node.js | רק בפרויקט |

### הצטיינויות
- פרס`;
const bad = t => claimIssues(t, kb);
assert.equal(toolLevels(kb).length, 6);
for (const t of ['- **Skills & Tools:** Python (pandas, NumPy), Git/GitHub, SQL (coursework), Power BI (familiarity), Advanced Excel, monday.com (Gantt)', '- **Relevant Coursework:** Databases & SQL',
  '- Built a service with SQLite and Node.js that reads 9 feeds', '**Feeds** · Node.js · SQLite', 'Saved 1,200 records', 'Uses Python daily, with SQL from coursework', '- **Skills & Tools:** Flask (AI-assisted), SQL Server (coursework)'])
  assert.deepEqual(bad(t), [], t);
for (const [t, w] of [['Works with SQL, Python and Git', 'SQL'], ['- **Skills & Tools:** SQL (SQL Server), Python', 'SQL Server'], ['- **Skills & Tools:** Python, Node.js, SQLite', 'Node.js'], ['Dashboards in Power BI', 'Power BI'], ['Student | Python · Node.js', 'Node.js'], ['2nd-year **student** who builds Node.js tools', 'Node.js'],
  ['Shipped with Docker', 'Docker'], ['Built a web app in Flask', 'Flask'], ['Reads 12 feeds', '12'], ['Student | SQL · Python | coursework in statistics', 'SQL']])
  assert(bad(t).some(x => x.includes(w)), `${t} -> ${bad(t)}`);
const line = (cv, quote, o = {}) => ({ cv, quote, status: 'reworded', ...o });
const s = verifySources({ lines: [line('Reads 9 feeds', 'that reads 9 feeds and saved'), line('Uses SQL', 'SQL (SQL Server), Python'), line('Reads 9 feeds', 'something that is not there'),
  line('Reads 9 feeds', 'that reads 9 feeds and saved', { quotes_more: ['also not there at all'] }), line('+1 555 777 | a@b.example', 'Built a Node.js service')] }, kb);
assert.deepEqual(s.lines.map(l => l.verdict), ['reworded', 'claim', 'quote_not_found', 'quote_not_found', 'reworded']);
assert.deepEqual(s.check, { total: 5, ok: 2, problems: 2, claims: 1 });
// מילות מפתח: סופרים רק מה שבאמת כתוב בקו"ח, גם אם המשימה דיווחה אחרת
const { checkKeywords } = require('../lib/verify');
const kw = checkKeywords({ review: { keywords: [{ term: 'Power BI' }, { term: 'SQL', in_cv: true }, { term: 'data' }] } }, '- **Tools:** Power BI, NoSQL, database').review.keywords;
assert.deepEqual(kw.map(k => k.found), [true, false, false]);
assert.deepEqual(checkKeywords({ lines: [] }, 'x'), { lines: [] });
console.log('verify tests: OK');
