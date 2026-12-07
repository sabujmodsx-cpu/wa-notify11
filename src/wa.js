const path = require('path');
const fs = require('fs');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');

const state = { status: 'starting', qr: null, pairingCode: null, me: null };
let sock = null;
let qrReady = false;
let qrWaiters = [];
let starting = false;

function notifyQrReady() {
  qrReady = true;
  const waiters = qrWaiters;
  qrWaiters = [];
  waiters.forEach(resolve => resolve());
}

function waitForQrReady(timeoutMs = 45000) {
  if (qrReady) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      qrWaiters = qrWaiters.filter(fn => fn !== onReady);
      reject(new Error('WhatsApp socket প্রস্তুত হতে ৪৫ সেকেন্ড লাগল। Render Logs দেখুন, তারপর আবার চেষ্টা করুন।'));
    }, timeoutMs);
    const onReady = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    qrWaiters.push(onReady);
  });
}

async function start() {
  if (starting) return;
  starting = true;
  try {
    const sessionDir = path.join(process.env.DATA_DIR || './data', 'wa-session');
    const { state: auth, saveCreds } = await useMultiFileAuthState(sessionDir);
    const { version } = await fetchLatestBaileysVersion();
    qrReady = false;
    sock = makeWASocket({
      version,
      auth,
      logger: pino({ level: process.env.LOG_LEVEL || 'info' }),
      printQRInTerminal: false,
      browser: ['WA Notify', 'Chrome', '1.0']
    });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        notifyQrReady();
        if (!state.pairingCode) {
          state.qr = qr;
          state.status = 'qr';
        }
        console.log('[WA] Pairing socket is ready (QR event received).');
      }
      if (connection === 'connecting') {
        state.status = 'connecting';
        console.log('[WA] Connecting to WhatsApp...');
      }
      if (connection === 'open') {
        state.status = 'connected';
        state.qr = null;
        state.pairingCode = null;
        state.me = sock.user && sock.user.id;
        console.log('[WA] WhatsApp connection opened.');
      }
      if (connection === 'close') {
        const err = lastDisconnect && lastDisconnect.error;
        const code = err && err.output && err.output.statusCode;
        console.error('[WA] Connection closed:', code || 'unknown', err && err.message ? err.message : '');
        state.status = 'disconnected';
        state.qr = null;
        state.pairingCode = null;
        qrReady = false;
        if (code === DisconnectReason.loggedOut) {
          fs.rmSync(sessionDir, { recursive: true, force: true });
          console.error('[WA] Session logged out; saved session removed.');
        }
        setTimeout(() => start().catch(e => console.error('[WA] Restart failed:', e.message)), 3000);
      }
    });
  } catch (e) {
    console.error('[WA] Start failed:', e && e.stack ? e.stack : e);
    state.status = 'error';
    setTimeout(() => start().catch(err => console.error('[WA] Retry failed:', err.message)), 5000);
  } finally {
    starting = false;
  }
}

async function requestPairingCode(phone) {
  if (!sock) throw new Error('WhatsApp socket এখনও প্রস্তুত নয়; একটু পরে আবার চেষ্টা করুন');
  if (state.status === 'connected') throw new Error('WhatsApp ইতিমধ্যে কানেক্টেড');
  const number = String(phone || '').replace(/\D/g, '');
  if (number.length < 8 || number.length > 15) throw new Error('দেশের কোডসহ নম্বর দিন; শুধু সংখ্যা, + বা স্পেস নয়');
  if (sock.authState && sock.authState.creds && sock.authState.creds.registered) {
    throw new Error('এই সার্ভারে আগে থেকেই WhatsApp session আছে। নতুন Pairing Code দরকার নেই।');
  }

  // Baileys must receive the pairing request only after its initial QR-ready event.
  await waitForQrReady();
  console.log('[WA] Requesting pairing code for number ending:', number.slice(-4));
  const code = await sock.requestPairingCode(number);
  state.qr = null;
  state.pairingCode = code;
  state.status = 'pairing';
  console.log('[WA] Pairing code request accepted by WhatsApp server. Enter it immediately in Linked Devices.');
  return code;
}

function normalize(phone) {
  let p = String(phone).replace(/[^\d+]/g, '');
  if (p.startsWith('+')) return p.slice(1);
  if (p.startsWith('00')) return p.slice(2);
  const cc = process.env.DEFAULT_COUNTRY_CODE || '';
  if (cc && p.startsWith('0')) return cc + p.slice(1);
  return p;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let chain = Promise.resolve();
function send(phone, text) {
  const job = chain.then(async () => {
    if (state.status !== 'connected') throw new Error('WhatsApp connected নয়');
    const num = normalize(phone);
    const r = await sock.onWhatsApp(num);
    if (!r || !r[0] || !r[0].exists) throw new Error('এই নম্বরে হোয়াটসঅ্যাপ নেই');
    await sock.sendPresenceUpdate('composing', r[0].jid);
    await sleep(600 + Math.random() * 900);
    await sock.sendMessage(r[0].jid, { text });
    await sleep(500 + Math.random() * 700);
  });
  chain = job.catch(() => {});
  return job;
}

async function logout() {
  try { if (sock) await sock.logout(); } catch (e) { console.error('[WA] Logout failed:', e.message); }
}

module.exports = { start, send, state, logout, normalize, requestPairingCode };
