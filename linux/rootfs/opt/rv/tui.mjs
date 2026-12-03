// Terminal look for rv / rvmodes (12-03): colours, symbols, padding that ignores colour codes, a memory bar.
// Colour only on a real terminal (rvmodes runs the container with -it); piped output, logs and NO_COLOR stay plain text.
// FORCE_COLOR=1 turns it on anyway, RV_ASCII=1 swaps the symbols for plain ASCII (very old consoles).
const env = process.env;
export const colorOn = env.FORCE_COLOR && env.FORCE_COLOR !== '0' ? true
    : !!process.stdout.isTTY && !('NO_COLOR' in env) && env.TERM !== 'dumb';
const wrap = (a, b) => s => colorOn ? `\x1b[${a}m${s}\x1b[${b}m` : String(s);
export const c = {
    bold: wrap(1, 22), dim: wrap(2, 22), italic: wrap(3, 23), under: wrap(4, 24),
    red: wrap(31, 39), green: wrap(32, 39), yellow: wrap(33, 39), blue: wrap(34, 39),
    magenta: wrap(35, 39), cyan: wrap(36, 39), gray: wrap(90, 39), white: wrap(97, 39),
};
const ascii = env.RV_ASCII === '1';
export const sym = ascii
    ? { ok: '+', fail: 'x', warn: '!', info: '>', ask: '?', up: '*', mid: '~', off: 'o', down: 'x', h: '-', tl: '+', tr: '+', bl: '+', br: '+', v: '|', full: '#', empty: '.' }
    : { ok: '✔', fail: '✖', warn: '⚠', info: '›', ask: '?', up: '●', mid: '●', off: '○', down: '✖', h: '─', tl: '╭', tr: '╮', bl: '╰', br: '╯', v: '│', full: '█', empty: '░' };

export const strip = s => String(s).replace(/\x1b\[[0-9;]*m/g, '');
export const width = s => [...strip(s)].length;
export const pad = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));
export const padStart = (s, n) => ' '.repeat(Math.max(0, n - width(s))) + s;

// One-line results: ok('Saved'), fail('...'), warn('...'), info('...').
export const ok = m => `${c.green(sym.ok)} ${m}`;
export const fail = m => `${c.red(sym.fail)} ${c.red(m)}`;
export const warn = m => `${c.yellow(sym.warn)} ${c.yellow(m)}`;
export const info = m => `${c.cyan(sym.info)} ${m}`;
export const cmd = s => c.cyan(s);   // a command to type

// A server state (ops.stateLabel or the short states of the custom / flex lists) with its colour and symbol.
export function stateText(label) {
    const l = String(label || '');
    if (/^UP$|^running$/i.test(l)) return c.green(`${sym.up} ${l}`);
    if (/not joinable|BOOTING|RESTARTING|CLOSING|starting|stopping/i.test(l)) return c.yellow(`${sym.mid} ${l}`);
    if (/^DOWN/i.test(l)) return c.red(`${sym.down} ${l}`);
    return c.gray(`${sym.off} ${l}`);   // OFF, STOPPED, stopped
}
export const onOff = v => v ? c.green('on') : c.gray('off');

// [██████░░░░] coloured by how full it is.
export function bar(frac, n = 20) {
    const f = Math.max(0, Math.min(1, Number(frac) || 0)), k = Math.round(f * n);
    const paint = f < 0.7 ? c.green : f < 0.9 ? c.yellow : c.red;
    return `${paint(sym.full.repeat(k))}${c.gray(sym.empty.repeat(n - k))}`;
}

// A framed title line: ╭─ Rumbleverse server ───────╮
export function title(text, n = Math.min(96, process.stdout.columns || 80) - 2) {
    const inner = ` ${text} `;
    return c.cyan(`${sym.tl}${sym.h}`) + c.bold(inner) + c.cyan(sym.h.repeat(Math.max(2, n - width(inner) - 1)) + sym.tr);
}
export const rule = (n = Math.min(96, process.stdout.columns || 80)) => c.gray(sym.h.repeat(n));

// Parts of one status line, side by side while they fit the terminal; a part that would not fit starts a new,
// indented line - so a narrow window (a split pane) never breaks a value in the middle. Empty parts are skipped.
export function fit(parts, indent = '  ', sep = '   ', cols = (process.stdout.columns || 100) - 1) {
    const lines = [];
    let cur = '';
    for (const p of parts.filter(Boolean)) {
        if (!cur) cur = indent + p;
        else if (width(cur) + sep.length + width(p) <= cols) cur += sep + p;
        else { lines.push(cur); cur = indent + '  ' + p; }
    }
    if (cur) lines.push(cur);
    return lines.join('\n');
}
export const heading = s => c.bold(c.cyan(s));

export function clear() { if (colorOn) process.stdout.write('\x1b[2J\x1b[3J\x1b[H'); }

// Help text: the command part of each "  rv ..." line in cyan, the description as it is.
export function colorHelp(text) {
    if (!colorOn) return text;
    return text.split('\n').map((l, i) => {
        if (i === 0) return c.bold(l);
        const m = /^(\s{2}rv .*?)(\s{2,}.*)?$/.exec(l);
        return m ? cmd(m[1]) + (m[2] || '') : /^\s+Modes:|^\s+solo-01/.test(l) ? c.dim(l) : l;
    }).join('\n');
}
