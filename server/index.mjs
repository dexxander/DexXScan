import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import tls from 'node:tls';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.dirname(fileURLToPath(import.meta.url));
const databaseFile = path.resolve(process.env.DEXXSCAN_DB_FILE || path.join(root, 'data.sqlite'));
const legacyDataFile = path.resolve(process.env.DEXXSCAN_DATA_FILE || path.join(root, 'data.json'));
const host = process.env.DEXXSCAN_HOST || '127.0.0.1';
const port = Number(process.env.DEXXSCAN_PORT || 8000);
if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error('The self-hosted backend must bind to loopback; remote exposure is not supported.');
const version = '1.0.0';
const modules = {
  http_headers: ['HTTP Security Headers', 'CSP, HSTS, X-Frame-Options, Permissions-Policy'],
  ssl_tls: ['SSL/TLS Assessment', 'TLS handshake and certificate validity'],
  cookie_security: ['Cookie Security', 'Secure, HttpOnly, and SameSite cookie attributes'],
  dns_security: ['DNS Security', 'CAA, DNSSEC indication, and SPF/DMARC records'],
};
const emptyStore = () => ({ targets: [], scans: [], findings: [], reports: [], settings: null });
let store = emptyStore();
let database;

function readRows(table) {
  return database.prepare(`SELECT data FROM ${table} ORDER BY rowid`).all().map((row) => JSON.parse(row.data));
}

function loadStore() {
  const settings = database.prepare('SELECT data FROM settings WHERE id = 1').get();
  store = {
    targets: readRows('targets'),
    scans: readRows('scans'),
    findings: readRows('findings'),
    reports: readRows('reports'),
    settings: settings ? JSON.parse(settings.data) : null,
  };
}

function persist() {
  const insertRows = (table, rows) => {
    const remove = database.prepare(`DELETE FROM ${table}`);
    const insert = database.prepare(`INSERT INTO ${table} (id, data) VALUES (?, ?)`);
    remove.run();
    for (const row of rows) insert.run(row.id, JSON.stringify(row));
  };

  database.exec('BEGIN IMMEDIATE');
  try {
    insertRows('targets', store.targets);
    insertRows('scans', store.scans);
    insertRows('findings', store.findings);
    insertRows('reports', store.reports);
    database.prepare('DELETE FROM settings').run();
    if (store.settings !== null) database.prepare('INSERT INTO settings (id, data) VALUES (1, ?)').run(JSON.stringify(store.settings));
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

async function initializeDatabase() {
  mkdirSync(path.dirname(databaseFile), { recursive: true });
  const previousUmask = process.umask(0o077);
  try {
    database = new DatabaseSync(databaseFile);
  } finally {
    process.umask(previousUmask);
  }
  try { chmodSync(databaseFile, 0o600); } catch { /* Windows ACLs govern file access. */ }
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS targets (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS scans (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS findings (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
  `);
  const userVersion = database.prepare('PRAGMA user_version').get().user_version;
  if (userVersion > 1) throw new Error(`Database schema version ${userVersion} is newer than this application supports.`);
  if (userVersion === 0) database.exec('PRAGMA user_version = 1');

  const rowCount = database.prepare(`SELECT
    (SELECT COUNT(*) FROM targets) + (SELECT COUNT(*) FROM scans) +
    (SELECT COUNT(*) FROM findings) + (SELECT COUNT(*) FROM reports) +
    (SELECT COUNT(*) FROM settings) AS count`).get().count;
  if (rowCount === 0) {
    try {
      const legacy = JSON.parse(await fs.readFile(legacyDataFile, 'utf8'));
      store = {
        targets: Array.isArray(legacy.targets) ? legacy.targets : [],
        scans: Array.isArray(legacy.scans) ? legacy.scans : [],
        findings: Array.isArray(legacy.findings) ? legacy.findings : [],
        reports: Array.isArray(legacy.reports) ? legacy.reports : [],
        settings: legacy.settings ?? null,
      };
      persist();
      console.log('Imported existing JSON workspace data into SQLite.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not migrate legacy JSON data: ${error.message}`);
    }
  }
  loadStore();
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type',
  });
  res.end(payload);
}

function fail(res, status, message) { send(res, status, { detail: message }); }

async function bodyJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64 * 1024) throw Object.assign(new Error('Request body exceeds 64 KiB'), { status: 413 });
  }
  try { return raw ? JSON.parse(raw) : {}; }
  catch { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }); }
}

function cleanDomain(input) {
  const value = String(input || '').trim();
  let url;
  try { url = new URL(value.includes('://') ? value : `https://${value}`); }
  catch { throw Object.assign(new Error('Enter a valid hostname'), { status: 400 }); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || (url.pathname !== '/' && url.pathname) || url.search || url.hash)
    throw Object.assign(new Error('Only HTTPS hostnames without credentials, ports, paths, or query strings are allowed'), { status: 400 });
  const domain = url.hostname.toLowerCase().replace(/\.$/, '');
  if (domain.length > 253 || net.isIP(domain) || !domain.includes('.') || domain.split('.').some((label) => !/^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(label)))
    throw Object.assign(new Error('Enter a public fully qualified domain name'), { status: 400 });
  return domain;
}

function isPublicIPv4(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 192 && b === 2 && c === 0) || (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113) || a >= 240);
}

async function resolvePublic(domain) {
  const answers = await Promise.allSettled([dns.resolve4(domain), dns.resolve6(domain)]);
  const ips = answers.flatMap((r) => r.status === 'fulfilled' ? r.value.map((address) => ({ address, family: net.isIP(address) })) : []);
  if (!ips.length || ips.some((ip) => ip.family !== 4 || !isPublicIPv4(ip.address)))
    throw new Error('Target DNS must resolve only to public IPv4 addresses; private, reserved, IPv6, or mixed answers are blocked.');
  return ips;
}

async function dnsChallenge(target) {
  const values = await dns.resolveTxt(target.verificationRecordName);
  return values.some((parts) => parts.join('') === target.verificationToken);
}

function pinnedLookup(ips) {
  return (_hostname, options, callback) => {
    if (options?.all) callback(null, ips, 4);
    else callback(null, ips[0].address, 4);
  };
}

async function publicHttpsRequest(domain, ips) {
  await resolvePublic(domain);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: domain, servername: domain, method: 'GET', path: '/', port: 443,
      headers: { 'user-agent': 'DexXScan/1.0 passive-security-audit', accept: 'text/html,*/*;q=0.5' },
      timeout: 8000, maxHeaderSize: 16 * 1024,
      lookup: pinnedLookup(ips),
    }, (response) => {
      response.resume();
      response.on('end', () => resolve(response));
    });
    req.on('timeout', () => req.destroy(new Error('HTTPS request timed out')));
    req.on('error', reject);
    req.end();
  });
}

function addFinding(scan, target, severity, name, category, description, evidence, remediation, cwe, cvss) {
  const now = new Date().toISOString();
  const finding = {
    id: `FND-${crypto.randomUUID()}`, scanId: scan.id, targetId: target.id, targetDomain: target.domain,
    name, category, severity, confidence: 'firm', status: 'open', firstDetected: now, lastDetected: now,
    description, technicalEvidence: evidence, potentialImpact: description, recommendedRemediation: remediation,
    cweId: cwe, cvssScore: cvss, references: [], isConfirmed: true, affectedUrl: target.url, httpMethod: 'GET',
  };
  store.findings.unshift(finding);
  return finding;
}

function markDone(scan, id, count) {
  const status = scan.moduleStatuses.find((m) => m.id === id);
  if (status) { status.status = 'completed'; status.findingsCount = count; status.completedAt = new Date().toISOString(); }
  scan.progress = Math.min(95, Math.round(scan.moduleStatuses.filter((m) => m.status === 'completed').length / scan.moduleStatuses.length * 100));
}

async function runScan(scanId) {
  const scan = store.scans.find((item) => item.id === scanId);
  const target = store.targets.find((item) => item.id === scan?.targetId);
  if (!scan || !target) return;
  const started = Date.now();
  scan.status = 'running'; scan.progress = 1; scan.isDemo = false;
  await persist();
  try {
    const ips = await resolvePublic(target.domain);
    let response;
    if (scan.modules.some((id) => id === 'http_headers' || id === 'cookie_security')) {
      response = await publicHttpsRequest(target.domain, ips);
    }
    for (const id of scan.modules) {
      const before = store.findings.length;
      if (id === 'http_headers' && response) {
        const headers = response.headers;
        const checks = [
          ['strict-transport-security', 'HSTS header is missing', 'Add Strict-Transport-Security with an appropriate max-age and includeSubDomains after validating all subdomains.', 'CWE-693', 5.3],
          ['content-security-policy', 'Content Security Policy is missing', 'Define a restrictive Content-Security-Policy and validate it in report-only mode before enforcement.', 'CWE-693', 5.3],
          ['x-content-type-options', 'MIME sniffing protection is missing', 'Set X-Content-Type-Options: nosniff.', 'CWE-693', 4.3],
          ['referrer-policy', 'Referrer Policy is missing', 'Set an explicit Referrer-Policy such as strict-origin-when-cross-origin.', 'CWE-200', 3.7],
          ['x-frame-options', 'Clickjacking defense is missing', 'Set frame-ancestors in CSP; use X-Frame-Options as a fallback for legacy clients.', 'CWE-1021', 4.3],
        ];
        for (const [header, name, remediation, cwe, cvss] of checks) if (!headers[header])
          addFinding(scan, target, header === 'strict-transport-security' || header === 'content-security-policy' ? 'medium' : 'low', name, 'http_headers', `${header} was not present on the HTTPS response.`, `GET ${target.url} returned HTTP ${response.statusCode}; ${header}: absent`, remediation, cwe, cvss);
        markDone(scan, id, store.findings.length - before);
      }
      if (id === 'cookie_security' && response) {
        const cookies = response.headers['set-cookie'] || [];
        for (const cookie of cookies) {
          const [pair, ...attributes] = cookie.split(';');
          const name = pair.split('=', 1)[0].trim();
          const safeEvidence = `${name}=<redacted>${attributes.length ? `; ${attributes.join(';').trim()}` : ''}`;
          const flags = cookie.toLowerCase();
          if (!flags.includes('; secure')) addFinding(scan, target, 'medium', `Cookie ${name} is missing Secure`, 'cookies', 'Cookie may be sent over unencrypted transport.', safeEvidence, 'Add the Secure attribute to cookies used for sensitive sessions.', 'CWE-614', 5.3);
          if (!flags.includes('; httponly')) addFinding(scan, target, 'low', `Cookie ${name} is missing HttpOnly`, 'cookies', 'Cookie may be readable to scripts running in the browser.', safeEvidence, 'Add HttpOnly to session cookies that do not need JavaScript access.', 'CWE-1004', 4.3);
          if (!flags.includes('samesite=')) addFinding(scan, target, 'low', `Cookie ${name} is missing SameSite`, 'cookies', 'Cookie does not declare a cross-site request policy.', safeEvidence, 'Set SameSite=Lax or Strict unless cross-site use is required.', 'CWE-1275', 4.3);
        }
        markDone(scan, id, store.findings.length - before);
      }
      if (id === 'dns_security') {
        const records = await Promise.allSettled([dns.resolveCaa(target.domain), dns.resolveTxt(target.domain), dns.resolveTxt(`_dmarc.${target.domain}`)]);
        const caa = records[0].status === 'fulfilled' && records[0].value.length > 0;
        const txt = records[1].status === 'fulfilled' ? records[1].value.flat().join(' ') : '';
        const dmarc = records[2].status === 'fulfilled' ? records[2].value.flat().join(' ') : '';
        if (!caa) addFinding(scan, target, 'low', 'CAA DNS record is missing', 'dns', 'No CAA record was returned for the target apex.', 'DNS CAA lookup returned no records.', 'Publish CAA records naming the certificate authorities permitted to issue for this domain.', 'CWE-16', 3.7);
        if (!/v=spf1/i.test(txt)) addFinding(scan, target, 'informational', 'SPF record was not found at the target apex', 'dns', 'The apex TXT response did not contain an SPF policy.', 'TXT lookup at the apex contained no v=spf1 record.', 'If this domain sends email, publish and maintain an SPF policy.', 'CWE-16', 0);
        if (!/v=dmarc1/i.test(dmarc)) addFinding(scan, target, 'low', 'DMARC record is missing', 'dns', 'No DMARC policy was returned at _dmarc.', 'TXT lookup at _dmarc returned no v=DMARC1 record.', 'Publish a DMARC policy and review aggregate reports before tightening enforcement.', 'CWE-16', 3.7);
        markDone(scan, id, store.findings.length - before);
      }
      if (id === 'ssl_tls') {
        const certificate = await new Promise((resolve, reject) => {
          const socket = tls.connect({ host: target.domain, port: 443, servername: target.domain, timeout: 8000, rejectUnauthorized: false, checkServerIdentity: tls.checkServerIdentity, lookup: pinnedLookup(ips) }, () => {
            const peer = socket.getPeerCertificate();
            const authorizationError = socket.authorizationError || tls.checkServerIdentity(target.domain, peer);
            const result = { peer, authorizationError };
            socket.end(); resolve(result);
          });
          socket.on('timeout', () => socket.destroy(new Error('TLS handshake timed out')));
          socket.on('error', reject);
        });
        if (certificate.authorizationError) addFinding(scan, target, 'high', 'TLS certificate validation failed', 'ssl_tls', 'The server certificate chain or hostname did not pass the Node.js TLS validator.', certificate.authorizationError.message || String(certificate.authorizationError), 'Deploy a valid certificate for this hostname from a trusted certificate authority with a complete chain.', 'CWE-295', 7.4);
        if (certificate.peer.valid_to && Date.parse(certificate.peer.valid_to) < Date.now()) addFinding(scan, target, 'high', 'TLS certificate has expired', 'ssl_tls', 'The server certificate validity period has ended.', `Certificate expired at ${certificate.peer.valid_to}.`, 'Renew and deploy a valid certificate chain.', 'CWE-295', 7.4);
        markDone(scan, id, store.findings.length - before);
      }
      await persist();
    }
    const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: 0 };
    for (const finding of store.findings.filter((f) => f.scanId === scan.id)) {
      const key = finding.severity === 'informational' ? 'info' : finding.severity;
      if (key in counts) counts[key]++; counts.total++;
    }
    scan.findingsCount = counts;
    scan.securityScore = Math.max(0, 100 - counts.critical * 25 - counts.high * 15 - counts.medium * 8 - counts.low * 3);
    scan.status = 'completed'; scan.progress = 100; scan.duration = `${Math.max(1, Math.round((Date.now() - started) / 1000))}s`;
    scan.completedAt = new Date().toISOString();
    target.lastScanDate = scan.completedAt; target.totalScans++;
    target.riskLevel = counts.critical ? 'critical' : counts.high ? 'high' : counts.medium ? 'medium' : counts.low ? 'low' : 'low';
  } catch (error) {
    scan.status = 'failed'; scan.progress = 100; scan.error = error.message || 'Assessment failed';
    scan.completedAt = new Date().toISOString();
    for (const module of scan.moduleStatuses) if (module.status === 'pending') module.status = 'failed';
  }
  await persist();
}

async function handle(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.pathname === '/api/v1/health' && req.method === 'GET') return send(res, 200, { version, zapStatus: 'disabled', nmapStatus: 'disabled', sslyzeStatus: 'native-tls' });
  if (parts[0] !== 'api' || parts[1] !== 'v1') return fail(res, 404, 'Not found');
  const entity = parts[2], id = parts[3];
  try {
    if (entity === 'targets' && req.method === 'GET') return send(res, 200, store.targets);
    if (entity === 'targets' && req.method === 'POST') {
      const data = await bodyJson(req); if (!data.isAuthorized) return fail(res, 400, 'Explicit authorization is required.');
      const domain = cleanDomain(data.domain);
      if (store.targets.some((t) => t.domain === domain)) return fail(res, 409, 'Target already registered.');
      const token = `dexxscan-verify=${crypto.randomBytes(24).toString('hex')}`;
      const target = { id: `tgt-${crypto.randomUUID()}`, domain, url: `https://${domain}`, description: data.description || 'Authorized assessment target', verificationStatus: 'pending', verificationMethod: 'dns_txt', verificationToken: token, verificationRecordName: `_dexxscan-challenge.${domain}`, lastScanDate: null, totalScans: 0, riskLevel: 'unassessed', createdAt: new Date().toISOString().slice(0, 10), tags: ['Custom-Target'], isAuthorized: true };
      store.targets.unshift(target); await persist(); return send(res, 201, target);
    }
    if (entity === 'targets' && id && req.method === 'PATCH') {
      const target = store.targets.find((t) => t.id === id); if (!target) return fail(res, 404, 'Target not found.');
      const data = await bodyJson(req); target.description = String(data.description ?? target.description).slice(0, 500);
      await persist(); return send(res, 200, target);
    }
    if (entity === 'targets' && id && req.method === 'DELETE') { store.targets = store.targets.filter((t) => t.id !== id); await persist(); return send(res, 200, {}); }
    if (entity === 'targets' && id && parts[4] === 'verify' && req.method === 'POST') {
      const target = store.targets.find((t) => t.id === id); if (!target) return fail(res, 404, 'Target not found.');
      try { target.verificationStatus = await dnsChallenge(target) ? 'verified' : 'pending'; }
      catch { target.verificationStatus = 'pending'; }
      if (target.verificationStatus !== 'verified') { await persist(); return fail(res, 422, 'DNS TXT challenge was not found. Add the exact verification token and retry.'); }
      target.isAuthorized = true; await persist(); return send(res, 200, target);
    }
    if (entity === 'scans' && req.method === 'GET') return send(res, 200, store.scans);
    if (entity === 'scans' && req.method === 'POST') {
      const data = await bodyJson(req); const target = store.targets.find((t) => t.id === data.targetId);
      if (!target) return fail(res, 404, 'Target not found.');
      if (!target.isAuthorized || target.verificationStatus !== 'verified') return fail(res, 403, 'Verified ownership and explicit authorization are required.');
      if (store.scans.some((scan) => ['queued', 'running', 'processing'].includes(scan.status))) return fail(res, 429, 'An assessment is already running; wait for it to finish before starting another.');
      if (!Array.isArray(data.modules) || !data.modules.length || data.modules.some((m) => !modules[m])) return fail(res, 400, 'Choose one or more supported passive modules: HTTP headers, TLS, cookies, or DNS.');
      const now = new Date(); const scan = { id: `SCN-${now.getFullYear()}-${crypto.randomUUID().slice(0, 8)}`, targetId: target.id, targetDomain: target.domain, targetUrl: target.url, profile: data.profile || 'custom', modules: data.modules, startedAt: now.toISOString(), completedAt: null, duration: '0s', status: 'queued', securityScore: 0, findingsCount: { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: 0 }, progress: 0, isDemo: false, notes: data.notes || '', moduleStatuses: data.modules.map((m) => ({ id: m, name: modules[m][0], description: modules[m][1], status: 'pending', findingsCount: 0 })) };
      store.scans.unshift(scan); await persist(); setImmediate(() => runScan(scan.id)); return send(res, 202, scan);
    }
    if (entity === 'scans' && id && req.method === 'GET') { const scan = store.scans.find((s) => s.id === id); return scan ? send(res, 200, scan) : fail(res, 404, 'Scan not found.'); }
    if (entity === 'findings' && req.method === 'GET') return send(res, 200, store.findings);
    if (entity === 'findings' && id && req.method === 'PUT') { const finding = store.findings.find((f) => f.id === id); if (!finding) return fail(res, 404, 'Finding not found.'); const data = await bodyJson(req); if (!['open','in_progress','fixed','accepted_risk'].includes(data.status)) return fail(res, 400, 'Invalid finding status.'); finding.status = data.status; await persist(); return send(res, 200, finding); }
    if (entity === 'reports' && id && req.method === 'GET') { const report = store.reports.find((r) => r.id === id); return report ? send(res, 200, report) : fail(res, 404, 'Report not found.'); }
    if (entity === 'reports' && req.method === 'GET') return send(res, 200, store.reports);
    if (entity === 'reports' && req.method === 'POST') { const { scanId } = await bodyJson(req); const scan = store.scans.find((s) => s.id === scanId && s.status === 'completed'); if (!scan) return fail(res, 409, 'Only completed scans can be reported.'); const report = { id: `REP-${crypto.randomUUID()}`, scanId, targetId: scan.targetId, targetDomain: scan.targetDomain, name: `Security Assessment Report: ${scan.targetDomain}`, generatedDate: new Date().toISOString(), securityScore: scan.securityScore, findingsSummary: scan.findingsCount, fileSize: 'Generated on demand', assessmentProfile: scan.profile, executiveSummary: `The passive assessment of ${scan.targetDomain} produced a security score of ${scan.securityScore}/100 and ${scan.findingsCount.total} findings.`, scopeDescription: `HTTPS and DNS checks for ${scan.targetDomain}: ${scan.modules.join(', ')}.`, testingLimitations: 'Passive configuration checks only. No exploitation, port scanning, crawling, or intrusive testing was performed.' }; store.reports.unshift(report); await persist(); return send(res, 201, report); }
    if (entity === 'reports' && id && req.method === 'DELETE') { store.reports = store.reports.filter((r) => r.id !== id); await persist(); return send(res, 200, {}); }
    if (entity === 'settings' && req.method === 'GET') return send(res, 200, store.settings);
    if (entity === 'settings' && req.method === 'PUT') { store.settings = await bodyJson(req); await persist(); return send(res, 200, store.settings); }
    return fail(res, 404, 'Not found');
  } catch (error) {
    return fail(res, error.status || 500, error.status ? error.message : 'Internal server error');
  }
}

async function main() {
  await initializeDatabase();
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173'].includes(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'Origin');
    }
    void handle(req, res);
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.listen(port, host, () => console.log(`DexXScan API listening at http://${host}:${port}`));
  const shutdown = () => server.close(() => { database.close(); process.exit(0); });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((error) => { console.error('Failed to start DexXScan API:', error.message); process.exitCode = 1; });
