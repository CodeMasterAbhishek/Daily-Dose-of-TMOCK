#!/usr/bin/env python3
"""
Sync Storylines CSV & JSON
--------------------------
Automatically keeps `data/storylines.csv` synchronized with `data/storylines.json`.
Whenever new episodes are added to `data/episodes.json` or new storyline arcs are added
to `data/storylines.json`, this script:
1. Detects newly added episodes and extends or creates corresponding storyline arcs.
2. Regenerates and synchronizes `data/storylines.csv`, `data/tmkoc_storylines_master.csv`,
   and root `TMKOC_Storylines_Master.csv`.
3. Ensures all community ratings, highlights, synopses, and era classifications are maintained.
"""

import os
import sys
import json
import csv
import re
import shutil

# Ensure UTF-8 output on Windows terminal
if sys.platform == 'win32':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.dirname(os.path.dirname(SCRIPT_DIR))
DATA_DIR = os.path.join(BASE_DIR, 'data')

JSON_STORYLINES_FILE = os.path.join(DATA_DIR, 'storylines.json')
CSV_STORYLINES_FILE = os.path.join(DATA_DIR, 'storylines.csv')
MASTER_CSV_FILE = os.path.join(DATA_DIR, 'tmkoc_storylines_master.csv')
MASTER_JSON_FILE = os.path.join(DATA_DIR, 'tmkoc_storylines_master.json')
ROOT_CSV_FILE = os.path.join(BASE_DIR, 'TMKOC_Storylines_Master.csv')
ROOT_JSON_FILE = os.path.join(BASE_DIR, 'TMKOC_Storylines_Master.json')
EPISODES_FILE = os.path.join(DATA_DIR, 'episodes.json')

CSV_COLUMNS = [
    "arc_number",
    "arc_id",
    "start_ep",
    "end_ep",
    "total_episodes",
    "title",
    "category",
    "rating",
    "csv_highlight",
    "fandom_title",
    "everybodywiki_title",
    "pdf_title",
    "alternate_titles",
    "verified_sources",
    "synopsis"
]

def get_era_category(start_ep: int) -> str:
    if start_ep <= 1000:
        return "Classic Era (2008-2012)"
    elif start_ep <= 2100:
        return "Golden Era (2013-2016)"
    elif start_ep <= 3000:
        return "Transition Era (2017-2020)"
    else:
        return "Modern Era (2021-Present)"

def auto_detect_new_episodes(storylines: list, episodes: dict) -> bool:
    """
    Checks if there are newly added episodes in episodes.json that extend past
    the last arc's endEp in storylines.json. If so, updates or appends to storylines.json.
    """
    if not episodes or not storylines:
        return False
        
    ep_numbers = []
    for k in episodes.keys():
        if str(k).isdigit():
            ep_numbers.append(int(k))
            
    if not ep_numbers:
        return False
        
    max_ep = max(ep_numbers)
    last_arc = storylines[-1]
    last_arc_end = int(last_arc.get('endEp', 0))
    
    if max_ep <= last_arc_end:
        return False
        
    print(f"[SYNC] Detected new episodes beyond Ep {last_arc_end}: up to Ep {max_ep}")
    
    # Check if the last arc should be extended (e.g. if fewer than 5 episodes added)
    # or a new arc should be started
    uncovered_eps = list(range(last_arc_end + 1, max_ep + 1))
    
    # If the last arc is small (less than 6 eps) and part of the same continuing track:
    current_span = last_arc_end - int(last_arc.get('startEp', last_arc_end)) + 1
    if current_span + len(uncovered_eps) <= 8:
        # Extend the last arc
        last_arc['endEp'] = max_ep
        last_arc['totalEpisodes'] = last_arc['endEp'] - last_arc['startEp'] + 1
        last_arc['tagline'] = f"Episode Guide Arc (Ep {last_arc['startEp']} - {max_ep})"
        print(f"[SYNC] Extended last arc '{last_arc.get('title')}' to Ep {max_ep}")
    else:
        # Create a new arc for the new episodes
        new_start = last_arc_end + 1
        first_ep_data = episodes.get(str(new_start), {})
        ep_title = first_ep_data.get('title', f"Episodes {new_start} - {max_ep}")
        ep_desc = first_ep_data.get('description', '')
        
        new_arc_id = f"arc_{new_start}_{re.sub(r'[^a-zA-Z0-9]+', '_', ep_title).strip('_').lower()}"[:50]
        new_arc = {
            "id": new_arc_id,
            "sortOrder": len(storylines) + 1,
            "title": ep_title,
            "tagline": f"Episode Guide Arc (Ep {new_start} - {max_ep})",
            "startEp": new_start,
            "endEp": max_ep,
            "totalEpisodes": max_ep - new_start + 1,
            "category": "Modern",
            "coverEp": new_start,
            "description": ep_desc or f"Episodes {new_start} to {max_ep} of Taarak Mehta Ka Ooltah Chashmah.",
            "sources": ["SonyLIV Ground-Truth"]
        }
        storylines.append(new_arc)
        print(f"[SYNC] Created new arc '{ep_title}' (Ep {new_start} - {max_ep})")
        
    return True

def sync_storylines():
    """
    Synchronizes storylines.json -> storylines.csv, master CSV, and master JSON.
    """
    if not os.path.exists(JSON_STORYLINES_FILE):
        print(f"[ERROR] Storylines file not found: {JSON_STORYLINES_FILE}")
        return False

    with open(JSON_STORYLINES_FILE, 'r', encoding='utf-8') as f:
        storylines = json.load(f)

    # Check episodes.json for newly scraped episodes
    if os.path.exists(EPISODES_FILE):
        try:
            with open(EPISODES_FILE, 'r', encoding='utf-8') as f:
                episodes = json.load(f)
            if auto_detect_new_episodes(storylines, episodes):
                with open(JSON_STORYLINES_FILE, 'w', encoding='utf-8') as f:
                    json.dump(storylines, f, indent=2, ensure_ascii=False)
                print(f"[SYNC] Updated {JSON_STORYLINES_FILE} with newly detected episodes.")
        except Exception as e:
            print(f"[WARN] Could not inspect episodes.json: {e}")

    # Build master records for CSV and JSON
    master_records = []
    for idx, s in enumerate(storylines, 1):
        st = int(s.get('startEp', 0))
        en = int(s.get('endEp', 0))
        tot = int(s.get('totalEpisodes', (en - st + 1) if en >= st else 1))
        
        title = s.get('title', '')
        synopsis = s.get('description', '') or s.get('synopsis', '')
        rating = s.get('rating')
        highlight = s.get('csvHighlight', '') or s.get('csv_highlight', '')
        
        alt_titles = s.get('alternateTitles', []) or s.get('alternate_titles', [])
        sources = s.get('sources', []) or s.get('verified_sources', [])
        if not sources:
            sources = ["SonyLIV Ground-Truth"]
            
        era = get_era_category(st)
        
        # Source-specific titles
        fandom_t = s.get('fandom_title', '')
        ew_t = s.get('everybodywiki_title', '')
        pdf_t = s.get('pdf_title', '')
        
        rec = {
            "arc_number": idx,
            "arc_id": s.get('id', f"arc_{st}"),
            "start_ep": st,
            "end_ep": en,
            "total_episodes": tot,
            "title": title,
            "category": era,
            "rating": rating if rating is not None else "",
            "csv_highlight": highlight,
            "fandom_title": fandom_t,
            "everybodywiki_title": ew_t,
            "pdf_title": pdf_t,
            "alternate_titles": "; ".join(alt_titles) if isinstance(alt_titles, list) else str(alt_titles),
            "verified_sources": "; ".join(sources) if isinstance(sources, list) else str(sources),
            "synopsis": synopsis
        }
        master_records.append(rec)

    # 1. Write data/storylines.csv
    with open(CSV_STORYLINES_FILE, 'w', encoding='utf-8', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(master_records)
    print(f"[SYNC SUCCESS] Updated {CSV_STORYLINES_FILE} ({len(master_records)} storylines)")

    # 2. Write data/tmkoc_storylines_master.csv & root TMKOC_Storylines_Master.csv
    with open(MASTER_CSV_FILE, 'w', encoding='utf-8', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(master_records)
        
    def safe_copy(src, dst):
        try:
            shutil.copyfile(src, dst)
            return True
        except PermissionError:
            print(f"[INFO] Destination file '{dst}' is locked by another program (e.g., Excel). Skipped copying to locked path.")
            return False
        except Exception as e:
            print(f"[WARN] Could not copy '{src}' to '{dst}': {e}")
            return False

    safe_copy(CSV_STORYLINES_FILE, ROOT_CSV_FILE)
    print(f"[SYNC SUCCESS] Synchronized {MASTER_CSV_FILE}")

    # 3. Synchronize master JSON files
    json_export = []
    for r in master_records:
        rec_copy = dict(r)
        # Convert strings back to clean typed JSON
        rec_copy['rating'] = float(r['rating']) if r['rating'] != "" else None
        rec_copy['alternate_titles'] = [t.strip() for t in r['alternate_titles'].split(';') if t.strip()]
        rec_copy['verified_sources'] = [s.strip() for s in r['verified_sources'].split(';') if s.strip()]
        rec_copy['cover_ep'] = r['start_ep']
        json_export.append(rec_copy)
        
    with open(MASTER_JSON_FILE, 'w', encoding='utf-8') as f:
        json.dump(json_export, f, indent=2, ensure_ascii=False)
    safe_copy(MASTER_JSON_FILE, ROOT_JSON_FILE)
    print(f"[SYNC SUCCESS] Synchronized {MASTER_JSON_FILE}")

    return True

if __name__ == '__main__':
    sync_storylines()
