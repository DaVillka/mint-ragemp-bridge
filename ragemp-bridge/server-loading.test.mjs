import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { loadServerPackages } from './server-loader.js';

test('server entry disposes a partially loaded gamemode and preserves its startup error', () => {
    const source = readFileSync(new URL('./start-server.js', import.meta.url), 'utf8')
        .replace("import mp from './server-entry.js';\n", '')
        .replace("import { loadServerPackages } from './server-loader.js';\n", '')
        .replace('import.meta.url', JSON.stringify(new URL('./start-server.js', import.meta.url).href));
    const failure = new Error('gamemode startup failed');
    let disposed = 0;
    const scope = {
        URL,
        mp: { dispose() { disposed++; throw new Error('cleanup failed'); } },
        loadServerPackages() { throw failure; },
    };
    assert.throws(() => runInNewContext(source, scope), error => error === failure);
    assert.equal(disposed, 1);
    assert.equal(Object.hasOwn(scope, 'mp'), false);
});

function fixture(run) {
    const directory = mkdtempSync(join(tmpdir(), 'mint-server-loading-'));
    const previous = globalThis.mp;
    globalThis.mp = { loaded: [] };
    function write(path, contents) {
        const target = join(directory, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, contents);
        return target;
    }
    try { run(directory, write, globalThis.mp.loaded); }
    finally {
        if (previous === undefined) delete globalThis.mp;
        else globalThis.mp = previous;
        assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
        assert(basename(directory).startsWith('mint-server-loading-'));
        assert(!lstatSync(directory).isSymbolicLink());
        rmSync(directory, { recursive: true, force: true });
    }
}

test('server packages use sorted entrypoints and ordinary Node dependencies in the same isolate', () => fixture((root, write, loaded) => {
    write('package.json', '{"type":"commonjs"}');
    write('b/index.js', 'mp.loaded.push("b");');
    write('a/package.json', '{"main":"src/start"}');
    write('a/src/start.js', 'mp.loaded.push(require("dependency")); require("./helper");');
    write('a/src/helper.js', 'mp.loaded.push("helper");');
    write('a/index.js', 'throw new Error("main must win inside each package");');
    write('node_modules/dependency/index.js', 'module.exports = "dependency";');
    write('unused-helper.js', 'throw new Error("must not execute every JS file");');
    write('assets/helper.js', 'throw new Error("must not execute helpers");');
    write('.hidden/index.js', 'throw new Error("must not load hidden packages");');
    const entries = loadServerPackages(pathToFileURL(root));
    assert.deepEqual(entries.map(path => relative(root, path).replaceAll('\\', '/')), ['a/src/start.js', 'b/index.js']);
    assert.deepEqual(loaded, ['dependency', 'helper', 'b']);
    loadServerPackages(root);
    assert.deepEqual(loaded, ['dependency', 'helper', 'b'], 'Node keeps its normal require cache');
}));

test('root index has priority, root main and synchronous ESM are supported, startup errors propagate', () => fixture((root, write, loaded) => {
    write('index-mode/package.json', '{"type":"commonjs","main":"unused.js"}');
    write('index-mode/index.js', 'mp.loaded.push("root index");');
    write('index-mode/unused.js', 'throw new Error("index must win");');
    write('index-mode/child/index.js', 'throw new Error("root entry chooses its own imports");');
    loadServerPackages(join(root, 'index-mode'));
    write('esm-mode/package.json', '{"type":"module","main":"main.mjs"}');
    write('esm-mode/main.mjs', 'mp.loaded.push("ESM"); export const value = 1;');
    loadServerPackages(join(root, 'esm-mode'));
    assert.deepEqual(loaded, ['root index', 'ESM']);
    write('failure/package.json', '{"type":"commonjs"}');
    write('failure/a/index.js', 'throw new Error("startup failed");');
    write('failure/b/index.js', 'mp.loaded.push("must not run after failure");');
    assert.throws(() => loadServerPackages(join(root, 'failure')), /startup failed/);
    write('async/package.json', '{"type":"module","main":"main.mjs"}');
    write('async/main.mjs', 'await Promise.resolve();');
    assert.throws(() => loadServerPackages(join(root, 'async')), { code: 'ERR_REQUIRE_ASYNC_MODULE' });
    assert.deepEqual(loaded, ['root index', 'ESM']);
}));

test('autoload rejects escaped main files and filesystem links before executing packages', () => fixture((root, write, loaded) => {
    write('outside.js', 'mp.loaded.push("outside");');
    write('escape/package.json', '{"main":"../outside.js"}');
    assert.throws(() => loadServerPackages(join(root, 'escape')), /escapes/);
    write('linked-target/index.js', 'mp.loaded.push("linked");');
    mkdirSync(join(root, 'links'));
    symlinkSync(join(root, 'linked-target'), join(root, 'links', 'package'), 'junction');
    assert.throws(() => loadServerPackages(join(root, 'links')), /filesystem link/);
    assert.throws(() => loadServerPackages(join(root, 'links', 'package')), /filesystem links/);
    write('linked-main/package.json', '{"main":"linked/index.js"}');
    symlinkSync(join(root, 'linked-target'), join(root, 'linked-main', 'linked'), 'junction');
    assert.throws(() => loadServerPackages(join(root, 'linked-main')), /filesystem link/);
    write('malformed/package.json', '{"main":42}');
    assert.throws(() => loadServerPackages(join(root, 'malformed')), /entry file/);
    assert.deepEqual(loaded, []);
}));
