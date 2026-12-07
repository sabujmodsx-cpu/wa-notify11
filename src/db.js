const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const dir = process.env.DATA_DIR || './data';
fs.mkdirSync(dir, { recursive: true });
const db = new Database(path.join(dir, 'app.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS otps(id INTEGER PRIMARY KEY, phone TEXT, purpose TEXT, hash TEXT, expires INTEGER, tries INTEGER DEFAULT 0, used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS subs(id INTEGER PRIMARY KEY, phone TEXT, name TEXT, plan TEXT, ends INTEGER, r7 INTEGER DEFAULT 0, r1 INTEGER DEFAULT 0, rexp INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY, ts INTEGER, phone TEXT, type TEXT, status TEXT, body TEXT);
CREATE TABLE IF NOT EXISTS templates(key TEXT PRIMARY KEY, body TEXT, button_text TEXT, button_url TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
`);
const defaults = {
  otp_login: ['🔐 আপনার লগইন কোড: *{{code}}*\n{{minutes}} মিনিটের মধ্যে ব্যবহার করুন। কাউকে এই কোড দেবেন না।', '', ''],
  otp_reset: ['🔑 পাসওয়ার্ড রিসেট কোড: *{{code}}*\n{{minutes}} মিনিট বৈধ। আপনি অনুরোধ না করলে এটা উপেক্ষা করুন।', '', ''],
  purchase: ['✅ ধন্যবাদ {{name}}! আপনার *{{item}}* কেনা সফল হয়েছে।\nমূল্য: {{amount}}', 'অর্ডার দেখুন', ''],
  sub_start: ['🎉 {{name}}, আপনার *{{plan}}* সাবস্ক্রিপশন চালু হয়েছে। মেয়াদ শেষ: {{date}}', 'ড্যাশবোর্ড', ''],
  remind_7: ['⏰ {{name}}, আপনার *{{plan}}* সাবস্ক্রিপশন ৭ দিন পর ({{date}}) শেষ হবে।', 'রিনিউ করুন', ''],
  remind_1: ['⚠️ {{name}}, আপনার *{{plan}}* সাবস্ক্রিপশন কাল ({{date}}) শেষ হচ্ছে।', 'এখনই রিনিউ করুন', ''],
  expired: ['❌ {{name}}, আপনার *{{plan}}* সাবস্ক্রিপশনের মেয়াদ শেষ হয়ে গেছে।', 'রিনিউ করুন', ''],
  renewed: ['🔄 {{name}}, *{{plan}}* রিনিউ হয়েছে। নতুন মেয়াদ: {{date}}', '', ''],
};
const ins = db.prepare('INSERT OR IGNORE INTO templates(key,body,button_text,button_url) VALUES(?,?,?,?)');
for (const [k, v] of Object.entries(defaults)) ins.run(k, v[0], v[1], v[2]);
db.prepare("INSERT OR IGNORE INTO settings VALUES('enabled','1')").run();
module.exports = db;
