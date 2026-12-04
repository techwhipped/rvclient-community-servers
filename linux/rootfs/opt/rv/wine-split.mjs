// Prepares isolated Wine prefixes for supervisor instances without blocking their launch.
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, statfsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, sep } from 'node:path';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import { DATA, LOGS, readJson } from './lib.mjs';

const exec = promisify(execFile);
const valid = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(id);
const reserve = 2 * 1024 ** 3;
export const wineSplitEnabled = () => process.env.RV_WINE_SPLIT === 'on';
export const sharedWinePrefix = () => process.env.WINEPREFIX || join(DATA, 'wine');

// The shared prefix's generation: a random id written once (setup.mjs ensureWinePrefix, or the first preparation).
// A prepared prefix is current when its stamp names the same Wine version AND generation. The registry file's
// size/mtime is NOT part of it: Wine rewrites system.reg whenever a server runs in the shared prefix (a fallback
// start of a new Custom/Flex server), and that must not mark every prepared prefix stale at once.
export const GENERATION_FILE = '.rv-generation';
export function wineGeneration(base = sharedWinePrefix()) {
    try { return readFileSync(join(base, GENERATION_FILE), 'utf8').trim(); } catch { return ''; }
}
export async function ensureWineGeneration(base = sharedWinePrefix()) {
    const now = wineGeneration(base);
    if (now) return now;
    const id = randomUUID();
    await writeFile(join(base, GENERATION_FILE), `${id}\n`, { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    return wineGeneration(base);
}

export async function linkGameLogs(prefix) {
    const saved = join(prefix, 'drive_c', 'users', userInfo().username, 'AppData', 'Local', 'Rumbleverse', 'Saved');
    const path = join(saved, 'Logs'), target = join(LOGS, 'game');
    await mkdir(target, { recursive: true });
    await mkdir(saved, { recursive: true });
    const entry = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (entry?.isSymbolicLink() && await readlink(path) === target) return;
    if (entry) await rm(path, { recursive: true, force: true });
    await symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir');
}

export function winePrefixesInUse(proc = '/proc') {
    const inUse = new Set();
    for (const pid of readdirSync(proc).filter(p => /^\d+$/.test(p))) {
        try {
            for (const v of readFileSync(join(proc, pid, 'environ'), 'utf8').split('\0'))
                if (v.startsWith('WINEPREFIX=')) inUse.add(v.slice('WINEPREFIX='.length));
        } catch (e) {
            // A process can exit mid-scan. For any other error the caller must leave prefixes alone.
            if (!['ENOENT', 'ESRCH'].includes(e.code)) throw e;
        }
    }
    return inUse;
}

export function createWineSplit({ data = DATA, base = sharedWinePrefix(), version,
    run = exec, inUse = winePrefixesInUse, linkLogs = linkGameLogs,
    freeBytes = dir => { const disk = statfsSync(dir); return disk.bavail * disk.bsize; },
    log = console.log } = {}) {
    const root = join(data, 'wine-split');
    const prefix = id => join(root, id, 'wine');
    const pending = new Map();
    let queue = Promise.resolve(), diskWarned = false;
    const stamp = () => {
        const gen = wineGeneration(base);
        return version && gen ? JSON.stringify([version, gen]) : '';
    };
    // Only to notice the shared registry changing WHILE it is copied (a torn copy is thrown away).
    const regState = () => { const reg = statSync(join(base, 'system.reg')); return `${reg.size}:${reg.mtimeMs}`; };
    function ready(id) {
        if (!valid(id)) return '';
        try {
            const dest = prefix(id), expected = stamp();
            return expected && existsSync(join(dest, 'system.reg')) && readFileSync(join(dest, '.rv-template'), 'utf8') === expected ? dest : '';
        } catch { return ''; }
    }
    function ids() {
        if (!existsSync(root)) return [];
        return readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && valid(d.name)).map(d => d.name);
    }
    async function prepareBatch(ids) {
        if (!version) return;
        await ensureWineGeneration(base);
        const missing = [...new Set(ids)].filter(id => valid(id) && !ready(id));
        if (!missing.length) return;
        const size = Number((await run('du', ['-sk', base])).stdout.trim().split(/\s+/)[0]) * 1024;
        if (!(size > 0)) throw new Error('could not measure shared prefix size');
        await mkdir(root, { recursive: true });
        if (freeBytes(root) < missing.length * size + reserve) {
            if (!diskWarned) log('[wine-split] insufficient disk space for the requested prefixes and 2 GiB reserve; using the shared prefix where needed');
            diskWarned = true;
            return;
        }
        diskWarned = false;
        const help = await run('cp', ['--help']).catch(e => ({ stdout: e.stdout || '', stderr: e.stderr || '' }));
        const reflink = (help.stdout + (help.stderr || '')).includes('--reflink');
        for (const id of missing) {
            const dest = prefix(id);
            if (inUse().has(dest)) continue;
            const expected = stamp(), regBefore = regState();
            const temp = await mkdtemp(join(root, '.prepare-'));
            const copy = join(temp, 'wine'), old = join(temp, 'previous');
            try {
                await run('cp', ['-a', ...(reflink ? ['--reflink=auto'] : []), base, copy]);
                if (!existsSync(join(copy, 'system.reg')) || stamp() !== expected || regState() !== regBefore || inUse().has(dest)) {
                    if (regState() !== regBefore) log(`[wine-split] ${id}: the shared registry changed during the copy - trying again at the next start`);
                    continue;
                }
                await linkLogs(copy);
                await writeFile(join(copy, '.rv-template'), expected);
                if (stamp() !== expected || inUse().has(dest)) continue;
                await mkdir(join(root, id), { recursive: true });
                if (existsSync(dest)) await rename(dest, old);
                try { await rename(copy, dest); }
                catch (e) {
                    if (existsSync(old)) {
                        try { await rename(old, dest); }
                        catch { log(`[wine-split] ${id}: previous prefix preserved at ${old}`); throw e; }
                    }
                    throw e;
                }
                await rm(old, { recursive: true, force: true });
            } catch (e) {
                log(`[wine-split] ${id}: prefix preparation failed: ${e.message}`);
            } finally {
                if (!existsSync(old)) await rm(temp, { recursive: true, force: true });
            }
        }
    }
    function prepare(ids) {
        const task = queue.then(() => prepareBatch(ids));
        queue = task.catch(e => log(`[wine-split] preparation skipped: ${e.message}`));
        return queue;
    }
    function launch(args, options) {
        if (!wineSplitEnabled()) return { options, prefix: undefined };
        const arg = args.find(a => typeof a === 'string' && a.startsWith('-RVInstance='));
        if (!arg) return { options, prefix: undefined };
        const id = arg.slice('-RVInstance='.length);
        const withPrefix = path => ({ options: { ...options, env: { ...(options?.env ?? process.env), WINEPREFIX: path } }, prefix: path });
        if (!valid(id)) {
            log('[wine-split] invalid instance id; using the shared prefix');
            return withPrefix(base);
        }
        const dest = ready(id);
        if (dest) return withPrefix(dest);
        if (!pending.has(id)) {
            log(`[wine-split] ${id}: prefix not ready - shared prefix this start`);
            pending.set(id, prepare([id]).finally(() => pending.delete(id)));
        }
        return withPrefix(base);
    }
    // Staging folders (.prepare-*) left by a process that died mid-copy or between the two renames - each can hold a
    // full prefix. Only called while nothing prepares (the manager, before it starts the supervisor), and a folder
    // a running game still uses (its prefix was the "previous" one) is left alone.
    async function cleanStaging() {
        if (!existsSync(root)) return 0;
        const used = [...inUse()];
        let n = 0;
        for (const e of await readdir(root, { withFileTypes: true })) {
            if (!e.isDirectory() || !e.name.startsWith('.prepare-')) continue;
            const dir = join(root, e.name);
            if (used.some(p => p === dir || p.startsWith(dir + sep))) continue;
            await rm(dir, { recursive: true, force: true });
            n++;
        }
        if (n) log(`[wine-split] removed ${n} unfinished preparation folder(s)`);
        return n;
    }
    async function prune(keep) {
        for (const id of ids()) {
            if (keep.has(id) || inUse().has(prefix(id))) continue;
            await rm(join(root, id), { recursive: true, force: true });
        }
    }
    return { prepare, ready, launch, prune, cleanStaging, ids, prefixes: () => ids().map(prefix).filter(p => existsSync(join(p, 'system.reg'))) };
}

// Include declared and previously prepared dynamic instances the kit can start again.
export function configuredWineIds(file, existing = []) {
    const cfg = readJson(file);
    if (!cfg || !Array.isArray(cfg.instances)) return null;
    const definitions = [...(cfg.instances || []), ...(cfg._moreModesLater || [])];
    const declared = definitions.map(d => d.id).filter(valid);
    const ids = new Set(declared);
    if (cfg.warmSpare !== false)
        for (const def of definitions)
            if (valid(def.id) && !def.spareOf && [1, 2, 3, 4].includes(Number(def.gameMode)) && !def.id.endsWith('-spare'))
                ids.add(def.id + '-spare');
    const customCount = cfg.customMatch === undefined ? 0 : Math.max(0, Math.min(8, Math.floor(Number(cfg.customMatch) || 0)));
    for (let i = 1; i <= customCount; i++) ids.add(`custom-0${i}`);
    for (const id of existing) if (id === 'snowball-01' || (id === 'flex-02' && cfg.flexServer !== false)
        || (/^custom-0[1-8]$/.test(id) && cfg.customMatch === undefined)) ids.add(id);
    return ids;
}

export function stopWineServers(prefixes, run = spawnSync) {
    for (const prefix of new Set(prefixes)) {
        try { run('wineserver', ['-k'], { env: { ...process.env, WINEPREFIX: prefix }, stdio: 'ignore', timeout: 3000 }); }
        catch { /* missing or already stopped */ }
    }
}

export function pairWinePrefixes() {
    const swap = join(DATA, 'swap');
    if (!existsSync(swap)) return [];
    return readdirSync(swap, { withFileTypes: true })
        .filter(d => d.isDirectory() && valid(d.name) && /^.+-[ab]$/.test(d.name))
        .map(d => join(swap, d.name, 'wine'))
        .filter(p => existsSync(join(p, 'system.reg')));
}
