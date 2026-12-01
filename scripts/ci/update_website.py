"""
Update Website & Episodes DB (Zero YouTube Data API Quota Consumed)
Detects new TMKOC episode uploads using scrapetube and updates episodes.json & state.json directly.
"""

import json
import os
import re
import sys
import time
import datetime
import tempfile
import urllib.request
import xml.etree.ElementTree as ET

try:
    import scrapetube
except ImportError:
    print("Error: 'scrapetube' module is required. Install it using: pip install -r requirements.txt")
    sys.exit(1)

# Ensure UTF-8 output on Windows terminal
if sys.platform == 'win32':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

# Ensure scripts directory is in sys.path
sys.path.append(os.path.dirname(os.path.abspath(__file__)))

from config import STATE_FILE, JSON_DB_FILE, BASE_DIR, VALID_CHANNELS
from utils import clean_episode_title, get_minutes, is_compilation

RE_EPISODE_RANGE = re.compile(r'\b(?:ep|episode|episodes|ep\.|एपिसोड)?\s*(\d{2,4})\s*(?:-|–|—|to|से)\s*(\d{2,4})\b')
RE_EP_EXTRACT = re.compile(r'(?:ep|episode|ep\.|एपिसोड)\s*#?\s*(\d+)')
RE_RELATIVE_DATE = re.compile(
    r'(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mth|month|months|y|yr|yrs|year|years)\s*ago',
    re.IGNORECASE
)
RE_EXPLICIT_DATE = re.compile(r'\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9}),?\s+(20\d{2})\b')
RE_EP_PATTERN = re.compile(r"(?i)(?:ep|episode)\s*[-:]?\s*(\d+)")


# ───────────────────────────── Helpers ─────────────────────────────

def extract_video_id(url):
    if not url: return None
    match = re.search(r'(?:v=|youtu\.be/|/v/|/embed/)([^&?]+)', url)
    return match.group(1) if match else None

def duration_str_to_seconds(duration_str):
    """Convert '21:45' or '1:02:30' to total seconds."""
    try:
        parts = duration_str.split(':')
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
        elif len(parts) == 2:
            return int(parts[0]) * 60 + int(parts[1])
    except (ValueError, TypeError, AttributeError):
        pass
    return 0

RE_PROMO = re.compile(r'\b(?:teaser|promo|precap|coming\s+up\s+next)\b', re.IGNORECASE)


def is_promo(title: str) -> bool:
    return bool(RE_PROMO.search(title or ""))

def is_geoblocked_title(title: str) -> bool:
    title_lower = title.lower()
    if "new episode available" in title_lower or "new episode premieres" in title_lower:
        return True
    if "| new episode" in title_lower or "|new episode" in title_lower:
        return True
    return False

def is_single_episode(title: str, description: str, channel: str, ep_num: int, require_full: bool = False) -> bool:
    if channel.lower() not in VALID_CHANNELS:
        return False

    title_lower = title.lower()
    desc_lower = description.lower()
    combined_text = title_lower + " " + desc_lower

    m = RE_EPISODE_RANGE.search(title_lower)
    if m and int(m.group(1)) != int(m.group(2)):
        n1, n2 = int(m.group(1)), int(m.group(2))
        if abs(n2 - n1) >= 2:
            return False

    # Only reject compilations/full movies/promos based on the video's own title,
    # because official TMKOC single-episode descriptions contain playlist footer text like "Watch the FULL MOVIE..."
    if any(k in title_lower for k in ['compilation', 'best of', 'full movie', 'mega episode']):
        return False

    if require_full:
        if RE_PROMO.search(title_lower):
            return False

    ep_extract = RE_EP_EXTRACT.search(title_lower)
    if ep_extract:
        found_ep = int(ep_extract.group(1))
        if found_ep != ep_num:
            return False

    ep_patterns = [
        rf'(?:full\s+)?(?:ep|episode|ep\.|episodes|ep\s*#|एपिसोड)\s*[-:]?\s*0*{ep_num}\b',
        rf'[-:]?\s*0*{ep_num}\s*[-|]\s*(?:taarak|tarak|तारक)\b',
    ]

    for pat in ep_patterns:
        if re.search(pat, combined_text):
            return True

    if any(k in combined_text for k in ['taarak', 'tarak', 'तारक', 'tmkoc']):
        num_match = re.search(rf'\b0*{ep_num}\b', title_lower)
        if num_match:
            return True

    return False


def extract_description_text(vid_dict: dict) -> str:
    snippets = vid_dict.get('detailedMetadataSnippets', [])
    desc_text = ""
    for s in snippets:
        runs = s.get('snippetText', {}).get('runs', [])
        for r in runs:
            desc_text += " " + r.get('text', '')
    return desc_text.strip()


def parse_relative_date(time_text: str) -> str:
    if not time_text:
        return ""
    
    text = time_text.lower().strip()
    now = datetime.datetime.now()
    
    match = RE_RELATIVE_DATE.search(text)
    if not match:
        return ""
        
    val = int(match.group(1))
    raw_unit = match.group(2).lower()
    
    unit_map = {
        'm': 'minute', 'min': 'minute', 'mins': 'minute', 'minute': 'minute', 'minutes': 'minute',
        'h': 'hour', 'hr': 'hour', 'hrs': 'hour', 'hour': 'hour', 'hours': 'hour',
        'd': 'day', 'days': 'day',
        'w': 'week', 'wk': 'week', 'wks': 'week', 'week': 'week', 'weeks': 'week',
        'mo': 'month', 'mth': 'month', 'month': 'month', 'months': 'month',
        'y': 'year', 'yr': 'year', 'yrs': 'year', 'year': 'year', 'years': 'year'
    }
    unit = unit_map.get(raw_unit, 'day')
    
    deltas = {
        'minute': datetime.timedelta(minutes=val),
        'hour': datetime.timedelta(hours=val),
        'day': datetime.timedelta(days=val),
        'week': datetime.timedelta(weeks=val),
        'month': datetime.timedelta(days=val * 30),
        'year': datetime.timedelta(days=val * 365),
    }
    
    target_date = now - deltas.get(unit, datetime.timedelta(0))
    return target_date.strftime("%d %b %Y")


def extract_date_from_text(text: str) -> str:
    """Extract explicit date formatted like '10 Nov 2026' or '10th November 2026'."""
    if not text:
        return ""
    m = RE_EXPLICIT_DATE.search(text)
    if not m:
        return ""
    day = m.group(1).zfill(2)
    month_raw = m.group(2)[:3].title()
    year = m.group(3)
    try:
        dt = datetime.datetime.strptime(f"{day} {month_raw} {year}", "%d %b %Y")
        return dt.strftime("%d %b %Y")
    except ValueError:
        return ""


def estimate_broadcast_date(ep_num: int, db: dict) -> str:
    """Calculate the broadcast date for ep_num based on adjacent episodes (Mon-Sat, skipping Sundays)."""
    for prev_ep in range(ep_num - 1, max(0, ep_num - 30), -1):
        prev_data = db.get(str(prev_ep))
        if prev_data and prev_data.get('releaseDate'):
            try:
                prev_date = datetime.datetime.strptime(prev_data['releaseDate'], "%d %b %Y").date()
                cur_date = prev_date
                for _ in range(ep_num - prev_ep):
                    cur_date += datetime.timedelta(days=1)
                    if cur_date.weekday() == 6:  # Skip Sunday
                        cur_date += datetime.timedelta(days=1)
                today = datetime.date.today()
                if cur_date > today:
                    cur_date = today
                return cur_date.strftime("%d %b %Y")
            except Exception:
                pass
    return datetime.date.today().strftime("%d %b %Y")


FULL_EPISODE_MIN_SECS = 900
CLIP_MIN_SECS = 300

AUDIENCE_COUNTRIES = {'IN', 'PK', 'BD', 'NP', 'LK', 'AE', 'GB', 'US', 'CA', 'AU'}

KNOWN_YT_COUNTRIES = frozenset({
    'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
    'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS',
    'BT', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN',
    'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE',
    'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF',
    'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY', 'HK', 'HM',
    'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT', 'JE', 'JM',
    'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC',
    'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
    'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA',
    'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG',
    'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
    'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS',
    'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO',
    'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI',
    'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
})

# Official channel & playlist RSS feeds (unaffected by CI runner IP geo-filtering).
OFFICIAL_RSS_FEEDS = [
    ("playlist", "PLu-aQw7p1PR-NLR0NW1hIV2MjNlJIfHof", "Taarak Mehta Ka Ooltah Chashmah Episodes"),
    ("playlist", "PLu-aQw7p1PR-iJ25Fy2-nENr9NwpTt5cr", "Taarak Mehta Ka Ooltah Chashmah Episodes"),
    ("channel", "UC54_ux4BnaJwkVFn5M391XQ", "Taarak Mehta Ka Ooltah Chashmah Episodes"),
    ("channel", "UCnSFZ-olBoLGLRUS_3RI2Aw", "Taarak Mehta Ka Ooltah Chashmah"),
    ("channel", "UC2xlDOylZ4XX9TVqACAkflA", "Taarak Mehta ka Ooltah Chashmah Movies"),
    ("playlist", "PLXLtdQLvCrBU", "Taarak Mehta ka Ooltah Chashmah Movies"),
    ("channel", "UC6-F5tO8uklgE9Zy8IvbdFw", "Sony SAB"),
]


def get_channel_score(channel: str) -> int:
    channel_lower = (channel or "").lower().strip()
    if channel_lower not in VALID_CHANNELS:
        return -9999999
    if channel_lower == 'sony sab':
        return 100
    if channel_lower == 'taarak mehta ka ooltah chashmah':
        return 90
    if channel_lower == 'taarak mehta ka ooltah chashmah episodes':
        return 85
    if 'taarak mehta' in channel_lower:
        return 80
    if channel_lower == 'liv comedy':
        return 70
    if channel_lower == 'sony pal':
        return 20
    return 10


def get_video_score(secs: int, channel: str, title: str, countries=None) -> int:
    c_score = get_channel_score(channel)
    if c_score < 0:
        return -9999999
    if is_compilation(title):
        return -5000

    countries_set = set(countries or ())
    is_full = 100000 if secs >= FULL_EPISODE_MIN_SECS else 0
    is_double = 500 if secs >= 2100 else 0
    in_bonus = 20000 if 'IN' in countries_set else 0
    aud_bonus = 500 * len(countries_set & AUDIENCE_COUNTRIES)
    world_bonus = len(countries_set)
    mins = secs // 60
    return is_full + is_double + in_bonus + aud_bonus + world_bonus + c_score * 10 + mins


def get_video_rank_key(meta: dict, fallback_channel: str = '') -> tuple:
    """Sort key preferring full episodes (>=900s), broad audience availability (especially IN), longer clips, and official channel tier."""
    secs = int((meta or {}).get('len') or 0)
    countries = set((meta or {}).get('countries') or ())
    channel = (meta or {}).get('author') or fallback_channel or ''
    is_full = 1 if secs >= FULL_EPISODE_MIN_SECS else 0
    has_in = 1 if 'IN' in countries else 0
    aud_count = len(countries & AUDIENCE_COUNTRIES)
    if is_full:
        return (is_full, has_in, aud_count, len(countries), get_channel_score(channel), secs)
    # For clips, prefer longer clip duration ahead of channel sub-brand score
    return (is_full, has_in, aud_count, len(countries), secs, get_channel_score(channel))


# ───────────────────────────── JSON I/O ─────────────────────────────

def load_db():
    """Load the master episodes.json database."""
    if not os.path.exists(JSON_DB_FILE):
        print(f"Error: {JSON_DB_FILE} not found!")
        sys.exit(1)
    with open(JSON_DB_FILE, "r", encoding="utf-8") as f:
        return json.load(f)

def save_db(db):
    """Atomically save the master episodes.json database."""
    db_dir = os.path.dirname(JSON_DB_FILE) or "."
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=db_dir, suffix=".tmp", delete=False, encoding="utf-8") as tmp:
            json.dump(db, tmp, separators=(',', ':'), ensure_ascii=False)
            tmp_path = tmp.name
        os.replace(tmp_path, JSON_DB_FILE)
    except Exception as e:
        print(f"[ERROR] Atomic write failed, falling back to direct write: {e}")
        with open(JSON_DB_FILE, "w", encoding="utf-8") as f:
            json.dump(db, f, separators=(',', ':'), ensure_ascii=False)


# ───────────────────────────── YouTube Player Metadata & RSS Discovery ─────────────────────────────

def fetch_yt_region_meta(vid, cache=None):
    """Fetch country availability, exact duration, title, author, and playability from YouTube's player endpoint."""
    if not vid:
        return None
    if cache is not None and vid in cache:
        return cache[vid]
    meta = None
    for attempt in range(2):
        try:
            req = urllib.request.Request(
                'https://www.youtube.com/youtubei/v1/player',
                data=json.dumps({
                    'videoId': vid,
                    'context': {'client': {'clientName': 'WEB', 'clientVersion': '2.20240101.00.00'}}
                }).encode('utf-8'),
                headers={'Content-Type': 'application/json', 'Accept': 'application/json'}
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode('utf-8'))
            vd = data.get('videoDetails', {})
            mf = data.get('microformat', {}).get('playerMicroformatRenderer', {})
            ps = data.get('playabilityStatus', {})
            countries = set(mf.get('availableCountries') or [])
            length_secs = int(vd.get('lengthSeconds') or 0)
            status = ps.get('status', '')
            reason = str(ps.get('reason') or '').lower()
            has_removal_reason = any(
                k in reason for k in ('private', 'removed', 'terminated', 'deleted', 'no longer available', 'video unavailable')
            )
            is_bot_check = ('bot' in reason or 'sign in' in reason)
            is_dead = (
                not countries
                and length_secs == 0
                and (
                    status == 'ERROR'
                    or (status in ('UNPLAYABLE', 'LOGIN_REQUIRED') and has_removal_reason and not is_bot_check)
                )
            )
            is_inconclusive = not is_dead and not countries and length_secs == 0
            meta = {
                'vid_id': vid,
                'len': length_secs,
                'countries': countries,
                'title': (vd.get('title') or '').strip(),
                'author': (vd.get('author') or '').strip(),
                'description': (vd.get('shortDescription') or '').strip(),
                'status': status,
                'is_dead': is_dead,
                'is_inconclusive': is_inconclusive,
            }
            if not is_inconclusive:
                break
        except Exception:
            meta = None
        if attempt == 0:
            time.sleep(0.35)
    if cache is not None:
        cache[vid] = meta
    return meta


def format_iso_date_to_display(iso_str: str) -> str:
    if not iso_str:
        return ""
    try:
        dt = datetime.datetime.strptime(iso_str[:10], "%Y-%m-%d")
        return dt.strftime("%d %b %Y")
    except ValueError:
        return ""


def build_rss_episode_index(yt_cache=None):
    """Fetch official YouTube channel/playlist Atom RSS feeds so geo-blocked uploads are never hidden by IP search."""
    if yt_cache is None:
        yt_cache = {}
    index = {}
    seen_pairs = set()
    ns = {'atom': 'http://www.w3.org/2005/Atom', 'yt': 'http://www.youtube.com/xml/schemas/2015'}

    for kind, feed_id, default_channel in OFFICIAL_RSS_FEEDS:
        param = 'playlist_id' if kind == 'playlist' else 'channel_id'
        url = f'https://www.youtube.com/feeds/videos.xml?{param}={feed_id}'
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            with urllib.request.urlopen(req, timeout=10) as resp:
                xml_data = resp.read().decode('utf-8')
            root = ET.fromstring(xml_data)
        except Exception as e:
            print(f"  [WARN] RSS feed {feed_id} fetch failed: {e}")
            continue

        for entry in root.findall('atom:entry', ns):
            vid_el = entry.find('yt:videoId', ns)
            title_el = entry.find('atom:title', ns)
            pub_el = entry.find('atom:published', ns)
            author_el = entry.find('atom:author/atom:name', ns)
            vid_id = (vid_el.text or '').strip() if vid_el is not None else ''
            title = (title_el.text or '').strip() if title_el is not None else ''
            pub_raw = (pub_el.text or '').strip() if pub_el is not None else ''
            channel = (author_el.text or default_channel or '').strip() if author_el is not None else default_channel

            if not vid_id or not title:
                continue
            title_lower = title.lower()
            if '#shorts' in title_lower or is_promo(title) or is_compilation(title):
                continue

            ep_match = RE_EP_EXTRACT.search(title_lower) or re.search(r'\b(?:newepisode|ep|episode)\s*#?\s*0*(\d{1,4})\b', title_lower)
            if not ep_match:
                continue
            ep_num = int(ep_match.group(1))
            if (ep_num, vid_id) in seen_pairs:
                continue

            meta = fetch_yt_region_meta(vid_id, yt_cache)
            if not meta or meta.get('is_dead'):
                continue
            secs = meta.get('len', 0)
            if secs < CLIP_MIN_SECS or secs > 3300:
                continue
            resolved_title = meta.get('title') or title
            resolved_channel = meta.get('author') or channel
            resolved_desc = meta.get('description') or ''
            if not is_single_episode(resolved_title, resolved_desc, resolved_channel, ep_num, require_full=False):
                continue

            seen_pairs.add((ep_num, vid_id))
            date_str = extract_date_from_text(resolved_title) or extract_date_from_text(resolved_desc) or format_iso_date_to_display(pub_raw)
            m, s = divmod(secs, 60)
            index.setdefault(ep_num, []).append({
                'vid_id': vid_id,
                'title': resolved_title,
                'date_str': date_str,
                'duration_str': f"{m}:{s:02d}",
                'duration_secs': secs,
                'channel': resolved_channel,
                'countries': meta.get('countries') or set(),
            })

    return index


def find_episode(ep_num: int, require_full: bool = False, rss_index=None, yt_cache=None):
    """Search YouTube (via official RSS feeds + scrapetube search) and return best full + backup + short candidates."""
    if yt_cache is None:
        yt_cache = {}

    candidates_by_id = {}

    def register_candidate(vid_id, title, date_str, duration_str, duration_secs, channel, countries=None):
        if not vid_id:
            return
        if countries is None or duration_secs <= 0:
            meta = fetch_yt_region_meta(vid_id, yt_cache)
            if meta:
                if meta.get('is_dead'):
                    return
                if meta.get('len', 0) > 0:
                    duration_secs = meta['len']
                    m, s = divmod(duration_secs, 60)
                    duration_str = f"{m}:{s:02d}"
                countries = meta.get('countries') or set()
                if not title and meta.get('title'):
                    title = meta['title']
                if not channel and meta.get('author'):
                    channel = meta['author']
        if duration_secs < CLIP_MIN_SECS or duration_secs > 3300:
            return
        if is_promo(title) or is_compilation(title):
            return
        if get_channel_score(channel) < 0:
            return

        score = get_video_score(duration_secs, channel, title, countries)
        rank_key = get_video_rank_key({
            'len': duration_secs,
            'countries': countries or set(),
            'author': channel,
        }, channel)
        existing = candidates_by_id.get(vid_id)
        if not existing or rank_key > existing['rank_key']:
            candidates_by_id[vid_id] = {
                'vid_id': vid_id,
                'title': title,
                'date_str': date_str,
                'duration_str': duration_str,
                'duration_secs': duration_secs,
                'channel': channel,
                'countries': set(countries or ()),
                'score': score,
                'rank_key': rank_key,
            }

    if rss_index and ep_num in rss_index:
        for item in rss_index[ep_num]:
            register_candidate(
                item['vid_id'],
                item['title'],
                item['date_str'],
                item['duration_str'],
                item['duration_secs'],
                item['channel'],
                item.get('countries'),
            )

    has_in_full = any(
        c['duration_secs'] >= FULL_EPISODE_MIN_SECS and 'IN' in c['countries']
        for c in candidates_by_id.values()
    )
    has_any_full = any(c['duration_secs'] >= FULL_EPISODE_MIN_SECS for c in candidates_by_id.values())
    has_in_clip = any(
        CLIP_MIN_SECS <= c['duration_secs'] < FULL_EPISODE_MIN_SECS and 'IN' in c['countries']
        for c in candidates_by_id.values()
    )

    search_queries = [
        f"Ep {ep_num} Taarak Mehta Ka Ooltah Chashmah",
        f"Taarak Mehta Ka Ooltah Chashmah Episode {ep_num}",
        f"Taarak Mehta Ka Ooltah Chashmah एपिसोड {ep_num}",
        f"TMKOC Episode {ep_num} Full Episode",
    ]

    if not (has_in_full and has_in_clip):
        for q_idx, query in enumerate(search_queries):
            if has_any_full and has_in_clip and q_idx >= 1:
                break
            try:
                videos = scrapetube.get_search(query, limit=10)
                for vid in videos:
                    title_runs = vid.get('title', {}).get('runs', [])
                    title = "".join([r.get('text', '') for r in title_runs]).strip()
                    vid_id = vid.get('videoId', '')
                    channel = vid.get('ownerText', {}).get('runs', [{}])[0].get('text', '')
                    description = extract_description_text(vid)

                    if not vid_id or not is_single_episode(title, description, channel, ep_num, require_full):
                        continue
                    if is_promo(title):
                        continue

                    time_text = vid.get('publishedTimeText', {}).get('simpleText', '')
                    date_str = extract_date_from_text(title) or extract_date_from_text(description) or parse_relative_date(time_text)
                    duration_str = vid.get('lengthText', {}).get('simpleText', '0:00')
                    duration_secs = duration_str_to_seconds(duration_str)
                    if duration_secs <= 0:
                        continue
                    if duration_secs > 3300:
                        continue

                    register_candidate(vid_id, title, date_str, duration_str, duration_secs, channel)
            except Exception as e:
                print(f"  [WARN] Search query failed: {e}")
                continue

            has_in_full = any(
                c['duration_secs'] >= FULL_EPISODE_MIN_SECS and 'IN' in c['countries']
                for c in candidates_by_id.values()
            )
            has_any_full = any(c['duration_secs'] >= FULL_EPISODE_MIN_SECS for c in candidates_by_id.values())
            has_in_clip = any(
                CLIP_MIN_SECS <= c['duration_secs'] < FULL_EPISODE_MIN_SECS and 'IN' in c['countries']
                for c in candidates_by_id.values()
            )
            if has_in_full and has_in_clip:
                break

    if not candidates_by_id:
        return None

    all_cands = sorted(candidates_by_id.values(), key=lambda c: c['rank_key'], reverse=True)
    full_cands = [c for c in all_cands if c['duration_secs'] >= FULL_EPISODE_MIN_SECS]
    clip_cands = [c for c in all_cands if CLIP_MIN_SECS <= c['duration_secs'] < FULL_EPISODE_MIN_SECS]

    best_match = full_cands[0] if full_cands else (clip_cands[0] if clip_cands else None)
    if not best_match:
        return None

    best_match = dict(best_match)
    best_match['full_ids'] = [c['vid_id'] for c in full_cands]
    best_match['short_ids'] = [c['vid_id'] for c in clip_cands]
    best_match['fallback_id'] = full_cands[1]['vid_id'] if len(full_cands) > 1 else None
    best_match['short_id'] = clip_cands[0]['vid_id'] if clip_cands else None
    return best_match


# ───────────────────────────── Regional Geo-Restriction Refresh & Normalization ─────────────────────────────

def build_video_meta_entry(meta: dict, world_countries: set) -> dict:
    entry = {}
    length_secs = int((meta or {}).get('len') or 0)
    if length_secs > 0:
        entry['len'] = length_secs
    countries = set((meta or {}).get('countries') or ())
    if countries:
        if len(countries) <= 30:
            entry['allow'] = sorted(countries)
        else:
            missing = sorted(world_countries - countries)
            if missing:
                entry['blocked'] = missing
    return entry


def normalize_episode_candidates(ep_data: dict, yt_cache: dict, world_countries: set) -> bool:
    """Partition candidates into full (>=900s) vs clips (<900s), promote best full to yt_main, and update videoMeta/blockedIn."""
    old_main = ep_data.get('yt_main')
    old_backups = list(ep_data.get('yt_backups') or [])
    old_shorts = list(ep_data.get('yt_shorts') or [])
    old_short_set = set(old_shorts)

    raw_ids = []
    seen = set()
    for vid in [old_main] + old_backups + old_shorts:
        if vid and vid not in seen:
            seen.add(vid)
            raw_ids.append(vid)

    if not raw_ids:
        return False

    metas = {}
    for vid in raw_ids:
        m = fetch_yt_region_meta(vid, yt_cache)
        if m:
            metas[vid] = m
            if len(m.get('countries') or ()) >= 245:
                world_countries.update(m['countries'])

    if not metas:
        return False

    changed = False
    full_vids = []
    clip_vids = []
    unknown_main_vids = []
    unknown_short_vids = []
    had_inconclusive = False

    for vid in raw_ids:
        m = metas.get(vid)
        if not m or m.get('is_inconclusive'):
            had_inconclusive = True
            # Never drop existing links on bot-check/timeout; keep them in their existing tier.
            if vid in old_short_set:
                unknown_short_vids.append(vid)
            else:
                unknown_main_vids.append(vid)
            continue
        if m.get('is_dead'):
            continue
        secs = m.get('len', 0)
        if secs >= FULL_EPISODE_MIN_SECS:
            full_vids.append(vid)
        elif secs >= CLIP_MIN_SECS:
            clip_vids.append(vid)
        elif secs == 0:
            if vid in old_short_set:
                unknown_short_vids.append(vid)
            else:
                unknown_main_vids.append(vid)
        # Drop <300s promos/precaps when better candidates exist

    if full_vids:
        full_vids.sort(key=lambda v: get_video_rank_key(metas[v]), reverse=True)
        clip_vids.sort(key=lambda v: get_video_rank_key(metas[v]), reverse=True)

        new_main = full_vids[0]
        new_backups = full_vids[1:] + [v for v in unknown_main_vids if v != new_main]
        new_shorts = clip_vids + [v for v in unknown_short_vids if v != new_main and v not in clip_vids]
        new_dur = metas[new_main]['len']

        if ep_data.get('yt_main') != new_main:
            ep_data['yt_main'] = new_main
            changed = True
        if ep_data.get('yt_backups', []) != new_backups:
            ep_data['yt_backups'] = new_backups
            changed = True
        if ep_data.get('yt_shorts', []) != new_shorts:
            ep_data['yt_shorts'] = new_shorts
            changed = True
        if new_dur > 0 and ep_data.get('durationSeconds') != new_dur:
            ep_data['durationSeconds'] = new_dur
            changed = True

        full_sets = [metas[v]['countries'] for v in full_vids if metas[v].get('countries')]
        if full_sets and not unknown_main_vids:
            union_full = set().union(*full_sets)
            blocked = sorted(AUDIENCE_COUNTRIES - union_full)
            if blocked:
                blocked_set = set(blocked)
                first_playable_len = 0
                for s in new_shorts:
                    m = metas.get(s)
                    if m and m['len'] > 0 and (m['countries'] & blocked_set):
                        first_playable_len = m['len']
                        break
                if first_playable_len <= 0:
                    for s in new_shorts:
                        m = metas.get(s)
                        if m and m['len'] > 0:
                            first_playable_len = m['len']
                            break

                if ep_data.get('blockedIn') != blocked:
                    ep_data['blockedIn'] = blocked
                    changed = True
                if first_playable_len > 0 and ep_data.get('shortDurationSeconds') != first_playable_len:
                    ep_data['shortDurationSeconds'] = first_playable_len
                    changed = True
            else:
                if 'blockedIn' in ep_data:
                    ep_data.pop('blockedIn', None)
                    changed = True
                if 'shortDurationSeconds' in ep_data:
                    ep_data.pop('shortDurationSeconds', None)
                    changed = True
    elif clip_vids:
        # Never downgrade existing full-episode yt_main to a clip if the full link merely hit a bot-check.
        if unknown_main_vids and (int(ep_data.get('durationSeconds') or 0) >= FULL_EPISODE_MIN_SECS):
            kept_main = unknown_main_vids[0]
            new_backups = [v for v in unknown_main_vids[1:] if v != kept_main]
            new_shorts = clip_vids + [v for v in unknown_short_vids if v != kept_main and v not in clip_vids]
            if ep_data.get('yt_main') != kept_main:
                ep_data['yt_main'] = kept_main
                changed = True
            if ep_data.get('yt_backups', []) != new_backups:
                ep_data['yt_backups'] = new_backups
                changed = True
            if ep_data.get('yt_shorts', []) != new_shorts:
                ep_data['yt_shorts'] = new_shorts
                changed = True
        else:
            clip_vids.sort(key=lambda v: get_video_rank_key(metas[v]), reverse=True)
            new_main = clip_vids[0]
            new_shorts = clip_vids[1:] + [v for v in unknown_short_vids if v != new_main and v not in clip_vids]
            new_dur = metas[new_main]['len']

            if ep_data.get('yt_main') != new_main:
                ep_data['yt_main'] = new_main
                changed = True
            if ep_data.get('yt_backups', []) != []:
                ep_data['yt_backups'] = []
                changed = True
            if ep_data.get('yt_shorts', []) != new_shorts:
                ep_data['yt_shorts'] = new_shorts
                changed = True
            if new_dur > 0 and ep_data.get('durationSeconds') != new_dur:
                ep_data['durationSeconds'] = new_dur
                changed = True
            if 'blockedIn' in ep_data:
                ep_data.pop('blockedIn', None)
                changed = True
            if 'shortDurationSeconds' in ep_data:
                ep_data.pop('shortDurationSeconds', None)
                changed = True

    final_ids = [ep_data.get('yt_main')] + list(ep_data.get('yt_backups') or []) + list(ep_data.get('yt_shorts') or [])
    prev_meta = ep_data.get('videoMeta') or {}
    new_video_meta = {}
    for vid in final_ids:
        if vid and vid in metas and not metas[vid].get('is_dead') and not metas[vid].get('is_inconclusive'):
            entry = build_video_meta_entry(metas[vid], world_countries)
            if entry:
                new_video_meta[vid] = entry
        elif vid and had_inconclusive and vid in prev_meta:
            new_video_meta[vid] = prev_meta[vid]

    if new_video_meta:
        if ep_data.get('videoMeta') != new_video_meta:
            ep_data['videoMeta'] = new_video_meta
            changed = True
    elif 'videoMeta' in ep_data:
        ep_data.pop('videoMeta', None)
        changed = True

    return changed


def refresh_regional_metadata(db, ep_nums=None, yt_cache=None):
    """Normalize full vs clip tiers, blockedIn, shortDurationSeconds, and per-video videoMeta."""
    if ep_nums is None:
        all_nums = sorted([int(k) for k in db.keys() if k.isdigit()])
        if not all_nums:
            return 0
        max_ep = all_nums[-1]
        target_set = set(range(max(1, max_ep - 59), max_ep + 1))
        for k, val in db.items():
            if not k.isdigit():
                continue
            if val.get('blockedIn') or (val.get('durationSeconds') or 0) < FULL_EPISODE_MIN_SECS or val.get('videoMeta'):
                target_set.add(int(k))
        ep_nums = sorted(target_set)

    if yt_cache is None:
        yt_cache = {}
    world_countries = set(KNOWN_YT_COUNTRIES)
    updated = 0
    for ep_num in ep_nums:
        ep_data = db.get(str(ep_num))
        if not ep_data:
            continue
        if normalize_episode_candidates(ep_data, yt_cache, world_countries):
            updated += 1
    return updated


# ───────────────────────────── Upgrade Scan ─────────────────────────────

def upgrade_existing_episodes(db, upgraded_details, rss_index=None, yt_cache=None):
    """Scan recent and weak episodes for better YouTube links."""
    if yt_cache is None:
        yt_cache = {}
    upgraded_count = 0
    ep_nums = sorted([int(k) for k in db.keys() if k.isdigit()], reverse=True)
    max_ep = ep_nums[0] if ep_nums else 0
    world_countries = set(KNOWN_YT_COUNTRIES)

    for ep_num in ep_nums:
        ep_key = str(ep_num)
        ep_data = db[ep_key]

        title = ep_data.get('title', '')
        orig_secs = int(ep_data.get('durationSeconds') or 0)
        orig_mins = orig_secs // 60 if orig_secs else 0
        orig_vid = ep_data.get('yt_main', '')
        current_secs = orig_secs
        current_mins = orig_mins
        current_vid = orig_vid

        is_recent = (ep_num > max_ep - 100)
        is_missing_date = not bool(ep_data.get('releaseDate', '').strip())

        if not (is_promo(title) or current_secs < FULL_EPISODE_MIN_SECS or current_mins > 55 or is_recent or is_missing_date):
            continue

        # First normalize existing candidates in case a full episode is already in yt_backups
        pre_normalized = normalize_episode_candidates(ep_data, yt_cache, world_countries)
        if pre_normalized:
            current_vid = ep_data.get('yt_main', '')
            current_secs = int(ep_data.get('durationSeconds') or 0)
            current_mins = current_secs // 60 if current_secs else 0
            if current_vid != orig_vid:
                upgraded_count += 1

        current_meta = fetch_yt_region_meta(current_vid, yt_cache) if current_vid else None
        current_countries = (current_meta or {}).get('countries') or set()
        current_is_full_world = current_secs >= FULL_EPISODE_MIN_SECS and 'IN' in current_countries

        # Skip expensive YouTube search for older recent episodes that already have a healthy IN+CA full video and clips
        if (
            current_is_full_world
            and not is_promo(title)
            and not is_missing_date
            and ep_data.get('yt_shorts')
            and (ep_num not in (rss_index or {}))
            and ep_num < max_ep - 15
        ):
            if ep_data.get('yt_main') != orig_vid:
                upgraded_details.append(f"Ep {ep_num} ({orig_mins}m -> {current_mins}m)")
            continue

        print(f"Checking for better version for Ep {ep_num} (Currently: {current_mins}m)...")
        result = find_episode(ep_num, require_full=False, rss_index=rss_index, yt_cache=yt_cache)
        if not result:
            if ep_data.get('yt_main') != orig_vid:
                upgraded_details.append(f"Ep {ep_num} ({orig_mins}m -> {current_mins}m)")
            print("  [KEPT] No better version found.")
            continue

        new_vid = result['vid_id']
        new_title = result['title']
        new_secs = int(result['duration_secs'] or 0)
        new_mins = new_secs // 60
        new_channel = result['channel']
        new_countries = result.get('countries') or set()

        old_is_promo = is_promo(title)
        new_is_promo = is_promo(new_title)

        old_score = get_video_score(
            current_secs,
            (current_meta or {}).get('author') or 'taarak mehta ka ooltah chashmah',
            title,
            current_countries,
        )
        new_score = get_video_score(new_secs, new_channel, new_title, new_countries)

        should_upgrade = False
        if old_is_promo and not new_is_promo:
            should_upgrade = True
        elif not old_is_promo and new_is_promo:
            should_upgrade = False
        elif current_secs < FULL_EPISODE_MIN_SECS and new_secs >= FULL_EPISODE_MIN_SECS:
            # Always upgrade a short clip to an official full episode (even if title ends with "| New Episode")
            should_upgrade = True
        elif new_vid != current_vid and new_secs >= FULL_EPISODE_MIN_SECS:
            # Upgrade full -> better full only when India availability is verified to improve or score gain is material
            gains_india = bool(current_countries) and ('IN' not in current_countries) and ('IN' in new_countries)
            loses_india = ('IN' in current_countries) and ('IN' not in new_countries)
            if gains_india:
                should_upgrade = True
            elif not loses_india and new_score >= old_score + 1500:
                should_upgrade = True

        # Merge newly found full videos and clips into the episode's pools cleanly
        existing_backups = list(ep_data.get('yt_backups') or [])
        existing_shorts = list(ep_data.get('yt_shorts') or [])
        added_links = False

        for fid in result.get('full_ids') or []:
            if fid and fid != current_vid and fid not in existing_backups:
                existing_backups.append(fid)
                added_links = True
        for sid in result.get('short_ids') or []:
            if sid and sid != current_vid and sid not in existing_shorts:
                existing_shorts.append(sid)
                added_links = True

        if should_upgrade:
            print(f"  [UPGRADED] Ep {ep_num}: {new_title} ({result['duration_str']})")
            if current_vid and current_vid != new_vid and not old_is_promo:
                if current_secs >= FULL_EPISODE_MIN_SECS:
                    if current_vid not in existing_backups:
                        existing_backups.append(current_vid)
                else:
                    if current_vid not in existing_shorts:
                        existing_shorts.insert(0, current_vid)

            ep_data['yt_main'] = new_vid
            ep_data['yt_backups'] = [b for b in existing_backups if b != new_vid]
            ep_data['yt_shorts'] = [s for s in existing_shorts if s != new_vid]
            can_update_title = ep_data.get('titleSource') == 'yt' or not title or title == 'Taarak Mehta Ka Ooltah Chashmah'
            if new_title and can_update_title:
                ep_data['title'] = clean_episode_title(new_title, ep_num)
                ep_data['titleSource'] = 'yt'
            ep_data['durationSeconds'] = new_secs
            if is_missing_date:
                ep_data['releaseDate'] = result.get('date_str') or estimate_broadcast_date(ep_num, db)
            ep_data['status'] = 'Found'
            normalize_episode_candidates(ep_data, yt_cache, world_countries)

            upgraded_count += 1
        else:
            updated = added_links
            if added_links:
                ep_data['yt_backups'] = existing_backups
                ep_data['yt_shorts'] = existing_shorts
            if is_missing_date:
                date_found = result.get('date_str') or estimate_broadcast_date(ep_num, db)
                if date_found:
                    ep_data['releaseDate'] = date_found
                    updated = True
            if normalize_episode_candidates(ep_data, yt_cache, world_countries):
                updated = True

            if updated:
                print(f"  [UPDATED FALLBACKS] Ep {ep_num}")
                upgraded_count += 1
            else:
                print("  [KEPT] Existing version is optimal.")

        final_vid = ep_data.get('yt_main', '')
        final_mins = int(ep_data.get('durationSeconds') or 0) // 60
        if final_vid != orig_vid:
            upgraded_details.append(f"Ep {ep_num} ({orig_mins}m -> {final_mins}m)")

    return upgraded_count


# ───────────────────────────── Main ─────────────────────────────

def main():
    print("=======================================================")
    print("  TMKOC Website & DB Auto-Updater (JSON Native Mode)")
    print("=======================================================")

    upgraded_details = []
    added_details = []

    if not os.path.exists(STATE_FILE):
        print(f"Error: {STATE_FILE} not found!")
        sys.exit(1)

    with open(STATE_FILE, "r", encoding="utf-8") as f:
        state = json.load(f)

    db = load_db()
    yt_cache = {}

    print("Fetching official YouTube RSS feeds (channel & playlist feeds)...")
    rss_index = build_rss_episode_index(yt_cache)
    print(f"Indexed {sum(len(v) for v in rss_index.values())} RSS candidate(s) across {len(rss_index)} episode(s).")

    # Reconcile state with actual DB
    all_ep_nums = [int(k) for k in db.keys() if k.isdigit()]
    max_db_ep = max(all_ep_nums) if all_ep_nums else 0
    last_ep = state.get("last_episode", 4778)

    if max_db_ep > 0 and max_db_ep != last_ep:
        print(f"Reconciling state: state.json says {last_ep}, but DB max is {max_db_ep}. Using {max_db_ep}.")
        last_ep = max_db_ep
        state["last_episode"] = max_db_ep

    print(f"Checking for new TMKOC episodes after Ep {last_ep}...")

    # 1. Upgrade existing weak/promo/recent episodes
    upgraded_count = upgrade_existing_episodes(db, upgraded_details, rss_index=rss_index, yt_cache=yt_cache)

    # 2. Find brand new episodes
    episodes_added = 0
    next_ep = last_ep + 1
    world_countries = set(KNOWN_YT_COUNTRIES)

    while True:
        print(f"Searching for Episode {next_ep}...")
        result = find_episode(next_ep, require_full=True, rss_index=rss_index, yt_cache=yt_cache)

        if result:
            vid_id = result['vid_id']
            title = result['title']
            print(f"[FOUND] Ep {next_ep}: {title}")

            full_ids = result.get('full_ids') or []
            short_ids = result.get('short_ids') or []
            backups = [v for v in full_ids if v != vid_id]
            shorts = [v for v in short_ids if v != vid_id]

            db[str(next_ep)] = {
                "epNumber": next_ep,
                "title": clean_episode_title(title, next_ep),
                "titleSource": "yt",
                "description": "",
                "releaseDate": result.get('date_str') or estimate_broadcast_date(next_ep, db),
                "durationSeconds": result['duration_secs'],
                "yt_main": vid_id,
                "yt_backups": backups,
                "yt_shorts": shorts,
                "status": "Found"
            }
            normalize_episode_candidates(db[str(next_ep)], yt_cache, world_countries)

            added_details.append(f"Ep {next_ep}")
            last_ep = next_ep
            episodes_added += 1
            next_ep += 1
        else:
            print(f"[UP TO DATE] Ep {next_ep} is not available on YouTube yet.")
            break

    # 3. Refresh regional geo-restriction metadata for recent & geo-tagged episodes
    geo_updated = refresh_regional_metadata(db, yt_cache=yt_cache)
    if geo_updated > 0:
        print(f"Updated regional geo-block metadata for {geo_updated} recent episode(s).")

    # Save JSON database
    if upgraded_count > 0 or episodes_added > 0 or geo_updated > 0:
        save_db(db)
        print(f"\nSaved {len(db)} episodes to {JSON_DB_FILE}")

    # Update state atomically
    today_str = time.strftime("%Y-%m-%d")
    state["last_episode"] = last_ep
    state["last_updated"] = today_str
    state["total_found"] = len(db)

    state_dir = os.path.dirname(STATE_FILE) or "."
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=state_dir, suffix=".tmp", delete=False, encoding="utf-8") as tmp:
            json.dump(state, tmp, indent=2)
            tmp_path = tmp.name
        os.replace(tmp_path, STATE_FILE)
    except Exception as e:
        print(f"[ERROR] Failed to write state.json atomically: {e}")
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2)

    # Write activity log
    if added_details or upgraded_details:
        now_str = datetime.datetime.now(datetime.timezone.utc).strftime('%d %b %Y (%H:%M UTC)')
        
        log_entry = f"## 🔄 Sync Report: {now_str}\n\n"
        log_entry += "### 📊 Insights & Summary\n"
        
        if added_details:
            log_entry += f"- **New Episodes Added:** {len(added_details)} (Latest: Ep {last_ep})\n"
        else:
            log_entry += f"- **New Episodes Added:** 0 (Latest remains Ep {last_ep})\n"
            
        if upgraded_details:
            log_entry += f"- **Links Upgraded:** {len(upgraded_details)} (Replaced promos or dead links with full episodes)\n"
        else:
            log_entry += f"- **Links Upgraded:** 0\n"
            
        log_entry += "\n"
        
        if added_details:
            log_entry += "### ✨ New Episodes\n"
            for ep in added_details:
                log_entry += f"- {ep}\n"
            log_entry += "\n"
            
        if upgraded_details:
            log_entry += f"### 📈 Upgrades ({len(upgraded_details)})\n"
            log_entry += "<details>\n<summary>Click to view all upgraded episodes</summary>\n\n"
            for up in upgraded_details:
                clean_up = up.replace("->", "➡️")
                parts = clean_up.split(' (')
                if len(parts) == 2:
                    log_entry += f"- **{parts[0]}**: {parts[1][:-1]}\n"
                else:
                    log_entry += f"- {clean_up}\n"
            log_entry += "\n</details>\n\n"
            
        log_entry += "---\n\n"
        
        log_file = os.path.join(BASE_DIR, "activity_logs.md")
        existing_log = ""
        try:
            with open(log_file, "r", encoding="utf-8") as f:
                existing_log = f.read()
        except FileNotFoundError:
            pass
        with open(log_file, "w", encoding="utf-8") as f:
            f.write(log_entry + existing_log)

    print("\n=======================================================")
    print(f" Website Update Complete! {episodes_added} new episode(s) added, {upgraded_count} link(s) upgraded.")
    print(f" Latest Episode in DB: Ep {last_ep}")
    print("=======================================================\n")

    try:
        from get_total_users import update_total_users_file
        update_total_users_file()
    except Exception as e:
        print(f"[WARN] Could not update total users count: {e}")

    try:
        from sync_storylines_csv import sync_storylines
        sync_storylines()
    except Exception as e:
        print(f"[WARN] Could not sync storylines CSV: {e}")


if __name__ == "__main__":
    main()
