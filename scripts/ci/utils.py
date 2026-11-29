import re


_MOJIBAKE_MAP = {
    "‚Äì": "–",
    "‚Äî": "—",
    "‚Äô": "’",
    "‚Äò": "‘",
    "‚Äú": "“",
    "‚Äù": "”",
    "‚Ä¶": "…",
    "'ì": "–",
    "â€“": "–",
    "â€”": "—",
    "â€™": "’",
    "â€˜": "‘",
    "â€œ": "“",
    "â€\x9d": "”",
    "â€¦": "…",
}

_BOILERPLATE_SEGMENT_RE = re.compile(
    r"^(?:"
    r"(?:full\s+episode|new\s+episode|latest\s+episode)(?:\s*#?\d+)?|"
    r"(?:taarak|tarak)\s+mehta(?:\s+ka\s+o+lt?a?h?\s+chash?m?a?h?(?:\.{0,3})?)?|"
    r"best\s+comedy|sony\s+sab|sab\s+tv|liv\s+comedy|main\s+channel|"
    r"teaser|promo|precap|"
    r"\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9},?\s+20\d{2}|"
    r"(?:ep|episode)\.?\s*#?\d+(?:\s*(?:&|to|-)\s*(?:ep|episode)?\s*\d+)?"
    r")$",
    re.IGNORECASE,
)


def fix_mojibake(text: str) -> str:
    """Repair common UTF-8 double-encoded punctuation from legacy SonyLIV scrapes."""
    if not text:
        return ""
    for bad, good in _MOJIBAKE_MAP.items():
        text = text.replace(bad, good)
    # Strip Devanagari-only boilerplate segments later cleanly if mixed
    return text


def clean_episode_title(raw_title: str, ep_num: int = None) -> str:
    """Return a concise, consistent episode tagline free of show/promo boilerplate."""
    text = fix_mojibake(str(raw_title or "")).strip()
    if not text:
        return f"Episode {ep_num}" if ep_num else ""

    # Remove Devanagari TMKOC promo suffixes when separated or appended
    text = re.sub(r"तारक\s*मेहता(?:\s*का\s*उल्टा\s*चश्मा)?", "", text).strip()

    # Split pipe-delimited YouTube SEO segments and drop pure boilerplate segments
    parts = [p.strip() for p in text.split("|")]
    kept = []
    for p in parts:
        if not p:
            continue
        p_norm = re.sub(r"[\s.!?:–—-]+$", "", p).strip()
        if not p_norm or _BOILERPLATE_SEGMENT_RE.match(p_norm):
            continue
        # Drop segments like "Full Episode 4271" or "Taarak Mehta Ka Ooltah Chashmah Full Episode 123"
        if re.match(r"^(?:taarak\s+mehta.*?)?(?:full\s+episode|ep|episode)\s*#?\d*\s*$", p_norm, re.IGNORECASE):
            continue
        kept.append(p)

    text = kept[0] if len(kept) == 1 else " - ".join(kept) if kept else text

    # Strip SonyLIV / YouTube show prefix & trailing boilerplate cleanly (preserving plot mentions like "Taarak Mehta Introduces...")
    text = re.sub(
        r"^(?:Taarak|Tarak)\s+Mehta\s+Ka\s+O+lt?a?h?\s+Chash?m?a?h?\s*[-–—:|'‘’]+\s*",
        "",
        text,
        flags=re.IGNORECASE,
    ).strip()
    text = re.sub(
        r"\s*[-–—|]+\s*(?:Taarak|Tarak)\s+Mehta(?:\s+Ka(?:\s+O+lt?a?h?(?:\s+Cha[a-z]*)?)?)?(?:\.{0,3})?\s*$",
        "",
        text,
        flags=re.IGNORECASE,
    ).strip()
    text = re.sub(r"^(?:NEW!?|FULL\s+EPISODE!?|LATEST!?)\s*", "", text, flags=re.IGNORECASE).strip()
    text = re.sub(r"^(?:NEW\s+CLIP)\s*", "", text, flags=re.IGNORECASE).strip()
    if ep_num is not None:
        text = re.sub(rf"^\b{int(ep_num)}\b\s*(?:NEW\s+CLIP)?\s*[-–—:.!|]*\s*", "", text, flags=re.IGNORECASE).strip()
    text = re.sub(r"^(?:E|Ep|Episode)\.?\s*#?\s*\d+\s*[-–—:.!|]*\s*", "", text, flags=re.IGNORECASE).strip()
    text = re.sub(r"\s*[-–—|]+\s*(?:Full\s+)?(?:Ep|Episode)\.?\s*#?\d+\s*$", "", text, flags=re.IGNORECASE).strip()
    text = re.sub(r"\s+Main\s+Channel\s*$", "", text, flags=re.IGNORECASE).strip()
    text = re.sub(r"\s*[-–—|:]\s*$", "", text).strip()
    text = re.sub(r"\s{2,}", " ", text)

    low = text.lower()
    if not text or low in ("taarak mehta ka ooltah chashmah", "taarak mehta ka ooltah chasmah", "taarak mehta"):
        return f"Episode {ep_num}" if ep_num else "TMKOC Episode"
    if ep_num is not None and re.fullmatch(rf"(?:ep|episode)\.?\s*{int(ep_num)}", low):
        return f"Episode {ep_num}"
    return text


def get_minutes(duration_str: str) -> int:
    """Parse a duration string like '21:45' or '1:02:30' and return total minutes.
    Returns 0 for any unparseable format (e.g. 'N/A', 'LIVE', '')."""
    try:
        parts = duration_str.split(':')
        if len(parts) == 3: # H:M:S
            return int(parts[0]) * 60 + int(parts[1])
        elif len(parts) == 2: # M:S
            return int(parts[0])
    except (ValueError, TypeError, AttributeError):
        pass
    return 0

def is_compilation(title: str) -> bool:
    """Smart detection for compilation/movie videos based on title patterns instead of just duration."""
    import re
    # Match multiple episode numbers like 'Ep 120 - 125' or 'Ep 120 To 125'
    if re.search(r'\b(?:ep|episode|episodes)\s*\d+\s*(?:-|to|&|and)\s*\d+\b', title, re.IGNORECASE):
        return True
    # Match keywords heavily associated with merged compilations
    if re.search(r'\bmarathon\b|\bnon[\s-]*stop\b|\bcompilation\b|\brewind\b', title, re.IGNORECASE):
        return True
    # Match "FULL MOVIE" Parts
    if re.search(r'\bpart\s*\d+\b', title, re.IGNORECASE) and re.search(r'\bmovie\b', title, re.IGNORECASE):
        return True
    return False
