import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { createGameApi, normalizeNativeHash } from './native-api.js';
import { nativeMap } from './native-map.generated.js';
import { installNativeAliases, nativeAliasCounts } from './native-aliases.generated.js';
import { Vector3 } from './shared.js';

// SDK parity checks require the optional MiNT source tree. All dispatch tests run standalone.
const hostRoot = process.env.MINT_SOURCE_ROOT;
const hostTest = hostRoot ? test : test.skip;
const readHost = file => readFile(resolve(hostRoot, file), 'utf8');

test('clock uses the synchronized connection and automatic engine start is resource-owned', () => {
  const changes = [];
  let time = 0;
  const game = createGameApi({}, undefined, undefined, {
    getNetTime: () => time,
    toggleVehicleEngineAutoStart: value => changes.push(value),
  });
  assert.equal(game.time.serverTickCount, 0);
  time = 5432198765;
  assert.equal(game.time.serverTickCount, time);
  assert.throws(() => { game.time.serverTickCount = 0; }, TypeError);
  assert.equal(game.vehicle.defaultEngineBehaviour, true);
  assert.throws(() => { game.vehicle.defaultEngineBehaviour = 0; }, TypeError);
  game.vehicle.defaultEngineBehaviour = false;
  game.vehicle.defaultEngineBehaviour = false;
  assert.equal(game.vehicle.defaultEngineBehaviour, false);
  assert.deepEqual(changes, [false]);
  game.dispose();
  game.dispose();
  assert.deepEqual(changes, [false, true]);
  assert.throws(() => { game.vehicle.defaultEngineBehaviour = false; }, /disposed/);
  assert.throws(() => game.time.serverTickCount, /disposed/);
  const legacy = createGameApi({});
  assert.throws(() => { legacy.vehicle.defaultEngineBehaviour = false; }, /toggleVehicleEngineAutoStart/);
  assert.equal(legacy.vehicle.defaultEngineBehaviour, true);
});

test('legacy startup respawn controls call the catalogued MISC natives', () => {
  const calls = [];
  const names = ['pauseDeathArrestRestart', 'ignoreNextRestart', 'setFadeInAfterDeathArrest',
    'setFadeOutAfterDeath', 'setFadeInAfterLoad'];
  const game = createGameApi(Object.fromEntries(names.map(name => [name, value => calls.push([name, value])])));
  game.gameplay.disableAutomaticRespawn(true);
  game.gameplay.ignoreNextRestart(true);
  game.gameplay.setFadeInAfterDeathArrest(false);
  game.gameplay.setFadeOutAfterDeath(false);
  game.gameplay.setFadeInAfterLoad(false);
  assert.deepEqual(calls, names.map((name, i) => [name, i < 2]));
});

test('legacy HUD colour and weapon impact adapters preserve exact native outputs', () => {
  const calls = [];
  const game = createGameApi({
    replaceHudColourWithRgba: (...args) => calls.push(args),
    getPedLastWeaponImpactCoord: ped => { calls.push(ped); return [true, { x: 1, y: 2, z: 3 }]; },
  });
  game.ui.setHudColour(18, 182, 211, 0, 0);
  assert.deepEqual(calls.pop(), [18, 182, 211, 0, 0]);
  assert.deepEqual(game.weapon.getLastPedWeaponImpactCoord(42), { result: true, coords: new Vector3(1, 2, 3) });
  assert.equal(calls.pop(), 42);
});

test('hash invocation uses exact catalog signatures, native handles and RAGE result types', () => {
  const hostEntity = { scriptID: 42 };
  const wrapper = { hostEntity };
  const calls = [];
  const natives = {
    getGameTimer: () => 123,
    getFrameTime: () => 0.02,
    getEntityCoords: (entity, alive) => {
      calls.push([entity, alive]);
      return { x: 1, y: 2, z: 3 };
    },
    getDisplayNameFromVehicleModel: hash => {
      assert.equal(hash, 0xffffffff);
      return 'ADDER';
    },
    disableControlAction: (...args) => calls.push(args),
    requestModel: model => calls.push(model),
    getEntityRotation: (...args) => { calls.push(args); return { x: 0, y: 0, z: 0 }; },
    getCamRot: (...args) => { calls.push(args); return { x: 0, y: 0, z: 0 }; },
    getDistanceBetweenCoords: (...args) => { calls.push(args); return 3; },
  };
  const game = createGameApi(natives, value => value === wrapper ? hostEntity : value);
  assert.equal(game.invoke('0x9cd27b0045628463'), 123);
  assert.equal(game.invoke(0x9cd27b0045628463n), 123);
  assert.equal(game.invokeFloat('0x15C40837039FFAF7'), 0.02);
  assert.equal(game.invokeString('0xB215AAC32D25D019', -1), 'ADDER');
  assert.deepEqual(game.invokeVector3('0x3FEF770D40960D5A', wrapper, 1), new Vector3(1, 2, 3));
  assert.deepEqual(calls.pop(), [hostEntity, true]);
  game.entity.getRotation(wrapper);
  assert.deepEqual(calls.pop(), [hostEntity, 2]);
  game.cam.getRot(7);
  assert.deepEqual(calls.pop(), [7, 2]);
  game.gameplay.getDistanceBetweenCoords(0, 0, 0, 1, 2, 3);
  assert.deepEqual(calls.pop(), [0, 0, 0, 1, 2, 3, true]);
  assert.deepEqual(game.entity.getCoords(wrapper), new Vector3(1, 2, 3));
  assert.deepEqual(calls.pop(), [hostEntity, true]);
  game.controls.disableControlAction(0, 24, 0);
  assert.deepEqual(calls.pop(), [0, 24, false]);
  game.streaming.requestModel(0xffffffff);
  assert.equal(calls.pop(), 0xffffffff);
  assert.equal(game.gameplay.getGameTimer(), 123);
  assert.equal(game.vehicle.getDisplayNameFromModel(0xffffffff), 'ADDER');
  assert.equal(game.pad, game.controls);
  assert.equal(game.misc, game.gameplay);
  assert.equal(game.clock, game.time);
  assert.equal(game.hud, game.ui);
});

test('animation natives preserve start phase and the complete integer IK mask', async () => {
  const calls = [];
  const game = createGameApi({ taskPlayAnim: (...args) => calls.push(args) });
  const hash = '0xEA47FE3719165B94';
  assert.deepEqual(nativeMap[hash][2].slice(-4), ['Float', 'Bool', 'Int', 'Bool']);
  game.task.playAnim(42, 'dict', 'clip');
  assert.deepEqual(calls.pop(), [42, 'dict', 'clip', 8, -8, -1, 0, 0, false, 0, false]);
  const args = [42, 'dict', 'clip', 4, -4, 100, 32, 0.5, true, 33, true];
  game.task.playAnim(...args);
  assert.deepEqual(calls.pop(), args);
  game.task.taskPlayAnim(...args);
  assert.deepEqual(calls.pop(), args);
  game.invoke(hash, ...args);
  assert.deepEqual(calls.pop(), args);
});

hostTest('animation natives match the host catalog and SDK declarations', async () => {
  const [catalog, declarations] = await Promise.all([
    readHost('client-core-scripting/Source/NativeCatalog.generated.cpp'),
    readHost('sdk/packages/npm/natives/index.d.ts'),
  ]);
  const offset = Number(catalog.match(/NativeDescriptor\{ "taskPlayAnim", 0xEA47FE3719165B94ULL, ValueKind::Void, (\d+),/)?.[1]);
  const allKinds = [...catalog.matchAll(/ParameterDescriptor\{ ValueKind::(\w+), ParameterMode::(?:Input|InOut) \}/g)]
    .map(([, kind]) => kind);
  assert.ok(Number.isSafeInteger(offset));
  assert.deepEqual(allKinds.slice(offset + 7, offset + 11), ['Float', 'Bool', 'Int', 'Bool']);
  assert.match(declarations, /export function taskPlayAnim\([^;]+startPhase: number, phaseControlled: boolean, ikFlags: number, allowOverrideCloneUpdate: boolean\): void;/);
});

test('unsupported hashes, invalid references, arity and return reinterpretations fail before dispatch', () => {
  let calls = 0;
  const game = createGameApi({
    getGameTimer: () => { calls++; return 1; },
    getEntityMatrix: () => { calls++; return []; },
    getPedLastWeaponImpactCoord: () => { calls++; return [true, { x: 1, y: 2, z: 3 }]; },
  });
  for (const hash of [0x9cd27b0045628463, 42, -1n, 0x10000000000000000n, '0x1', '9CD27B0045628463',
    '0x9CD27B0045628463 ', '0x9CD27B004562846G', null, {}, undefined]) {
    assert.throws(() => game.invoke(hash), /Native hash/);
  }
  assert.equal(normalizeNativeHash(0n), '0x0000000000000000');
  assert.equal(normalizeNativeHash(0xffffffffffffffffn), '0xFFFFFFFFFFFFFFFF');
  assert.throws(() => game.invoke('0xFFFFFFFFFFFFFFFF'), /outside the MiNT native allowlist/);
  assert.throws(() => game.invokeFloat('0x9CD27B0045628463'), /returns Int, not Float/);
  assert.throws(() => game.invokeString('0x9CD27B0045628463'), /returns Int, not String/);
  assert.throws(() => game.invokeVector3('0x9CD27B0045628463'), /returns Int, not Vector3/);
  assert.throws(() => game.invoke('0x9CD27B0045628463', 0), /expects 0 arguments/);
  assert.throws(() => game.invoke('0x3FEF770D40960D5A', 42), /expects 2 arguments/);
  assert.throws(() => game.invoke('0xECB2FC7235A7D137', 42, null, null, null, null), /output reference/);
  assert.throws(() => game.invoke('0x6C4D0409BA1A2BC2', 42, [0, 0, 0]), /output reference/);
  assert.throws(() => game.invoke('0x15C40837039FFAF7'), /unavailable in this MiNT runtime/);
  assert.equal(calls, 0);
});

test('joaat reuses successful native results with bounded exact-string keys and unchanged array semantics', () => {
  const calls = [];
  let retry = true;
  const values = new Map([
    ['', 0], ['ADDER', 1], ['adder', 2], ['a/b', 3], ['a\\b', 4], ['İ', 5], ['Я', 6], ['🔫', 7],
  ]);
  const game = createGameApi({ getHashKey(value) {
    calls.push(value);
    if (value === 'retry' && retry) { retry = false; throw new Error('native temporarily unavailable'); }
    if (typeof value !== 'string' || value.includes('\0')) throw new TypeError('native input rejected');
    return values.get(value) ?? 99;
  } });
  const inputs = [...values.keys()];
  assert.deepEqual(game.joaat(inputs), [...values.values()]);
  assert.deepEqual(game.joaat(inputs), [...values.values()]);
  assert.deepEqual(calls, inputs, 'Case, Unicode and path strings retain exact original native inputs');
  assert.equal(game.joaat(''), 0, 'A zero hash is cached');
  assert.equal(calls.length, inputs.length);
  const sparse = []; sparse[2] = 'adder';
  const sparseResult = game.joaat(sparse);
  assert.equal(sparseResult.length, 3);
  assert.equal(0 in sparseResult, false);
  assert.equal(sparseResult[2], 2);
  for (const value of [null, undefined, 42, {}, 'a\0b']) {
    const before = calls.length;
    assert.throws(() => game.joaat(value), /native input rejected/);
    assert.throws(() => game.joaat(value), /native input rejected/);
    assert.equal(calls.length, before + 2, 'Invalid input still reaches native validation on every call');
  }
  assert.throws(() => game.joaat('retry'), /temporarily unavailable/);
  assert.equal(game.joaat('retry'), 99);
  assert.equal(game.joaat('retry'), 99);
  assert.equal(calls.filter(value => value === 'retry').length, 2, 'Failed calls are retried, then cached after success');
  const long = 'x'.repeat(257);
  game.joaat(long); game.joaat(long);
  assert.equal(calls.filter(value => value === long).length, 2, 'Long strings cannot grow retained cache memory');

  const misses = [];
  const bounded = createGameApi({ getHashKey(value) { misses.push(value); return 7; } });
  for (let i = 0; i < 256; i++) bounded.joaat(String(i));
  bounded.joaat('0');
  assert.equal(misses.length, 256);
  bounded.joaat('256');
  bounded.joaat('0');
  assert.equal(misses.length, 258, 'The oldest entry is evicted at the fixed capacity');
  bounded.joaat('255');
  assert.equal(misses.length, 258, 'Unrelated retained entries survive eviction');
});

test('RAGE distance, coordinate offsets and ground height use existing MiNT natives', () => {
  const calls = [];
  let found = true;
  const game = createGameApi({
    getDistanceBetweenCoords: (...args) => { calls.push(args); return 13; },
    getOffsetFromCoordAndHeadingInWorldCoords: (...args) => {
      calls.push(args);
      return { x: 12, y: 23, z: 34 };
    },
    getGroundZFor3dCoord: (...args) => { calls.push(args); return [found, found ? -12.5 : 999]; },
  });
  assert.equal(game.system.vdist(0, 0, 0, 3, 4, 12), 13);
  assert.deepEqual(calls.pop(), [0, 0, 0, 3, 4, 12, true]);
  assert.deepEqual(game.object.getObjectOffsetFromCoords(10, 20, 30, 90, 2, 3, 4), new Vector3(12, 23, 34));
  assert.deepEqual(calls.pop(), [10, 20, 30, 90, 2, 3, 4]);
  assert.throws(() => game.object.getObjectOffsetFromCoords(1, 2, 3), /expects 7 arguments/);
  assert.equal(game.gameplay.getGroundZFor3dCoord(1, 2, 300, 0, false), -12.5);
  assert.deepEqual(calls.pop(), [1, 2, 300, 0, false, false]);
  assert.equal(game.gameplay.getGroundZFor3dCoord(1, 2, 300, 1.4, false), -12.5);
  assert.deepEqual(calls.pop(), [1, 2, 300, 1.4, false, false]);
  assert.equal(game.gameplay.getGroundZFor3dCoord(1, 2, 300, -5, true), -12.5);
  assert.deepEqual(calls.pop(), [1, 2, 300, -5, true, false]);
  assert.equal(game.gameplay.getGroundZFor3dCoord(1, 2, 300, false, true), -12.5);
  assert.deepEqual(calls.pop(), [1, 2, 300, 0, false, true]);
  assert.equal(game.gameplay.getGroundZFor3dCoord(1, 2, 300), -12.5);
  assert.deepEqual(calls.pop(), [1, 2, 300, 0, false, false]);
  assert.throws(() => game.gameplay.getGroundZFor3dCoord(1, 2, 300, NaN, true), /groundZ/);
  found = false;
  assert.equal(game.gameplay.getGroundZFor3dCoord(1, 2, 300, true, true), 0);
  assert.deepEqual(calls.pop(), [1, 2, 300, 0, true, true]);
  assert.equal(game.gameplay.getGroundZFor3dCoord(1, 2, 300, 1.4, false), 0);
  assert.deepEqual(calls.pop(), [1, 2, 300, 1.4, false, false]);
});

test('fullscreen scaleform flags keep catalog defaults and facial idle accepts a null dictionary', () => {
  const calls = [];
  const game = createGameApi({
    drawScaleformMovieFullscreen: (...args) => calls.push(args),
    setFacialIdleAnimOverride: (...args) => calls.push(args),
  });
  game.graphics.drawScaleformMovieFullscreen(14);
  assert.deepEqual(calls.pop(), [14, 255, 255, 255, 255, 0]);
  for (const flag of [false, true, 2]) {
    game.graphics.drawScaleformMovieFullscreen(14, 0, 111, 12, 130, flag);
    assert.deepEqual(calls.pop(), [14, 0, 111, 12, 130, Number(flag)]);
  }
  game.invoke('0xFFC24B988B938B38', 11, 'mood_happy_1', 0);
  assert.deepEqual(calls.pop(), [11, 'mood_happy_1', null]);
  for (const dict of [null, 'custom', '0']) {
    game.ped.setFacialIdleAnimOverride(11, 'mood_happy_1', dict);
    assert.deepEqual(calls.pop(), [11, 'mood_happy_1', dict]);
  }
});

test('RAGE legacy native names retain catalog arguments and local player identity', () => {
  const calls = [];
  const aliases = [
    ['cam', 'clampGameplayCamYaw', 'setThirdPersonCamRelativeHeadingLimitsThisUpdate', [-45, 45]],
    ['graphics', 'drawScaleformMovie3dNonAdditive', 'drawScaleformMovie3dSolid', Array(14).fill(1)],
    ['graphics', 'drawSpotLightWithShadow', 'drawShadowedSpotLight', Array(15).fill(1)],
    ['graphics', 'getScreenAspectRatio', 'getAspectRatio', [false]],
    ['graphics', 'pushScaleformMovieFunctionParameterString', 'scaleformMovieMethodAddParamPlayerNameString', ['text']],
    ['graphics', 'setPtfxAssetNextCall', 'useParticleFxAsset', ['core']],
    ['graphics', 'transitionFromBlurred', 'triggerScreenblurFadeOut', [500]],
    ['graphics', 'transitionToBlurred', 'triggerScreenblurFadeIn', [500]],
    ['object', 'doorControl', 'setLockedUnstreamedInDoorOfType', [-1, 1, 2, 3, true, 0, 0, 0]],
    ['streaming', 'setFocusArea', 'setFocusPosAndVel', [1, 2, 3, 0, 0, 0]],
    ['ui', 'getBlipInfoIdCoord', 'getBlipCoords', [42]],
    ['ui', 'getLabelText', 'getFilenameForAudioConversation', ['ADDER']],
    ['ui', 'setCursorSprite', 'setMouseCursorStyle', [1]],
    ['ui', 'setTextEntry', 'beginTextCommandDisplayText', ['STRING']],
    ['vehicle', 'getVehicleModelMaxSpeed', 'getVehicleModelEstimatedMaxSpeed', [-1]],
  ];
  const natives = Object.fromEntries(aliases.map(([, , name]) => [name, (...args) => {
    calls.push([name, ...args]);
    return name === 'getBlipCoords' ? { x: 1, y: 2, z: 3 } : undefined;
  }]));
  Object.assign(natives, {
    playerId: () => 7,
    resetPlayerStamina: player => calls.push(['stamina', player]),
    setPlayerHealthRechargeMultiplier: (...args) => calls.push(['recharge', ...args]),
  });
  const game = createGameApi(natives);
  for (const [namespace, alias, name, args] of aliases) {
    const result = game[namespace][alias](...args);
    assert.deepEqual(calls.pop(), [name, ...args.map(value => value === -1 ? 0xffffffff : value)]);
    if (name === 'getBlipCoords') assert.deepEqual(result, new Vector3(1, 2, 3));
  }
  game.player.resetStamina();
  assert.deepEqual(calls.pop(), ['stamina', 7]);
  game.player.setHealthRechargeMultiplier(0);
  assert.deepEqual(calls.pop(), ['recharge', 7, 0]);
  assert.throws(() => game.graphics.drawSpotLightWithShadow(1), /expects 15 arguments/);
  assert.throws(() => game.wait(0), /not supported.*Refactor.*async.*waitAsync/);
  assert.deepEqual(calls, [], 'unsupported APIs fail before native dispatch');
});

test('RAGE player aiming and control wrappers supply the current local player ID', () => {
  const calls = [];
  let playerId = 7;
  const game = createGameApi({
    playerId: () => playerId,
    isPlayerFreeAiming: (...args) => { calls.push(['aiming', ...args]); return true; },
    disablePlayerFiring: (...args) => calls.push(['firing', ...args]),
    isPlayerFreeAimingAtEntity: (...args) => { calls.push(['target', ...args]); return false; },
    getPlayerInvincible: (...args) => { calls.push(['invincible', ...args]); return false; },
    setPlayerLockon: (...args) => calls.push(['lockon', ...args]),
    setPlayerLockonRangeOverride: (...args) => calls.push(['lockonRange', ...args]),
  });
  assert.equal(game.player.isFreeAiming(), true);
  assert.deepEqual(calls.pop(), ['aiming', 7]);
  game.player.disableFiring(true);
  assert.deepEqual(calls.pop(), ['firing', 7, true]);
  game.player.disableFiring(3, false);
  assert.deepEqual(calls.pop(), ['firing', 3, false]);
  assert.equal(game.player.isFreeAimingAtEntity(900), false);
  assert.deepEqual(calls.pop(), ['target', 7, 900]);
  playerId = 0;
  game.player.disableFiring(false);
  assert.deepEqual(calls.pop(), ['firing', 0, false]);
  assert.equal(game.player.getInvincible(), false);
  assert.deepEqual(calls.pop(), ['invincible', 0]);
  game.player.setLockon(false);
  assert.deepEqual(calls.pop(), ['lockon', 0, false]);
  game.player.setLockonRangeOverride(1.5);
  assert.deepEqual(calls.pop(), ['lockonRange', 0, 1.5]);
  assert.equal(game.player.isFreeAiming(), true);
  assert.deepEqual(calls.pop(), ['aiming', 0], 'Player ID is resolved per call, including zero');
  assert.throws(() => game.invoke('0x2E397FD2ECD37C87'), /expects 1 arguments/);
  assert.throws(() => game.invoke('0x3C06B5C839B38F7B', 900), /expects 2 arguments/);
  assert.equal(game.invoke('0x2E397FD2ECD37C87', 23), true);
  assert.deepEqual(calls.pop(), ['aiming', 23], 'Hash invocation preserves the explicit player argument');
  assert.deepEqual(calls, []);
});

test('RAGE damage modifiers use the local player without changing explicit native signatures', () => {
  const calls = [];
  let playerId = 7;
  const modifiers = [
    ['setMeleeWeaponDefenseModifier', 'setPlayerMeleeWeaponDefenseModifier', 1, '0xAE540335B4ABC4E2'],
    ['setWeaponDefenseModifier', 'setPlayerWeaponDefenseModifier', 1, '0x2D83BC011CA14A3C'],
    ['setVehicleDefenseModifier', 'setPlayerVehicleDefenseModifier', 0.1, '0x4C60E6EFDAFF2462'],
    ['setVehicleDamageModifier', 'setPlayerVehicleDamageModifier', 0.1, '0xA50E117CDDF82F0C'],
  ];
  const natives = { playerId: () => playerId };
  for (const [, name] of modifiers) natives[name] = (...args) => calls.push([name, ...args]);
  const game = createGameApi(natives);
  for (const [method, name, value, hash] of modifiers) {
    for (playerId of [7, 0]) {
      game.player[method](value);
      assert.deepEqual(calls.pop(), [name, playerId, value]);
    }
    game.invoke(hash, 23, value);
    assert.deepEqual(calls.pop(), [name, 23, value]);
  }
  game.player.setMeleeWeaponDefenseModifier(0);
  assert.deepEqual(calls.pop(), ['setPlayerMeleeWeaponDefenseModifier', 0, 0]);
  assert.deepEqual(calls, []);
});

hostTest('statSetInt is the only exposed native from the STATS catalog', async () => {
  const database = JSON.parse(await readHost('tools/nativegen/natives.json'));
  assert.deepEqual(Object.keys(database.STATS).filter(value => nativeMap[value]), ['0xB3271D7AB655B441']);
});

test('statSetInt dispatches the genuine scalar native', () => {
  const hash = '0xB3271D7AB655B441';
  assert.deepEqual(nativeMap[hash], ['statSetInt', 'Bool', ['Hash', 'Int', 'Bool']]);
  const calls = [];
  for (const useHashDispatcher of [false, true]) {
    const host = (...args) => { calls.push(args); return args.at(-1); };
    const game = createGameApi(useHashDispatcher ? { invoke: host } : { statSetInt: host });
    const prefix = useHashDispatcher ? [hash] : [];
    assert.equal(game.stats.statSetInt(-1, 100), true);
    assert.deepEqual(calls.pop(), [...prefix, 0xffffffff, 100, true]);
    assert.equal(game.stats.statSetInt(123, -10, 0), false);
    assert.deepEqual(calls.pop(), [...prefix, 123, -10, false]);
    assert.equal(game.invoke(hash, 123, 100, 1), true);
    assert.deepEqual(calls.pop(), [...prefix, 123, 100, true]);
    assert.throws(() => game.invoke(hash, 123, 100), /expects 3 arguments/);
    assert.throws(() => game.invoke('0x4851997F37FE9B3C', 123, 100, true), /outside the MiNT native allowlist/);
    assert.deepEqual(calls, []);
  }
});

test('named output adapters return hashes, coordinates, heights and street fields', () => {
  const calls = [];
  let found = true;
  const game = createGameApi({
    addRelationshipGroup: (...args) => { calls.push(args); return [true, 0xfedcba98]; },
    getStreetNameAtCoord: (...args) => { calls.push(args); return [undefined, 12, 34]; },
    getSafeCoordForPed: (...args) => { calls.push(args); return [found, found ? { x: 4, y: 5, z: 6 } : { x: 0, y: 0, z: 0 }]; },
    getWaterHeight: (...args) => { calls.push(args); return [found, found ? 12.5 : -100000]; },
    deleteObject: (...args) => { calls.push(args); return [undefined, 0]; },
    removeBlip: (...args) => { calls.push(args); return [undefined, 0]; },
  });
  assert.equal(game.ped.addRelationshipGroup('Zombie'), 0xfedcba98);
  assert.deepEqual(calls.pop(), ['Zombie', 0]);
  assert.deepEqual(game.pathfind.getStreetNameAtCoord(1, 2, 3, -1, 0), { streetName: 12, crossingRoad: 34 });
  assert.deepEqual(calls.pop(), [1, 2, 3, 0xffffffff, 0]);
  assert.deepEqual(game.pathfind.getSafeCoordForPed(1, 2, 3, 0, 16), new Vector3(4, 5, 6));
  assert.deepEqual(calls.pop(), [1, 2, 3, false, new Vector3(0, 0, 0), 16]);
  assert.equal(game.water.getWaterHeight(1, 2, 3, 0), 12.5);
  assert.deepEqual(calls.pop(), [1, 2, 3, 0]);
  found = false;
  assert.deepEqual(game.pathfind.getSafeCoordForPed(1, 2, 3, false, 16), new Vector3(0, 0, 0));
  assert.equal(game.water.getWaterHeight(1, 2, 3), -100000);
  assert.equal(game.object.deleteObject(42), undefined);
  assert.deepEqual(calls.pop(), [42]);
  assert.equal(game.ui.removeBlip(43), undefined);
  assert.deepEqual(calls.pop(), [43]);
});

test('script math uses degree angles and waitAsync yields through the resource timer', async () => {
  const scheduled = [];
  const game = createGameApi({}, value => value, (callback, delay) => scheduled.push({ callback, delay }));
  assert.ok(Math.abs(game.system.sin(90) - 1) < 1e-12);
  assert.ok(Math.abs(game.system.cos(180) + 1) < 1e-12);
  assert.equal(game.system.sqrt(9), 3);
  let complete = false;
  const pending = game.waitAsync(0).then(() => { complete = true; });
  assert.equal(complete, false);
  assert.equal(scheduled[0].delay, 0);
  scheduled[0].callback();
  await pending;
  assert.equal(complete, true);
  for (const delay of [-1, NaN, Infinity, '1', null, 0x80000000]) {
    assert.throws(() => game.waitAsync(delay), /finite delay/);
  }
  assert.equal(scheduled.length, 1);
  assert.throws(() => createGameApi({}).waitAsync(1), /resource timer/);
});

test('documented RAGE scalar and vector references receive MiNT outputs without exposing the tuple', () => {
  const hostEntity = { scriptID: 42 };
  const wrapper = { hostEntity };
  const game = createGameApi({
    getPosixTime: (...initials) => {
      assert.deepEqual(initials, [0, 1, 2, 3, 4, 5]);
      return [undefined, 2026, 10, 3, 14, 25, 36];
    },
    getEntityMatrix: (entity, ...initials) => {
      assert.equal(entity, hostEntity);
      assert.deepEqual(initials, [new Vector3(1, 0, 0), new Vector3(0, 1, 0),
        new Vector3(0, 0, 1), new Vector3(10, 20, 30)]);
      return [undefined, { x: 0, y: 1, z: 0 }, { x: -1, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 }, { x: 11, y: 22, z: 33 }];
    },
    getClosestFirePos: (initial, x, y, z) => {
      assert.deepEqual(initial, new Vector3(9, 8, 7));
      assert.deepEqual([x, y, z], [1, 2, 3]);
      return [false, { x: 4, y: 5, z: 6 }];
    },
  }, value => value === wrapper ? hostEntity : value);
  const time = Array.from({ length: 6 }, (_, index) => [index]);
  assert.equal(game.invoke('0xDA488F299A5B164E', ...time), undefined);
  assert.deepEqual(time, [[2026], [10], [3], [14], [25], [36]]);
  const matrix = [[[1, 0, 0]], [[0, 1, 0]], [[0, 0, 1]], [[10, 20, 30]]];
  assert.equal(game.invoke('0xECB2FC7235A7D137', wrapper, ...matrix), undefined);
  assert.deepEqual(matrix, [[[0, 1, 0]], [[-1, 0, 0]], [[0, 0, 1]], [[11, 22, 33]]]);
  const position = [[9, 8, 7]];
  assert.equal(game.invoke('0x352A9F6BCF90081F', position, 1, 2, 3), false);
  assert.deepEqual(position, [[4, 5, 6]]);
});

test('RAGE reference adaptation handles Hash, Handle, Float and Bool through built-in hash dispatch', () => {
  const hostEntity = { scriptID: 42 };
  const wrapper = { hostEntity };
  const calls = [];
  const responses = new Map([
    ['0xF372BC22FCB88606', [true, 0xfedcba98]],
    ['0xAE3CBE5BF394C9C9', [undefined, 0]],
    ['0xC6F5C0BCDC74D62D', [2, 12.5, false]],
  ]);
  const game = createGameApi({ invoke(hash, ...args) {
    calls.push([hash, ...args]);
    return responses.get(hash);
  } }, value => value === wrapper ? hostEntity : value);
  const group = [-1];
  assert.equal(game.invoke('0xF372BC22FCB88606', 'bridge-test', group), true);
  assert.deepEqual(calls.pop(), ['0xF372BC22FCB88606', 'bridge-test', 0xffffffff]);
  assert.deepEqual(group, [0xfedcba98]);
  const entity = [wrapper];
  assert.equal(game.invoke(0xae3cbe5bf394c9c9n, entity), undefined);
  assert.deepEqual(calls.pop(), ['0xAE3CBE5BF394C9C9', hostEntity]);
  assert.deepEqual(entity, [0]);
  const distance = [1.5];
  const ready = [1];
  assert.equal(game.invoke('0xC6F5C0BCDC74D62D', wrapper, distance, ready), 2);
  assert.deepEqual(calls.pop(), ['0xC6F5C0BCDC74D62D', hostEntity, 1.5, true]);
  assert.deepEqual(distance, [12.5]);
  assert.deepEqual(ready, [false]);
});

test('reference shape, writable storage and unsupported raw buffers are checked before native dispatch', () => {
  let calls = 0;
  const game = createGameApi({ invoke: () => { calls++; assert.fail('Invalid references must not reach MiNT'); } });
  const accessor = Object.defineProperty([0], '0', { get: () => assert.fail('Reference getter must not execute') });
  for (const reference of [null, 0, [], [0, 1], Array(1), Object.freeze([0]), accessor]) {
    assert.throws(() => game.invoke('0xAE3CBE5BF394C9C9', reference), /writable single-element output reference/);
  }
  for (const initial of [undefined, null, new ArrayBuffer(4), new Int32Array(1), new DataView(new ArrayBuffer(4))]) {
    assert.throws(() => game.invoke('0xAE3CBE5BF394C9C9', [initial]), /initial Handle value/);
  }
  for (const initial of [0, [1, 2], [1, 2, 3, 4], { x: 1, y: 2, z: 3 }]) {
    assert.throws(() => game.invoke('0x6C4D0409BA1A2BC2', 42, [initial]), /must contain \[x, y, z\]/);
  }
  assert.throws(() => game.invoke('0x6C4D0409BA1A2BC2', 42, [[1, NaN, 3]]), /three finite numbers/);
  assert.throws(() => game.invoke('0xAE3CBE5BF394C9C9'), /expects 1 arguments/);
  assert.throws(() => game.invoke('0xAE3CBE5BF394C9C9', [42], [0]), /expects 1 arguments/);
  const shared = [0];
  assert.throws(() => game.invoke('0xDA488F299A5B164E', shared, shared, [0], [0], [0], [0]), /cannot alias/);
  assert.throws(() => game.invokeFloat('0xC6F5C0BCDC74D62D', 42, [0], [false]), /returns Int, not Float/);
  assert.throws(() => game.invoke('0x79923CD21BECE14E', 0, [new ArrayBuffer(256)]), /outside the MiNT native allowlist/);
  assert.equal(calls, 0);
});

test('failed native calls and malformed output tuples leave RAGE references untouched', () => {
  const failure = new TypeError('MiNT strict native argument validation');
  const game = createGameApi({
    getNavmeshRouteDistanceRemaining: (ped, distance, ready) => {
      assert.equal(ped, 42);
      assert.equal(distance, 'bad');
      assert.equal(ready, false);
      throw failure;
    },
    getPosixTime: () => [undefined, 1],
    getEntityMatrix: () => [undefined, { x: 1, y: 2, z: 3 }, {}, {}, {}],
  });
  const distance = ['bad'];
  const ready = [false];
  assert.throws(() => game.invoke('0xC6F5C0BCDC74D62D', 42, distance, ready), error => error === failure);
  assert.deepEqual([distance, ready], [['bad'], [false]]);
  const time = Array.from({ length: 6 }, () => [0]);
  assert.throws(() => game.invoke('0xDA488F299A5B164E', ...time), /invalid MiNT output tuple/);
  assert.deepEqual(time, Array.from({ length: 6 }, () => [0]));
  const matrix = Array.from({ length: 4 }, () => [[0, 0, 0]]);
  assert.throws(() => game.invoke('0xECB2FC7235A7D137', 42, ...matrix), /three finite numbers/);
  assert.deepEqual(matrix, Array.from({ length: 4 }, () => [[0, 0, 0]]));
});

test('host validation and native execution errors propagate', () => {
  const failure = new Error('outside the game script context');
  const game = createGameApi({ getGameTimer: () => { throw failure; } });
  assert.throws(() => game.invoke('0x9CD27B0045628463'), error => error === failure);
  assert.throws(() => createGameApi(null), /MiNT natives module/);
  assert.throws(() => createGameApi({}, null), /unwrap function/);
});

hostTest('all generated bridge descriptors match the actual host exports and current catalog', async () => {
  const [catalog, declarations] = await Promise.all([
    readHost('client-core-scripting/Source/NativeCatalog.generated.cpp'),
    readHost('sdk/packages/npm/natives/index.d.ts'),
  ]);
  const entries = [...catalog.matchAll(/NativeDescriptor\{ "(\w+)", (0x[0-9A-F]{16})ULL, ValueKind::(\w+), (\d+), (\d+), (\d+), (\d+) \}/g)];
  assert.ok(entries.length > 0);
  assert.equal(Object.keys(nativeMap).length, entries.length);
  for (const [, name, hash, result, , , count, outputs] of entries) {
    assert.equal(nativeMap[hash][0], name);
    assert.equal(nativeMap[hash][1], result);
    assert.equal(nativeMap[hash][2].length, Number(count));
    assert.equal(nativeMap[hash][2].filter(kind => kind.endsWith('*')).length, Number(outputs));
    assert.ok(declarations.includes(`export function ${name}(`), `Missing host export ${name}`);
  }
});

test('every generated namespace alias dispatches one complete, pointer-free catalog signature', () => {
  const game = {};
  let calls = 0;
  installNativeAliases(game, (hash, args) => {
    const entry = nativeMap[hash];
    assert.ok(entry, `Unknown native ${hash}`);
    assert.equal(args.length, entry[2].length, entry[0]);
    assert.ok(entry[2].every(kind => !kind.endsWith('*')), entry[0]);
    calls++;
  });
  let aliases = 0;
  for (const [namespace, count] of Object.entries(nativeAliasCounts)) {
    assert.equal(Object.keys(game[namespace]).length, count);
    for (const method of Object.values(game[namespace])) { method(...Array(40).fill(1)); aliases++; }
  }
  assert.equal(calls, aliases);
  assert.equal(aliases, 3418);
});

test('graphics adapters use the host output tuple and current native flags', () => {
  const calls = [];
  let visible = true;
  const natives = Object.fromEntries(['drawRect', 'drawSprite', 'renderScriptCams', 'setTextFont', 'setTextScale',
    'setTextColour', 'setTextCentre', 'setTextOutline', 'beginTextCommandDisplayText',
    'addTextComponentSubstringPlayerName', 'endTextCommandDisplayText', 'beginTextCommandThefeedPost',
    'endTextCommandThefeedPostTicker'].map(name => [name, (...args) => { calls.push([name, ...args]); }]));
  Object.assign(natives, {
    getScreenResolution: () => [undefined, 1920, 1080],
    getActualScreenResolution: () => [undefined, 3840, 2160],
    getScreenCoordFromWorldCoord: (...args) => { calls.push(['project', ...args]); return [visible, 0.25, 0.75]; },
    getPedBoneIndex: (ped, bone) => { assert.equal(ped.scriptID, 9); return bone + 1; },
    getWeaponClipSize: hash => hash === 0xffffffff ? 12 : 0,
    setRoadsInArea: (...args) => { calls.push(['paths', ...args]); },
  });
  const entity = { scriptID: 9 };
  const wrapper = { entity };
  const game = createGameApi(natives, value => value === wrapper ? entity : value);
  assert.equal(game.ped.getBoneIndex(wrapper, 2), 3);
  assert.equal(game.weapon.getClipSize(-1), 12);
  game.pathfind.setRoadsInArea(1, 2, 3, 4, 5, 6, true, 0);
  assert.deepEqual(calls.pop(), ['paths', 1, 2, 3, 4, 5, 6, true, false]);
  game.cam.renderScriptCams(true, false, 0, true, false);
  assert.deepEqual(calls.pop(), ['renderScriptCams', true, false, 0, true, false, 0]);
  game.graphics.drawRect(0, 0, 1, 1, 255, 255, 255, 255);
  assert.deepEqual(calls.pop(), ['drawRect', 0, 0, 1, 1, 255, 255, 255, 255, false]);
  game.graphics.drawSprite('dict', 'tex', 0, 0, 1, 1, 0, 1, 2, 3, 4);
  assert.deepEqual(calls.pop(), ['drawSprite', 'dict', 'tex', 0, 0, 1, 1, 0, 1, 2, 3, 4, false, false]);
  game.graphics.drawSprite('dict', 'tex', 0, 0, 1, 1, 0, 1, 2, 3, 4, true);
  assert.deepEqual(calls.pop(), ['drawSprite', 'dict', 'tex', 0, 0, 1, 1, 0, 1, 2, 3, 4, true, false]);
  assert.deepEqual(game.graphics.getScreenResolution(), { x: 1920, y: 1080 });
  assert.deepEqual(game.graphics.getScreenActiveResolution(), { x: 3840, y: 2160 });
  assert.deepEqual(game.graphics.world3dToScreen2d(new Vector3(1, 2, 3)), { x: 0.25, y: 0.75 });
  game.graphics.drawText('Hello', [1, 2, 3], { centre: true });
  assert.deepEqual(calls.pop(), ['endTextCommandDisplayText', 0.25, 0.75, 0]);
  assert.ok(calls.some(call => call[0] === 'setTextCentre' && call[1] === true));
  calls.length = 0;
  visible = false;
  assert.equal(game.graphics.world3dToScreen2d([1, 2, 3]), undefined);
  game.graphics.drawText('Hidden', [1, 2, 3]);
  assert.deepEqual(calls.map(call => call[0]), ['project', 'project']);
  calls.length = 0;
  game.graphics.drawText('Screen', [0.5, 0.8]);
  assert.deepEqual(calls.pop(), ['endTextCommandDisplayText', 0.5, 0.8, 0]);
  assert.throws(() => game.graphics.drawText('Bad', []), /coordinates/);
  assert.throws(() => game.graphics.drawText('Bad', [0, 0], { los: true }), /not supported/);
  game.graphics.drawText('Compass', [0.5, 0.043], { scale: 0.25 });
  assert.ok(calls.some(call => call[0] === 'setTextScale' && call[1] === 0.25 && call[2] === 0.25));
  game.graphics.drawText('Array scale', [0, 0], { scale: [0.2, 0.4] });
  assert.ok(calls.some(call => call[0] === 'setTextScale' && call[1] === 0.2 && call[2] === 0.4));
  for (const scale of [NaN, Infinity, '0.5', null, [0.5]]) {
    assert.throws(() => game.graphics.drawText('Bad', [0, 0], { scale }), /scale must/);
  }
  game.graphics.notify('Notice');
  assert.deepEqual(calls.slice(-3), [['beginTextCommandThefeedPost', 'STRING'],
    ['addTextComponentSubstringPlayerName', 'Notice'], ['endTextCommandThefeedPostTicker', false, true]]);
});

test('GXT helpers preserve empty values and reset only successfully installed bridge labels', () => {
  const entries = new Map([['EXTERNAL', 'keep'], [123, 'by hash']]);
  const removed = [];
  const mint = {
    getGxtText(key) { return entries.get(key) ?? null; },
    addGxtText(key, text) {
      if (!key || key.includes('\0') || typeof text !== 'string') throw new TypeError('invalid GXT entry');
      entries.set(key, text);
    },
    removeGxtText(key) { removed.push(key); entries.delete(key); },
  };
  const game = createGameApi({}, undefined, undefined, mint);
  assert.equal(game.gxt.get('EXTERNAL'), 'keep');
  assert.equal(game.gxt.get(123), 'by hash');
  assert.equal(game.gxt.get('MISSING'), '');
  game.gxt.set('BRIDGE', 'first');
  game.gxt.set('BRIDGE', '');
  assert.equal(game.gxt.get('BRIDGE'), '');
  assert.throws(() => game.gxt.set(123, 'changed'), /numeric GXT override/);
  assert.throws(() => game.gxt.set('FAILED', null), /invalid GXT/);
  game.gxt.reset();
  assert.deepEqual(removed, ['BRIDGE']);
  assert.equal(entries.get('EXTERNAL'), 'keep');
  assert.equal(entries.get(123), 'by hash');
  game.gxt.reset();
  assert.deepEqual(removed, ['BRIDGE']);
  assert.throws(() => createGameApi({}).gxt.get('KEY'), /MiNT getGxtText.*not supported/);
});

test('minimap helpers preserve host validation, convert ASCII alignments and clean up their own overrides', () => {
  const calls = [];
  const mint = {
    addGxtText: (...args) => calls.push(['addGxtText', ...args]),
    removeGxtText: key => { calls.push(['removeGxtText', key]); throw new Error('GXT cleanup failed'); },
    setMinimapComponentPosition(name, x, y, ...values) {
      if (!['L', 'C', 'R'].includes(x) || !['T', 'C', 'B'].includes(y)
        || values.some(value => !Number.isFinite(value))) throw new TypeError('host minimap validation');
      calls.push(['set', name, x, y, ...values]);
    },
    resetMinimapComponentPosition: name => calls.push(['reset', name]),
  };
  const game = createGameApi({}, undefined, undefined, mint);
  game.ui.setMinimapComponentValues('minimap', 76, 66, -0.1, 0.2, 0.3, 0.4);
  assert.deepEqual(calls.pop(), ['set', 'minimap', 'L', 'B', -0.1, 0.2, 0.3, 0.4]);
  game.hud.setMinimapComponentValues('minimap_mask', 'R', 'T', 0, 0, 1, 1);
  assert.throws(() => game.ui.setMinimapComponentValues('bad', 2, 66, 0, 0, 1, 1), /host minimap/);
  assert.throws(() => game.ui.setMinimapComponentValues('bad', 'L', 'B', NaN, 0, 1, 1), /host minimap/);
  assert.throws(() => game.ui.resetMinimapComponentValues(['minimap', null]), /component names/);
  assert.ok(!calls.some(call => call[0] === 'reset'), 'validate the reset list before changing any component');
  game.ui.resetMinimapComponentValues(['minimap', 'minimap_mask']);
  assert.deepEqual(calls.slice(-2), [['reset', 'minimap'], ['reset', 'minimap_mask']]);
  game.ui.setMinimapComponentValues('minimap', 'C', 'C', 0, 0, 1, 1);
  game.gxt.set('BRIDGE', 'text');
  assert.throws(() => game.dispose(), /GXT cleanup failed/);
  assert.deepEqual(calls.slice(-2), [['removeGxtText', 'BRIDGE'], ['reset', 'minimap']],
    'one cleanup failure must not skip other overrides');
  const count = calls.length;
  game.dispose();
  assert.throws(() => game.gxt.set('LATE', 'text'), /disposed/);
  assert.throws(() => game.ui.resetMinimapComponentValues('minimap'), /disposed/);
  assert.equal(calls.length, count);
});

test('control and HUD batches snapshot IDs and reapply the selected native actions each frame', () => {
  const calls = [];
  const game = createGameApi(Object.fromEntries(
    ['disableControlAction', 'showHudComponentThisFrame', 'hideHudComponentThisFrame']
      .map(name => [name, (...args) => calls.push([name, ...args])])));
  const actions = [24, 25];
  game.controls.setDisableControlActionBatch(true, actions);
  actions[0] = 99;
  game.pad.setDisableControlActionBatch(false, [200]);
  game.ui.setShowHudComponentsThisFrameBatch(true, [1, 2]);
  game.hud.setShowHudComponentsThisFrameBatch(false, [3]);
  for (const invalid of [[1, -1], [0, 1.5], [0x80000000], new Array(1), null]) {
    assert.throws(() => game.controls.setDisableControlActionBatch(true, invalid), /nonnegative int32/);
    assert.throws(() => game.ui.setShowHudComponentsThisFrameBatch(false, invalid), /nonnegative int32/);
  }
  assert.throws(() => game.controls.setDisableControlActionBatch(1, [2]), /boolean/);
  assert.equal(calls.length, 0, 'setting a batch does not apply it until the caller renders');
  game.controls.applyDisableControlActionBatch();
  game.ui.applyShowHudComponentsThisFrameBatch();
  const expected = [
    ['disableControlAction', 0, 24, true], ['disableControlAction', 0, 25, true],
    ['disableControlAction', 2, 200, true], ['showHudComponentThisFrame', 1],
    ['showHudComponentThisFrame', 2], ['hideHudComponentThisFrame', 3],
  ];
  assert.deepEqual(calls, expected);
  game.pad.applyDisableControlActionBatch();
  game.hud.applyShowHudComponentsThisFrameBatch();
  assert.deepEqual(calls, [...expected, ...expected]);
  game.controls.setDisableControlActionBatch(true, []);
  game.controls.applyDisableControlActionBatch();
  assert.deepEqual(calls.at(-1), ['disableControlAction', 2, 200, true]);
  game.dispose();
  assert.throws(() => game.controls.applyDisableControlActionBatch(), /disposed/);
});

test('screen unprojection converts normalized coordinates to pixels and returns a 10 metre camera ray point', () => {
  const calls = [];
  const mint = {
    getScreenResolution: () => ({ x: 1920, y: 1080 }),
    getCamPos: () => ({ x: 10, y: 20, z: 30 }),
    screenToWorld: (x, y) => { calls.push([x, y]); return { x: 10, y: 23, z: 34 }; },
  };
  const game = createGameApi({}, undefined, undefined, mint);
  assert.deepEqual(game.graphics.screen2dToWorld3d([0.25, 0.75]), new Vector3(10, 26, 38));
  assert.deepEqual(calls.pop(), [480, 810]);
  assert.deepEqual(game.graphics.screen2dToWorld3d({ x: 0.5, y: 0.5 }), new Vector3(10, 26, 38));
  assert.deepEqual(calls.pop(), [960, 540]);
  assert.equal(game.system.vdist2(1, 2, 3, 4, 6, 3), 25);
  assert.equal(game.system.vdist2(-1, 2, -3, -1, 2, -3), 0);
  assert.throws(() => game.system.vdist2(0, 0, 0, Infinity, 0, 0), /finite/);
  for (const invalid of [null, [], [0], { x: NaN, y: 0 }, { x: 0, y: Infinity }]) {
    assert.throws(() => game.graphics.screen2dToWorld3d(invalid), /finite coordinates/);
  }
  mint.screenToWorld = mint.getCamPos;
  assert.throws(() => game.graphics.screen2dToWorld3d([0, 0]), /ray direction/);
  mint.getScreenResolution = () => ({ x: 0, y: 0 });
  assert.throws(() => game.graphics.screen2dToWorld3d([0, 0]), /resolution/);
  assert.throws(() => createGameApi({}).graphics.screen2dToWorld3d([0, 0]), /getScreenResolution.*not supported/);
});
