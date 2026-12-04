// Small fake Wine trees exercise launch, preparation and cleanup without running Wine.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'rv-wine-split-'));
process.env.RV_DATA = data;
process.env.RV_WINE_SPLIT = 'on';
const { configuredWineIds, createWineSplit, stopWineServers, winePrefixesInUse } = await import('../rootfs/opt/rv/wine-split.mjs');
const { applyMapOnceConfig } = await import('../rootfs/opt/rv/maponce.mjs');
after(() => rmSync(data, { recursive: true, force: true }));

function fixture(options = {}) {
    const dir = mkdtempSync(join(data, 'fixture-')), base = join(dir, 'wine');
    const copied = [], log = [], used = new Set();
    mkdirSync(base);
    writeFileSync(join(base, 'system.reg'), 'original');
    const fake = {
        data: dir, base, version: 'wine-test', inUse: () => used, freeBytes: () => 8 * 1024 ** 3,
        log: line => log.push(line),
        run: async (cmd, args) => {
            if (cmd === 'du') return { stdout: '8\twine\n' };
            if (args[0] === '--help') return { stdout: '--reflink' };
            copied.push(args);
            cpSync(args.at(-2), args.at(-1), { recursive: true, verbatimSymlinks: true });
            return { stdout: '' };
        },
        ...options,
    };
    return { dir, base, copied, log, used, split: createWineSplit(fake), fake };
}

test('prepared launch preserves the caller environment and map-once targets its own prefix', async () => {
    const { split, dir, base } = fixture();
    await split.prepare(['solo-01', 'duos-01']);
    const a = split.launch(['-RVInstance=solo-01'], { cwd: dir, env: { RV_FIXTURE: 'keep' } });
    const b = split.launch(['-RVInstance=duos-01']);
    assert.notEqual(a.prefix, b.prefix);
    assert.notEqual(a.prefix, base);
    assert.deepEqual(a.options, { cwd: dir, env: { RV_FIXTURE: 'keep', WINEPREFIX: a.prefix } });
    assert.equal(b.options.env.WINEPREFIX, b.prefix);
    applyMapOnceConfig(join(dir, 'server.exe'), a.prefix);
    const saves = ['drive_c', 'users', process.env.USER || 'root', 'AppData', 'Local', 'Rumbleverse', 'Saved'];
    const ini = ['Config', 'WindowsClient', 'Engine.ini'];
    assert.match(readFileSync(join(a.prefix, ...saves, ...ini), 'utf8'), /SheikEntry/);
    assert.ok(!existsSync(join(base, ...saves, ...ini)));
    assert.ok(!existsSync(join(b.prefix, ...saves, ...ini)));
});

test('shared fallback for invalid and missing ids, with background preparation for next start', async () => {
    const { split, base, copied, log } = fixture();
    const opts = { env: { RV_FIXTURE: 'keep' } };
    assert.equal(split.launch([], opts).options, opts);
    assert.equal(split.launch(['-RVInstance=../invalid'], opts).prefix, base);
    assert.equal(split.launch(['-RVInstance=custom-01'], opts).prefix, base);
    assert.equal(split.launch(['-RVInstance=custom-01'], opts).prefix, base);
    assert.equal(copied.length, 0, 'launch did no synchronous copying');
    await split.prepare(['custom-01']);
    assert.equal(copied.length, 1);
    assert.equal(log.filter(l => l.includes('prefix not ready')).length, 1);
    assert.notEqual(split.launch(['-RVInstance=custom-01'], opts).prefix, base);
    process.env.RV_WINE_SPLIT = 'off';
    try { assert.equal(split.launch(['-RVInstance=custom-01'], opts).options, opts); }
    finally { process.env.RV_WINE_SPLIT = 'on'; }
});

test('prefixes are published from a temporary copy, relink logs, and refresh only when unused', async () => {
    const { split, dir, base, used, fake, copied } = fixture();
    await split.prepare(['solo-01']);
    const prefix = split.ready('solo-01');
    const logs = join(prefix, 'drive_c', 'users', userInfo().username, 'AppData', 'Local', 'Rumbleverse', 'Saved', 'Logs');
    assert.equal(readlinkSync(logs), join(data, 'logs', 'game'));
    assert.match(copied[0].at(-1), /\.prepare-/);
    assert.deepEqual(readdirSync(join(dir, 'wine-split')), ['solo-01']);
    used.add(prefix);
    writeFileSync(join(base, 'system.reg'), 'new registry size');
    const after = createWineSplit({ ...fake, version: 'wine-next' });
    assert.equal(after.ready('solo-01'), '');
    await after.prepare(['solo-01']);
    assert.equal(readFileSync(join(prefix, 'system.reg'), 'utf8'), 'original');
    used.delete(prefix);
    await after.prepare(['solo-01']);
    assert.equal(after.ready('solo-01'), prefix);
    assert.equal(readFileSync(join(prefix, 'system.reg'), 'utf8'), 'new registry size');
});

test('disk guard, startup pruning and prefix-specific wineserver cleanup', async () => {
    const low = fixture({ freeBytes: () => 1 });
    await low.split.prepare(['solo-01', 'duos-01']);
    assert.equal(low.copied.length, 0);
    assert.equal(low.log.filter(l => l.includes('insufficient disk space')).length, 1);
    const { split, used, dir, base } = fixture();
    await split.prepare(['solo-01', 'duos-01', 'obsolete']);
    const proc = join(dir, 'proc');
    const duos = split.ready('duos-01');
    mkdirSync(join(proc, '123'), { recursive: true });
    writeFileSync(join(proc, '123', 'environ'), `OTHER=value\0WINEPREFIX=${duos}\0`);
    for (const path of winePrefixesInUse(proc)) used.add(path);
    await split.prune(new Set(['solo-01']));
    assert.deepEqual(split.ids().sort(), ['duos-01', 'solo-01']);
    const calls = [];
    stopWineServers([base, ...split.prefixes(), duos], (cmd, args, opts) => {
        assert.equal(cmd, 'wineserver');
        assert.deepEqual(args, ['-k']);
        assert.ok(opts.timeout > 0);
        calls.push(opts.env.WINEPREFIX);
    });
    assert.deepEqual(calls, [base, duos, split.ready('solo-01')]);
    const config = join(dir, 'ds-instances.json');
    writeFileSync(config, JSON.stringify({ instances: [{ id: 'solo-01', gameMode: 1 }, { id: 'playground-01', gameMode: 0 }], customMatch: 1 }));
    assert.deepEqual([...configuredWineIds(config)], ['solo-01', 'playground-01', 'solo-01-spare', 'custom-01']);
});

test('a shared-prefix registry rewrite (fallback start) keeps prepared prefixes current; a new generation or Wine does not', async () => {
    const { split, base, fake } = fixture();
    await split.prepare(['solo-01']);
    const prefix = split.ready('solo-01');
    assert.ok(prefix);
    assert.ok(readFileSync(join(base, '.rv-generation'), 'utf8').trim(), 'generation written on the first preparation');
    // A Custom server's first start ran in the shared prefix and Wine rewrote system.reg.
    writeFileSync(join(base, 'system.reg'), 'rewritten by a fallback start - another size');
    assert.equal(split.ready('solo-01'), prefix, 'still current');
    assert.equal(createWineSplit({ ...fake }).ready('solo-01'), prefix, 'a new manager/shim sees it current too');
    assert.equal(createWineSplit({ ...fake, version: 'wine-next' }).ready('solo-01'), '', 'a new Wine makes it stale');
    writeFileSync(join(base, '.rv-generation'), 'a rebuilt shared prefix\n');
    assert.equal(split.ready('solo-01'), '', 'a new shared prefix (new generation) makes it stale');
});

test('a copy taken while the shared registry changed is thrown away and not published', async () => {
    const f = fixture();
    const torn = createWineSplit({ ...f.fake, run: async (cmd, args) => {
        const r = await f.fake.run(cmd, args);
        if (cmd === 'cp' && args[0] === '-a') writeFileSync(join(f.base, 'system.reg'), 'changed mid-copy!');
        return r;
    } });
    await torn.prepare(['solo-01']);
    assert.equal(torn.ready('solo-01'), '');
    assert.ok(f.log.some(l => l.includes('changed during the copy')));
    assert.deepEqual(readdirSync(join(f.dir, 'wine-split')).filter(n => n.startsWith('.prepare-')), [], 'staging removed');
    await torn.prepare(['duos-01']);   // registry stable now? the fake rewrites it on every copy - so still refused
    assert.equal(torn.ready('duos-01'), '');
    await f.split.prepare(['solo-01']);
    assert.ok(f.split.ready('solo-01'), 'a later clean copy is published');
});

test('unfinished staging folders are removed at start, except one a running game still uses', async () => {
    const { split, dir, used } = fixture();
    const root = join(dir, 'wine-split');
    mkdirSync(join(root, '.prepare-dead', 'previous'), { recursive: true });
    writeFileSync(join(root, '.prepare-dead', 'previous', 'system.reg'), 'x');
    mkdirSync(join(root, '.prepare-busy', 'previous'), { recursive: true });
    used.add(join(root, '.prepare-busy', 'previous'));
    await split.prepare(['solo-01']);
    assert.equal(await split.cleanStaging(), 1);
    const left = readdirSync(root).sort();
    assert.deepEqual(left, ['.prepare-busy', 'solo-01']);
    assert.deepEqual(split.ids(), ['solo-01'], 'staging folders are never taken for instances');
});
