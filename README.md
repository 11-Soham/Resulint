# ResuLint

Resume analysis that reads like a diff. Upload a resume, choose a target role and
experience level, and get a linter-style report: errors, warnings, evidence,
bullet rewrites and a prioritized action plan.

Two layers produce the report:

- **Deterministic layer (Flask)** — extraction, ATS checks, language checks,
  keyword coverage, date checks and a reproducible linter score.
- **AI layer (browser + Puter.js)** — rubric judgment, strengths, issues,
  rewrites, skills gap, red flags, role fit, action plan and interview prep.

The headline score is the AI rubric score. The linter score is shown separately.
They are never averaged, because a blended number hides which layer disagreed.

## Screens

![ResuLint report page](docs/screenshots/report.png)

The app has six pages: landing, analyze, report, history, about and a
terminal-style 404. More screens, including the light theme, are in
[`docs/screenshots/`](docs/screenshots/).

## Stack

| Layer | Choice |
| --- | --- |
| Server | Python 3.11+, Flask 3.1 |
| Extraction | pdfplumber, python-docx, plain text |
| Client | HTML5, CSS3, vanilla JavaScript ES modules |
| AI | Puter.js `puter.ai.chat()` from the browser |
| Storage | `localStorage` + `sessionStorage` handoff, no database |
| Tests | pytest, reportlab (PDF fixtures) |

No React, Tailwind, Bootstrap, API keys, build step or database.

## Architecture

```mermaid
flowchart LR
    A[Browser] -->|PDF / DOCX / TXT| B[Flask /api/extract]
    B --> C[pdfplumber / python-docx]
    C --> D[Text + sections + contact + layout]
    D --> E[Flask /api/rules]
    E --> F[Rule engine + domain keyword banks]
    F --> G[Findings + static score]
    D --> H[Browser: Puter.js]
    G --> H
    H --> I[AI JSON review]
    G --> J[Report assembler]
    I --> J
    J --> K[localStorage history]
    J --> L[Report page]
```

```mermaid
sequenceDiagram
    participant U as Browser
    participant F as Flask
    participant P as Puter
    U->>F: POST /api/extract (multipart)
    F-->>U: text + metadata (in memory only)
    U->>F: POST /api/rules (JSON)
    F-->>U: findings + static score
    U->>P: puter.ai.chat(prompt, model)
    P-->>U: JSON review
    U->>U: validate, retry once if invalid
    U->>U: render report, save to localStorage
```

## Quick start

### Windows (PowerShell)

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements-dev.txt
python app.py
```

### macOS / Linux

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
python app.py
```

Open <http://127.0.0.1:5000>. Upload
[`samples/sample_resume.txt`](samples/sample_resume.txt) to try the full flow.
The first AI review asks you to sign in to Puter in a popup; no API key is
stored in this repository.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `RESULINT_GITHUB_URL` | `https://github.com/your-username/resulint` | Source link on the About page |
| `PORT` | `5000` | Flask port |
| `FLASK_DEBUG` | `0` | Set to `1` for the Flask debugger |

Set the repository URL before publishing:

```powershell
$env:RESULINT_GITHUB_URL = "https://github.com/your-name/resulint"
python app.py
```

## How scoring works

### Linter score (deterministic)

| Area | Weight | Signals |
| --- | --- | --- |
| ATS compatibility | 20% | Contact paths, section headings, tables, columns, odd characters, long lines |
| Structure | 15% | Section presence and conventional order |
| Impact | 20% | Quantified-bullet ratio against the level target, bullet count, weak verbs |
| Language | 15% | Weak verbs, passive voice, buzzwords, first-person pronouns, bullet length |
| Keywords | 20% | Must-have and level-specific keyword coverage for the chosen domain |
| Dates | 10% | Missing dates, gaps, overlaps, future dates, mixed formats |

The same text and target always produce the same linter score. The breakdown is
visible in every report.

### AI score (judgment)

The AI reviewer scores seven dimensions: ATS compatibility, domain fit, impact
and metrics, skills relevance, structure and formatting, language and tone, and
level appropriateness. The prompt includes the chosen level rubric, the
deterministic findings and the keyword coverage so the model does not grade in
a vacuum.

Calibration: 90–100 exceptional, 75–89 strong, 60–74 competent with clear gaps,
40–59 weak, 0–39 poor. The output is validated against a strict schema; malformed
JSON gets one repair attempt, then the app offers a static-only report.

## What gets checked

- File type, size, password protection and scanned/image-only PDFs.
- Email, phone, LinkedIn, GitHub and portfolio links.
- Summary, skills, experience, projects, education and certifications.
- Section order, page target and word target for the chosen level.
- Bullet count, bullet length, weak verbs, passive voice, buzzwords and
  first-person pronouns.
- Quantification ratio against the level target.
- Tables, suspected columns, odd characters and dense lines.
- Date gaps, overlaps, inverted ranges, future dates and mixed formats.
- Domain keyword coverage (must-have, nice-to-have and level-specific).
- Level-specific judgment: fresher projects, early-career impact, mid-level
  ownership, scale and architecture signals.

## Privacy and data flow

- Uploaded files are read into memory and parsed with `BytesIO`. Nothing is
  written to disk and there is no server-side copy.
- The extracted text, target domain, level, findings and keyword coverage are
  sent from the browser to Puter for the AI review. Read Puter's terms before
  uploading anything sensitive.
- The static checks run on the Flask server and do not call an external model.
- The final report is stored in `localStorage` only if the browser accepts it.
  History is capped at 30 reports and can be deleted from the History page.
- A pending report is handed to the report page through `sessionStorage`, so a
  full `localStorage` quota does not break the flow.
- No API keys, analytics, cookies or database are used.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | Landing page |
| `GET` | `/analyze` | Upload and target form |
| `GET` | `/report?id=...` | Render a stored report |
| `GET` | `/history` | Saved reports and comparison |
| `GET` | `/about` | Scoring, privacy and stack |
| `GET` | `/api/meta` | Domains, levels, limits and version |
| `POST` | `/api/extract` | Multipart `file` → text and metadata |
| `POST` | `/api/rules` | JSON `text`, `domain`, `level`, `page_count`, `layout` |

Errors use a stable shape:

```json
{ "error": { "code": "scanned_pdf", "message": "This PDF appears to be scanned..." } }
```

## Project structure

```text
resulint/
├── app.py                  Flask pages, API, error handling
├── analyzer/
│   ├── config.py           data loading and limits
│   ├── extract.py          PDF/DOCX/TXT extraction in memory
│   ├── rules.py            deterministic checks
│   └── scoring.py          linter score and weights
├── data/
│   ├── domains.json        28 domains in groups
│   ├── levels.json         fresher / early / mid rubrics
│   ├── keywords.json       domain and level keyword banks
│   └── action_verbs.json   weak verbs, buzzwords, leadership terms
├── templates/              Jinja partials + six pages
├── static/
│   ├── css/                base, components, page styles
│   └── js/                 ES modules (no framework)
├── tests/                  extract, rules and API tests
├── samples/                sample resume for manual testing
└── docs/screenshots/       screenshot checklist
```

## Tests

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

```bash
python -m pytest -q
```

The suite covers TXT/DOCX/PDF extraction, scanned-PDF rejection, section
aliases, rule findings, level-specific expectations, keyword matching, date
gaps, input validation and every page/API route.

## Design decisions

- **No framework.** Plain ES modules keep the project readable and remove the
  build step. Shared partials are the only Jinja templating used for HTML.
- **Two scores, not one.** The report shows the AI rubric score and the
  deterministic linter score side by side.
- **Strict AI contract.** One JSON object, schema validation, one repair
  attempt, then a clean static-only fallback.
- **Terminal, not dashboard.** Line gutters, diff rows, severity labels and a
  status bar replace cards and gradients. One accent color; severity colors are
  reserved for ERROR/WARN/INFO.
- **Privacy by default.** In-memory parsing, browser-only history and no
  accounts on the Flask side.

## Known limitations

- No OCR. Scanned PDFs are rejected with a clear message.
- DOCX and TXT page counts are estimated from word count and explicit breaks.
- AI output is not deterministic; the same resume can score a few points apart
  between runs.
- Keyword banks are curated, not exhaustive. Custom domains fall back to the
  general bank.
- Puter sign-in and popups must be allowed for the AI review.

## Roadmap

- [ ] OCR fallback for scanned PDFs.
- [ ] Import a job description and score against its terms.
- [ ] Export a `.docx` with tracked suggestions.
- [ ] Shareable read-only report links (opt-in, no resume text).
- [ ] More domain banks and locale-specific resume conventions.
- [ ] Optional local model adapter behind the same JSON contract.

## Commit conventions

Use Conventional Commits with a short, specific scope:

```text
feat(report): add severity filters and source labels
fix(rules): stop counting dates as metrics
docs(readme): add scoring table and privacy flow
test(extract): cover scanned PDF rejection
style(css): tighten print layout for issue tables
refactor(js): split report rendering from page controller
chore(deps): pin Flask and pdfplumber
```

Types: `feat`, `fix`, `docs`, `test`, `style`, `refactor`, `perf`, `chore`.
Keep the subject imperative and under 72 characters. Reference the affected
area in the scope: `extract`, `rules`, `scoring`, `api`, `report`, `history`,
`analyze`, `ui`, `deps`.

## License

MIT © 2026 Soham Parab. See [LICENSE](LICENSE).
