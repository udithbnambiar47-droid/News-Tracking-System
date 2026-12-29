# Global Intel // News Monitor

Static news dashboard (HTML, CSS, vanilla JS) with a scheduled GitHub Actions data pipeline.

## Read first: NewsAPI limits
- The free **Developer** plan is licensed for development and testing only, not staging or production
  (https://newsapi.org/pricing). A public GitHub Pages site needs a paid plan or a different provider.
- Free-plan articles are delayed 24 hours; 100 requests per day.
- `top-headlines` documents only `country=us`. UK, India, Germany, Japan and Australia therefore use
  English keyword search, meaning "stories mentioning the country", not "stories published there".

## Files
| File | Purpose |
|---|---|
| `index.html`, `style.css`, `app.js` | Dashboard |
| `data/queries.json` | The 10 feeds, shared by the script and the browser |
| `data/news.json` | Published feed, rewritten by the workflow |
| `fetch_news.py` | Fetcher (Python standard library only) |
| `.github/workflows/update-news.yml` | Runs every 6 hours, commits data, deploys Pages |

## Run locally
    python3 -m http.server 8000
Open http://localhost:8000, choose **API Settings**, paste your key.
Or fill the data file first:
    NEWSAPI_KEY=your_key python3 fetch_news.py        # macOS / Linux
    $env:NEWSAPI_KEY="your_key"; python fetch_news.py  # Windows PowerShell

## Deploy
1. Get a key at https://newsapi.org/register.
2. Create an empty GitHub repository (no README), for example `global-intel`.
3. In the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. **Settings → Secrets and variables → Actions → New repository secret**.
   Name `NEWSAPI_KEY`, value = your key.
5. From the project folder:

        git init -b main
        git add .
        git commit -m "Initial commit"
        git remote add origin https://github.com/YOUR_USERNAME/global-intel.git
        git push -u origin main

   If you upload through the website instead, check that `.github/workflows/update-news.yml` was included.
6. The push deploys the (empty) dashboard. For the first data load open
   **Actions → Update news and deploy → Run workflow**.
7. Your site: `https://YOUR_USERNAME.github.io/global-intel/`

Before later code pushes, run `git pull --rebase`, because the workflow commits to `main`.

## Troubleshooting
| Symptom | Fix |
|---|---|
| Deploy step fails with 404 / "Pages not enabled" | Step 3, then re-run the workflow |
| `NEWSAPI_KEY is not set` | Step 4; the name must match exactly |
| `git push` rejected (403) inside the workflow | Settings → Actions → General → Workflow permissions → Read and write; also check branch protection on `main` |
| `HTTP 429` | Daily quota used; wait, or run less often |
| Schedule stopped | GitHub can disable schedules in inactive public repos; re-enable on the Actions tab |

Scheduled runs can start late. GitHub Pages sites are public, and so is the `data/news.json` they serve.
