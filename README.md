# 🎁 Family Secret Santa

A cozy, email-free, mobile-first Secret Santa web app built for families. Everyone finds their own name, locks it with a secret 4-digit PIN, and unwraps their randomized Secret Santa match with smooth animations.

## Features

- **Zero emails or sign-ups:** Pick your name from the family list and set a personal 4-digit PIN.
- **Strictly fair randomization:** Cryptographically random derangement (`crypto.randomInt`) guarantees:
  - Nobody ever gets themself.
  - No two people ever get the same recipient.
- **Private & secure:**
  - Server-side `scrypt` PIN hashing + constant-time comparisons.
  - `HttpOnly`, `SameSite=Lax` HMAC-signed session cookies (with `__Host-` + `Secure` automatically on HTTPS).
  - Rate limiting / cooldown protection against PIN guessing and wrong organizer passwords.
  - Strict Content Security Policy (per-request nonce, `require-trusted-types-for 'script'`, `style-src 'self'`), Fetch Metadata protection, and zero pairings exposed to public endpoints.
- **Spoiler-free Organizer Dashboard (`/admin`):**
  - Protected by the organizer password (default: `2721`).
  - Paste or edit the family list (one name per line, automatic deduplication + comma-split helper).
  - See who has set a PIN and who has seen their match — **without revealing who got whom**.
  - Reset a family member's forgotten PIN (their pairing stays the same!).
  - **Randomize All Again** button (with optional checkbox to also reset everyone's PINs).
- **Festive & mobile-friendly:** Snowfall with Pause/Resume toggle, 3D animated gift box unwrap + confetti reveal, front-page **How It Works** steps, and Gift Rules (`under ₹500/-`, buy something fun and meaningful!).

## Quick Start (Local / Home Wi-Fi)

Requires **Node.js 18+** (zero external npm packages needed!).

```bash
npm start
```

The terminal will print both:
- **Local URL:** `http://localhost:3000`
- **Phone / LAN URL:** `http://<your-computer-ip>:3000` (share this with family members on the same Wi-Fi!)
- **Organizer Page:** `http://localhost:3000/admin` (password: `2721`)

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Network interface to bind |
| `ADMIN_PASSWORD` | `2721` | Password for `/admin` |
| `DATA_PATH` | `./data/store.json` | Path to persistent JSON data store |

## Hosting Online

### Deploy on Vercel (Recommended)

This app includes `src/server.js` (with a default serverless handler export) and `vercel.json` ready for zero-config Vercel deployments.

1. Import your GitHub repository into **Vercel** and deploy.
2. **Persistent shared cloud storage:**
   - **Vercel Blob (private store, built-in):** Connect a private Blob store in **Vercel → Storage** (sets `BLOB_READ_WRITE_TOKEN` / `BLOB_STORE_ID` automatically) — the app uses ETag Compare-And-Swap (`ifMatch`) with `useCache: false` so every family phone always reads and updates the exact same saved list.
   - **Upstash Redis (optional alternative):** Connect Upstash Redis in **Vercel → Storage** (sets `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`). If both are set, Upstash Redis takes priority.
   - **Redeploy** once after connecting storage.
3. *(Optional)* Override `ADMIN_PASSWORD` in **Settings → Environment Variables** (defaults to `2721`).

*(Without Blob or Redis connected, Vercel falls back to temporary `/tmp` storage and displays a reminder banner on `/admin`.)*

### Docker / Render

You can also deploy anywhere that runs Node.js or Docker (Render, Railway, Fly.io, etc.):
- **Docker:** `docker build -t family-secret-santa . && docker run -p 3000:3000 -v $(pwd)/data:/app/data family-secret-santa`
- **Render:** Included [`render.yaml`](./render.yaml) can be used directly (attach a persistent disk pointing to `DATA_PATH` if you want pairings to persist across restarts/redeploys).

## Running Tests

```bash
npm test
```
