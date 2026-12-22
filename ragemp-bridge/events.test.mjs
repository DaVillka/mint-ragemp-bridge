import assert from 'node:assert/strict';
import test from 'node:test';
import { EventHub } from './shared.js';

test('EventHub observes returned rejections without changing synchronous dispatch', async () => {
    const reported = [], order = [];
    const events = new EventHub((...args) => reported.push(args));
    const error = new Error('nested handler failed');
    events.add('inner', () => { throw error; });
    events.add('outer', async () => {
        order.push('async');
        await Promise.resolve();
        events.call('inner');
    });
    events.add('outer', () => { order.push('cancel'); return false; });
    events.add('outer', () => { order.push('last'); });
    assert.equal(events.call('outer'), false);
    assert.deepEqual(order, ['async', 'cancel', 'last']);
    assert.deepEqual(reported, []);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reported, [['outer', error]]);

    events.add('async:false', async () => false);
    assert.equal(events.call('async:false'), undefined, 'Only synchronous false cancels');
    events.add('thenable', () => ({then(_resolve, reject) { reject('plain rejection'); }}));
    assert.equal(events.call('thenable'), undefined);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reported.at(-1), ['thenable', 'plain rejection']);

    let afterThrow = false;
    events.add('inner', () => { afterThrow = true; });
    assert.throws(() => events.call('inner'), actual => actual === error);
    assert.equal(afterThrow, false, 'Synchronous throws still stop dispatch');
    assert.equal(reported.length, 2, 'Synchronous throws are not reported as rejections');

    const plain = new EventHub();
    plain.add('unobserved', () => ({ get then() { assert.fail('No reporter must keep the old contract'); } }));
    assert.equal(plain.call('unobserved'), undefined);
    assert.throws(() => new EventHub(null), /reporter must be a function/);
});
