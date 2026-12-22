import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInvoker, normalizeNativeHash } from './invoker.js';

test('standalone invoker preserves MiNT values, tuple outputs and handle arguments', () => {
  const entity = { scriptID: 42 };
  const wrapped = { entity };
  const vector = { x: 1, y: 2, z: 3 };
  const matrix = [undefined, vector, vector, vector, vector];
  const fire = [true, vector];
  const calls = [];
  const invoker = createInvoker({
    getGameTimer: () => 123,
    getEntityCoords: (handle, alive) => {
      assert.equal(handle, entity);
      assert.equal(alive, true);
      return vector;
    },
    getEntityMatrix: (...args) => { calls.push(args); return matrix; },
    getClosestFirePos: (...args) => { calls.push(args); return fire; },
    deleteEntity: (...args) => { calls.push(args); return [undefined, 0]; },
  }, value => value === wrapped ? entity : value);
  assert.equal(invoker.invoke('0x9cd27b0045628463'), 123);
  assert.equal(invoker.invoke(0x9cd27b0045628463n), 123);
  assert.equal(invoker.invoke('0x3FEF770D40960D5A', wrapped, true), vector);
  assert.equal(invoker.invoke('0xECB2FC7235A7D137', wrapped), matrix);
  assert.deepEqual(calls.pop(), [entity]);
  assert.equal(invoker.invoke('0xECB2FC7235A7D137', wrapped, null, undefined, vector, null), matrix);
  assert.deepEqual(calls.pop(), [entity, null, undefined, vector, null]);
  assert.equal(invoker.invoke('0x352A9F6BCF90081F', null, 1, 2, 3), fire);
  assert.deepEqual(calls.pop(), [null, 1, 2, 3]);
  assert.deepEqual(invoker.invoke('0xAE3CBE5BF394C9C9', wrapped), [undefined, 0]);
  assert.deepEqual(calls.pop(), [entity]);
});

test('standalone invoker refuses invalid hashes, missing input slots and unknown exports', () => {
  let called = false;
  const invoker = createInvoker({ getGameTimer: () => { called = true; return 1; } });
  for (const hash of [0x9cd27b0045628463, 42, -1n, 0x10000000000000000n, '0x1', '9CD27B0045628463',
    '0x9CD27B0045628463 ', '0x9CD27B004562846G', null, {}, undefined]) {
    assert.throws(() => invoker.invoke(hash), /Native hash/);
  }
  assert.equal(normalizeNativeHash(0n), '0x0000000000000000');
  assert.equal(normalizeNativeHash(0xffffffffffffffffn), '0xFFFFFFFFFFFFFFFF');
  assert.throws(() => invoker.invoke('0xFFFFFFFFFFFFFFFF'), /outside the MiNT native allowlist/);
  assert.throws(() => invoker.invoke('0x9CD27B0045628463', 1), /expects 0 arguments/);
  assert.throws(() => invoker.invoke('0xECB2FC7235A7D137'), /expects 1\.\.5 arguments/);
  assert.throws(() => invoker.invoke('0x352A9F6BCF90081F', 1, 2, 3), /expects 4 arguments/);
  assert.throws(() => invoker.invoke('0x15C40837039FFAF7'), /unavailable in this MiNT runtime/);
  assert.throws(() => createInvoker(null), /MiNT natives module/);
  assert.throws(() => createInvoker({}, null), /unwrap function/);
  assert.equal(called, false);
});

test('standalone invoker does not coerce native arguments or swallow host validation errors', () => {
  const failure = new TypeError('MiNT strict native argument validation');
  const invoker = createInvoker({ disableControlAction: (pad, control, disabled) => {
    assert.equal(pad, 0);
    assert.equal(control, 24);
    assert.equal(disabled, 1);
    throw failure;
  } });
  assert.throws(() => invoker.invoke('0xFE99B66D079CF6BC', 0, 24, 1), error => error === failure);
});

test('standalone invoker uses the built-in hash dispatcher when available', () => {
  const entity = { scriptID: 42 };
  const wrapped = { entity };
  const result = [undefined, { x: 1, y: 2, z: 3 }];
  const calls = [];
  const failure = new Error('MiNT native handler unavailable');
  const invoker = createInvoker({
    invoke: (hash, ...args) => {
      calls.push([hash, ...args]);
      if (hash === '0x9CD27B0045628463') throw failure;
      return result;
    },
    getEntityMatrix: () => assert.fail('Named fallback must not execute'),
  }, value => value === wrapped ? entity : value);
  assert.equal(invoker.invoke(0xecb2fc7235a7d137n, wrapped), result);
  assert.deepEqual(calls, [['0xECB2FC7235A7D137', entity]]);
  assert.throws(() => invoker.invoke('0xFFFFFFFFFFFFFFFF'), /outside the MiNT native allowlist/);
  assert.throws(() => invoker.invoke('0xECB2FC7235A7D137'), /expects 1\.\.5 arguments/);
  assert.equal(calls.length, 1);
  assert.throws(() => invoker.invoke('0x9CD27B0045628463'), error => error === failure);
});
