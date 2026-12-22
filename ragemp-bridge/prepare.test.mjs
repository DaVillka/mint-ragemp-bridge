import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { test } from 'node:test';
import { prepareResource, renderClient } from './prepare.mjs';
import { installClientTimers } from './client.js';

test('RPC detection preserves the client hash shorthand for other resources and supports packed modules', () => {
    const hidden = (files, options) => renderClient(files, options).includes('clientJoaat: false');
    assert.equal(hidden(['index.js', 'shared/rage-rpc.min.js']), true);
    assert.equal(hidden(['node_modules/rage-rpc/dist/index.js']), true);
    assert.equal(hidden(['index.js', 'my-rage-rpc.js']), false);
    assert.equal(hidden(['main.js'], { clientJoaat: false }), true);
    assert.equal(hidden(['rage-rpc.js'], { clientJoaat: true }), false);
});
test('migrateWait touches only named prepared modules, leaving the source intact', () => fixture(async (root, write) => {
    const module = 'mp.events.add("ready",()=>{while(!mp.game.streaming.hasAnimDictLoaded("idle")) mp.game.wait(0);});';
    const src = await write('gamemode/client_packages/index.js', module);
    await write('gamemode/client_packages/lib/other.js', module);
    await write('bridge.config.json', JSON.stringify({ migrateWait: ['index.js'] }));
    const result = await prepareResource(root);
    assert.deepEqual(result.waits, [{ name: 'index.js', migrated: 1, remaining: 0 }]);
    assert.equal(await readFile(src, 'utf8'), module);
    assert.equal(await readFile(join(root, 'prepared/client_packages/lib/other.js'), 'utf8'), module);
    assert.match(await readFile(join(root, 'prepared/client_packages/index.js'), 'utf8'), /await mp.game.waitAsync/);
    await prepareResource(root, { check: true });
    await write('bridge.config.json', JSON.stringify({ migrateWait: ['missing.js'] }));
    await assert.rejects(prepareResource(root), /Missing migrateWait/);
}));

test('an author can package GTA assets separately without removing originals or nested browser assets', () => fixture(async (root, write) => {
    const archive = 'game_resources/x64/scaleform.rpf';
    const file = await write('gamemode/client_packages/' + archive, 'asset');
    await write('gamemode/client_packages/ui/game_resources/icon.png', 'icon');
    const prepared = join(root, 'prepared/client_packages');
    await prepareResource(root);
    assert.equal(await readFile(join(prepared, archive), 'utf8'), 'asset');
    await write('bridge.config.json', JSON.stringify({ separateGameResources: true }));
    await assert.rejects(prepareResource(root, { check: true }), /Stale/);
    await prepareResource(root);
    await prepareResource(root, { check: true });
    assert.equal(await readFile(file, 'utf8'), 'asset');
    await assert.rejects(lstat(join(prepared, archive)), { code: 'ENOENT' });
    assert.equal(await readFile(join(prepared, 'ui/game_resources/icon.png'), 'utf8'), 'icon');
}));

test('missionTrains requires an explicit configuration and carriage models', () => fixture(async (root, write) => {
    const configure = data => write('bridge.config.json', JSON.stringify({ missionTrains: data }));
    const config = { name: 'testTrain', models: ['engine', 'freight'] };
    await configure({ 8: config });
    await prepareResource(root);
    assert.match(await readFile(join(root, 'prepared/client.js'), 'utf8'), /missionTrains: .*testTrain/);
    for (const invalid of [{ 256: config }, { 8: { ...config, models: [] } }, { 8: undefined, 2: false }]) {
        await configure(invalid);
        await assert.rejects(prepareResource(root), /missionTrains/);
    }
}));

test('browserPages only targets existing packaged HTML', async () => fixture(async (root, write) => {
    const map = page => write('bridge.config.json', JSON.stringify({ browserPages: { 'https://audio.example/': page } }));
    await map('ui/index.html');
    await prepareResource(root);
    assert.match(await readFile(join(root, 'prepared/client.js'), 'utf8'), /browserPages: .*ui\/index\.html/);
    for (const name of ['../private.html', '/other.html', 'https://host/audio.html', 'ui/page.js']) {
        await map(name);
        await assert.rejects(prepareResource(root), /browserPages/);
    }
    await map('ui/missing.html');
    await assert.rejects(prepareResource(root), /Missing local browser page/);
}));

const bridgeRoot = dirname(fileURLToPath(import.meta.url));
const clientBridgeFiles = [
    'nametags.js', 'label-occlusion.js',
    'game-audio.js', 'game-hud.js', 'game-physics.js', 'game-world.js', 'platform-client.js',
    'browser-rpc.js', 'cameras.js', 'cef.js', 'chat-client.js', 'client.js', 'commonjs.js', 'dummies.js', 'entities.js',
    'invoker.js', 'native-aliases.generated.js', 'native-api.js', 'native-map.generated.js',
    'raycasting.js', 'shared.js', 'voice-client.js', 'world-client.js',
];
const chatAssets = ['chat/index.html', 'chat/app.js', 'chat/style.css', 'screenshot/index.html', 'screenshot/viewer.js'];
const serverSecret = 'SERVER_SECRET_MUST_STAY_PRIVATE_723';
const clientEntry = `
    if (!mp.testBridge) throw new Error('mp was not installed before the gamemode');
    globalThis.__mintPrepareFixtureExecuted = true;
    mp.loaded.push(require('lib/value'), require('./lib/config.json').answer);
    if (require('mint-client') !== require('alt-client')) throw new Error('host alias mismatch');
    if (global !== globalThis) throw new Error('missing global alias');
`;

async function fixture(run) {
    const root = await mkdtemp(join(tmpdir(), 'mint-prepare-test-'));
    const write = async (name, contents) => {
        const target = join(root, name);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, contents);
        return target;
    };
    try {
        for (const entry of await readdir(bridgeRoot, { withFileTypes: true })) {
            if (entry.isFile() && (entry.name.endsWith('.js') || ['resource.toml', 'package.json'].includes(entry.name))) {
                await copyFile(join(bridgeRoot, entry.name), join(root, entry.name));
            }
        }
        for (const name of chatAssets) await write(name, await readFile(join(bridgeRoot, name)));
        await write('gamemode/client_packages/index.js', clientEntry);
        await write('gamemode/client_packages/lib/value.cjs', 'module.exports = 7;');
        await write('gamemode/client_packages/lib/config.json', '{"answer":42}');
        await write('gamemode/client_packages/ui/index.html', '<!DOCTYPE html>\n<html><head><script type="module" src="package://ui/page.js"></script></head><body></body></html>');
        await write('gamemode/client_packages/ui/page.js', 'export default { image: "package://ui/pixel.bin", element: document.body };');
        await write('gamemode/client_packages/ui/style.css', 'body { background: url("package://ui/pixel.bin"); }');
        await write('gamemode/client_packages/ui/pixel.bin', Buffer.from([0, 255, 1, 128]));
        await write('gamemode/client_packages/.env', 'HIDDEN_CLIENT_SECRET');
        await write('gamemode/packages/main/index.js', `throw new Error('${serverSecret}');`);
        await write('gamemode/packages/main/private.json', JSON.stringify({ secret: serverSecret }));
        return await run(root, write);
    } finally {
        // Only remove the exact fresh fixture, never a caller path or a substituted link.
        assert.equal(dirname(resolve(root)), resolve(tmpdir()));
        assert.ok(basename(root).startsWith('mint-prepare-test-'));
        assert.ok(!(await lstat(root)).isSymbolicLink());
        await rm(root, { recursive: true, force: true });
    }
}

async function allowlist(root) {
    const manifest = await readFile(join(root, 'resource.toml'), 'utf8');
    const section = manifest.match(/# BEGIN GENERATED CLIENT FILES\s+client_files = \[([\s\S]*?)\]\s+# END GENERATED CLIENT FILES/);
    assert.ok(section, 'the manifest contains one explicit generated client allowlist');
    return JSON.parse(`[${section[1].replace(/,\s*$/, '')}]`);
}

async function bootPreparedClient(root, { failure, preinstalled, valid = true, entry = 'prepared/client.js',
    packageRoot = 'prepared/client_packages', globals = {} } = {}) {
    const published = new Set(await allowlist(root));
    const reads = [];
    const mint = { File: { read(name) {
        assert.ok(published.has(name), `Host file reads require an allowlisted file: ${name}`);
        reads.push(name);
        return readFileSync(join(root, name), 'utf8');
    } } };
    const timers = [];
    const cleared = [];
    const ticks = [];
    mint.Player = { local: { valid } };
    mint.everyTick = callback => { ticks.push(callback); return ticks.length; };
    mint.clearEveryTick = id => { cleared.push(['clearEveryTick', id]); };
    for (const name of ['setTimeout', 'setInterval']) {
        mint[name] = (callback, delay, ...args) => {
            timers.push({ name, callback, delay, args });
            return timers.length;
        };
    }
    for (const name of ['clearTimeout', 'clearInterval']) mint[name] = id => { cleared.push([name, id]); return true; };
    const loaded = [];
    let created = 0;
    let disposed = 0;
    const sandbox = {
        ...globals,
        mint, shared: {}, natives: {},
        installClientTimers: host => installClientTimers(host, sandbox),
        createClientBridge(host, natives, options) {
            assert.equal(host, mint);
            if (entry === 'prepared/client.js') assert.equal(options.packageRoot, packageRoot);
            created++;
            return { testBridge: true, loaded, dispose() { disposed++; if (failure) throw new Error('cleanup error'); } };
        },
    };
    if (preinstalled !== undefined) sandbox.mp = preinstalled;
    const context = createContext(sandbox);
    const loader = await readFile(join(root, 'commonjs.js'), 'utf8');
    assert.equal((loader.match(/^export function createCommonJsRequire\(/gm) ?? []).length, 1);
    runInContext(loader.replace(/^export function createCommonJsRequire\(/m, 'function createCommonJsRequire('), context);
    const client = await readFile(join(root, entry), 'utf8');
    // Only remove this generator's known static import lines; this is not an ESM transpiler.
    const executable = client.replace(/^import (?:\* as (?:mint|shared|natives) from '(?:mint-client|mint-shared|natives)'|\{ (?:createClientBridge, installClientTimers|createCommonJsRequire) \} from '\.\.?\/(?:client|commonjs)\.js');\r?\n/gm, '')
        .replace(/^export default mp;\r?\n/gm, '');
    assert.ok(!/^import /m.test(executable));
    let error;
    try { runInContext(executable, context, { filename: 'prepared/client.js' }); }
    catch (caught) { error = caught; }
    return { sandbox, loaded, reads, get created() { return created; }, get disposed() { return disposed; }, error, timers, cleared, ticks };
}

test('prepared client waits for local player validity and starts the bridge and gamemode exactly once', async () => fixture(async root => {
    await prepareResource(root);
    const boot = await bootPreparedClient(root, { valid: false });
    assert.equal(boot.error, undefined);
    assert.equal(boot.created, 0);
    assert.deepEqual(boot.reads, []);
    assert.equal(boot.sandbox.mp, undefined);
    assert.equal(boot.ticks.length, 1);
    boot.ticks[0]();
    assert.equal(boot.created, 0);
    boot.sandbox.mint.Player.local.valid = true;
    boot.ticks[0]();
    assert.equal(boot.created, 1);
    assert.deepEqual(boot.loaded, [7, 42]);
    assert.deepEqual(boot.cleared, [['clearEveryTick', 1]]);
    boot.ticks[0]();
    assert.equal(boot.created, 1);
    assert.deepEqual(boot.loaded, [7, 42]);

    const ready = await bootPreparedClient(root);
    assert.equal(ready.error, undefined);
    assert.equal(ready.created, 1);
    assert.deepEqual(ready.loaded, [7, 42]);
    assert.deepEqual(ready.ticks, []);
}));

test('both client entrypoints install missing resource timers, preserve globals and forward callback arguments', async () => fixture(async (root, write) => {
    await write('gamemode/client_packages/index.js', `
        globalThis.timeoutId = setTimeout((a, b) => { globalThis.timerResult = a + b; }, undefined, 3, 4);
        globalThis.intervalId = setInterval(() => {}, 25);
        clearTimeout(timeoutId);
        clearInterval(intervalId);
    `);
    await prepareResource(root);
    const boot = await bootPreparedClient(root);
    assert.equal(boot.error, undefined);
    assert.deepEqual(boot.timers.map(({ name, delay, args }) => [name, delay, args]), [
        ['setTimeout', 0, [3, 4]], ['setInterval', 25, []],
    ]);
    boot.timers[0].callback(...boot.timers[0].args);
    assert.equal(boot.sandbox.timerResult, 7);
    assert.deepEqual(boot.cleared, [['clearTimeout', 1], ['clearInterval', 2]]);

    const existing = () => 42;
    const globals = Object.fromEntries(['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'].map(name => [name, existing]));
    for (const entry of ['prepared/client.js', 'client-entry.js']) {
        const preserved = await bootPreparedClient(root, { entry, globals });
        assert.equal(preserved.error, undefined);
        for (const name of Object.keys(globals)) assert.equal(preserved.sandbox[name], existing);
    }
    const standalone = await bootPreparedClient(root, { entry: 'client-entry.js' });
    assert.equal(standalone.error, undefined);
    assert.equal(standalone.sandbox.setTimeout(() => {}), 1);
    assert.equal(standalone.timers[0].delay, 0);
    assert.equal(standalone.sandbox.clearTimeout(1), true);
}));

test('preparation publishes only exact client files and installs synchronous CEF bootstrap', async () => fixture(async root => {
    assert.equal(globalThis.__mintPrepareFixtureExecuted, undefined);
    await assert.rejects(prepareResource(root, { check: true }), /needs preparation/);
    await assert.rejects(lstat(join(root, 'prepared')), { code: 'ENOENT' });
    await assert.rejects(lstat(join(root, 'gamemode/packages/package.json')), { code: 'ENOENT' });
    const result = await prepareResource(root);
    assert.equal(globalThis.__mintPrepareFixtureExecuted, undefined, 'preparation never evaluates client code');
    assert.equal(result.clientFiles, 7);
    const published = await allowlist(root);
    assert.deepEqual(published, [
        ...clientBridgeFiles, ...chatAssets,
        'prepared/client.js', 'prepared/cef-bootstrap.js',
        ...['index.js', 'lib/value.cjs', 'lib/config.json', 'ui/index.html', 'ui/page.js', 'ui/style.css', 'ui/pixel.bin']
            .map(name => `prepared/client_packages/${name}`),
    ].sort());
    assert.ok(published.every(name => !name.startsWith('gamemode/') && !name.includes('server')));
    for (const name of published) {
        const source = await readFile(join(root, name));
        assert.ok(!source.includes(serverSecret), name);
        assert.ok(!source.includes('HIDDEN_CLIENT_SECRET'), name);
    }
    const html = await readFile(join(root, 'prepared/client_packages/ui/index.html'), 'utf8');
    const bootstrap = '<script data-mint-ragemp-bootstrap src="http://resource/prepared/cef-bootstrap.js"></script>';
    assert.ok(html.indexOf('<!DOCTYPE html>') < html.indexOf(bootstrap));
    assert.ok(html.indexOf(bootstrap) < html.indexOf('<script type="module"'));
    assert.ok(html.includes('src="http://resource/prepared/client_packages/ui/page.js"'));
    for (const name of ['ui/page.js', 'ui/style.css']) {
        const source = await readFile(join(root, 'prepared/client_packages', name), 'utf8');
        assert.ok(source.includes('http://resource/prepared/client_packages/ui/pixel.bin'));
        assert.ok(!source.includes('package://'));
    }
    assert.deepEqual(await readFile(join(root, 'prepared/client_packages/ui/pixel.bin')), Buffer.from([0, 255, 1, 128]));
    assert.equal(JSON.parse(await readFile(join(root, 'gamemode/packages/package.json'), 'utf8')).type, 'commonjs');
    const boot = await bootPreparedClient(root);
    assert.equal(boot.error, undefined);
    assert.deepEqual(boot.loaded, [7, 42]);
    assert.equal(boot.sandbox.__mintPrepareFixtureExecuted, true);
    assert.equal(boot.created, 1);
    assert.equal(boot.disposed, 0);
    assert.deepEqual(boot.reads, ['index.js', 'lib/value.cjs', 'lib/config.json'].map(name => `prepared/client_packages/${name}`));
}));

test('preparation is deterministic and check detects edits and deletions without publishing stale outputs', async () => fixture(async (root, write) => {
    const packageScope = '{"type":"commonjs","custom":"preserve exactly"}\n';
    await write('gamemode/packages/package.json', packageScope);
    await prepareResource(root);
    const names = ['resource.toml', ...await allowlist(root)];
    const before = await Promise.all(names.map(name => readFile(join(root, name))));
    await prepareResource(root, { check: true });
    await prepareResource(root);
    assert.deepEqual(await Promise.all(names.map(name => readFile(join(root, name)))), before);
    assert.equal(await readFile(join(root, 'gamemode/packages/package.json'), 'utf8'), packageScope);
    await write('gamemode/client_packages/lib/value.cjs', 'module.exports = 8;');
    await assert.rejects(prepareResource(root, { check: true }), /needs preparation.*Stale:/);
    assert.deepEqual(await Promise.all(names.map(name => readFile(join(root, name)))), before, '--check writes no generated files');
    await prepareResource(root);
    await unlink(join(root, 'gamemode/client_packages/ui/pixel.bin'));
    await assert.rejects(prepareResource(root, { check: true }), /needs preparation/);
    await prepareResource(root);
    assert.ok(!(await allowlist(root)).includes('prepared/client_packages/ui/pixel.bin'));
    await assert.rejects(lstat(join(root, 'prepared/client_packages/ui/pixel.bin')), { code: 'ENOENT' });
    await prepareResource(root, { check: true });
}));

test('immutable assets are byte-checked across chunk boundaries without retaining the whole tree', async () => fixture(async (root, write) => {
    const bytes = Buffer.alloc(768 * 1024 + 13, 0xa7);
    await write('gamemode/client_packages/ui/large.bin', bytes);
    await write('gamemode/client_packages/ui/empty.bin', Buffer.alloc(0));
    await prepareResource(root);
    const file = join(root, 'prepared/client_packages/ui/large.bin');
    const edited = Buffer.from(bytes);
    edited[edited.length - 1]++;
    await writeFile(file, edited);
    await assert.rejects(prepareResource(root, { check: true }), /large\.bin/);
    assert.deepEqual(await readFile(file), edited);
    await prepareResource(root);
    assert.deepEqual(await readFile(file), bytes);
    await prepareResource(root, { check: true });
}));

test('compact package paths retain authored names and use the same root in CommonJS and CEF', async () => fixture(async (root, write) => {
    await write('bridge.config.json', '{"compactPackagePaths":true}');
    await prepareResource(root);
    await prepareResource(root, { check: true });
    const files = await allowlist(root);
    assert.ok(files.includes('prepared/p/ui/index.html'));
    assert.ok(!files.some(name => name.startsWith('prepared/client_packages/')));
    assert.ok((await readFile(join(root, 'prepared/p/ui/index.html'), 'utf8'))
        .includes('http://resource/prepared/p/ui/page.js'));
    const boot = await bootPreparedClient(root, { packageRoot: 'prepared/p' });
    assert.equal(boot.error, undefined);
    assert.deepEqual(boot.loaded, [7, 42]);
    assert.ok(boot.reads.every(name => name.startsWith('prepared/p/')));
    await write('prepared/p/stale.bin', 'stale');
    await assert.rejects(prepareResource(root, { check: true }), /stale\.bin/);
    await write('bridge.config.json', '{"compactPackagePaths":"../unsafe"}');
    await assert.rejects(prepareResource(root), /Invalid bridge\.config/);
}));

test('resource profile and explicit diagnostic mode are part of the checked client entry', async () => fixture(async (root, write) => {
    await write('bridge.config.json', '{"waitForLocalPed":true,"coerceSafeIntegers":true}');
    await prepareResource(root);
    const entry = () => readFile(join(root, 'prepared/client.js'), 'utf8');
    assert.match(await entry(), /const handle = player\.scriptID/);
    assert.match(await entry(), /waitForLocalPed: true/);
    assert.match(await entry(), /coerceSafeIntegers: true, disableFrameLoops: false/);
    assert.ok(!(await allowlist(root)).includes('bridge.config.json'));
    await assert.rejects(prepareResource(root, { check: true, disableFrameLoops: true }), /prepared\/client\.js/);
    await prepareResource(root, { disableFrameLoops: true });
    assert.match(await entry(), /disableFrameLoops: true/);
    await assert.rejects(prepareResource(root, { check: true }), /prepared\/client\.js/);
    await write('bridge.config.json', '{"disableFrameLoops":true}');
    await assert.rejects(prepareResource(root), /Invalid bridge\.config/);
}));

test('large client trees use bounded patterns and remove stale generated assets before publication', async () => fixture(async (root, write) => {
    for (let index = 0; index < 1025; index++) await write(`gamemode/client_packages/assets/${index}.bin`, 'asset');
    const result = await prepareResource(root);
    assert.ok(result.publishedFiles > 1024);
    const patterns = await allowlist(root);
    assert.ok(patterns.length <= 1024);
    assert.ok(patterns.includes('prepared/client_packages/**'));
    assert.ok(!patterns.includes('gamemode/**'));
    const stale = 'prepared/client_packages/assets/0.bin';
    await unlink(join(root, 'gamemode/client_packages/assets/0.bin'));
    await write('prepared/client_packages/.old-private', serverSecret);
    await write('prepared/keep.txt', 'outside mirror');
    await assert.rejects(prepareResource(root, { check: true }), /needs preparation.*assets\/0\.bin/);
    assert.equal(await readFile(join(root, stale), 'utf8'), 'asset', '--check never deletes outputs');
    await prepareResource(root);
    await assert.rejects(lstat(join(root, stale)), { code: 'ENOENT' });
    await assert.rejects(lstat(join(root, 'prepared/client_packages/.old-private')), { code: 'ENOENT' });
    assert.equal(await readFile(join(root, 'prepared/keep.txt'), 'utf8'), 'outside mirror');
    await prepareResource(root, { check: true });
}));

test('unknown entrypoints and filesystem links fail before publishing any files', async t => fixture(async (root, write) => {
    const originalManifest = await readFile(join(root, 'resource.toml'));
    await unlink(join(root, 'gamemode/client_packages/index.js'));
    await assert.rejects(prepareResource(root), { code: 'MODULE_NOT_FOUND' });
    assert.deepEqual(await readFile(join(root, 'resource.toml')), originalManifest);
    await assert.rejects(lstat(join(root, 'prepared')), { code: 'ENOENT' });
    await write('gamemode/client_packages/index.js', clientEntry);
    const link = join(root, 'gamemode/client_packages/private-link');
    try { await symlink(join(root, 'gamemode/packages'), link, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
        if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) {
            t.diagnostic(`Filesystem link check unavailable: ${error.code}`);
            return;
        }
        throw error;
    }
    await assert.rejects(prepareResource(root), /Filesystem links are not supported/);
    assert.deepEqual(await readFile(join(root, 'resource.toml')), originalManifest);
    await assert.rejects(lstat(join(root, 'prepared')), { code: 'ENOENT' });
    await unlink(link);
    await symlink(join(root, 'gamemode/packages'), join(root, 'prepared'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(prepareResource(root), /Filesystem links are not supported/);
    assert.deepEqual(await readFile(join(root, 'resource.toml')), originalManifest);
    await assert.rejects(lstat(join(root, 'gamemode/packages/client.js')), { code: 'ENOENT' });
    await unlink(join(root, 'prepared'));
    await prepareResource(root);
    const preparedManifest = await readFile(join(root, 'resource.toml'));
    await write('prepared/client_packages/stale.txt', 'keep until validation passes');
    await write('gamemode/client_packages/lib/value.cjs', 'module.exports = 99;');
    const generatedLink = join(root, 'prepared/client_packages/private-link');
    await symlink(join(root, 'gamemode/packages'), generatedLink, process.platform === 'win32' ? 'junction' : 'dir');
    try {
        await assert.rejects(prepareResource(root), /Filesystem links are not supported/);
        assert.deepEqual(await readFile(join(root, 'resource.toml')), preparedManifest);
        assert.equal(await readFile(join(root, 'prepared/client_packages/stale.txt'), 'utf8'), 'keep until validation passes');
        assert.equal(await readFile(join(root, 'prepared/client_packages/lib/value.cjs'), 'utf8'), 'module.exports = 7;');
    } finally { await unlink(generatedLink); }
}));

test('generated client disposes failed startup without hiding the original error or replacing an existing mp', async () => fixture(async (root, write) => {
    await write('gamemode/client_packages/index.js', 'if (!mp.testBridge) throw new Error("missing bridge"); throw new Error("gamemode startup failed");');
    await prepareResource(root);
    const boot = await bootPreparedClient(root, { failure: true });
    assert.equal(boot.error?.message, 'gamemode startup failed');
    assert.equal(boot.created, 1);
    assert.equal(boot.disposed, 1);
    assert.equal(Object.hasOwn(boot.sandbox, 'mp'), false);
    const deferred = await bootPreparedClient(root, { failure: true, valid: false });
    deferred.sandbox.mint.Player.local.valid = true;
    assert.throws(() => deferred.ticks[0](), /gamemode startup failed/);
    assert.equal(deferred.created, 1);
    assert.equal(deferred.disposed, 1);
    assert.deepEqual(deferred.cleared, [['clearEveryTick', 1]]);
    assert.equal(Object.hasOwn(deferred.sandbox, 'mp'), false);
    deferred.ticks[0]();
    assert.equal(deferred.created, 1, 'failed startup is not retried each frame');
    const previous = { existing: true };
    const duplicate = await bootPreparedClient(root, { preinstalled: previous });
    assert.match(duplicate.error?.message, /already installed/);
    assert.equal(duplicate.created, 0);
    assert.equal(duplicate.disposed, 0);
    assert.equal(duplicate.sandbox.mp, previous);
}));

test('large unused CEF scripts stay assets and are neither embedded nor read during client boot', async () => fixture(async (root, write) => {
    const largeScript = 'export default document.body;\n' + ' '.repeat(8 * 1024 * 1024);
    await write('gamemode/client_packages/ui/large.js', largeScript);
    await prepareResource(root);
    const published = await allowlist(root);
    assert.ok(published.includes('prepared/client_packages/ui/large.js'));
    assert.ok(!published.some(name => /^prepared\/modules-\d+\.js$/.test(name)));
    assert.ok((await lstat(join(root, 'prepared/client.js'))).size < 10000);
    assert.equal((await lstat(join(root, 'prepared/client_packages/ui/large.js'))).size, Buffer.byteLength(largeScript));
    const boot = await bootPreparedClient(root);
    assert.equal(boot.error, undefined);
    assert.deepEqual(boot.loaded, [7, 42]);
    assert.ok(!boot.reads.some(name => name.startsWith('prepared/client_packages/ui/')));
}));
