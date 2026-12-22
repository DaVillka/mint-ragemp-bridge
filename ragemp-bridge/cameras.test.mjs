import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCameras } from './cameras.js';
import { createGameApi } from './native-api.js';
import { nativeMap } from './native-map.generated.js';
import { Vector3 } from './shared.js';

function host() {
  const calls = [];
  const live = new Set();
  let nextHandle = 100;
  const natives = Object.fromEntries(Object.values(nativeMap).map(([name, result]) => [name, (...args) => {
    calls.push([name, ...args]);
    if (result === 'Vector3') return { x: 0, y: 0, z: 90 };
    if (result === 'Bool') return true;
    return result === 'Void' ? undefined : 1;
  }]));
  Object.assign(natives, {
    createCamWithParams: (...args) => { calls.push(['create', ...args]); live.add(++nextHandle); return nextHandle; },
    doesCamExist: handle => live.has(handle),
    destroyCam: (handle, flag) => { calls.push(['destroy', handle, flag]); live.delete(handle); },
    getRenderingCam: () => nextHandle,
  });
  return { calls, live, natives };
}

test('script camera creation, vectors, entity attachment, interpolation and ownership', () => {
  const { natives, calls } = host();
  const entity = { scriptID: 7 };
  const wrapper = { entity };
  const pool = createCameras(createGameApi(natives, value => value === wrapper ? entity : value));
  const camera = pool.new('default', new Vector3(1, 2, 3), new Vector3(10, 20, 30), 60);
  assert.deepEqual(calls.shift(), ['create', 'DEFAULT_SCRIPTED_CAMERA', 1, 2, 3, 10, 20, 30, 60, false, 2]);
  assert.equal(pool.length, 1);
  assert.equal(pool.at(camera.id), camera);
  assert.equal(pool.atHandle(camera.handle), camera);
  assert.equal(pool.exists(camera), true);
  assert.equal(pool.exists({}), false);
  camera.rotation = new Vector3(0, 0, 180);
  assert.deepEqual(calls.pop(), ['setCamRot', 101, 0, 0, 180, 2]);
  camera.position = [4, 5, 6];
  assert.deepEqual(calls.pop(), ['setCamCoord', 101, 4, 5, 6]);
  assert.deepEqual(camera.getCoord(), new Vector3(0, 0, 90));
  const direction = camera.getDirection();
  assert.ok(Math.abs(direction.x + 1) < 1e-10 && Math.abs(direction.y) < 1e-10);
  camera.attachTo(wrapper, 1, 2, 3);
  assert.deepEqual(calls.pop(), ['attachCamToEntity', 101, entity, 1, 2, 3, true]);
  camera.pointAt(wrapper);
  assert.deepEqual(calls.pop(), ['pointCamAtEntity', 101, entity, 0, 0, 0, true]);
  const other = pool.new('DEFAULT_SCRIPTED_CAMERA');
  assert.equal(pool.size, 2);
  assert.deepEqual([...pool], [camera, other]);
  pool.toArrayFast().pop();
  const visited = [];
  pool.forEachFast(item => visited.push(item));
  assert.deepEqual(visited, [camera, other]);
  camera.setActiveWithInterp(other, 1000, 1, 2);
  assert.deepEqual(calls.pop(), ['setCamActiveWithInterp', 101, 102, 1000, 1, 2]);
  camera.setActiveWithInterp(102, 1000);
  assert.deepEqual(calls.pop(), ['setCamActiveWithInterp', 101, 102, 1000, 1, 1]);
  assert.equal(camera.getNearDof(), 1);
  assert.equal(camera.playAnim('camera_anim', 'camera_dict', 1, 2, 3, 10, 20, 30, false, 2), true);
  assert.deepEqual(calls.pop(), ['playCamAnim', 101, 'camera_anim', 'camera_dict', 1, 2, 3, 10, 20, 30, false, 2]);
  natives.playCamAnim = () => false;
  assert.equal(camera.playAnim('camera_anim', 'camera_dict', 1, 2, 3, 10, 20, 30, true, 2), false);
  assert.throws(() => camera.getDofParam(123), /getNearDof\/getFarDof/);
  assert.throws(() => camera.setDofParam(123, 0.8), /setNearDof\/setFarDof\/setDofStrength\/setDofPlanes/);
  camera.destroy();
  assert.equal(camera.valid, false);
  assert.equal(pool.length, 1);
  assert.throws(() => camera.setActive(true), /destroyed/);
  assert.throws(() => camera.playAnim('camera_anim', 'camera_dict', 1, 2, 3, 10, 20, 30, false, 2), /destroyed/);
  camera.destroy();
  pool.dispose();
  assert.ok(calls.some(call => call[0] === 'renderScriptCams' && call[1] === false));
  assert.equal(other.valid, false);
  assert.throws(() => pool.new('default'), /disposed/);
  pool.dispose();
});

test('gameplay camera uses gameplay natives, never the current script camera handle', () => {
  const { natives, calls } = host();
  const pool = createCameras(createGameApi(natives));
  const camera = pool.new('gameplay');
  assert.equal(camera, pool.gameplay);
  assert.equal(pool.length, 0);
  assert.deepEqual(camera.position, new Vector3(0, 0, 90));
  assert.equal(calls.pop()[0], 'getGameplayCamCoord');
  assert.equal(camera.getFov(), 1);
  camera.setRelativePitch(30, 0.5);
  assert.deepEqual(calls.pop(), ['setGameplayCamRelativePitch', 30, 0.5]);
  camera.setActive(true);
  assert.deepEqual(calls.pop(), ['renderScriptCams', false, false, 0, true, false, 0]);
  assert.throws(() => camera.handle, /stable script camera handle/);
  assert.throws(() => camera.destroy(), /not supported/);
  pool.dispose();
  assert.equal(camera.valid, false);
  assert.throws(() => camera.getCoord(), /disposed/);
});

test('named cameras use the scripted GTA camera type', () => {
  const { natives, calls } = host();
  natives.createCamWithParams = (name, ...args) => {
    calls.push(['create', name, ...args]);
    return name === 'DEFAULT_SCRIPTED_CAMERA' ? 101 : 0;
  };
  natives.doesCamExist = handle => handle === 101;
  const pool = createCameras(createGameApi(natives));
  const camera = pool.new('utils.cam.0');
  assert.equal(camera.valid, true);
  assert.equal(calls[0][1], 'DEFAULT_SCRIPTED_CAMERA');
  pool.dispose();
});

test('dispose attempts every owned camera after a native failure and ignores foreign cameras', () => {
  const { natives, calls, live } = host();
  const failure = new Error('native destroy failed');
  natives.destroyCam = handle => { calls.push(['destroy', handle]); if (handle === 101) throw failure; live.delete(handle); };
  natives.getRenderingCam = () => 999;
  const pool = createCameras(createGameApi(natives));
  const first = pool.new('default');
  pool.new('default');
  assert.throws(() => first.destroy(), error => error === failure);
  assert.equal(first.valid, true);
  assert.throws(() => pool.dispose(), error => error === failure);
  assert.deepEqual(calls.filter(call => call[0] === 'destroy').map(call => call[1]), [101, 101, 102]);
  assert.equal(calls.some(call => call[0] === 'renderScriptCams'), false);
  assert.equal(pool.length, 0);
  pool.dispose();
  createCameras(createGameApi({})).dispose();
});
