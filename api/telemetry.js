import crypto from 'node:crypto';

const REACTION_KEYS = ['spark', 'fire', 'rocket', 'heart'];
const THEME_KEYS = ['amber', 'cyan', 'emerald', 'violet', 'crimson'];
const ALIAS_PREFIXES = ['Cyber', 'Quantum', 'Neon', 'Cosmic', 'Hyper', 'Nova', 'Solar', 'Aero', 'Pixel', 'Orbit', 'Pulse', 'Turbo'];
const ALIAS_SUFFIXES = ['Kite', 'Fox', 'Spark', 'Hawk', 'Wolf', 'Byte', 'Comet', 'Node', 'Bolt', 'Lynx', 'Viper', 'Wave'];

function isValidPresetAlias(handle) {
    const m = /^([A-Z][a-z]+)([A-Z][a-z]+)-(\d{2})$/.exec(String(handle || ''));
    if (!m) return false;
    return ALIAS_PREFIXES.includes(m[1]) && ALIAS_SUFFIXES.includes(m[2]);
}

function getCountryCode(req) {
    const raw = String(req.headers['x-vercel-ip-country'] || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(raw) && raw !== 'XX' && raw !== 'T1') return raw;
    return null;
}

let cachedAccessToken = null;
let cachedTokenExpiry = 0;

function base64UrlEncode(input) {
    return Buffer.from(input)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

async function getServiceAccountToken(clientEmail, rawPrivateKey) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (cachedAccessToken && nowSec < cachedTokenExpiry - 60) {
        return cachedAccessToken;
    }

    const privateKey = rawPrivateKey.replace(/\\n/g, '\n');
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64UrlEncode(JSON.stringify({
        iss: clientEmail,
        scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600
    }));

    const signingInput = `${header}.${payload}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingInput);
    const signature = signer.sign(privateKey, 'base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');

    const assertion = `${signingInput}.${signature}`;
    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion
        })
    });

    if (!res.ok) {
        throw new Error(`OAuth token exchange failed (${res.status})`);
    }
    const tokenData = await res.json();
    cachedAccessToken = tokenData.access_token;
    cachedTokenExpiry = nowSec + (Number(tokenData.expires_in) || 3600);
    return cachedAccessToken;
}

async function getDbConfig() {
    const rawUrl = (process.env.FIREBASE_DATABASE_URL || '').trim();
    const dbUrl = rawUrl.replace(/\/+$/, '');
    const secret = (process.env.FIREBASE_DATABASE_SECRET || process.env.FIREBASE_AUTH_TOKEN || '').trim();
    const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
    const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').trim();
    const salt = (process.env.VISITOR_HASH_SALT || 'devlk-rtdb-salt').trim();

    let authParam = '';
    if (clientEmail && privateKey) {
        const accessToken = await getServiceAccountToken(clientEmail, privateKey);
        authParam = `access_token=${encodeURIComponent(accessToken)}`;
    } else if (secret) {
        authParam = `auth=${encodeURIComponent(secret)}`;
    }

    return { dbUrl, authParam, salt };
}

function buildUrl(dbUrl, authParam, path) {
    const cleanPath = path.replace(/^\/+/, '');
    const base = `${dbUrl}/${cleanPath}.json`;
    return authParam ? `${base}?${authParam}` : base;
}

async function rtdbGet(dbUrl, authParam, path, withEtag = false) {
    const headers = withEtag ? { 'X-Firebase-ETag': 'true' } : {};
    const res = await fetch(buildUrl(dbUrl, authParam, path), { headers });
    if (!res.ok) {
        throw new Error(`RTDB GET ${path} failed (${res.status})`);
    }
    const data = await res.json();
    return withEtag ? { data, etag: res.headers.get('etag') } : data;
}

async function rtdbPut(dbUrl, authParam, path, value, etag = null) {
    const headers = { 'Content-Type': 'application/json' };
    if (etag) headers['if-match'] = etag;
    const res = await fetch(buildUrl(dbUrl, authParam, path), {
        method: 'PUT',
        headers,
        body: JSON.stringify(value)
    });
    return res;
}

async function rtdbPatch(dbUrl, authParam, path, value) {
    const res = await fetch(buildUrl(dbUrl, authParam, path), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value)
    });
    if (!res.ok) throw new Error(`RTDB PATCH ${path} failed (${res.status})`);
    return res.json();
}

async function rtdbPost(dbUrl, authParam, path, value) {
    const res = await fetch(buildUrl(dbUrl, authParam, path), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value)
    });
    if (!res.ok) throw new Error(`RTDB POST ${path} failed (${res.status})`);
    return res.json();
}

async function atomicDelta(dbUrl, authParam, path, delta) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const { data, etag } = await rtdbGet(dbUrl, authParam, path, true);
        const current = typeof data === 'number' && Number.isFinite(data) ? data : 0;
        const next = Math.max(0, current + delta);
        const res = await rtdbPut(dbUrl, authParam, path, next, etag);
        if (res.ok) return next;
        if (res.status !== 412) {
            throw new Error(`RTDB atomic PUT ${path} failed (${res.status})`);
        }
    }
    const fallback = await rtdbGet(dbUrl, authParam, path);
    return typeof fallback === 'number' ? fallback : 0;
}

function getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.length > 0) {
        return fwd.split(',')[0].trim();
    }
    const real = req.headers['x-real-ip'];
    if (typeof real === 'string' && real.length > 0) return real.trim();
    return req.socket?.remoteAddress || 'unknown';
}

function shaHash(input, salt) {
    return crypto.createHash('sha256').update(`${salt}:${input}`).digest('hex').slice(0, 28);
}

function sanitizeText(val, maxLen) {
    return String(val || '')
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function formatLeaderboard(raw, game) {
    if (!raw || typeof raw !== 'object') return [];
    const list = Object.entries(raw)
        .map(([id, item]) => ({
            id,
            handle: sanitizeText(item?.handle, 20),
            score: Number(item?.score) || 0,
            createdAt: Number(item?.createdAt) || 0
        }))
        .filter(item => item.handle && item.score > 0);

    list.sort((a, b) => (game === 'reflex' ? a.score - b.score : b.score - a.score));
    return list.slice(0, 5);
}

function countPresence(raw) {
    if (!raw || typeof raw !== 'object') return 1;
    const now = Date.now();
    let count = 0;
    for (const val of Object.values(raw)) {
        if (val && typeof val.ts === 'number' && now - val.ts <= 95_000) {
            count++;
        }
    }
    return Math.max(1, count);
}

async function readAllSnapshot(dbUrl, authParam) {
    const portfolio = (await rtdbGet(dbUrl, authParam, 'portfolio')) || {};
    const views = typeof portfolio?.stats?.views === 'number' ? portfolio.stats.views : 0;
    const reactions = {
        spark: Number(portfolio?.reactions?.spark) || 0,
        fire: Number(portfolio?.reactions?.fire) || 0,
        rocket: Number(portfolio?.reactions?.rocket) || 0,
        heart: Number(portfolio?.reactions?.heart) || 0
    };
    const projectLikes = portfolio?.projectLikes && typeof portfolio.projectLikes === 'object'
        ? portfolio.projectLikes
        : {};
    const leaderboards = {
        reflex: formatLeaderboard(portfolio?.leaderboard?.reflex, 'reflex'),
        sprint: formatLeaderboard(portfolio?.leaderboard?.sprint, 'sprint')
    };
    const onlineNow = countPresence(portfolio?.presence);
    const countries = portfolio?.countries && typeof portfolio.countries === 'object'
        ? portfolio.countries
        : {};
    const themeVotes = {};
    for (const t of THEME_KEYS) {
        themeVotes[t] = Math.max(0, Number(portfolio?.themeVotes?.[t]) || 0);
    }
    return {
        firebaseConnected: true,
        views,
        onlineNow,
        reactions,
        projectLikes,
        countries,
        themeVotes,
        leaderboards
    };
}

function defaultOfflinePayload() {
    return {
        firebaseConnected: false,
        views: 0,
        onlineNow: 1,
        reactions: { spark: 0, fire: 0, rocket: 0, heart: 0 },
        projectLikes: {},
        countries: {},
        themeVotes: { amber: 0, cyan: 0, emerald: 0, violet: 0, crimson: 0 },
        leaderboards: { reflex: [], sprint: [] }
    };
}

export default async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    const { dbUrl, authParam, salt } = await getDbConfig();
    if (!dbUrl) {
        return res.status(200).json(defaultOfflinePayload());
    }

    const ip = getClientIp(req);
    const ua = String(req.headers['user-agent'] || 'ua');
    const ipUaHash = shaHash(`${ip}|${ua}`, salt);

    let body = {};
    if (req.method === 'POST') {
        const origin = req.headers.origin;
        const host = req.headers.host;
        if (origin && host) {
            try {
                if (new URL(origin).host !== host) {
                    return res.status(403).json({ error: 'Forbidden origin' });
                }
            } catch {
                return res.status(403).json({ error: 'Invalid origin' });
            }
        }
        try {
            const rawStr = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
            if (rawStr && rawStr.length > 4096) {
                return res.status(413).json({ error: 'Payload too large' });
            }
            body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        } catch {
            return res.status(400).json({ error: 'Invalid JSON body' });
        }
    }

    const action = req.method === 'GET'
        ? String(req.query?.action || 'snapshot')
        : String(body?.action || 'snapshot');

    try {
        // Presence update helper for active sessions
        const sessionKey = sanitizeText(body?.sessionId || req.query?.sessionId, 48);
        const presenceHash = sessionKey ? shaHash(sessionKey, salt) : ipUaHash;

        if (req.method === 'GET' || action === 'snapshot') {
            await rtdbPut(dbUrl, authParam, `portfolio/presence/${presenceHash}`, { ts: Date.now() }).catch(() => {});
            const snapshot = await readAllSnapshot(dbUrl, authParam);
            return res.status(200).json(snapshot);
        }

        if (action === 'visit') {
            const clientToken = sanitizeText(body?.visitorId, 64);
            const tokenHash = clientToken ? shaHash(`tok:${clientToken}`, salt) : null;

            const [existingIp, existingToken] = await Promise.all([
                rtdbGet(dbUrl, authParam, `portfolio/visitors/${ipUaHash}`),
                tokenHash ? rtdbGet(dbUrl, authParam, `portfolio/visitorTokens/${tokenHash}`) : Promise.resolve(null)
            ]);

            await rtdbPut(dbUrl, authParam, `portfolio/presence/${presenceHash}`, { ts: Date.now() }).catch(() => {});

            if (existingIp || existingToken) {
                const now = Date.now();
                await rtdbPatch(dbUrl, authParam, `portfolio/visitors/${ipUaHash}`, { lastSeen: now }).catch(() => {});
                if (tokenHash) {
                    await rtdbPatch(dbUrl, authParam, `portfolio/visitorTokens/${tokenHash}`, { lastSeen: now }).catch(() => {});
                }
                const snapshot = await readAllSnapshot(dbUrl, authParam);
                return res.status(200).json({ ...snapshot, uniqueCounted: false });
            }

            const now = Date.now();
            const country = getCountryCode(req);
            const views = await atomicDelta(dbUrl, authParam, 'portfolio/stats/views', 1);
            await Promise.all([
                rtdbPut(dbUrl, authParam, `portfolio/visitors/${ipUaHash}`, { firstSeen: now, lastSeen: now }),
                tokenHash
                    ? rtdbPut(dbUrl, authParam, `portfolio/visitorTokens/${tokenHash}`, { firstSeen: now, lastSeen: now })
                    : Promise.resolve(),
                country
                    ? atomicDelta(dbUrl, authParam, `portfolio/countries/${country}`, 1)
                    : Promise.resolve()
            ]);

            const snapshot = await readAllSnapshot(dbUrl, authParam);
            return res.status(200).json({ ...snapshot, views, uniqueCounted: true });
        }

        if (action === 'heartbeat') {
            await rtdbPut(dbUrl, authParam, `portfolio/presence/${presenceHash}`, { ts: Date.now() });
            const presence = await rtdbGet(dbUrl, authParam, 'portfolio/presence');
            if (presence && typeof presence === 'object') {
                const now = Date.now();
                const staleDeletes = {};
                for (const [k, v] of Object.entries(presence)) {
                    if (!v || typeof v.ts !== 'number' || now - v.ts > 180_000) {
                        staleDeletes[k] = null;
                    }
                }
                if (Object.keys(staleDeletes).length > 0) {
                    await rtdbPatch(dbUrl, authParam, 'portfolio/presence', staleDeletes).catch(() => {});
                }
            }
            return res.status(200).json({ firebaseConnected: true, onlineNow: countPresence(presence) });
        }

        if (action === 'react') {
            const type = String(body?.type || '').toLowerCase();
            if (!REACTION_KEYS.includes(type)) {
                return res.status(400).json({ error: 'Invalid reaction type' });
            }
            const lockPath = `portfolio/reactionLocks/${ipUaHash}/${type}`;
            const already = await rtdbGet(dbUrl, authParam, lockPath);
            if (already) {
                await rtdbPut(dbUrl, authParam, lockPath, null);
                const count = await atomicDelta(dbUrl, authParam, `portfolio/reactions/${type}`, -1);
                return res.status(200).json({ firebaseConnected: true, type, active: false, count });
            } else {
                await rtdbPut(dbUrl, authParam, lockPath, Date.now());
                const count = await atomicDelta(dbUrl, authParam, `portfolio/reactions/${type}`, 1);
                return res.status(200).json({ firebaseConnected: true, type, active: true, count });
            }
        }

        if (action === 'project_like') {
            const pid = sanitizeText(body?.projectId, 4);
            if (!/^(0[1-9]|1[0-8])$/.test(pid)) {
                return res.status(400).json({ error: 'Invalid projectId' });
            }
            const lockPath = `portfolio/projectLikeLocks/${ipUaHash}/${pid}`;
            const already = await rtdbGet(dbUrl, authParam, lockPath);
            if (already) {
                await rtdbPut(dbUrl, authParam, lockPath, null);
                const count = await atomicDelta(dbUrl, authParam, `portfolio/projectLikes/${pid}`, -1);
                return res.status(200).json({ firebaseConnected: true, projectId: pid, liked: false, count });
            } else {
                await rtdbPut(dbUrl, authParam, lockPath, Date.now());
                const count = await atomicDelta(dbUrl, authParam, `portfolio/projectLikes/${pid}`, 1);
                return res.status(200).json({ firebaseConnected: true, projectId: pid, liked: true, count });
            }
        }

        if (action === 'theme_vote') {
            const theme = String(body?.theme || '').toLowerCase();
            if (!THEME_KEYS.includes(theme)) {
                return res.status(400).json({ error: 'Invalid theme' });
            }
            const voterPath = `portfolio/themeVoters/${ipUaHash}`;
            const prevTheme = await rtdbGet(dbUrl, authParam, voterPath);
            if (prevTheme !== theme) {
                if (typeof prevTheme === 'string' && THEME_KEYS.includes(prevTheme)) {
                    await atomicDelta(dbUrl, authParam, `portfolio/themeVotes/${prevTheme}`, -1).catch(() => {});
                }
                await atomicDelta(dbUrl, authParam, `portfolio/themeVotes/${theme}`, 1);
                await rtdbPut(dbUrl, authParam, voterPath, theme);
            }
            const rawVotes = (await rtdbGet(dbUrl, authParam, 'portfolio/themeVotes')) || {};
            const themeVotes = {};
            for (const t of THEME_KEYS) {
                themeVotes[t] = Math.max(0, Number(rawVotes?.[t]) || 0);
            }
            return res.status(200).json({ firebaseConnected: true, theme, themeVotes });
        }

        if (action === 'leaderboard') {
            const game = String(body?.game || '').toLowerCase();
            const handle = sanitizeText(body?.handle, 24);
            const score = Number(body?.score);

            if (!isValidPresetAlias(handle)) {
                return res.status(400).json({ error: 'Only preset hacker aliases are allowed' });
            }
            if (game === 'reflex' && (!Number.isFinite(score) || score < 80 || score > 2000)) {
                return res.status(400).json({ error: 'Invalid reflex score' });
            }
            if (game === 'sprint' && (!Number.isFinite(score) || score < 5 || score > 250)) {
                return res.status(400).json({ error: 'Invalid sprint WPM' });
            }
            if (game !== 'reflex' && game !== 'sprint') {
                return res.status(400).json({ error: 'Invalid game type' });
            }

            const lbRatePath = `portfolio/leaderboardCooldown/${ipUaHash}`;
            const lastLbPost = Number(await rtdbGet(dbUrl, authParam, lbRatePath)) || 0;
            if (Date.now() - lastLbPost < 15_000) {
                return res.status(429).json({ error: 'Please wait 15 seconds before submitting another score' });
            }

            const now = Date.now();
            await rtdbPost(dbUrl, authParam, `portfolio/leaderboard/${game}`, {
                handle,
                score: Math.round(score),
                createdAt: now
            });
            await rtdbPut(dbUrl, authParam, lbRatePath, now);

            const raw = await rtdbGet(dbUrl, authParam, `portfolio/leaderboard/${game}`);
            return res.status(200).json({
                firebaseConnected: true,
                game,
                entries: formatLeaderboard(raw, game)
            });
        }

        return res.status(400).json({ error: 'Unknown action' });
    } catch (err) {
        return res.status(502).json({
            ...defaultOfflinePayload(),
            error: 'Firebase Realtime Database unreachable'
        });
    }
}
