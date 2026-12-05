# job-hunt-dashboard

דשבורד אישי ופרטי לחיפוש עבודה. רץ על אותו שרת Oracle של הבוט, וקורא את `jobs.db` שלו.

## מודולים
| מודול | מצב |
|---|---|
| סקירה (KPIs, להגיש היום) | שלד עובד |
| פיד משרות מהבוט (סינון לפי ציון ותחום, להגשה או לא רלוונטי) | שלד עובד |
| מעקב הגשות (קנבן לפי שלב) | שלד עובד |
| עורך קו"ח (מאגר ידע + גרסאות) | שמירה ידנית. התאמה אוטומטית בשלב הבא |
| חברות לסורק | רשימת החברות. חברה שמסומנת include=false לא נסרקת |
| סורק אתרי קריירה | כל 6 שעות, דרך ה־API של Greenhouse, SmartRecruiters, Comeet ו־Workday. רק משרות סטודנט במרכז, דירוג לפי כללים בלי AI, וסינון כפילויות מול הבוט. בדיקה ידנית: `npm run scan -- --dry-run` |
| מרכז למידה, לינקדאין | בהמשך |

## ארכיטקטורה
- Node 22, בלי תלויות: `node:http` + `node:sqlite`, צד לקוח ב-JS נקי בלי build.
- DB אחד: `jobs.db` של הבוט. הדשבורד מוסיף טבלאות `applications` ו-`cv_versions`.
- פרטיות: מאזין ל-`127.0.0.1` כברירת מחדל, וגישה מבחוץ דרך SSH tunnel או Tailscale. אם פותחים החוצה, חובה `DASHBOARD_PASSWORD`.
- קבצים אישיים (מאגר ידע, רשימת חברות) בתיקייה `private/`, שלא נכנסת ל-git.

## הרצה מקומית
```bash
cp .env.example .env          # ועדכן DATA_DIR
npm run seed                  # אופציונלי: נתוני דמו (רק בלי DB אמיתי)
npm start                     # http://127.0.0.1:3000
```

## גישה מהשרת
```bash
ssh -L 3000:127.0.0.1:3000 ubuntu@<oracle-ip>   # ואז לפתוח http://localhost:3000
```

## התקנה בשרת Oracle (ליד הבוט)
```bash
# 1. הדשבורד
git clone https://github.com/yoalsh123-web/job-hunt-dashboard ~/job-hunt-dashboard
cd ~/job-hunt-dashboard && npm ci && cp .env.example .env   # DATA_DIR=../job-bot/data, BRIDGE_DIR=../job-hunt-data

# 2. deploy key ל-job-hunt-data (כתיבה)
ssh-keygen -t ed25519 -N "" -f ~/.ssh/job_hunt_data
cat ~/.ssh/job_hunt_data.pub   # להדביק ב-GitHub: job-hunt-data > Settings > Deploy keys > Allow write access
cat >> ~/.ssh/config <<'CFG'
Host github-data
  HostName github.com
  IdentityFile ~/.ssh/job_hunt_data
CFG
git clone git@github-data:yoalsh123-web/job-hunt-data.git ~/job-hunt-data
git -C ~/job-hunt-data config user.name "job-hunt-server" && git -C ~/job-hunt-data config user.email "server@localhost"

# 3. שירות
sudo cp deploy/job-hunt-dashboard.service /etc/systemd/system/ && sudo systemctl enable --now job-hunt-dashboard
```
