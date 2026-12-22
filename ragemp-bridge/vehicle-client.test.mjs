import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEntities } from './entities.js';
import { nativeMap } from './native-map.generated.js';
import { Vector3 } from './shared.js';

const catalogue = new Map(Object.values(nativeMap).map(([name, result, args]) => [name, { result, args }]));

function fixture() {
    class BaseObject {
        valid = true;
        constructor(handle) { this.scriptID = handle; }
    }
    const warnings = [];
    const mint = { BaseObject, logWarning: message => warnings.push(message) };
    for (const name of ['Player', 'Vehicle', 'Object', 'Ped', 'Marker']) {
        mint[name] = class extends BaseObject { static all = []; };
    }
    const calls = [];
    const results = new Map();
    const api = createEntities(mint, 'client', {
        native(name, ...args) {
            const descriptor = catalogue.get(name);
            assert.ok(descriptor, name);
            const inputs = descriptor.args.filter(kind => !kind.endsWith('*')).length;
            assert.ok(args.length === descriptor.args.length || args.length === inputs, name);
            calls.push([name, ...args]);
            if (results.has(name)) return results.get(name);
            if (descriptor.result === 'Bool') return true;
            if (descriptor.result === 'Vector3') return { x: 1, y: 2, z: 3 };
            if (descriptor.result === 'String') return 'GXT';
            if (descriptor.result !== 'Void') return 42;
        },
    });
    const vehicle = api.wrap(new mint.Vehicle(101));
    return { api, mint, vehicle, calls, results, warnings };
}

test('shared entity calls retain the GTA type of each receiver and unwrap targets', () => {
    const { api, mint, vehicle, calls } = fixture();
    const ped = api.wrap(new mint.Ped(202));
    const prop = api.wrap(new mint.Object(303));
    const player = api.wrap(new mint.Player(404));
    assert.equal(ped.isOnScreen, prop.isOnScreen);
    assert.equal(ped.isRagdoll, player.isRagdoll);
    assert.equal(api.Player.prototype.isRagdoll.call(player), true);
    assert.equal(ped.hasClearLosTo(prop, 17), true);
    assert.equal(ped.isInVehicle(vehicle, false), true);
    assert.equal(player.isHeadtracking(ped), true);
    assert.equal(ped.isRunningMobilePhoneTask(), true);
    assert.equal(player.getType(), 42);
    assert.equal(prop.getType(), 42);
    for (const instance of [ped, prop, vehicle]) assert.equal(instance.isVisible(), true);
    prop.setLights(true);
    vehicle.setLights(2);
    ped.setMotionBlur(false);
    assert.deepEqual(calls, [
        ['isPedRagdoll', 404], ['hasEntityClearLosToEntity', 202, api.unwrap(prop), 17],
        ['isPedInVehicle', 202, api.unwrap(vehicle), false], ['isPedHeadtrackingEntity', 404, api.unwrap(ped)],
        ['isPedRunningMobilePhoneTask', 202], ['getPedType', 404], ['getEntityType', 303],
        ['isEntityVisible', 202], ['isObjectVisible', 303], ['isVehicleVisible', 101],
        ['setEntityLights', 303, true], ['setVehicleLights', 101, 2], ['setPedMotionBlur', 202, false],
    ]);
    assert.throws(() => ped.isRagdoll.call(prop), /client ped/);
    assert.throws(() => prop.isVisible.call(ped), /client object/);
    assert.equal(api.wrap(new mint.Marker(22)).isOnScreen, undefined);
    const server = createEntities(mint, 'server');
    assert.equal(server.wrap(new mint.Ped(500)).isRagdoll, undefined);
    assert.equal(server.wrap(new mint.Player(501)).getSprintTimeRemaining, undefined);
    assert.equal(server.wrap(new mint.Object(502)).slide, undefined);
    api.dispose();
    assert.throws(() => player.isRagdoll(), /valid|disposed/);
    server.dispose();
});

test('entity outputs preserve the GTA matrix order and return RAGE vectors and quaternion fields', () => {
    const { api, mint, results, calls } = fixture();
    const ped = api.wrap(new mint.Ped(201));
    const vectors = [1, 2, 3, 4].map(n => ({ x: n, y: -n, z: n * 2 }));
    results.set('getEntityMatrix', [undefined, ...vectors]);
    results.set('getEntityQuaternion', [undefined, 0, 0.6, 0, 0.8]);
    assert.deepEqual(ped.getMatrix(...vectors), {
        rightVector: new Vector3(vectors[1]), forwardVector: new Vector3(vectors[0]),
        upVector: new Vector3(vectors[2]), position: new Vector3(vectors[3]),
    });
    assert.deepEqual(ped.getQuaternion(0, 0, 0, 0), { x: 0, y: 0.6, z: 0, w: 0.8 });
    for (const value of [ped.getCollisionNormalOfLastHitFor(), ped.getForwardVector(), ped.getRotationVelocity(),
        ped.getDeadPickupCoords(1, 2), ped.getDefensiveAreaPosition(false), ped.getExtractedDisplacement(true)]) {
        assert.deepEqual(value, new Vector3(1, 2, 3));
    }
    assert.deepEqual(calls, [
        ['getEntityMatrix', 201], ['getEntityQuaternion', 201], ['getCollisionNormalOfLastHitForEntity', 201],
        ['getEntityForwardVector', 201], ['getEntityRotationVelocity', 201], ['getDeadPedPickupCoords', 201, 1, 2],
        ['getPedDefensiveAreaPosition', 201, false], ['getPedExtractedDisplacement', 201, true],
    ]);
});

test('client ped task defaults and traffic light overrides target just the requested streamed entity', () => {
    const { api, mint, vehicle, calls, results } = fixture();
    const ped = api.wrap(new mint.Ped(202));
    const prop = api.wrap(new mint.Object(303));
    results.set('getPedParachuteTintIndex', [undefined, 0]);
    assert.equal(ped.getParachuteTintIndex(42), 0);
    ped.taskJump(true);
    ped.taskSkyDive();
    ped.taskShuffleToNextVehicleSeat(vehicle);
    ped.setHelmetPropIndex(2);
    assert.equal(prop.hasBeenBroken(), true);
    prop.setTrafficlightOverride(0);
    prop.setTrafficlightOverride(3);
    assert.equal(ped.setTrafficlightOverride, undefined);
    assert.throws(() => prop.setTrafficlightOverride(4), /Traffic light/);
    api.unwrap(prop).scriptID = 0;
    assert.throws(() => prop.setTrafficlightOverride(1), /streamed/);
    assert.deepEqual(calls, [
        ['getPedParachuteTintIndex', 202], ['taskJump', 202, true, false, false], ['taskSkyDive', 202, false],
        ['taskShuffleToNextVehicleSeat', 202, api.unwrap(vehicle), false], ['setPedHelmetPropIndex', 202, 2, true],
        ['hasObjectBeenBroken', 303, false], ['setEntityTrafficlightOverride', 303, 0],
        ['setEntityTrafficlightOverride', 303, 3],
    ]);
});

test('player commands use the local GTA index, never a network id, remote player or ped handle', () => {
    const { api, mint, vehicle, calls, results, warnings } = fixture();
    mint.Player.local = Object.assign(new mint.Player(204), { id: 7, remoteID: 55 });
    const local = api.pools.players.local;
    const remote = api.wrap(Object.assign(new mint.Player(406), {
        name: 'Remote', maxArmour: 83, isAiming: true, isInCover: false, isEnteringVehicle: true, isLeavingVehicle: false,
    }));
    results.set('playerId', 0);
    assert.equal(local.getSprintStaminaRemaining(), 42);
    local.setMayOnlyEnterThisVehicle(vehicle);
    assert.equal(remote.getName(), 'Remote');
    assert.equal(remote.getMaxArmour(), 83);
    assert.equal(remote.getPed(), 406);
    assert.equal(remote.getPedScriptIndex(), 406);
    assert.equal(remote.isAiming, true);
    assert.equal(remote.isInCover, false);
    assert.equal(remote.isEnteringVehicle, true);
    assert.equal(remote.isLeavingVehicle, false);
    assert.throws(() => { remote.isAiming = false; }, /setter/);
    assert.equal(remote.isReloading(), true);
    assert.equal(remote.hasUseScenarioTask(), true);
    assert.deepEqual(calls, [
        ['playerId'], ['getPlayerSprintStaminaRemaining', 0],
        ['playerId'], ['setPlayerMayOnlyEnterThisVehicle', 0, api.unwrap(vehicle)],
        ['isPedReloading', 406], ['pedHasUseScenarioTask', 406],
    ]);
    calls.length = 0;
    for (let i = 0; i < 2; ++i) {
        assert.equal(remote.getSprintStaminaRemaining(), undefined);
        assert.equal(remote.getWantedCentrePosition(), undefined);
        assert.equal(remote.setMayOnlyEnterThisVehicle(vehicle), undefined);
    }
    assert.equal(warnings.length, 3);
    assert.match(warnings[0], /player.getSprintStaminaRemaining/);
    assert.deepEqual(calls, []);
    results.set('playerId', -1);
    assert.throws(() => local.getSprintStaminaRemaining(), /GTA player index/);
    mint.Player.local.scriptID = 0;
    assert.throws(() => local.isFreeAiming(), /streamed/);
    assert.deepEqual(calls, [['playerId']]);
});

test('local player output adapters preserve zero tints and return the smoke colour and wanted centre', () => {
    const { api, mint, calls, results } = fixture();
    mint.Player.local = new mint.Player(303);
    const player = api.pools.players.local;
    results.set('playerId', 19);
    results.set('getPlayerParachutePackTintIndex', [undefined, 0]);
    results.set('getPlayerReserveParachuteTintIndex', [undefined, 2]);
    results.set('getPlayerParachuteSmokeTrailColor', [undefined, 0, 15, 230]);
    assert.equal(player.getParachutePackTintIndex(10), 0);
    assert.equal(player.getReserveParachuteTintIndex(10), 2);
    assert.deepEqual(player.getParachuteSmokeTrailColor(1, 2, 3), { r: 0, g: 15, b: 230 });
    assert.deepEqual(player.getWantedCentrePosition(), new Vector3(1, 2, 3));
    assert.deepEqual(calls, [
        ['playerId'], ['getPlayerParachutePackTintIndex', 19],
        ['playerId'], ['getPlayerReserveParachuteTintIndex', 19],
        ['playerId'], ['getPlayerParachuteSmokeTrailColor', 19],
        ['playerId'], ['getPlayerWantedCentrePosition', 19],
    ]);
});

test('direct vehicle methods use the current handle and cannot cross to another entity kind or the server', () => {
    const { api, mint, vehicle, calls } = fixture();
    const other = api.wrap(new mint.Vehicle(102));
    assert.equal(vehicle.isStoppedAtTrafficLights, other.isStoppedAtTrafficLights);
    assert.equal(vehicle.isStoppedAtTrafficLights(), true);
    assert.equal(other.isStoppedAtTrafficLights(), true);
    api.unwrap(vehicle).scriptID = 0;
    assert.throws(() => vehicle.getBodyHealth(), /streamed/);
    api.unwrap(vehicle).scriptID = 201;
    assert.equal(vehicle.getBodyHealth(), 42);
    assert.equal(vehicle.getMaxBreaking(), 42);
    assert.equal(vehicle.getNumberOfPassengers(), 42);
    assert.equal(vehicle.getLastPedInSeat(-1), 42);
    assert.equal(vehicle.isTyreBurst(1, false), true);
    vehicle.setTyreFixed(1);
    vehicle.trackVisibility();
    assert.equal(vehicle.isVisible(), true);
    vehicle.setInteriorLight(true);
    assert.equal(vehicle.isSirenSoundOn(), true);
    vehicle.setLivery(3);
    assert.equal(vehicle.getLiveryName(3), 'GXT');
    vehicle.setExclusiveDriver(500, 1);
    assert.deepEqual(calls, [
        ['isVehicleStoppedAtTrafficLights', 101], ['isVehicleStoppedAtTrafficLights', 102],
        ['getVehicleBodyHealth', 201], ['getVehicleMaxBraking', 201],
        ['getVehicleNumberOfPassengers', 201, false, true], ['getLastPedInVehicleSeat', 201, -1],
        ['isVehicleTyreBurst', 201, 1, false], ['setVehicleTyreFixed', 201, 1],
        ['trackVehicleVisibility', 201], ['isVehicleVisible', 201],
        ['setVehicleInteriorlight', 201, true], ['isVehicleSirenAudioOn', 201],
        ['setVehicleLivery', 201, 3], ['getLiveryName', 201, 3], ['setVehicleExclusiveDriver', 201, 500, 1],
    ]);
    const server = createEntities(mint, 'server');
    const remote = server.wrap(new mint.Vehicle(44));
    assert.equal(remote.isStoppedAtTrafficLights, undefined);
    assert.equal(remote.attachToPhysically, undefined);
    assert.throws(() => vehicle.setLivery.call(remote, 0), /client vehicle/);
    assert.throws(() => vehicle.getBodyHealth.call(api.wrap(new mint.Ped(44))), /client vehicle/);
    api.unwrap(other).valid = false;
    assert.throws(() => other.isStoppedAtTrafficLights(), /valid/);
    api.dispose();
    assert.throws(() => vehicle.isStoppedAtTrafficLights(), /valid/);
    server.dispose();
});

test('client vehicle output parameters retain only the values returned by the game', () => {
    const { vehicle, results } = fixture();
    results.set('getVehicleColor', [undefined, 12, 34, 56]);
    results.set('getVehicleModColor1', [undefined, 2, 37, 8]);
    results.set('getVehicleModColor2', [undefined, 3, 45]);
    assert.deepEqual(vehicle.getColor(0, 0, 0), { r: 12, g: 34, b: 56 });
    assert.deepEqual(vehicle.getModColor1(0, 0, 0), { paintType: 2, color: 37, p2: 8 });
    assert.deepEqual(vehicle.getModColor2(0, 0), { paintType: 3, color: 45 });
    for (const value of [0, 1]) {
        results.set('getVehicleModVariation', value);
        assert.equal(vehicle.getModVariation(23), Boolean(value));
    }
    assert.deepEqual(vehicle.getDeformationAtPos(0.1, 0.2, 0.3), new Vector3(1, 2, 3));
    assert.deepEqual(vehicle.getCargobobHookPosition(), new Vector3(1, 2, 3));
    results.set('getVehicleTrailerVehicle', [false, 888]);
    assert.equal(vehicle.getTrailer(777), 0);
    results.set('getVehicleTrailerVehicle', [true, 303]);
    assert.equal(vehicle.getVehicleTrailer(), 303);
});

test('physical attachments preserve both bones and offsets, reject stale targets and use the GTA rotation order', () => {
    const { api, mint, calls, vehicle } = fixture();
    const parent = new mint.Ped(202);
    const attached = [1, 2, 0.1, 0.2, 0.3, -4, -5, -6, 45, 20, -30, 123, true];
    for (const type of ['Ped', 'Player', 'Vehicle', 'Object']) {
        const item = api.wrap(new mint[type](321));
        item.attachToPhysically(api.wrap(parent), ...attached, false, true, false, 4);
        assert.deepEqual(calls.pop(), ['attachEntityToEntityPhysically', 321, parent, ...attached, false, true, false, 4]);
        item.processAttachments();
        assert.deepEqual(calls.pop(), ['processEntityAttachments', 321]);
    }
    vehicle.attachToPhysically(202, ...attached);
    assert.deepEqual(calls.pop(), ['attachEntityToEntityPhysically', 101, 202, ...attached, true, false, true, 2]);
    for (const invalid of [0, -1, {}, 0x80000000, vehicle, 101, api.wrap(new mint.Marker(222))]) {
        assert.throws(() => vehicle.attachToPhysically(invalid, ...attached), /attachment|itself/i);
    }
    assert.throws(() => vehicle.attachToPhysically(202, ...attached, true, false, false, 6), /rotation order/);
    parent.scriptID = 0;
    assert.throws(() => vehicle.attachToPhysically(api.wrap(parent), ...attached), /streamed/);
    assert.deepEqual(calls, []);
});

test('tow truck, trailer and Cargobob preserve native attachment direction and live target checks', () => {
    const { api, mint, vehicle, calls } = fixture();
    const cargo = new mint.Vehicle(202);
    const wrapped = api.wrap(cargo);
    vehicle.attachToTrailer(wrapped, 1.5);
    assert.equal(vehicle.isAttachedToTrailer(), true);
    vehicle.detachFromTrailer();
    vehicle.attachToTowTruck(wrapped, true, 1, 2, 3);
    assert.equal(vehicle.isAttachedToTowTruck(wrapped), true);
    vehicle.detachFromTowTruck(wrapped);
    vehicle.attachToCargobob(wrapped, -1, 4, 5, 6);
    assert.equal(wrapped.isAttachedToCargobob(101), true);
    vehicle.detachFromCargobob(202);
    assert.equal(vehicle.setAutomaticallyAttaches(true, false), undefined);
    assert.deepEqual(calls, [
        ['attachVehicleToTrailer', 101, cargo, 1.5], ['isVehicleAttachedToTrailer', 101],
        ['detachVehicleFromTrailer', 101], ['attachVehicleToTowTruck', 101, cargo, true, 1, 2, 3],
        ['isVehicleAttachedToTowTruck', 101, cargo], ['detachVehicleFromTowTruck', 101, cargo],
        ['attachVehicleToCargobob', cargo, 101, -1, 4, 5, 6], ['isVehicleAttachedToCargobob', 202, 101],
        ['detachVehicleFromCargobob', 202, 101], ['setVehicleAutomaticallyAttaches', 101, true, false],
    ]);
    cargo.valid = false;
    assert.throws(() => vehicle.attachToCargobob(wrapped, -1, 0, 0, 0), /streamed/);
    assert.throws(() => vehicle.detachFromTowTruck(wrapped), /streamed/);
    assert.throws(() => vehicle.attachToTrailer(api.wrap(new mint.Ped(222)), 1.5), /target type/);
    api.dispose();
    assert.throws(() => vehicle.detachFromCargobob(202), /valid/);
});
