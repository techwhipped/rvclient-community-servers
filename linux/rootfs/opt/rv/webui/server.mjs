// Box admin panel: the browser counterpart of the Windows "rV Modes (server)" app, in the rVclient admin
// panel's design. All server operations come from ../ops.mjs, shared with the terminal tool (rv).
//
// Safe by default: plain HTTP on 127.0.0.1 only (this machine) - reach it through a Cloudflare Tunnel
// (README: "Securing the admin panel") or an SSH tunnel (ssh -L 8080:localhost:8080 you@server).
// RV_WEBUI_PUBLIC=1 also serves it to the network, over HTTPS only (port 8443, self-signed certificate
// made on first start; the log shows its fingerprint).
import http from 'node:http';
import https from 'node:https';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODES, readState, isConfigured, STATE_DIR } from '../lib.mjs';
import { REGIONS, detectPublicIp, measureRegions } from '../setup.mjs';
import * as ops from '../ops.mjs';
import * as auth from './auth.mjs';

const PAGE = fileURLToPath(new URL('./index.html', import.meta.url));   // a real path on Linux and Windows
const COOKIE = 'rvsess';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function cookies(req) {
    const out = {};
    for (const part of (req.headers.cookie || '').split(';')) {
        const k = part.indexOf('=');
        if (k > 0) out[part.slice(0, k).trim()] = decodeURIComponent(part.slice(k + 1).trim());
    }
    return out;
}
function readBody(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', d => { data += d; if (data.length > 64 * 1024) { reject(new Error('body too large')); req.destroy(); } });
        req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('invalid JSON')); } });
    });
}
// Behind a Cloudflare Tunnel (or another proxy on this machine): the visitor's address and https come
// in headers - trusted only from this machine, so nobody else can fake them.
function clientOf(req, tls) {
    const peer = req.socket.remoteAddress || '';
    const local = LOOPBACK.has(peer);
    const ip = (local && (req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())) || peer;
    const secure = tls || (local && (/https/i.test(String(req.headers['cf-visitor'] || '')) || req.headers['x-forwarded-proto'] === 'https'));
    return { ip: String(ip).replace(/^::ffff:/, ''), secure, viaProxy: local && !!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) };
}

// Which permission each route needs (the backend checks every request; the page only hides buttons).
function permFor(method, path) {
    if (method === 'GET' && ['/api/status', '/api/node', '/api/setup'].includes(path)) return 'servers.view';
    if (method === 'GET' && /^\/api\/settings\//.test(path)) return 'servers.view';
    if (path === '/api/setup/detect' || (method === 'POST' && path === '/api/setup')) return 'servers.setup';
    if (path === '/api/logs') return 'servers.logs';
    if (path === '/api/audit') return 'audit.view';
    if (/^\/api\/instances\/[^/]+\/(start|stop|restart)$/.test(path) || path === '/api/restart-all' || /^\/api\/supervisor\//.test(path)) return 'servers.restart';
    if (path === '/api/modes' || path === '/api/pairs' || path === '/api/zerowait') return 'servers.mode';
    if (method === 'GET' && path === '/api/ports') return 'servers.view';
    if (method === 'GET' && (path === '/api/custom' || path === '/api/flex')) return 'servers.view';
    if (method === 'POST' && (path === '/api/custom' || path === '/api/flex')) return 'servers.settings';
    if (method === 'POST' && path === '/api/custom/end') return 'servers.restart';
    if (path === '/api/leave') return 'team';
    if (method === 'GET' && path === '/api/protection') return 'servers.view';
    if (method === 'POST' && path === '/api/protection') return 'team';   // owner only: where every player connects   // owner only: removes this box from the server list
    if (method === 'POST' && path === '/api/ports') return 'servers.settings';
    if (method === 'POST' && /^\/api\/settings\//.test(path)) return 'servers.settings';
    if (path === '/api/node/update' || path === '/api/node/rollback') return 'servers.update';
    if (/^\/api\/team/.test(path)) return 'team';
    return null;
}
const LABEL = Object.fromEntries(auth.PERMISSIONS.map(p => [p.id, p.label]));

// A self-signed certificate for RV_WEBUI_PUBLIC=1 (made once, kept in the data folder).
function certificate(log) {
    const keyFile = join(STATE_DIR, 'webui-key.pem'), certFile = join(STATE_DIR, 'webui-cert.pem');
    if (!existsSync(keyFile) || !existsSync(certFile)) {
        const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '3650',
            '-subj', '/CN=rvserver-admin', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
        if (r.status !== 0) throw new Error('could not make a certificate (openssl)');
    }
    const cert = readFileSync(certFile), key = readFileSync(keyFile);
    log(`[rv] admin panel certificate fingerprint (check it in your browser): ${new X509Certificate(cert).fingerprint256}`);
    return { cert, key };
}

export function startWebUi({ manager, actions, setupJob, startSetup, port = 8080, host, log = console.log }) {
    const handler = tls => async (req, res) => {
        const url = new URL(req.url, 'http://x');
        const { ip, secure } = clientOf(req, tls);
        const cookieAttrs = `HttpOnly; SameSite=Strict; Path=/${secure ? '; Secure' : ''}`;
        const send = (code, obj, extra = {}) => {
            res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra });
            res.end(JSON.stringify(obj));
        };
        const fail = (code, msg, more = {}) => send(code, { success: false, error: msg, ...more });
        try {
            if (url.pathname === '/healthz') return send(200, { ok: true });
            if (url.pathname === '/' && req.method === 'GET') {
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
                    'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
                    'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
                    ...(secure ? { 'strict-transport-security': 'max-age=31536000' } : {}) });
                return res.end(readFileSync(PAGE));
            }
            if (!url.pathname.startsWith('/api/')) return fail(404, 'not found');
            // State-changing calls must come from our page: JSON body plus a custom header
            // (a cross-site form cannot send either).
            if (req.method !== 'GET' && req.headers['x-rv-ui'] !== '1') return fail(403, 'missing UI header');

            if (url.pathname === '/api/login' && req.method === 'POST') {
                const { username, password } = await readBody(req);
                const r = auth.login(username, password, ip);
                if (r.error) return fail(r.status || 401, r.error);
                return send(200, { success: true, mustChange: !!r.mustChange, ownerSetup: !!r.ownerSetup },
                    { 'set-cookie': `${COOKIE}=${r.token}; ${cookieAttrs}; Max-Age=43200` });
            }
            const token = cookies(req)[COOKIE];
            let me = auth.sessionUser(token);
            // RV Modes for Linux on this machine: the desktop key, from this machine only and never through a
            // tunnel or proxy (those add the visitor's address) - owner rights, named in the audit log.
            const localKey = req.headers['x-rv-local-key'];
            if (!me && localKey && LOOPBACK.has(req.socket.remoteAddress || '') && !req.headers['cf-connecting-ip'] &&
                !req.headers['x-forwarded-for'] && auth.localKeyMatches(localKey))
                me = { key: '(desktop)', name: 'RV Modes (desktop)', role: 'owner', roleName: 'Owner', perms: [], mustChange: false };
            if (!me) return fail(401, 'Please log in.', { upgraded: auth.upgradedFromSinglePassword() });
            const by = me.name;
            if (url.pathname === '/api/logout' && req.method === 'POST') {
                auth.endSession(token);
                auth.audit({ user: by, role: me.role, action: 'logout', ip });
                return send(200, { success: true }, { 'set-cookie': `${COOKIE}=; ${cookieAttrs}; Max-Age=0` });
            }
            if (url.pathname === '/api/owner-setup' && req.method === 'POST') {
                const { username, password } = await readBody(req);
                const r = auth.createOwner(token, String(username || '').trim(), password, ip);
                if (r.error) return fail(400, r.error);
                return send(200, { success: true }, { 'set-cookie': `${COOKIE}=${r.token}; ${cookieAttrs}; Max-Age=43200` });
            }
            if (url.pathname === '/api/password' && req.method === 'POST') {
                const { current, next } = await readBody(req);
                const r = auth.changePassword(me.key, current, next, ip);
                if (r.error) return fail(400, r.error);
                auth.renewSession(token);              // this sign-in stays,
                auth.endSessionsOf(me.key, token);   // every other sign-in of this person ends
                return send(200, { success: true });
            }
            if (url.pathname === '/api/me') return send(200, { success: true, me: { name: me.name, role: me.role, roleName: me.roleName || me.role,
                perms: me.perms, mustChange: me.mustChange, ownerSetup: !!me.ownerSetup }, permissions: auth.PERMISSIONS, secure,
                local: LOOPBACK.has(req.socket.remoteAddress || '') });
            // Until the one-time / starting password is replaced, nothing else is allowed.
            if (me.ownerSetup) return fail(403, 'Choose your own user name and password first.', { ownerSetup: true });
            if (me.mustChange) return fail(403, 'Choose a new password first.', { mustChange: true });

            const need = permFor(req.method, url.pathname);
            if (need && !me.perms.includes(need) && me.role !== 'owner')
                return fail(403, need === 'team' ? 'Only the owner can do that.' : `Your role doesn't allow: ${LABEL[need] || need}`, { missing: need });
            const did = (action, target = '', detail = '') => auth.audit({ user: by, role: me.role, action, target, detail, ip });

            const route = `${req.method} ${url.pathname}`;
            if (route === 'GET /api/status') {
                const configured = isConfigured();
                let instances = [], supError = '';
                if (configured) { try { instances = await ops.instances(); } catch (e) { supError = e.message; } }
                const n = ops.nodeInfo();
                return send(200, {
                    success: true, configured, supervisor: manager.state(), supError, instances, system: ops.system(), pairs: ops.pairsInfo(),
                    setup: { running: setupJob.running, error: setupJob.error, done: setupJob.done },
                    node: { ...n, regionName: REGIONS[n.region] || '' },
                });
            }
            if (route === 'GET /api/node') return send(200, await ops.node());
            if (route === 'POST /api/node/update') { did('update server kit'); return send(200, await ops.update()); }
            if (route === 'POST /api/node/rollback') { did('roll back server kit'); return send(200, await ops.rollback()); }
            const im = url.pathname.match(/^\/api\/instances\/([A-Za-z0-9_-]+)\/(start|stop|restart)$/);
            if (im && req.method === 'POST') { did(im[2] + ' server', im[1]); return send(200, await ops.instanceAction(im[1], im[2])); }
            if (route === 'POST /api/restart-all') { did('restart all modes'); return send(200, { success: true, restarted: await ops.restartAll() }); }
            if (route === 'POST /api/pairs') {
                const { mode, on } = await readBody(req);
                did(`Zero Wait ${on === true ? 'on' : 'off'}`, String(mode));
                return send(200, { success: true, message: ops.setPair(mode, on === true) });
            }
            // Custom matches and "team modes share one server" (12-03): the server kit's supervisor does the work, exactly
            // as for Windows RV Modes' Custom matches window and its flex switch - this passes them through.
            if (route === 'GET /api/custom') return send(200, await ops.admin('/custom'));
            if (route === 'POST /api/custom') {
                const b = await readBody(req);
                const body = { count: b.count === 'auto' ? null : Number(b.count), hidden: b.hidden === true,
                    allow: Array.isArray(b.allow) ? b.allow.map(String) : [] };
                const r = await ops.admin('/custom', 'POST', body);
                did('custom matches', '', `${body.count === null ? 'backend default' : body.count} server(s)${body.hidden ? ', hidden, ' + body.allow.length + ' allowed' : ''}`);
                return send(200, { success: true, message: `Custom matches saved - ${r.count} server(s)${r.hidden ? ', hidden from the public list' : ''}.` });
            }
            if (route === 'POST /api/custom/end') {
                const { instance } = await readBody(req);
                const r = await ops.admin('/custom/end', 'POST', { instance: String(instance || '') });
                did('end custom match', String(instance || ''));
                return send(200, { success: true, message: r.ended?.length ? `Ended the custom match on ${r.ended.join(', ')}` : 'No custom match was running there.' });
            }
            if (route === 'GET /api/flex') return send(200, await ops.admin('/flex'));
            if (route === 'POST /api/flex') {
                const { on } = await readBody(req);
                const r = await ops.setFlex(on === true);
                did('team modes share one server', on ? 'on' : 'off');
                return send(200, { success: true, message: r.message || `Team modes share one server: ${on ? 'on' : 'off'}` });
            }
            // DDoS protection (12-03): the box's own X4B / GRE tunnel - status, switch on, switch off.
            if (route === 'GET /api/protection') return send(200, { success: true, ...(await ops.protection()), addresses: await ops.addresses() });
            if (route === 'POST /api/protection') {
                const b = await readBody(req);
                if (b.mode === 'direct') {
                    const r = await ops.clearProtection({ now: b.now === true });
                    did('DDoS protection off', '', b.now ? 'now' : 'when empty');
                    return send(200, { success: true, message: r.message });
                }
                const r = await ops.setProtection({ ip: b.ip, listen: b.listen || '', ports: b.ports || '', provider: String(b.provider || 'X4B').slice(0, 32),
                    now: b.now === true, lock: b.lock !== false });
                did('DDoS protection on', String(b.ip || ''), `${b.provider || 'X4B'}${b.now ? ', now' : ''}`);
                return send(200, { success: true, message: r.message });
            }
            if (route === 'POST /api/leave') {
                // rv leave on the page (12-03): remove this box from the rVclient server list and stop its game servers.
                const message = await ops.leave();
                did('left the server list', readState().leftNode || '');
                return send(200, { success: true, message });
            }
            if (route === 'GET /api/ports') return send(200, await ops.portsInfo());   // async on Windows (asks the supervisor)
            if (route === 'POST /api/ports') {
                // Servers per mode and their ports (12-03). Saved, then applied now (restarts every server) or at the next start.
                const b = await readBody(req);
                const r = await ops.savePorts({ counts: b.counts, ports: b.ports, sparePorts: b.sparePorts });
                const ch = r.choice || {};   // Windows: no saved choice - the kit moves each server itself (r.message)
                did('ports and servers', '', r.choice ? `${ch.counts || '-'} | ${ch.ports || '-'}${ch.sparePorts ? ' | spares ' + ch.sparePorts : ''}${b.applyNow ? ' (applied now)' : ''}`
                    : JSON.stringify({ counts: b.counts, ports: b.ports, sparePorts: b.sparePorts }).slice(0, 300));
                if (b.applyNow && actions?.applyPorts) actions.applyPorts().catch(e => log(`[rv] applying ports failed: ${e.message}`));
                return send(200, { success: true, servers: r.servers, message: r.message || (b.applyNow ? 'Saved - every server restarts on its new port now.'
                    : 'Saved - the servers use these ports when the box next starts (or save again with "Apply now").') });
            }
            if (route === 'POST /api/zerowait') {
                const { method } = await readBody(req);
                return send(200, { success: true, message: ops.setZeroWaitMethod(method) });
            }
            if (route === 'POST /api/modes') {
                const { mode, on } = await readBody(req);
                did(`mode ${on === true ? 'on' : 'off'}`, String(mode));
                return send(200, { success: true, message: ops.setMode(mode, on === true) });
            }
            const sm = url.pathname.match(/^\/api\/settings\/([a-z]+)$/);
            if (sm && req.method === 'GET') return send(200, { success: true, ...ops.getSettings(sm[1]) });
            if (sm && req.method === 'POST') {
                const { values = {}, restart = false, restartIfEmpty = false } = await readBody(req);
                did('change settings', sm[1], Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' ').slice(0, 300) + (restart ? ' (restarted)' : restartIfEmpty ? ' (restart if empty)' : ''));
                return send(200, { success: true, message: await ops.saveSettings(sm[1], values, { restart: restart === true, restartIfEmpty: restartIfEmpty === true }) });
            }
            const pm = url.pathname.match(/^\/api\/supervisor\/(start|stop|restart)$/);
            if (pm && req.method === 'POST') {
                if (!isConfigured()) return fail(400, 'Finish the setup first.');
                did(`${pm[1]} all servers (supervisor)`);
                const sup = actions || manager;
                sup[pm[1]]().catch(e => log(`[rv] supervisor ${pm[1]} failed: ${e.message}`));
                return send(200, { success: true });
            }
            if (route === 'GET /api/logs') {
                const lines = Math.min(2000, Number(url.searchParams.get('lines') || 200));
                return send(200, { success: true, text: ops.tail(ops.logFile(url.searchParams.get('which') || 'supervisor'), lines) });
            }
            if (route === 'GET /api/audit') return send(200, { success: true, entries: auth.auditTail(2000) });
            // ---- team (owner) ----
            if (route === 'GET /api/team') return send(200, { success: true, ...auth.teamView() });
            if (req.method === 'POST' && url.pathname.startsWith('/api/team/')) {
                const b = await readBody(req);
                const op = url.pathname.slice('/api/team/'.length);
                const r = op === 'add' ? auth.addMember(by, String(b.name || '').trim(), String(b.role || ''), ip)
                    : op === 'reset' ? auth.resetMember(by, b.name, ip)
                    : op === 'role' ? auth.setMemberRole(by, b.name, String(b.role || ''), ip)
                    : op === 'remove' ? auth.removeMember(by, b.name, ip)
                    : op === 'role-save' ? auth.saveRole(by, { id: String(b.id || ''), name: b.name, perms: b.perms }, ip)
                    : op === 'role-delete' ? auth.deleteRole(by, String(b.id || ''), ip)
                    : { error: 'not found' };
                if (r.error) return fail(400, r.error);
                return send(200, { success: true, ...r, ...auth.teamView() });
            }
            if (route === 'GET /api/setup') {
                const s = readState();
                return send(200, { success: true, configured: isConfigured(), running: setupJob.running, error: setupJob.error,
                    done: setupJob.done, log: setupJob.log.slice(-400), state: { nodeId: s.nodeId, edition: s.edition, name: s.name } });
            }
            if (route === 'GET /api/setup/detect') {
                const [publicIp, pings] = await Promise.all([detectPublicIp(), measureRegions()]);
                // About 2.9 GB for the first mode while it loads, 2.5 GB for each further one (1.8 GB with memory
                // sharing, RV_KSM=on); about 0.9 GB kept for everything else.
                const memMb = ops.system().memTotalMb || 0, usable = memMb - 900;
                const ksm = /^(1|on|yes|true)$/i.test(process.env.RV_KSM || '');
                const first = 2900, each = ksm ? 1800 : 2500;
                const fit = Math.max(1, Math.min(5, 1 + Math.floor((usable - first) / each)));
                return send(200, { success: true, publicIp, pings, regions: REGIONS, modes: MODES, memMb, ksm, fit });
            }
            if (route === 'POST /api/setup') {
                if (setupJob.running) return fail(409, 'Setup is already running.');
                if (isConfigured()) return fail(409, 'This server is already set up.');
                const b = await readBody(req);
                const modes = Array.isArray(b.modes) ? b.modes.filter(m => MODES.some(x => x.key === m)) : [];
                did('start setup', String(b.edition || ''), modes.join(','));
                startSetup({ edition: b.edition, setupCode: String(b.setupCode || '').trim(), contact: String(b.contact || '').trim(),
                    name: String(b.name || '').trim().slice(0, 60), modes, publicIp: String(b.publicIp || '').trim(),
                    publicIps: String(b.publicIps || '').trim(), region: String(b.region || '').trim(),
                    nodeId: String(b.nodeId || '').trim(), nodeKey: String(b.nodeKey || '').trim() });
                return send(200, { success: true });
            }
            return fail(404, 'not found');
        } catch (e) {
            return fail(500, e.message);
        }
    };

    auth.ensureLocalKey();
    const bind = host || process.env.RV_WEBUI_BIND || '127.0.0.1';
    const servers = [http.createServer(handler(false))];
    servers[0].listen(port, bind, () => log(`[rv] admin panel on http://${bind}:${port}${bind === '127.0.0.1' ? ' (this machine only - see README: Securing the admin panel)' : ''}`));
    if (/^(1|on|yes|true)$/i.test(process.env.RV_WEBUI_PUBLIC || '')) {
        try {
            const httpsPort = Number(process.env.RV_WEBUI_HTTPS_PORT || 8443);
            const s = https.createServer(certificate(log), handler(true));
            s.listen(httpsPort, '0.0.0.0', () => log(`[rv] admin panel on https://0.0.0.0:${httpsPort} (RV_WEBUI_PUBLIC=1, self-signed certificate)`));
            servers.push(s);
        } catch (e) { log(`[rv] admin panel HTTPS not started: ${e.message}`); }
    }
    return servers[0];
}
