// Terminal admin tool: the same controls as the web UI, for use over SSH.
//
//   podman exec -it rvserver rv menu        interactive menu
//   podman exec rvserver rv <command> ...   single commands (see HELP)
//
// 12-03: colours, symbols and a grouped menu (tui.mjs) - only on a real terminal; piped output stays plain text.
import { createInterface } from 'node:readline/promises';
import { MODES, SPARE_MODE_KEYS, isConfigured, modePort, sparePort } from './lib.mjs';
import * as ops from './ops.mjs';
import { audit, issueOwnerPassword } from './webui/auth.mjs';
import { c, sym, pad, ok, fail, warn, info, cmd, stateText, onOff, bar, title, rule, heading, clear, colorHelp } from './tui.mjs';

// Changes made in the terminal go into the admin panel's audit log too: who (the rvmodes wrapper passes the
// machine user) and from where (the SSH client's address).
const term = (action, target = '', detail = '') => audit({ user: process.env.RV_TERMINAL_USER || 'terminal', role: 'box', action, target,
    detail: detail || 'terminal (rv)', ip: process.env.RV_TERMINAL_FROM || 'this machine' });

export const HELP = colorHelp(`Rumbleverse server - terminal admin

  rv menu                              interactive menu
  rv status                            modes, players, memory, supervisor
  rv node                              your server as the backend sees it (review status, versions)
  rv mode <mode> on|off                switch a mode on or off
  rv start|stop|restart <mode|server>  control a mode's servers, or one server (solo-02, custom-01...)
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
  rv custom [servers <0-4|auto> | hidden on|off | allow a,b | end <server> | stop|start|restart <server>]
                                       custom matches on this box
  rv flex [on|off | stop|start|restart [server]]
                                       team modes (Duos / Trios / Squads) share one server

  Modes: ${MODES.map(m => m.key).join(', ')}. A mode can run several servers (RV_COUNTS=solo=4):
  solo-01, solo-02, ... each on its own port.`);

const gb = mb => mb == null ? '-' : `${(mb / 1024).toFixed(1)} GB`;
const up = s => !s ? '-' : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}m`;
const EDITION = { official: c.magenta('official'), private: c.blue('private'), community: c.green('community') };

async function printStatus() {
    const n = ops.nodeInfo();
    console.log(title(`${n.name || 'Rumbleverse server'}`));
    console.log(`  ${EDITION[n.edition] || c.gray(n.edition || '-')}  ${c.gray('·')}  ${n.region || '-'}  ${c.gray('·')}  ${n.publicIp || '-'}  ${c.gray('·')}  ${c.gray(n.nodeId || 'not registered')}`);
    let supText;
    try {
        const sup = await ops.control('state');
        const s = sup.state.state;
        supText = `${s === 'running' ? c.green(`${sym.up} running`) : c.yellow(`${sym.mid} ${s}`)}${sup.state.upSec ? c.gray(` for ${up(sup.state.upSec)}`) : ''}` +
            (sup.state.pendingRestart ? c.yellow('  (restart pending after a supervisor update)') : '');
    } catch (e) { supText = c.red(`${sym.down} ${e.message}`); }
    const zw = ops.pairsInfo();
    const zwText = zw.kind === 'off' || !zw.kind ? c.gray('off') : c.green(zw.kind === 'spare' ? 'warm spare' : zw.kind === 'pairs' ? 'server pairs' : zw.kind);
    console.log(`  ${c.gray('Kit')} ${n.kitVersion || '-'}   ${c.gray('Supervisor')} ${supText}   ${c.gray('Zero Wait')} ${zwText}${zw.pending ? c.yellow(' (change pending)') : ''}`);
    if (zw.warned || zw.reason) console.log(`  ${c.gray(zw.warned || zw.reason)}`);
    let list = [];
    try { list = await ops.instances(); } catch (e) {
        console.log('\n  ' + fail(e.message));
        console.log(c.gray(`  Game ports: ${MODES.map(m => `${m.label} ${modePort(m)}/udp`).join(', ')}`));
        return;
    }
    console.log('');
    const W = [14, 6, 5, 22, 8, 8, 9];
    console.log(c.gray(`  ${pad('MODE', W[0])}${pad('PORT', W[1])}${pad('ON', W[2])}${pad('STATE', W[3])}${pad('PLAYERS', W[4])}${pad('UPTIME', W[5])}${pad('MEMORY', W[6])}RESTARTS/CRASHES`));
    for (const i of list) {
        const players = (i.players ?? 0) > 0 ? c.bold(c.green(String(i.players))) : c.gray('0');
        const rc = `${i.restarts}/${i.crashes > 0 ? c.red(String(i.crashes)) : i.crashes}`;
        const label = i.custom ? `Custom${/-(\d+)$/.exec(i.id)?.[1] > 1 ? ' ' + Number(/-(\d+)$/.exec(i.id)[1]) : ''}` : i.flex ? `${i.label} (flex)` : i.label;
        console.log(`  ${pad(c.bold(label), W[0])}${pad(String(i.port), W[1])}${pad(onOff(i.modeOn), W[2])}${pad(stateText(i.state), W[3])}${pad(players, W[4])}${pad(up(i.uptimeSec), W[5])}${pad(gb(i.rssMb), W[6])}${rc}`);
        if (i.spare) console.log(c.gray(`  ${pad('  + spare', W[0])}${pad(String(i.spare.port), W[1])}${pad('', W[2])}`) + `${pad(stateText(i.spare.state), W[3])}${pad(i.spare.players ? c.bold(c.green(String(i.spare.players))) : c.gray('0'), W[4])}${pad(up(i.spare.uptimeSec), W[5])}${gb(i.spare.rssMb)}`);
    }
    if (zw.kind === 'spare') console.log(c.gray(`  Warm spare ports: ${SPARE_MODE_KEYS.map(k => {
        const m = MODES.find(x => x.key === k);
        return `${m.label} ${sparePort(m)}/udp`;
    }).join(', ')}`));
    const y = ops.system();
    const used = y.memTotalMb ? 1 - y.memAvailMb / y.memTotalMb : 0;
    console.log(`\n  ${c.gray('Memory')} ${bar(used)} ${gb(y.memTotalMb - y.memAvailMb)} of ${gb(y.memTotalMb)} used   ${c.gray('Load')} ${y.load.join(' / ')} ${c.gray(`(${y.cpus} CPUs)`)}` +
        (y.disk ? `   ${c.gray('Disk free')} ${y.disk.freeGb} GB` : ''));
}

async function printNode() {
    const r = await ops.node();
    const nd = r.node || {};
    const st = nd.status || 'unknown';
    const stc = /approved|ok|active/i.test(st) ? c.green(st) : /pending/i.test(st) ? c.yellow(st) : /denied|blocked/i.test(st) ? c.red(st) : st;
    console.log(`  ${pad(c.gray('Review status'), 16)}${stc}${nd.reason || nd.statusReason ? c.gray(`  (${nd.reason || nd.statusReason})`) : ''}`);
    console.log(`  ${pad(c.gray('Server kit'), 16)}${r.localVersion || '-'}${r.latestServerVersion && r.latestServerVersion !== r.localVersion ? c.yellow(`  (newer available: ${r.latestServerVersion})`) : c.green('  up to date')}`);
    if (r.update?.state) console.log(`  ${pad(c.gray('Update'), 16)}${r.update.state}${r.update.message ? ` - ${r.update.message}` : ''}`);
}

const hint = x => x.type === 'int' ? ` (${x.min}-${x.max})` : x.type === 'bool' ? ' (true/false)'
    : x.type === 'choice' ? ` (0-${x.choices.length - 1}: ${x.choices.map((v, i) => `${i} ${v}`).join(', ')})` : '';
// What a setting is now: its value, or the server default when the file does not set it (like the admin panel shows it).
const shownValue = x => {
    const v = x.unset ? x.def : x.value;
    const txt = v === undefined || v === '' ? 'default' : x.type === 'choice' && x.choices[Number(v)] !== undefined ? `${v} (${x.choices[Number(v)]})` : String(v);
    return x.unset ? `${txt} (default)` : txt;
};
// Changed from the default: bold yellow; the default: grey; booleans on/off in green/grey.
const valueText = x => {
    const t = shownValue(x);
    if (x.unset) return c.gray(t);
    if (x.type === 'bool') return /^(true|1|on|yes)$/i.test(String(x.value)) ? c.green(t) : c.yellow(t);
    return c.bold(c.yellow(t));
};

function printSettings(mode) {
    const s = ops.getSettings(mode);
    console.log(heading(`${s.label} settings`) + c.gray(`   (${c.bold(c.yellow('changed'))}${c.gray(' / default)')}`));
    if (s.notice) console.log('  ' + warn(s.notice));
    const line = x => console.log(`  ${pad(c.cyan(x.name), 28)}${pad(valueText(x), 22)}${x.label !== x.name ? c.gray(x.label) : ''}${x.kitOk === false ? c.red(` - needs server kit ${x.minKit}+`) : ''}`);
    s.settings.filter(x => x.group !== 'more').forEach(line);
    const more = s.settings.filter(x => x.group === 'more');
    if (more.length) { console.log('\n  ' + heading('More settings') + c.gray(' (other Server.dll switches)')); more.forEach(line); }
    console.log('\n  ' + info(`Change one: ${cmd(`rv set ${mode} <setting> <value>`)}`) + c.gray('   (empty servers restart at once; --restart = all now, --no-restart = next start)'));
}

// ---- Ports & servers, Custom matches, Team modes (12-03: the admin panel's new windows, on the terminal) ----
async function portsCommand(args) {
    const now = args.includes('--now'), a = args.filter(x => x !== '--now');
    const show = () => {
        const r = ops.portsInfo();
        console.log(heading('Servers and UDP ports'));
        for (const x of r.servers) console.log(`  ${pad(c.bold(x.id), 18)}UDP ${c.cyan(String(x.port))}${x.sparePort !== undefined ? c.gray(`   warm spare UDP ${x.sparePort}`) : ''}`);
    };
    if (!a.length) return show();
    const [what, target, value] = a;
    const body = what === 'servers' ? { counts: { [target]: Number(value) } } : what === 'port' ? { ports: { [target]: Number(value) } }
        : what === 'spare' ? { sparePorts: { [target]: Number(value) } } : null;
    if (!body || !target || value === undefined) throw new Error('usage: rv ports [servers <mode> <1-8> | port <server> <port> | spare <server> <port>] [--now]');
    const r = ops.savePorts(body);
    term('ports and servers', '', `${what} ${target}=${value}${now ? ' (applied now)' : ''} - terminal (rv)`);
    console.log(ok(`Saved: ${r.servers.map(x => `${x.id} ${x.port}${x.sparePort !== undefined ? ` (spare ${x.sparePort})` : ''}`).join(', ')}`));
    if (!now) return console.log(info(`Applies when the box next starts - or run it again with ${cmd('--now')} (every server restarts).`));
    await ops.control('apply-ports'); console.log(ok('Applied - every server restarts on its port now.'));
}
// Custom-match and flex servers, one line each, and Stop / Start / Restart for one of them (12-03). A server stopped
// on purpose stays stopped (the kit no longer starts it again by itself) until Start.
const shortState = i => i.running ? (i.want === 'stopped' ? 'stopping' : 'running') : i.want === 'running' ? 'starting' : 'stopped';
const serverLine = i => `  ${pad(c.bold(i.id), 16)}port ${pad(String(i.port ?? '-'), 7)}${stateText(shortState(i))}${!i.running && i.want !== 'running' && i.held ? c.gray(' (stays stopped until: start)') : ''}${i.players ? c.green(`  ${i.players} player(s)`) : ''}`;
async function serversOf(pick) { return ((await ops.admin('/instances')).instances || []).filter(pick); }
async function serverAction(action, id, list, what) {
    if (!['start', 'stop', 'restart'].includes(action)) return false;
    const i = list.find(x => x.id === id) || (!id && list.length === 1 ? list[0] : null);
    if (!i) throw new Error(`usage: rv ${what} ${action} <server> - one of: ${list.map(x => x.id).join(', ') || '(none on this box)'}`);
    await ops.admin(`/instances/${i.id}/${action}`, 'POST'); term(`${action} server`, i.id);
    console.log(action === 'stop' ? ok(`Stopped ${c.bold(i.id)} - it stays stopped until: ${cmd(`rv ${what} start ${i.id}`)}`) : ok(`${action === 'start' ? 'Starting' : 'Restarting'} ${c.bold(i.id)}.`));
    return true;
}
async function customCommand(args) {
    const [what, value] = args;
    if (await serverAction(what, value, await serversOf(i => i.custom), 'custom')) return;
    if (!what) {
        const r = await ops.admin('/custom');
        console.log(heading('Custom matches') + `   ${c.gray('servers:')} ${c.bold(r.configured === null ? `backend default (${r.backendDefault})` : String(r.count))}${r.hidden ? c.yellow('   hidden from the public list') : ''}`);
        if (r.hidden) console.log(`  ${c.gray('Accounts that can start matches:')} ${(r.allow || []).join(', ') || c.gray('(none)')}`);
        const list = await serversOf(i => i.custom);
        for (const i of list) console.log(serverLine(i));
        if (!list.length) console.log(c.gray('  No custom-match server on this box.'));
        for (const m of r.live || []) console.log(`  ${c.green(sym.up)} ${c.bold(m.instance)}  code ${c.cyan(String(m.code))}  ${m.mode || ''}  ${m.players || 0} player(s)  ${m.started ? c.yellow('in its match') : c.green('waiting')}${m.host ? c.gray(`  by ${m.host}`) : ''}`);
        return console.log(c.gray(`  Change: rv custom servers <0-4|auto> | hidden on|off | allow name1,name2 | end <instance> | stop|start|restart <server>`));
    }
    if (what === 'end') { const r = await ops.admin('/custom/end', 'POST', { instance: String(value || '') }); term('end custom match', String(value || ''));
        return console.log(r.ended?.length ? ok(`Ended: ${r.ended.join(', ')}`) : info('No custom match was running there.')); }
    const body = what === 'servers' ? { count: value === 'auto' ? null : Number(value) } : what === 'hidden' ? { hidden: value === 'on' }
        : what === 'allow' ? { allow: String(value || '').split(',').map(x => x.trim()).filter(Boolean) } : null;
    if (!body) throw new Error('usage: rv custom [servers <0-4|auto> | hidden on|off | allow name1,name2 | end <instance> | stop|start|restart <server>]');
    const r = await ops.admin('/custom', 'POST', body); term('custom matches', '', `${what} ${value ?? ''} - terminal (rv)`);
    console.log(ok(`Custom matches: ${r.count} server(s)${r.hidden ? ', hidden from the public list' : ''}.`));
}
async function flexCommand(args) {
    const flexServers = () => serversOf(i => i.flex || i.id === 'flex-02');
    if (await serverAction(args[0], args[1], await flexServers(), 'flex')) return;
    if (!args[0]) {
        const r = await ops.admin('/flex');
        console.log(heading('Team modes share one server') + `   ${r.on ? c.green(c.bold('ON')) : c.gray('off')}${r.configured === null ? c.gray(` (backend default: ${r.backendDefault ? 'on' : 'off'})`) : ''}${c.gray(` - modes ${(r.modes || []).join(', ')}`)}`);
        if (r.on) for (const i of await flexServers()) console.log(serverLine(i));
        return console.log(c.gray('  Change: rv flex on|off | stop|start|restart [server]'));
    }
    if (!['on', 'off'].includes(args[0])) throw new Error('usage: rv flex [on|off | stop|start|restart [server]]');
    const r = await ops.setFlex(args[0] === 'on'); term('team modes share one server', args[0]);
    console.log(ok(r.message || `Team modes share one server: ${args[0]}`));
}

export async function runCommand(args) {
    const [cmd0, a, b, c3] = args;
    const needSetup = () => { if (!isConfigured()) throw new Error('The server is not set up yet (web UI wizard, or: rv setup).'); };
    switch (cmd0) {
        case 'status': return printStatus();
        case 'node': needSetup(); return printNode();
        case 'mode':
            needSetup();
            if (!['on', 'off'].includes(b)) throw new Error('usage: rv mode <mode> on|off');
            term(`mode ${b}`, a);
            return console.log(ok(ops.setMode(a, b === 'on')));
        case 'start': case 'stop': case 'restart':
            needSetup();
            if (!a) throw new Error(`usage: rv ${cmd0} <mode|server>`);
            await ops.instanceAction(a, cmd0);
            term(`${cmd0} server`, a);
            return console.log(ok(`${cmd0 === 'stop' ? 'Stop' : cmd0 === 'start' ? 'Start' : 'Restart'} sent to ${c.bold(a)}.`));
        case 'restart-all': needSetup(); term('restart all modes'); return console.log(ok(`Restarting: ${(await ops.restartAll()).join(', ') || 'nothing running'}`));
        case 'settings': needSetup(); if (!a) throw new Error('usage: rv settings <mode>'); return printSettings(a);
        case 'set':
            needSetup();
            if (!a || !b || c3 === undefined) throw new Error('usage: rv set <mode> <setting> <value> [--restart | --no-restart]');
            {
                const restart = args.includes('--restart'), restartIfEmpty = !restart && !args.includes('--no-restart');
                term('change settings', a, `${b}=${c3}${restart ? ' (restarted)' : restartIfEmpty ? ' (restart if empty)' : ''} - terminal (rv)`);
                return console.log(ok(await ops.saveSettings(a, { [b]: c3 }, { restart, restartIfEmpty })));
            }
        case 'ports': needSetup(); return portsCommand(args.slice(1));
        case 'custom': needSetup(); return customCommand(args.slice(1));
        case 'flex': needSetup(); return flexCommand(args.slice(1));
        case 'update': needSetup(); term('update server kit'); return console.log(ok((await ops.update()).message || 'Update started.'));
        case 'rollback': needSetup(); term('roll back server kit'); return console.log(ok((await ops.rollback()).message || 'Rollback started.'));
        case 'supervisor':
            needSetup();
            if (!['start', 'stop', 'restart'].includes(a)) throw new Error('usage: rv supervisor start|stop|restart');
            await ops.control(a);
            term(`${a} all servers (supervisor)`);
            return console.log(ok(`Supervisor ${a} done.`));
        case 'leave': needSetup(); term('leave the server list'); return console.log(ok(await ops.leave()));
        case 'logs': return console.log(colorLog(ops.tail(ops.logFile(a || 'supervisor'), Number(b) || 100)) || c.gray('(empty)'));
        case 'help': case '--help': case '-h': return console.log(HELP);
        default: throw new Error(`Unknown command "${cmd0}". Type: rv help`);
    }
}

// Log lines: errors red, warnings yellow, the [tag] cyan, the time grey.
function colorLog(text) {
    if (!text) return text;
    return text.split('\n').map(l => {
        const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s(.*)$/.exec(l);
        let time = '', rest = l;
        if (m) { time = c.gray(m[1]) + ' '; rest = m[2]; }
        rest = rest.replace(/^\[([^\]]+)\]/, (_, t) => c.cyan(`[${t}]`));
        if (/error|failed|crash|exception|fatal/i.test(rest)) rest = c.red(rest);
        else if (/warn|refused|not added|waits|low on memory/i.test(rest)) rest = c.yellow(rest);
        return time + rest;
    }).join('\n');
}

// ---- interactive menu ----
const MENU = [
    ['Servers', [['1', 'Refresh status'], ['2', 'Switch a mode on / off'], ['3', 'Restart a mode'], ['4', 'Stop or start a mode'], ['6', 'Restart all modes'], ['8', 'Stop / start all servers']]],
    ['Settings', [['5', 'Change mode settings'], ['b', 'Zero Wait (no waiting)'], ['c', 'Ports & servers'], ['d', 'Custom matches'], ['e', 'Team modes share a server']]],
    ['This box', [['7', 'Server kit: update / roll back'], ['9', 'Show a log'], ['a', 'Admin panel: owner sign-in'], ['f', 'Leave the server list'], ['0', 'Quit']]],
];
function printMenu() {
    const cols = process.stdout.columns || 80;
    const item = ([k, t]) => `${c.bold(c.cyan(k))}  ${k === '0' ? c.gray(t) : t}`;
    console.log('');
    if (cols >= 104) {   // three columns side by side
        const W = 35, rows = Math.max(...MENU.map(g => g[1].length));
        console.log('  ' + MENU.map(g => pad(heading(g[0].toUpperCase()), W)).join(''));
        for (let r = 0; r < rows; r++) console.log('  ' + MENU.map(g => pad(g[1][r] ? item(g[1][r]) : '', W)).join(''));
    } else {             // narrow terminal: one group under the other, two items per line
        for (const [h, items] of MENU) {
            console.log('  ' + heading(h.toUpperCase()));
            for (let k = 0; k < items.length; k += 2) console.log('  ' + pad(item(items[k]), 38) + (items[k + 1] ? item(items[k + 1]) : ''));
        }
    }
}

export async function menu() {
    if (!process.stdin.isTTY) throw new Error('The menu needs a terminal: podman exec -it <container> rv menu');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.on('close', () => { console.log(''); process.exit(0); });   // Ctrl+D / Ctrl+C: leave quietly
    const ask = async q => (await rl.question(`${c.cyan(sym.ask)} ${q}`)).trim();
    const confirm = async q => (await rl.question(`${c.yellow(sym.warn)} ${c.yellow(q)} ${c.gray('(y/N)')} `)).trim().toLowerCase() === 'y';
    const say = m => console.log('  ' + m);
    const nothing = () => say(c.gray('Nothing changed.'));
    const pickMode = async () => {
        MODES.forEach((m, k) => console.log(`    ${c.bold(c.cyan(String(k + 1)))}  ${m.label}`));
        const n = Number(await ask('Mode number: '));
        return MODES[n - 1]?.key || null;
    };
    const safely = async fn => { try { await fn(); } catch (e) { console.log('\n  ' + fail(e.message)); } };
    for (;;) {
        clear();
        await safely(printStatus);
        printMenu();
        const choice = (await ask(`${c.bold('Choice')}: `)).toLowerCase();
        if (choice === '0' || choice === 'q') break;
        if (choice === '1' || choice === '') continue;
        console.log('');
        await safely(async () => {
            switch (choice) {
                case '2': {
                    const m = await pickMode(); if (!m) return nothing();
                    const on = (await ask('On or off? (on/off): ')).toLowerCase();
                    if (!['on', 'off'].includes(on)) return nothing();
                    term(`mode ${on}`, m);
                    return say(ok(ops.setMode(m, on === 'on')));
                }
                case '3': {
                    const m = await pickMode(); if (!m) return nothing();
                    if (!await confirm(`Restart ${m}? Players on it are disconnected.`)) return nothing();
                    await ops.instanceAction(m, 'restart'); term('restart server', m); return say(ok('Restart sent.'));
                }
                case '4': {
                    const m = await pickMode(); if (!m) return nothing();
                    const what = (await ask('stop or start?: ')).toLowerCase();
                    if (!['stop', 'start'].includes(what)) return nothing();
                    await ops.instanceAction(m, what); term(`${what} server`, m); return say(ok(`${what === 'stop' ? 'Stop' : 'Start'} sent.`));
                }
                case '5': {
                    const m = await pickMode(); if (!m) return nothing();
                    const s = ops.getSettings(m);
                    console.log('\n  ' + heading(`${s.label} settings`) + c.gray(`   (${c.bold(c.yellow('changed'))}${c.gray(' / default)')}`));
                    s.settings.forEach((x, k) => console.log(`  ${c.cyan(String(k + 1).padStart(3))}  ${pad(x.label.slice(0, 52), 54)}${valueText(x)}${x.group === 'more' ? c.gray('  [more]') : ''}`));
                    const n = Number(await ask('Setting number (empty = back): '));
                    const x = s.settings[n - 1]; if (!x) return nothing();
                    const v = await ask(`New value for ${c.bold(x.label)}${c.gray(hint(x))} [${shownValue(x)}]: `);
                    if (v === '') return nothing();
                    // Like the admin panel's Save: the mode's empty servers restart at once, the others after their match.
                    const now = await confirm('Also restart servers WITH players now? Their match ends.');
                    term('change settings', m, `${x.key}=${v}${now ? ' (restarted)' : ' (restart if empty)'} - terminal (rv)`);
                    return say(ok(await ops.saveSettings(m, { [x.key]: v }, { restart: now, restartIfEmpty: !now })));
                }
                case '6':
                    if (!await confirm('Restart every running mode? Players are disconnected.')) return nothing();
                    term('restart all modes');
                    return say(ok(`Restarting: ${(await ops.restartAll()).join(', ') || 'nothing running'}`));
                case '7': {
                    await printNode();
                    const w = (await ask(`${c.cyan('u')} update   ${c.cyan('r')} roll back   ${c.gray('empty = back')}: `)).toLowerCase();
                    if (w === 'u') { term('update server kit'); return say(ok((await ops.update()).message || 'Update started.')); }
                    if (w === 'r' && await confirm('Roll back to the previous kit?'))
                        { term('roll back server kit'); return say(ok((await ops.rollback()).message || 'Rollback started.')); }
                    return nothing();
                }
                case '8': {
                    const w = (await ask(`stop / start / restart ${c.gray('(empty = back)')}: `)).toLowerCase();
                    if (!['stop', 'start', 'restart'].includes(w)) return nothing();
                    if (w !== 'start' && !await confirm(`${w} ALL game servers?`)) return nothing();
                    await ops.control(w); term(`${w} all servers (supervisor)`); return say(ok(`Supervisor ${w} done.`));
                }
                case '9': {
                    const which = (await ask(`Which log? (supervisor, setup, ${MODES.map(m => m.key).join(', ')}) [supervisor]: `)) || 'supervisor';
                    console.log(rule());
                    console.log(colorLog(ops.tail(ops.logFile(which), 60)) || c.gray('(empty)'));
                    return console.log(rule());
                }
                case 'a': {
                    const r = issueOwnerPassword('rv menu');
                    if (r.error) return say(fail(r.error));
                    return console.log(`\n  ${heading('Admin panel - first sign-in')} ${c.yellow(`(works ONCE, until ${r.expires})`)}\n    User name:          ${c.bold(r.user)}\n    One-time password:  ${c.bold(c.green(r.password))}\n  ${c.gray('You then choose your own user name and password. This is not shown again.')}`);
                }
                case 'b': {
                    const z = ops.pairsInfo();
                    say(`${heading('Zero Wait')}: ${z.kind === 'spare' ? c.green('warm spare') : z.kind === 'pairs' ? c.green('server pairs') : c.gray('off')} - on for: ${(z.modes || []).join(', ') || c.gray('no mode')}`);
                    const m = await pickMode(); if (!m) return nothing();
                    const on = (await ask('Zero Wait on or off? (on/off): ')).toLowerCase();
                    if (!['on', 'off'].includes(on)) return nothing();
                    term(`Zero Wait ${on}`, m); return say(ok(ops.setPair(m, on === 'on')));
                }
                case 'c': {
                    await portsCommand([]);
                    const w = (await ask(`${c.cyan('s')} servers per mode   ${c.cyan('p')} a server port   ${c.cyan('w')} a warm spare port   ${c.gray('empty = back')}: `)).toLowerCase();
                    if (!['s', 'p', 'w'].includes(w)) return nothing();
                    const target = w === 's' ? await pickMode() : await ask('Server (e.g. solo-01): '); if (!target) return nothing();
                    const value = await ask(w === 's' ? 'How many servers (1-8): ' : 'UDP port: '); if (!value) return nothing();
                    const now = await confirm('Apply now? Every server restarts (matches end).');
                    return portsCommand([w === 's' ? 'servers' : w === 'p' ? 'port' : 'spare', target, value, ...(now ? ['--now'] : [])]);
                }
                case 'd': {
                    await customCommand([]);
                    const w = (await ask(`${c.cyan('s')} servers   ${c.cyan('h')} hide on/off   ${c.cyan('a')} allowed accounts   ${c.cyan('e')} end a match   ${c.cyan('x')} stop / start a server   ${c.gray('empty = back')}: `)).toLowerCase();
                    if (w === 'x') { const act = (await ask('stop / start / restart: ')).toLowerCase(); return customCommand([act, await ask('Server (e.g. custom-01): ')]); }
                    if (w === 's') return customCommand(['servers', await ask('Custom-match servers (0-4 or auto): ')]);
                    if (w === 'h') return customCommand(['hidden', (await ask('Hide from the public list? (on/off): ')).toLowerCase()]);
                    if (w === 'a') return customCommand(['allow', await ask('Account names, comma separated: ')]);
                    if (w === 'e') return customCommand(['end', await ask('Server (instance): ')]);
                    return nothing();
                }
                case 'e': {
                    await flexCommand([]);
                    const w = (await ask(`on / off / stop / start / restart ${c.gray('(empty = back)')}: `)).toLowerCase();
                    if (['stop', 'start', 'restart'].includes(w)) return flexCommand([w, await ask('Server (empty = the flex server): ')]);
                    return ['on', 'off'].includes(w) ? flexCommand([w]) : nothing();
                }
                case 'f': {
                    const st = ops.nodeInfo();
                    say(warn('This removes the box from the rVclient server list.'));
                    if ((await ask(`Type the node id to confirm (${c.bold(st.nodeId)}): `)) !== st.nodeId) return nothing();
                    term('leave the server list'); return say(ok(await ops.leave()));
                }
                default: return say(fail('Unknown choice.'));
            }
        });
        await rl.question(`\n${c.gray('Press Enter to go back to the menu...')}`);
    }
    rl.close();
}
