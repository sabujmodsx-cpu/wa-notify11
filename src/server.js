require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const cron = require('node-cron');
const rateLimit = require('express-rate-limit');
const path = require('path');
const db = require('./db');
const wa = require('./wa');

const app = express();
app.use(express.json());
app.set('trust proxy', 1);
const TTL = parseInt(process.env.OTP_TTL_MIN || '5', 10);
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const eq = (a, b) => { const x = Buffer.from(sha(a)), y = Buffer.from(sha(b)); return crypto.timingSafeEqual(x, y); };
const fmtDate = ts => new Date(ts).toLocaleDateString('bn-BD', { day: 'numeric', month: 'long', year: 'numeric' });

// ---------- মেসেজ রেন্ডার + পাঠানো ----------
function render(key, vars) {
  const t = db.prepare('SELECT * FROM templates WHERE key=?').get(key);
  if (!t) throw new Error('template নেই: ' + key);
  let body = t.body.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ''));
  const url = vars.url || t.button_url;
  if (url) body += `\n\n👉 ${t.button_text || 'ওয়েবসাইট'}: ${url}`; // WhatsApp-এ unofficial বাটন স্থিতিশীল নয়, তাই লিংক লাইন
  return body;
}
async function notify(phone, key, vars = {}) {
  if (db.prepare("SELECT value FROM settings WHERE key='enabled'").get().value !== '1') throw new Error('Notifications বন্ধ আছে');
  const body = render(key, vars);
  const log = db.prepare('INSERT INTO logs(ts,phone,type,status,body) VALUES(?,?,?,?,?)');
  try { await wa.send(phone, body); log.run(Date.now(), phone, key, 'sent', key.startsWith('otp') ? '[OTP hidden]' : body); }
  catch (e) { log.run(Date.now(), phone, key, 'failed: ' + e.message, key.startsWith('otp') ? '[OTP hidden]' : body); throw e; }
}

// ---------- API (মেইন ওয়েবসাইট এখানে কল করবে) ----------
const api = express.Router();
api.use((req, res, next) => {
  const k = req.get('x-api-key') || '';
  if (!process.env.API_KEY || !eq(k, process.env.API_KEY)) return res.status(401).json({ error: 'invalid api key' });
  next();
});
api.use(rateLimit({ windowMs: 60000, limit: 120 }));
const otpLimit = rateLimit({ windowMs: 10 * 60000, limit: 5, keyGenerator: req => 'otp:' + (req.body.phone || req.ip), message: { error: 'too many OTP requests' } });

api.post('/otp/send', otpLimit, async (req, res) => {
  const { phone, purpose = 'login' } = req.body;
  if (!phone) return res.status(400).json({ error: 'phone required' });
  const p = wa.normalize(phone);
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  db.prepare('UPDATE otps SET used=1 WHERE phone=? AND purpose=?').run(p, purpose);
  db.prepare('INSERT INTO otps(phone,purpose,hash,expires) VALUES(?,?,?,?)').run(p, purpose, sha(p + code), Date.now() + TTL * 60000);
  try { await notify(p, purpose === 'reset' ? 'otp_reset' : 'otp_login', { code, minutes: TTL }); res.json({ ok: true, expiresInMin: TTL }); }
  catch (e) { res.status(502).json({ error: e.message, fallback: 'email' }); }
});
api.post('/otp/verify', (req, res) => {
  const { phone, code, purpose = 'login' } = req.body;
  const p = wa.normalize(phone || '');
  const row = db.prepare('SELECT * FROM otps WHERE phone=? AND purpose=? AND used=0 ORDER BY id DESC LIMIT 1').get(p, purpose);
  if (!row || row.expires < Date.now() || row.tries >= 5) return res.status(400).json({ valid: false, error: 'expired or invalid' });
  db.prepare('UPDATE otps SET tries=tries+1 WHERE id=?').run(row.id);
  if (!eq(row.hash, sha(p + String(code)))) return res.status(400).json({ valid: false });
  db.prepare('UPDATE otps SET used=1 WHERE id=?').run(row.id);
  res.json({ valid: true });
});
api.post('/notify/purchase', async (req, res) => {
  const { phone, name = '', item = '', amount = '', url } = req.body;
  try { await notify(phone, 'purchase', { name, item, amount, url }); res.json({ ok: true }); } catch (e) { res.status(502).json({ error: e.message }); }
});
api.post('/subscription', async (req, res) => { // নতুন বা রিনিউ
  const { phone, name = '', plan = '', endsAt, url } = req.body; // endsAt: ISO তারিখ
  const ends = new Date(endsAt).getTime();
  if (!phone || isNaN(ends)) return res.status(400).json({ error: 'phone & valid endsAt required' });
  const p = wa.normalize(phone);
  const ex = db.prepare('SELECT * FROM subs WHERE phone=? AND plan=?').get(p, plan);
  if (ex) db.prepare('UPDATE subs SET ends=?,name=?,r7=0,r1=0,rexp=0 WHERE id=?').run(ends, name, ex.id);
  else db.prepare('INSERT INTO subs(phone,name,plan,ends) VALUES(?,?,?,?)').run(p, name, plan, ends);
  try { await notify(p, ex ? 'renewed' : 'sub_start', { name, plan, date: fmtDate(ends), url }); res.json({ ok: true }); } catch (e) { res.status(502).json({ error: e.message }); }
});
api.post('/send', async (req, res) => { // কাস্টম মেসেজ
  const { phone, text } = req.body;
  try { await wa.send(phone, text); db.prepare('INSERT INTO logs(ts,phone,type,status,body) VALUES(?,?,?,?,?)').run(Date.now(), phone, 'custom', 'sent', text); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ error: e.message }); }
});
app.use('/api', api);

// ---------- অ্যাডমিন ----------
const tokens = new Set();
const adm = express.Router();
adm.post('/login', rateLimit({ windowMs: 15 * 60000, limit: 10 }), (req, res) => {
  if (!eq(req.body.password || '', process.env.ADMIN_PASSWORD || '\u0000')) return res.status(401).json({ error: 'wrong password' });
  const t = crypto.randomBytes(24).toString('hex'); tokens.add(t); res.json({ token: t });
});
adm.use((req, res, next) => tokens.has((req.get('authorization') || '').replace('Bearer ', '')) ? next() : res.status(401).json({ error: 'login required' }));
adm.get('/status', (req, res) => res.json({ ...wa.state, enabled: db.prepare("SELECT value FROM settings WHERE key='enabled'").get().value === '1' }));
adm.post('/pairing-code', async (req, res) => {
  try { const code = await wa.requestPairingCode(req.body.phone); res.json({ ok: true, code }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
adm.post('/toggle', (req, res) => { db.prepare("UPDATE settings SET value=? WHERE key='enabled'").run(req.body.enabled ? '1' : '0'); res.json({ ok: true }); });
adm.post('/logout-wa', async (req, res) => { await wa.logout(); res.json({ ok: true }); });
adm.get('/templates', (req, res) => res.json(db.prepare('SELECT * FROM templates').all()));
adm.put('/templates/:key', (req, res) => { const { body, button_text, button_url } = req.body; db.prepare('UPDATE templates SET body=?,button_text=?,button_url=? WHERE key=?').run(body, button_text || '', button_url || '', req.params.key); res.json({ ok: true }); });
adm.get('/logs', (req, res) => res.json(db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 100').all()));
adm.get('/subs', (req, res) => res.json(db.prepare('SELECT * FROM subs ORDER BY ends').all()));
adm.delete('/subs/:id', (req, res) => { db.prepare('DELETE FROM subs WHERE id=?').run(req.params.id); res.json({ ok: true }); });
adm.post('/test', async (req, res) => { try { await wa.send(req.body.phone, req.body.text || '✅ টেস্ট মেসেজ'); res.json({ ok: true }); } catch (e) { res.status(502).json({ error: e.message }); } });
app.use('/admin/api', adm);
app.use('/admin', express.static(path.join(__dirname, '..', 'public')));
app.get('/', (req, res) => res.redirect('/admin'));

// ---------- রিমাইন্ডার (প্রতি ঘণ্টায়) ----------
cron.schedule('0 * * * *', async () => {
  const now = Date.now(), D = 86400000;
  for (const s of db.prepare('SELECT * FROM subs').all()) {
    const left = s.ends - now, vars = { name: s.name, plan: s.plan, date: fmtDate(s.ends) };
    try {
      if (left <= 0 && !s.rexp) { await notify(s.phone, 'expired', vars); db.prepare('UPDATE subs SET rexp=1 WHERE id=?').run(s.id); }
      else if (left > 0 && left <= D && !s.r1) { await notify(s.phone, 'remind_1', vars); db.prepare('UPDATE subs SET r1=1,r7=1 WHERE id=?').run(s.id); }
      else if (left > D && left <= 7 * D && !s.r7) { await notify(s.phone, 'remind_7', vars); db.prepare('UPDATE subs SET r7=1 WHERE id=?').run(s.id); }
    } catch (e) { console.error('reminder failed', s.id, e.message); }
  }
});

wa.start();
app.listen(process.env.PORT || 3000, () => console.log('Running on port', process.env.PORT || 3000));
