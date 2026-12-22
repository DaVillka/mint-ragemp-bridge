import { copyFile, open, readFile, readdir, lstat, realpath, mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCefBootstrap, injectCefBootstrap } from './prepare-cef.mjs';
import { labelProbeSettings } from './label-occlusion.js';

export const clientModules = [
    'client.js', 'entities.js', 'shared.js', 'native-api.js', 'invoker.js',
    'game-audio.js', 'game-hud.js', 'game-physics.js', 'game-world.js', 'platform-client.js',
    'native-map.generated.js', 'native-aliases.generated.js', 'browser-rpc.js',
    'world-client.js', 'cameras.js', 'raycasting.js', 'commonjs.js', 'cef.js', 'chat-client.js', 'dummies.js',
    'nametags.js', 'label-occlusion.js', 'voice-client.js',
];
export const clientAssets = ['chat/index.html', 'chat/app.js', 'chat/style.css', 'screenshot/index.html', 'screenshot/viewer.js'];
const startMarker = '# BEGIN GENERATED CLIENT FILES';
const endMarker = '# END GENERATED CLIENT FILES';
const clientPackageRoot = compact => compact ? 'prepared/p' : 'prepared/client_packages';
const maxModuleBytes = 8 * 1024 * 1024;
const maxGraphBytes = 64 * 1024 * 1024;
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export async function inspectLocal(root, name, allowMissing = false) {
    let current = root;
    for (const part of ['', ...name.split('/').filter(Boolean)]) {
        if (part) current = join(current, part);
        let stat;
        try { stat = await lstat(current); }
        catch (error) {
            if (allowMissing && error.code === 'ENOENT') return;
            throw error;
        }
        if (stat.isSymbolicLink()) throw new Error(`Filesystem links are not supported: ${current}`);
    }
}

function decode(bytes, name) {
    try { return textDecoder.decode(bytes); }
    catch { throw new Error(`Expected UTF-8 source: ${name}`); }
}

export async function collectClientFiles(root, { metadataOnly = false, separateGameResources = false } = {}) {
    const files = new Map();
    async function visit(directory, prefix = '') {
        const entries = (await readdir(directory, { withFileTypes: true }))
            .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        for (const entry of entries) {
            // Hidden files are not client assets (in particular .env and VCS metadata).
            if (entry.name.startsWith('.')) continue;
            const name = prefix + entry.name;
            if (/[\x00-\x1f\x7f\\]/u.test(name)) throw new Error(`Unsupported client path: ${name}`);
            const file = join(directory, entry.name);
            const stat = await lstat(file);
            if (stat.isSymbolicLink()) throw new Error(`Filesystem links are not supported: ${file}`);
            if (separateGameResources && stat.isDirectory() && name === 'game_resources') continue;
            if (stat.isDirectory()) await visit(file, name + '/');
            else if (stat.isFile()) files.set(name, metadataOnly ? { file, size: stat.size } : await readFile(file));
            else throw new Error(`Unsupported client file: ${file}`);
        }
    }
    await inspectLocal(root, 'gamemode/client_packages');
    await visit(join(root, 'gamemode/client_packages'));
    return files;
}

async function stalePreparedFiles(root, outputs, packageRoot) {
    await inspectLocal(root, packageRoot, true);
    const stale = [];
    async function visit(name) {
        const file = join(root, name);
        const stat = await lstat(file);
        if (stat.isSymbolicLink()) throw new Error(`Filesystem links are not supported: ${file}`);
        if (stat.isDirectory()) {
            for (const entry of await readdir(file)) await visit(`${name}/${entry}`);
        } else if (stat.isFile()) {
            if (!outputs.has(name)) stale.push(name);
        } else throw new Error(`Unsupported prepared file: ${file}`);
    }
    try { await lstat(join(root, packageRoot)); }
    catch (error) { if (error.code === 'ENOENT') return stale; throw error; }
    await visit(packageRoot);
    return stale;
}

async function readProfile(root) {
    const name = 'bridge.config.json';
    await inspectLocal(root, name, true);
    let source;
    try { source = await readFile(join(root, name), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    const profile = JSON.parse(source);
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new Error(`Invalid ${name}`);
    for (const [key, value] of Object.entries(profile)) {
        if (key === 'labelLos') { profile.labelLos = labelProbeSettings(value); continue; }
        if (key === 'migrateWait') {
            if (!Array.isArray(value) || value.some(file => typeof file !== 'string' || !/\.c?js$/iu.test(file)))
                throw new Error('migrateWait requires an array of client JS module paths');
            continue;
        }
        if (key === 'missionTrains') {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid missionTrains');
            for (const [index, entry] of Object.entries(value)) {
                if (!/^(0|[1-9]\d{0,2})$/u.test(index) || Number(index) > 255
                    || typeof entry?.name !== 'string' || !/^[\w.-]+$/u.test(entry.name)
                    || !Array.isArray(entry.models) || !entry.models.length
                    || !entry.models.every(model => typeof model === 'string' && /^[\w.-]+$/u.test(model))) {
                    throw new Error('missionTrains requires a byte index, a GTA configuration name and nonempty model names');
                }
            }
            continue;
        }
        if (key === 'browserPages') {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid browserPages');
            for (const [url, page] of Object.entries(value)) {
                if (!/^https?:\/\/[^\s#]+$/u.test(url) || typeof page !== 'string'
                    || !/^[\w./-]+\.html?$/iu.test(page) || page.split('/').some(part => !part || part === '.' || part === '..')) {
                    throw new Error('browserPages requires exact HTTP(S) URLs and local HTML package paths');
                }
            }
            continue;
        }
        if (!['waitForLocalPed', 'coerceSafeIntegers', 'compactManifest', 'compactPackagePaths', 'clientJoaat',
            'separateGameResources'].includes(key)
            || typeof value !== 'boolean')
            throw new Error(`Invalid ${name} option: ${key}`);
    }
    return profile;
}

export function renderClient(moduleIds, { waitForLocalPed = false, coerceSafeIntegers = false,
    disableFrameLoops = false, compactPackagePaths = false, labelLos, clientJoaat, browserPages, missionTrains } = {}) {
    const packageRoot = clientPackageRoot(compactPackagePaths);
    // rage-rpc tests mp.joaat before mp.game.joaat to distinguish server from client.
    // A bundle with the dependency inlined can request the same profile explicitly.
    const rootHash = clientJoaat ?? !moduleIds.some(id => /(?:^|\/)rage-rpc(?:\/|(?:\.min)?\.c?js$)/i.test(id));
    const extraOptions = Object.entries({ browserPages, missionTrains })
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => '    ' + name + ': ' + JSON.stringify(value) + ',\n        ').join('');
    return `// Generated by prepare.mjs; edit gamemode/client_packages instead.
import * as mint from 'mint-client';
import * as shared from 'mint-shared';
import * as natives from 'natives';
import { createClientBridge, installClientTimers } from '../client.js';
import { createCommonJsRequire } from '../commonjs.js';

if (globalThis.mp !== undefined) throw new Error('An mp API is already installed');
installClientTimers(mint);
let started = false;
let startupTick;
function ready() {
    const player = mint.Player.local;
    if (!player?.valid) return false;
    ${waitForLocalPed ? 'const handle = player.scriptID;\n    return Number.isInteger(handle) && handle > 0;' : 'return true;'}
}
function start() {
    if (started || !ready()) return;
    started = true;
    if (startupTick !== undefined) mint.clearEveryTick(startupTick);
    if (globalThis.mp !== undefined) throw new Error('An mp API is already installed');
    let mp;
    try {
        mp = createClientBridge(mint, natives, {
            packageRoot: '${packageRoot}', coerceSafeIntegers: ${coerceSafeIntegers}, disableFrameLoops: ${disableFrameLoops},
            ${rootHash ? '' : 'clientJoaat: false, '}waitForLocalPed: ${waitForLocalPed}, labelLos: ${JSON.stringify(labelProbeSettings(labelLos))},
        ${extraOptions}});
        globalThis.mp = mp;
        if (globalThis.global === undefined) globalThis.global = globalThis;
        const modules = Object.fromEntries(${JSON.stringify(moduleIds)}
            .map(id => [id, () => mint.File.read('${packageRoot}/' + id)]));
        const require = createCommonJsRequire(modules, {
            'mint-client': mint, 'alt-client': mint, 'mint-shared': shared, 'alt-shared': shared, natives,
        });
        require('.');
    } catch (error) {
        mint.logError?.(error?.stack ?? String(error));
        try { mp?.dispose(); } catch { /* Preserve the startup error. */ }
        delete globalThis.mp;
        throw error;
    }
}
if (ready()) start();
else startupTick = mint.everyTick(start);
`;
}

// Compare immutable assets in bounded chunks, including same-size edits. Reuse the buffers
// across the whole tree instead of keeping every texture and sound resident until publication.
function createComparator() {
    const left = Buffer.allocUnsafe(256 * 1024), right = Buffer.allocUnsafe(left.length);
    async function fill(handle, buffer, size) {
        for (let offset = 0; offset < size;) {
            const { bytesRead } = await handle.read(buffer, offset, size - offset, null);
            if (!bytesRead) return false;
            offset += bytesRead;
        }
        return true;
    }
    return async (file, expected) => {
        let stat;
        try { stat = await lstat(file); }
        catch (error) { if (error.code === 'ENOENT') return false; throw error; }
        if (!stat.isFile()) throw new Error(`Expected generated file: ${file}`);
        if (Buffer.isBuffer(expected)) return stat.size === expected.length && (await readFile(file)).equals(expected);
        if (stat.size !== expected.size) return false;
        const source = await open(expected.file, 'r');
        let target;
        try {
            target = await open(file, 'r');
            for (let remaining = stat.size; remaining > 0; remaining -= left.length) {
                const size = Math.min(remaining, left.length);
                if (!await fill(source, left, size) || !await fill(target, right, size)
                    || left.compare(right, 0, size, 0, size) !== 0) return false;
            }
            return true;
        } finally { await Promise.all([source.close(), target?.close()]); }
    };
}

export async function prepareResource(directory = dirname(fileURLToPath(import.meta.url)),
    { check = false, disableFrameLoops = false } = {}) {
    if (typeof disableFrameLoops !== 'boolean') throw new TypeError('disableFrameLoops must be boolean');
    const root = resolve(directory);
    await inspectLocal(root, 'resource.toml');
    if (relative(root, await realpath(root)) !== '') throw new Error('Resource root must not use filesystem links');
    const manifest = await readFile(join(root, 'resource.toml'), 'utf8');
    const start = manifest.indexOf(startMarker);
    const end = manifest.indexOf(endMarker);
    if (start === -1 || end < start || manifest.indexOf(startMarker, start + 1) !== -1
        || manifest.indexOf(endMarker, end + 1) !== -1) {
        throw new Error('resource.toml must retain its generated client-files markers');
    }
    const profile = await readProfile(root);
    const packageRoot = clientPackageRoot(profile.compactPackagePaths);
    const packageUrl = `http://resource/${packageRoot}/`;
    const files = await collectClientFiles(root, { metadataOnly: true, separateGameResources: profile.separateGameResources });
    const waitModules = new Set(profile.migrateWait);
    for (const name of waitModules) {
        if (!files.has(name)) throw new Error(`Missing migrateWait module: ${name}`);
    }
    const waits = [];
    for (const page of Object.values(profile.browserPages ?? {})) {
        if (!files.has(page)) throw new Error(`Missing local browser page: ${page}`);
    }
    const moduleSources = [];
    const outputs = new Map();
    for (const [name, info] of files) {
        let prepared = info;
        if (/\.(?:html?|css|[cm]?js|json)$/iu.test(name)) {
            const bytes = await readFile(info.file);
            const original = decode(bytes, name);
            // Resolution only inspects package manifests. Never execute a source reader here.
            if (/\.(?:js|cjs|json)$/iu.test(name))
                moduleSources.push([name, /(^|\/)package\.json$/u.test(name) ? original : '']);
            if (!/\.json$/iu.test(name)) {
                let source = original.replaceAll('package://', packageUrl);
                if (waitModules.has(name)) {
                    const { migrateWaits } = await import('./prepare-wait.mjs');
                    try {
                        const result = migrateWaits(source);
                        source = result.source;
                        waits.push({ name, migrated: result.migrated, remaining: result.remaining });
                    } catch (error) {
                        throw new Error(`Cannot migrate waits in ${name}: ${error.message}`, { cause: error });
                    }
                }
                if (/\.html?$/iu.test(name)) {
                    try { source = injectCefBootstrap(source, 'http://resource/prepared/cef-bootstrap.js'); }
                    catch (error) { throw new Error(`Cannot prepare ${name}: ${error.message}`, { cause: error }); }
                }
                if (source !== original || Buffer.byteLength(source) !== info.size) prepared = Buffer.from(source);
            }
        }
        outputs.set(`${packageRoot}/${name}`, prepared);
    }
    if (!moduleSources.length) throw new Error('gamemode/client_packages contains no CommonJS modules');
    // Validate entry resolution without executing any gamemode code during preparation.
    const { createCommonJsRequire } = await import('./commonjs.js');
    createCommonJsRequire(Object.fromEntries(moduleSources)).resolve('.');

    outputs.set('prepared/client.js', Buffer.from(renderClient(moduleSources.map(([name]) => name),
        { ...profile, disableFrameLoops })));
    outputs.set('prepared/cef-bootstrap.js', Buffer.from(createCefBootstrap()));

    let graphBytes = 0;
    for (const name of clientModules) {
        await inspectLocal(root, name);
        const stat = await lstat(join(root, name));
        if (!stat.isFile()) throw new Error(`Expected client module: ${name}`);
        const bytes = stat.size;
        if (bytes > maxModuleBytes) throw new Error(`Client module exceeds MiNT's 8 MiB limit: ${name}`);
        graphBytes += bytes;
    }
    const entryBytes = outputs.get('prepared/client.js').length;
    if (entryBytes > maxModuleBytes) throw new Error('Prepared client entry exceeds MiNT\'s 8 MiB limit');
    if (graphBytes + entryBytes > maxGraphBytes) throw new Error('Prepared client exceeds MiNT\'s 64 MiB ESM graph limit');
    for (const name of clientAssets) {
        await inspectLocal(root, name);
        if (!(await lstat(join(root, name))).isFile()) throw new Error(`Expected client asset: ${name}`);
    }
    const allowed = [...clientModules, ...clientAssets, ...outputs.keys()].sort();
    if (allowed.length > 1024 && profile.compactManifest) {
        await inspectLocal(root, 'prepared', true);
        let entries = [];
        try { entries = await readdir(join(root, 'prepared')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        for (const name of entries) {
            if (![packageRoot.slice('prepared/'.length), 'client.js', 'cef-bootstrap.js'].includes(name))
                throw new Error(`Unexpected file in generated publication: prepared/${name}`);
        }
    }
    // MiNT accepts at most 1024 manifest patterns; the generated mirror stays exact below.
    const patterns = allowed.length > 1024
        ? [...clientModules, ...clientAssets, 'prepared/client.js', 'prepared/cef-bootstrap.js',
            profile.compactManifest ? 'prepared/**' : `${packageRoot}/**`].sort()
        : allowed;
    const generated = `${startMarker}\nclient_files = [\n${patterns.map(name => `    ${JSON.stringify(name)},`).join('\n')}\n]\n`;
    outputs.set('resource.toml', Buffer.from(manifest.slice(0, start) + generated + manifest.slice(end)));
    const serverScope = 'gamemode/packages/package.json';
    await inspectLocal(root, serverScope, true);
    try { await lstat(join(root, serverScope)); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        // Keep ordinary RAGE .js packages outside the bridge's own ESM package scope.
        outputs.set(serverScope, Buffer.from('{\n  "private": true,\n  "type": "commonjs"\n}\n'));
    }

    // Validate every destination and the complete generated mirror before writing or deleting.
    for (const name of outputs.keys()) await inspectLocal(root, name, true);
    const removed = await stalePreparedFiles(root, outputs, packageRoot);
    const stale = check ? [...removed] : [];
    if (!check) {
        for (const name of removed) {
            const file = resolve(root, name);
            const inside = relative(resolve(root, packageRoot), file);
            if (!inside || inside === '..' || inside.startsWith('..' + sep)) throw new Error('Stale output escaped the generated mirror');
            await unlink(file);
        }
    }
    const matches = createComparator();
    for (const [name, expected] of outputs) {
        if (await matches(join(root, name), expected)) continue;
        if (check) { stale.push(name); continue; }
        const output = join(root, name);
        const relativeOutput = relative(root, output);
        if (relativeOutput.startsWith('..' + sep) || relativeOutput === '..') throw new Error('Output escaped the resource');
        await mkdir(dirname(output), { recursive: true });
        if (Buffer.isBuffer(expected)) await writeFile(output, expected);
        else await copyFile(expected.file, output);
    }
    if (stale.length) throw new Error(`Resource needs preparation; run node prepare.mjs. Stale: ${stale.join(', ')}`);
    return { clientFiles: files.size, modules: moduleSources.length, publishedFiles: allowed.length,
        ...(waits.length ? { waits } : {}) };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    const args = process.argv.slice(2);
    const paths = args.filter(arg => !['--check', '--disable-frame-loops'].includes(arg));
    if (paths.length > 1 || paths.some(arg => arg.startsWith('--'))) {
        throw new Error('Usage: node prepare.mjs [resource-directory] [--check] [--disable-frame-loops]');
    }
    const disableFrameLoops = args.includes('--disable-frame-loops');
    const result = await prepareResource(paths[0], { check: args.includes('--check'), disableFrameLoops });
    console.log({ ...result, frameLoops: disableFrameLoops ? 'diagnostic-off' : 'enabled' });
}
