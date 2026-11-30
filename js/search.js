/**
 * Episode & Storyline Smart Search Engine
 * Supports episode numbers ("4881", "ep 128"), multi-word name/detail queries
 * ("Tapu mobile", "bhide scooter"), natural filler words ("Topo Mobile episode"),
 * storyline arc context, TMKOC character/topic aliases, and typo-tolerant matching.
 */

const SEARCH_STOP_WORDS = new Set([
    'a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'from', 'with',
    'by', 'about', 'into', 'and', 'or', 'is', 'are', 'was', 'were', 'be',
    'that', 'this', 'when', 'where', 'what', 'which', 'who', 'how',
    'episode', 'episodes', 'ep', 'eps', 'tmkoc', 'ooltah', 'chashmah',
    'full', 'watch', 'video', 'clip', 'clips', 'scene', 'scenes',
    'story', 'storyline', 'arc', 'wala', 'wali', 'wale', 'ki', 'ke',
    'ko', 'se', 'mein', 'me', 'par', 'pe'
]);

// Domain-specific TMKOC character nicknames, transliterations, and common topic synonyms.
// Every word in a group shares a canonical concept group ID for high-precision expansion.
const SYNONYM_GROUPS = [
    ['tapu', 'tappu', 'tapoo', 'tapuda'],
    ['jethalal', 'jetha', 'jethiya', 'jethabhai'],
    ['daya', 'dayaben', 'dayabhabhi'],
    ['champaklal', 'champak', 'bapuji', 'chachaji', 'dadaji'],
    ['taarak', 'tarak', 'mehta', 'mehtus', 'mehtaji'],
    ['anjali', 'anjaliben'],
    ['bhide', 'atmaram', 'tukaram'],
    ['madhavi', 'madhvi', 'madhvibhabhi'],
    ['sonu', 'sonalika', 'sonoo'],
    ['babita', 'babitaji'],
    ['iyer', 'krishnan', 'ayar'],
    ['sodhi', 'roshan', 'sodi', 'gurucharan'],
    ['hathi', 'hansraj', 'komal'],
    ['goli', 'gullu'],
    ['popatlal', 'popat', 'patrakar'],
    ['abdul', 'abdool'],
    ['nattu', 'natu', 'natwarlal', 'natukaka'],
    ['bagha', 'bagheshwar', 'baga'],
    ['bawri', 'baori'],
    ['sundar', 'sundarlal', 'saala', 'sala'],
    ['gogi', 'gogida'],
    ['pinku', 'pinkoo'],
    ['chalu', 'pandey'],
    ['police', 'inspector', 'cop', 'cops', 'thana'],
    ['mobile', 'phone', 'phones', 'cellphone', 'cellphones', 'smartphone', 'smartphones', 'handset', 'telephone', 'iphone'],
    ['bhootni', 'bhoot', 'bhutni', 'bhut', 'ghost', 'haunted', 'spirit'],
    ['shaadi', 'shadi', 'marriage', 'wedding', 'vivah', 'rishta', 'bride', 'groom', 'dulhan', 'dulha'],
    ['scooter', 'sakharam'],
    ['car', 'gaadi', 'gadi', 'vehicle'],
    ['rickshaw', 'autorickshaw', 'auto'],
    ['thief', 'burglar', 'robber', 'chor', 'chori', 'stolen', 'steal', 'steals', 'theft', 'robbery', 'snatch', 'snatches', 'snatched'],
    ['kidnap', 'kidnapped', 'kidnapping', 'abduct', 'abducted', 'missing'],
    ['exam', 'exams', 'test', 'paper', 'result', 'results', 'marks'],
    ['cricket', 'match', 'gpl'],
    ['water', 'paani', 'pani', 'tanker'],
    ['renovation', 'renovate', 'repair', 'paint', 'painting'],
    ['lottery', 'ticket', 'jackpot'],
    ['dream', 'sapna', 'nightmare'],
    ['vacation', 'trip', 'picnic', 'tour', 'holiday'],
    ['lockdown', 'corona', 'covid', 'quarantine'],
    ['ganpati', 'ganesh', 'ganesha'],
    ['navratri', 'garba', 'dandiya'],
    ['diwali', 'deepavali'],
    ['holi', 'rangpanchami'],
    ['tea', 'chai'],
    ['party', 'sharty', 'partysharty'],
    ['gold', 'golden', 'necklace', 'jewellery', 'jewelry'],
    ['money', 'cash', 'paisa', 'paise', 'rupees', 'crore', 'lakh', 'cheque', 'check'],
    ['dog', 'sheru', 'puppy'],
    ['monkey', 'bandar'],
    ['cat', 'billi'],
    ['school', 'college', 'tuition', 'class', 'classes'],
    ['hospital', 'doctor', 'clinic'],
    ['tempo', 'truck']
];

const TOKEN_GROUP_MAP = new Map();
SYNONYM_GROUPS.forEach((group, groupIdx) => {
    for (const rawWord of group) {
        const w = collapseRepeats(rawWord);
        if (!TOKEN_GROUP_MAP.has(w)) {
            TOKEN_GROUP_MAP.set(w, new Set());
        }
        TOKEN_GROUP_MAP.get(w).add(groupIdx);
        if (!TOKEN_GROUP_MAP.has(rawWord)) {
            TOKEN_GROUP_MAP.set(rawWord, new Set());
        }
        TOKEN_GROUP_MAP.get(rawWord).add(groupIdx);
    }
});

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);
const EPISODE_INDEX_CACHE = new WeakMap();
const STORYLINE_INDEX_CACHE = new WeakMap();

/**
 * Collapse repeated consecutive characters to normalize Indic/English spelling variants
 * (e.g., "tappu" -> "tapu", "bhootni" -> "bhotni", "abdool" -> "abdol").
 */
export function collapseRepeats(word) {
    if (!word) return '';
    return word.replace(/(.)\1+/g, '$1');
}

/**
 * Normalize raw text for search indexing and querying.
 * Strips diacritics, possessive `'s`, punctuation, and extra whitespace.
 */
export function normalizeSearchText(text) {
    if (!text) return '';
    return String(text)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/['’]s\b/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/**
 * Split normalized text into clean alphanumeric tokens.
 */
export function tokenizeSearchText(text) {
    const norm = normalizeSearchText(text);
    return norm ? norm.split(/\s+/) : [];
}

/**
 * Simple light English plural/suffix stemmer to match e.g. "smartphones" <-> "smartphone",
 * "preparations" <-> "preparation", "snatches" <-> "snatch".
 */
function simpleStem(token) {
    if (token.length <= 3) return token;
    if (token.endsWith('ies') && token.length > 4) return token.slice(0, -3) + 'y';
    if (token.endsWith('es') && token.length > 4 && /(sh|ch|x|s|z)es$/.test(token)) {
        return token.slice(0, -2);
    }
    if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) {
        return token.slice(0, -1);
    }
    return token;
}

/**
 * Build a token descriptor set for an indexed list of unique tokens.
 */
function buildFieldIndex(text) {
    const normalized = normalizeSearchText(text);
    const rawTokens = normalized ? normalized.split(/\s+/) : [];
    const tokens = [];
    const seenTokens = new Set();
    const byFirstChar = new Map();
    const exactSet = new Set();
    const foldedSet = new Set();
    const stemmedSet = new Set();
    const groupIds = new Set();

    for (const t of rawTokens) {
        if (!t) continue;
        exactSet.add(t);
        const folded = collapseRepeats(t);
        foldedSet.add(folded);
        const stem = simpleStem(t);
        stemmedSet.add(stem);
        stemmedSet.add(collapseRepeats(stem));

        const g1 = TOKEN_GROUP_MAP.get(t);
        if (g1) g1.forEach((id) => groupIds.add(id));
        const g2 = TOKEN_GROUP_MAP.get(folded);
        if (g2) g2.forEach((id) => groupIds.add(id));
        const g3 = TOKEN_GROUP_MAP.get(stem);
        if (g3) g3.forEach((id) => groupIds.add(id));

        if (!seenTokens.has(t)) {
            seenTokens.add(t);
            tokens.push(t);
            const fc = folded[0];
            if (fc) {
                let bucket = byFirstChar.get(fc);
                if (!bucket) {
                    bucket = [];
                    byFirstChar.set(fc, bucket);
                }
                bucket.push({ raw: t, folded, cons: folded.replace(/[aeiou]/g, '') });
            }
        }
    }

    return {
        normalized,
        tokens,
        byFirstChar,
        exactSet,
        foldedSet,
        stemmedSet,
        groupIds
    };
}

/**
 * Extract the consonant skeleton of a token after collapsing repeated characters.
 */
function consonantSkeleton(token) {
    return collapseRepeats(token).replace(/[aeiou]/g, '');
}

/**
 * Weighted Damerau-Levenshtein distance tailored for voice-dictation / Hindi-English
 * transliteration noise: vowel<->vowel substitutions cost 0.4, adjacent swaps cost 0.85,
 * and consonant edits cost 1.0 (vowel<->consonant substitutions cost 1.2).
 */
function weightedEditDistance(a, b) {
    const la = a.length;
    const lb = b.length;
    if (la === 0) return lb;
    if (lb === 0) return la;

    const dp = Array.from({ length: la + 1 }, () => new Float64Array(lb + 1));
    for (let i = 0; i <= la; i++) dp[i][0] = i;
    for (let j = 0; j <= lb; j++) dp[0][j] = j;

    for (let i = 1; i <= la; i++) {
        const ca = a[i - 1];
        const va = VOWELS.has(ca);
        for (let j = 1; j <= lb; j++) {
            const cb = b[j - 1];
            const vb = VOWELS.has(cb);
            let subCost = 0;
            if (ca !== cb) {
                if (va && vb) subCost = 0.4;
                else if (va !== vb) subCost = 1.2;
                else subCost = 1.0;
            }

            let best = Math.min(
                dp[i - 1][j] + 1.0,
                dp[i][j - 1] + 1.0,
                dp[i - 1][j - 1] + subCost
            );

            if (i > 1 && j > 1 && ca === b[j - 2] && a[i - 2] === cb) {
                best = Math.min(best, dp[i - 2][j - 2] + 0.85);
            }
            dp[i][j] = best;
        }
    }

    return dp[la][lb];
}

/**
 * Check if query token matches a single indexed field, returning match strength (0 = miss).
 */
function matchTokenAgainstField(qTokenInfo, fieldIdx) {
    if (!fieldIdx || !fieldIdx.normalized) return 0;

    const { raw, folded, stem, foldedStem, groupIds } = qTokenInfo;

    // 1. Exact token or stem match
    if (fieldIdx.exactSet.has(raw)) return 1.0;
    if (fieldIdx.stemmedSet.has(stem) || fieldIdx.stemmedSet.has(foldedStem)) return 0.96;

    // 2. Collapsed-repeat match ("tappu" <-> "tapu", "bhootni" <-> "bhutni")
    if (fieldIdx.foldedSet.has(folded)) return 0.94;

    // 3. Domain synonym / character alias match ("topo" <-> "tapu", "mobile" <-> "phone")
    if (groupIds.size > 0) {
        for (const gid of groupIds) {
            if (fieldIdx.groupIds.has(gid)) return 0.86;
        }
    }

    // 4. Meaningful prefix match for >= 4 char words (e.g., "smart" -> "smartphone")
    if (raw.length >= 4) {
        const bucket = fieldIdx.byFirstChar.get(folded[0]);
        if (bucket) {
            for (const cand of bucket) {
                if (cand.raw.length > raw.length && (cand.raw.startsWith(raw) || cand.folded.startsWith(folded))) {
                    return 0.78;
                }
            }
        }
    }

    // 5. Bounded fuzzy match for >= 4 char words with matching starting letter
    // Reject purely numeric query tokens from fuzzy matching against random words.
    if (raw.length >= 4 && !/^\d+$/.test(raw)) {
        const maxCost = raw.length >= 7 ? 1.5 : 1.05;
        const qCons = consonantSkeleton(raw);
        const bucket = fieldIdx.byFirstChar.get(folded[0]);
        if (!bucket) return 0;

        for (const cand of bucket) {
            if (cand.raw.length < 4 || /^\d+$/.test(cand.raw)) continue;
            const cFolded = cand.folded;
            if (Math.abs(cFolded.length - folded.length) > 2) continue;

            // Require at least consonant similarity for short 4-char words (prevents "taps" vs "topo")
            if (folded.length === 4 && cFolded.length === 4 && qCons !== cand.cons) {
                continue;
            }

            const cost = weightedEditDistance(folded, cFolded);
            if (cost <= maxCost) {
                return Math.max(0.55, 0.75 - cost * 0.12);
            }
        }
    }

    return 0;
}

/**
 * Parse a user search query into normalized tokens, meaningful content tokens,
 * optional numeric episode intent, and phrase forms.
 */
export function parseSearchQuery(rawQuery) {
    const trimmed = String(rawQuery || '').trim().toLowerCase();
    // Strip the full show title phrase if pasted from YouTube without eating standalone character searches like "Taarak office".
    const withoutShowTitle = trimmed.replace(/\btaarak\s+mehta\s+ka\s+ooltah\s+chashmah\b/g, ' ');
    const normalized = normalizeSearchText(withoutShowTitle);
    const rawTokens = normalized ? normalized.split(/\s+/) : [];

    const isPureNumeric = /^\d+$/.test(trimmed);
    const numericTokens = rawTokens.filter((t) => /^\d+$/.test(t));
    // Extract explicit episode number if query is e.g. "4881", "ep 128", "episode 404"
    const contentRawTokens = rawTokens.filter((t) => t && !SEARCH_STOP_WORDS.has(t));
    const hasOnlyStopWords = rawTokens.length > 0 && contentRawTokens.length === 0;
    const effectiveTokens = hasOnlyStopWords ? rawTokens : contentRawTokens;

    let explicitEpNum = null;
    if (isPureNumeric) {
        explicitEpNum = parseInt(trimmed, 10);
    } else if (numericTokens.length === 1 && effectiveTokens.length === 1 && effectiveTokens[0] === numericTokens[0]) {
        explicitEpNum = parseInt(numericTokens[0], 10);
    }

    const tokenInfos = effectiveTokens.map((raw) => {
        const folded = collapseRepeats(raw);
        const stem = simpleStem(raw);
        const foldedStem = collapseRepeats(stem);
        const groupIds = new Set();
        const g1 = TOKEN_GROUP_MAP.get(raw);
        if (g1) g1.forEach((id) => groupIds.add(id));
        const g2 = TOKEN_GROUP_MAP.get(folded);
        if (g2) g2.forEach((id) => groupIds.add(id));
        const g3 = TOKEN_GROUP_MAP.get(stem);
        if (g3) g3.forEach((id) => groupIds.add(id));
        return { raw, folded, stem, foldedStem, groupIds };
    });

    return {
        raw: trimmed,
        normalized,
        contentPhrase: effectiveTokens.join(' '),
        isPureNumeric,
        explicitEpNum,
        tokens: tokenInfos
    };
}

/**
 * Attach associated storyline titles/synopses to episode objects so episode searches
 * also find episodes belonging to matching storyline arcs (e.g., "Tapu Sena's new smartphones").
 */
export function attachStorylineSearchContext(articles, storylines) {
    if (!Array.isArray(articles)) return;
    const arcs = Array.isArray(storylines) ? storylines : [];

    for (const article of articles) {
        if (!article) continue;
        const matchedArcTexts = [];
        const epNum = article.epNumber;

        if (Number.isFinite(epNum)) {
            for (const arc of arcs) {
                if (arc && epNum >= arc.startEp && epNum <= arc.endEp) {
                    if (arc.title) matchedArcTexts.push(arc.title);
                    if (arc.alternateTitles) matchedArcTexts.push(arc.alternateTitles);
                    if (arc.csvHighlight) matchedArcTexts.push(arc.csvHighlight);
                    if (arc.description) matchedArcTexts.push(arc.description);
                }
            }
        }

        article._storylineSearchText = matchedArcTexts.join(' ');
        EPISODE_INDEX_CACHE.delete(article);
    }
}

function getEpisodeIndex(article) {
    let cached = EPISODE_INDEX_CACHE.get(article);
    if (cached) return cached;

    const epStr = article.epNumber != null ? String(article.epNumber) : '';
    const titleIdx = buildFieldIndex(article.title || '');
    const descIdx = buildFieldIndex(article.description || '');
    const arcIdx = buildFieldIndex(article._storylineSearchText || '');
    const dateIdx = buildFieldIndex(article.airDate || '');
    const combinedNorm = [epStr, titleIdx.normalized, arcIdx.normalized, descIdx.normalized, dateIdx.normalized]
        .filter(Boolean)
        .join(' ');

    cached = {
        epStr,
        titleIdx,
        descIdx,
        arcIdx,
        dateIdx,
        combinedNorm
    };
    EPISODE_INDEX_CACHE.set(article, cached);
    return cached;
}

function getStorylineIndex(arc) {
    let cached = STORYLINE_INDEX_CACHE.get(arc);
    if (cached) return cached;

    const titleIdx = buildFieldIndex(`${arc.title || ''} ${arc.alternateTitles || ''}`);
    const descIdx = buildFieldIndex(`${arc.csvHighlight || ''} ${arc.description || ''}`);
    const rangeStr = `${arc.startEp || ''} ${arc.endEp || ''}`;

    cached = {
        rangeStr,
        titleIdx,
        descIdx,
        combinedNorm: `${titleIdx.normalized} ${descIdx.normalized} ${rangeStr}`.trim()
    };
    STORYLINE_INDEX_CACHE.set(arc, cached);
    return cached;
}

/**
 * Score an episode against a parsed query.
 * Returns 0 when the episode does not match, or a positive relevance score otherwise.
 */
export function scoreEpisodeSearch(article, parsedQuery) {
    if (!parsedQuery || !parsedQuery.raw) return 1;
    if (!article) return 0;

    const idx = getEpisodeIndex(article);
    const rawQ = parsedQuery.raw;

    // Numeric / "ep 128" prefix or exact match check
    if (parsedQuery.explicitEpNum !== null) {
        const targetStr = parsedQuery.isPureNumeric ? parsedQuery.raw : String(parsedQuery.explicitEpNum);
        if (idx.epStr === targetStr) return 10000;
        if (idx.epStr.startsWith(targetStr)) return 5000 - (idx.epStr.length - targetStr.length);
        // Match episode number substring or text descriptions mentioning the number at lower priority.
        if (idx.epStr.includes(targetStr)) return 2500;
        if (idx.titleIdx.exactSet.has(targetStr) || idx.descIdx.exactSet.has(targetStr)) return 400;
        return 0;
    }

    const qTokens = parsedQuery.tokens;
    if (!qTokens || qTokens.length === 0) return 0;

    let totalScore = 0;
    let matchedInTitleCount = 0;
    let matchedInDescCount = 0;
    let matchedInArcCount = 0;
    let exactTokenMatchCount = 0;

    for (const qTok of qTokens) {
        let bestFieldScore = 0;
        let maxStrength = 0;

        if (/^\d+$/.test(qTok.raw) && (idx.epStr === qTok.raw || idx.epStr.startsWith(qTok.raw))) {
            bestFieldScore = idx.epStr === qTok.raw ? 5.0 : 2.5;
            maxStrength = 1.0;
        }

        const titleStrength = matchTokenAgainstField(qTok, idx.titleIdx);
        if (titleStrength > 0) {
            matchedInTitleCount++;
            maxStrength = Math.max(maxStrength, titleStrength);
            bestFieldScore = Math.max(bestFieldScore, titleStrength * 4.5);
        }

        const descStrength = matchTokenAgainstField(qTok, idx.descIdx);
        if (descStrength > 0) {
            matchedInDescCount++;
            maxStrength = Math.max(maxStrength, descStrength);
            bestFieldScore = Math.max(bestFieldScore, descStrength * 2.4);
        }

        const arcStrength = matchTokenAgainstField(qTok, idx.arcIdx);
        if (arcStrength > 0) {
            matchedInArcCount++;
            maxStrength = Math.max(maxStrength, arcStrength);
            bestFieldScore = Math.max(bestFieldScore, arcStrength * 1.6);
        }

        const dateStrength = matchTokenAgainstField(qTok, idx.dateIdx);
        if (dateStrength > 0) {
            maxStrength = Math.max(maxStrength, dateStrength);
            bestFieldScore = Math.max(bestFieldScore, dateStrength * 1.1);
        }

        // Additive boost when an episode explicitly contains the token across multiple own fields
        if (titleStrength > 0 && descStrength > 0) {
            bestFieldScore += 0.6;
        } else if (descStrength > 0 && arcStrength > 0) {
            bestFieldScore += 0.35;
        }

        // Fallback verbatim substring match inside raw lowercase title/desc for hyphenated/compound words
        if (bestFieldScore === 0 && qTok.raw.length >= 3) {
            if (idx.titleIdx.normalized.includes(qTok.raw)) {
                matchedInTitleCount++;
                maxStrength = 0.9;
                bestFieldScore = 3.2;
            } else if (idx.descIdx.normalized.includes(qTok.raw) || idx.arcIdx.normalized.includes(qTok.raw)) {
                maxStrength = 0.8;
                bestFieldScore = 1.4;
            }
        }

        // All meaningful query tokens must match somewhere across episode metadata / storyline arc
        if (bestFieldScore === 0) {
            return 0;
        }

        if (maxStrength >= 0.94) {
            exactTokenMatchCount++;
        }

        totalScore += bestFieldScore;
    }

    // Strongly prefer literal/exact token matches over synonym or fuzzy matches
    if (exactTokenMatchCount === qTokens.length) {
        totalScore += 14;
    } else if (exactTokenMatchCount > 0) {
        totalScore += exactTokenMatchCount * 3.0;
    }

    // Relevance bonuses for phrase and multi-token co-occurrence in the same high-signal field
    if (parsedQuery.contentPhrase) {
        if (idx.titleIdx.normalized.includes(parsedQuery.contentPhrase)) {
            totalScore += 18;
        } else if (idx.descIdx.normalized.includes(parsedQuery.contentPhrase)) {
            totalScore += 10;
        } else if (idx.arcIdx.normalized.includes(parsedQuery.contentPhrase)) {
            totalScore += 6;
        }
    }

    if (rawQ.length >= 3 && idx.titleIdx.normalized.includes(rawQ)) {
        totalScore += 12;
    }

    if (matchedInTitleCount === qTokens.length) {
        totalScore += 10;
    } else if (matchedInTitleCount + matchedInDescCount >= qTokens.length && matchedInTitleCount > 0) {
        totalScore += 4 + matchedInTitleCount * 1.5;
    } else if (matchedInTitleCount > 0) {
        totalScore += matchedInTitleCount * 1.5;
    }

    if (matchedInArcCount === qTokens.length) {
        totalScore += 2.5;
    }

    return Math.round(totalScore * 100);
}

/**
 * Score a storyline arc against a parsed query.
 * Returns 0 when not matched, or a positive relevance score otherwise.
 */
export function scoreStorylineSearch(arc, parsedQuery) {
    if (!parsedQuery || !parsedQuery.raw) return 1;
    if (!arc) return 0;

    const idx = getStorylineIndex(arc);

    if (parsedQuery.explicitEpNum !== null) {
        const ep = parsedQuery.explicitEpNum;
        if (ep >= arc.startEp && ep <= arc.endEp) return 10000;
        if (String(arc.startEp).startsWith(String(ep)) || String(arc.endEp).startsWith(String(ep))) {
            return 4000;
        }
        return 0;
    }

    const qTokens = parsedQuery.tokens;
    if (!qTokens || qTokens.length === 0) return 0;

    let totalScore = 0;
    let titleMatches = 0;

    for (const qTok of qTokens) {
        let best = 0;
        const titleStrength = matchTokenAgainstField(qTok, idx.titleIdx);
        if (titleStrength > 0) {
            titleMatches++;
            best = Math.max(best, titleStrength * 4.0);
        }

        const descStrength = matchTokenAgainstField(qTok, idx.descIdx);
        if (descStrength > 0) {
            best = Math.max(best, descStrength * 2.0);
        }

        if (/^\d+$/.test(qTok.raw)) {
            const num = parseInt(qTok.raw, 10);
            if (num >= arc.startEp && num <= arc.endEp) {
                best = Math.max(best, 3.0);
            }
        }

        if (best === 0 && qTok.raw.length >= 3 && idx.combinedNorm.includes(qTok.raw)) {
            best = 1.4;
        }

        if (best === 0) return 0;
        totalScore += best;
    }

    if (parsedQuery.contentPhrase && idx.titleIdx.normalized.includes(parsedQuery.contentPhrase)) {
        totalScore += 15;
    }
    if (titleMatches === qTokens.length) {
        totalScore += 6;
    }

    return Math.round(totalScore * 100);
}

/**
 * Incrementally pre-warm search indexes for episodes and storylines without blocking the UI thread.
 */
export function warmSearchIndexes(articles, storylines, chunkSize = 150) {
    const epList = Array.isArray(articles) ? articles : [];
    const arcList = Array.isArray(storylines) ? storylines : [];
    let epCursor = 0;
    let arcCursor = 0;

    function runChunk() {
        const epEnd = Math.min(epCursor + chunkSize, epList.length);
        while (epCursor < epEnd) {
            const art = epList[epCursor++];
            if (art) getEpisodeIndex(art);
        }

        if (epCursor >= epList.length) {
            const arcEnd = Math.min(arcCursor + chunkSize, arcList.length);
            while (arcCursor < arcEnd) {
                const arc = arcList[arcCursor++];
                if (arc) getStorylineIndex(arc);
            }
        }

        if (epCursor < epList.length || arcCursor < arcList.length) {
            if (typeof setTimeout === 'function') {
                setTimeout(runChunk, 16);
            }
        }
    }

    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(runChunk, { timeout: 1500 });
    } else if (typeof setTimeout === 'function') {
        setTimeout(runChunk, 250);
    }
}

