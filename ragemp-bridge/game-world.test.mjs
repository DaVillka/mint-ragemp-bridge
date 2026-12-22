import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGameApi } from './native-api.js';
import { nativeMap } from './native-map.generated.js';

function setup(responses = {}) {
  const calls = [], warnings = [];
  const game = createGameApi({ invoke(hash, ...args) {
    const [name] = nativeMap[hash];
    calls.push([name, ...args]);
    return responses[name];
  } }, v => v?.scriptID ?? v, undefined, { logWarning: message => warnings.push(message) });
  return { game, calls, warnings };
}

test('legacy traffic clearing stays local, group lighting does not toggle the city', () => {
  const { game, calls, warnings } = setup();
  const old = [1, 2, 3, 10000, false, false, false, false, false, 0];
  game.gameplay.clearAreaOfVehicles(...old);
  assert.deepEqual(calls.pop(), ['clearAreaOfVehicles', ...old.slice(0, 9), false, true]);
  old[8] = true;
  game.gameplay.clearAreaOfVehicles(...old, false);
  assert.deepEqual(calls.pop().slice(-3), [false, false, false]);
  game.graphics.resetLightsState();
  for (let i = 0; i < 17; ++i) game.graphics.setLightsState(i, true);
  assert.equal(calls.length, 0);
  assert.equal(warnings.length, 3);
});

test('local train creation requires the declared index and a loaded consist', () => {
  const calls = [];
  let index = -1, loaded = false;
  const game = createGameApi({ invoke(hash, ...args) {
    const [name] = nativeMap[hash];
    if (name === 'getMissionTrainConfigIndexByName') {
      if (index instanceof Error) throw index;
      return index;
    }
    if (name === 'getHashKey') return args[0] === 'engine' ? 12 : 13;
    if (name === 'hasModelLoaded') return loaded;
    calls.push([name, ...args]);
    return 42;
  } }, undefined, undefined, {}, undefined, () => {}, { 8: { name: 'testTrain', models: ['engine', 'trailer'] } });
  const spawn = (id, network = false) => game.vehicle.createMissionTrain(id, 1, 2, 3, true, network);
  assert.equal(spawn(28), 0);
  assert.equal(spawn(8), 0);
  index = 8;
  assert.equal(spawn(8), 0);
  loaded = true;
  assert.equal(spawn(8, true), 0);
  index = new Error('native handler raised an exception');
  assert.equal(spawn(8), 0);
  index = 8;
  assert.equal(spawn(8), 42);
  assert.deepEqual(calls, [['createMissionTrain', 8, 1, 2, 3, true, false, false]]);
});

test('short native forms add only verified trailing flags, without widening raw native hashes', () => {
  const { game, calls } = setup();
  for (const [hash, name, length, flag] of [
    ['0x3882114BDE571AD4', 'setEntityInvincible', 2, false],
    ['0x6B9BBD38AB0796DF', 'attachEntityToEntity', 15, false],
    ['0x2BC54A8188768488', 'drawSpriteNamedRendertarget', 11, false],
    ['0x8E04FEDD28D42462', 'playPedAmbientSpeechNative', 3, true],
    ['0x14E56BC5B5DB6A19', 'setPedAmmo', 3, false],
  ]) {
    const args = Array(length).fill(0);
    game.invoke(hash, ...args);
    assert.equal(calls.at(-1)[0], name);
    assert.equal(calls.at(-1).at(-1), flag);
    game.invoke(hash, ...args, !flag);
    assert.equal(calls.at(-1).at(-1), !flag);
    assert.throws(() => game.invoke(hash, ...args.slice(1)), /expects/);
  }
  const fx = ['smoke', 1, 2, 3, 0, 0, 0, 1, false, false, false];
  game.graphics.startParticleFxNonLoopedAtCoord(...fx, false);
  assert.deepEqual(calls.pop(), ['startParticleFxNonLoopedAtCoord', ...fx]);
  assert.throws(() => game.graphics.startParticleFxNonLoopedAtCoord(...fx, true), /expects/);
});

test('the legacy text entry extension follows the resource GXT lifetime', () => {
  const rows = [];
  const game = createGameApi({}, undefined, undefined, {
    addGxtText: (...args) => rows.push(args), removeGxtText: key => rows.push([key]),
  });
  game.invoke('0x32ca01c3', 'R_LABEL', 'Hello');
  assert.throws(() => game.invoke('0x32ca01c4', 'R_LABEL', 'Hello'), /hash/);
  assert.throws(() => game.invoke('0x32ca01c3', 'R_LABEL'), /expects/);
  assert.throws(() => game.invokeString('0x32ca01c3', 'R_LABEL', 'Hello'), /Void/);
  game.dispose();
  assert.deepEqual(rows, [['R_LABEL', 'Hello'], ['R_LABEL']]);
});

test('legacy damage setters warn once per call site name and never send a native', () => {
  const { game, calls, warnings } = setup();
  for (let i = 0; i < 2; i++) {
    game.weapon.cancelCurrentDamageEvent();
    game.weapon.setCurrentDamageEventAmount(1000);
    game.weapon.setEnableLocalOutgoingDamage(true);
  }
  assert.equal(warnings.length, 3);
  assert.ok(warnings.every(message => message.includes('server')));
  assert.deepEqual(calls, []);
});

test('legacy graphics aliases preserve the command associated with each old hash', () => {
  const { game: { graphics: g }, calls } = setup({
    requestScaleformMovieSkipRenderWhilePaused: 6, getScaleformMovieMethodReturnValueString: 'ok',
    isTvshowCurrentlyPlaying: false,
  });
  assert.equal(g.requestScaleformMovie3('movie'), 6);
  g.setScreenDrawPosition(76, 84);
  g.setFrozenRenderingDisabled(1);
  assert.equal(g.sittingTv(9), 'ok');
  assert.equal(g.loadTvChannel(-1), false);
  assert.deepEqual(calls, [['requestScaleformMovieSkipRenderWhilePaused', 'movie'], ['setScriptGfxAlign', 76, 84],
    ['togglePausedRenderphases', true], ['getScaleformMovieMethodReturnValueString', 9],
    ['isTvshowCurrentlyPlaying', 0xffffffff]]);
});

test('local FX preserve scale, inversion, handles and bone indices in both declarations', () => {
  const { game: { graphics: g }, calls, warnings } = setup({
    startParticleFxLoopedOnEntity: 18, startParticleFxNonLoopedOnEntity: true,
  });
  const start = ['fx', { scriptID: 90 }, 1, 2, 3, 4, 5, 6], tail = [0.25, true, false, true];
  assert.equal(g.startParticleFxLoopedOnEntity2(...start, ...tail), 18);
  g.startParticleFxLoopedOnEntityBone2(...start, 25, ...tail);
  g.startParticleFxNonLoopedOnPedBone2(...start, 26, ...tail);
  g.startParticleFxNonLoopedAtCoord2('fx', 1, 2, 3, 4, 5, 6, ...tail);
  for (const placeholder of [[], [-1], [0]]) {
    assert.equal(g.startParticleFxNonLoopedOnEntity2(...start, ...placeholder, ...tail), true);
  }
  assert.throws(() => g.startParticleFxNonLoopedOnEntity2(...start, 25, ...tail), /specific ped bone/);
  const effect = ['fx', 90, 1, 2, 3, 4, 5, 6];
  assert.deepEqual(calls, [['startParticleFxLoopedOnEntity', ...effect, ...tail],
    ['startParticleFxLoopedOnEntityBone', ...effect, 25, ...tail],
    ['startParticleFxNonLoopedOnPedBone', ...effect, 26, ...tail],
    ['startParticleFxNonLoopedAtCoord', 'fx', 1, 2, 3, 4, 5, 6, ...tail],
    ...Array(3).fill(['startParticleFxNonLoopedOnEntity', ...effect, ...tail])]);
  assert.equal(warnings.length, 5);
  assert.ok(warnings.every(message => message.includes('Local effect only')));
});

test('vehicle creation stays local and train handles are updated by GTA', () => {
  const { game, calls, warnings } = setup({
    createVehicle: 12, deleteMissionTrain: [undefined, 0], setMissionTrainAsNoLongerNeeded: [undefined, 0],
    doesVehicleExistWithDecorator: 12,
  });
  const v = game.vehicle;
  assert.equal(v.createVehicle(-1, 1, 2, 3, 90, false, false), 12);
  for (const network of [1, true]) assert.equal(v.createVehicle(0, 0, 0, 0, 0, network, true), 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /mp.vehicles.new on the server/);
  assert.equal(v.doesVehicleExistWithDecorator('tag'), true);
  v.setCargobobHookPosition({ scriptID: 12 }, 3, 5, 1);
  const train = [14];
  assert.equal(v.deleteMissionTrain(train), 0);
  assert.equal(train[0], 0);
  assert.equal(v.setMissionTrainAsNoLongerNeeded(15, false), 0);
  assert.deepEqual(calls, [['createVehicle', 0xffffffff, 1, 2, 3, 90, false, false, false],
    ['doesVehicleExistWithDecorator', 'tag'], ['setPickupRopeLengthForCargobob', 12, 3, 5, true],
    ['deleteMissionTrain', 14], ['setMissionTrainAsNoLongerNeeded', 15, false]]);
  game.dispose();
  assert.throws(() => v.createVehicle(1, 2, 3, 4, 90, true), /disposed/);
});

test('ped lookup supports omitted, scalar and writable outputs without returning stale handles', () => {
  const answers = { getClosestPed: [true, 51], getGroupSize: [undefined, 1, 5] };
  const { game: { ped }, calls } = setup(answers);
  const search = [1, 2, 3, 20, false, true], flags = [false, true, -1], ref = [0];
  assert.equal(ped.getClosestPed(...search, ...flags), 51);
  assert.equal(ped.getClosestPed(...search, 0, ...flags), 51);
  assert.equal(ped.getClosestPed(...search, ref, ...flags), 51);
  assert.deepEqual(calls, Array(3).fill(['getClosestPed', ...search, 0, ...flags]));
  assert.equal(ref[0], 51);
  answers.getClosestPed = [false, 51];
  assert.equal(ped.getClosestPed(...search, ref, ...flags), 0);
  const leader = [0], count = [0];
  assert.equal(ped.getGroupSize(7, leader, count), 5);
  assert.deepEqual([leader[0], count[0]], [1, 5]);
  assert.throws(() => ped.getGroupSize(7, leader, leader), /alias/);
});

test('ped tints, scenario areas and shocking events use their original commands', () => {
  const { game: { ped, decisionevent: d }, calls, warnings } = setup({
    getPedheadshotTxdString: 'txd', addScenarioBlockingArea: 25, addShockingEventForEntity: 11,
    removeShockingEvent: true,
  });
  assert.equal(ped.getPeadheadshotTxdString(20), 'txd');
  for (const part of ['Hair', 'Blush', 'Lipstick']) ped['isAValid' + part + 'Color'](2);
  assert.equal(ped.addScenarioBlockingArea(1, 2, 3, 4, 5, 6, true), 25);
  assert.equal(warnings.length, 1);
  d.addShockingEventAtPosition(1, 2, 3, 4, 5);
  assert.equal(d.addShockingEventForEntity(2, { scriptID: 31 }, 5), 11);
  d.suppressShockingEvent(2);
  assert.equal(d.removeShockingEvent(11), true);
  assert.deepEqual(calls, [['getPedheadshotTxdString', 20], ['isPedHairTintForBarber', 2],
    ['isPedBlushTintForBarber', 2], ['isPedLipstickTintForBarber', 2],
    ['addScenarioBlockingArea', 1, 2, 3, 4, 5, 6, false, true, true, true],
    ['addShockingEventAtPosition', 1, 2, 3, 4, 5], ['addShockingEventForEntity', 2, 31, 5],
    ['suppressShockingEventTypeNextFrame', 2], ['removeShockingEvent', 11]]);
});

test('legacy weather, number and incident results are scalars with optional references', () => {
  const { game: { gameplay: g }, calls } = setup({
    getCurrWeatherState: [undefined, 3, 7, 0.5], stringToInt: [true, -5],
    createIncident: [true, 8], createIncidentWithEntity: [false, 19],
  });
  const from = [0], to = [0], blend = [0], id = [0];
  assert.equal(g.getWeatherTypeTransition(from, to, blend), 0.5);
  assert.deepEqual([from[0], to[0], blend[0]], [3, 7, 0.5]);
  assert.equal(g.stringToInt('-5', 0), -5);
  assert.equal(g.createIncident(1, 2, 3, 4, 5, 6, id), 8);
  assert.equal(id[0], 8);
  assert.equal(g.createIncidentWithEntity(2, { scriptID: 90 }, 3, 4), 0);
  assert.deepEqual(calls.slice(-2), [['createIncident', 1, 2, 3, 4, 5, 6, 0, 0, 0],
    ['createIncidentWithEntity', 2, 90, 3, 4, 0, 0, 0]]);
});
