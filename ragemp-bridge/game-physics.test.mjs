import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGameApi } from './native-api.js';
import { nativeMap } from './native-map.generated.js';
import { Vector3 } from './shared.js';

function fixture() {
  const calls = [], warnings = [];
  const results = new Map();
  const game = createGameApi({
    invoke(hash, ...args) {
      const [name] = nativeMap[hash];
      calls.push([name, ...args]);
      return results.get(name);
    },
  }, value => value?.host ?? value, undefined, { logWarning: message => warnings.push(message) });
  return { game, calls, results, warnings, dispose: () => game.dispose() };
}

test('rope adapters preserve handle outputs, legacy null materials and native failure results', () => {
  const { game: { rope }, calls, results, dispose } = fixture();
  const args = [1, 2, -3, 4, 5, 6, 12, 7, 11, 3, 0.25, false, true, true, 0.5, false];
  results.set('addRope', 101);
  assert.equal(rope.addRope(...args, 0), 101);
  assert.equal(rope.addRope(...args, 'rope'), 101);
  results.set('addRope', 0);
  assert.equal(rope.addRope(...args), 0);
  rope.loadRopeData(101, 'ropeFamily3');
  results.set('doesRopeExist', [true, 101]);
  assert.equal(rope.doesRopeExist(101), true);
  results.set('ropeDrawShadowEnabled', [undefined, 201]);
  assert.equal(rope.ropeDrawShadowEnabled(101, 1), 201);
  results.set('deleteRope', [undefined, 0]);
  assert.equal(rope.deleteRope(101), undefined);
  results.set('doesRopeExist', [false, 101]);
  assert.equal(rope.doesRopeExist(101), false);
  assert.deepEqual(calls, [
    ['addRope', ...args, null], ['addRope', ...args, 'rope'], ['addRope', ...args, null],
    ['loadRopeData', 101, 'ropeFamily3'], ['doesRopeExist', 101], ['ropeDrawShadowEnabled', 101, true],
    ['deleteRope', 101], ['doesRopeExist', 101],
  ]);
  calls.length = 0;
  for (const type of [-1, 1.5, 8, NaN]) {
    const invalid = [...args];
    invalid[7] = type;
    assert.throws(() => rope.addRope(...invalid), /Rope type/);
  }
  assert.throws(() => rope.addRope(...args, 1234), /material/);
  assert.throws(() => rope.loadRopeData(101, null), /preset/);
  dispose();
  assert.throws(() => rope.doesRopeExist(101), /disposed/);
  assert.throws(() => rope.addRope(...args), /disposed/);
  assert.deepEqual(calls, []);
});

test('rope attachment unwraps both entities and retains world positions, component IDs and optional bones', () => {
  const { game: { rope }, calls } = fixture();
  const first = { host: { scriptID: 81 } }, second = { host: { scriptID: 82 } };
  const positions = [1, -2, 3, 4, -5, 6, 10.5];
  rope.attachEntitiesToRope(60, first, second, ...positions, false, true, 0, 'chassis');
  rope.attachEntitiesToRope(61, 81, 82, ...positions, 2, 0);
  assert.throws(() => rope.attachEntitiesToRope(62, 81, 82, ...positions, -1, 2), /component/);
  assert.throws(() => rope.attachEntitiesToRope(62, 81, 82, ...positions, 0, 0, 5), /bone/);
  assert.deepEqual(calls, [
    ['attachEntitiesToRope', 60, first.host, second.host, ...positions, 0, 1, null, 'chassis'],
    ['attachEntitiesToRope', 61, 81, 82, ...positions, 2, 0, null, null],
  ]);
});

test('water checks keep misses and blocked probes distinct from water hits', () => {
  const { game: { water }, calls, results } = fixture();
  const ray = [3, 2, 9, 6, 5, -4];
  results.set('testProbeAgainstWater', [false, { x: 0, y: 0, z: 0 }]);
  assert.equal(water.testProbeAgainstWater(...ray), false);
  assert.equal(water.testProbeAgainstWater(...ray, false), false);
  assert.deepEqual(calls[0], ['testProbeAgainstWater', ...ray, new Vector3(0, 0, 0)]);
  const point = [[0, 0, 0]];
  results.set('testProbeAgainstWater', [true, { x: 4, y: 3, z: -1 }]);
  assert.equal(water.testProbeAgainstWater(...ray, point), true);
  assert.deepEqual(point, [[4, 3, -1]]);
  const height = [0];
  for (const status of [0, 1, 2]) {
    results.set('testVerticalProbeAgainstAllWater', [status, -3]);
    assert.equal(water.testVerticalProbeAgainstAllWater(3, 2, 9, 17, height), status === 1);
    assert.deepEqual(height, [-3]);
  }
});

test('the all-water line probe writes a full vector and returns true only for a water hit', () => {
  const { game: { water }, calls, results } = fixture();
  const ray = [1, 2, 3, 4, 5, -6, 511];
  for (const status of [0, 1, 2]) {
    const point = [[0, 0, 0]];
    results.set('testProbeAgainstAllWater', [status, { x: 3, y: 4, z: -2 }]);
    assert.equal(water.testProbeAgainstAllWater(...ray, point), status === 1);
    assert.deepEqual(calls.pop(), ['testProbeAgainstAllWater', ...ray, new Vector3(0, 0, 0)]);
    assert.deepEqual(point, [[3, 4, -2]]);
  }
});

test('animation event phase keeps the native boolean and independent writable output slots', () => {
  const { game: { entity }, calls, results } = fixture();
  const start = [0], end = [0];
  const args = ['animDict', 'clip', 'step'];
  results.set('findAnimEventPhase', [true, 0.25, 0.75]);
  assert.equal(entity.findAnimEventPhase(...args, start, end), true);
  assert.deepEqual([start, end], [[0.25], [0.75]]);
  results.set('findAnimEventPhase', [false, 0, 0]);
  assert.equal(entity.findAnimEventPhase(...args, 0, 0), false);
  assert.equal(entity.findAnimEventPhase(...args), false);
  assert.throws(() => entity.findAnimEventPhase(...args, start, start), /alias/);
  assert.throws(() => entity.findAnimEventPhase(null, 'clip', 'step'), /animation name/);
  assert.equal(calls.length, 3);
  results.set('findAnimEventPhase', [true]);
  assert.throws(() => entity.findAnimEventPhase(...args), /tuple/);
});

test('map animations preserve scene, clip, dictionary, optional GTA blend settings and native rejection', () => {
  const { game: { entity }, calls, results } = fixture();
  const target = [1, 2, 3, 0.5, -1];
  const args = [51, 'clip', 'dictionary', 4.5];
  results.set('playSynchronizedMapEntityAnim', false);
  assert.equal(entity.playSynchronizedMapEntityAnim(...target, ...args), false);
  results.set('playSynchronizedMapEntityAnim', true);
  assert.equal(entity.playSynchronizedMapEntityAnim(...target, ...args, -3, 8, 700), true);
  results.set('stopSynchronizedMapEntityAnim', false);
  assert.equal(entity.stopSynchronizedMapEntityAnim(...target, -8), false);
  assert.throws(() => entity.playSynchronizedMapEntityAnim(...target, 51, null, 'dict', 4), /animation name/);
  assert.deepEqual(calls, [
    ['playSynchronizedMapEntityAnim', 1, 2, 3, 0.5, 0xffffffff, ...args, -8, 0, 1000],
    ['playSynchronizedMapEntityAnim', 1, 2, 3, 0.5, 0xffffffff, ...args, -3, 8, 700],
    ['stopSynchronizedMapEntityAnim', 1, 2, 3, 0.5, 0xffffffff, -8],
  ]);
});

test('broken map props use the native search flags and require a nonempty location mask', () => {
  const { game: { object }, calls, results } = fixture();
  const args = [-1, 2, 3, 4, -1];
  results.set('hasClosestObjectOfTypeBeenBroken', false);
  assert.equal(object.hasClosestObjectOfTypeBeenBroken(...args, 1), false);
  results.set('hasClosestObjectOfTypeBeenBroken', true);
  assert.equal(object.hasClosestObjectOfTypeBeenBroken(...args, 2), true);
  assert.equal(object.hasClosestObjectOfTypeBeenBroken(...args), true);
  for (const flags of [0, 4, false, 1.5]) {
    assert.throws(() => object.hasClosestObjectOfTypeBeenBroken(...args, flags), /flags/);
  }
  assert.deepEqual(calls, [1, 2, 3].map(flags =>
    ['hasClosestObjectOfTypeBeenBroken', -1, 2, 3, 4, 0xffffffff, flags]));
});

test('door queries return numeric locks and original open ratios, visual glow creates no pickup', () => {
  const { game: { object }, calls, results, warnings, dispose } = fixture();
  results.set('getStateOfClosestDoorOfType', [undefined, true, -0.4]);
  assert.deepEqual(object.getStateOfClosestDoorOfType(-1, 1, 2, 3, 0, 0), { locked: 1, heading: -0.4 });
  results.set('getStateOfClosestDoorOfType', [undefined, false, 0]);
  assert.deepEqual(object.getStateOfClosestDoorOfType(88, 1, 2, 3), { locked: 0, heading: 0 });
  object.removeDoorFromSystem(-1);
  object.highlightPlacementCoords(5, 6, 7, 3);
  for (let i = 0; i < 2; ++i) assert.equal(object.createPortablePickup2(99, 1, 2, 3, true, 33), undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /mp\.game\.object\.createPortablePickup2.*server mp\.pickups\.new/);
  assert.deepEqual(calls, [
    ['getStateOfClosestDoorOfType', 0xffffffff, 1, 2, 3, false, 0],
    ['getStateOfClosestDoorOfType', 88, 1, 2, 3, false, 0],
    ['removeDoorFromSystem', 0xffffffff, false], ['renderFakePickupGlow', 5, 6, 7, 3],
  ]);
  dispose();
  assert.throws(() => object.createPortablePickup2(), /disposed/);
});

test('closest road preserves both endpoint vectors, lanes, width, terminal option and failure', () => {
  const { game: { pathfind }, calls, results } = fixture();
  const query = [10, 20, -2, 18, 3];
  const south = [[0, 0, 0]], north = [[0, 0, 0]], lanes1 = [0], lanes2 = [0], width = [0];
  const vacant = new Vector3(0, 0, 0);
  results.set('getClosestRoad', [true, { x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 }, 3, 2, 1.5]);
  assert.equal(pathfind.getClosestRoad(...query, south, north, lanes1, lanes2, width, false), true);
  assert.deepEqual([south, north, lanes1, lanes2, width], [[[1, 2, 3]], [[4, 5, 6]], [3], [2], [1.5]]);
  results.set('getClosestRoad', [false, vacant, vacant, 0, 0, 0]);
  assert.equal(pathfind.getClosestRoad(...query, 0, 0, 0, 0, 0, 1), false);
  assert.equal(pathfind.getClosestRoad(...query, false), false);
  assert.equal(pathfind.getClosestRoad(...query), false);
  assert.throws(() => pathfind.getClosestRoad(...query, 0, 0, 0), /arguments/);
  assert.deepEqual(calls, [false, true, false, true].map(flag =>
    ['getClosestRoad', ...query, vacant, vacant, 0, 0, 0, flag]));
});

test('path areas retain bounds, preserve current pedestrian tasks and avoid GTA network broadcasts', () => {
  const { game: { pathfind }, calls } = fixture();
  const area = [10, -20, -3, 40, 9, 12];
  pathfind.setPedPathsInArea(...area, 1);
  pathfind.setPedPathsBackToOriginal(...area);
  pathfind.setRoadsBackToOriginal(...area);
  pathfind.setRoadsBackToOriginalInAngledArea(...area, 1.75);
  assert.deepEqual(calls, [
    ['setPedPathsInArea', ...area, true, false], ['setPedPathsBackToOriginal', ...area, false],
    ['setRoadsBackToOriginal', ...area, false], ['setRoadsBackToOriginalInAngledArea', ...area, 1.75, false],
  ]);
});
