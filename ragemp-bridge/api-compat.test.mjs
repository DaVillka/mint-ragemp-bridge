import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEntities } from './entities.js';
import { createGameApi } from './native-api.js';
import { nativeMap } from './native-map.generated.js';
import { Vector3 } from './shared.js';

const catalogue = new Map(Object.values(nativeMap).map(entry => [entry[0], entry]));
function fixture(side) {
    class BaseObject {
        valid = true;
        dimension = 0;
        pos = { x: 0, y: 0, z: 0 };
        constructor() {
            this.id = this.constructor.all.push(this);
            this.scriptID = this.id + 100;
        }
        destroy() { this.valid = false; }
    }
    const mint = { BaseObject };
    for (const name of ['Player', 'Vehicle', 'Object', 'Ped', 'PointBlip', 'Marker', 'Checkpoint']) {
        mint[name] = class extends BaseObject { static all = []; };
    }
    const calls = [];
    const api = createEntities(mint, side, {
        outputChatBox: (host, message) => calls.push([host.id, message]),
        native(name, ...args) {
            const [, result, params] = catalogue.get(name);
            assert.equal(args.length, params.length, name);
            calls.push([name, ...args]);
            if (name === 'isPedEvasiveDiving') return [false, 0];
            if (result === 'Bool') return true;
            if (result === 'String') return 'TEST 42 ';
            if (result !== 'Void') return 42;
        },
    });
    return { api, calls, mint };
}

test('local blip palette uses an indexed route independently of the RGBA cache', () => {
    const { api, mint, calls } = fixture('client');
    const blip = api.pools.blips.new(1, [0, 1, 2]);
    const host = api.unwrap(blip);
    host.routeColor = { r: 1, g: 2, b: 3, a: 4 };
    blip.setRoute(true);
    blip.setRouteColour(26);
    assert.deepEqual(calls, [['setBlipRouteColour', host.scriptID, 26]]);
    host.routeColorIndex = null;
    blip.setRouteColour(71);
    blip.setColour(3);
    blip.setAlpha(0);
    assert.equal(blip.getColour(), 3);
    assert.equal(blip.getAlpha(), 0);
    assert.equal(host.routeColorIndex, 71);
    assert.equal(host.routeColor.r, 1);
    assert.equal(host.route, true);
    assert.equal(calls.length, 1);
    blip.setRoute(false);
    assert.equal(host.route, false);
    assert.throws(() => blip.setAlpha(256), /alpha/);
    assert.throws(() => blip.setRouteColour(-1), /colour/);
    assert.throws(() => blip.setRouteColour(256), /colour/);
    const remote = api.wrap(new mint.PointBlip());
    assert.throws(() => remote.setColour(2), /owned/);
    assert.throws(() => remote.setRouteColour(2), /remote/);
    blip.destroy();
    assert.equal(blip.doesExist(), false);
    assert.throws(() => blip.setRoute(true), /valid/);
    api.dispose();
});

test('local blip settings use MiNT state and queries read the current GTA handle', () => {
    const { api, mint, calls } = fixture('client');
    const blip = api.pools.blips.new(630, [1, 2, 3]);
    const host = api.unwrap(blip);
    for (const [method, field] of [
        ['setFlashes', 'flashes'], ['setFlashesAlternate', 'flashesAlternate'], ['setAsShortRange', 'shortRange'],
        ['setAsMissionCreator', 'asMissionCreator'], ['setBright', 'bright'], ['setHighDetail', 'highDetail'],
        ['setAsFriendly', 'isFriendly'],
        ['setShowCone', 'showCone'], ['setShowHeadingIndicator', 'headingIndicatorVisible'],
    ]) {
        blip[method](true);
        assert.equal(host[field], true);
        blip[method](false);
        assert.equal(host[field], false);
        assert.throws(() => blip[method]('false'), /boolean/);
    }
    for (const [method, field, value] of [
        ['setFlashInterval', 'flashInterval', 300], ['setFlashTimer', 'flashTimer', 0],
        ['setSprite', 'sprite', 630], ['setPriority', 'priority', 255],
        ['setCategory', 'category', 99], ['setDisplay', 'display', 8],
        ['setScale', 'scale', 1.5], ['setRotation', 'heading', -20],
    ]) {
        blip[method](value);
        assert.equal(host[field], value);
        assert.throws(() => blip[method](Infinity), /Blip/);
        assert.equal(host[field], value);
    }
    blip.pulse();
    assert.equal(host.pulse, true);
    blip.setCoords(new Vector3(2, 3, 4));
    assert.deepEqual(host.pos, { x: 2, y: 3, z: 4 });
    blip.setPosition(-1, 0, 7);
    assert.deepEqual(blip.getCoords(), new Vector3(-1, 0, 7));
    assert.throws(() => blip.setFlashTimer(-1), /Blip/);
    assert.throws(() => blip.setDisplay(9), /Blip/);
    assert.equal(calls.length, 0);
    host.scriptID = 71;
    for (const [method, key, value] of [
        ['getHudColour', 'getBlipHudColour', 42], ['getInfoIdDisplay', 'getBlipInfoIdDisplay', 42],
        ['getInfoIdEntityIndex', 'getBlipInfoIdEntityIndex', 42], ['getInfoIdType', 'getBlipInfoIdType', 42],
        ['isFlashing', 'isBlipFlashing', true], ['isOnMinimap', 'isBlipOnMinimap', true],
        ['isMissionCreator', 'isMissionCreatorBlip', true],
    ]) {
        assert.equal(blip[method](), value);
        assert.deepEqual(calls.at(-1), [key, 71]);
    }
    host.scriptID = 0;
    assert.throws(() => blip.isFlashing(), /streamed/);
    const remote = api.wrap(new mint.PointBlip());
    assert.throws(() => remote.setFlashes(true), /owned/);
    assert.throws(() => remote.setPosition(0, 0, 0), /owned/);
    blip.destroy();
    assert.throws(() => blip.setFlashInterval(100), /valid/);
    api.dispose();
});

test('vehicle, ped and object calls preserve handles, optional arguments and result shapes', () => {
    const { api, mint, calls } = fixture('client');
    const vehicle = api.wrap(new mint.Vehicle());
    const ped = api.wrap(new mint.Ped());
    const object = api.wrap(new mint.Object());
    assert.equal(vehicle.getNumberPlateText(), 'TEST 42 ');
    assert.equal(vehicle.isAnySeatEmpty(), true);
    assert.equal(vehicle.isSeatFree(-1), true);
    assert.deepEqual(calls.at(-1), ['isVehicleSeatFree', vehicle.handle, -1, false]);
    assert.equal(vehicle.setOnGroundProperly(), true);
    assert.deepEqual(calls.at(-1), ['setVehicleOnGroundProperly', vehicle.handle, 5]);
    vehicle.setTyreBurst(4);
    assert.deepEqual(calls.at(-1), ['setVehicleTyreBurst', vehicle.handle, 4, false, 1000]);
    vehicle.setDamage(0, 1, 0, 200, 200, false);
    vehicle.setPaintFade(0.5);
    assert.equal(vehicle.getPaintFade(), 42);
    assert.equal(ped.getModel(), 42);
    assert.equal(ped.isEvasiveDiving(), false);
    assert.equal(ped.isDiving(), true);
    assert.equal(ped.getStealthMovement(), true);
    const opponent = api.wrap(new mint.Player());
    opponent.clearFacialIdleAnimOverride(0.0);
    assert.deepEqual(calls.at(-1), ['clearFacialIdleAnimOverride', opponent.handle]);
    ped.clearFacialIdleAnimOverride();
    assert.deepEqual(calls.at(-1), ['clearFacialIdleAnimOverride', ped.handle]);
    assert.equal(opponent.isSittingInAnyVehicle(false), true);
    assert.deepEqual(calls.at(-1), ['isPedSittingInAnyVehicle', opponent.handle]);
    assert.equal(opponent.isSittingInAnyVehicle(), true);
    assert.equal(opponent.isActiveInScenario(), true);
    assert.deepEqual(calls.at(-1), ['isPedActiveInScenario', opponent.handle]);
    assert.equal(opponent.isWalking(), true);
    assert.deepEqual(calls.at(-1), ['isPedWalking', opponent.handle]);
    assert.equal(opponent.isRunning(), true);
    assert.deepEqual(calls.at(-1), ['isPedRunning', opponent.handle]);
    ped.setDefaultComponentVariation();
    assert.deepEqual(calls.at(-1), ['setPedDefaultComponentVariation', ped.handle]);
    ped.setLodDist(100);
    assert.deepEqual(calls.at(-1), ['setEntityLodDist', ped.handle, 100]);
    assert.equal(ped.getLodDist(), 42);
    assert.equal(object.getRoll(), 42);
    assert.deepEqual(calls.at(-1), ['getEntityRoll', object.handle]);
    assert.equal(object.playSynchronizedAnim(2, 'enter', 'barber', 1000, 8, 0, 1000), true);
    assert.deepEqual(calls.at(-1), ['playSynchronizedEntityAnim', object.handle, 2, 'enter', 'barber', 1000, 8, 0, 1000]);
    object.setAnimSpeed('roulette', 'ball', 0.71);
    assert.deepEqual(calls.at(-1), ['setEntityAnimSpeed', object.handle, 'roulette', 'ball', 0.71]);
    object.setAnimCurrentTime('roulette', 'ball', 0.2);
    assert.deepEqual(calls.at(-1), ['setEntityAnimCurrentTime', object.handle, 'roulette', 'ball', 0.2]);
    assert.equal(object.playAnim('intro_ball', 'roulette', 1000, true, false, false, 0, 136704), true);
    assert.deepEqual(calls.at(-1), ['playEntityAnim', object.handle, 'intro_ball', 'roulette', 1000, true, false, false, 0, 136704]);
    ped.setCanRagdoll(false);
    assert.deepEqual(calls.at(-1), ['setPedCanRagdoll', ped.handle, false]);
    ped.taskTurnToFace(opponent.handle, 250);
    assert.deepEqual(calls.at(-1), ['taskTurnPedToFaceEntity', ped.handle, opponent.handle, 250]);
    ped.taskTurnToFaceCoord(1, -2, 0, -1);
    assert.deepEqual(calls.at(-1), ['taskTurnPedToFaceCoord', ped.handle, 1, -2, 0, -1]);
    ped.taskCombat(opponent.handle, 0, 16);
    assert.deepEqual(calls.at(-1), ['taskCombatPed', ped.handle, opponent.handle, 0, 16]);
    ped.taskWanderStandard(1, 10);
    assert.deepEqual(calls.at(-1), ['taskWanderStandard', ped.handle, 1, 10]);
    ped.taskEnterVehicle(vehicle.handle, 1000, 0, 2, 1, 0);
    assert.deepEqual(calls.at(-1), ['taskEnterVehicle', ped.handle, vehicle.handle, 1000, 0, 2, 1, null]);
    const mission = [vehicle.handle, 0, 0, 10, -12, 250, 4, 300, 0, 90, 2500, 150];
    assert.deepEqual(catalogue.get('taskPlaneMission')[2].slice(-4), ['Float', 'Int', 'Int', 'Bool']);
    ped.taskPlaneLand(vehicle.handle, 1, 2, 3, 4, 5, 6);
    assert.deepEqual(calls.at(-1), ['taskPlaneLand', ped.handle, vehicle.handle, 1, 2, 3, 4, 5, 6]);
    ped.taskPlaneChase(vehicle.handle, 2, 3, 4);
    assert.deepEqual(calls.at(-1), ['taskPlaneChase', ped.handle, vehicle.handle, 2, 3, 4]);
    ped.taskSlideToCoord(1, 2, 3, 0, 1);
    assert.deepEqual(calls.at(-1), ['taskPedSlideToCoord', ped.handle, 1, 2, 3, 0, 1]);
    ped.taskSlideToCoord(1, 2, 3, 90);
    assert.deepEqual(calls.at(-1), ['taskPedSlideToCoord', ped.handle, 1, 2, 3, 90, 0.75]);
    ped.taskSlideToCoordHdgRate(1, 2, 3, 90, 1, 2);
    assert.deepEqual(calls.at(-1), ['taskPedSlideToCoordHdgRate', ped.handle, 1, 2, 3, 90, 1, 2]);
    ped.taskPlaneMission(...mission);
    assert.deepEqual(calls.at(-1), ['taskPlaneMission', ped.handle, ...mission, true]);
    ped.taskPlaneMission(...mission, false);
    assert.deepEqual(calls.at(-1), ['taskPlaneMission', ped.handle, ...mission, false]);
    assert.throws(() => ped.taskPlaneMission(...mission, 'false'), /boolean/);
    ped.taskOpenVehicleDoor(vehicle.handle, 500, 1, 2);
    ped.taskVehicleDriveToCoordLongrange(vehicle.handle, 0, 1, 2, 3, 4, 5);
    object.setActivatePhysicsAsSoonAsItIsUnfrozen(true);
    assert.equal(object.placeOnGroundProperly(), true);
    object.setCanBeDamaged(false);
    object.setDynamic(true);
    api.unwrap(object).scriptID = 0;
    assert.throws(() => object.playAnim('intro_ball', 'roulette', 1000, true, false, false, 0, 136704), /streamed/);
    api.unwrap(vehicle).scriptID = 0;
    assert.throws(() => vehicle.setTyreBurst(1), /streamed/);
    api.unwrap(ped).scriptID = 0;
    assert.throws(() => ped.taskPlaneMission(...mission), /streamed/);
    assert.throws(() => ped.taskCombat(opponent.handle, 0, 16), /streamed/);
    assert.throws(() => ped.setCanRagdoll(true), /streamed/);
    assert.throws(() => ped.taskTurnToFace(opponent.handle, 10), /streamed/);
    assert.throws(() => ped.taskTurnToFaceCoord(1, 2, 3, 0), /streamed/);
    assert.throws(() => ped.taskWanderStandard(1, 10), /streamed/);
    api.dispose();
});

test('doesExist is safe before stream-in, after stream-out, on destruction and after dispose', () => {
    const { api, mint, calls } = fixture('client');
    const ped = api.wrap(new mint.Ped());
    const host = api.unwrap(ped);
    host.scriptID = 0;
    assert.equal(ped.doesExist(), false);
    assert.throws(() => ped.freezePosition(false), /streamed/);
    host.scriptID = 34;
    assert.equal(ped.doesExist(), true);
    host.scriptID = 0;
    assert.equal(ped.doesExist(), false);
    host.scriptID = 45;
    assert.equal(ped.doesExist(), true);
    host.destroy();
    assert.equal(ped.doesExist(), false);
    const vehicle = api.wrap(new mint.Vehicle());
    api.dispose();
    assert.equal(vehicle.doesExist(), false);
    assert.throws(() => vehicle.setEngineOn(true, true, true), /streamed/);
    assert.deepEqual(calls, [['doesEntityExist', 34], ['doesEntityExist', 45]]);
});

test('recipient-specific blip routes and marker visibility validate the whole selection before a write', () => {
    const { api, mint, calls } = fixture('server');
    const one = api.wrap(new mint.Player()), two = api.wrap(new mint.Player());
    const host = new mint.PointBlip(), blip = api.wrap(host);
    host.setRouteFor = (viewer, ...args) => calls.push([viewer.id, ...args]);
    assert.throws(() => blip.routeFor([one, host], 1, 1), /valid player/);
    assert.throws(() => blip.routeFor(two, -1), /colour/);
    assert.throws(() => blip.routeFor(two, 2, 0), /scale/);
    assert.throws(() => blip.unrouteFor(undefined), /valid player/);
    assert.deepEqual(calls, []);
    blip.routeFor([one, two, one], 17, 1.5);
    blip.unrouteFor(one);
    blip.routeFor(undefined, 0);
    assert.deepEqual(calls, [[1, 17, 1.5], [2, 17, 1.5], [1, null, 1], [1, 0, 1], [2, 0, 1]]);
    for (const Type of [mint.Marker, mint.Checkpoint]) {
        const entity = new Type(), target = api.wrap(entity);
        entity.setVisibleFor = (viewer, visible) => calls.push([viewer.id, visible]);
        target.showFor(one);
        target.hideFor(two);
        assert.deepEqual(calls.slice(-2), [[1, true], [2, false]]);
        assert.throws(() => target.showFor(blip), /valid player/);
        entity.destroy();
        assert.throws(() => target.hideFor(one), /removed/);
    }
    api.unwrap(two).destroy();
    assert.throws(() => blip.unrouteFor([one, two]), /valid player/);
    host.destroy();
    assert.throws(() => blip.routeFor(one, 1), /removed/);
});

test('server chat targeting, stream direction, decoration order and checkpoint RGBA', () => {
    const { api, mint, calls } = fixture('server');
    const one = new mint.Player(), two = new mint.Player(), outside = new mint.Player();
    two.dimension = 5;
    two.pos.x = 10;
    outside.pos.x = 11;
    const players = api.pools.players;
    players.broadcastInDimension(5, 'dimension');
    players.broadcastInRange([0, 0, 0], 10, 'range');
    players.broadcastInRange([0, 0, 0], 10, 5, 'both');
    assert.deepEqual(calls, [[2, 'dimension'], [1, 'range'], [2, 'range'], [2, 'both']]);
    assert.throws(() => players.broadcastInRange([0, 0, 0], -1, 'invalid'), /Range/);
    assert.throws(() => players.broadcastInDimension(0, 'invalid\0text'), /NUL/);
    assert.equal(calls.length, 4);
    two.isEntityInStreamRange = entity => entity === one;
    one.removeDecoration = (...args) => calls.push(args);
    assert.equal(api.wrap(one).isStreamed(api.wrap(two)), true);
    api.wrap(one).removeDecoration(11, 22);
    assert.deepEqual(calls.at(-1), [22, 11]);
    for (const Type of [mint.Marker, mint.Checkpoint]) {
        const marker = api.wrap(new Type());
        marker.setColor(3, 2, 1, 0);
        assert.deepEqual(marker.getColor(), [3, 2, 1, 0]);
        assert.throws(() => marker.setColor(-1, 0, 0, 0), /RGBA/);
    }
    api.dispose();
});

test('blip numbers, GXT names, secondary colour and fades use owned visual state', () => {
    const { api, mint } = fixture('client');
    const local = api.pools.blips.new(1, [0, 0, 0]);
    const host = api.unwrap(local);
    const fades = [];
    host.fade = (...args) => fades.push(args);
    local.showNumberOn(99);
    assert.equal(host.number, 99);
    assert.throws(() => local.showNumberOn(100), /Blip number/);
    assert.equal(host.number, 99);
    local.hideNumberOn();
    assert.equal(host.number, 0);
    local.setSecondaryColour(7, 255, 0);
    assert.deepEqual(host.secondaryColor, { r: 7, g: 255, b: 0, a: 255 });
    assert.throws(() => local.setSecondaryColour(-1, 0, 0), /RGB/);
    local.setNameFromTextFile('BLIP_TEST');
    assert.equal(host.gxtName, 'BLIP_TEST');
    for (const key of ['A\0B', 'X'.repeat(65), 4]) assert.throws(() => local.setNameFromTextFile(key), /GXT/);
    local.setNameFromTextFile('');
    assert.equal(host.gxtName, '');
    local.setFade(0, 900);
    local.setFade(255, 0);
    assert.throws(() => local.setFade(256, 0), /opacity/);
    assert.throws(() => local.setFade(255, -1), /duration/);
    const remote = api.wrap(new mint.PointBlip());
    local.destroy();
    for (const blip of [local, remote]) {
        assert.throws(() => blip.setAsFriendly(true), /owned/);
        assert.throws(() => blip.showNumberOn(1), /owned/);
        assert.throws(() => blip.hideNumberOn(), /owned/);
        assert.throws(() => blip.setSecondaryColour(0, 0, 0), /owned/);
        assert.throws(() => blip.setNameFromTextFile('ABC'), /owned/);
        assert.throws(() => blip.setFade(255, 0), /owned/);
    }
    assert.deepEqual(fades, [[0, 900], [255, 0]]);
    api.dispose();
});

test('script rounding and bit operations match the signed 32-bit script values', () => {
    const { system, gameplay } = createGameApi({});
    assert.equal(system.round(1.5), 2);
    assert.equal(system.round(-1.5), -1);
    assert.equal(system.round(-0.5), 0);
    assert.equal(system.round(1.5 - Number.EPSILON), 2);
    assert.equal(system.round(16777217), 16777216);
    assert.throws(() => system.round(Infinity), /finite/);
    assert.throws(() => system.round(0x80000000), /32-bit/);
    assert.equal(system.shiftLeft(1, 31), -0x80000000);
    assert.equal(system.shiftRight(0x80000000, 31), -1);
    assert.equal(system.shiftRight(-8, 1), -4);
    assert.equal(system.shiftLeft(0xffffffff, 0), -1);
    assert.equal(gameplay.setBit(0, 31), -0x80000000);
    assert.equal(gameplay.clearBit(-1, 31), 0x7fffffff);
    assert.equal(gameplay.isBitSet(0x80000000, 31), true);
    assert.equal(gameplay.isBitSet(0x80000000, 0), false);
    assert.equal(gameplay.setBitsInRange(0xffff, 4, 7, 3), 0xff3f);
    assert.equal(gameplay.setBitsInRange(0, 31, 31, 1), -0x80000000);
    assert.equal(gameplay.setBitsInRange(-1, 0, 31, 12), 12);
    assert.throws(() => gameplay.setBitsInRange(1, 2, 1, 0), /ascending/);
    for (const replacement of [-1, 1.5, 4, '0']) {
        assert.throws(() => gameplay.setBitsInRange(15, 2, 3, replacement), /fits/);
    }
    for (const op of [system.shiftLeft, system.shiftRight, gameplay.isBitSet, gameplay.setBit, gameplay.clearBit]) {
        for (const bit of [-1, 32, 0.5, '0']) assert.throws(() => op(1, bit), /Bit index/);
        for (const value of [1.2, 0x100000000, -0x80000001]) assert.throws(() => op(value, 2), /32-bit/);
    }
});

test('legacy RAGE names dispatch their exact native ID with normalized arguments', () => {
    // IDs from the historical RageEnums.Natives declarations used by GO and Stalker.
    // Keep them independent of MiNT's current exported names.
    const ids = {
        'audio.clearAmbientZoneListState': '0x120C48C614909FA4',
        'audio.interruptConversation': '0xA018A12E5C5C2FA6',
        'audio.overrideUnderwaterStream': '0xF2A9CDABCEA04BD6',
        'audio.playAmbientSpeechAtCoords': '0xED640017ED337E45',
        'audio.playAmbientSpeechWithVoice': '0x3523634255FC3318',
        'audio.prepareSynchronizedAudioEventForScene': '0x029FE7CD1B7E2E75',
        'audio.setAmbientZoneListState': '0x9748FA4DE50CCE3E',
        'audio.setVariableOnSound': '0xAD6B3148A78AE9B6',
        'cam.clampGameplayCamPitch': '0xA516C198B7DCA1E1',
        'cam.createCinematicShot': '0x741B0129D4560F31',
        'cam.setGameplayCamRawPitch': '0x759E13EBC1C15C5A',
        'cam.setGameplayCamRawYaw': '0x103991D4A307D472',
        'controls.isInputDisabled': '0xA571D46727E2B718',
        'controls.setControlNormal': '0xE8A25867FBA3B05E',
        'controls.setPadShake': '0x48B3886C1358D0D5',
        'controls.stopPadShake': '0x38C16A305E8CDC8D',
        'decisionevent.blockDecisionMakerEvent': '0xE42FCDFD0E4196F7',
        'decisionevent.clearDecisionMakerEventResponse': '0x4FC9381A7AEE8968',
        'decisionevent.unblockDecisionMakerEvent': '0xD7CD9CF34F2C99E8',
        'dlc1.getNumForcedComponents': '0xC6B9DB42C04DD8C3',
        'entity.removeModelHide': '0xD9E3006FB3CBD765',
        'gameplay.isProjectileTypeInAngledArea': '0xF0BC12401061DEA0',
        'gameplay.setRainFxIntensity': '0x643E26EA6E024D92',
        'gameplay.setWeatherTypeTransition': '0x578C752848ECFA0C',
        'graphics.callScaleformMovieFunctionFloatParams': '0xD0837058AE2E4BEE',
        'graphics.callScaleformMovieFunctionMixedParams': '0xEF662D8D57E290B1',
        'graphics.callScaleformMovieFunctionStringParams': '0x51BC1ED3CC44E8F7',
        'graphics.drawLightWithRangeAndShadow': '0xF49E9A9716A04595',
        'graphics.hasHudScaleformLoaded': '0xDF6E5987D2B4D140',
        'graphics.hasNamedScaleformMovieLoaded': '0x0C1C5D756FB5F337',
        'graphics.pushScaleformMovieFunctionFromHudComponent': '0x98C494FD5BDFBFD5',
        'graphics.pushScaleformMovieFunctionN': '0xAB58C27C2E6123C6',
        'graphics.requestHudScaleform': '0x9304881D6F6537EA',
        'graphics.setBlackout': '0x1268615ACE24D504',
        'graphics.setDrawOrigin': '0xAA0008F3BBB8F416',
        'graphics.setForcePedFootstepsTracks': '0xAEEDAD1420C65CC0',
        'graphics.setForceVehicleTrails': '0x4CC7F0FEA5283FE0',
        'graphics.setParticleFxLoopedRange': '0xDCB194B85EF7B541',
        'mobile.setMobilePhoneRotation': '0xBB779C0CA917E865',
        'object.doesDoorExist': '0xC153C43EA202C8C1',
        'object.isPickupWithinRadius': '0xF9C36251F6E48E33',
        'object.setDoorAjarAngle': '0xB6E6FBA95C7324AC',
        'pathfind.disableNavmeshInArea': '0x4C8872D8CDBE1B8B',
        'pathfind.getSupportsGpsRouteFlag': '0xA2AE5C478B96E3B6',
        'ped.getFirstParentIdForPedType': '0x68D353AB88B97E0C',
        'ped.getNumHeadOverlayValues': '0xCF1CE768BB43480E',
        'ped.getNumParentPedsOfType': '0x5EF37013A6539C9D',
        'ped.getTattooZone': '0x9FD452BFBE7A7A8B',
        'rope.getRopeLength': '0x73040398DFF9A4A6',
        'ui.drawNotification': '0x2ED7843F8F801023',
        'ui.getTextScaleHeight': '0xDB88A37483346780',
        'ui.getTextSubstring': '0x169BD9382084C8C0',
        'ui.getTextSubstringSafe': '0xB2798643312205C5',
        'ui.getTextSubstringSlice': '0xCE94AEBA5D82908A',
        'ui.isMinimapAreaRevealed': '0x6E31B91145873922',
        'ui.requestAdditionalText2': '0x6009F9F1AE90D8A6',
        'ui.setMinimapComponent': '0x75A9A10948D1DEA6',
        'ui.setMinimapRevealed': '0xF8DEE0A5600CBB93',
        'ui.setNotificationFlashColor': '0x17430B918701C342',
        'ui.setNotificationTextEntry': '0x202709F4C58A0424',
        'ui.setPlayerBlipPositionThisFrame': '0x77E2DD177910E1CF',
        'ui.setPlayerCashChange': '0x0772DF77852C2E30',
        'ui.setRadarZoomLevelThisFrame': '0xCB7CC0D58405AD41',
        'vehicle.displayDistantVehicles': '0xF796359A959DF65D',
        'vehicle.removeVehiclesFromGeneratorsInArea': '0x46A1E1A299EC4BBA',
    };
    const calls = [];
    const game = createGameApi({
        invoke(hash, ...args) {
            calls.push([hash, ...args]);
            return { Bool: true, Float: 3.5, String: 'text', Int: 37 }[nativeMap[hash][1]];
        },
    }, value => value.handle ?? value);
    for (const [path, hash] of Object.entries(ids)) {
        const [namespace, alias] = path.split('.');
        const [, result, types] = nativeMap[hash];
        const values = types.map((kind, i) => {
            switch (kind) {
                case 'String': return 's' + i;
                case 'Bool': return Boolean(i % 2);
                case 'Hash': return 0xffffffff - i;
                case 'Handle': return 500 + i;
                case 'Int': return 10 + i;
                case 'Float': return i + 0.25;
                default: assert.fail('Unexpected parameter kind on ' + path);
            }
        });
        const args = values.map((value, i) => {
            if (types[i] === 'Handle') return { handle: value };
            if (types[i] === 'Bool') return Number(value);
            if (types[i] === 'Hash') return value | 0;
            return value;
        });
        const method = game[namespace][alias];
        assert.equal(typeof method, 'function', path);
        assert.throws(() => method(...args.slice(1)), /expects/, path);
        assert.equal(method(...args), { Bool: true, Float: 3.5, String: 'text', Int: 37 }[result], path);
        assert.deepEqual(calls.splice(0), [[hash, ...values]], path);
    }
    assert.equal(game.vehicle.isThisModelAnEmergencyBoat, undefined);
    assert.equal(game.graphics.setParticleFxBloodScale, undefined);
    game.dispose();
    assert.throws(() => game.controls.setControlNormal(0, 24, 1), /disposed/);
});

test('road queries accept compact calls and old out arguments without mutating the caller', () => {
    const calls = [];
    const point = new Vector3(41, 52, -3);
    const empty = new Vector3();
    const seed = new Vector3(5, 6, 7);
    const game = createGameApi({
        invoke(hash, ...args) {
            const [name] = nativeMap[hash];
            calls.push([name, ...args]);
            switch (name) {
                case 'getClosestVehicleNodeWithHeading':
                case 'getNthClosestVehicleNodeFavourDirection': return [true, point, -17.5];
                case 'getNthClosestVehicleNodeWithHeading': return [true, point, 270, 2];
                case 'getVehicleNodePosition': return [undefined, point];
                case 'getVehicleNodeProperties': return [true, 13, 0x7001];
                case 'getSafeCoordForPed': return [false, empty];
                default: return [true, point];
            }
        },
    });
    const path = game.pathfind;
    const expected = { outPosition: point, outHeading: -17.5 };
    assert.deepEqual(path.getClosestVehicleNodeWithHeading(1, 2, 3, 12, 3, 0), expected);
    assert.deepEqual(calls.pop(), ['getClosestVehicleNodeWithHeading', 1, 2, 3, empty, 0, 12, 3, 0]);
    assert.deepEqual(path.getClosestVehicleNodeWithHeading(1, 2, 3, seed, 90, 12, 3, 0), expected);
    assert.deepEqual(calls.pop(), ['getClosestVehicleNodeWithHeading', 1, 2, 3, seed, 90, 12, 3, 0]);
    assert.deepEqual(seed.toArray(), [5, 6, 7]);
    assert.deepEqual(path.getClosestVehicleNode(1, 2, 3, 1, 3, 0), point);
    assert.deepEqual(calls.pop(), ['getClosestVehicleNode', 1, 2, 3, empty, 1, 3, 0]);
    assert.deepEqual(path.getClosestMajorVehicleNode(1, 2, 3, 4, 5), point);
    assert.deepEqual(calls.pop(), ['getClosestMajorVehicleNode', 1, 2, 3, empty, 4, 5]);
    assert.deepEqual(path.getNthClosestVehicleNode(1, 2, 3, 5, 4, 3, 0), point);
    assert.deepEqual(calls.pop(), ['getNthClosestVehicleNode', 1, 2, 3, 5, empty, 4, 3, 0]);
    assert.deepEqual(path.getNthClosestVehicleNodeWithHeading(1, 2, 3, 2, 12, 3, 0),
        { outPosition: point, heading: 270, unknown1: 2 });
    assert.deepEqual(calls.pop(), ['getNthClosestVehicleNodeWithHeading', 1, 2, 3, 2, empty, 0, 0, 12, 3, 0]);
    assert.deepEqual(path.getNthClosestVehicleNodeFavourDirection(1, 2, 3, 4, 5, 6, 2, 12, 3, 0), expected);
    assert.deepEqual(calls.pop(), ['getNthClosestVehicleNodeFavourDirection', 1, 2, 3, 4, 5, 6, 2, empty, 0, 12, 3, 0]);
    assert.deepEqual(path.getVehicleNodePosition(92), point);
    assert.deepEqual(calls.pop(), ['getVehicleNodePosition', 92, empty]);
    assert.deepEqual(path.getVehicleNodeProperties(1, 2, 3), { density: 13, flags: 0x7001 });
    assert.deepEqual(calls.pop(), ['getVehicleNodeProperties', 1, 2, 3, 0, 0]);
    assert.deepEqual(path.getSafeCoordForPed(1, 2, 3, 0, seed, 16), empty);
    assert.deepEqual(calls.pop(), ['getSafeCoordForPed', 1, 2, 3, false, seed, 16]);
    assert.throws(() => path.getClosestVehicleNodeWithHeading(1, 2, 3, 0, 12, 3, 0), /6 or 8/);
    assert.throws(() => path.getClosestVehicleNode(1, 2, 3, [0, 1], 1, 3, 0), /finite/);
    assert.deepEqual(calls, []);
    game.dispose();
    assert.throws(() => path.getVehicleNodeProperties(1, 2, 3), /disposed/);
});

test('named output fields preserve clock, colour, mobile, fire, spawn and water return shapes', () => {
    const calls = [];
    const point = new Vector3(4, 5, 6);
    const game = createGameApi({
        invoke(hash, ...args) {
            const [name] = nativeMap[hash];
            calls.push([name, ...args]);
            switch (name) {
                case 'getHudColour': return [undefined, 1, 2, 3, 0];
                case 'getMobilePhoneRenderId': return [undefined, 42];
                case 'getMobilePhonePosition':
                case 'getMobilePhoneRotation': return [undefined, point];
                case 'getClosestFirePos':
                case 'findSpawnPointInDirection': return [true, point];
                case 'getWaterHeightNoWaves': return [true, -8.25];
                default: return [undefined, 2026, 12, 21, 0, 15, 42];
            }
        },
    });
    for (const [alias, name] of [['getLocalTime', 'getLocalTime'], ['getLocalTimeGmt', 'getUtcTime'],
        ['getPosixTime', 'getPosixTime']]) {
        const date = { year: 2026, month: 12, day: 21, hour: 0, minute: 15, second: 42 };
        assert.deepEqual(game.time[alias](), date);
        assert.deepEqual(calls.pop(), [name, 0, 0, 0, 0, 0, 0]);
        assert.deepEqual(game.time[alias](1, 2, 3, 4, 5, 6), date);
        assert.deepEqual(calls.pop(), [name, 1, 2, 3, 4, 5, 6]);
    }
    assert.deepEqual(game.ui.getHudColour(35), { hudIndex: 35, r: 1, g: 2, b: 3, a: 0 });
    assert.deepEqual(calls.pop(), ['getHudColour', 35, 0, 0, 0, 0]);
    assert.deepEqual(game.mobile.getMobilePhonePosition(), point);
    assert.deepEqual(calls.pop(), ['getMobilePhonePosition', new Vector3()]);
    assert.deepEqual(game.mobile.getMobilePhoneRotation(2), point);
    assert.deepEqual(calls.pop(), ['getMobilePhoneRotation', new Vector3(), 2]);
    assert.equal(game.mobile.getMobilePhoneRenderId(), 42);
    assert.deepEqual(calls.pop(), ['getMobilePhoneRenderId', 0]);
    assert.deepEqual(game.fire.getClosestFirePos(1, 2, 3), point);
    assert.deepEqual(calls.pop(), ['getClosestFirePos', new Vector3(), 1, 2, 3]);
    assert.deepEqual(game.gameplay.findSpawnPointInDirection(1, 2, 3, 4, 5, 6, 7), point);
    assert.deepEqual(calls.pop(), ['findSpawnPointInDirection', 1, 2, 3, 4, 5, 6, 7, new Vector3()]);
    assert.equal(game.water.getWaterHeightNoWaves(1, 2, 3), -8.25);
    assert.deepEqual(calls.pop(), ['getWaterHeightNoWaves', 1, 2, 3, 0]);
    const broken = createGameApi({ getHudColour: () => [undefined, 1, 2] });
    assert.throws(() => broken.ui.getHudColour(1), /invalid MiNT output tuple/);
});

test('game aliases use catalogued names, typed vectors and worldprobe status', () => {
    const calls = [];
    const game = createGameApi({
        invoke(hash, ...args) {
            const [name] = nativeMap[hash];
            calls.push([name, ...args]);
            if (name === 'getShapeTestResultIncludingMaterial') return [2, true, [1, 2, 3], [0, 0, 1], 432, 109];
            if (name === 'getShapeTestResult') return [1, false, [0, 0, 0], [0, 0, 0], 0];
            return 46;
        },
    }, value => value, undefined, undefined, handle => ({ handle }));
    assert.equal(game.system.vmag(3, 4, 0), 5);
    assert.equal(game.system.vmag2(3, 4, 0), 25);
    assert.equal(game.system.floor(-1.25), -2);
    assert.equal(game.system.ceil(-1.25), -1);
    assert.equal(game.system.pow(3, 2), 9);
    assert.equal(game.gameplay.getHeadingFromVector2d(1, 2), 46);
    assert.deepEqual(calls.at(-1), ['getHeadingFromVector2d', 1, 2]);
    assert.equal(game.dlc2.isDlcPresent(123), 46);
    assert.equal(game.worldprobe.castRayPointToPoint(0, 0, 0, 1, 1, 1, 9, 0, 7), 46);
    assert.equal(calls.at(-1)[0], 'startExpensiveSynchronousShapeTestLosProbe');
    const hit = game.worldprobe.getShapeTestResultEx(46);
    assert.deepEqual(hit.entityHit, { handle: 109 });
    assert.equal(hit.materialHash, 432);
    assert.deepEqual(hit.endCoords, new Vector3(1, 2, 3));
    assert.equal(game.worldprobe.getShapeTestResult(47).status, 1);
    game.dispose();
    assert.throws(() => game.worldprobe.getShapeTestResult(1), /disposed/);
});
