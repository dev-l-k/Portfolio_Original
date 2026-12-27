const GITHUB_ACCOUNTS = ['dev-l-k', 'test3421699', 'project3421699', 'project974403'];
const CACHE_TTL_MS = 30 * 60 * 1000;

let cachedData = null;
let cachedAt = 0;

async function fetchAccountSummary(handle) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const headers = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'DEV-L-KAKKOTH-Portfolio'
    };

    try {
        const [userRes, reposRes] = await Promise.all([
            fetch(`https://api.github.com/users/${encodeURIComponent(handle)}`, { headers, signal: controller.signal }),
            fetch(`https://api.github.com/users/${encodeURIComponent(handle)}/repos?sort=pushed&per_page=4&type=owner`, { headers, signal: controller.signal })
        ]);

        if (!userRes.ok || !reposRes.ok) {
            return { handle, publicRepos: 0, followers: 0, repos: [], ok: false };
        }

        const user = await userRes.json();
        const reposRaw = await reposRes.json();
        const repos = Array.isArray(reposRaw)
            ? reposRaw
                .filter(r => r && !r.fork && typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/'))
                .map(r => ({
                    account: handle,
                    name: String(r.name || '').slice(0, 60),
                    description: String(r.description || 'Active repository build').slice(0, 140),
                    language: String(r.language || 'Web').slice(0, 24),
                    stars: Number(r.stargazers_count) || 0,
                    pushedAt: String(r.pushed_at || ''),
                    url: r.html_url
                }))
            : [];

        return {
            handle,
            publicRepos: Number(user?.public_repos) || repos.length,
            followers: Number(user?.followers) || 0,
            repos,
            ok: true
        };
    } catch {
        return { handle, publicRepos: 0, followers: 0, repos: [], ok: false };
    } finally {
        clearTimeout(timer);
    }
}

export default async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=3600');

    if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const now = Date.now();
    if (cachedData && now - cachedAt < CACHE_TTL_MS) {
        return res.status(200).json(cachedData);
    }

    const results = await Promise.all(GITHUB_ACCOUNTS.map(fetchAccountSummary));
    const anyOk = results.some(r => r.ok);

    const accounts = {};
    let totalPublicRepos = 0;
    const mergedRepos = [];

    for (const item of results) {
        accounts[item.handle] = {
            publicRepos: item.publicRepos,
            followers: item.followers,
            ok: item.ok
        };
        totalPublicRepos += item.publicRepos;
        mergedRepos.push(...item.repos);
    }

    mergedRepos.sort((a, b) => Date.parse(b.pushedAt || '0') - Date.parse(a.pushedAt || '0'));

    const payload = {
        live: anyOk,
        totalPublicRepos,
        accounts,
        recentRepos: mergedRepos.slice(0, 8),
        fetchedAt: new Date(now).toISOString()
    };

    if (anyOk) {
        cachedData = payload;
        cachedAt = now;
    }

    return res.status(200).json(payload);
}
