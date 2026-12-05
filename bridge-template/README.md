# job-hunt-data (private)

Mailbox between the job-hunt dashboard server and the daily Claude task. Personal data: keep this repository private.

- `knowledge-base.md` – candidate facts (source of truth for every CV)
- `inbox/jobs.json` – written by the server: jobs waiting for a CV
- `cvs/<key>.md` – written by the task: tailored CV + notes
- `status.json` – written by the task: last run, results, failures
- `PROMPT.md` – instructions for the task
