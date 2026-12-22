import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCommonJsRequire } from './commonjs.js';

test('CommonJS resolves the packed RAGE graph lazily with dynamic and package imports', () => {
    const mint = { name: 'mint-client' };
    const require = createCommonJsRequire({
        'package.json': '{"main":"./boot"}',
        'boot.cjs': '\uFEFF#!/usr/bin/env node\nmodule.exports = require("./lib");',
        'lib/index.js': `
            const dynamic = './value';
            module.exports = {
                value: require(dynamic),
                root: require('shared/config'),
                package: require('pkg'),
                scoped: require('@scope/pkg'),
                native: require('mint-client'),
                filename: __filename,
                dirname: __dirname,
                resolved: require.resolve('./value'),
                ownRequire: module.require === require
            };
        `,
        'lib/value.json': '\uFEFF{"answer":42}',
        'shared/config.js': 'module.exports = "root";',
        'lib/node_modules/pkg/package.json': '{"main":"src/start"}',
        'lib/node_modules/pkg/src/start.cjs': 'module.exports = require("../data.json");',
        'lib/node_modules/pkg/data.json': '{"nested":true}',
        'node_modules/pkg/index.js': 'throw new Error("wrong dependency scope");',
        'node_modules/@scope/pkg/index.js': 'module.exports = "scoped";',
        'ui/unused.js': 'export default document.querySelector("body");',
        'ui/unused.json': '{ invalid and unused',
    }, { 'mint-client': mint });
    const result = require('.');
    assert.deepEqual(result, {
        value: { answer: 42 }, root: 'root', package: { nested: true }, scoped: 'scoped', native: mint,
        filename: 'lib/index.js', dirname: 'lib', resolved: 'lib/value.json', ownRequire: true,
    });
    assert.equal(require('./lib/value.json'), result.value);
    assert.equal(require.resolve('.'), 'boot.cjs');
    assert.equal(require.resolve('mint-client'), 'mint-client');
    assert.equal(require.cache['ui/unused.js'], undefined);
    assert.equal(require.cache['ui/unused.json'], undefined);
    assert.equal(require.cache['boot.cjs'].loaded, true);
});

test('CommonJS preserves cycles, wrapper bindings, exports replacement and cache invalidation', () => {
    const require = createCommonJsRequire({
        'a.js': 'exports.ready = false; exports.b = require("./b"); exports.ready = true;',
        'b.js': 'module.exports = { a: require("./a"), observed: require("./a").ready };',
        'bindings.js': `
            exports.before = this === module.exports && this === exports;
            exports.filename = __filename;
            exports.dirname = __dirname;
            exports.loadedDuringExecution = module.loaded;
        `,
        'replacement.cjs': 'module.exports = function answer() { return 42; }; exports.discarded = true;',
        'false.json': 'false',
        'null.json': 'null',
        '__proto__.js': 'module.exports = "safe key";',
    });
    const a = require('./a');
    assert.equal(a.b.a, a);
    assert.equal(a.b.observed, false);
    assert.equal(a.ready, true);
    const bindings = require('./bindings');
    assert.deepEqual(bindings, {
        before: true, filename: 'bindings.js', dirname: '.', loadedDuringExecution: false,
    });
    assert.equal(require('./replacement')(), 42);
    assert.equal(require('./replacement').discarded, undefined);
    assert.equal(require('./false'), false);
    assert.equal(require('./null'), null);
    assert.equal(require('./__proto__'), 'safe key');
    assert.equal(Object.getPrototypeOf(require.cache), null);
    delete require.cache['bindings.js'];
    assert.notEqual(require('./bindings'), bindings);
});

test('RAGE client exports assignments support data and classes without replacing explicit CommonJS exports', () => {
    const require = createCommonJsRequire({
        'settings.js': '"use strict"; exports = { damageWeapons: { rifle: { dmg: 25 } } };',
        'scene.js': '"use strict"; exports = class Scene { constructor() { this.ready = true; } };',
        'derived.js': 'const Scene = require("scene"); exports = class AuthScene extends Scene {};',
        'cjs.js': 'module.exports = { commonjs: true }; exports = { rage: true };',
        'false.js': 'exports = false;',
        'undefined.js': 'exports = undefined;',
        'early.js': 'exports.before = true; return { ignored: true };',
        'cycle-a.js': 'exports.before = true; const b = require("cycle-b"); exports = { b };',
        'cycle-b.js': 'exports = { partial: require("cycle-a") };',
    });
    assert.equal(require('settings').damageWeapons.rifle.dmg, 25);
    assert.equal(new (require('derived'))().ready, true);
    assert.deepEqual(require('cjs'), { commonjs: true });
    assert.equal(require('false'), false);
    assert.equal(require('undefined'), undefined);
    assert.deepEqual(require('early'), { before: true });
    const a = require('cycle-a');
    assert.deepEqual(a.b.partial, { before: true });
    assert.equal(require('cycle-a'), a);
    assert.equal(require.cache['cycle-a.js'].exports, a);
});

test('CommonJS rejects missing and unsafe paths and circular package mains', () => {
    const require = createCommonJsRequire({
        'index.js': 'module.exports = require;',
        'nested/index.js': 'module.exports = require;',
        'loop/package.json': '{"main":"."}',
        'cross/a/package.json': '{"main":"../b"}',
        'cross/b/package.json': '{"main":"../a"}',
        'escape/package.json': '{"main":"../../outside.js"}',
    }, Object.create({ inherited: 'not an external' }));
    for (const request of ['', '../outside', '/absolute', 'D:/absolute', 'https://host/a', './a\\b', './a\0b', 'x\ny']) {
        assert.throws(() => require(request), TypeError, request);
    }
    for (const request of [null, 1, {}, ['index']]) assert.throws(() => require(request), TypeError);
    for (const request of ['missing', 'fs', 'inherited']) {
        assert.throws(() => require(request), error => error.code === 'MODULE_NOT_FOUND' && error.message.includes(request));
    }
    assert.equal(require('./nested')('../index'), require('./index'));
    assert.throws(() => require('./nested')('../../outside'), /escapes/);
    assert.throws(() => require('./loop'), /Circular.*loop\/package.json/);
    assert.throws(() => require('./cross/a'), /Circular/);
    assert.throws(() => require('./escape'), /escapes/);
    for (const id of ['../bad.js', '/bad.js', './bad.js', 'a//bad.js', 'a\\bad.js', 'a\nbad.js']) {
        assert.throws(() => createCommonJsRequire({ [id]: '' }), TypeError, id);
    }
    assert.throws(() => createCommonJsRequire({ 'a.json': {} }), TypeError);
    assert.throws(() => createCommonJsRequire(null), TypeError);
});

test('CommonJS removes failed modules from cache and preserves source errors and stacks', () => {
    const state = { attempts: 0 };
    const require = createCommonJsRequire({
        'retry.js': 'if (++require("state").attempts === 1) throw new Error("retry failure"); module.exports = 42;',
        'broken.js': 'return (;',
        'broken.json': '{',
        'empty/package.json': '{"main":"absent"}',
        'empty/index.json': '{"fallback":true}',
        'directory.js': 'module.exports = "file";',
        'directory/index.js': 'module.exports = "directory";',
        'self/package.json': '{"main":"."}',
        'self/index.js': 'module.exports = "self main";',
        'self-slash/package.json': '{"main":"./"}',
        'self-slash/index.cjs': 'module.exports = "self slash main";',
        'root-wins.js': 'module.exports = "root import";',
        'node_modules/root-wins/index.js': 'throw new Error("unexpected fallback");',
    }, { state, emptyExternal: undefined });
    assert.throws(() => require('./retry'), error => error.message === 'retry failure'
        && error.stack.includes('mint-commonjs:///retry.js'));
    assert.equal(require.cache['retry.js'], undefined);
    assert.equal(require('./retry'), 42);
    assert.equal(state.attempts, 2);
    assert.equal(require('./retry'), 42);
    assert.equal(state.attempts, 2);
    assert.throws(() => require('./broken.js'), SyntaxError);
    assert.throws(() => require('./broken.json'), SyntaxError);
    assert.equal(require.cache['broken.js'], undefined);
    assert.equal(require.cache['broken.json'], undefined);
    assert.deepEqual(require('./empty'), { fallback: true });
    assert.equal(require('./directory'), 'file');
    assert.equal(require('./directory/'), 'directory');
    assert.equal(require('./self'), 'self main');
    assert.equal(require('./self-slash'), 'self slash main');
    assert.equal(require('root-wins'), 'root import');
    assert.equal(require('emptyExternal'), undefined);
});

test('CommonJS reads source lazily and validates reader results without fabricating Node builtins', () => {
    const reads = [];
    const source = (id, text) => () => { reads.push(id); return text; };
    const hostValue = {};
    const require = createCommonJsRequire({
        'package.json': source('package.json', '{"main":"./"}'),
        'index.js': source('index.js', 'module.exports = require("./data.json");'),
        'data.json': source('data.json', '{"answer":42}'),
        'ui/unused.js': () => { throw new Error('unused CEF source must never be read'); },
        'invalid.js': source('invalid.js', {}),
        'invalid/package.json': source('invalid/package.json', undefined),
    }, { 'node:explicit-host-value': hostValue });
    assert.deepEqual(reads, []);
    assert.equal(require.resolve('./index'), 'index.js');
    assert.deepEqual(reads, []);
    assert.equal(require.resolve('.'), 'index.js');
    assert.deepEqual(reads, ['package.json']);
    const result = require('.');
    assert.deepEqual(result, { answer: 42 });
    assert.equal(require('.'), result);
    assert.deepEqual(reads, ['package.json', 'index.js', 'data.json']);
    delete require.cache['data.json'];
    assert.notEqual(require('./data'), result);
    assert.deepEqual(reads, ['package.json', 'index.js', 'data.json', 'data.json']);
    assert.throws(() => require('./invalid.js'), /source reader must return text: invalid.js/);
    assert.equal(require.cache['invalid.js'], undefined);
    assert.throws(() => require('./invalid'), /source reader must return text/);
    assert.throws(() => require('./invalid/'), /source reader must return text: invalid\/package.json/);
    assert.equal(require('node:explicit-host-value'), hostValue);
    assert.equal(require.resolve('node:explicit-host-value'), 'node:explicit-host-value');
    assert.throws(() => require('node:fs'), /relative POSIX paths/);
    assert.throws(() => require('fs'), { code: 'MODULE_NOT_FOUND' });
});
