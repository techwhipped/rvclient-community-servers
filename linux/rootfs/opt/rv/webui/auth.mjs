// Box admin panel accounts: a username and password per person, roles, and an audit log.
//
// The first account is the box OWNER. Nobody gets a password in a log any more: the owner runs
//     rv owner-password            (Linux: podman/docker exec rvserver rv owner-password)
// on the box itself. It prints a one-time password for the user name "owner" - once: while it is
// unused (24 hours) or once an owner exists, the command refuses. The first login with it must choose
// the owner's own user name and password. Lost access? `rv reset-owner` (box access needed) removes
// the owner account and issues a new one-time password; the audit log keeps that it happened.
//
// Passwords are stored only as scrypt hashes, in /data/state/webui.json. The audit log is
// /data/state/webui-audit.log (one JSON line per action or login).
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, appendFileSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { AUTH_FILE, STATE_DIR, readJson, writeJson, ensureDirs } from '../lib.mjs';

export const AUDIT_FILE = join(STATE_DIR, 'webui-audit.log');
const SESSION_HOURS = 12;
const OTP_HOURS = 24;
const MIN_PASSWORD = 10;

// Every permission a role can have. "team" (members, roles) is the owner's alone.
// The ids are the rVclient admin panel's own (the box panel reuses its code and checks).
export const PERMISSIONS = [
    { id: 'servers.view', group: 'Servers', label: 'See the server', desc: 'Dashboard and Servers: modes, players, memory and the server kit version.' },
    { id: 'servers.logs', group: 'Servers', label: 'Read logs', desc: 'The supervisor, setup and game server logs.' },
    { id: 'servers.restart', group: 'Servers', label: 'Restart servers', desc: 'Start, stop or restart one mode, all modes, or the supervisor (players on it are dropped).' },
    { id: 'servers.mode', group: 'Servers', label: 'Switch modes and Zero Wait on / off', desc: 'Which modes run, and Zero Wait (a second server ready for the next match).' },
    { id: 'servers.settings', group: 'Servers', label: 'Change server settings', desc: 'A mode > Settings: bots, countdowns and the other per-mode settings. They apply after the current match of that server.' },
    { id: 'servers.update', group: 'Servers', label: 'Update / roll back server files', desc: 'Install the newest server kit now, or go back to the previous one.' },
    { id: 'servers.setup', group: 'Servers', label: 'Run the server setup', desc: 'Register the box with rVclient (only while it is not set up yet).' },
    { id: 'audit.view', group: 'Panel', label: 'See the audit log', desc: 'Who did what, and when - every action and every sign-in.' },
];
// Roles saved before the ids matched the rVclient panel's.
const OLD_PERM = { view: 'servers.view', logs: 'servers.logs', updates: 'servers.update', setup: 'servers.setup', audit: 'audit.view' };
const PERM_IDS = new Set(PERMISSIONS.map(p => p.id));
export const BUILTIN_ROLES = {
    owner: { name: 'Owner', perms: [...PERM_IDS, 'team'] },
    admin: { name: 'Admin', perms: [...PERM_IDS] },
    moderator: { name: 'Moderator', perms: ['servers.view', 'servers.logs', 'servers.restart'] },
};

// ---- storage -------------------------------------------------------------------------------
// { version: 2, users: { <lower name>: { name, salt, hash, role, mustChange, createdAt, createdBy, pwAt } },
//   roles: { <id>: { name, perms } }, otp: { salt, hash, issuedAt, expires } | null }
function load() {
    const a = readJson(AUTH_FILE, null);
    if (a && a.version === 2) return a;
    // MCha's single-password page (or nothing yet): that password no longer opens the panel.
    return { version: 2, users: {}, roles: {}, otp: null, upgradedFrom: a?.hash ? 'single-password' : '' };
}
const save = a => { ensureDirs(); writeJson(AUTH_FILE, a); };

function hash(password, salt = randomBytes(16).toString('hex')) {
    return { salt, hash: scryptSync(password, salt, 64).toString('hex') };
}
function matches(rec, password) {
    if (!rec?.hash || typeof password !== 'string') return false;
    const got = scryptSync(password, rec.salt, 64), want = Buffer.from(rec.hash, 'hex');
    return got.length === want.length && timingSafeEqual(got, want);
}
// Easy to type: no 0/O/1/l/I.
function randomPassword(len = 16) {
    const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    return [...randomBytes(len)].map(x => chars[x % chars.length]).join('');
}
const key = name => String(name || '').trim().toLowerCase();
const validName = n => /^[A-Za-z0-9._-]{3,32}$/.test(n);

export function roleInfo(a, role) {
    if (Object.hasOwn(BUILTIN_ROLES, role)) return BUILTIN_ROLES[role];
    const c = a.roles?.[role];
    return c ? { name: c.name, perms: (c.perms || []).map(p => OLD_PERM[p] || p).filter(p => PERM_IDS.has(p)) } : null;
}
export const hasOwner = (a = load()) => Object.values(a.users).some(u => u.role === 'owner');

// ---- audit -----------------------------------------------------------------------------------
export function audit(entry) {
    try { ensureDirs(); appendFileSync(AUDIT_FILE, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 }); } catch { /* full disk */ }
}
export function auditTail(max = 2000) {
    try {
        const st = statSync(AUDIT_FILE);
        // Keep the file small: past 5 MB, only the newest 2000 lines stay.
        if (st.size > 5 * 1024 * 1024) {
            const keep = readFileSync(AUDIT_FILE, 'utf8').trim().split('\n').slice(-2000).join('\n') + '\n';
            writeFileSync(AUDIT_FILE + '.tmp', keep, { mode: 0o600 }); renameSync(AUDIT_FILE + '.tmp', AUDIT_FILE);
        }
        return readFileSync(AUDIT_FILE, 'utf8').trim().split('\n').slice(-max).reverse()
            .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
}

// ---- one-time owner password (rv owner-password / rv reset-owner) -------------------------------
export function issueOwnerPassword(by = 'rv owner-password') {
    const a = load();
    if (hasOwner(a)) {
        const o = Object.values(a.users).find(u => u.role === 'owner');
        return { error: `This server already has an owner (${o.name}). Lost the login? Run: rv reset-owner` };
    }
    if (a.otp && Date.parse(a.otp.expires) > Date.now())
        return { error: `A one-time password was already issued at ${a.otp.issuedAt} (valid until ${a.otp.expires}). It can't be shown again. Lost it? Run: rv reset-owner` };
    const password = randomPassword();
    const now = new Date();
    a.otp = { ...hash(password), issuedAt: now.toISOString(), expires: new Date(now.getTime() + OTP_HOURS * 3600e3).toISOString() };
    save(a);
    audit({ user: '(box)', role: 'box', action: 'issue owner one-time password', detail: by });
    return { user: 'owner', password, expires: a.otp.expires };
}
export function resetOwner() {
    const a = load();
    const owners = Object.values(a.users).filter(u => u.role === 'owner').map(u => u.name);
    for (const [k, u] of Object.entries(a.users)) if (u.role === 'owner') delete a.users[k];
    a.otp = null;
    save(a);
    audit({ user: '(box)', role: 'box', action: 'reset owner', detail: owners.length ? `removed ${owners.join(', ')}` : 'no owner yet' });
    return issueOwnerPassword('rv reset-owner');
}

// ---- login + sessions -------------------------------------------------------------------------
const sessions = new Map();   // token -> { user (key), expires, created, ownerSetup }
const attempts = new Map();   // 'ip:<ip>' / 'user:<name>' -> [timestamps]
function limited(k) {
    const now = Date.now(), list = (attempts.get(k) || []).filter(t => now - t < 10 * 60 * 1000);
    attempts.set(k, list);
    return list.length >= 10;
}
const fail = k => attempts.set(k, [...(attempts.get(k) || []), Date.now()]);
export const rateLimited = (ip, name) => limited('ip:' + ip) || (!!name && limited('user:' + key(name)));

// -> { token, mustChange, ownerSetup } | { error }
export function login(name, password, ip) {
    const a = load(), k = key(name);
    if (rateLimited(ip, name)) return { error: 'Too many tries - wait 10 minutes.', status: 429 };
    const bad = why => { fail('ip:' + ip); fail('user:' + k); audit({ user: k || '?', action: 'login failed', detail: why, ip }); return { error: 'Wrong user name or password.' }; };
    // No owner yet: "owner" + the one-time password from rv owner-password.
    if (!hasOwner(a) && k === 'owner') {
        if (!a.otp || Date.parse(a.otp.expires) < Date.now()) return bad('no valid one-time password');
        if (!matches(a.otp, password)) return bad('wrong one-time password');
        const token = randomBytes(32).toString('hex');
        sessions.set(token, { user: 'owner', ownerSetup: true, expires: Date.now() + 3600e3, created: Date.now() });
        audit({ user: 'owner', role: 'owner', action: 'login with one-time password', ip });
        return { token, ownerSetup: true, mustChange: true };
    }
    const u = a.users[k];
    if (!u || !matches(u, password)) return bad(u ? 'wrong password' : 'unknown user');
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { user: k, expires: Date.now() + SESSION_HOURS * 3600e3, created: Date.now() });
    u.lastLogin = new Date().toISOString(); save(a);
    audit({ user: u.name, role: u.role, action: 'login', ip });
    return { token, mustChange: !!u.mustChange };
}
// The signed-in person for a session token: { key, name, role, perms, mustChange, ownerSetup } | null.
export function sessionUser(token) {
    const s = token && sessions.get(token);
    if (!s) return null;
    if (s.expires < Date.now()) { sessions.delete(token); return null; }
    const a = load();
    if (s.ownerSetup) {
        if (hasOwner(a) || !a.otp) { sessions.delete(token); return null; }   // used up / reset meanwhile
        return { key: 'owner', name: 'owner', role: 'owner', perms: [], mustChange: true, ownerSetup: true };
    }
    const u = a.users[s.user];
    // Removed, or the password was changed / reset after this login: signed out.
    if (!u || (u.pwAt && Date.parse(u.pwAt) > s.created + 1000)) { sessions.delete(token); return null; }
    s.expires = Math.max(s.expires, Date.now() + SESSION_HOURS * 3600e3 / 2);   // active people stay in
    return { key: s.user, name: u.name, role: u.role, perms: roleInfo(a, u.role)?.perms || [], roleName: roleInfo(a, u.role)?.name || u.role,
        mustChange: !!u.mustChange };
}
export const endSession = token => sessions.delete(token);
// The session that changed its own password stays signed in (the password-change check would end it).
export function renewSession(token) { const s = sessions.get(token); if (s) s.created = Date.now() + 1000; }
export function endSessionsOf(k, except = '') { for (const [t, s] of sessions) if (s.user === k && t !== except) sessions.delete(t); }

// The owner chooses their own user name and password (first login with the one-time password).
export function createOwner(token, name, password, ip) {
    const s = sessions.get(token);
    if (!s?.ownerSetup) return { error: 'Not allowed.' };
    if (!validName(name)) return { error: 'User name: 3-32 letters, digits, dot, dash or underscore.' };
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) return { error: `Use at least ${MIN_PASSWORD} characters.` };
    const a = load();
    if (hasOwner(a)) return { error: 'This server already has an owner.' };
    const now = new Date().toISOString();
    a.users[key(name)] = { name, ...hash(password), role: 'owner', mustChange: false, createdAt: now, createdBy: 'one-time password', pwAt: now };
    a.otp = null;   // used up
    save(a);
    sessions.delete(token);
    audit({ user: name, role: 'owner', action: 'owner account created', ip });
    return login(name, password, ip);
}
export function changePassword(k, current, next, ip) {
    const a = load(), u = a.users[k];
    if (!u || !matches(u, current)) return { error: 'The current password is wrong.' };
    if (typeof next !== 'string' || next.length < MIN_PASSWORD) return { error: `Use at least ${MIN_PASSWORD} characters.` };
    if (next === current) return { error: 'Choose a password different from the current one.' };
    Object.assign(u, hash(next), { mustChange: false, pwAt: new Date().toISOString() });
    save(a);
    audit({ user: u.name, action: 'changed own password', ip });
    return { ok: true };
}

// ---- team (owner) -------------------------------------------------------------------------------
export function teamView() {
    const a = load();
    const count = id => Object.values(a.users).filter(u => u.role === id).length;
    return {
        permissions: PERMISSIONS,
        members: Object.values(a.users).map(u => ({ name: u.name, role: u.role, roleName: roleInfo(a, u.role)?.name || u.role,
            mustChange: !!u.mustChange, createdAt: u.createdAt, createdBy: u.createdBy || '', lastLogin: u.lastLogin || '' })).sort((x, y) => x.name.localeCompare(y.name)),
        roles: [...Object.entries(BUILTIN_ROLES).map(([id, r]) => ({ id, name: r.name, perms: r.perms.filter(p => p !== 'team'), builtin: true, members: count(id) })),
            ...Object.entries(a.roles).map(([id, r]) => ({ id, name: r.name, perms: roleInfo(a, id).perms, builtin: false, members: count(id) }))],
    };
}
// A new member, or a password reset: they get a starting password and must change it at first login.
export function addMember(by, name, role, ip) {
    const a = load();
    if (!validName(name)) return { error: 'User name: 3-32 letters, digits, dot, dash or underscore.' };
    if (key(name) === 'owner' && !hasOwner(a)) return { error: '"owner" is reserved.' };
    if (a.users[key(name)]) return { error: 'That user name is taken.' };
    if (role === 'owner' || !roleInfo(a, role)) return { error: 'Pick a role (there is only one owner).' };
    const password = randomPassword(14), now = new Date().toISOString();
    a.users[key(name)] = { name, ...hash(password), role, mustChange: true, createdAt: now, createdBy: by, pwAt: now };
    save(a);
    audit({ user: by, role: (load().users[key(by)] || {}).role || 'owner', action: 'add member', target: name, detail: roleInfo(a, role).name, ip });
    return { name, password };
}
export function resetMember(by, name, ip) {
    const a = load(), u = a.users[key(name)];
    if (!u) return { error: 'Unknown member.' };
    if (u.role === 'owner') return { error: 'The owner changes their own password (My account), or uses rv reset-owner on the box.' };
    const password = randomPassword(14);
    Object.assign(u, hash(password), { mustChange: true, pwAt: new Date().toISOString() });
    save(a);
    endSessionsOf(key(name));
    audit({ user: by, role: (load().users[key(by)] || {}).role || 'owner', action: 'reset member password', target: u.name, ip });
    return { name: u.name, password };
}
export function setMemberRole(by, name, role, ip) {
    const a = load(), u = a.users[key(name)];
    if (!u) return { error: 'Unknown member.' };
    if (u.role === 'owner' || role === 'owner') return { error: 'There is only one owner.' };
    if (!roleInfo(a, role)) return { error: 'Unknown role.' };
    u.role = role;
    save(a);
    audit({ user: by, role: (load().users[key(by)] || {}).role || 'owner', action: 'change role', target: u.name, detail: roleInfo(a, role).name, ip });
    return { ok: true };
}
export function removeMember(by, name, ip) {
    const a = load(), u = a.users[key(name)];
    if (!u) return { error: 'Unknown member.' };
    if (u.role === 'owner') return { error: 'The owner can\'t be removed here (rv reset-owner on the box).' };
    delete a.users[key(name)];
    save(a);
    endSessionsOf(key(name));
    audit({ user: by, role: (load().users[key(by)] || {}).role || 'owner', action: 'remove member', target: u.name, ip });
    return { ok: true };
}
export function saveRole(by, { id, name, perms }, ip) {
    const a = load();
    name = String(name || '').trim().slice(0, 40);
    if (!name) return { error: 'Give the role a name.' };
    if (Object.hasOwn(BUILTIN_ROLES, id)) return { error: 'Built-in roles can\'t be changed - make a custom role.' };
    const clash = [...Object.values(BUILTIN_ROLES), ...Object.entries(a.roles).filter(([k]) => k !== id).map(([, r]) => r)]
        .some(r => r.name.toLowerCase() === name.toLowerCase());
    if (clash) return { error: 'A role with that name already exists.' };
    if (id && !a.roles[id]) return { error: 'Unknown role.' };
    const isNew = !id;
    if (isNew) id = 'r-' + randomBytes(4).toString('hex');
    a.roles[id] = { name, perms: [...new Set((perms || []).map(String))].filter(p => PERM_IDS.has(p)) };
    save(a);
    audit({ user: by, role: (load().users[key(by)] || {}).role || 'owner', action: isNew ? 'create role' : 'edit role', target: name, detail: a.roles[id].perms.join(', ') || 'no permissions', ip });
    return { id };
}
export function deleteRole(by, id, ip) {
    const a = load();
    if (!a.roles[id]) return { error: Object.hasOwn(BUILTIN_ROLES, id) ? 'Built-in roles can\'t be deleted.' : 'Unknown role.' };
    const using = Object.values(a.users).filter(u => u.role === id).map(u => u.name);
    if (using.length) return { error: `Still assigned to ${using.join(', ')} - give them another role first.` };
    const name = a.roles[id].name;
    delete a.roles[id];
    save(a);
    audit({ user: by, role: (load().users[key(by)] || {}).role || 'owner', action: 'delete role', target: name, ip });
    return { ok: true };
}
// RV Modes for Linux (the desktop app on this machine) signs in with a key file in the server's data folder:
// only the box owner can read it (state/desktop.key, mode 600). It works only from this machine (server.mjs).
export const LOCAL_KEY_FILE = join(STATE_DIR, 'desktop.key');
export function ensureLocalKey() {
    ensureDirs();
    if (!existsSync(LOCAL_KEY_FILE)) writeFileSync(LOCAL_KEY_FILE, randomBytes(32).toString('hex'), { mode: 0o600 });
}
export function localKeyMatches(k) {
    try {
        const want = Buffer.from(readFileSync(LOCAL_KEY_FILE, 'utf8').trim()), got = Buffer.from(String(k || '').trim());
        return want.length === 64 && got.length === want.length && timingSafeEqual(got, want);
    } catch { return false; }
}
export const upgradedFromSinglePassword = () => load().upgradedFrom === 'single-password' && !hasOwner();
export const authFileExists = () => existsSync(AUTH_FILE);
