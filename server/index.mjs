import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import tls from 'node:tls';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.dirname(fileURLToPath(import.meta.url));
const databaseFile = path.resolve(process.env.DEXXSCAN_DB_FILE || path.join(root, 'data.sqlite'));
const legacyDataFile = path.resolve(process.env.DEXXSCAN_DATA_FILE || path.join(root, 'data.json'));
const host = process.env.DEXXSCAN_HOST || '127.0.0.1';
const port = Number(process.env.PORT || process.env.DEXXSCAN_PORT || 8000);
const authDisabled = process.env.DEXXSCAN_AUTH_DISABLED === 'true';
const allowRemote = process.env.DEXXSCAN_ALLOW_REMOTE === 'true';
const loopbackHost = ['127.0.0.1', '::1', 'localhost'].includes(host);
if (!loopbackHost && !(allowRemote && ['0.0.0.0', '::'].includes(host))) throw new Error('Remote binding requires DEXXSCAN_ALLOW_REMOTE=true and a wildcard host.');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DEXXSCAN_PORT must be an integer between 1 and 65535.');
const configuredOrigins = new Set((process.env.DEXXSCAN_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean));
const unverifiedTargetAllowlist = new Set((process.env.DEXXSCAN_UNVERIFIED_TARGETS || '').split(',').map((domain) => domain.trim()).filter(Boolean).map(cleanDomain));
const testWorkspaceId = 'ws-default';
const testUserId = 'usr-unauthenticated-test-mode';
const version = '1.0.0';
const modules = {
  http_headers: ['HTTP Security Headers', 'CSP, HSTS, X-Frame-Options, Permissions-Policy'],
  ssl_tls: ['SSL/TLS Assessment', 'TLS handshake and certificate validity'],
  cookie_security: ['Cookie Security', 'Secure, HttpOnly, and SameSite cookie attributes'],
  dns_security: ['DNS Security', 'CAA, DNSSEC indication, and SPF/DMARC records'],
  network_exposure: ['Network Exposure', 'Check a small fixed set of common TCP service ports'],
  web_vulnerabilities: ['Web Application Checks', 'Bounded same-origin crawl for passive configuration issues'],
};
const emptyStore = () => ({ targets: [], scans: [], findings: [], reports: [], settings: {}, users: [], workspaces: [], memberships: [], sessions: [] });
let store = emptyStore();
let database;
const loginFailureMap = new Map();
const fakePasswordRecord = (() => {
  const salt = 'dexxscan-fake-salt-value';
  return { salt, hash: crypto.scryptSync('not-a-real-password', salt, 64).toString('hex') };
})();

function readRows(table) {
  return database.prepare(`SELECT data FROM ${table} ORDER BY rowid`).all().map((row) => JSON.parse(row.data));
}

function loadStore() {
  const settings = database.prepare('SELECT workspace_id, data FROM settings').all();
  store = {
    targets: readRows('targets'),
    scans: readRows('scans'),
    findings: readRows('findings'),
    reports: readRows('reports'),
    settings: Object.fromEntries(settings.map((row) => [row.workspace_id, JSON.parse(row.data)])),
    users: readRows('users'),
    workspaces: readRows('workspaces'),
    memberships: readRows('memberships'),
    sessions: readRows('sessions'),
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
    insertRows('users', store.users);
    insertRows('workspaces', store.workspaces);
    insertRows('memberships', store.memberships);
    insertRows('sessions', store.sessions);
    database.prepare('DELETE FROM settings').run();
    const insertSetting = database.prepare('INSERT INTO settings (workspace_id, data) VALUES (?, ?)');
    for (const [workspaceId, settings] of Object.entries(store.settings)) insertSetting.run(workspaceId, JSON.stringify(settings));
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
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memberships (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  `);
  const settingsColumns = database.prepare('PRAGMA table_info(settings)').all();
  if (settingsColumns.some((column) => column.name === 'id')) {
    const legacySettings = database.prepare('SELECT data FROM settings WHERE id = 1').get();
    database.exec('DROP TABLE settings; CREATE TABLE settings (workspace_id TEXT PRIMARY KEY, data TEXT NOT NULL);');
    if (legacySettings) database.prepare('INSERT INTO settings (workspace_id, data) VALUES (?, ?)').run('ws-default', legacySettings.data);
  } else {
    database.exec('CREATE TABLE IF NOT EXISTS settings (workspace_id TEXT PRIMARY KEY, data TEXT NOT NULL);');
  }
  const userVersion = database.prepare('PRAGMA user_version').get().user_version;
  if (userVersion > 2) throw new Error(`Database schema version ${userVersion} is newer than this application supports.`);
  if (userVersion < 2) database.exec('PRAGMA user_version = 2');

  const rowCount = database.prepare(`SELECT
    (SELECT COUNT(*) FROM targets) + (SELECT COUNT(*) FROM scans) +
    (SELECT COUNT(*) FROM findings) + (SELECT COUNT(*) FROM reports) +
    (SELECT COUNT(*) FROM settings) + (SELECT COUNT(*) FROM users) +
    (SELECT COUNT(*) FROM workspaces) AS count`).get().count;
  if (rowCount === 0) {
    try {
      const legacy = JSON.parse(await fs.readFile(legacyDataFile, 'utf8'));
      store = {
        targets: Array.isArray(legacy.targets) ? legacy.targets : [],
        scans: Array.isArray(legacy.scans) ? legacy.scans : [],
        findings: Array.isArray(legacy.findings) ? legacy.findings : [],
        reports: Array.isArray(legacy.reports) ? legacy.reports : [],
        settings: legacy.settings ? { 'ws-default': legacy.settings } : {},
        users: [], workspaces: [], memberships: [], sessions: [],
      };
      for (const collection of ['targets', 'scans', 'findings', 'reports'])
        store[collection] = store[collection].map((row) => ({ ...row, workspaceId: row.workspaceId || 'ws-default' }));
      store.workspaces.push({ id: 'ws-default', name: 'Default Workspace', createdAt: new Date().toISOString(), ownerId: null });
      persist();
      console.log('Imported existing JSON workspace data into SQLite.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not migrate legacy JSON data: ${error.message}`);
    }
  }
  loadStore();
  for (const collection of ['targets', 'scans', 'findings', 'reports'])
    store[collection] = store[collection].map((row) => ({ ...row, workspaceId: row.workspaceId || 'ws-default' }));
  let allowlistedTargetsUpdated = false;
  for (const target of store.targets) {
    if (target.isAuthorized && unverifiedTargetAllowlist.has(target.domain) && target.verificationStatus !== 'verified') {
      target.verificationStatus = 'verified';
      allowlistedTargetsUpdated = true;
    }
  }
  const hasLegacyWorkspaceData = ['targets', 'scans', 'findings', 'reports'].some((key) => store[key].length) || Object.keys(store.settings).length > 0;
  if (hasLegacyWorkspaceData && !store.workspaces.some((item) => item.id === 'ws-default')) {
    store.workspaces.push({ id: 'ws-default', name: 'Default Workspace', createdAt: new Date().toISOString(), ownerId: null });
    await persist();
  }
  if (authDisabled) {
    let changed = false;
    if (!store.workspaces.some((item) => item.id === testWorkspaceId)) {
      store.workspaces.push({ id: testWorkspaceId, name: 'Test Workspace', createdAt: new Date().toISOString(), ownerId: testUserId });
      changed = true;
    }
    if (!store.users.some((item) => item.id === testUserId)) {
      store.users.push({ id: testUserId, name: 'Test Mode', email: 'test-mode@localhost', role: 'admin', active: true });
      changed = true;
    }
    if (!store.memberships.some((item) => item.userId === testUserId && item.workspaceId === testWorkspaceId)) {
      store.memberships.push({ id: 'mbr-unauthenticated-test-mode', userId: testUserId, workspaceId: testWorkspaceId, role: 'admin' });
      changed = true;
    }
    if (changed) await persist();
  }
  if (allowlistedTargetsUpdated) await persist();
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization,x-workspace-id',
  });
  res.end(payload);
}

function fail(res, status, message) { send(res, status, { detail: message }); }

const hashText = (value) => crypto.createHash('sha256').update(value).digest('hex');
const publicUser = (user) => ({ id: user.id, name: user.name, email: user.email, role: user.role || 'member' });
function passwordRecord(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256)
    throw Object.assign(new Error('Password must be between 12 and 256 characters.'), { status: 400 });
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, record) {
  const salt = record?.salt || record?.passwordSalt;
  const hash = record?.hash || record?.passwordHash;
  if (typeof password !== 'string' || password.length > 256 || !salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}
function userWorkspaces(userId) {
  return store.memberships.filter((membership) => membership.userId === userId).map((membership) => {
    const workspace = store.workspaces.find((item) => item.id === membership.workspaceId);
    return workspace ? { id: workspace.id, name: workspace.name, role: membership.role } : null;
  }).filter(Boolean);
}
function createSession(user) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  store.sessions = store.sessions.filter((session) => session.expiresAt > now);
  store.sessions.push({ id: hashText(token), userId: user.id, createdAt: now, expiresAt: now + 8 * 60 * 60 * 1000 });
  return token;
}
function requestSession(req) {
  if (authDisabled) {
    const user = store.users.find((item) => item.id === testUserId);
    return user ? { user, session: null, memberships: userWorkspaces(testUserId) } : null;
  }
  const match = /^Bearer ([A-Za-z0-9_-]{40,})$/.exec(req.headers.authorization || '');
  if (!match) return null;
  const tokenHash = hashText(match[1]);
  const session = store.sessions.find((item) => item.id === tokenHash && item.expiresAt > Date.now());
  const user = session && store.users.find((item) => item.id === session.userId && item.active !== false);
  if (!user) return null;
  return { user, session, memberships: userWorkspaces(user.id) };
}
function workspaceContext(req, sessionContext) {
  const requestedId = req.headers['x-workspace-id'];
  const membership = requestedId
    ? store.memberships.find((item) => item.userId === sessionContext.user.id && item.workspaceId === requestedId)
    : sessionContext.memberships.length === 1
      ? store.memberships.find((item) => item.userId === sessionContext.user.id && item.workspaceId === sessionContext.memberships[0].id)
      : null;
  if (!membership) return null;
  return { id: membership.workspaceId, role: membership.role, workspace: store.workspaces.find((item) => item.id === membership.workspaceId) };
}
function inWorkspace(collection, workspaceId) {
  return store[collection].filter((row) => row.workspaceId === workspaceId);
}
function requireWrite(context) {
  if (context.role === 'viewer') throw Object.assign(new Error('This workspace role is read-only.'), { status: 403 });
}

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

async function httpFileChallenge(target) {
  const ips = await resolvePublic(target.domain);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: target.domain, servername: target.domain, method: 'GET',
      path: '/.well-known/dexxscan-challenge.txt', port: 443,
      headers: { 'user-agent': 'DexXScan/1.0 ownership-verification', accept: 'text/plain' },
      timeout: 8000, maxHeaderSize: 16 * 1024, lookup: pinnedLookup(ips),
    }, (response) => {
      if (response.statusCode !== 200) { response.resume(); resolve(false); return; }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1024) req.destroy(new Error('Challenge file exceeds 1 KiB'));
      });
      response.on('end', () => resolve(body.trim() === target.verificationToken));
    });
    req.on('timeout', () => req.destroy(new Error('Challenge request timed out')));
    req.on('error', reject);
    req.end();
  });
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
    id: `FND-${crypto.randomUUID()}`, workspaceId: scan.workspaceId, scanId: scan.id, targetId: target.id, targetDomain: target.domain,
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

function checkTcpPort(address, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: address, port });
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(1200);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function isNmapExecutablePath(executable) {
  return ['nmap', 'nmap.exe'].includes(path.basename(String(executable || '')).toLowerCase());
}

async function runNmapConnectScan(executable, address) {
  if (!isNmapExecutablePath(executable)) throw new Error('Configured executable is not named nmap.');
  await fs.access(executable);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [
      '-Pn', '-n', '-sT', '-p', '22,80,443,8080,8443', '--open',
      '--host-timeout', '25s', '--max-retries', '1', '-oG', '-', address,
    ], { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let errorOutput = '';
    const timeout = setTimeout(() => child.kill(), 30_000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { output += chunk; if (output.length > 256_000) child.kill(); });
    child.stderr.on('data', (chunk) => { errorOutput += chunk; if (errorOutput.length > 32_000) child.kill(); });
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (code !== 0) { reject(new Error(errorOutput.trim().slice(0, 500) || `Nmap exited with status ${code}`)); return; }
      const ports = [];
      for (const match of output.matchAll(/(\d+)\/open\/tcp\/\/([^/]*)\//g)) ports.push({ port: Number(match[1]), service: match[2] });
      resolve(ports);
    });
  });
}

async function probeNmap(executable) {
  if (!isNmapExecutablePath(executable)) throw new Error('Configured executable is not named nmap.');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--version'], { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    const timeout = setTimeout(() => child.kill(), 3000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { output += chunk; if (output.length > 4096) child.kill(); });
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (code !== 0) { reject(new Error('Nmap executable check failed.')); return; }
      resolve(output.trim().split(/\r?\n/, 1)[0] || 'Nmap available');
    });
  });
}

async function readPublicHtml(domain, pathname, ips) {
  await resolvePublic(domain);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: domain, servername: domain, method: 'GET', path: pathname, port: 443,
      headers: { 'user-agent': 'DexXScan/1.0 passive-security-audit', accept: 'text/html' },
      timeout: 8000, maxHeaderSize: 16 * 1024, lookup: pinnedLookup(ips),
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 256 * 1024) req.destroy(new Error('Page exceeds 256 KiB crawl limit'));
      });
      response.on('end', () => resolve({ statusCode: response.statusCode || 0, headers: response.headers, body }));
    });
    req.on('timeout', () => req.destroy(new Error('Crawl request timed out')));
    req.on('error', reject);
    req.end();
  });
}

function validatedZapEndpoint(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  let endpoint;
  try { endpoint = new URL(raw); } catch { throw new Error('ZAP URL is invalid.'); }
  const hostname = endpoint.hostname.toLowerCase();
  if (endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname) || endpoint.username || endpoint.password || (endpoint.pathname !== '/' && endpoint.pathname) || endpoint.search || endpoint.hash)
    throw new Error('ZAP must use a loopback HTTP API URL without credentials or a path.');
  return endpoint.origin;
}

async function zapApi(endpoint, apiKey, component, type, action, parameters = {}) {
  const requestUrl = new URL(`/JSON/${component}/${type}/${action}/`, endpoint);
  if (apiKey) requestUrl.searchParams.set('apikey', apiKey);
  for (const [key, value] of Object.entries(parameters)) requestUrl.searchParams.set(key, String(value));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(requestUrl, { signal: controller.signal, redirect: 'error' });
    if (!response.ok) throw new Error(`ZAP API returned HTTP ${response.status}.`);
    return await response.json();
  } finally { clearTimeout(timeout); }
}

async function runZapPassiveSpider(domain, rawEndpoint, apiKey) {
  const endpoint = validatedZapEndpoint(rawEndpoint);
  if (!endpoint) return [];
  const contextName = `dexxscan-${crypto.randomUUID().slice(0, 8)}`;
  const scopeRegex = `https://${domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/.*`;
  let scanId;
  let originalDepth;
  let originalPostForm;
  let originalProcessForm;
  try {
    const [depthOption, postFormOption, processFormOption] = await Promise.all([
      zapApi(endpoint, apiKey, 'spider', 'view', 'optionMaxDepth'),
      zapApi(endpoint, apiKey, 'spider', 'view', 'optionPostForm'),
      zapApi(endpoint, apiKey, 'spider', 'view', 'optionProcessForm'),
    ]);
    originalDepth = Number(depthOption.Depth ?? 5);
    originalPostForm = Boolean(postFormOption.Boolean);
    originalProcessForm = Boolean(processFormOption.Boolean);
    await zapApi(endpoint, apiKey, 'spider', 'action', 'setOptionMaxDepth', { Integer: 3 });
    await zapApi(endpoint, apiKey, 'spider', 'action', 'setOptionPostForm', { Boolean: false });
    await zapApi(endpoint, apiKey, 'spider', 'action', 'setOptionProcessForm', { Boolean: false });
    await zapApi(endpoint, apiKey, 'context', 'action', 'newContext', { contextName });
    await zapApi(endpoint, apiKey, 'context', 'action', 'includeInContext', { contextName, regex: scopeRegex });
    const started = await zapApi(endpoint, apiKey, 'spider', 'action', 'scan', {
      url: `https://${domain}/`, contextName, maxChildren: 1, recurse: true, subtreeOnly: true,
    });
    scanId = started.scan;
    if (scanId === undefined) throw new Error('ZAP did not return a spider scan ID.');
    let status = 0;
    for (let attempt = 0; attempt < 50 && status < 100; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const progress = await zapApi(endpoint, apiKey, 'spider', 'view', 'status', { scanId });
      status = Number(progress.status || 0);
    }
    if (status < 100) {
      await zapApi(endpoint, apiKey, 'spider', 'action', 'stop', { scanId }).catch(() => undefined);
      throw new Error('ZAP spider reached its time limit.');
    }
    for (let attempt = 0; attempt < 20; attempt++) {
      const queue = await zapApi(endpoint, apiKey, 'pscan', 'view', 'recordsToScan');
      if (Number(queue.recordsToScan || 0) === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const result = await zapApi(endpoint, apiKey, 'alert', 'view', 'alerts', { baseurl: `https://${domain}/`, contextName, start: 0, count: 100 });
    return (Array.isArray(result.alerts) ? result.alerts : []).slice(0, 40);
  } finally {
    await zapApi(endpoint, apiKey, 'context', 'action', 'removeContext', { contextName }).catch(() => undefined);
    if (originalDepth !== undefined) await zapApi(endpoint, apiKey, 'spider', 'action', 'setOptionMaxDepth', { Integer: originalDepth }).catch(() => undefined);
    if (originalPostForm !== undefined) await zapApi(endpoint, apiKey, 'spider', 'action', 'setOptionPostForm', { Boolean: originalPostForm }).catch(() => undefined);
    if (originalProcessForm !== undefined) await zapApi(endpoint, apiKey, 'spider', 'action', 'setOptionProcessForm', { Boolean: originalProcessForm }).catch(() => undefined);
  }
}

function sameOriginPaths(html, domain) {
  const paths = new Set();
  for (const match of html.matchAll(/(?:href|action)\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const parsed = new URL(match[1], `https://${domain}/`);
      if (parsed.protocol !== 'https:' || parsed.hostname !== domain || parsed.port || parsed.username || parsed.password) continue;
      if (parsed.pathname.length > 1 && !parsed.pathname.includes('.')) paths.add(parsed.pathname);
      if (paths.size >= 9) break;
    } catch { /* Ignore malformed links. */ }
  }
  return [...paths];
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
      if (id === 'network_exposure') {
        const ports = [22, 80, 443, 8080, 8443];
        let reachablePorts;
        const nmapPath = String(store.settings[scan.workspaceId]?.integrations?.nmapPath || '').trim();
        if (nmapPath) {
          if (!isNmapExecutablePath(nmapPath)) (scan.warnings ||= []).push('Configured Nmap path was invalid; built-in TCP connection checks were used.');
          else {
            try { reachablePorts = await runNmapConnectScan(nmapPath, ips[0].address); }
            catch { (scan.warnings ||= []).push('Configured Nmap was unavailable; built-in TCP connection checks were used.'); }
          }
        }
        if (!reachablePorts) {
          reachablePorts = [];
          for (const port of ports) if (await checkTcpPort(ips[0].address, port)) reachablePorts.push({ port, service: '' });
        }
        for (const result of reachablePorts) {
          const { port, service } = result;
          if (ports.includes(port)) {
            const expectedWebPort = port === 443;
            addFinding(scan, target, expectedWebPort ? 'informational' : 'low',
              `TCP port ${port} is reachable`, 'network',
              expectedWebPort ? 'The expected HTTPS service port accepts TCP connections.' : 'A common service port accepts TCP connections; confirm it is required and intentionally exposed.',
              `TCP connect check to ${ips[0].address}:${port} succeeded.${service ? ` Nmap service label: ${service}.` : ''} No service banner or application payload was requested.`,
              'Review the exposed service and restrict access to the minimum required network sources.', 'CWE-668', expectedWebPort ? 0 : 3.7);
          }
        }
        markDone(scan, id, store.findings.length - before);
      }
      if (id === 'web_vulnerabilities') {
        const integrationSettings = store.settings[scan.workspaceId]?.integrations || {};
        let zapCompleted = false;
        if (String(integrationSettings.owaspZapEndpoint || '').trim()) {
          try {
            const alerts = await runZapPassiveSpider(target.domain, integrationSettings.owaspZapEndpoint, integrationSettings.owaspZapApiKey || '');
            zapCompleted = true;
            const severities = { high: 'high', medium: 'medium', low: 'low', informational: 'informational', info: 'informational' };
            for (const alert of alerts) {
              let alertUrl;
              try { alertUrl = new URL(alert.url); } catch { continue; }
              if (alertUrl.protocol !== 'https:' || alertUrl.hostname !== target.domain) continue;
              const severity = severities[String(alert.risk || '').toLowerCase()];
              if (!severity) continue;
              const finding = addFinding(scan, target, severity,
                String(alert.name || 'ZAP passive alert').slice(0, 180), 'web_application',
                String(alert.description || alert.other || 'OWASP ZAP passive scanner reported a configuration issue.').slice(0, 3000),
                `${alertUrl.href}\n${String(alert.evidence || alert.param || '').slice(0, 1000)}`,
                String(alert.solution || 'Review the OWASP ZAP passive scanner recommendation.').slice(0, 2000),
                alert.cweid ? `CWE-${String(alert.cweid).slice(0, 8)}` : undefined, undefined);
              finding.references = String(alert.reference || '').split(/\s+/).filter((reference) => /^https:\/\//i.test(reference)).slice(0, 8);
              finding.confidence = String(alert.confidence || '').toLowerCase() === 'high' ? 'certain' : 'firm';
            }
          } catch {
            (scan.warnings ||= []).push('OWASP ZAP was configured but unavailable; the built-in passive crawl was used.');
          }
        }
        if (!zapCompleted) {
        const queue = ['/'];
        const visited = new Set();
        while (queue.length && visited.size < 10) {
          const pathname = queue.shift();
          if (visited.has(pathname)) continue;
          visited.add(pathname);
          const page = await readPublicHtml(target.domain, pathname, ips);
          if (page.statusCode >= 300 && page.statusCode < 400) continue;
          const serverHeader = page.headers.server;
          if (serverHeader && /\d/.test(serverHeader)) {
            addFinding(scan, target, 'informational', 'Web server version is disclosed', 'web_application',
              'The response identifies a server product version, which may help attackers fingerprint the stack.',
              `${pathname} returned Server: ${String(serverHeader).slice(0, 160)}`,
              'Remove or generalize version details from the Server response header.', 'CWE-200', 0);
          }
          if (pathname === '/') queue.push(...sameOriginPaths(page.body, target.domain));
        }
        }
        markDone(scan, id, store.findings.length - before);
      }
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
  if (url.pathname === '/api/v1/health' && req.method === 'GET') return send(res, 200, {
    version,
    zapStatus: 'unconfigured',
    nmapStatus: 'unconfigured',
    sslyzeStatus: 'native-tls',
    authenticationRequired: !authDisabled,
    defaultWorkspaceId: authDisabled ? testWorkspaceId : undefined,
    defaultWorkspaceName: authDisabled ? store.workspaces.find((item) => item.id === testWorkspaceId)?.name : undefined,
  });
  if (parts[0] !== 'api' || parts[1] !== 'v1') return fail(res, 404, 'Not found');
  const entity = parts[2], id = parts[3];
  try {
    if (authDisabled && entity === 'auth') return fail(res, 404, 'Authentication is disabled for this test instance.');
    if (authDisabled && entity === 'workspaces') return fail(res, 403, 'Workspace and account management is unavailable while authentication is disabled.');
    if (entity === 'auth' && id === 'bootstrap-status' && req.method === 'GET')
      return send(res, 200, { needsBootstrap: store.users.length === 0 });
    if (entity === 'auth' && id === 'bootstrap' && req.method === 'POST') {
      if (store.users.length) return fail(res, 409, 'An administrator account has already been created.');
      const data = await bodyJson(req);
      const email = String(data.email || '').trim().toLowerCase();
      const name = String(data.name || '').trim().slice(0, 100);
      const workspaceName = String(data.workspaceName || 'My Workspace').trim().slice(0, 100);
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || !workspaceName) return fail(res, 400, 'Enter a valid name, email, and workspace name.');
      const credential = passwordRecord(data.password);
      let workspace = store.workspaces.find((item) => item.id === 'ws-default');
      if (workspace) { workspace.name = workspaceName; workspace.ownerId = 'pending'; }
      else { workspace = { id: `ws-${crypto.randomUUID()}`, name: workspaceName, createdAt: new Date().toISOString() }; store.workspaces.push(workspace); }
      const user = { id: `usr-${crypto.randomUUID()}`, name, email, passwordSalt: credential.salt, passwordHash: credential.hash, createdAt: new Date().toISOString(), active: true };
      if (workspace.ownerId === 'pending') workspace.ownerId = user.id;
      store.users.push(user);
      store.memberships.push({ id: `mbr-${crypto.randomUUID()}`, userId: user.id, workspaceId: workspace.id, role: 'admin' });
      const token = createSession(user);
      await persist();
      return send(res, 201, { token, user: { ...publicUser(user), role: 'admin' }, workspaces: userWorkspaces(user.id) });
    }
    if (entity === 'auth' && id === 'login' && req.method === 'POST') {
      const data = await bodyJson(req);
      const email = String(data.email || '').trim().toLowerCase();
      const attemptKey = `${req.socket.remoteAddress || 'local'}:${email}`;
      const attempts = loginFailureMap.get(attemptKey) || { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
      if (attempts.resetAt <= Date.now()) { attempts.count = 0; attempts.resetAt = Date.now() + 15 * 60 * 1000; }
      if (attempts.count >= 10) return fail(res, 429, 'Too many sign-in attempts. Try again in 15 minutes.');
      const user = store.users.find((item) => item.email.toLowerCase() === email && item.active !== false);
      if (!verifyPassword(data.password, user || fakePasswordRecord)) {
        attempts.count++; loginFailureMap.set(attemptKey, attempts);
        for (const [key, entry] of loginFailureMap) if (entry.resetAt <= Date.now()) loginFailureMap.delete(key);
        return fail(res, 401, 'Email or password is incorrect.');
      }
      loginFailureMap.delete(attemptKey);
      if (!userWorkspaces(user.id).length) return fail(res, 403, 'This account is not a member of any workspace. Contact a workspace administrator.');
      const token = createSession(user);
      await persist();
      return send(res, 200, { token, user: publicUser(user), workspaces: userWorkspaces(user.id) });
    }
    if (entity === 'auth' && id === 'logout' && req.method === 'POST') {
      const context = requestSession(req);
      if (context) store.sessions = store.sessions.filter((session) => session.id !== context.session.id);
      await persist();
      return send(res, 200, {});
    }
    const sessionContext = requestSession(req);
    if (!sessionContext) return fail(res, 401, 'Sign in to continue.');
    if (entity === 'auth' && id === 'me' && req.method === 'GET')
      return send(res, 200, { user: publicUser(sessionContext.user), workspaces: sessionContext.memberships });
    if (entity === 'auth' && id === 'password' && req.method === 'POST') {
      const data = await bodyJson(req);
      if (!verifyPassword(data.currentPassword, sessionContext.user)) return fail(res, 401, 'Current password is incorrect.');
      const credential = passwordRecord(data.newPassword);
      sessionContext.user.passwordSalt = credential.salt; sessionContext.user.passwordHash = credential.hash;
      store.sessions = store.sessions.filter((session) => session.userId !== sessionContext.user.id || session.id === sessionContext.session.id);
      await persist();
      return send(res, 200, { changed: true });
    }
    if (entity === 'workspaces' && req.method === 'GET') return send(res, 200, sessionContext.memberships);
    if (entity === 'workspaces' && req.method === 'POST') {
      const data = await bodyJson(req);
      const name = String(data.name || '').trim().slice(0, 100);
      if (!name) return fail(res, 400, 'Workspace name is required.');
      const workspace = { id: `ws-${crypto.randomUUID()}`, name, createdAt: new Date().toISOString(), ownerId: sessionContext.user.id };
      store.workspaces.push(workspace);
      store.memberships.push({ id: `mbr-${crypto.randomUUID()}`, userId: sessionContext.user.id, workspaceId: workspace.id, role: 'admin' });
      await persist();
      return send(res, 201, { id: workspace.id, name: workspace.name, role: 'admin' });
    }
    if (entity === 'workspaces' && id && parts[4] === 'members') {
      const workspace = store.workspaces.find((item) => item.id === id);
      const adminMembership = store.memberships.find((item) => item.userId === sessionContext.user.id && item.workspaceId === id && item.role === 'admin');
      if (!workspace || !adminMembership) return fail(res, 403, 'Workspace administrator access is required.');
      if (!parts[5] && req.method === 'GET') {
        const members = store.memberships.filter((item) => item.workspaceId === id).map((membership) => {
          const user = store.users.find((item) => item.id === membership.userId);
          return user ? { id: user.id, name: user.name, email: user.email, role: membership.role, active: user.active !== false } : null;
        }).filter(Boolean);
        return send(res, 200, members);
      }
      if (!parts[5] && req.method === 'POST') {
        const data = await bodyJson(req);
        const email = String(data.email || '').trim().toLowerCase();
        const name = String(data.name || '').trim().slice(0, 100);
        const role = ['admin', 'member', 'viewer'].includes(data.role) ? data.role : 'member';
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) return fail(res, 400, 'Enter a valid name and email.');
        let user = store.users.find((item) => item.email.toLowerCase() === email);
        if (!user) {
          const credential = passwordRecord(data.password);
          user = { id: `usr-${crypto.randomUUID()}`, name, email, passwordSalt: credential.salt, passwordHash: credential.hash, createdAt: new Date().toISOString(), active: true };
          store.users.push(user);
        }
        if (user.active === false) return fail(res, 409, 'That account is disabled.');
        if (store.memberships.some((item) => item.userId === user.id && item.workspaceId === id)) return fail(res, 409, 'That user is already in this workspace.');
        store.memberships.push({ id: `mbr-${crypto.randomUUID()}`, userId: user.id, workspaceId: id, role });
        await persist();
        return send(res, 201, { id: user.id, name: user.name, email: user.email, role, active: true });
      }
      if (parts[5] && req.method === 'PATCH') {
        const membership = store.memberships.find((item) => item.workspaceId === id && item.userId === parts[5]);
        if (!membership) return fail(res, 404, 'Workspace member not found.');
        const { role } = await bodyJson(req);
        if (!['admin', 'member', 'viewer'].includes(role)) return fail(res, 400, 'Choose admin, member, or viewer.');
        if (membership.role === 'admin' && role !== 'admin' && store.memberships.filter((item) => item.workspaceId === id && item.role === 'admin').length === 1)
          return fail(res, 409, 'The workspace must keep at least one administrator.');
        membership.role = role;
        await persist();
        return send(res, 200, { id: parts[5], role });
      }
      if (parts[5] && req.method === 'DELETE') {
        const membership = store.memberships.find((item) => item.workspaceId === id && item.userId === parts[5]);
        if (!membership) return send(res, 200, {});
        if (membership.role === 'admin' && store.memberships.filter((item) => item.workspaceId === id && item.role === 'admin').length === 1)
          return fail(res, 409, 'The workspace must keep at least one administrator.');
        store.memberships = store.memberships.filter((item) => item.id !== membership.id);
        if (!userWorkspaces(parts[5]).length) {
          const removedUser = store.users.find((item) => item.id === parts[5]);
          if (removedUser) removedUser.active = false;
          store.sessions = store.sessions.filter((session) => session.userId !== parts[5]);
        }
        await persist();
        return send(res, 200, {});
      }
    }
    if (entity === 'workspaces' && id && req.method === 'PATCH') {
      const membership = store.memberships.find((item) => item.userId === sessionContext.user.id && item.workspaceId === id && item.role === 'admin');
      const workspace = store.workspaces.find((item) => item.id === id);
      if (!membership || !workspace) return fail(res, 403, 'Workspace administrator access is required.');
      const data = await bodyJson(req); const name = String(data.name || '').trim().slice(0, 100);
      if (!name) return fail(res, 400, 'Workspace name is required.');
      workspace.name = name; await persist();
      return send(res, 200, { id: workspace.id, name: workspace.name, role: 'admin' });
    }
    const activeWorkspace = workspaceContext(req, sessionContext);
    if (!activeWorkspace) return fail(res, 400, 'Select a workspace you belong to before continuing.');
    if (entity === 'integrations' && id === 'status' && req.method === 'GET') {
      const integrationSettings = store.settings[activeWorkspace.id]?.integrations || {};
      let nmap = { status: 'unconfigured', version: '' };
      if (integrationSettings.nmapPath) {
        try { nmap = { status: 'connected', version: await probeNmap(integrationSettings.nmapPath) }; }
        catch { nmap = { status: 'error', version: 'Nmap executable could not be started.' }; }
      }
      let zap = { status: 'unconfigured', version: '' };
      if (integrationSettings.owaspZapEndpoint) {
        try {
          const result = await zapApi(validatedZapEndpoint(integrationSettings.owaspZapEndpoint), integrationSettings.owaspZapApiKey || '', 'core', 'view', 'version');
          zap = { status: 'connected', version: String(result.version || 'ZAP connected') };
        } catch { zap = { status: 'error', version: 'ZAP API could not be reached or authenticated.' }; }
      }
      return send(res, 200, { nmap, zap });
    }
    if (req.method !== 'GET') requireWrite(activeWorkspace);
    if (entity === 'targets' && req.method === 'GET') return send(res, 200, inWorkspace('targets', activeWorkspace.id));
    if (entity === 'targets' && !id && req.method === 'POST') {
      const data = await bodyJson(req); if (!data.isAuthorized) return fail(res, 400, 'Explicit authorization is required.');
      const domain = cleanDomain(data.domain);
      if (inWorkspace('targets', activeWorkspace.id).some((t) => t.domain === domain)) return fail(res, 409, 'Target already registered.');
      const token = `dexxscan-verify=${crypto.randomBytes(24).toString('hex')}`;
      const verificationMethod = data.verificationMethod === 'http_file' ? 'http_file' : 'dns_txt';
      const target = { id: `tgt-${crypto.randomUUID()}`, workspaceId: activeWorkspace.id, domain, url: `https://${domain}`, description: data.description || 'Authorized assessment target', verificationStatus: unverifiedTargetAllowlist.has(domain) ? 'verified' : 'pending', verificationMethod, verificationToken: token, verificationRecordName: `_dexxscan-challenge.${domain}`, lastScanDate: null, totalScans: 0, riskLevel: 'unassessed', createdAt: new Date().toISOString().slice(0, 10), tags: ['Custom-Target'], isAuthorized: true };
      store.targets.unshift(target); await persist(); return send(res, 201, target);
    }
    if (entity === 'targets' && id && req.method === 'PATCH') {
      const target = inWorkspace('targets', activeWorkspace.id).find((t) => t.id === id); if (!target) return fail(res, 404, 'Target not found.');
      const data = await bodyJson(req); target.description = String(data.description ?? target.description).slice(0, 500);
      await persist(); return send(res, 200, target);
    }
    if (entity === 'targets' && id && req.method === 'DELETE') { store.targets = store.targets.filter((t) => t.id !== id || t.workspaceId !== activeWorkspace.id); await persist(); return send(res, 200, {}); }
    if (entity === 'targets' && id && parts[4] === 'verify' && req.method === 'POST') {
      const target = inWorkspace('targets', activeWorkspace.id).find((t) => t.id === id); if (!target) return fail(res, 404, 'Target not found.');
      try {
        const verified = target.verificationMethod === 'http_file'
          ? await httpFileChallenge(target)
          : await dnsChallenge(target);
        target.verificationStatus = verified ? 'verified' : 'pending';
      } catch { target.verificationStatus = 'pending'; }
      if (target.verificationStatus !== 'verified') {
        await persist();
        const method = target.verificationMethod === 'http_file' ? 'HTTPS challenge file' : 'DNS TXT challenge';
        return fail(res, 422, `${method} was not found. Publish the exact verification token and retry.`);
      }
      target.isAuthorized = true; await persist(); return send(res, 200, target);
    }
    if (entity === 'scans' && req.method === 'GET') return send(res, 200, inWorkspace('scans', activeWorkspace.id));
    if (entity === 'scans' && req.method === 'POST') {
      const data = await bodyJson(req); const target = inWorkspace('targets', activeWorkspace.id).find((t) => t.id === data.targetId);
      if (!target) return fail(res, 404, 'Target not found.');
      if (!target.isAuthorized || target.verificationStatus !== 'verified') return fail(res, 403, 'Verified ownership and explicit authorization are required.');
      if (inWorkspace('scans', activeWorkspace.id).some((scan) => ['queued', 'running', 'processing'].includes(scan.status))) return fail(res, 429, 'An assessment is already running; wait for it to finish before starting another.');
      if (!Array.isArray(data.modules) || !data.modules.length || data.modules.some((m) => !modules[m])) return fail(res, 400, 'Choose one or more supported passive modules: HTTP headers, TLS, cookies, or DNS.');
      const now = new Date(); const scan = { id: `SCN-${now.getFullYear()}-${crypto.randomUUID().slice(0, 8)}`, workspaceId: activeWorkspace.id, targetId: target.id, targetDomain: target.domain, targetUrl: target.url, profile: data.profile || 'custom', modules: data.modules, startedAt: now.toISOString(), completedAt: null, duration: '0s', status: 'queued', securityScore: 0, findingsCount: { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: 0 }, progress: 0, isDemo: false, notes: data.notes || '', moduleStatuses: data.modules.map((m) => ({ id: m, name: modules[m][0], description: modules[m][1], status: 'pending', findingsCount: 0 })) };
      store.scans.unshift(scan); await persist(); setImmediate(() => runScan(scan.id)); return send(res, 202, scan);
    }
    if (entity === 'scans' && id && req.method === 'GET') { const scan = inWorkspace('scans', activeWorkspace.id).find((s) => s.id === id); return scan ? send(res, 200, scan) : fail(res, 404, 'Scan not found.'); }
    if (entity === 'findings' && req.method === 'GET') return send(res, 200, inWorkspace('findings', activeWorkspace.id));
    if (entity === 'findings' && id && req.method === 'PUT') { const finding = inWorkspace('findings', activeWorkspace.id).find((f) => f.id === id); if (!finding) return fail(res, 404, 'Finding not found.'); const data = await bodyJson(req); if (!['open','in_progress','fixed','accepted_risk'].includes(data.status)) return fail(res, 400, 'Invalid finding status.'); finding.status = data.status; await persist(); return send(res, 200, finding); }
    if (entity === 'reports' && id && req.method === 'GET') { const report = inWorkspace('reports', activeWorkspace.id).find((r) => r.id === id); return report ? send(res, 200, report) : fail(res, 404, 'Report not found.'); }
    if (entity === 'reports' && req.method === 'GET') return send(res, 200, inWorkspace('reports', activeWorkspace.id));
    if (entity === 'reports' && req.method === 'POST') {
      const { scanId } = await bodyJson(req);
      const scan = inWorkspace('scans', activeWorkspace.id).find((item) => item.id === scanId && item.status === 'completed');
      if (!scan) return fail(res, 409, 'Only completed scans can be reported.');
      const limitations = ['No forms are submitted and no vulnerability payloads or exploits are used.'];
      if (scan.modules.includes('network_exposure')) limitations.push('TCP reachability checks cover only ports 22, 80, 443, 8080, and 8443; Nmap uses connect checks only and no service/version scripts or banners are collected.');
      else limitations.push('Network port checks were not included.');
      if (scan.modules.includes('web_vulnerabilities')) limitations.push('The built-in web crawl fetches at most 10 same-origin HTTPS pages. When configured, ZAP uses a same-origin passive spider with maximum depth 3 and one child per page; active scanning and form processing are disabled.');
      else limitations.push('Web crawling was not included.');
      if (scan.warnings?.length) limitations.push(`Integration notes: ${scan.warnings.join(' ')}`);
      const report = {
        id: `REP-${crypto.randomUUID()}`, workspaceId: activeWorkspace.id, scanId, targetId: scan.targetId, targetDomain: scan.targetDomain,
        name: `Security Assessment Report: ${scan.targetDomain}`, generatedDate: new Date().toISOString(),
        securityScore: scan.securityScore, findingsSummary: scan.findingsCount, fileSize: 'Generated on demand',
        assessmentProfile: scan.profile,
        executiveSummary: `The assessment of ${scan.targetDomain} produced a security score of ${scan.securityScore}/100 and ${scan.findingsCount.total} findings.`,
        scopeDescription: `Assessment of ${scan.targetDomain}: ${scan.modules.join(', ')}.`,
        testingLimitations: limitations.join(' '),
      };
      store.reports.unshift(report); await persist(); return send(res, 201, report);
    }
    if (entity === 'reports' && id && req.method === 'DELETE') { store.reports = store.reports.filter((r) => r.id !== id || r.workspaceId !== activeWorkspace.id); await persist(); return send(res, 200, {}); }
    if (entity === 'settings' && req.method === 'GET') {
      const settings = store.settings[activeWorkspace.id] || null;
      if (settings && activeWorkspace.role !== 'admin') return send(res, 200, { ...settings, integrations: { ...settings.integrations, owaspZapApiKey: '' } });
      return send(res, 200, settings);
    }
    if (entity === 'settings' && req.method === 'PUT') {
      if (activeWorkspace.role !== 'admin') return fail(res, 403, 'Workspace administrator access is required to change settings.');
      const settings = await bodyJson(req);
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return fail(res, 400, 'Settings must be a JSON object.');
      settings.integrations ||= {};
      settings.integrations.nmapPath = String(settings.integrations.nmapPath || '').trim().slice(0, 1000);
      if (settings.integrations.nmapPath && !isNmapExecutablePath(settings.integrations.nmapPath))
        return fail(res, 400, 'Nmap path must point to an executable named nmap or nmap.exe.');
      settings.integrations.owaspZapEndpoint = validatedZapEndpoint(settings.integrations.owaspZapEndpoint) || '';
      settings.integrations.owaspZapApiKey = String(settings.integrations.owaspZapApiKey || '').slice(0, 500);
      const workspaceName = String(settings.general?.workspaceName || '').trim().slice(0, 100);
      if (workspaceName) activeWorkspace.workspace.name = workspaceName;
      store.settings[activeWorkspace.id] = settings;
      await persist();
      return send(res, 200, settings);
    }
    return fail(res, 404, 'Not found');
  } catch (error) {
    return fail(res, error.status || 500, error.status ? error.message : 'Internal server error');
  }
}

async function main() {
  await initializeDatabase();
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    let localFrontendOrigin = false;
    try {
      const parsedOrigin = new URL(origin || '');
      localFrontendOrigin = parsedOrigin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsedOrigin.hostname) && Number(parsedOrigin.port) > 0 && Number(parsedOrigin.port) <= 65535;
    } catch { /* Requests without a valid Origin do not need browser CORS headers. */ }
    const configuredOrigin = Boolean(origin && configuredOrigins.has(origin));
    if (origin && !localFrontendOrigin && !configuredOrigin) return fail(res, 403, 'This browser origin is not allowed by DEXXSCAN_ALLOWED_ORIGINS.');
    if (localFrontendOrigin || configuredOrigin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'Origin');
      if (req.method === 'OPTIONS') res.setHeader('access-control-max-age', '600');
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
