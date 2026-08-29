# Universal Loyalty Network — MVP

A phone/tablet-friendly loyalty terminal that deliberately does **not** connect to a merchant's normal POS. A merchant scans a customer's time-limited loyalty QR, enters the purchase amount and points redeemed, then completes the loyalty transaction.

## Run locally

1. Copy `.env.example` to `.env` and set a long, unique `JWT_SECRET`.
2. Install packages: `npm install`
3. Start the API and web app together: `npm run dev`
4. Open the local address shown by the web app (normally `http://localhost:5173`).

Use two browser sessions (for example, a regular window and private window) to create a customer and sign in as an approved merchant. Merchant access is not publicly self-service: businesses submit a request in **Merchant access**, and the owner approves it from the protected owner workflow. The first customer starts with zero points; complete an RM purchase with zero points redeemed to earn points, then refresh the customer's QR and redeem them in a later transaction.

## Included security model

- Passwords are salted and hashed with bcrypt; no password is stored or sent back to clients.
- The API uses signed, expiring JWT sessions. In production, place the API behind HTTPS and replace browser local storage with secure, `HttpOnly`, `Secure`, `SameSite` cookies or a mobile secure-keychain token store.
- A QR contains no customer PII or balance. It carries a high-entropy, one-time, 90-second token; the server resolves it after merchant authentication.
- Each customer also has a permanent, signed membership-card QR for wallet cards and earning points. It is accepted only from authenticated merchants; point redemptions still require the live QR, which prevents a copied card image from being used to spend points.
- The balance and redemption check happen in a single SQLite database transaction. A QR token is consumed in that same transaction, so it cannot be redeemed twice even with simultaneous merchant requests.
- Each immutable loyalty transaction has a hash chained to the previous entry. Corrections should be represented as reversing ledger entries, never by editing history.
- Only minimal information is collected: name, email, password hash, and a merchant's business name. The prototype does not put customer data in QR codes.

## Publish with HTTPS

The app is prepared to run as a single HTTPS web service: the Node server serves the compiled web app and API together, which avoids browser cross-origin and camera-permission problems. A platform such as Render, Railway, Fly.io, or a VPS reverse-proxied by Caddy can provide HTTPS automatically.

Set these production environment values at the host—never in browser code:

- `NODE_ENV=production`
- `JWT_SECRET` — a long, randomly generated secret
- `ADMIN_EMAIL` — your own login email; only this user can approve merchant requests
- `DATABASE_PATH` — a persistent mounted-disk path (for example `/var/data/loyalty.db`)
- `CORS_ORIGIN=https://your-public-domain` (optional when the web app and API use the same domain)

Build command: `npm install && npm run build`  
Start command: `npm start`

Important: SQLite is fine for testing, but do not deploy it on ephemeral storage. Attach a persistent disk for a private test deployment; before public launch, migrate the ledger to managed Postgres.

## Production hardening before launch

- Use managed Postgres with row locks/serializable transactions, encrypted backups, audit retention, and high availability.
- Enforce HTTPS, strict CORS origins, rate limits, CSRF protections for cookie sessions, security headers, monitoring, and secrets from a vault.
- Add email verification, password-reset flow, MFA for merchants, device/session management, merchant approval, role permissions, and a separate admin/audit interface.
- Complete a privacy policy, consent/retention/deletion processes, data-processing agreements, threat modelling, penetration testing, and applicable Malaysian PDPA/legal review.
- QR scanner support assumes keyboard-wedge USB/Bluetooth scanners: they type the decoded string into the focused field and usually send Enter. Camera scanning works through device permissions.

## Points rule

The test rule is **1 point earned per RM1**, configured in `server/index.js`. A point's redemption value is intentionally not shown as a cash discount in this MVP because that is a programme and merchant-settlement policy decision; the merchant enters the number of points used after applying the agreed discount in their separate checkout flow.
