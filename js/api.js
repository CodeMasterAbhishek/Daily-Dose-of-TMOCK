/**
 * API module for fetching TMKOC dataset and transforming into DailyDose article objects.
 */
import { EPISODE_FALLBACK_THUMB } from './utils.js?v=68';

function getCategoryForEp(epNum) {
    if (epNum <= 500) return 'Classic';
    if (epNum <= 1500) return 'Golden';
    if (epNum <= 3000) return 'Modern';
    return 'Recent';
}

function getAirDateForEp(epNum) {
    // Generate realistic air date based on episode number
    let epDate;
    if (epNum >= 4824) {
        // Ep 4824 aired Thursday, 24 Sep 2026. TMKOC airs 6 days/week (Mon-Sat, skipping Sun).
        const anchorDate = new Date(2026, 8, 24); // 24 Sep 2026
        const diff = epNum - 4824;
        let cur = new Date(anchorDate.getTime());
        for (let i = 0; i < diff; i++) {
            cur.setDate(cur.getDate() + 1);
            if (cur.getDay() === 0) { // Sunday, skip
                cur.setDate(cur.getDate() + 1);
            }
        }
        epDate = cur;
    } else {
        const startDate = new Date(2008, 6, 28); // July 28, 2008 (Ep 1 premiere)
        const daysOffset = Math.floor(epNum * 1.3728);
        epDate = new Date(startDate.getTime() + daysOffset * 86400000);
    }

    // Released episodes should never show an air date in the future
    const now = new Date();
    if (epDate > now) {
        epDate = now;
    }

    return epDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function extractRealDate(title, epNum) {
    if (title) {
        const dateMatch = title.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9}),?\s+(20\d{2})\b/);
        if (dateMatch) {
            const day = dateMatch[1].padStart(2, '0');
            const month = dateMatch[2].substring(0, 3);
            const year = dateMatch[3];
            return `${day} ${month} ${year}`;
        }
    }
    return getAirDateForEp(epNum);
}

let lastEpisodesFetchFailed = false;

export function didLastEpisodesFetchFail() {
    return lastEpisodesFetchFailed;
}

async function fetchJsonWithTimeoutRetry(url, { timeoutMs = 15000, retries = 2 } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
            const response = await fetch(url, controller ? { signal: controller.signal } : undefined);
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            return await response.json();
        } catch (err) {
            lastErr = err;
            if (attempt < retries) {
                await new Promise((resolve) => setTimeout(resolve, 450 * (attempt + 1)));
            }
        } finally {
            if (timer) clearTimeout(timer);
        }
    }
    throw lastErr || new Error(`Failed to fetch ${url}`);
}

export async function fetchNewsData() {
    lastEpisodesFetchFailed = false;
    try {
        const cacheBuster = Math.floor(Date.now() / 600000); // 10 minutes cache
        const db = await fetchJsonWithTimeoutRetry(`data/episodes.json?t=${cacheBuster}`, {
            timeoutMs: 16000,
            retries: 2
        });
        const articles = [];

        // Helper to format seconds to MM:SS
        const formatTime = (totalSeconds) => {
            if (!totalSeconds) return '21:45';
            const m = Math.floor(totalSeconds / 60);
            const s = totalSeconds % 60;
            return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
        };

        for (const epKey in db) {
            const data = db[epKey];
            const realEpNum = data.epNumber;
            const category = getCategoryForEp(realEpNum);
            
            // Format AirDate
            const airDate = (data.releaseDate && data.releaseDate.trim()) 
                ? data.releaseDate.trim() 
                : extractRealDate(data.title, realEpNum);
            let pubDateStr = new Date().toISOString();
            if (airDate) {
                try {
                    // If it looks like YYYY-MM-DD
                    if (airDate.match(/^\d{4}-\d{2}-\d{2}$/)) {
                        const parsed = new Date(airDate);
                        if (!isNaN(parsed.getTime())) {
                            pubDateStr = parsed.toISOString();
                        }
                    } else {
                        const dateParts = airDate.split(/\s+/);
                        if (dateParts.length >= 3) {
                            const monthLookup = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
                            let dayStr = dateParts[0].replace(/,/g, '');
                            let monthStr = dateParts[1].replace(/,/g, '');
                            if (isNaN(parseInt(dayStr, 10))) {
                                const temp = dayStr;
                                dayStr = monthStr;
                                monthStr = temp;
                            }
                            const day = parseInt(dayStr, 10);
                            const month = monthStr.substring(0, 3).toLowerCase();
                            const year = parseInt(dateParts[2], 10);
                            if (!isNaN(day) && monthLookup[month] !== undefined && !isNaN(year)) {
                                const utcDate = new Date(Date.UTC(year, monthLookup[month], day));
                                if (!isNaN(utcDate.getTime())) {
                                    pubDateStr = utcDate.toISOString();
                                }
                            }
                        }
                    }
                } catch (e) {
                    // Fall back safely to default timestamp
                }
            }

            // Always use YouTube thumbnails (SonyLIV CDN blocks cross-origin browser requests)
            let image = data.yt_main
                ? `https://img.youtube.com/vi/${data.yt_main}/hqdefault.jpg`
                : EPISODE_FALLBACK_THUMB;

            // Description fallback
            const desc = data.description && data.description.trim() !== '' 
                         ? data.description 
                         : `Watch full single episode ${realEpNum} of Gokuldham Society adventures.`;

            articles.push({
                id: `ep_${realEpNum}`,
                epNumber: realEpNum,
                title: data.title || `Episode ${realEpNum} - Taarak Mehta Ka Ooltah Chashmah`,
                description: desc,
                category: category,
                source: 'SONY SAB',
                url: data.yt_main ? `https://www.youtube.com/watch?v=${data.yt_main}` : '',
                videoId: data.yt_main || '',
                startTime: data.startTime || 0,
                endTime: data.endTime || null,
                robustFallbacks: data.yt_backups || [],
                robustShorts: data.yt_shorts || [],
                blockedIn: Array.isArray(data.blockedIn) ? data.blockedIn : [],
                shortDurationSeconds: Number(data.shortDurationSeconds) || 0,
                videoMeta: (data.videoMeta && typeof data.videoMeta === 'object') ? data.videoMeta : null,
                image: image,
                airDate: airDate,
                durationText: formatTime(data.durationSeconds),
                publishedAt: pubDateStr
            });
        }

        return articles.sort((a, b) => b.epNumber - a.epNumber);

    } catch (error) {
        lastEpisodesFetchFailed = true;
        console.error("Could not fetch TMKOC JSON dataset:", error);
        return [];
    }
}

export async function fetchStorylines() {
    try {
        const cacheBuster = Math.floor(Date.now() / 600000); // Reuse 10-minute CDN/browser cache
        const data = await fetchJsonWithTimeoutRetry(`data/storylines.json?t=${cacheBuster}`, {
            timeoutMs: 12000,
            retries: 2
        });
        // Sort in decreasing order (newest storylines first)
        return Array.isArray(data) ? data.sort((a, b) => b.startEp - a.startEp) : [];
    } catch (e) {
        console.error("Could not fetch storylines dataset:", e);
        return [];
    }
}
