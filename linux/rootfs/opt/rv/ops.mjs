// Server operations shared by the web UI and the terminal tool (rv), so both always do the same.
//
// Everything goes through the places the Windows "rV Modes (server)" app uses: the supervisor's
// local admin API, modes.json (modes on/off) and Config.<mode>.ini (game settings).
import { pairStatus, restartActive, swapModes, setSwapMode } from './pairs.mjs';
import { isSpare, warmSpareModes, setWarmSpare, selectedSpareModes } from './warmspare.mjs';
import { requestedMethod, activePlan, setMethod } from './zerowait.mjs';
import { existsSync, statSync, openSync, readSync, closeSync, readFileSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import net from 'node:net';
import os from 'node:os';
import { DATA, INSTANCES, SUP_DIR, WIN64, LOGS, SETUP_LOG, STATE_DIR, MODES, SPARE_MODE_KEYS, readJson, writeJson, readState, updateState, isConfigured, kitVersion,
    readIni, setIniValues, gameProcesses, modePort, sparePort, sparePorts, spareOffset, serverIds, serverCount, serverTarget, serverPorts,
    parsePortOverride, resolvePorts, portEnv } from './lib.mjs';

export const CONTROL_SOCK = join(STATE_DIR, 'control.sock');

// Settings shown per mode: the server kit's own list (settingInfo below) plus these. Other keys found in
// these sections are listed too, with their raw name.
export const SETTING_INFO = {
    'Game Settings/SpawnBot': { label: 'Bots per match', type: 'int', min: 0, max: 60 },
    'Game Settings/WaitingCountdown': { label: 'Barge countdown (seconds)', type: 'int', min: 0, max: 600 },
    'Game Settings/EmptyMatchRestartSec': { label: 'Restart an empty match after (seconds)', type: 'int', min: 0, max: 3600 },
    'Game Settings/PlaygroundTeamSize': { label: 'Playground team size (0 = default)', type: 'int', min: 0, max: 4 },
    'Player Settings/StartingCoreValue': { label: 'Starting Core stat', type: 'int', min: 0, max: 100 },
    'Player Settings/StartingArmsValue': { label: 'Starting Arms stat', type: 'int', min: 0, max: 100 },
    'Player Settings/StartingLegsValue': { label: 'Starting Legs stat', type: 'int', min: 0, max: 100 },
    // The same switches the Windows rV Modes app offers. Server.dll reads them from [Game Settings];
    // a key that is not in the file yet uses the server's built-in default until it is set here.
    // BotNavigation is not here: kit 2026.10.14.1+ removed it and replaced it with SweatyBots, which
    // the kit's own list offers (master switch, fight, hunt range, dodge, climbing) - see below.
    'Game Settings/OutfitCheck': { label: 'Remove invisible players', type: 'bool' },
    'Game Settings/OutfitGraceSec': { label: 'Invisible player grace (seconds)', type: 'int', min: 0, max: 600 },
    'Game Settings/KickNoClothing': { label: 'Remove players with no clothing', type: 'bool' },
    'Game Settings/HeldItemFix': { label: 'Held item fix (clears items stuck in a player\'s hand)', type: 'bool',
        help: 'Finishes a stuck item swap and clears or drops an item left dangling in a hand. Off = only logged ([HELDITEM] ... would correct).' },
    'Game Settings/RewakeHeldProps': { label: 'Wake held props (old behavior)', type: 'bool',
        help: 'The old way of waking up props every second. Off since 2026-10-12: it is the suspected cause of a held shield\'s block restarting. Leave off.' },
    'Game Settings/PopcornGuard': { label: 'Popcorn heal guard', type: 'bool',
        help: 'Ends a popcorn grenade heal left on a character after the healing area is gone ("infinite health", an infinity sign). Server default on.' },
    'Game Settings/BlockWatch': { label: 'Shield block watch (log only)', type: 'bool',
        help: 'Logs [BLOCKWATCH] while a held shield\'s block keeps restarting (the "shield animation repeats, no stamina" report). No gameplay change.' },
    'Game Settings/LiveView': { label: 'Admin panel Live view', type: 'bool',
        help: 'Lets the admin panel show this server in Live view and send moderator commands. Private servers (RequireMatchmadeJoin=false) are always off.' },
    'Game Settings/CharacterViewDistance': { label: 'Character view distance (metres, 0 = off)', type: 'int', min: 0, max: 5000,
        help: 'Anti-wallhack: send another player\'s character only within this many metres. Leave at 0: turning it on has left characters invisible in live tests, until reopening their channel is fixed.' },
    // Server.dll reads these too, but the kit's list does not offer them (texts from the Server.dll source).
    'Game Settings/WaitForFriends': { label: 'Wait for friends on the barge podium', type: 'bool', brOnly: true,
        help: 'Holds the barge launch at 60 seconds while every real player stands on the placement podium. The healing number shows the missing votes (100 = everyone is voting). A ping returns a player to the pad. Off by default.' },
    'Game Settings/SpawnRescue': { label: 'Rescue a player spawned in the ocean', type: 'bool', brOnly: true,
        help: 'Moves a real player spawned at the world origin (no floor) back to the barge pad during the countdown. On by default.' },
    'Game Settings/RoundEndRestartSec': { label: 'End-of-match screen (seconds)', type: 'int', min: 0, max: 120, brOnly: true,
        help: 'How long a finished match stays on the end-of-match screen before the server restarts for the next one (server default 30). An empty server restarts at once.' },
    'Game Settings/StormRingPlayers': { label: 'Storm sized for (players)', type: 'int', min: 0, max: 60, brOnly: true,
        help: 'The storm is sized for this many players (server default 40, a full lobby). 0 = size it from the planned match (bots + players).' },
    'Game Settings/MaxMatchPlayers': { label: 'Most players in a match (players + bots)', type: 'int', min: 2, max: 60, brOnly: true,
        help: 'Retail lobbies were 40 (server default). Above that the game runs out of teams and puts strangers on one team.' },
    'Game Settings/ServerMaxFPS': { label: 'Server frame cap (frames per second)', type: 'int', min: 0, max: 240,
        help: 'Server default 30. 0 = uncapped: the server then runs flat out and repeats its replication work every frame.' },
    'Game Settings/ReplicationBudgetMs': { label: 'Replication time budget per frame (ms)', type: 'int', min: 0, max: 100,
        help: 'Server default 20. 0 = no budget.' },
    'Game Settings/AdaptiveReplication': { label: 'Adaptive replication', type: 'bool',
        help: 'Objects that do not change are sent less and less often, down to their minimum rate; characters keep full rate. Server default on.' },
    'Game Settings/CharacterRateByDistance': { label: 'Send far characters less often', type: 'bool',
        help: 'Characters within 80 m are sent every frame, 80-200 m every 2nd frame, beyond every 4th. Server default on.' },
    // The rest of SweatyBots (the kit's list offers the master switch, fight, hunt range, dodge and
    // climbing). One part of the bots can be turned off here without turning them all off.
    'Game Settings/SweatyBotsSafety': { label: 'Better bots: water guard and rescue', type: 'bool', brOnly: true,
        help: 'A bot is kept out of water deep enough to kill it, and taken out of it when it ends up there. Shallow water stays walkable.' },
    'Game Settings/SweatyBotsRescue': { label: 'Better bots: stuck and ring-out rescue', type: 'bool', brOnly: true,
        help: 'A bot stuck on the map, or left outside the ring, is walked back or moved. A bot is never moved while a real player is within 50 m.' },
    'Game Settings/SweatyBotsErrands': { label: 'Better bots: loot errands', type: 'bool', brOnly: true,
        help: 'A bot with nothing to do climbs to the rare boxes on a roof near it, or up after the one it is fighting.' },
    'Game Settings/SweatyBotsLaunchAim': { label: 'Better bots: the cannon aims at loot', type: 'bool', brOnly: true,
        help: 'Each bot is thrown at a loot place inside the ring instead of wherever the cannon would send it.' },
    'Game Settings/SweatyBotsBouncers': { label: 'Better bots: springboards', type: 'bool', brOnly: true,
        help: 'Bots use the springboards: up to high places, across the water, after a player who bounced, and to elbow drop.' },
    'Game Settings/SweatyBotsNavGeom': { label: 'Better bots: navigation on buildings', type: 'bool', brOnly: true,
        help: 'Gives the map\'s static meshes the NavCollision the cook left out, so buildings and roofs are walkable. Off only for testing: bots then stay on the ground.' },
    'Game Settings/SweatyBotsNavGeomInstanced': { label: 'Better bots: navigation on cliffs and rocks', type: 'bool', brOnly: true,
        help: 'Builds walk mesh on instanced mesh components (cliffs, rock rows) too. Off leaves them terrain-only.' },
    'Game Settings/SweatyBotsNavLinks': { label: 'Better bots: roof and tower links', type: 'bool', brOnly: true,
        help: 'Drops links off roofs and tower tops so bots do not walk off them. The links found are kept in SweatyBotsLinks.txt.' },
    'Game Settings/SweatyBotsNavNoWater': { label: 'Better bots: keep the walk mesh out of deep water', type: 'bool', brOnly: true,
        help: 'No walk mesh below the water line, so bots do not path into deep water.' },
    'Game Settings/SweatyBotsOwnInvoker': { label: 'Better bots: build mesh around a bot outside the ring', type: 'bool', brOnly: true,
        help: 'A bot outside the ring\'s disc builds walk mesh around itself. Off = only the ring disc is built.' },
    'Game Settings/SweatyBotsClimbStopPath': { label: 'Better bots: stop path following while climbing', type: 'bool', brOnly: true,
        help: 'Off is recommended: with buildings in the mesh it is not needed, and the stop left the move task with no move. On = the earlier behavior.' },
    'Game Settings/SweatyBotsNavJobs': { label: 'Better bots: navigation build jobs', type: 'int', min: 1, max: 64, brOnly: true,
        help: 'How many tiles the bots\' walk mesh builds at once. The engine\'s value is 2; a large value hitches a 2-core host.' },
    'Game Settings/SweatyBotsNavJobsBuild': { label: 'Better bots: first-ring build jobs', type: 'int', min: 1, max: 64, brOnly: true,
        help: 'The same while the first ring\'s mesh is built during the barge countdown (server default 4).' },
    'Game Settings/SweatyBotsProbe': { label: 'Better bots: evidence lines in the log', type: 'bool', brOnly: true,
        help: 'The bots report what they are doing every 30 s ([SWEATYBOTS] lines). Cheap; off is a quieter log.' },
};

// The server kit's list of per-server settings (RVSupervisor/server-settings.js: the one the rVclient admin
// panel and the Windows rV Modes app use), read again whenever a kit update changes it, so a setting a new
// kit adds shows up here with its label, range and help without an image update. Only its array of plain
// values is read.
let kitList = { mtime: -1, list: [] };
function kitSettings() {
    const f = join(SUP_DIR, 'server-settings.js');
    try {
        const mtime = statSync(f).mtimeMs;
        if (mtime !== kitList.mtime) {
            const t = readFileSync(f, 'utf8'), a = t.indexOf('SERVER_SETTINGS = ['), b = t.indexOf('\n];', a);
            const list = a < 0 || b < 0 ? [] : new Function(`return ${t.slice(a + 'SERVER_SETTINGS = '.length, b + 2)}`)();
            kitList = { mtime, list: Array.isArray(list) ? list : [] };
        }
    } catch { kitList = { mtime: -1, list: [] }; }
    return kitList.list;
}
export function settingInfo() {
    const out = {};
    for (const k of kitSettings()) {
        if (!k || !/^\w+$/.test(k.key || '')) continue;
        // The same fields the rVclient admin panel shows (native/server-settings.js, shipped in the kit): default,
        // choices (a drop-down saved as the picked index), the first kit that knows it, BR-only / Snowball.
        const base = { label: String(k.label || k.key), help: String(k.help || ''), brOnly: !!k.brOnly, snowball: !!k.snowball,
            minKit: k.minKit ? String(k.minKit) : '', def: k.def, catalog: true, order: Object.keys(out).length };
        out[`Game Settings/${k.key}`] = k.type === 'bool' ? { ...base, type: 'bool' }
            : k.type === 'choice' && Array.isArray(k.choices) ? { ...base, type: 'choice', choices: k.choices.map(String), letters: k.letters ? String(k.letters) : '', min: 0, max: k.choices.length - 1 }
            : { ...base, type: 'int', min: Number(k.min) || 0, max: Number.isFinite(Number(k.max)) ? Number(k.max) : 100000 };
    }
    for (const [key, info] of Object.entries(SETTING_INFO)) if (!(key in out)) out[key] = info;
    return out;
}

// Settings this image turns on for every mode. Written only where the key is not in the file yet, so
// a value an operator set (also false) is kept.
export const SETTING_DEFAULTS = {
    'Game Settings/SweatyBots': 'true',
    'Game Settings/HeldItemFix': 'true',
};

export function applySettingDefaults(log = () => {}) {
    for (const m of MODES) {
        const file = join(WIN64, `Config.${m.key}.ini`);
        if (!existsSync(file)) continue;
        const ini = readIni(file);
        const bySection = {};
        for (const [k, v] of Object.entries(SETTING_DEFAULTS)) {
            if (!(k in ini)) (bySection[k.split('/')[0]] ||= {})[k.split('/')[1]] = v;
        }
        for (const [sec, vals] of Object.entries(bySection)) {
            setIniValues(file, sec, vals);
            log(`[rv] ${m.key}: default settings added: ${Object.entries(vals).map(([k, v]) => `${k}=${v}`).join(', ')}`);
        }
    }
}
const BOOL_VALUES = { true: 'true', on: 'true', yes: 'true', 1: 'true', false: 'false', off: 'false', no: 'false', 0: 'false' };
const EDITABLE_SECTIONS = ['Game Settings', 'Player Settings'];
const LOCKED = new Set(['Game Settings/GameMode', 'Game Settings/RequireMatchmadeJoin']);   // written by setup

// ---- supervisor admin API (127.0.0.1, token from ds-instances.json) ----
export async function admin(path, method = 'GET', body = undefined) {
    const cfg = readJson(INSTANCES);
    if (!cfg) throw new Error('The server is not set up yet.');
    let r;
    try {
        r = await fetch(`http://127.0.0.1:${cfg.adminPort || 9988}${path}`, {
            method, headers: { 'x-admin-token': cfg.adminToken || '', ...(body ? { 'content-type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(path.startsWith('/node') ? 20000 : 8000),
        });
    } catch { throw new Error('The supervisor is not running.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error(j.error || `supervisor answered HTTP ${r.status}`);
    return j;
}

// ---- control socket of the main process (supervisor start/stop/restart and its state) ----
export function control(command, extra = {}) {
    return new Promise((resolve, reject) => {
        const s = net.connect(CONTROL_SOCK);
        let data = '';
        s.setTimeout(60000, () => { s.destroy(); reject(new Error('no answer from the main process')); });
        s.on('connect', () => s.end(JSON.stringify({ command, ...extra })));
        s.on('data', d => { data += d; });
        s.on('end', () => { try { const j = JSON.parse(data); j.success === false ? reject(new Error(j.error)) : resolve(j); } catch { reject(new Error('bad answer from the main process')); } });
        s.on('error', () => reject(new Error('The container\'s main process is not reachable (is the container running?).')));
    });
}

// "Team modes share one server" (12-03): the kit switches it, then restarts its supervisor once the box is empty - on
// Windows by itself; here the container's main process does that restart (control 'restart-when-empty').
export async function setFlex(on) {
    const r = await admin('/flex', 'POST', { on: on === true });
    let message = r.message || `team modes share one server: ${on ? 'on' : 'off'}`;
    if (/applies when the supervisor next starts/.test(message)) {
        const c = await control('restart-when-empty', { method: `flex server switched ${on ? 'on' : 'off'}` });
        message = `Team modes share one server: ${on ? 'on' : 'off'} - ${c.message}`;
    }
    return { ...r, message: message[0].toUpperCase() + message.slice(1) };
}

// ---- status ----
// The owner's choice of modes. (With server pairs the main supervisor reads modes.main.json, derived from it.)
function modesFile() { return join(SUP_DIR, 'modes.json'); }

export function stateLabel(i) {
    if (!i.running) return i.modeOff ? 'OFF' : i.relaunchPending ? 'RESTARTING' : i.want === 'stopped' ? 'STOPPED' : 'DOWN';
    if (i.closeAfterMatch) return 'CLOSING';
    return i.heartbeat ? (i.joinable === false ? 'UP (not joinable)' : 'UP') : 'BOOTING';
}

export async function instances() {
    const all = (await admin('/instances')).instances || [];
    const procs = gameProcesses();
    const modes = readJson(modesFile(), {});
    const inst = readJson(INSTANCES, null);
    // Warm spares (warmspare.mjs) are shown with their mode: i.spare = the spare's state.
    const list = all.filter(i => !isSpare(i.id));
    for (const s of all.filter(i => isSpare(i.id))) {
        const main = list.find(i => i.id === s.spareOf || `${i.id}-spare` === s.id);
        const p = procs.find(x => x.instance === s.id);
        if (main) main.spare = { id: s.id, port: Number.isInteger(s.port) ? s.port : sparePort(s.mode, inst), running: s.running, players: s.players ?? 0, state: stateLabel(s),
            uptimeSec: s.uptimeSec || 0, rssMb: p?.rssMb ?? null, swapMb: p?.swapMb ?? null, restarts: s.restarts, crashes: s.crashes };
    }
    for (const i of list) {
        const p = procs.find(x => x.instance === i.id);
        i.rssMb = p?.rssMb ?? null; i.swapMb = p?.swapMb ?? null;
        i.label = MODES.find(m => m.key === i.mode)?.label || i.mode;
        // Several servers of one mode: Solos, Solos 2, ... by their id (solo-02).
        const nth = Number(/-(\d+)$/.exec(i.id)?.[1]);
        if (nth > 1) i.label = `${i.label} ${nth}`;
        if (!Number.isInteger(i.port)) i.port = modePort(i.mode, inst);
        i.modeOn = modes[i.mode] !== false;
        i.state = stateLabel(i);
    }
    // Modes running as server pairs (RV_SWAP): the main supervisor does not run them itself; show the
    // active server of the pair instead.
    const pairs = pairStatus();
    if (pairs) for (const i of list) {
        if (!(readState().pairedModes || []).includes(i.mode)) continue;
        const p = pairs[i.mode], a = p?.activeDetails || {};
        Object.assign(i, { modeOff: false, modeOn: true, want: 'running', running: !!a.running, heartbeat: p?.activeState === 'up',
            joinable: p?.activeState === 'up', closeAfterMatch: false, relaunchPending: !a.running, players: a.players ?? 0,
            uptimeSec: a.uptimeSec || 0, rssMb: a.rssMb ?? null, swapMb: a.swapMb ?? null, restarts: p?.restarts ?? 0, crashes: 0,
            pair: p ? { active: p.active, waiting: p.waiting, waitingState: p.waitingState } : { active: '?', waiting: '?', waitingState: 'starting' } });
        i.state = stateLabel(i);
    }
    return list;
}

export function nodeInfo() {
    const s = readState();
    return { nodeId: s.nodeId || '', edition: s.edition || '', name: s.name || '', region: s.region || '',
        publicIp: s.publicIp || '', kitVersion: kitVersion() };
}

// The box's addresses (12-03): the one players join (registered), the kit's IPv6 setting, every address on the network
// adapters (public / private IPv4, public / local IPv6 - link-local fe80:: left out, nobody else can use it) and what the
// internet sees (cached 10 minutes, so status stays quick).
const privateV4 = a => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.)/.test(a);
const ADDR_CACHE = join(STATE_DIR, 'addresses.json');
async function seenFromInternet(fresh) {
    const cached = readJson(ADDR_CACHE, null);
    if (!fresh && cached && Date.now() - cached.at < 10 * 60000) return cached;
    const ask = async (url, family) => {
        try {
            const t = (await (await fetch(url, { signal: AbortSignal.timeout(4000) })).text()).trim();
            return net.isIP(t) === family ? t : '';
        } catch { return ''; }
    };
    const [v4, v6] = await Promise.all([ask('https://api.ipify.org', 4), ask('https://api6.ipify.org', 6)]);
    const r = { at: Date.now(), v4, v6 };
    try { writeJson(ADDR_CACHE, r); } catch { /* not set up yet */ }
    return r;
}
export async function addresses({ live = true, fresh = false } = {}) {
    const s = readState(), node = readJson(INSTANCES, {})?.node || {};
    // registered = where players are sent now (the kit's node address: the protected one while protection is on);
    // direct = the box's own public IPv4.
    const route = node.gameRoute?.mode === 'protected' ? node.gameRoute : null;
    const out = { registered: node.publicIp || s.publicIp || '', direct: route?.directIp || s.publicIp || node.publicIp || '',
        route, ipv6: node.publicIp6 || '', ipMode: node.ipMode || 'v4',
        public4: [], private4: [], public6: [], local6: [], seen: null };
    const seen = new Set();
    for (const [ifc, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) {
        if (a.internal || seen.has(a.address)) continue;
        seen.add(a.address);
        const v4 = a.family === 'IPv4' || a.family === 4;
        if (v4) (privateV4(a.address) ? out.private4 : out.public4).push({ ifc, address: a.address });
        else if (/^fe[89ab]/i.test(a.address)) continue;                       // link-local
        else (/^f[cd]/i.test(a.address) ? out.local6 : out.public6).push({ ifc, address: a.address });
    }
    if (live) out.seen = await seenFromInternet(fresh);
    return out;
}

// ---- DDoS protection (12-03): the box owner's own X4B (or other GRE / IPIP) tunnel ----
// The tunnel itself is X4B's own script on the host (rvmodes x4b-tunnel install tunnel.sh: GRE key, MTU, every
// filtering endpoint and the replies through the tunnel they came from). Here: find the tunnel's address on the box,
// switch the kit's game route (servers listen on the tunnel, players get the protected address), and optionally
// drop game traffic that does not come through the tunnel (nftables table rv_protect).
const TUNNEL_TYPES = { 778: 'GRE', 768: 'IPIP', 776: 'SIT' };
export function tunnelInterfaces() {
    const out = [];
    for (const [ifc, list] of Object.entries(os.networkInterfaces())) {
        let type = '';
        try { type = TUNNEL_TYPES[Number(readFileSync(`/sys/class/net/${ifc}/type`, 'utf8'))] || ''; } catch { /* not Linux */ }
        if (!type && !/x4b|gre|tun/i.test(ifc)) continue;
        const stat = k => { try { return Number(readFileSync(`/sys/class/net/${ifc}/statistics/${k}`, 'utf8')) || 0; } catch { return null; } };
        for (const a of list || []) if (!a.internal && (a.family === 'IPv4' || a.family === 4))
            out.push({ ifc, type: type || 'tunnel', address: a.address, rxPackets: stat('rx_packets'), txPackets: stat('tx_packets') });
    }
    return out;
}
// The UDP range every server (and spare) of this box uses - what the protection must forward.
// Every server the supervisor runs counts - custom-match (+200), flex-02 and warm spares included - plus the configured
// ports. suggest = the range to set at the protection: up to 8099 like our own boxes, so servers added later fit.
export async function gamePortRange() {
    const ports = portsInfo().servers.flatMap(x => [x.port, x.sparePort]);
    try { for (const i of (await admin('/instances')).instances || []) ports.push(i.port, i.nextPort); } catch { /* supervisor down */ }
    const ok = ports.map(Number).filter(p => Number.isInteger(p) && p > 0);
    const lo = ok.length ? Math.min(...ok) : 7777, hi = ok.length ? Math.max(...ok) : 8099;
    return [lo, hi, Math.min(lo, 7777), Math.max(hi, 8099)];
}
export async function protection() {
    let k = null, kitError = '';
    try { k = await admin('/game-route'); } catch (e) { kitError = /not found|404/i.test(e.message) ? 'update the server kit first (this kit cannot switch the route from the box)' : e.message; }
    const st = readState().protection || {};
    return { route: k?.route || null, pending: k?.pending || null, publicIp: k?.publicIp || '', kitError,
        tunnels: tunnelInterfaces(), range: await gamePortRange(), lock: st.lock !== false, saved: st };
}
export async function setProtection({ ip, listen, ports, provider = 'X4B', now = false, lock = true } = {}) {
    const tunnels = tunnelInterfaces();
    if (!listen) {
        if (tunnels.length === 1) listen = tunnels[0].address;
        else if (!tunnels.length) throw new Error('No tunnel on this box yet. Install the protection\'s tunnel first: rvmodes x4b-tunnel install tunnel.sh (on the host).');
        else throw new Error(`Several tunnel addresses (${tunnels.map(t => `${t.ifc} ${t.address}`).join(', ')}) - say which one: the tunnel address`);
    }
    const [, , sLo, sHi] = await gamePortRange();
    const range = ports || `${sLo}-${sHi}`;   // what the X4B port rule covers (checked against every server's port)
    const r = await admin('/game-route', 'POST', { mode: 'protected', ip: String(ip || '').trim(), listen, ports: range, provider, now });
    updateState({ protection: { provider, ip, listen, ports: range, lock: lock !== false, at: new Date().toISOString() } });
    return r;
}
export async function clearProtection({ now = false } = {}) {
    const r = await admin('/game-route', 'POST', { mode: 'direct', now });
    updateState({ protection: { ...(readState().protection || {}), off: new Date().toISOString() } });
    await syncProtectLock({ route: r.route });
    return r;
}
// Game traffic only through the tunnel: UDP to the game ports on any other address of the box is dropped (no ICMP
// answers, nothing reaches the servers). On while the route is protected and the owner left "lock" on; re-applied at
// every start (nftables rules do not survive a reboot).
export async function syncProtectLock({ route } = {}) {
    let rt = route;
    if (rt === undefined) { try { rt = (await admin('/game-route')).route; } catch { return 'unknown'; } }
    const { spawnSync } = await import('node:child_process');
    const nft = (args, input) => spawnSync('nft', args, { input, encoding: 'utf8' });
    const want = rt?.mode === 'protected' && rt.listen && (readState().protection || {}).lock !== false;
    nft(['delete', 'table', 'inet', 'rv_protect']);
    if (!want) return 'off';
    const [lo, hi] = await gamePortRange();
    const r = nft(['-f', '-'], `table inet rv_protect {\n  chain input {\n    type filter hook input priority -10; policy accept;\n    iifname "lo" accept\n    udp dport ${lo}-${hi} ip daddr != ${rt.listen} drop\n    meta nfproto ipv6 udp dport ${lo}-${hi} drop\n  }\n}\n`);
    return r.status === 0 ? `on (UDP ${lo}-${hi} only through ${rt.listen})` : `failed: ${(r.stderr || '').trim()}`;
}

export function system() {
    const mem = {};
    try {
        for (const l of readFileSync('/proc/meminfo', 'utf8').split('\n')) {
            const m = l.match(/^(\w+):\s+(\d+)/);
            if (m) mem[m[1]] = Math.round(Number(m[2]) / 1024);
        }
    } catch { /* not Linux */ }
    let disk = null;
    try { const s = statfsSync(SUP_DIR); disk = { totalGb: +(s.blocks * s.bsize / 2 ** 30).toFixed(1), freeGb: +(s.bavail * s.bsize / 2 ** 30).toFixed(1) }; } catch { /* not set up */ }
    return { memTotalMb: mem.MemTotal, memAvailMb: mem.MemAvailable, swapTotalMb: mem.SwapTotal, swapFreeMb: mem.SwapFree,
        load: os.loadavg().map(x => +x.toFixed(2)), cpus: os.cpus().length, disk };
}

// ---- actions ----
// A mode key (solo: every Solos server) or a server id (solo-02: that one).
const resolveTarget = target => {
    const t = serverTarget(target);
    if (!t) throw new Error(`Unknown mode or server "${target}" (solo, playground, duos, trios, squads, or a server id such as solo-02).`);
    return t;
};

export async function instanceAction(target, action) {
    if (!['start', 'stop', 'restart'].includes(action)) throw new Error('action must be start, stop or restart');
    if (!serverTarget(target)) {
        // The custom-match servers (custom-01), the team-modes server and warm spares (12-03): not a mode or a mode's
        // numbered server, so by their own id as the supervisor lists them.
        const list = ((await admin('/instances').catch(() => ({}))).instances || []);
        const i = list.find(x => x.id === String(target));
        if (!i) throw new Error(`Unknown mode or server "${target}" (solo, playground, duos, trios, squads, or a server id: ${list.map(x => x.id).join(', ')}).`);
        return admin(`/instances/${i.id}/${action}`, 'POST');
    }
    const { mode, ids } = resolveTarget(target);
    if ((readState().pairedModes || []).includes(mode.key)) {
        if (action === 'restart' && restartActive(mode.key)) return { success: true, message: 'restarting the active server of the pair (the waiting one takes over)' };
        throw new Error(`${mode.label} runs as a server pair (RV_SWAP): it can only be restarted here.`);
    }
    let last = null;
    for (const id of ids) last = await admin(`/instances/${id}/${action}`, 'POST');
    return ids.length > 1 ? { success: true, message: `${action}: ${ids.join(', ')}` } : last;
}

export async function restartAll() {
    try { return (await control('restart-all')).restarted || []; }
    catch {
        const list = (await admin('/instances')).instances || [];
        const done = [];
        for (const i of list) if (i.want === 'running' && !i.modeOff) { await admin(`/instances/${i.id}/restart`, 'POST'); done.push(i.id); }
        return done;
    }
}

// Same as the supervisor's own setMode(): change modes.json, which it re-reads every 5 seconds.
// Off: an empty server stops at once; one with players closes after its current match.
export function setMode(mode, on) {
    const m = resolveTarget(mode).mode;
    const f = modesFile();
    const obj = readJson(f, {});
    obj[m.key] = on === true;
    writeJson(f, obj, 0o644);
    return `Mode ${m.key} switched ${on ? 'on' : 'off'}.`;
}

function configFile(mode) {
    const m = resolveTarget(mode).mode;   // the servers of a mode share its file
    const file = join(WIN64, `Config.${m.key}.ini`);
    if (!existsSync(file)) throw new Error(`Config.${m.key}.ini not found (is the server set up?)`);
    return { m, file };
}

// The settings form: first the admin panel's own list (native/server-settings.js from the kit, in its order, with its
// defaults - what the rVclient admin panel and Windows RV Modes show), then everything else Server.dll reads under
// "More settings" (group 'more'). value '' = not in Config.<mode>.ini, so the server uses def.
const kitAtLeast = (have, want) => {
    const a = String(have || '').split('.').map(Number), b = String(want || '').split('.').map(Number);
    if (!want) return true;
    if (!a.length || a.some(isNaN)) return false;
    for (let i = 0; i < Math.max(a.length, b.length); i++) { const x = a[i] || 0, y = b[i] || 0; if (x !== y) return x > y; }
    return true;
};
export function getSettings(mode) {
    const { m, file } = configFile(mode);
    const ini = readIni(file);
    const info = settingInfo();
    const kit = kitVersion();
    const br = m.key !== 'playground';
    // In the pairs method the kit's WarmSpare setting has no effect; the Zero Wait switch owns it.
    const pairs = pairsInfo().kind === 'pairs';
    const hidden = k => pairs && k === 'Game Settings/WarmSpare';
    const editable = k => EDITABLE_SECTIONS.includes(k.split('/')[0]) && !LOCKED.has(k) && !hidden(k);
    const row = (k, i) => ({ key: k, name: k.split('/')[1], value: k in ini ? ini[k] : '', unset: !(k in ini), kitOk: kitAtLeast(kit, i.minKit), ...i });
    const main = Object.entries(info).filter(([k, i]) => i.catalog && editable(k) && (br || !i.brOnly))
        .sort((a, b) => a[1].order - b[1].order).map(([k, i]) => ({ ...row(k, i), group: 'main' }));
    const seen = new Set(main.map(x => x.key));
    const more = [...Object.keys(ini), ...Object.keys(info)].filter((k, n, all) => all.indexOf(k) === n && !seen.has(k) && editable(k)
            && !(info[k]?.brOnly && !br))
        .map(k => ({ ...row(k, info[k] || { label: k.split('/')[1], type: 'text' }), group: 'more' }));
    const out = { mode: m.key, id: m.id, label: m.label, kit, settings: [...main, ...more] };
    if (pairs) out.notice = 'Zero Wait uses server pairs on this server. Use the Zero Wait switch (or rv swap on|off), not the Warm spare server setting.';
    return out;
}

// values: { 'Game Settings/SpawnBot': '30', ... } - the short key name ('SpawnBot') works too.
export async function saveSettings(mode, values, { restart = false, restartIfEmpty = false } = {}) {
    const { m, file } = configFile(mode);
    const ini = readIni(file);
    const infoAll = settingInfo();
    const pairs = pairsInfo().kind === 'pairs';
    if (pairs && Object.keys(values).some(k => k.toLowerCase().split('/').pop() === 'warmspare'))
        throw new Error('Zero Wait uses server pairs on this server: use the Zero Wait switch, not the Warm spare server setting.');
    const bySection = {};
    for (const [rawKey, v] of Object.entries(values)) {
        const byName = keys => keys.find(x => x.toLowerCase().split('/')[1] === rawKey.toLowerCase() && EDITABLE_SECTIONS.includes(x.split('/')[0]));
        const k = rawKey.includes('/') ? rawKey : byName(Object.keys(ini)) || byName(Object.keys(infoAll)) || rawKey;
        const known = k in ini || k in infoAll;
        if (!known || LOCKED.has(k) || !EDITABLE_SECTIONS.includes(k.split('/')[0])) throw new Error(`${rawKey} cannot be changed here`);
        const info = infoAll[k];
        let val = String(v).trim();
        if (val === '' && !(k in ini)) continue;   // still unset: keep the server default
        if (info?.type === 'int' || info?.type === 'choice') {
            if (!/^-?\d+$/.test(val) || Number(val) < info.min || Number(val) > info.max) throw new Error(`${info.label}: ${info.min} to ${info.max}`);
        } else if (info?.type === 'bool') {
            val = BOOL_VALUES[val.toLowerCase()];
            if (!val) throw new Error(`${info.label}: true or false`);
        } else if (!/^[\w .,:+-]{0,100}$/.test(val)) throw new Error(`${k}: invalid value`);
        const [sec, key] = k.split('/');
        (bySection[sec] ||= {})[key] = val;
    }
    for (const [sec, vals] of Object.entries(bySection)) setIniValues(file, sec, vals);
    if (bySection['Game Settings']?.WarmSpare !== undefined) updateState({ swapModes: selectedSpareModes() });
    if ((readState().pairedModes || []).includes(m.key)) {
        // a server pair: both of its servers read this file; each applies it at its next start
        if (restart) restartActive(m.key);
        return restart ? 'Saved - the active server of the pair is restarting (the waiting one takes over and gets the settings at its next start).'
            : 'Saved - each server of the pair uses the new settings from its next start (after its next match).';
    }
    // Every server of the mode reads this file.
    if (restart) for (const id of serverIds(m.key)) await admin(`/instances/${id}/restart`, 'POST');
    if (!restart && restartIfEmpty) {
        // Like the rVclient admin panel's "Restart this server now if nobody is playing on it" (node agent): every
        // server of the mode - its warm spares too, they read the same file - that is running with nobody on it
        // restarts now; the others take the settings at their next start (after their match).
        const list = ((await admin('/instances').catch(() => ({}))).instances || [])
            .filter(i => i.mode === m.key || String(i.id).startsWith(`${m.key}-`));
        const now = [], later = [];
        for (const i of list) {
            if (i.want === 'running' && !(Number(i.players) > 0)) { await admin(`/instances/${i.id}/restart`, 'POST'); now.push(i.id); }
            else if (i.want === 'running') later.push(i.id);
        }
        return `Saved - ${now.length ? `restarted now (nobody was playing): ${now.join(', ')}` : 'no server restarted'}${later.length ? `; with players, after their match: ${later.join(', ')}` : ''}.`;
    }
    return restart ? `Saved - ${serverCount(m.key) > 1 ? 'the servers are' : 'the server is'} restarting with the new settings.`
        : 'Saved - takes effect when the server next restarts (BR modes restart after every match).';
}

// Zero Wait: the method that is running (written at start), the owner's request, and whether a
// change is waiting for the servers to empty.
export function pairsInfo() {
    const a = activePlan();
    const modes = a.kind === 'spare' ? warmSpareModes() : a.kind === 'pairs' ? swapModes() : [];
    const inst = readJson(INSTANCES, null);
    const spareKey = modes.find(k => SPARE_MODE_KEYS.includes(k)) || SPARE_MODE_KEYS[0];
    return { ...a, requestedNow: requestedMethod(), available: a.kind !== 'none', portOffset: spareOffset(spareKey, inst),
        sparePorts: sparePorts(inst), modes,
        // Every server's spare port, by mode: a mode with several servers has one spare each.
        spareServerPorts: serverPorts(inst).filter(x => x.sparePort !== undefined)
            .reduce((o, x) => ({ ...o, [x.key]: [...(o[x.key] || []), x.sparePort] }), {}) };
}
export const setPair = (mode, on) => {
    const kind = pairsInfo().kind;
    if (kind === 'spare') return setWarmSpare(resolveTarget(mode).mode.key, on);
    if (kind === 'pairs') return setSwapMode(mode, on);
    throw new Error('Zero Wait is not running on this server (the status page says why).');
};
export const setZeroWaitMethod = method => setMethod(method);

export const node = () => admin('/node');

// Remove this server from the rVclient backend (what the Windows Uninstall-RVServer does), stop
// the game servers and forget the registration, so setup can register the folder again later.
export async function leave() {
    const st = readState();
    if (!st.nodeId || !st.nodeKey) throw new Error('This server is not registered.');
    const backend = (st.backend && !/185\.150\.190\.30/.test(st.backend) ? st.backend : 'https://game.rvclient.com').replace(/\/$/, '');
    const r = await fetch(`${backend}/nodes/leave`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nodeId: st.nodeId, key: st.nodeKey }), signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error(`Backend: ${j.error || 'HTTP ' + r.status}`);
    try { await control('stop'); } catch { /* main process not running */ }
    updateState({ nodeId: '', nodeKey: '', leftNode: st.nodeId, leftAt: new Date().toISOString() });
    return `Removed ${st.nodeId} from the server list and stopped the game servers.`;
}
export const update = () => admin('/node/update', 'POST');
export const rollback = () => admin('/node/rollback', 'POST');

// ---- logs ----
export function logFile(which) {
    if (which === 'supervisor') return join(LOGS, 'supervisor.log');
    if (which === 'setup') return SETUP_LOG;
    const spare = /-spare$/.test(which || ''), base = spare ? which.slice(0, -6) : which;
    // A mode name is its first server; a server id (solo-02) is that server.
    const t = serverTarget(base);
    if (t) return join(LOGS, 'game', `server-${t.ids[0]}${spare ? '-spare' : ''}.log`);
    throw new Error('Unknown log (supervisor, setup, a mode name or server id, or <name>-spare).');
}

export function tail(file, maxLines = 200) {
    if (!existsSync(file)) return '';
    const size = statSync(file).size;
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    const fd = openSync(file, 'r');
    try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
    return buf.toString('utf8').split(/\r?\n/).slice(-maxLines).join('\n');
}

export { isConfigured };

// ---- servers per mode and ports (admin page "Ports & servers", like Windows RV Modes' Ports and Servers windows) ----
const MAX_PER_MODE = 8;
const toList = obj => Object.entries(obj || {}).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}=${v}`).join(',');
export function portsInfo() {
    const instances = readJson(INSTANCES, null);
    return { servers: serverPorts(instances), choice: readState().portChoice || null, maxPerMode: MAX_PER_MODE,
        modes: MODES.map(m => ({ key: m.key, label: m.label, on: !!m && serverIds(m.key).length > 0, spare: SPARE_MODE_KEYS.includes(m.key) })) };
}
// b: { counts: { solo: 2 }, ports: { 'solo-01': 7777 }, sparePorts: { 'solo-01': 7877 } } - checked by the same rules
// the container applies at every start (ports in use twice, a spare on another server's port...) before it is saved.
export function savePorts(b = {}) {
    const counts = {}, ports = {}, spares = {};
    for (const [k, v] of Object.entries(b.counts || {})) {
        if (!MODES.some(m => m.key === k)) throw new Error(`Unknown mode ${k}`);
        const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > MAX_PER_MODE) throw new Error(`${k}: 1 to ${MAX_PER_MODE} servers`);
        counts[k] = n;
    }
    const portOf = (id, v, what) => { const n = Number(v); if (!/^[a-z]+-\d{2}$/.test(id) || !Number.isInteger(n) || n < 1024 || n > 65535) throw new Error(`${id}: ${what} 1024-65535`); return n; };
    for (const [id, v] of Object.entries(b.ports || {})) if (v !== '' && v != null) ports[id] = portOf(id, v, 'port');
    for (const [id, v] of Object.entries(b.sparePorts || {})) if (v !== '' && v != null) spares[id] = portOf(id, v, 'warm spare port');
    const choice = { counts: toList(counts), ports: toList(ports), sparePorts: toList(spares) };
    const resolved = resolvePorts(parsePortOverride(portEnv(choice)), readJson(INSTANCES, null));   // throws on a conflict
    updateState({ portChoice: choice });
    return { choice, servers: resolved?.servers || [] };
}
