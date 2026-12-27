import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import telemetryHandler from './api/telemetry.js';
import githubHandler from './api/github.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

function loadEnvFile(filePath) {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        let val = trimmed.slice(eqIdx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (!(key in process.env)) {
            process.env[key] = val;
        }
    }
}

loadEnvFile(path.join(__dirname, '.env'));

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.png': 'image/png',
    '.mp4': 'video/mp4',
    '.xml': 'application/xml; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8'
};

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://localhost:${PORT}`);
    const pathname = urlObj.pathname;

    if (pathname === '/api/telemetry' || pathname === '/api/github') {
        req.query = Object.fromEntries(urlObj.searchParams.entries());
        req.body = req.method === 'POST' ? await readBody(req) : undefined;
        res.status = code => {
            res.statusCode = code;
            return res;
        };
        res.json = obj => {
            if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(obj));
            return res;
        };
        return pathname === '/api/github' ? githubHandler(req, res) : telemetryHandler(req, res);
    }

    const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const targetPath = path.resolve(__dirname, safeRel);
    if (!targetPath.startsWith(__dirname) || safeRel.startsWith('.env') || safeRel.startsWith('api/')) {
        res.statusCode = 403;
        return res.end('Forbidden');
    }

    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
        const ext = path.extname(targetPath).toLowerCase();
        const stat = fs.statSync(targetPath);
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.setHeader('Content-Type', contentType);
        res.setHeader('Accept-Ranges', 'bytes');

        const range = req.headers.range;
        if (range && ext === '.mp4') {
            const match = /^bytes=(\d*)-(\d*)$/.exec(range);
            if (!match) {
                res.statusCode = 416;
                res.setHeader('Content-Range', `bytes */${stat.size}`);
                return res.end();
            }
            const start = match[1] ? Number(match[1]) : 0;
            const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
            if (start >= stat.size || start > end) {
                res.statusCode = 416;
                res.setHeader('Content-Range', `bytes */${stat.size}`);
                return res.end();
            }
            res.statusCode = 206;
            res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
            res.setHeader('Content-Length', String(end - start + 1));
            return fs.createReadStream(targetPath, { start, end }).pipe(res);
        }

        res.setHeader('Content-Length', String(stat.size));
        return fs.createReadStream(targetPath).pipe(res);
    }

    res.statusCode = 404;
    res.end('Not Found');
});

server.listen(PORT, () => {
    console.log(`PORTFOLIO2 local server running at http://localhost:${PORT}`);
});
