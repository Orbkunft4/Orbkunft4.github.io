import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from './db.js';

const app = express();
const port = process.env.PORT || 3001;
const secret = process.env.JWT_SECRET || 'development-only-secret-change-me';
if (process.env.NODE_ENV === 'production' && secret === 'development-only-secret-change-me') throw new Error('Set JWT_SECRET before starting in production.');
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true }));
app.use(express.json({ limit: '20kb' }));

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const membershipNumber = () => {
  let value;
  do { value = `ULN-${crypto.randomInt(1000, 10000)}-${crypto.randomInt(1000, 10000)}`; }
  while (db.prepare('SELECT 1 FROM users WHERE membership_number = ?').get(value));
  return value;
};
for (const customer of db.prepare("SELECT id FROM users WHERE role = 'customer' AND membership_number IS NULL").all()) {
  db.prepare('UPDATE users SET membership_number = ? WHERE id = ?').run(membershipNumber(), customer.id);
}
const permanentCardValue = user => {
  const version = user.card_token_version || 1;
  const signature = crypto.createHmac('sha256', secret).update(`${user.id}:${version}`).digest('base64url');
  return `ULN2.${user.id}.${version}.${signature}`;
};
const resolvePermanentCard = value => {
  const [, userId, version, signature] = value.split('.');
  if (!userId || !version || !signature) return null;
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'customer'").get(userId);
  if (!user || String(user.card_token_version || 1) !== version) return null;
  const expected = permanentCardValue(user).split('.')[3];
  const actualBuffer = Buffer.from(signature); const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  return user;
};
const sign = user => jwt.sign({ sub: user.id, role: user.role }, secret, { expiresIn: '8h' });
const auth = (roles = []) => (req, res, next) => {
  try {
    const payload = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), secret);
    if (roles.length && !roles.includes(payload.role)) return res.status(403).json({ error: 'Not authorized for this mode.' });
    req.user = payload; next();
  } catch { res.status(401).json({ error: 'Please sign in again.' }); }
};
const userData = user => ({ id: user.id, email: user.email, displayName: user.display_name, role: user.role, merchantName: user.merchant_name, membershipNumber: user.membership_number, isAdmin: Boolean(process.env.ADMIN_EMAIL && user.email === process.env.ADMIN_EMAIL.toLowerCase()) });

app.post('/api/auth/register', async (req, res) => {
  const { email, password, displayName, role, merchantName } = req.body;
  if (!email || !password || !displayName || role !== 'customer') return res.status(400).json({ error: 'Only customer accounts can be created here. Merchants must request approval.' });
  if (password.length < 10) return res.status(400).json({ error: 'Use a password with at least 10 characters.' });
  try {
    const user = { id: id(), email: email.trim().toLowerCase(), display_name: displayName.trim(), role, merchant_name: role === 'merchant' ? merchantName.trim() : null, membership_number: role === 'customer' ? membershipNumber() : null };
    db.transaction(() => {
      db.prepare('INSERT INTO users (id, email, password_hash, display_name, role, merchant_name, membership_number, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(user.id, user.email, bcrypt.hashSync(password, 12), user.display_name, user.role, user.merchant_name, user.membership_number, now());
      db.prepare('INSERT INTO balances VALUES (?, ?, ?)').run(user.id, 0, now());
    })();
    res.status(201).json({ token: sign(user), user: userData(user) });
  } catch (e) { res.status(e.code?.includes('UNIQUE') ? 409 : 500).json({ error: e.code?.includes('UNIQUE') ? 'An account with this email already exists.' : 'Could not create account.' }); }
});

app.post('/api/merchant-requests', (req, res) => {
  const { contactName, businessName, email, phone, message } = req.body;
  if (!contactName?.trim() || !businessName?.trim() || !email?.trim()) return res.status(400).json({ error: 'Name, business name, and email are required.' });
  if (!/^\S+@\S+\.\S+$/.test(email.trim())) return res.status(400).json({ error: 'Enter a valid email address.' });
  const requestId = id();
  db.prepare('INSERT INTO merchant_requests (id, contact_name, business_name, email, phone, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(requestId, contactName.trim(), businessName.trim(), email.trim().toLowerCase(), phone?.trim() || null, message?.trim().slice(0, 1000) || null, now());
  res.status(201).json({ id: requestId, message: 'Your request was received. We will contact you after review.' });
});

const adminOnly = (req, res, next) => {
  const user = db.prepare('SELECT email FROM users WHERE id = ?').get(req.user.sub);
  if (!process.env.ADMIN_EMAIL || user?.email !== process.env.ADMIN_EMAIL.toLowerCase()) return res.status(403).json({ error: 'Administrator access required.' });
  next();
};
app.get('/api/admin/merchant-requests', auth(), adminOnly, (req, res) => res.json(db.prepare('SELECT * FROM merchant_requests ORDER BY created_at DESC').all()));
app.post('/api/admin/merchant-requests/:id/approve', auth(), adminOnly, (req, res) => {
  const { initialPassword } = req.body;
  if (!initialPassword || initialPassword.length < 10) return res.status(400).json({ error: 'Set an initial password of at least 10 characters.' });
  const request = db.prepare("SELECT * FROM merchant_requests WHERE id = ? AND status = 'pending'").get(req.params.id);
  if (!request) return res.status(404).json({ error: 'Pending merchant request not found.' });
  try {
    const merchant = { id: id(), email: request.email, display_name: request.contact_name, role: 'merchant', merchant_name: request.business_name };
    db.transaction(() => {
      db.prepare('INSERT INTO users (id, email, password_hash, display_name, role, merchant_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(merchant.id, merchant.email, bcrypt.hashSync(initialPassword, 12), merchant.display_name, merchant.role, merchant.merchant_name, now());
      db.prepare('INSERT INTO balances VALUES (?, ?, ?)').run(merchant.id, 0, now());
      db.prepare("UPDATE merchant_requests SET status='approved', reviewed_at=?, merchant_user_id=? WHERE id=?").run(now(), merchant.id, request.id);
    })();
    res.status(201).json({ merchant: userData(merchant) });
  } catch (e) { res.status(409).json({ error: 'A user with this email already exists.' }); }
});

app.post('/api/auth/login', (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get((req.body.email || '').trim().toLowerCase());
  if (!user || !bcrypt.compareSync(req.body.password || '', user.password_hash)) return res.status(401).json({ error: 'Incorrect email or password.' });
  res.json({ token: sign(user), user: userData(user) });
});

app.get('/api/me', auth(), (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.sub);
  const balance = db.prepare('SELECT points FROM balances WHERE user_id = ?').get(req.user.sub);
  res.json({ user: userData(user), balance: balance.points });
});

app.post('/api/customer/qr', auth(['customer']), async (req, res) => {
  const raw = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + 90_000).toISOString();
  db.prepare('DELETE FROM qr_tokens WHERE expires_at < ? OR consumed_at IS NOT NULL').run(now());
  db.prepare('INSERT INTO qr_tokens VALUES (?, ?, ?, NULL)').run(hash(raw), req.user.sub, expires);
  const payload = `ULN1.${raw}`;
  res.json({ value: payload, expiresAt: expires, image: await QRCode.toDataURL(payload, { width: 330, margin: 1, errorCorrectionLevel: 'M' }) });
});

app.get('/api/customer/card-qr', auth(['customer']), async (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.sub);
  const value = permanentCardValue(user);
  res.json({ value, image: await QRCode.toDataURL(value, { width: 220, margin: 1, errorCorrectionLevel: 'M' }) });
});

app.get('/api/customer/history', auth(['customer']), (req, res) => {
  res.json(db.prepare(`SELECT t.*, u.merchant_name FROM loyalty_transactions t JOIN users u ON u.id=t.merchant_id WHERE customer_id=? ORDER BY created_at DESC LIMIT 50`).all(req.user.sub));
});

app.get('/api/customer/wallet/google', auth(['customer']), (req, res) => {
  const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
  const classId = process.env.GOOGLE_WALLET_CLASS_ID;
  const serviceEmail = process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL;
  const privateKey = process.env.GOOGLE_WALLET_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!issuerId || !classId || !serviceEmail || !privateKey) return res.status(501).json({ error: 'Google Wallet is not configured yet. Add your Google Wallet issuer credentials to the server environment first.' });
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.sub);
  const balance = db.prepare('SELECT points FROM balances WHERE user_id = ?').get(req.user.sub);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: serviceEmail, aud: 'google', typ: 'savetowallet', iat: Math.floor(Date.now() / 1000), payload: { genericObjects: [{ id: `${issuerId}.${user.id.replaceAll('-', '')}`, classId: `${issuerId}.${classId}`, state: 'ACTIVE', cardTitle: { defaultValue: { language: 'en', value: 'Universal Loyalty Network' } }, header: { defaultValue: { language: 'en', value: user.display_name } }, subheader: { defaultValue: { language: 'en', value: 'MEMBERSHIP NUMBER' } }, barcode: { type: 'QR_CODE', value: permanentCardValue(user) }, textModulesData: [{ id: 'member-number', header: 'MEMBERSHIP NUMBER', body: user.membership_number }, { id: 'points', header: 'AVAILABLE POINTS', body: String(balance.points) }] }] } })).toString('base64url');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  res.json({ url: `https://pay.google.com/gp/v/save/${header}.${payload}.${signature}` });
});

app.get('/api/customer/wallet/apple', auth(['customer']), (req, res) => {
  // A .pkpass must be signed with the issuer's Apple certificate. This endpoint is deliberately fail-closed
  // until certificate-backed generation is configured; serving an unsigned file would not be Wallet compatible.
  res.status(501).json({ error: 'Apple Wallet is not configured yet. Add an Apple Pass Type ID certificate and pass-generation service before enabling this button.' });
});

app.post('/api/merchant/lookup', auth(['merchant']), (req, res) => {
  const value = req.body.qrValue || '';
  if (value.startsWith('ULN2.')) {
    const user = resolvePermanentCard(value);
    if (!user) return res.status(400).json({ error: 'This membership card is invalid or has been replaced.' });
    const balance = db.prepare('SELECT points FROM balances WHERE user_id = ?').get(user.id);
    return res.json({ customerId: user.id, customerName: user.display_name, balance: balance.points, permanentCard: true });
  }
  const token = value.replace(/^ULN1\./, '');
  const row = db.prepare(`SELECT q.*, u.display_name, b.points FROM qr_tokens q JOIN users u ON u.id=q.customer_id JOIN balances b ON b.user_id=q.customer_id WHERE q.token_hash=?`).get(hash(token));
  if (!row || row.consumed_at || new Date(row.expires_at) < new Date()) return res.status(400).json({ error: 'This QR has expired or is invalid. Ask the customer to refresh it.' });
  res.json({ customerId: row.customer_id, customerName: row.display_name, balance: row.points, expiresAt: row.expires_at, permanentCard: false });
});

app.post('/api/merchant/complete', auth(['merchant']), (req, res) => {
  const { qrValue, amountSen, pointsUsed } = req.body;
  if (!Number.isInteger(amountSen) || amountSen < 0 || !Number.isInteger(pointsUsed) || pointsUsed < 0) return res.status(400).json({ error: 'Enter a valid amount and whole number of points.' });
  if (pointsUsed > amountSen) return res.status(400).json({ error: 'Points used cannot exceed the transaction amount (100 points = RM1).' });
  const isPermanentCard = (qrValue || '').startsWith('ULN2.');
  const token = (qrValue || '').replace(/^ULN1\./, '');
  try {
    const transaction = db.transaction(() => {
      const cardUser = isPermanentCard ? resolvePermanentCard(qrValue) : null;
      const tokenRow = isPermanentCard ? null : db.prepare('SELECT * FROM qr_tokens WHERE token_hash=?').get(hash(token));
      const customerId = cardUser?.id || tokenRow?.customer_id;
      if (!customerId || (!isPermanentCard && (tokenRow.consumed_at || new Date(tokenRow.expires_at) < new Date()))) throw new Error('QR_EXPIRED');
      if (isPermanentCard && pointsUsed > 0) throw new Error('PERMANENT_REDEMPTION_REQUIRES_LIVE_QR');
      const balance = db.prepare('SELECT points FROM balances WHERE user_id=?').get(customerId);
      if (balance.points < pointsUsed) throw new Error('INSUFFICIENT_POINTS');
      const pointsEarned = Math.floor(amountSen / 100); // 1 point per RM1, configure per programme later
      const latest = db.prepare('SELECT entry_hash FROM loyalty_transactions ORDER BY created_at DESC LIMIT 1').get();
      const record = { id: id(), customerId, merchantId: req.user.sub, amountSen, pointsUsed, pointsEarned, net: pointsEarned - pointsUsed, createdAt: now(), previous: latest?.entry_hash || null };
      const entryHash = hash(JSON.stringify(record));
      db.prepare('UPDATE balances SET points = points + ?, updated_at=? WHERE user_id=?').run(record.net, record.createdAt, record.customerId);
      if (!isPermanentCard) db.prepare('UPDATE qr_tokens SET consumed_at=? WHERE token_hash=?').run(record.createdAt, hash(token));
      db.prepare('INSERT INTO loyalty_transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(record.id, record.customerId, record.merchantId, amountSen, pointsUsed, pointsEarned, record.net, 'completed', record.createdAt, record.previous, entryHash);
      return { ...record, entryHash, newBalance: balance.points + record.net, pointsDiscountSen: pointsUsed, amountDueSen: amountSen - pointsUsed };
    })();
    res.status(201).json(transaction);
  } catch (e) {
    const msg = e.message === 'INSUFFICIENT_POINTS' ? 'The customer does not have enough points.' : e.message === 'PERMANENT_REDEMPTION_REQUIRES_LIVE_QR' ? 'For a points redemption, ask the customer to show their live, rotating QR in the web app.' : e.message === 'QR_EXPIRED' ? 'This QR is expired, invalid, or was already used.' : 'Could not complete this transaction.';
    res.status(400).json({ error: msg });
  }
});

app.get('/api/merchant/history', auth(['merchant']), (req, res) => res.json(db.prepare(`SELECT t.*, u.display_name FROM loyalty_transactions t JOIN users u ON u.id=t.customer_id WHERE merchant_id=? ORDER BY created_at DESC LIMIT 50`).all(req.user.sub)));
app.get('/api/health', (_, res) => res.json({ ok: true }));
if (process.env.NODE_ENV === 'production') {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dist = path.resolve(here, '../dist');
  app.use(express.static(dist));
  app.get('*', (_, res) => res.sendFile(path.join(dist, 'index.html')));
}
app.listen(port, '0.0.0.0', () => console.log(`Loyalty API running on ${port}`));
