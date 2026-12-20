// Sea-Claw Sovereign Web Console (Cloud Run, zero external runtime deps)
// - Enforces timing-safe STAGING_PIN gate (mounted from GCP Secret Manager)
//   with HttpOnly/Secure/SameSite=Strict HMAC cookies & right-most XFF rate limiting
// - Wraps the compiled C11 `sea_claw` binary safely (shell: false, bounded timeout)
// - Exposes /readyz + /healthz for probes, graceful SIGTERM, structured JSON logs

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const SEACLAW_BIN = process.env.SEACLAW_BIN || '/usr/local/bin/sea_claw';
const DATA_DIR = process.env.SEACLAW_CONFIG_DIR || '/tmp/seaclaw';
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const DB_FILE = path.join(DATA_DIR, 'seaclaw.db');

const STAGING_PIN = (process.env.STAGING_PIN || '').trim();
const PIN_GATE_ENABLED = STAGING_PIN.length > 0;
const COOKIE_NAME = 'sc_hub3_gate';
const SESSION_TTL_SEC = 86400; // 24h
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_FAILURES = 10;
const RATE_MAX_ENTRIES = 10_000;

const GATE_DERIVATION_SALT = process.env.STAGING_PIN_HMAC_KEY || 'seaclaw:gate:v1';
const SIGNING_BYTES = PIN_GATE_ENABLED
  ? crypto.createHmac('sha256', GATE_DERIVATION_SALT).update(STAGING_PIN).digest()
  : null;
const EXPECTED_PIN_HASH = PIN_GATE_ENABLED
  ? crypto.createHash('sha256').update(STAGING_PIN).digest()
  : null;

const failedAttempts = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of failedAttempts) {
    if (now > entry.resetAt) failedAttempts.delete(ip);
  }
}, 5 * 60 * 1000).unref();

function logJson(level, message, extra = {}) {
  console.log(JSON.stringify({ severity: level, message, service: 'seaclaw-web', ...extra }));
}

function ensureConfig() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CONFIG_FILE)) {
    const cfg = {
      llm_provider: process.env.SEACLAW_LLM_PROVIDER || 'gemini',
      llm_model: process.env.SEACLAW_LLM_MODEL || 'gemini-2.5-flash',
      arena_size_mb: 16,
      db_path: DB_FILE,
    };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  }
}

function stripAnsi(str) {
  return str
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\r/g, '');
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isRateLimited(ip) {
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (!entry) return false;
  if (now > entry.resetAt) {
    failedAttempts.delete(ip);
    return false;
  }
  return entry.count >= RATE_MAX_FAILURES;
}

function recordFailure(ip) {
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    if (failedAttempts.size >= RATE_MAX_ENTRIES) {
      const oldest = failedAttempts.keys().next().value;
      if (oldest !== undefined) failedAttempts.delete(oldest);
    }
    failedAttempts.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function signGateCookie() {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const sig = crypto.createHmac('sha256', SIGNING_BYTES).update(String(exp)).digest('base64url');
  return `${exp}.${sig}`;
}

function verifyGateCookie(req) {
  if (!PIN_GATE_ENABLED) return true;
  const raw = req.headers.cookie;
  if (!raw) return false;
  let val = '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === COOKIE_NAME) {
      val = rest.join('=');
      break;
    }
  }
  if (!val || !val.includes('.')) return false;
  const [expStr, sig] = val.split('.');
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expectedSig = crypto.createHmac('sha256', SIGNING_BYTES).update(expStr).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function pinGatePage(errorMsg = '') {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>hub3 Staging — Sea-Claw PIN Gate</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070d19;color:#e2e8f0;font-family:system-ui,-apple-system,sans-serif}
  .card{width:min(360px,90vw);padding:28px;border-radius:14px;background:#0f172a;border:1px solid #1e293b;box-shadow:0 20px 50px rgba(0,0,0,.5)}
  h1{margin:0 0 6px;font-size:18px;font-weight:600;color:#38bdf8}
  p{margin:0 0 18px;font-size:13px;color:#94a3b8}
  input{width:100%;box-sizing:border-box;padding:12px 14px;border-radius:8px;border:1px solid #334155;background:#020617;color:#fff;font-size:16px;letter-spacing:2px}
  button{margin-top:12px;width:100%;padding:11px;border:0;border-radius:8px;background:#0284c7;color:#fff;font-weight:600;font-size:14px;cursor:pointer}
  button:hover{background:#0369a1}
  .err{margin-bottom:12px;padding:8px 10px;border-radius:6px;background:#450a0a;color:#fecaca;font-size:13px}
</style></head><body>
<form class="card" method="POST" action="/__pin_gate" autocomplete="off">
  <h1>Sea-Claw Sovereign Console</h1>
  <p>Enter the hub3 staging PIN to continue.</p>
  ${errorMsg ? `<div class="err">${errorMsg}</div>` : ''}
  <input type="password" name="pin" placeholder="PIN" autofocus required />
  <button type="submit">Unlock Staging</button>
</form></body></html>`;
}

function handlePinGatePost(req, res) {
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    logJson('WARNING', 'Staging PIN rate limit triggered', { ip });
    res.writeHead(429, { 'content-type': 'text/html; charset=utf-8', 'retry-after': '600' });
    return res.end(pinGatePage('Too many failed attempts. Please wait 10 minutes.'));
  }
  let body = '';
  req.on('data', (chunk) => {
    body += chunk.toString('utf8');
    if (body.length > 4096) req.destroy();
  });
  req.on('end', () => {
    const params = new URLSearchParams(body);
    const submitted = (params.get('pin') || '').trim();
    const submittedHash = crypto.createHash('sha256').update(submitted).digest();
    if (crypto.timingSafeEqual(submittedHash, EXPECTED_PIN_HASH)) {
      failedAttempts.delete(ip);
      const isHttps = req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
      const cookie = `${COOKIE_NAME}=${signGateCookie()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_SEC}${isHttps ? '; Secure' : ''}`;
      res.writeHead(303, { 'set-cookie': cookie, location: '/' });
      return res.end();
    }
    recordFailure(ip);
    logJson('WARNING', 'Invalid staging PIN attempt', { ip });
    res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
    res.end(pinGatePage('Invalid PIN.'));
  });
}

function runSeaClaw(args, stdinText = null, timeoutMs = 45_000) {
  ensureConfig();
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(SEACLAW_BIN, args, {
      cwd: DATA_DIR,
      env: { ...process.env, HOME: DATA_DIR, SEACLAW_CONFIG_DIR: DATA_DIR },
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout.on('data', (c) => {
      if (out.length < 256_000) out += c.toString('utf8');
    });
    child.stderr.on('data', (c) => {
      if (err.length < 64_000) err += c.toString('utf8');
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, code: -1, output: `Execution error: ${e.message}`, durationMs: Date.now() - started });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const cleaned = stripAnsi(out + (err ? `\n${err}` : '')).trim();
      resolve({
        ok: !timedOut && code === 0,
        code: code ?? -1,
        timedOut,
        output: cleaned,
        durationMs: Date.now() - started,
      });
    });

    if (stdinText !== null) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

function consoleHtml() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Sea-Claw Sovereign Console · hub3</title>
<style>
  :root{--bg:#060b16;--panel:#0d1526;--border:#1e293b;--accent:#38bdf8;--green:#34d399;--text:#e2e8f0;--muted:#94a3b8}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,sans-serif;min-height:100vh;display:flex;flex-direction:column}
  header{display:flex;align-items:center;justify-content:space-between;padding:14px 22px;background:var(--panel);border-bottom:1px solid var(--border)}
  .brand{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:.3px}
  .badge{font-size:11px;padding:3px 8px;border-radius:999px;background:#0c4a6e;color:#7dd3fc;border:1px solid #0369a1}
  .badge.ok{background:#064e3b;color:#6ee7b7;border-color:#059669}
  main{flex:1;max-width:1100px;width:100%;margin:0 auto;padding:20px;display:grid;grid-template-columns:1fr 320px;gap:18px}
  @media (max-width:860px){main{grid-template-columns:1fr}}
  .card{background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:12px}
  h2{margin:0;font-size:14px;text-transform:uppercase;letter-spacing:.8px;color:var(--muted)}
  pre{margin:0;background:#020617;border:1px solid var(--border);border-radius:8px;padding:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;line-height:1.5;overflow:auto;white-space:pre-wrap;word-break:break-word;max-height:460px}
  .row{display:flex;gap:8px;flex-wrap:wrap}
  input[type=text]{flex:1;min-width:220px;padding:11px 14px;border-radius:8px;border:1px solid #334155;background:#020617;color:#fff;font-size:14px}
  button{padding:10px 14px;border-radius:8px;border:1px solid #0369a1;background:#0284c7;color:#fff;font-weight:600;font-size:13px;cursor:pointer}
  button.sec{background:#0f172a;border-color:#334155;color:#cbd5e1}
  button:hover{filter:brightness(1.1)}
  button:disabled{opacity:.5;cursor:wait}
  .meta{font-size:12px;color:var(--muted)}
</style></head><body>
<header>
  <div class="brand">
    <span style="font-size:20px">🦀</span>
    <span>Sea-Claw Sovereign Console</span>
    <span class="badge">hub3 · Wolfi C11</span>
    <span class="badge ok">PIN-Gated · 0 Crit CVEs</span>
  </div>
  <form method="POST" action="/__pin_logout" style="margin:0">
    <button class="sec" type="submit">Lock</button>
  </form>
</header>
<main>
  <section class="card">
    <h2>Interactive Sovereign Terminal (Gemini + 57 C11 Tools)</h2>
    <div class="row">
      <button class="sec" onclick="runCmd('/status')">/status</button>
      <button class="sec" onclick="runCmd('/tools')">/tools (57)</button>
      <button class="sec" onclick="runCmd('/exec system_status')">/exec system_status</button>
      <button class="sec" onclick="runCmd('/exec uuid_gen')">/exec uuid_gen</button>
      <button class="sec" onclick="runCmd('/exec timestamp')">/exec timestamp</button>
      <button class="sec" onclick="loadDoctor()">--doctor</button>
    </div>
    <form class="row" onsubmit="event.preventDefault(); runInput();">
      <input id="cmd" type="text" placeholder="Ask Sea-Claw (Gemini) or run /exec <tool> <arg> ..." autocomplete="off" />
      <button id="sendBtn" type="submit">Run</button>
    </form>
    <div id="timing" class="meta">Ready. All input passes through Sea-Claw's byte-level Grammar Shield.</div>
    <pre id="out">Click a quick command or enter a prompt above...</pre>
  </section>
  <aside class="card">
    <h2>Diagnostics (--doctor)</h2>
    <pre id="doc">Loading diagnostics...</pre>
  </aside>
</main>
<script>
const out = document.getElementById('out');
const doc = document.getElementById('doc');
const cmd = document.getElementById('cmd');
const btn = document.getElementById('sendBtn');
const timing = document.getElementById('timing');

async function loadDoctor() {
  doc.textContent = 'Running sea_claw --doctor...';
  const r = await fetch('/api/doctor');
  const d = await r.json();
  doc.textContent = d.output || JSON.stringify(d, null, 2);
}
async function runCmd(text) {
  cmd.value = text;
  await runInput();
}
async function runInput() {
  const input = cmd.value.trim();
  if (!input) return;
  btn.disabled = true;
  timing.textContent = 'Running sea_claw...';
  try {
    const r = await fetch('/api/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input })
    });
    const d = await r.json();
    out.textContent = d.output || d.error || JSON.stringify(d, null, 2);
    timing.textContent = d.durationMs != null ? ('Completed in ' + d.durationMs + 'ms (exit ' + d.code + ')') : 'Done';
  } catch (e) {
    out.textContent = 'Error: ' + e.message;
  } finally {
    btn.disabled = false;
  }
}
loadDoctor();
</script></body></html>`;
}

function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (raw.length > maxBytes) {
        req.destroy();
        reject(new Error('payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('invalid json'));
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const u = (req.url || '/').split('?')[0];

  if (u === '/readyz' || u === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, service: 'seaclaw-web', pinGate: PIN_GATE_ENABLED }));
  }

  if (PIN_GATE_ENABLED) {
    if (u === '/__pin_gate' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(pinGatePage());
    }
    if (u === '/__pin_gate' && req.method === 'POST') {
      return handlePinGatePost(req, res);
    }
    if (u === '/__pin_logout' && req.method === 'POST') {
      res.writeHead(303, { 'set-cookie': `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`, location: '/__pin_gate' });
      return res.end();
    }
    if (!verifyGateCookie(req)) {
      const acceptsHtml = (req.headers.accept || '').includes('text/html');
      if (acceptsHtml && req.method === 'GET' && !u.startsWith('/api/')) {
        res.writeHead(302, { location: '/__pin_gate', 'cache-control': 'no-store' });
        return res.end();
      }
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'staging pin required' }));
    }
  }

  if (u === '/' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(consoleHtml());
  }

  if (u === '/api/doctor' && req.method === 'GET') {
    const result = await runSeaClaw(['--doctor', '--config', CONFIG_FILE], null, 15_000);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  if (u === '/api/run' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 4096);
      const rawInput = typeof body.input === 'string' ? body.input : '';
      // Single-line sanitize so callers cannot inject chained stdin commands
      const cleanLine = rawInput.replace(/[\r\n]+/g, ' ').trim().slice(0, 2000);
      if (!cleanLine) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'input required' }));
      }
      const result = await runSeaClaw(['--config', CONFIG_FILE, '--db', DB_FILE], `${cleanLine}\n/quit\n`, 45_000);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: e.message }));
    }
  }

  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: 'not found' }));
});

ensureConfig();
server.listen(PORT, HOST, () => {
  logJson('INFO', 'seaclaw-web listening', { host: HOST, port: PORT, pinGate: PIN_GATE_ENABLED });
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    logJson('INFO', `received ${sig}, shutting down gracefully`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
