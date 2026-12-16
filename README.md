# DEV L KAKKOTH — Portfolio V2 (Vercel + Firebase Realtime Database)

An adaptive portfolio powered by **Vercel Serverless Functions** and **Firebase Realtime Database**, keeping all database credentials strictly in environment variables (never exposed in client HTML/JS).

## 1. Lock Down Firebase Console (Safe Database Setup)

1. Open [Firebase Console](https://console.firebase.google.com/) and create/open your project.
2. Go to **Build → Realtime Database → Create Database** (pick your region and start in **Locked mode**).
3. Copy your database URL from the **Data** tab (for example `https://your-project-id-default-rtdb.firebaseio.com`).
4. Go to **Realtime Database → Rules** and set strict **locked** rules so no public client can directly read, edit, or wipe your database:
   ```json
   {
     "rules": {
       ".read": false,
       ".write": false
     }
   }
   ```
   Click **Publish**.
5. Go to **Project Settings (gear icon) → Service accounts → Generate new private key** (Node.js):
   - Download the JSON key file (keep it private, never commit it!).
   - Open it and copy `client_email` and `private_key` (keep `\n` newlines as `\n` inside quotes in `.env`).
   *(Alternative: if your project still shows **Database secrets**, you can use `FIREBASE_DATABASE_SECRET` instead.)*

## 2. Configure `.env` Locally

You do **not** need `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, or `FIREBASE_APP_ID`.
In `/sdcard/Projects/PORTFOLIO2/.env` (already ignored by `.gitignore`), you only need:

```env
FIREBASE_DATABASE_URL=https://your-project-id-default-rtdb.firebaseio.com
FIREBASE_CLIENT_EMAIL=firebase-adminsdk-xxxxx@your-project-id.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
VISITOR_HASH_SALT=any-long-random-secret-string
```

*(If you use `FIREBASE_DATABASE_SECRET`, you can use that instead of `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`.)*

## 3. Run Locally & Test

- **Option A (Zero-install Node 18+ local server):**
  ```bash
  node dev-server.mjs
  ```
  Open `http://localhost:3000`.
- **Option B (Vercel CLI):**
  ```bash
  npx vercel dev
  ```
- **Verify everything works:**
  1. Check the Hero telemetry bar shows a green dot and `Views: 1`, `Online: 1`.
  2. Reload the page (`Ctrl+R` / refresh) — `Views` must stay `1` (never re-increments!).
  3. Open Incognito or clear `localStorage` and reload — `Views` still stays `1` because server-side SHA-256 deduplication recognizes your browser/network hash.
  4. Test clicking reactions (`⚡`), project `★` upvotes, and Arcade Leaderboard (`#lab`), then refresh Firebase Console **Data** tab to see `/portfolio/` nodes appear live.

## 4. Deploy Safely to Vercel

1. Push `PORTFOLIO2` to GitHub (confirm `.env` is NOT committed).
2. Import the repo in **Vercel → Add New Project**.
3. Under **Settings → Environment Variables**, add:
   - `FIREBASE_DATABASE_URL`
   - `FIREBASE_CLIENT_EMAIL`
   - `FIREBASE_PRIVATE_KEY` (paste the raw key; `telemetry.js` handles both real newlines and `\n`)
   - `VISITOR_HASH_SALT`
4. Deploy (`npx vercel --prod` or push to `main`).
