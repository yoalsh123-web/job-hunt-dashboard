# Job Hunt Dashboard

A personal command center for a high-volume student job search: it turns a noisy stream of WhatsApp job posts into a ranked feed, tracks every application through the pipeline, and keeps tailored CV versions next to the jobs they were written for.

> Hebrew, RTL UI. Built for my own search; runs privately on a small cloud VM.

![Overview](docs/overview.png)

## Why
Student roles in Israeli tech are posted mostly in WhatsApp groups, dozens a day, with no structure. Applying fast matters more than applying perfectly, so the bottleneck is triage: which posts are worth a click, what did I already send, and what is the next step on each one.

## How it works
```
WhatsApp groups ──► job-bot (Node, Baileys) ──► LLM scoring (0-100) ──► SQLite jobs.db
                                                                          │
                     Career-site scanner ────────────────────────────────►│
                                                                          ▼
                                                     job-hunt-dashboard (this repo)
                                                     feed · tracker · CV versions
```
- **Job feed** – every post the bot classified as a job, filtered by score and field (PM, Data, AI, BI, Automation). One click moves it to the tracker or dismisses it.
- **Application tracker** – kanban from *to apply* → *applied* → *screening* → *interview* → *offer*, with a next-step note per card.
- **One-click CV tailoring** – from any job in the feed or tracker, Claude writes a one-page CV from a personal knowledge base, using only facts it contains, in English or Hebrew. It also lists the gaps against the post. Edit, save as a version, print to PDF.
- **Companies** – target list for the career-site scanner.
- **Career-site scanner** – every 6 hours it reads the public job APIs of Greenhouse, SmartRecruiters, Comeet and Workday for the companies in `scanner/sources.json`, keeps only student roles in central Israel, scores them with transparent keyword rules (no LLM), drops posts the WhatsApp bot already caught (same link, job id, or company + title), and writes them into the same `jobs` table. From there the feed, tracker and CV button treat them exactly like bot jobs. `npm run scan -- --dry-run` shows what it would add.

| Feed | Tracker |
|---|---|
| ![Feed](docs/feed.png) | ![Tracker](docs/tracker.png) |

## Design choices
- **One dependency.** Node 22's built-in `node:http` and `node:sqlite`, vanilla JS, no build step; the only package is the Anthropic SDK.
- **Two ways to tailor.** Instantly through the Claude API, or with no API key at all: a click drops the job into a private git "mailbox" repo and starts a scheduled Claude task that writes the CV, rereads it as a recruiter, and pushes it back for the server to import (`lib/bridge.js`, `bridge-template/`). Sync or task failures show up as a red banner in the dashboard.
- **Grounded generation.** The knowledge base is the single source of truth and is prompt-cached; the model is told to leave out anything it can't support and report it as a gap instead.
- **One database.** The dashboard reads the bot's `jobs.db` directly (WAL mode) and adds its own `applications` and `cv_versions` tables, so there is no sync layer.
- **Private by default.** Binds to `127.0.0.1` and is reached over an SSH tunnel; refuses to start on a public interface without a password. Personal files (knowledge base, CVs) live in a git-ignored `private/` folder, and a CI check blocks private files and secrets from ever being committed.

## Run locally
```bash
cp .env.example .env   # add ANTHROPIC_API_KEY (or run `ant auth login`)
npm install
npm run seed     # demo data
npm start        # http://127.0.0.1:3000
```
Requires Node ≥ 22.13.

## Roadmap
- [x] Feed, tracker, CV versions, companies
- [x] Per-job CV tailoring (Claude API + knowledge base)
- [x] Career-site scanner (Workday / Greenhouse / Comeet / SmartRecruiters APIs)
- [ ] Learning center and LinkedIn post planner
