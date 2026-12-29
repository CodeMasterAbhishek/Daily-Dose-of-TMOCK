"""
SonyLIV Enrichment Script (Scheduled daily via ScriptPilot)
Finds episodes in episodes.json that are missing SonyLIV metadata
(description, clean title, exact duration) and fills them in automatically.
Only touches episodes that need enrichment — skips everything else.

Usage: python scripts/tools/enrich_from_sonyliv.py
"""

import os
import json
import shutil
import subprocess
import sys
import time
from datetime import datetime
from playwright.sync_api import sync_playwright

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CI_DIR = os.path.join(BASE_DIR, "scripts", "ci")
if CI_DIR not in sys.path:
    sys.path.insert(0, CI_DIR)
from utils import clean_episode_title
DB_FILE = os.path.join(BASE_DIR, "data", "episodes.json")

def load_db():
    with open(DB_FILE, "r", encoding="utf-8") as f:
        return json.load(f)

def save_db(db):
    tmp = DB_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(db, f, separators=(',', ':'), ensure_ascii=False)
    os.replace(tmp, DB_FILE)

def find_missing_episodes(db):
    """Find episodes missing SonyLIV description or still using temporary YouTube/generic titles."""
    missing = []
    for ep_key, data in db.items():
        if not ep_key.isdigit():
            continue
        desc = data.get("description", "").strip()
        title = data.get("title", "").strip()
        needs_desc = not desc or desc.startswith("Watch full single episode") or desc.startswith("Special Event")
        needs_title = data.get("titleSource") == "yt" or not title or title == "Taarak Mehta Ka Ooltah Chashmah"
        if needs_desc or needs_title:
            missing.append(int(ep_key))
    return sorted(missing)

def try_enrich(obj, db, missing_set, updates_out=None):
    """Recursively search a JSON object for episode data and enrich description and SonyLIV episodeTitle."""
    count = 0
    if isinstance(obj, dict):
        if "episodeNumber" in obj and ("title" in obj or "name" in obj or "episodeTitle" in obj) and "duration" in obj:
            ep_num = int(obj.get("episodeNumber", 0))
            ep_key = str(ep_num)
            if ep_num in missing_set and ep_key in db:
                desc = (obj.get("longDescription") or obj.get("description") or obj.get("shortDescription") or "").strip()
                raw_ep_title = (obj.get("episodeTitle") or "").strip()
                clean_title = clean_episode_title(raw_ep_title, ep_num) if raw_ep_title else ""
                duration = obj.get("duration", 0)
                updated_ep = False
                patch = {}
                if desc:
                    db[ep_key]["description"] = desc
                    patch["description"] = desc
                    updated_ep = True
                if clean_title and clean_title != f"Episode {ep_num}":
                    db[ep_key]["title"] = clean_title
                    db[ep_key].pop("titleSource", None)
                    patch["title"] = clean_title
                    patch["clear_title_source"] = True
                    updated_ep = True
                # Only populate durationSeconds if not already present;
                # do not overwrite actual YouTube video playback duration with OTT broadcast duration.
                if duration and int(duration) > 0 and not db[ep_key].get("durationSeconds"):
                    db[ep_key]["durationSeconds"] = int(duration)
                    patch["durationSeconds"] = int(duration)
                    updated_ep = True
                if updated_ep:
                    if updates_out is not None:
                        updates_out.setdefault(ep_key, {}).update(patch)
                    missing_set.discard(ep_num)
                    count += 1
                    label = clean_title or (desc[:55] + "..." if len(desc) > 55 else desc)
                    print(f"  [ENRICHED] Ep {ep_num}: {label}")
        for v in obj.values():
            count += try_enrich(v, db, missing_set, updates_out=updates_out)
    elif isinstance(obj, list):
        for item in obj:
            count += try_enrich(item, db, missing_set, updates_out=updates_out)
    return count


def _git_env():
    env = os.environ.copy()
    env["GIT_EDITOR"] = ":"
    return env


def _sync_pull_before_scrape(git_cmd):
    """Pull latest origin/main cleanly before reading episodes.json to avoid JSON rebase conflicts."""
    if not git_cmd:
        return
    try:
        res = subprocess.run(
            [git_cmd, "pull", "--rebase", "--autostash", "origin", "main"],
            cwd=BASE_DIR,
            env=_git_env(),
            capture_output=True,
            text=True,
        )
        if res.returncode != 0:
            subprocess.run([git_cmd, "rebase", "--abort"], cwd=BASE_DIR, env=_git_env())
            print(f"[WARN] Pre-scrape git pull skipped due to rebase conflict: {res.stderr.strip()}")
    except Exception as e:
        print(f"[WARN] Pre-scrape git pull skipped: {e}")


def _pull_rebase_with_json_merge(git_cmd, updates_out):
    """Rebase onto origin/main, auto-merging data/episodes.json if GitHub Actions pushed mid-scrape."""
    env = _git_env()
    res = subprocess.run(
        [git_cmd, "pull", "--rebase", "--autostash", "origin", "main"],
        cwd=BASE_DIR,
        env=env,
        capture_output=True,
        text=True,
    )
    if res.returncode == 0:
        return True

    # Handle single-line minified data/episodes.json conflict cleanly if that is the conflicted file
    try:
        unmerged = subprocess.check_output(
            [git_cmd, "diff", "--name-only", "--diff-filter=U"],
            cwd=BASE_DIR,
            env=env,
            text=True,
        ).splitlines()
        unmerged = [u.strip() for u in unmerged if u.strip()]
        if unmerged and set(unmerged).issubset({"data/episodes.json", "data/scraper_log.md"}):
            if "data/episodes.json" in unmerged:
                origin_raw = subprocess.check_output(
                    [git_cmd, "show", ":2:data/episodes.json"],
                    cwd=BASE_DIR,
                    env=env,
                ).decode("utf-8")
                merged_db = json.loads(origin_raw)
                for ep_key, patch in (updates_out or {}).items():
                    if ep_key not in merged_db:
                        continue
                    if "description" in patch:
                        merged_db[ep_key]["description"] = patch["description"]
                    if "title" in patch:
                        merged_db[ep_key]["title"] = patch["title"]
                    if patch.get("clear_title_source"):
                        merged_db[ep_key].pop("titleSource", None)
                    if "durationSeconds" in patch and not merged_db[ep_key].get("durationSeconds"):
                        merged_db[ep_key]["durationSeconds"] = patch["durationSeconds"]
                save_db(merged_db)
                subprocess.run([git_cmd, "add", "data/episodes.json"], cwd=BASE_DIR, env=env, check=True)
            if "data/scraper_log.md" in unmerged:
                subprocess.run([git_cmd, "checkout", "--theirs", "data/scraper_log.md"], cwd=BASE_DIR, env=env, check=True)
                subprocess.run([git_cmd, "add", "data/scraper_log.md"], cwd=BASE_DIR, env=env, check=True)
            cont = subprocess.run([git_cmd, "rebase", "--continue"], cwd=BASE_DIR, env=env)
            if cont.returncode == 0:
                return True
    except Exception as merge_err:
        print(f"[WARN] Could not auto-merge rebase conflict: {merge_err}")

    subprocess.run([git_cmd, "rebase", "--abort"], cwd=BASE_DIR, env=env)
    raise RuntimeError(f"git pull --rebase failed cleanly aborted: {res.stderr.strip() or res.stdout.strip()}")

def main():
    print("==================================================")
    print("  SonyLIV Daily Enrichment")
    print("==================================================")

    git_cmd = shutil.which("git")
    _sync_pull_before_scrape(git_cmd)

    db = load_db()
    missing = find_missing_episodes(db)

    if not missing:
        print("All episodes already have SonyLIV data! Nothing to do.")
        return

    print(f"Found {len(missing)} episodes needing enrichment.")
    print(f"Range: Ep {missing[0]} to Ep {missing[-1]}")

    # Calculate which 100-episode chunks we need to visit
    chunks = set()
    for ep in missing:
        start = ((ep - 1) // 100) * 100 + 1
        end = start + 99
        chunks.add((start, end))
    chunks = sorted(chunks, reverse=True)

    print(f"Will visit {len(chunks)} SonyLIV page(s): {[f'{s}-{e}' for s,e in chunks]}")

    enriched_count = 0
    enriched_updates = {}
    missing_set = set(missing)

    with sync_playwright() as p:
        print("\nLaunching browser...")
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        )
        page = context.new_page()

        # Intercept XHR/fetch responses (catches episodes loaded by scrolling)
        def handle_response(response):
            nonlocal enriched_count
            if "sonyliv.com" not in response.url:
                return
            if response.request.resource_type not in ["fetch", "xhr"]:
                return
            try:
                data = response.json()
                enriched_count += try_enrich(data, db, missing_set, updates_out=enriched_updates)
                if enriched_count > 0:
                    save_db(db)
            except:
                pass

        page.on("response", handle_response)

        base_url = "https://www.sonyliv.com/shows/taarak-mehta-ka-ooltah-chashmah-1700000084"

        for chunk_start, chunk_end in chunks:
            if not missing_set:
                break

            url = f"{base_url}/episodes/{chunk_start}-{chunk_end}"
            print(f"\nNavigating to {url}")
            try:
                page.goto(url, timeout=60000)
                time.sleep(5)
            except Exception as e:
                print(f"  Failed to load: {e}")
                continue

            # PHASE 1: Extract __NEXT_DATA__ from the initial page HTML
            # SonyLIV is a Next.js app — the first batch of episodes is embedded
            # in a <script id="__NEXT_DATA__"> tag, not sent as XHR.
            before = enriched_count
            try:
                next_data = page.evaluate("""() => {
                    const el = document.getElementById('__NEXT_DATA__');
                    if (el) return JSON.parse(el.textContent);
                    return null;
                }""")
                if next_data:
                    enriched_count += try_enrich(next_data, db, missing_set, updates_out=enriched_updates)
                    if enriched_count > before:
                        save_db(db)
                        print(f"  Extracted {enriched_count - before} episodes from initial page data")
            except Exception as e:
                print(f"  Could not extract __NEXT_DATA__: {e}")

            # Figure out exactly which episodes we are still missing on THIS specific page
            chunk_missing = {ep for ep in missing_set if chunk_start <= ep <= chunk_end}
            if not chunk_missing:
                print("  All missing episodes for this page found instantly. Moving to next page.")
                continue

            # PHASE 2: Scroll to trigger lazy-loaded XHR responses for remaining episodes
            stuck = 0
            last_count = enriched_count
            while chunk_missing:
                for _ in range(3):
                    page.keyboard.press("End")
                    time.sleep(1)
                time.sleep(2)

                for selector in ["text=View More", "text=Load More", "text=VIEW MORE", "text=LOAD MORE"]:
                    try:
                        btn = page.locator(selector).first
                        if btn.is_visible(timeout=500):
                            btn.click()
                            time.sleep(2)
                    except:
                        pass

                # Update our list of what's still missing on this page
                chunk_missing = {ep for ep in missing_set if chunk_start <= ep <= chunk_end}

                if enriched_count > last_count:
                    last_count = enriched_count
                    stuck = 0
                else:
                    stuck += 1

                if stuck > 8:
                    break

        browser.close()

    save_db(db)

    remaining = len(missing_set)
    print("\n==================================================")
    print(f"  Enrichment Complete!")
    print(f"  Episodes enriched: {enriched_count}")
    if remaining > 0:
        print(f"  Still missing: {remaining} (SonyLIV may have removed them)")
    else:
        print(f"  All episodes now have full SonyLIV data!")
    print("==================================================")

    # AUTO-PUSH TO GITHUB AND LOGGING
    # 1. Create/Update the log file
    log_path = os.path.join(BASE_DIR, 'data', 'scraper_log.md')
    now = datetime.now().strftime('%Y-%m-%d %I:%M %p')
    log_entry = f'- **{now}**: Scraper ran successfully. Enriched: **{enriched_count}**. Still Missing: **{remaining}**.\n'
    
    existing_logs = []
    if os.path.exists(log_path):
        with open(log_path, 'r', encoding='utf-8') as lf:
            existing_logs = lf.readlines()
            if existing_logs and existing_logs[0].startswith('# '):
                existing_logs = existing_logs[2:] # skip title and blank line
    
    existing_logs.insert(0, log_entry)
    existing_logs = existing_logs[:50]
    
    with open(log_path, 'w', encoding='utf-8') as lf:
        lf.write('# SonyLIV Scraper Activity Log\n\n')
        lf.writelines(existing_logs)

    # 2. Push to GitHub safely (commit only if changed, rebase before push)
    print('Pushing logs and data to GitHub...')
    try:
        if not git_cmd:
            print("Git executable not found in PATH; skipping auto-push.")
            return
        env = _git_env()
        subprocess.run([git_cmd, 'add', 'data/episodes.json', 'data/scraper_log.md'], cwd=BASE_DIR, env=env, check=True)
        diff_res = subprocess.run([git_cmd, 'diff', '--cached', '--quiet'], cwd=BASE_DIR, env=env)
        if diff_res.returncode == 0:
            print('No changes to commit.')
            return
        commit_msg = 'chore: Daily SonyLIV Scraper Log (No new episodes)'
        if enriched_count > 0:
            commit_msg = f'Auto-enrich: Added SonyLIV metadata for {enriched_count} missing episodes'
        subprocess.run([git_cmd, 'commit', '-m', commit_msg], cwd=BASE_DIR, env=env, check=True)
        _pull_rebase_with_json_merge(git_cmd, enriched_updates)
        subprocess.run([git_cmd, 'push', 'origin', 'main'], cwd=BASE_DIR, env=env, check=True)
        print('Successfully pushed to GitHub!')
    except Exception as e:
        print(f"Failed to push to GitHub: {e}")
        sys.exit(1)

if __name__ == "__main__":
    main()
