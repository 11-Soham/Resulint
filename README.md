# ResuLint
> Resume analysis that reads like a diff, combining deterministic linter checks with an AI review against a target role and experience level.

## Overview
Most resume tools return a single score without explaining what is wrong or how to fix it. ResuLint parses a PDF, DOCX or TXT resume in memory, runs deterministic ATS, language, keyword, date and level checks on a Flask server, and combines those findings with an AI review that runs in the browser through Puter.js. The result is a linter-style report with severity-labelled issues, evidence, bullet rewrites, a skills gap and a prioritized action plan.

## Features
- Upload a PDF, DOCX or TXT resume (5 MB maximum) by drag and drop or file picker, with in-memory extraction and no server-side file storage.
- Rejects empty, oversized, unsupported, encrypted, invalid and scanned or image-only PDF files with clear error messages.
- Detects six resume sections with common heading aliases: summary, skills, experience, projects, education and certifications.
- Checks contact paths (email, phone, LinkedIn, GitHub, portfolio), section presence and order, page and word targets, bullet length, weak verbs, passive voice, buzzwords, first-person pronouns and quantified-bullet ratio.
- Flags ATS layout signals such as tables, suspected multi-column layouts, unusual characters, dense lines and the references line.
- Checks experience dates for gaps, overlaps, future start dates, inverted ranges, missing dates and mixed date formats.
- Evaluates keyword coverage against 28 built-in domains grouped by field, with a general fallback bank for custom domains.
- Applies level-specific expectations for Fresher (0 years / student), 1-2 years and 4-5 years profiles.
- Computes a reproducible linter score from six weighted areas: ATS compatibility, structure, impact, language, keywords and dates.
- Runs an AI review through Puter.js with a seven-dimension rubric score, verdict, strengths, issues, bullet rewrites, skills gap, keyword heatmap, section feedback, red flags, role fit, action plan, recommendations, summary variants and interview questions.
- Validates the AI response against a strict JSON schema, retries once with a repair prompt, and offers a static-only report if the AI review still fails.
- Report page includes score breakdowns, deterministic checks, issue tables with severity and source filters, collapsible sections, sidebar navigation, Markdown copy, JSON download and print to PDF.
- Saves up to 30 reports in browser `localStorage`, with report deletion, history clearing and a two-report comparison view.
- Dark and light themes persisted in the browser, plus a terminal-style 404 page.

## Tech Stack
| Layer | Technology |
| --- | --- |
| Frontend | HTML5, CSS3, Jinja templates, vanilla JavaScript ES modules |
| Backend | Python 3.11+, Flask 3.1.3, pdfplumber 0.11.11, python-docx 1.2.0 |
| Data / Storage | JSON data files in `data/`; browser `localStorage` and `sessionStorage`; no database |
| Tools | Puter.js (`puter.ai.chat()`), pytest 9.2.0, reportlab 5.1.2 |

## Screenshots
![ResuLint landing page](docs/screenshots/landing.png)
![ResuLint analyze page](docs/screenshots/analyze.png)
![ResuLint report page](docs/screenshots/report.png)
![ResuLint history page](docs/screenshots/history.png)
![ResuLint report page in light theme](docs/screenshots/light-theme.png)

The screenshots use the sample resume and a mock AI review; they do not contain real candidate data.

## Getting Started
### Prerequisites
- Python 3.11 or newer.
- A modern browser with JavaScript enabled.
- Internet access and an account for Puter, because the first AI review asks you to sign in to Puter in a popup. No API keys are stored in this repository.

### Installation
```powershell
git clone https://github.com/11-Soham/Resulint.git
cd Resulint
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

On macOS or Linux:

```bash
git clone https://github.com/11-Soham/Resulint.git
cd Resulint
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

To run the test suite, install the development requirements instead, which include `requirements.txt`, pytest and reportlab:

```powershell
python -m pip install -r requirements-dev.txt
```

### Run
```powershell
python app.py
```

Then open <http://127.0.0.1:5000>.

The app binds to `127.0.0.1` and reads these environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
<<<<<<< HEAD
| `RESULINT_GITHUB_URL` | `https://github.com/11-Soham/Resulint` | Source link on the About page |
=======
>>>>>>> e920696 (Update LICENSE and README.md)
| `PORT` | `5000` | Flask port |
| `FLASK_DEBUG` | `0` | Set to `1` to enable the Flask debugger |
| `RESULINT_GITHUB_URL` | `https://github.com/11-Soham/Resulint` | Source link shown on the About page |

Run the tests with:

```powershell
<<<<<<< HEAD
$env:RESULINT_GITHUB_URL = "https://github.com/11-Soham/Resulint"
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
=======
>>>>>>> e920696 (Update LICENSE and README.md)
python -m pytest -q
```

## Usage
1. Start the app with `python app.py` and open <http://127.0.0.1:5000>.
2. Go to the Analyze page.
3. Upload a text-based PDF, DOCX or TXT resume (5 MB maximum), or drag and drop it onto the upload area. You can use one of the files in `samples/`, such as `samples/Aarav_Sharma_Data_Analyst_Resume.pdf`, for a manual test.
4. Choose a target domain from the grouped list, or select "Other (type your own)" and enter a custom role. Custom domains use the general keyword bank while the AI review still adapts to the role.
5. Choose an experience level: Fresher (0 years / student), 1-2 years or 4-5 years.
6. Click "Analyze resume". The app extracts the text, runs the deterministic checks on the Flask server, asks you to sign in to Puter in a popup, and then runs the AI review in your browser.
7. Wait for the report to open. If the AI review fails or is skipped, use "Retry AI review", "Sign in to Puter" or "View static-only report" from the error panel.
8. On the report page, read the AI rubric score and deterministic linter score separately, filter issues by severity and source, review bullet rewrites, copy the report as Markdown, download it as JSON, or print it to PDF.
9. Open the History page to revisit saved reports, delete individual reports or clear the history, and select two reports to compare scores and signals.
10. Use the header theme toggle to switch between dark and light themes.

## Project Structure
```text
Resulint/
├── app.py                      Flask page routes, API endpoints, error handling and security headers
├── requirements.txt            Runtime dependencies (Flask, pdfplumber, python-docx)
├── requirements-dev.txt        Development dependencies (runtime deps, pytest, reportlab)
├── analyzer/
│   ├── config.py               JSON data loading, limits, domain and keyword bank lookups
│   ├── extract.py              In-memory PDF, DOCX and TXT extraction, section and contact detection
│   ├── rules.py                Deterministic checks, findings, keyword coverage and stats
│   └── scoring.py              Linter score and its six weighted components
├── data/
│   ├── domains.json            28 target domains in 5 groups plus the custom option
│   ├── levels.json             Fresher, 1-2 years and 4-5 years rubrics and targets
│   ├── keywords.json           Domain and level keyword banks with a general fallback
│   └── action_verbs.json       Weak verbs, buzzwords, clichés, leadership and scale terms
├── templates/
│   ├── index.html              Landing page
│   ├── analyze.html            Upload and target selection page
│   ├── report.html             Report page shell
│   ├── history.html            Saved reports and comparison page
│   ├── about.html              Scoring, privacy, stack and FAQ page
│   ├── 404.html                Terminal-style not-found page
│   └── partials/               Shared head, header and status bar partials
├── static/
│   ├── favicon.svg             Site icon
│   ├── css/                    Base, component and per-page styles
│   └── js/                     Page controllers, report renderer, Puter client, prompts and storage helpers
├── samples/
│   ├── Aarav_Sharma_Data_Analyst_Resume.pdf
│   └── Priya_Nair_UI_Designer_Resume_Basic.pdf
├── tests/
│   ├── test_api.py             Page routes, API validation and error responses
│   ├── test_extract.py         TXT, DOCX and PDF extraction and rejection cases
│   └── test_rules.py           Rule findings, keyword matching, dates and scoring helpers
├── docs/screenshots/           App screenshots and their capture notes
├── LICENSE                     MIT License
└── README.md                   Project documentation
```

## Future Improvements
- Add an OCR fallback so scanned or image-only PDF resumes can be analyzed instead of being rejected.
- Allow users to paste or upload a job description and score keyword coverage and fit against that specific posting.
- Add a DOCX export that applies the suggested bullet rewrites and summary variants to a downloadable resume file.
- Expand domain keyword banks and locale-specific resume conventions, and add optional shareable read-only report links that contain no resume text.

## License
This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.

## Author
**Soham Parab**
[GitHub](https://github.com/11-Soham) · [LinkedIn](https://www.linkedin.com/in/soham-parab-5b8b40458)
