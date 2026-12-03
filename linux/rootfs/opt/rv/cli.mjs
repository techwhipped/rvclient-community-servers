// Terminal admin tool: the same controls as the web UI, for use over SSH.
//
//   podman exec -it rvserver rv menu        interactive menu
//   podman exec rvserver rv <command> ...   single commands (see HELP)
import { createInterface } from 'node:readline/promises';
import { MODES, SPARE_MODE_KEYS, isConfigured, modePort, sparePort } from './lib.mjs';
import * as ops from './ops.mjs';
import { audit, issueOwnerPassword } from './webui/auth.mjs';

// Changes made in the terminal go into the admin panel's audit log too: who (the rvmodes wrapper passes the
// machine user) and from where (the SSH client's address).
const term = (action, target = '', detail = '') => audit({ user: process.env.RV_TERMINAL_USER || 'terminal', role: 'box', action, target,
    detail: detail || 'terminal (rv)', ip: process.env.RV_TERMINAL_FROM || 'this machine' });

export const HELP = `Rumbleverse server - terminal admin

  rv menu                              interactive menu
  rv status                            modes, players, memory, supervisor
  rv node                              your server as the backend sees it (review status, versions)
  rv mode <mode> on|off                switch a mode on or off
  rv start|stop|restart <mode|server> control a mode's servers, or one server (e.g. solo-02)
  rv restart-all                       restart every running mode
  rv settings <mode>                   show a mode's settings
  rv set <mode> <setting> <value> [--restart]
                                       change a setting (e.g. rv set solo SpawnBot 40)
  rv update | rv rollback              install the latest server kit / go back one version
  rv supervisor start|stop|restart     all game servers at once (stop keeps them down)
  rv logs <supervisor|setup|mode|server|...-spare> [lines]
  rv leave                             remove this server from the rVclient server list (before deleting it)
  rv setup                             first-time setup on the terminal
  rv owner-password                    the admin panel owner's one-time password (once; refused afterwards)
  rv reset-owner                       remove the owner's panel login, issue a new one-time password
  rv swap status | restart <mode>      Zero Wait: the method, each mode's server and its second server
  rv swap method [pairs|spare]         the Zero Wait method: server pairs (one port) or the kit's
                                       warm spare (two ports, the backend chooses)
  rv swap on|off <mode>                Zero Wait on or off for a mode (no waiting between matches)

  rv ports                             the servers and UDP ports this box uses
  rv ports servers <mode> <1-8> | port <server> <port> | spare <server> <port> [--now]
                                       servers per mode and their ports (--now: apply, every server restarts)
  rv custom [servers <0-4|auto> | hidden on|off | allow a,b | end <server>]   custom matches on this box
  rv flex [on|off]                     team modes (Duos / Trios / Squads) share one server

  Modes: ${MODES.map(m => m.key).join(', ')}. A mode can run several servers (RV_COUNTS=solo=4):
  solo-01, solo-02, ... each on its own port.`;

const gb = mb => mb == null ? '-' : `${(mb / 1024).toFixed(2)} GB`;
const up = s => !s ? '-' : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}m`;

async function printStatus() {
    const n = ops.nodeInfo();
    console.log(`Server ${n.name || '-'}  (${n.nodeId || 'not registered'}, ${n.edition || '-'}, ${n.region || '-'}, ${n.publicIp || '-'})`);
    console.log(`Server kit ${n.kitVersion || '-'}`);
    try {
        const sup = await ops.control('state');
        console.log(`Supervisor ${sup.state.state}${sup.state.upSec ? ` for ${up(sup.state.upSec)}` : ''}` +
            (sup.state.pendingRestart ? '  (restart pending after a supervisor update)' : ''));
    } catch (e) { console.log(`Supervisor: ${e.message}`); }
    const zw = ops.pairsInfo();
    console.log(`Zero Wait ${zw.kind}${zw.pending ? ' (a method change is pending)' : ''}${zw.warned ? ` - ${zw.warned}` : zw.reason ? ` - ${zw.reason}` : ''}`);
    let list = [];
    try { list = await ops.instances(); } catch (e) {
        console.log(e.message);
        console.log(`  Game ports: ${MODES.map(m => `${m.label} ${modePort(m)}/udp`).join(', ')}`);
        return;
    }
    console.log('');
    console.log(`  ${'Mode'.padEnd(11)} ${'Port'.padEnd(5)} ${'On'.padEnd(4)} ${'State'.padEnd(18)} ${'Players'.padEnd(8)} ${'Uptime'.padEnd(8)} ${'Memory'.padEnd(9)} Restarts/crashes`);
    for (const i of list) {
        console.log(`  ${i.label.padEnd(11)} ${String(i.port).padEnd(5)} ${(i.modeOn ? 'yes' : 'no').padEnd(4)} ${i.state.padEnd(18)} ${String(i.players ?? 0).padEnd(8)} ${up(i.uptimeSec).padEnd(8)} ${gb(i.rssMb).padEnd(9)} ${i.restarts}/${i.crashes}`);
    }
    if (zw.kind === 'spare') console.log(`  Warm spare ports: ${SPARE_MODE_KEYS.map(k => {
        const m = MODES.find(x => x.key === k);
        return `${m.label} ${sparePort(m)}/udp`;
    }).join(', ')}`);
    const y = ops.system();
    console.log(`\nMemory available ${gb(y.memAvailMb)} of ${gb(y.memTotalMb)}   load ${y.load.join(' / ')} (${y.cpus} CPUs)` +
        (y.disk ? `   disk free ${y.disk.freeGb} GB` : ''));
}

async function printNode() {
    const r = await ops.node();
    const nd = r.node || {};
    console.log(`Review status:  ${nd.status || 'unknown'}${nd.reason || nd.statusReason ? `  (${nd.reason || nd.statusReason})` : ''}`);
    console.log(`Server kit:     ${r.localVersion || '-'}${r.latestServerVersion && r.latestServerVersion !== r.localVersion ? `  (newer available: ${r.latestServerVersion})` : ''}`);
    if (r.update?.state) console.log(`Update:         ${r.update.state}${r.update.message ? ` - ${r.update.message}` : ''}`);
}

const hint = x => x.type === 'int' ? ` (${x.min}-${x.max})` : x.type === 'bool' ? ' (true/false)'
    : x.type === 'choice' ? ` (0-${x.choices.length - 1}: ${x.choices.map((c, i) => `${i} ${c}`).join(', ')})` : '';
// What a setting is now: its value, or the server default when the file does not set it (like the admin panel shows it).
const shownValue = x => {
    const v = x.unset ? x.def : x.value;
    const txt = v === undefined || v === '' ? 'default' : x.type === 'choice' && x.choices[Number(v)] !== undefined ? `${v} (${x.choices[Number(v)]})` : String(v);
    return x.unset ? `${txt} (default)` : txt;
};

function printSettings(mode) {
    const s = ops.getSettings(mode);
    console.log(`${s.label} settings:`);
    if (s.notice) console.log(`  ${s.notice}`);
    const line = x => console.log(`  ${x.name.padEnd(26)} ${shownValue(x).padEnd(18)} ${x.label !== x.name ? x.label : ''}${x.kitOk === false ? ` - needs server kit ${x.minKit}+` : ''}`);
    s.settings.filter(x => x.group !== 'more').forEach(line);
    const more = s.settings.filter(x => x.group === 'more');
    if (more.length) { console.log(`  -- More settings (other Server.dll switches) --`); more.forEach(line); }
    console.log(`  Change one: rv set ${mode} <setting> <value>   (empty servers of the mode restart at once; --restart = all now, --no-restart = next start)`);
}

// ---- Ports & servers, Custom matches, Team modes (12-03: the admin panel's new windows, on the terminal) ----
async function portsCommand(args) {
    const now = args.includes('--now'), a = args.filter(x => x !== '--now');
    const show = () => { const r = ops.portsInfo(); for (const x of r.servers) console.log(`  ${x.id.padEnd(16)} UDP ${x.port}${x.sparePort !== undefined ? `   warm spare UDP ${x.sparePort}` : ''}`); };
    if (!a.length) return show();
    const [what, target, value] = a;
    const body = what === 'servers' ? { counts: { [target]: Number(value) } } : what === 'port' ? { ports: { [target]: Number(value) } }
        : what === 'spare' ? { sparePorts: { [target]: Number(value) } } : null;
    if (!body || !target || value === undefined) throw new Error('usage: rv ports [servers <mode> <1-8> | port <server> <port> | spare <server> <port>] [--now]');
    const r = ops.savePorts(body);
    term('ports and servers', '', `${what} ${target}=${value}${now ? ' (applied now)' : ''} - terminal (rv)`);
    console.log(`Saved: ${r.servers.map(x => `${x.id} ${x.port}${x.sparePort !== undefined ? ` (spare ${x.sparePort})` : ''}`).join(', ')}`);
    if (!now) return console.log('Applies when the box next starts - or run it again with --now (every server restarts).');
    await ops.control('apply-ports'); console.log('Applied - every server restarts on its port now.');
}
// Custom-match and flex servers, one line each, and Stop / Start / Restart for one of them (12-03). A server stopped
// on purpose stays stopped (the kit no longer starts it again by itself) until Start.
const serverLine = i => `  ${i.id.padEnd(14)} port ${String(i.port ?? '-').padEnd(6)} ${i.running ? (i.want === 'stopped' ? 'stopping' : 'running') : i.want === 'running' ? 'starting' : i.held ? 'stopped (stays stopped until: start)' : 'stopped'}${i.players ? `  ${i.players} player(s)` : ''}`;
async function serversOf(pick) { return ((await ops.admin('/instances')).instances || []).filter(pick); }
async function serverAction(action, id, list, what) {
    if (!['start', 'stop', 'restart'].includes(action)) return false;
    const i = list.find(x => x.id === id) || (!id && list.length === 1 ? list[0] : null);
    if (!i) throw new Error(`usage: rv ${what} ${action} <server> - one of: ${list.map(x => x.id).join(', ') || '(none on this box)'}`);
    await ops.admin(`/instances/${i.id}/${action}`, 'POST'); term(`${action} server`, i.id);
    console.log(action === 'stop' ? `Stopped ${i.id} - it stays stopped until: rv ${what} start ${i.id}` : `${action === 'start' ? 'Starting' : 'Restarting'} ${i.id}.`);
    return true;
}
async function customCommand(args) {
    const [what, value] = args;
    if (await serverAction(what, value, await serversOf(i => i.custom), 'custom')) return;
    if (!what) {
        const r = await ops.admin('/custom');
        console.log(`Custom-match servers: ${r.configured === null ? `backend default (${r.backendDefault})` : r.count}${r.hidden ? ' - hidden from the public list' : ''}`);
        if (r.hidden) console.log(`Accounts that can start matches: ${(r.allow || []).join(', ') || '(none)'}`);
        for (const i of await serversOf(i => i.custom)) console.log(serverLine(i));
        for (const m of r.live || []) console.log(`  ${m.instance}  code ${m.code}  ${m.mode || ''}  ${m.players || 0} player(s)  ${m.started ? 'in its match' : 'waiting'}${m.host ? `  by ${m.host}` : ''}`);
        return console.log('Change: rv custom servers <0-4|auto> | hidden on|off | allow name1,name2 | end <instance> | stop|start|restart <server>');
    }
    if (what === 'end') { const r = await ops.admin('/custom/end', 'POST', { instance: String(value || '') }); term('end custom match', String(value || ''));
        return console.log(r.ended?.length ? `Ended: ${r.ended.join(', ')}` : 'No custom match was running there.'); }
    const body = what === 'servers' ? { count: value === 'auto' ? null : Number(value) } : what === 'hidden' ? { hidden: value === 'on' }
        : what === 'allow' ? { allow: String(value || '').split(',').map(x => x.trim()).filter(Boolean) } : null;
    if (!body) throw new Error('usage: rv custom [servers <0-4|auto> | hidden on|off | allow name1,name2 | end <instance> | stop|start|restart <server>]');
    const r = await ops.admin('/custom', 'POST', body); term('custom matches', '', `${what} ${value ?? ''} - terminal (rv)`);
    console.log(`Custom matches: ${r.count} server(s)${r.hidden ? ', hidden from the public list' : ''}.`);
}
async function flexCommand(args) {
    const flexServers = () => serversOf(i => i.flex || i.id === 'flex-02');
    if (await serverAction(args[0], args[1], await flexServers(), 'flex')) return;
    if (!args[0]) {
        const r = await ops.admin('/flex');
        console.log(`Team modes share one server: ${r.on ? 'ON' : 'off'}${r.configured === null ? ` (backend default: ${r.backendDefault ? 'on' : 'off'})` : ''} - modes ${(r.modes || []).join(', ')}.`);
        if (r.on) for (const i of await flexServers()) console.log(serverLine(i));
        return console.log('Change: rv flex on|off | stop|start|restart [server]');
    }
    if (!['on', 'off'].includes(args[0])) throw new Error('usage: rv flex [on|off | stop|start|restart [server]]');
    const r = await ops.setFlex(args[0] === 'on'); term('team modes share one server', args[0]);
    console.log(r.message || `Team modes share one server: ${args[0]}`);
}

export async function runCommand(args) {
    const [cmd, a, b, c] = args;
    const needSetup = () => { if (!isConfigured()) throw new Error('The server is not set up yet (web UI wizard, or: rv setup).'); };
    switch (cmd) {
        case 'status': return printStatus();
        case 'node': needSetup(); return printNode();
        case 'mode':
            needSetup();
            if (!['on', 'off'].includes(b)) throw new Error('usage: rv mode <mode> on|off');
            term(`mode ${b}`, a);
            return console.log(ops.setMode(a, b === 'on'));
        case 'start': case 'stop': case 'restart':
            needSetup();
            if (!a) throw new Error(`usage: rv ${cmd} <mode>`);
            await ops.instanceAction(a, cmd);
            term(`${cmd} server`, a);
            return console.log(`${cmd} sent to ${a}.`);
        case 'restart-all': needSetup(); term('restart all modes'); return console.log(`Restarting: ${(await ops.restartAll()).join(', ') || 'nothing running'}`);
        case 'settings': needSetup(); if (!a) throw new Error('usage: rv settings <mode>'); return printSettings(a);
        case 'set':
            needSetup();
            if (!a || !b || c === undefined) throw new Error('usage: rv set <mode> <setting> <value> [--restart | --no-restart]');
            {
                const restart = args.includes('--restart'), restartIfEmpty = !restart && !args.includes('--no-restart');
                term('change settings', a, `${b}=${c}${restart ? ' (restarted)' : restartIfEmpty ? ' (restart if empty)' : ''} - terminal (rv)`);
                return console.log(await ops.saveSettings(a, { [b]: c }, { restart, restartIfEmpty }));
            }
        case 'ports': needSetup(); return portsCommand(args.slice(1));
        case 'custom': needSetup(); return customCommand(args.slice(1));
        case 'flex': needSetup(); return flexCommand(args.slice(1));
        case 'update': needSetup(); term('update server kit'); return console.log((await ops.update()).message || 'Update started.');
        case 'rollback': needSetup(); term('roll back server kit'); return console.log((await ops.rollback()).message || 'Rollback started.');
        case 'supervisor':
            needSetup();
            if (!['start', 'stop', 'restart'].includes(a)) throw new Error('usage: rv supervisor start|stop|restart');
            await ops.control(a);
            term(`${a} all servers (supervisor)`);
            return console.log(`Supervisor ${a} done.`);
        case 'leave': needSetup(); term('leave the server list'); return console.log(await ops.leave());
        case 'logs': return console.log(ops.tail(ops.logFile(a || 'supervisor'), Number(b) || 100) || '(empty)');
        case 'help': case '--help': case '-h': return console.log(HELP);
        default: throw new Error(`Unknown command "${cmd}".\n\n${HELP}`);
    }
}

// ---- interactive menu ----
export async function menu() {
    if (!process.stdin.isTTY) throw new Error('The menu needs a terminal: podman exec -it <container> rv menu');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const ask = async q => (await rl.question(q)).trim();
    const pickMode = async () => {
        MODES.forEach((m, k) => console.log(`  ${k + 1}) ${m.label}`));
        const n = Number(await ask('Mode number: '));
        return MODES[n - 1]?.key || null;
    };
    const safely = async fn => { try { await fn(); } catch (e) { console.log(`\n  ${e.message}`); } };
    for (;;) {
        console.log('\n================ Rumbleverse server ================');
        await safely(printStatus);
        console.log(`
  1) Refresh status          6) Restart all modes                  b) Zero Wait (no waiting between matches)
  2) Switch a mode on/off    7) Server kit: update / roll back     c) Ports & servers
  3) Restart a mode          8) Stop / start / restart all servers  d) Custom matches
  4) Stop or start a mode    9) Show a log                         e) Team modes share one server
  5) Change mode settings    a) Admin panel: owner's sign-in        f) Leave the server list
                             0) Quit`);
        const choice = await ask('\nChoice: ');
        if (choice === '0' || choice === 'q') break;
        await safely(async () => {
            switch (choice) {
                case '1': return;
                case '2': {
                    const m = await pickMode(); if (!m) return;
                    const on = (await ask('On or off? (on/off): ')).toLowerCase();
                    if (!['on', 'off'].includes(on)) return console.log('  Nothing changed.');
                    term(`mode ${on}`, m);
                    return console.log('  ' + ops.setMode(m, on === 'on'));
                }
                case '3': {
                    const m = await pickMode(); if (!m) return;
                    if ((await ask(`Restart ${m}? Players on it are disconnected. (y/N): `)).toLowerCase() !== 'y') return;
                    await ops.instanceAction(m, 'restart'); term('restart server', m); return console.log('  Restart sent.');
                }
                case '4': {
                    const m = await pickMode(); if (!m) return;
                    const what = (await ask('stop or start?: ')).toLowerCase();
                    if (!['stop', 'start'].includes(what)) return console.log('  Nothing changed.');
                    await ops.instanceAction(m, what); term(`${what} server`, m); return console.log(`  ${what} sent.`);
                }
                case '5': {
                    const m = await pickMode(); if (!m) return;
                    const s = ops.getSettings(m);
                    s.settings.forEach((x, k) => console.log(`  ${String(k + 1).padStart(2)}) ${x.label.slice(0, 52).padEnd(52)} ${shownValue(x)}${x.group === 'more' ? '  [more]' : ''}`));
                    const n = Number(await ask('Setting number (empty = back): '));
                    const x = s.settings[n - 1]; if (!x) return;
                    const v = await ask(`New value for "${x.label}"${hint(x)} [${shownValue(x)}]: `);
                    if (v === '') return console.log('  Nothing changed.');
                    // Like the admin panel's Save: the mode's empty servers restart at once, the others after their match.
                    const now = (await ask('Also restart servers WITH players now? Their match ends. (y/N): ')).toLowerCase() === 'y';
                    term('change settings', m, `${x.key}=${v}${now ? ' (restarted)' : ' (restart if empty)'} - terminal (rv)`);
                    return console.log('  ' + await ops.saveSettings(m, { [x.key]: v }, { restart: now, restartIfEmpty: !now }));
                }
                case '6':
                    if ((await ask('Restart every running mode? Players are disconnected. (y/N): ')).toLowerCase() !== 'y') return;
                    term('restart all modes');
                    return console.log(`  Restarting: ${(await ops.restartAll()).join(', ') || 'nothing running'}`);
                case '7': {
                    await printNode();
                    const w = (await ask('u) update   r) roll back   empty) back: ')).toLowerCase();
                    if (w === 'u') { term('update server kit'); return console.log('  ' + ((await ops.update()).message || 'Update started.')); }
                    if (w === 'r' && (await ask('Roll back to the previous kit? (y/N): ')).toLowerCase() === 'y')
                        { term('roll back server kit'); return console.log('  ' + ((await ops.rollback()).message || 'Rollback started.')); }
                    return;
                }
                case '8': {
                    const w = (await ask('stop / start / restart (empty = back): ')).toLowerCase();
                    if (!['stop', 'start', 'restart'].includes(w)) return;
                    if (w !== 'start' && (await ask(`${w} ALL game servers? (y/N): `)).toLowerCase() !== 'y') return;
                    await ops.control(w); term(`${w} all servers (supervisor)`); return console.log(`  Supervisor ${w} done.`);
                }
                case '9': {
                    const which = (await ask(`Which log? (supervisor, setup, ${MODES.map(m => m.key).join(', ')}) [supervisor]: `)) || 'supervisor';
                    return console.log(ops.tail(ops.logFile(which), 60) || '(empty)');
                }
                case 'a': {
                    const r = issueOwnerPassword('rv menu');
                    if (r.error) return console.log('  ' + r.error);
                    return console.log(`\n  Admin panel - first sign-in (works ONCE, until ${r.expires}):\n    User name: ${r.user}\n    One-time password: ${r.password}\n  You then choose your own user name and password. This is not shown again.`);
                }
                case 'b': {
                    const z = ops.pairsInfo();
                    console.log(`  Zero Wait: ${z.kind === 'spare' ? 'warm spare' : z.kind === 'pairs' ? 'server pairs' : 'off'} - on for: ${(z.modes || []).join(', ') || 'no mode'}`);
                    const m = await pickMode(); if (!m) return;
                    const on = (await ask('Zero Wait on or off? (on/off): ')).toLowerCase();
                    if (!['on', 'off'].includes(on)) return console.log('  Nothing changed.');
                    term(`Zero Wait ${on}`, m); return console.log('  ' + ops.setPair(m, on === 'on'));
                }
                case 'c': {
                    await portsCommand([]);
                    const w = (await ask('s) servers per mode   p) a server port   w) a warm spare port   empty) back: ')).toLowerCase();
                    if (!['s', 'p', 'w'].includes(w)) return;
                    const target = w === 's' ? await pickMode() : await ask('Server (e.g. solo-01): '); if (!target) return;
                    const value = await ask(w === 's' ? 'How many servers (1-8): ' : 'UDP port: '); if (!value) return;
                    const now = (await ask('Apply now? Every server restarts (matches end). (y/N): ')).toLowerCase() === 'y';
                    return portsCommand([w === 's' ? 'servers' : w === 'p' ? 'port' : 'spare', target, value, ...(now ? ['--now'] : [])]);
                }
                case 'd': {
                    await customCommand([]);
                    const w = (await ask('s) servers   h) hide on/off   a) allowed accounts   e) end a match   x) stop / start a server   empty) back: ')).toLowerCase();
                    if (w === 'x') { const act = (await ask('stop / start / restart: ')).toLowerCase(); return customCommand([act, await ask('Server (e.g. custom-01): ')]); }
                    if (w === 's') return customCommand(['servers', await ask('Custom-match servers (0-4 or auto): ')]);
                    if (w === 'h') return customCommand(['hidden', (await ask('Hide from the public list? (on/off): ')).toLowerCase()]);
                    if (w === 'a') return customCommand(['allow', await ask('Account names, comma separated: ')]);
                    if (w === 'e') return customCommand(['end', await ask('Server (instance): ')]);
                    return;
                }
                case 'e': {
                    await flexCommand([]);
                    const w = (await ask('on / off / stop / start / restart (empty = back): ')).toLowerCase();
                    if (['stop', 'start', 'restart'].includes(w)) return flexCommand([w, await ask('Server (empty = the flex server): ')]);
                    return ['on', 'off'].includes(w) ? flexCommand([w]) : undefined;
                }
                case 'f': {
                    const st = ops.nodeInfo();
                    if ((await ask(`Type the node id to remove this box from the server list (${st.nodeId}): `)) !== st.nodeId) return console.log('  Nothing changed.');
                    term('leave the server list'); return console.log('  ' + await ops.leave());
                }
                default: return console.log('  Unknown choice.');
            }
        });
    }
    rl.close();
}
