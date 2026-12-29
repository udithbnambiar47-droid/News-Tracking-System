#!/usr/bin/env python3
"""Fetch NewsAPI feeds listed in data/queries.json and write data/news.json.

Standard library only. Needs the NEWSAPI_KEY environment variable.
Category and alert classification happen in app.js, so the rules live in one place.
"""
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
QUERIES = ROOT / "data" / "queries.json"
OUTPUT = ROOT / "data" / "news.json"
API = "https://newsapi.org/v2"


def clean(text):
    """Strip markup and collapse whitespace."""
    text = re.sub(r"<[^>]*>", " ", html.unescape(text or ""))
    return " ".join(text.split())


def request(query, key):
    url = f"{API}/{query['endpoint']}?{urllib.parse.urlencode(query['params'])}"
    req = urllib.request.Request(url, headers={"X-Api-Key": key, "User-Agent": "global-intel-monitor/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            body = json.load(response)
    except urllib.error.HTTPError as err:
        try:
            message = json.load(err).get("message", err.reason)
        except ValueError:
            message = err.reason
        raise RuntimeError(f"HTTP {err.code}: {message}") from None
    if body.get("status") != "ok":
        raise RuntimeError(body.get("message", "Unexpected NewsAPI response"))
    return body.get("articles", [])


def normalise(raw, query):
    title, url = clean(raw.get("title")), raw.get("url") or ""
    if not title or title == "[Removed]" or not url.startswith(("http://", "https://")):
        return None
    return {
        "title": title,
        "description": clean(raw.get("description"))[:500],
        "url": url,
        "source": clean((raw.get("source") or {}).get("name")) or "Unknown",
        "publishedAt": raw.get("publishedAt"),
        "regions": [query["region"]],
        "category": query["category"],
        "feeds": [query["id"]],
    }


def merge(store, article):
    existing = store.get(article["url"])
    if existing is None:
        store[article["url"]] = article
        return
    for field in ("regions", "feeds"):
        existing[field] += [v for v in article[field] if v not in existing[field]]
    existing["category"] = existing["category"] or article["category"]


def previous_articles():
    try:
        return json.loads(OUTPUT.read_text(encoding="utf-8")).get("articles", [])
    except (OSError, ValueError):
        return []


def main():
    key = os.environ.get("NEWSAPI_KEY", "").strip()
    if not key:
        print("NEWSAPI_KEY is not set. Add it under Settings > Secrets and variables > Actions.", file=sys.stderr)
        return 1

    queries = json.loads(QUERIES.read_text(encoding="utf-8"))
    store, errors, failed = {}, [], set()

    for query in queries:
        try:
            articles = request(query, key)
        except (RuntimeError, OSError, ValueError) as err:
            errors.append(f"{query['id']}: {err}")
            failed.add(query["id"])
            print(f"::warning::{query['id']}: {err}")
            continue
        for raw in articles:
            article = normalise(raw, query)
            if article:
                merge(store, article)
        print(f"{query['id']}: {len(articles)} articles")

    if not store:
        print("No articles fetched; keeping the existing data/news.json.", file=sys.stderr)
        return 1

    # Keep the last good results for any feed that failed this time.
    for old in previous_articles():
        if failed.intersection(old.get("feeds", [])):
            merge(store, old)

    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "articles": sorted(store.values(), key=lambda a: a.get("publishedAt") or "", reverse=True),
        "errors": errors,
    }
    temp = OUTPUT.with_suffix(".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    temp.replace(OUTPUT)
    print(f"Wrote {len(payload['articles'])} unique articles to {OUTPUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
