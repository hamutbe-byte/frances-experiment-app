# Frances Experiment App

Responsive Next.js implementation of the Frances et al. (2020) contextual diversity experiment.

Current scope: training phase, distractor placeholder, recall, recognition, and picture-word matching.

## Admin sign-in

On Vercel, set ADMIN_PASSWORD as a sensitive server-only variable (at least 20
printable ASCII characters). Redeploy after changes. Open /admin/sessions over
HTTPS and sign in as admin. Missing or invalid configuration denies access.
Use a private window and close it when finished to clear browser Basic credentials.
Keep NEXT_PUBLIC_ENABLE_DEV_TOOLS and NEXT_PUBLIC_CONTENT_EDITOR_ENABLED false
on Vercel. The content editor is local only. For local editing, enable both
flags in .env.local and bind the local server to loopback only.

## Telemetry verification

Set NEXT_PUBLIC_ENABLE_TELEMETRY=true before building the app. In PowerShell use
`$env:PARTICIPANT_CHECK_TELEMETRY="true"` before running `npm run participant:bot`
with Supabase configured. This opt-in check resizes Chromium and simulates focus,
visibility and copy/paste events. It verifies the seven event types in Supabase.
The first recall trial will have a synthetic paste; exclude automatedTest sessions
from participant analyses. The flag does not enable telemetry on the server.

Set PARTICIPANT_CHECK_NVLT=true for a bot run through the home page with the
default two NVLT levels. The direct /study/frances-2020/start link skips NVLT.

## Private Google Sheets mirror

Supabase remains authoritative. The final matching save schedules an asynchronous
export after the HTTP response. The job updates only that session in nine reserved
tabs, reads the cells back and retries on failure. There is no daily schedule.
The manual refresh below rebuilds all tabs including unfinished sessions, tests and
late events. Run it outside collection hours if logs report a failed completion export.
New questionnaire records include the consent click time when available,
questionnaireDurationMs and, for the full flow, nvlt JSON (one-based selections,
null for skipped prompts and cumulative time per question in ms).

1. Create a **blank, restricted** [spreadsheet](https://sheets.new) in an approved
   research account. Copy the ID between /d/ and /edit in its URL.
2. Create or choose a [Google Cloud project](https://console.cloud.google.com/).
   [Enable Google Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com).
3. Under [IAM & Admin > Service Accounts](https://console.cloud.google.com/iam-admin/serviceaccounts),
   create a dedicated account without project roles. Share just this spreadsheet
   with its email as Editor. Keep General access Restricted.
4. Open that account > Keys > Add key > Create new key > JSON. Keep the downloaded
   file outside the repo and synced folders. If policy blocks keys or external sharing,
   ask the institution's administrator rather than disabling the policy.
5. In Vercel > frances-experiment-app > Settings > Environment Variables, set
   these **Production** variables, never NEXT_PUBLIC_:
   - GOOGLE_SHEETS_ID: ID from step 1, not the link or gid.
   - GOOGLE_SERVICE_ACCOUNT_JSON (sensitive): entire JSON file including braces.
     Paste as a single JSON object, without extra quotes. To copy compact JSON in PowerShell:
     `Get-Content -Raw -LiteralPath 'C:\secure\key.json' | ConvertFrom-Json | ConvertTo-Json -Compress | Set-Clipboard`
   - CRON_SECRET (sensitive): use an existing strong cron secret if configured (32+ characters),
     otherwise generate one with `node -p "require('crypto').randomBytes(32).toString('hex')" | Set-Clipboard`.
     Keep it in a password manager. Clear clipboard after use. Do not send credentials in chat.
   - Keep the existing SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
6. Deploy the code including vercel.json to production **after** configuring variables.
   For an immediate run, use the following PowerShell command with the secret entered
   at the prompt, not in command history:

   ```powershell
   $key = Read-Host 'CRON_SECRET' -AsSecureString
   try {
     Invoke-RestMethod -Uri 'https://frances-experiment-app.vercel.app/api/cron/sheets' -Headers @{
       Authorization = 'Bearer ' + [System.Net.NetworkCredential]::new('', $key).Password
     } -TimeoutSec 90
   } finally { $key.Dispose() }
   ```

7. Verify the returned counts and check the same session_id in Frances_Participants,
   Frances_Learning, Frances_Memory, Frances_Recall, Frances_Recognition, Frances_Matching
   Frances_Telemetry, Frances_Wide and Frances_NVLT. Telemetry may have zero rows. Flags are repeated per row;
   blank means unknown. Frances_Participants includes first and last names and separate personal/background fields;
   arrays and nested language profiles remain JSON. Frances_Wide expands the same answers and results as the Wide CSV, with common session/flag columns first.
   Email is not exported. The workbook includes identifiable research data, including names and health answers. Keep General access Restricted and share only with authorized researchers.

On a full refresh, reserved tab values are rebuilt from Supabase, including removal of stale bot rows. The refresh refuses to overwrite a non-bot row missing from Supabase. Other tabs are untouched. Completion sync updates or appends the participant by session ID and extends wide columns without rearranging existing values.
Telemetry received after completion triggers a separate export of the missing events to Frances_Telemetry and updates only telemetry columns in Frances_Wide. Frances_Matching includes `display_word`, looked up from the canonical trial index and picture ID.
The authenticated admin may backfill the participant and wide tabs without removing any rows with `POST /api/admin/sheets/refresh` and JSON `{ "confirm": "backfill-participant-columns" }`. Existing participant fields other than the newly exposed personal columns are preserved; the wide rows are filled from Supabase. Other tabs are not touched.
Use separate tabs for analysis. Do not edit the first five headers. A 401 means the
cron secret is missing, too short or wrong. For 500 check sharing, API enablement,
credentials, conflicting tabs and Supabase. The Sheets batch update writes the reserved tabs together, and an export lock prevents concurrent header changes. Monitor Vercel logs for timeouts as data grows.
Disabling sync does not delete the Google copy or its version history.
Run `npm run test:sheets` for offline tests with fake data.

## Stack

- Next.js App Router
- Supabase for durable participant storage
- Vercel for deployment
- Generated study seed from the original workbook

## Local setup

1. Install dependencies with `npm install`
2. Copy `.env.example` to `.env.local`
3. Fill in the Supabase values if you want durable storage
4. Run `npm run dev`

## Tests

- Run `npm run test` to execute the training-phase smoke tests
- Run `npm run test:watch` while iterating locally
- Run `npm run participant:bot` to walk the full participant flow in a browser and verify saved data/export output

The smoke tests verify:

- the generated study seed has 4 versions with 30 training trials each
- the generated study seed has 8 recall prompts and 32 matching trials
- every matching picture ID has an image in `public/stimuli/matching`
- each version keeps the expected 8 critical and 22 filler passages
- version assignment stays balanced across participants
- sessions persist correctly in the local store fallback
- the session creation, comprehension, recall, recognition, and matching API routes behave as expected

## Participant Bot

- The bot lives in `scripts/participant-bot.ts`
- Its npm command is `npm run participant:bot`
- The main runtime flags are:
  - `PARTICIPANT_BASE_URL` for the app URL to test
  - `PARTICIPANT_STUDY_SLUG` for the study slug
  - `PARTICIPANT_HEADLESS` to keep the browser hidden when set to `true`
  - `PARTICIPANT_TIMEOUT_MS` for longer or shorter waits
  - `PARTICIPANT_DEBUG=true` to print request/response logs while the bot runs
- The bot creates a real participant session and then verifies:
  - the session row in `public.sessions`
  - the questionnaire saved in `public.sessions.questionnaire`
  - the response tables for comprehension, distractor, recall, recognition, and matching
  - the export endpoints in `/admin/export`

To run it against the local app:

```bash
npm run dev
# in a second terminal
npm run participant:bot
```

To run it against another deployment:

```bash
PARTICIPANT_BASE_URL=https://your-app-url npm run participant:bot
```

If Chromium is missing, install it with:

```bash
npx playwright install chromium
```

### Inspect a bot run in Supabase

If the bot prints a session id like `mq1386pwls3szcyc`, you can inspect the saved data with this single query in Supabase SQL Editor:

```sql
with session_row as (
  select
    id,
    study_slug,
    version_id,
    version_number,
    status,
    created_at,
    updated_at,
    completed_at,
    completion_code,
    questionnaire
  from public.sessions
  where id = 'mq1386pwls3szcyc'
),
response_counts as (
  select
    (select count(*) from public.comprehension_responses where session_id = 'mq1386pwls3szcyc') as comprehension_count,
    (select count(*) from public.distractor_responses where session_id = 'mq1386pwls3szcyc') as distractor_count,
    (select count(*) from public.recall_responses where session_id = 'mq1386pwls3szcyc') as recall_count,
    (select count(*) from public.recognition_responses where session_id = 'mq1386pwls3szcyc') as recognition_count,
    (select count(*) from public.matching_responses where session_id = 'mq1386pwls3szcyc') as matching_count,
    (select count(*) from public.telemetry_events where session_id = 'mq1386pwls3szcyc') as telemetry_count
)
select * from session_row cross join response_counts;
```

For a deeper look, drill into the individual tables with the same session id:

```sql
select * from public.comprehension_responses where session_id = 'mq1386pwls3szcyc' order by trial_index;
select * from public.distractor_responses where session_id = 'mq1386pwls3szcyc' order by trial_index;
select * from public.recall_responses where session_id = 'mq1386pwls3szcyc' order by prompt_index;
select * from public.recognition_responses where session_id = 'mq1386pwls3szcyc' order by prompt_index;
select * from public.matching_responses where session_id = 'mq1386pwls3szcyc' order by trial_index;
select * from public.telemetry_events where session_id = 'mq1386pwls3szcyc' order by created_at;
```

## Data

- The study seed lives in `src/data/generated/frances-study.json`
- Regenerate it with `npm run extract:data`

## Notes

- This milestone includes:
  - participant start page
  - instructions page
  - 30 reading passages with yes/no comprehension checks
  - 10-minute distractor placeholder
  - typed recall prompts
  - immediate four-option recognition prompts
  - 32-trial picture-word matching task
  - inline end-of-experiment state after the final matching trial
- The app uses Supabase when `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set, and falls back to `.runtime/session-store.json` otherwise.
- Run `npm run db:import` once to copy any existing local sessions into Supabase before switching production over.
- Deploy to Vercel free tier for the participant URL and use Supabase free tier for the hosted database.
- The participant bot uses Playwright. If the browser binary is missing, install it with `npx playwright install chromium`.
- Telemetry is disabled by default in local development for speed. Turn it on by setting `NEXT_PUBLIC_ENABLE_TELEMETRY=true` when you want to profile participant behavior.
- The dev jump toolbar is disabled by default. Turn it on with `NEXT_PUBLIC_ENABLE_DEV_TOOLS=true`.
- The local server reads app flags from `.env.local`; `run-server.cmd` only sets the Node path and starts the build/server.
- `NEXT_PUBLIC_ENABLE_SESSION_RESUME=false` disables the shared route fallback to `localStorage`. The participant start screen still checks for an existing participation; dev toolbar mode does not automatically resume from the start screen.

### Participant recovery

In participant mode, reopening the main study link restores the existing session using browser storage and the signed ownership cookie. The start screen checks persisted responses and routes to the first unfinished phase/item. An unfinished initial questionnaire is a browser-local draft; submitting it uses a random creation key, so retrying the same submission does not create a second participant record. NVLT checkpoints are saved to the session after each page. Submitted study answers are retained locally until the server acknowledges them, then removed from the retry queue.

For a participant who changes browsers or loses the ownership cookie, locate their session ID in the authenticated admin session list and copy the recovery link from its detail page. The questionnaire does not collect email addresses. The signed link expires after seven days. Share it manually with the intended participant only; it is a bearer credential, not a public participant URL. Unsubmitted drafts and offline answers on another device cannot be recovered from the server.

Run the recovery scenario with `PARTICIPANT_CHECK_RESUME=true` and `PARTICIPANT_CHECK_NVLT=true`. The bot retries questionnaire creation and closes/reopens the browser tab during the questionnaire, NVLT, learning, distractor, recall, recognition and matching phases. Use an isolated local store for development testing.

### Wide CSV export

Use **Wide CSV (one row per session)** on the authenticated admin overview or session list (`/admin/export?format=csv&type=wide`). Each row has a session ID, metadata, separate questionnaire answers, five ranked/percentage slots, four language profiles (more if present in historical data), NVLT selections and times, individual learning/distractor/recall/recognition/matching results, and flattened telemetry. Item columns use canonical trial/prompt indexes; presentation-position columns preserve randomized order. Empty cells mean no saved value, not zero or false. Legacy email is excluded. The summary, long responses CSV and JSON exports remain available. Distractor and individual telemetry columns expand to the maximum observed in the exported sessions.

### Production NVLT requirement

On Vercel Production, submitting the questionnaire always routes to NVLT, regardless of the incoming study URL. Later phase routes and write endpoints require all NVLT pages to have been saved sequentially. Blank individual selections remain valid answers. Completed NVLT records cannot be downgraded by late checkpoints. Existing completed sessions are not rewritten. Local development remains unrestricted. Use `PARTICIPANT_CHECK_NVLT=true` with `PARTICIPANT_CHECK_NVLT_GATE=true` to exercise direct-route, direct-API, and premature-completion rejection before continuing through the normal experiment.
NVLT Next writes the page into a durable browser queue before advancing immediately. The queue submits checkpoints in order and retries on reopening the page; final continuation waits for the whole queue to be acknowledged by the server.

### NVLT-only follow-up and database table

For a completed session with missing or partial NVLT, the authenticated session detail page exposes a seven-day **NVLT-only recovery link**. This grants access only to that NVLT task, never to the other experiment responses. The original completion timestamp, trial order and responses remain unchanged. The saved NVLT record includes `followUp: true` and its own submission timestamp. Completion updates only the NVLT columns of Frances_Participants and Frances_Wide and the question rows in Frances_NVLT.

Apply `supabase/migrations/202612250001_nvlt_responses.sql` in the linked project's SQL Editor before collecting follow-up data. It creates the restricted `public.nvlt_responses` table, backfills existing NVLT pages, and uses a transactionally executed trigger to mirror each future saved page. Existing questionnaire JSON remains available for exports and resume. No existing session or other response table is rewritten by the migration.
