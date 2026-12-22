import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClientBridge } from './client.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('the packaged screenshot page loads only local images and reports load or decode failure', () => {
    const events = {}, replies = [], images = [];
    const mint = { on(name, fn) { events[name] = fn; }, emit(...args) { replies.push(args); } };
    runInNewContext(readFileSync(new URL('./screenshot/viewer.js', import.meta.url), 'utf8'), {
        window: { mint }, document: { body: { replaceChildren(image) { images.push(image); } } }, Image: class {},
    });
    const wire = 'mint:ragemp:image:';
    assert.deepEqual(replies.pop(), [wire + 'open']);
    const show = events[wire + 'show'];
    for (const url of ['http://other/a.jpg', 'http://screenshots/../a.jpg', 'http://screenshots/a.jpg?1'])
        show(1, url);
    assert.equal(images.length, 0);
    show(2, 'http://screenshots/view.jpg');
    assert.equal(images[0].src, 'http://screenshots/view.jpg');
    images[0].onload();
    show(3, 'http://screenshots/error.png');
    images[1].onerror();
    assert.deepEqual(replies, [[wire + 'result', 2, true], [wire + 'result', 3, false]]);
});

function fixture(t) {
    const calls = [], warnings = [], errors = [];
    class BaseObject {}
    class Player extends BaseObject { static all = []; static streamedIn = []; }
    Player.local = new Player();
    const mint = {
        BaseObject, Player,
        on() {}, off() {}, onServer() {}, offServer() {},
        everyTick() { return 2; }, clearEveryTick() {},
        setTimeout() { return 1; }, clearTimeout() {},
        logWarning: message => warnings.push(message),
        logError: message => errors.push(message),
        async takeWebViewScreenshot(...args) {
            calls.push(args);
            return 'http://screenshots/' + args[0];
        },
    };
    const mp = createClientBridge(mint, {});
    t.after(() => mp.dispose());
    return { mp, mint, calls, warnings, errors };
}

test('named RAGE captures return the MiNT URL and pass quality only for JPEG', async t => {
    const { mp, calls, warnings } = fixture(t);
    for (const [name, type, quality] of [['test.JPG', 0, 85], ['user-1.jpeg', 0, 0], ['a.b.png', 1, 100], ['a.bmp', 2, 0]]) {
        assert.equal(await mp.gui.takeScreenshot(name, type, quality, 0), 'http://screenshots/' + name);
    }
    assert.deepEqual(calls, [['test.JPG', 85], ['user-1.jpeg', 0], ['a.b.png'], ['a.bmp']]);
    assert.deepEqual(warnings, []);
    await mp.gui.takeScreenshot('capture.png', 1, 100, 80);
    await mp.gui.takeScreenshot('capture.png', 1, 100, 90);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /compression/);
});

test('invalid screenshot requests cannot initiate capture or fall back to a different host API', t => {
    const { mp, mint, calls } = fixture(t);
    for (const name of ['../a.png', 'bad\\a.png', 'foo\0.png', '/a.png', 'a.png?x', 'a.png#', 'x'.repeat(125) + '.png',
        'a..b.png', '.png', 'a.exe', 'name', 'https://example.com/a.png', '%2Fimg.png', null, 2]) {
        assert.throws(() => mp.gui.takeScreenshot(name, 1, 100, 0), TypeError);
    }
    for (const args of [[1, 100, 0], [0, 101, 0], ['0', 100, 0], [0, 1.5, 0], [0, 0, -1], [0, 50]]) {
        assert.throws(() => mp.gui.takeScreenshot('bad.jpg', ...args), /type|quality/i);
    }
    assert.deepEqual(calls, []);
    delete mint.takeWebViewScreenshot;
    assert.throws(() => mp.gui.takeScreenshot('a.bmp', 2, 100, 0), /takeWebViewScreenshot/);
    mp.dispose();
    assert.throws(() => mp.gui.takeScreenshot('a.png', 1, 100, 0), /disposed/);
});

test('permission and queue rejections reach both legacy and await callers', async t => {
    const { mp, mint, errors } = fixture(t);
    mint.takeWebViewScreenshot = async () => { throw new Error('Screen Capture permission is not granted'); };
    await assert.rejects(mp.gui.takeScreenshot('a.png', 1, 100, 0), /Screen Capture/);
    mint.takeWebViewScreenshot = async () => { throw new Error('screen capture queue is full'); };
    mp.gui.takeScreenshot('b.jpg', 0, 80, 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(errors.length, 2);
    assert.match(errors[0], /Screen Capture/);
    assert.match(errors[1], /queue is full/);
});
