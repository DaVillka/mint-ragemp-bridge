import assert from 'node:assert/strict';
import { createEntities } from './entities.js';
import { Vector3, EventHub } from './shared.js';
import { nativeMap } from './native-map.generated.js';

let nextID = 1;
class BaseObject {
    static all = [];
    constructor() {
        this.id = nextID++;
        this.remoteID = this.id + 100;
        this.scriptID = this.id + 1000;
        this.valid = true;
        this.dimension = 0;
        this.pos = { x: 0, y: 0, z: 0 };
        this.rot = { x: 0, y: 0, z: 0 };
        this.synced = new Map();
        this.streamSynced = new Map();
        this.meta = new Map();
        this.constructor.all.push(this);
    }
    destroy() { this.valid = false; }
    getSyncedMeta(key) { return this.synced.get(key); }
    hasSyncedMeta(key) { return this.synced.has(key); }
    setSyncedMeta(key, value) { this.synced.set(key, value); }
    deleteSyncedMeta(key) { this.synced.delete(key); }
    getSyncedMetaKeys() { return [...this.synced.keys()]; }
    getStreamSyncedMeta(key) { return this.streamSynced.get(key); }
    hasStreamSyncedMeta(key) { return this.streamSynced.has(key); }
    setStreamSyncedMeta(key, value) { this.streamSynced.set(key, value); }
    deleteStreamSyncedMeta(key) { this.streamSynced.delete(key); }
    getStreamSyncedMetaKeys() { return [...this.streamSynced.keys()]; }
    getMeta(key) { return this.meta.get(key); }
    hasMeta(key) { return this.meta.has(key); }
    setMeta(key, value) { this.meta.set(key, value); }
    deleteMeta(key) { this.meta.delete(key); }
    getMetaDataKeys() { return [...this.meta.keys()]; }
}
class Player extends BaseObject {
    static all = [];
    health = 100;
    maxHealth = 100;
    armour = 50;
    name = 'MiNT';
    hwidHash = 'a'.repeat(64);
    vehicle = null;
    seat = 0;
    isDead = false;
    weapons = [];
    ammo = new Map();
    overlays = new Map();
    features = new Map();
    dlcClothes = new Map();
    hair = 0;
    highlight = 0;
    eye = 0;
    spawn(pos) { this.pos = pos; }
    setIntoVehicle(vehicle, seat) { this.vehicle = vehicle; this.seat = seat; }
    removeFromVehicle() { this.vehicle = null; this.seat = 0; }
    emit(...args) { this.lastEvent = args; }
    emitRpc(...args) { this.lastRpc = args; return Promise.resolve(this); }
    giveWeapon(...args) { this.lastWeapon = args; this.weapons.push({ hash: args[0], components: [], tintIndex: 0 }); this.ammo.set(args[0], args[1]); }
    getWeaponAmmo(hash) { return this.ammo.get(hash) ?? 0; }
    setWeaponAmmo(hash, ammo) { this.ammo.set(hash, ammo); }
    addWeaponComponent(hash, component) { this.weapons.find(weapon => weapon.hash === hash).components.push(component); }
    hasWeaponComponent(hash, component) { return this.weapons.find(weapon => weapon.hash === hash)?.components.includes(component) ?? false; }
    removeWeaponComponent(hash, component) { const weapon = this.weapons.find(weapon => weapon.hash === hash); weapon.components = weapon.components.filter(value => value !== component); }
    setWeaponTintIndex(hash, tint) { this.weapons.find(weapon => weapon.hash === hash).tintIndex = tint; }
    removeAllWeapons() { this.weapons = []; }
    setClothes(...args) { this.lastClothes = args; return true; }
    setDlcClothes(dlc, component, drawable, texture, palette = 0) { this.dlcClothes.set(component, { dlc, drawable, texture, palette }); return true; }
    getDlcClothes(component) { return this.dlcClothes.get(component); }
    setHairColor(value) { this.hair = value; }
    getHairColor() { return this.hair; }
    setHairHighlightColor(value) { this.highlight = value; }
    getHairHighlightColor() { return this.highlight; }
    setEyeColor(value) { this.eye = value; return true; }
    getEyeColor() { return this.eye; }
    setHeadOverlay(id, index, opacity) { this.overlays.set(id, { index, opacity }); return true; }
    setHeadOverlayColor(id, colorType, colorIndex, secondColorIndex) { Object.assign(this.overlays.get(id), { colorType, colorIndex, secondColorIndex }); return true; }
    getHeadOverlay(id) { return this.overlays.get(id); }
    setHeadBlendData(...values) {
        const keys = ['shapeFirstID', 'shapeSecondID', 'shapeThirdID', 'skinFirstID', 'skinSecondID', 'skinThirdID', 'shapeMix', 'skinMix', 'thirdMix'];
        this.blend = Object.fromEntries(keys.map((key, index) => [key, values[index]]));
    }
    getHeadBlendData() { return this.blend; }
    setFaceFeature(id, value) { this.features.set(id, value); return true; }
    getFaceFeatureScale(id) { return this.features.get(id) ?? 0; }
}
class Vehicle extends BaseObject {
    static all = [];
    destroyed = false;
    numberPlateText = '';
    engineOn = false;
    lockState = 1;
    driver = null;
    passengers = {};
    frozen = false;
    neon = { left: false, right: false, front: false, back: false };
    frontWheels = 4;
    wheelType = 0;
    get customPrimaryColor() { if (!this.primaryRgb) throw new Error('Vehicle.customPrimaryColor is unavailable on the server'); return this.primaryRgb; }
    set customPrimaryColor(value) { this.primaryRgb = value; }
    get customSecondaryColor() { if (!this.secondaryRgb) throw new Error('Vehicle.customSecondaryColor is unavailable on the server'); return this.secondaryRgb; }
    set customSecondaryColor(value) { this.secondaryRgb = value; }
    setWheels(type, index) { this.wheelType = type; this.frontWheels = index; }
    constructor(model, pos, rot) { super(); Object.assign(this, { model, pos, rot }); }
}
class LocalVehicle extends Vehicle {
    static spawnImmediately = true;
    constructor(model, dimension, pos, rot) {
        super(model, pos, rot);
        this.dimension = dimension;
        if (!LocalVehicle.spawnImmediately) this.scriptID = 0;
    }
}
class ObjectEntity extends BaseObject {
    static all = [];
    constructor(model, pos, rot, alpha) { super(); Object.assign(this, { model, pos, rot, alpha }); }
}
class Ped extends BaseObject {
    static all = [];
    frozen = false;
    netOwner = null;
    constructor(model, pos, rot, streamingDistance, isStaticEntity, dimension = 0, streamed = true, invincible = false) {
        super(); Object.assign(this, { model, pos, rot, streamingDistance, isStaticEntity, dimension, streamed, invincible });
    }
    setNetOwner(player, disableMigration) { this.netOwner = player; this.disableMigration = disableMigration; }
    resetNetOwner(disableMigration) { this.netOwner = null; this.disableMigration = disableMigration; }
}
class LocalPed extends Ped {
    constructor(model, dimension, pos, rot, useStreaming, streamingDistance) {
        super(model, pos, rot, streamingDistance);
        Object.assign(this, { dimension, useStreaming });
        assert.equal(arguments.length, 6, 'Bridge peds must use the streaming constructor');
        assert.equal(useStreaming, true);
    }
}
class PointBlip extends BaseObject {
    static all = [];
    sprite = 0;
    shortRangeWrites = 0;
    _shortRange = false;
    constructor(x, y, z) { super(); this.pos = { x, y, z }; }
    get shortRange() { return this._shortRange; }
    set shortRange(value) {
        this.shortRangeWrites++;
        if (typeof value !== 'boolean') throw new TypeError('PointBlip.shortRange must be a boolean');
        this._shortRange = value;
    }
}
class ColshapeSphere extends BaseObject { static all = []; playersOnly = false; }
class ColshapeCylinder extends BaseObject {
    static all = [];
    playersOnly = false;
    constructor(x, y, z, radius, height) {
        super();
        Object.assign(this, { pos: { x, y, z }, radius, height });
    }
    isPointIn(p) {
        return Math.hypot(p.x - this.pos.x, p.y - this.pos.y) <= this.radius
            && p.z >= this.pos.z && p.z <= this.pos.z + this.height;
    }
}
class Marker extends BaseObject {
    static all = [];
    visible = true;
    dir = { x: 0, y: 0, z: 0 };
    scale = { x: 1, y: 1, z: 1 };
    constructor(type, pos, color) { super(); Object.assign(this, { markerType: type, pos, color }); }
}
class Checkpoint extends BaseObject {
    static all = [];
    visible = true;
    constructor(type, pos, radius, height, color, streamingDistance) {
        super();
        Object.assign(this, { checkpointType: type, pos, radius, height, color, streamingDistance });
        this.nextPos = pos;
    }
    get nextPos() { return this.target; }
    set nextPos(value) {
        if (!Object.values(value).every(Number.isFinite)) throw new TypeError('Invalid nextPos');
        if (Math.abs(value.x) > 10000 || Math.abs(value.y) > 10000 || Math.abs(value.z) > 3000) {
            throw new RangeError('nextPos is outside world bounds');
        }
        this.target = { ...value };
    }
}
class ClientCheckpoint extends Checkpoint {
    static all = [];
    constructor(type, pos, nextPos, radius, height, color, iconColor, streamingDistance) {
        super(type, pos, radius, height, color, streamingDistance);
        this.nextPos = nextPos;
        this.iconColor = iconColor;
    }
}
class Pickup extends BaseObject {
    static all = [];
    constructor(pickupType, x, y, z, rx, ry, rz, amount, respawnMs, dimension, customModel, alpha = 255) {
        super(); Object.assign(this, { pickupType, pos: { x, y, z }, rot: { x: rx, y: ry, z: rz }, amount, respawnMs, dimension, alpha });
    }
}
class TextLabel extends BaseObject {
    static all = [];
    constructor(text, font, fontSize, scale, pos, rot, color, outlineWidth, outlineColor, dimension, streamingDistance, align, faceCamera, visible) {
        super(); Object.assign(this, { text, font, fontSize, scale, pos, rot, color, outlineWidth, outlineColor, dimension, streamingDistance, align, faceCamera, visible });
    }
}
class ClientTextLabel extends TextLabel {
    static all = [];
    hideThisFrame() {}
    constructor(text, font, fontSize, scale, pos, rot, color, outlineWidth, outlineColor, useStreaming, streamingDistance) {
        super(text, font, fontSize, scale, pos, rot, color, outlineWidth, outlineColor, 0, streamingDistance, 0, false, true);
        this.useStreaming = useStreaming;
    }
}
const entityEvents = new EventHub();
const mint = {
    BaseObject, Player, Vehicle, LocalVehicle, Object: ObjectEntity, Ped, LocalPed, PointBlip, Marker, Checkpoint, ColshapeSphere, Pickup, TextLabel,
    on: (name, callback) => entityEvents.add(name, callback),
    off: (name, callback) => entityEvents.remove(name, callback),
};
const hostPlayer = new Player();
const snapshots = new WeakMap();
let invoked;
const listeners = new Set();
const chatMessages = [];
const api = createEntities(mint, 'server', {
    getSnapshot: player => snapshots.get(player), invoke: (...args) => { invoked = args; },
    enableVoiceTo: (speaker, listener) => { assert.equal(speaker, hostPlayer); listeners.add(listener); },
    disableVoiceTo: (speaker, listener) => { assert.equal(speaker, hostPlayer); listeners.delete(listener); },
    voiceListeners: () => [...listeners],
    outputChatBox: (target, message) => chatMessages.push([target, message]),
});
const player = api.pools.players.at(hostPlayer.id);
player.outputChatBox('direct chat');
api.pools.players.broadcast('pool chat');
assert.deepEqual(chatMessages, [[hostPlayer, 'direct chat'], [hostPlayer, 'pool chat']]);
assert.throws(() => player.outputChatBox({}), /Chat message/);
assert.throws(() => api.pools.players.broadcast('bad\0text'), /Chat message/);
assert.equal(player, api.wrap(hostPlayer));
assert.equal(player, api.fromHost(hostPlayer));
assert.equal(api.unwrap(player), hostPlayer);
assert.equal(player.type, 'player');
assert.equal(player.serial, hostPlayer.hwidHash);
assert.throws(() => { player.serial = 'replacement'; }, /not supported/);
assert.equal(player.health, 100);
assert.equal(player.maxHealth, 100);
player.maxHealth = 200;
assert.equal(hostPlayer.maxHealth, 200);
player.health = 175;
assert.equal(hostPlayer.health, 175);
assert.equal(player.health, 175);
player.health = 40;
assert.equal(hostPlayer.health, 40);
assert.equal(player.health, 40);
player.health = 0;
assert.equal(hostPlayer.health, 0);
assert.throws(() => { player.health = NaN; }, /Health/);
player.position = new Vector3(1, 2, 3);
assert.deepEqual(hostPlayer.pos, { x: 1, y: 2, z: 3 });
player.heading = 180;
assert.equal(hostPlayer.rot.z, Math.PI);
assert.equal(player.rotation.z, 180);
const vehicle = api.pools.vehicles.new(123, new Vector3(1, 2, 3), { heading: 90, dimension: 4, locked: true, engine: true });
assert.equal(vehicle.dead, false);
api.unwrap(vehicle).destroyed = true;
assert.equal(vehicle.dead, true);
assert.throws(() => { vehicle.dead = false; }, /not supported/);
assert.equal(api.unwrap(vehicle).destroyed, true);
assert.equal(api.unwrap(vehicle).rot.z, Math.PI / 2);
assert.equal(vehicle.heading, 90);
api.unwrap(vehicle).rot.z = -Math.PI / 4;
assert.equal(vehicle.heading, -45);
assert.throws(() => { vehicle.heading = 25; }, /not supported/);
api.unwrap(vehicle).rot.z = Math.PI / 2;
for (const entity of [player, vehicle]) {
    const host = api.unwrap(entity);
    assert.equal(entity.alpha, 255);
    for (const value of [0, 128, 254]) {
        entity.alpha = value;
        assert.equal(host.getStreamSyncedMeta('mint:ragemp:entityAlpha'), value);
        assert.equal(host.hasSyncedMeta('mint:ragemp:entityAlpha'), false);
        assert.equal(entity.alpha, value);
    }
    for (const value of [-1, 256, 1.5, NaN, '0']) assert.throws(() => { entity.alpha = value; }, /Entity alpha/);
    assert.equal(entity.alpha, 254);
    entity.alpha = 255;
    assert.equal(host.streamSynced.size, 0);
    assert.equal(entity.alpha, 255);
}
assert.equal(api.unwrap(vehicle).lockState, 2);
assert.equal(vehicle.dimension, 4);
assert.throws(() => { vehicle.model = 9; }, /not supported/);
vehicle.dimension = 0xffffffff;
assert.equal(api.unwrap(vehicle).dimension, -2147483648);
assert.equal(vehicle.dimension, 0xffffffff);
vehicle.dimension = -1;
assert.equal(api.unwrap(vehicle).dimension, -2147483648);
assert.equal(vehicle.dimension, 0xffffffff);
assert.throws(() => { vehicle.dimension = -2; }, /dimensions/);
assert.throws(() => { vehicle.dimension = 0x80000000; }, /dimensions/);
vehicle.dimension = 4;
assert.equal(api.pools.vehicles.exists(vehicle), true);
assert.equal(api.pools.players.exists(vehicle), false);
assert.equal(api.pools.vehicles.exists({ id: vehicle.id }), false);
const farVehicle = api.pools.vehicles.new(456, new Vector3(99, 99, 99));
assert.equal(api.pools.vehicles.getClosest([1, 2, 3])[0], vehicle);
assert.equal(api.pools.vehicles.getClosestInDimension([1, 2, 3], 4)[0], vehicle);
let nearby = [];
api.pools.vehicles.forEachInRange([1, 2, 3], 2, entity => nearby.push(entity));
assert.deepEqual(nearby, [vehicle]);
assert.throws(() => farVehicle.explode(), /update the MiNT server/);
let explosions = 0;
api.unwrap(farVehicle).explode = () => ++explosions;
assert.equal(farVehicle.explode(), undefined);
assert.equal(explosions, 1);
farVehicle.destroy();
assert.throws(() => farVehicle.explode(), /removed vehicle/);
player.putIntoVehicle(vehicle, 0);
assert.equal(hostPlayer.seat, 1);
assert.equal(player.seat, 0);
assert.equal(player.vehicle, vehicle);
assert.throws(() => player.putIntoVehicle(vehicle, -1), /seat/);
vehicle.setOccupant(15, player);
assert.equal(hostPlayer.seat, 16);
assert.throws(() => vehicle.setOccupant(16, player), /seat/);
assert.throws(() => vehicle.setOccupant(0, vehicle), /valid player/);
player.removeFromVehicle();
player.removeFromVehicle();
assert.equal(hostPlayer.vehicle, null);
assert.equal(hostPlayer.seat, 0);
vehicle.setOccupant(0, player);
player.call('welcome', [new Vector3(2, 3, 4), vehicle]);
assert.deepEqual(hostPlayer.lastEvent[1], { x: 2, y: 3, z: 4 });
assert.equal(hostPlayer.lastEvent[2], api.unwrap(vehicle));
api.pools.players.callInDimension(0, 'broadcast', [5]);
assert.deepEqual(hostPlayer.lastEvent, ['broadcast', 5]);
assert.equal(await player.callProc('echo', vehicle), player);
player.invoke('0x123', 8);
assert.deepEqual(invoked, [hostPlayer, '0x123', [8]]);
player.giveWeapon([123, 456], 9);
assert.deepEqual(hostPlayer.lastWeapon, [456, 9, false]);
assert.deepEqual(player.allWeapons, { 123: 9, 456: 9 });
player.giveWeaponComponent(123, 88);
assert.equal(player.hasWeaponComponent(123, 88), true);
player.setWeaponTintIndex(123, 4);
assert.equal(hostPlayer.weapons[0].tintIndex, 4);
player.removeWeaponComponent(123, 88);
assert.equal(player.hasWeaponComponent(123, 88), false);
hostPlayer.currentWeapon = 123;
player.weaponAmmo = 12;
assert.equal(player.weaponAmmo, 12);
assert.equal(player.setClothes(1, 2, 3), true);
{
    const props = [];
    const clearError = new Error('player prop clear was rejected');
    hostPlayer.setProp = (...args) => {
        if (args[1] < 0 || args[1] > 65535) throw new RangeError('drawable');
        props.push(['set', ...args]);
        return false;
    };
    hostPlayer.clearProp = component => {
        if (!Number.isInteger(component)) throw new TypeError('component');
        if (component < 0 || component > 7) throw new RangeError('component');
        if (component === 5) throw clearError;
        props.push(['clear', component]);
    };
    assert.equal(player.setProp(0, 0, 0), false, 'Normal draws preserve the native result');
    assert.equal(player.setProp(7, 65535, 255), false);
    assert.equal(player.setProp(0, -1, 0), undefined, 'Removal preserves clearProp result');
    assert.equal(player.setProp(7, -1, 255), undefined);
    assert.deepEqual(props, [['set', 0, 0, 0], ['set', 7, 65535, 255], ['clear', 0], ['clear', 7]]);
    assert.throws(() => player.setProp(5, -1, 0), error => error === clearError);
    for (const component of [-1, 8, null, '0', 0.5]) assert.throws(() => player.setProp(component, -1, 0));
    for (const texture of [undefined, null, '0', 0.5, NaN, Infinity, -1, 256]) {
        assert.throws(() => player.setProp(0, -1, texture));
    }
    assert.throws(() => player.setProp(0, -1), TypeError);
    assert.throws(() => player.setProp(0, -2, 0), /drawable/);
    assert.throws(() => player.setProp(0, 65536, 0), /drawable/);
    assert.equal(props.length, 4, 'Invalid removal arguments must not clear an accessory');
    delete hostPlayer.setProp;
    delete hostPlayer.clearProp;
}
assert.equal(player.setDlcClothes(1000, 3, 12, 2, 1), true);
assert.deepEqual({ ...player.getDlcClothes(3) }, { dlc: 1000, drawable: 12, texture: 2, palette: 1 });
player.setHairColor(8, 16);
assert.deepEqual([player.hairColor, player.hairHighlightColor], [8, 16]);
assert.throws(() => player.setHairColor(5, 64), /Hair highlight/);
assert.equal(player.hairColor, 8, 'All hair arguments must validate before either host mutation');
player.setHeadOverlay(1, [2, 0.5, 6, 7]);
assert.deepEqual(player.getHeadOverlay(1), [2, 0.5, 6, 7]);
assert.equal(hostPlayer.overlays.get(1).colorType, 1);
player.setHeadOverlay(5, [1, 1, 4, 5]);
assert.equal(hostPlayer.overlays.get(5).colorType, 2, 'Blush uses makeup colors, not hair colors');
assert.throws(() => player.setHeadOverlay(5, [1, 1, -1, 0]), /Overlay color/);
assert.deepEqual(player.getHeadOverlay(5), [1, 1, 4, 5]);
player.setHeadBlend(1, 2, 3, 4, 5, 6, 0.2, 0.4, 0.6);
player.updateHeadBlend(0.1, 0.3, 0.5);
assert.deepEqual(player.getHeadBlend(), { shapes: [1, 2, 3], skins: [4, 5, 6], shapeMix: 0.1, skinMix: 0.3, thirdMix: 0.5 });
const customization = [1, 2, 3, 4, 5, 6, 0.2, 0.4, 0.6, 2, 3, 4, Array(20).fill(0.25)];
assert.throws(() => player.setCustomization(true, ...customization.slice(0, -1), [0]), /20 numbers/);
assert.throws(() => player.setCustomization(true, ...customization.slice(0, -1), Array(20)), /Face feature/);
assert.equal(hostPlayer.weapons.length, 2, 'Invalid customization must not reset weapons');
player.setCustomization(false, ...customization);
assert.equal(hostPlayer.model, 2627665880);
assert.deepEqual(player.allWeapons, {});
assert.equal(player.getFaceFeature(19), 0.25);
assert.deepEqual([player.eyeColor, player.hairColor, player.hairHighlightColor], [2, 3, 4]);
const listenerHost = new Player(), listener = api.wrap(listenerHost);
player.enableVoiceTo(listener);
assert.deepEqual(player.voiceListeners, [listener]);
player.disableVoiceTo(listener);
assert.deepEqual(player.voiceListeners, []);
listenerHost.destroy();
assert.equal(vehicle.getColorRGB(0), null);
const rgbVehicle = api.pools.vehicles.new(123, [0, 0, 0], { color: [[10, 20, 30], [40, 50, 60]] });
assert.deepEqual(rgbVehicle.getColorRGB(0), [10, 20, 30]);
assert.deepEqual(rgbVehicle.getColorRGB(1), [40, 50, 60]);
rgbVehicle.destroy();
const vehicleCount = Vehicle.all.length;
for (const color of [[1], [1, [2, 3, 4]], [[1, 2, 3], [4, 5, 256]], [[1, 2], [3, 4, 5]], [0, -1], Array(2)]) {
    assert.throws(() => api.pools.vehicles.new(123, [0, 0, 0], { color }), /[Cc]olor|RGB/);
}
assert.equal(Vehicle.all.length, vehicleCount, 'Invalid colors fail before host creation');
assert.throws(() => vehicle.attachTo(player), /client native.*mint-server Entity.attachTo/);
let attached;
api.unwrap(vehicle).attachTo = (...args) => { attached = args; };
vehicle.attachTo(player, 'SKEL_ROOT', 0, [1, 2, 3], new Vector3(0, 0, Math.PI), false, true);
assert.deepEqual(attached, [api.unwrap(player), 'SKEL_ROOT', 0, { x: 1, y: 2, z: 3 },
    { x: 0, y: 0, z: Math.PI }, false, true, undefined]);
assert.throws(() => vehicle.attachTo(vehicle, 0, 0, [0, 0, 0], [0, 0, 0], false, false), /distinct/);
assert.throws(() => vehicle.attachTo(api.unwrap(player), 0, 0, [0, 0, 0], [0, 0, 0], false, false), /distinct/);
assert.throws(() => player.getDecoration(), /Player.getDecorations/);
const decorations = [{ collection: 0xfedcba98, overlay: 0x81234567, count: 2 }];
hostPlayer.getDecorations = () => decorations;
const listed = player.getDecorations();
assert.deepEqual(listed.map(entry => ({ ...entry })), decorations);
listed[0].count = 1;
assert.equal(player.getDecorations()[0].count, 2);
vehicle.setColorRGB(1, 2, 3, 4, 5, 6);
assert.deepEqual(vehicle.getColorRGB(0), [1, 2, 3]);
assert.deepEqual(vehicle.getColorRGB(1), [4, 5, 6]);
assert.throws(() => vehicle.setColorRGB(9, 8, 7, 0, 256, 0), /Color/);
assert.deepEqual(vehicle.getColorRGB(0), [1, 2, 3], 'Both RGB colors validate before changing either');
vehicle.setColor(10, 20);
assert.equal(vehicle.getColor(1), 20);
api.unwrap(vehicle).setPaint = (primaryPaintType, primaryColor, secondaryPaintType, secondaryColor) => {
    Object.assign(api.unwrap(vehicle), { primaryPaintType, primaryColor, secondaryPaintType, secondaryColor });
};
vehicle.setPaint(0, 3, 4, 2);
assert.deepEqual([vehicle.getPaint(0), vehicle.getColor(0), vehicle.getPaint(1), vehicle.getColor(1)], [0, 3, 4, 2]);
assert.throws(() => vehicle.setPaint(2, 9, 7, 4), /paint/);
assert.throws(() => vehicle.setPaint(2, 9, 1, 256), /index/);
assert.equal(vehicle.getPaint(0), 0);
assert.throws(() => vehicle.getPaint(2), /slot/);
vehicle.neonEnabled = true;
assert.deepEqual(api.unwrap(vehicle).neon, { left: true, right: true, front: true, back: true });
vehicle.setNeonColor(7, 8, 9);
assert.deepEqual(vehicle.getNeonColor(), [7, 8, 9]);
vehicle.pearlescentColor = 42;
assert.equal(api.unwrap(vehicle).pearlColor, 42);
vehicle.trimColor = 24;
assert.equal(api.unwrap(vehicle).interiorColor, 24);
vehicle.movable = false;
assert.equal(api.unwrap(vehicle).frozen, true);
vehicle.wheelType = 3;
assert.equal(api.unwrap(vehicle).frontWheels, 4, 'Changing wheel type preserves the selected front wheel');
player.data.score = 7;
assert.equal(hostPlayer.getSyncedMeta('score'), 7);
assert.equal(player.getVariable('score'), 7);
assert.deepEqual(Object.keys(player.data), ['score']);
delete player.data.score;
assert.equal(player.hasVariable('score'), false);
const nested = api.toHost({ player, vector: new Vector3(1, 2, 3), values: [vehicle, null] });
assert.equal(nested.player, hostPlayer);
assert.equal(api.fromHost(nested).values[0], vehicle);
assert.equal(Object.getPrototypeOf(nested), null);
assert.equal(api.toHost(hostPlayer), hostPlayer);
const cyclic = {}; cyclic.self = cyclic;
assert.throws(() => api.toHost(cyclic), /Cyclic/);
assert.throws(() => api.toHost({ value: undefined }), /Unsupported/);
const date = new Date('2026-01-02T03:04:05.000Z');
assert.equal(api.toHost(date), date.toISOString());
class JsonModel {
    constructor(values) { this.dataValues = values; this.ormMetadata = this; }
    toJSON() { return this.dataValues; }
}
class AssociatedModel extends JsonModel {}
const association = new AssociatedModel({ value: 42 });
const model = new JsonModel({ id: 7, association, date });
const serialized = api.toHost({ model, repeated: model });
assert.deepEqual(JSON.parse(JSON.stringify(serialized.model)), { id: 7, association: { value: 42 }, date: date.toISOString() });
assert.deepEqual(serialized.repeated, serialized.model, 'Repeated instances are not mistaken for cycles');
serialized.model.association.value = 99;
assert.equal(association.dataValues.value, 42);
assert.equal(model.dataValues.association, association);
assert.equal(model.ormMetadata, model);
assert.throws(() => api.toHost(new (class {})()), /plain objects/);
assert.throws(() => api.toHost(new (class { toJSON() { return this; } })()), /Cyclic/);
assert.throws(() => api.toHost(new (class { toJSON() { return { self: this }; } })()), /Cyclic/);
class JsonChain { toJSON() { return new JsonChain(); } }
assert.throws(() => api.toHost(new JsonChain()), /limits/);
assert.throws(() => api.toHost(new JsonModel(Array(4096).fill(0))), /limits/);
assert.throws(() => api.toHost(new JsonModel({ value: undefined })), /Unsupported/);
assert.throws(() => api.toHost(new JsonModel({ get value() { throw Error('must not execute'); } })), /Accessors/);
let jsonGetterCalls = 0;
assert.throws(() => api.toHost(new (class { get toJSON() { jsonGetterCalls++; return () => ({}); } })()), /plain objects/);
assert.equal(jsonGetterCalls, 0);
const jsonError = new Error('JSON export failed');
assert.throws(() => api.toHost(new (class { toJSON() { throw jsonError; } })()), error => error === jsonError);
assert.throws(() => api.toHost({ toJSON() { return {}; } }), /Unsupported/, 'Plain objects retain strict data-only validation');
const strictClient = createEntities({}, 'client');
for (const value of [date, model]) {
    assert.throws(() => api.fromHost(value), /plain objects/);
    assert.throws(() => strictClient.toHost(value), /plain objects/);
    assert.throws(() => strictClient.fromHost(value), /plain objects/);
}
hostPlayer.toJSON = () => { throw Error('entity conversion takes precedence'); };
assert.equal(api.toHost(hostPlayer), hostPlayer);
delete hostPlayer.toJSON;
assert.throws(() => api.toHost(new Array(2)), /Sparse/);
assert.throws(() => api.toHost({ get value() { throw Error('must not execute'); } }), /Accessors/);
assert.throws(() => api.toHost({ value: NaN }), /Unsupported/);
assert.throws(() => api.toHost([Symbol('no')]), /Unsupported/);
assert.throws(() => api.toHost(Array(4096).fill(0)), /limits/);
const hostile = JSON.parse('{"__proto__":{"polluted":true},"entityType":"player","id":1}');
assert.equal(api.fromHost(hostile).entityType, 'player');
assert.equal(api.fromHost(hostile).__proto__.polluted, true);
assert.equal({}.polluted, undefined);
const marker = api.pools.markers.new(1, new Vector3(), 2, { rotation: new Vector3(0, 0, 90) });
assert.deepEqual(api.unwrap(marker).scale, { x: 2, y: 2, z: 2 });
assert.equal(api.unwrap(marker).rot.z, 90);
const checkpointPosition = new Vector3(10, 20, 30);
const checkpointTarget = new Vector3(40, 50, 60);
const checkpoint = api.pools.checkpoints.new(1, checkpointPosition, 2, { direction: checkpointTarget, visible: false });
assert.deepEqual(checkpoint.destination, checkpointTarget);
assert.deepEqual(api.unwrap(checkpoint).nextPos, { x: 40, y: 50, z: 60 });
assert.equal(checkpoint.visible, false);
checkpoint.destination = new Vector3(70, 80, 90);
assert.deepEqual(api.unwrap(checkpoint).nextPos, { x: 70, y: 80, z: 90 });
const defaultCheckpoint = api.pools.checkpoints.new(1, checkpointPosition, 2);
assert.deepEqual(defaultCheckpoint.destination, checkpointPosition);
assert.throws(() => { checkpoint.destination = { x: NaN, y: 0, z: 0 }; }, /finite/);
assert.deepEqual(checkpoint.destination.toArray(), [70, 80, 90]);
const checkpointCount = Checkpoint.all.length;
assert.throws(() => api.pools.checkpoints.new(1, checkpointPosition, 2, { direction: { x: Infinity, y: 0, z: 0 } }), /finite/);
assert.equal(Checkpoint.all.length, checkpointCount, 'Invalid coordinates must fail before creating an entity');
assert.throws(() => api.pools.checkpoints.new(1, checkpointPosition, 2, { direction: new Vector3(20000, 0, 0) }), /world bounds/);
assert.equal(Checkpoint.all.at(-1).valid, false, 'Rejected host destination must clean up the new checkpoint');
assert.throws(() => api.pools.objects.new(1, new Vector3(), { unknown: true }), /not supported/);
const pickup = api.pools.pickups.new(0x1234, new Vector3(1, 2, 3), { value: 30, dimension: 0xffffffff });
assert.equal(pickup.model, 0x1234);
assert.equal(pickup.pickupHash, 0x1234);
assert.throws(() => { pickup.model = 123; }, /not supported/);
assert.equal(pickup.value, 30);
assert.equal(api.unwrap(pickup).dimension, -2147483648);
pickup.value = 40;
assert.equal(api.unwrap(pickup).amount, 40);
assert.equal(pickup.alpha, 255);
const transparentPickup = api.pools.pickups.new(1, new Vector3(), { alpha: 100 });
assert.equal(transparentPickup.alpha, 100);
transparentPickup.alpha = 0;
assert.equal(api.unwrap(transparentPickup).alpha, 0);
assert.throws(() => { transparentPickup.alpha = 1.5; }, /alpha/);
assert.throws(() => api.pools.pickups.new(1, new Vector3(), { alpha: 256 }), /alpha/);
const serverPed = api.pools.peds.new(42, [1, 2, 3], { dynamic: false, frozen: true });
const vulnerablePed = api.pools.peds.new(42, [1, 2, 3], { dynamic: true, invincible: false });
assert.equal(api.unwrap(vulnerablePed).isStaticEntity, false);
assert.equal(api.unwrap(vulnerablePed).invincible, false);
const protectedPed = api.pools.peds.new(42, [1, 2, 3], { invincible: true, dimension: 21 });
assert.equal(api.unwrap(protectedPed).invincible, true);
assert.equal(api.unwrap(protectedPed).dimension, 21);
protectedPed.invincible = false;
assert.equal(api.unwrap(protectedPed).invincible, false);
assert.throws(() => { protectedPed.invincible = 1; }, /boolean/);
assert.equal(api.unwrap(api.pools.peds.new(42, [1, 2, 3], { invincible: false })).isStaticEntity, false);
const pedCount = Ped.all.length;
assert.throws(() => api.pools.peds.new(42, [1, 2, 3], { dynamic: false, invincible: false }), /requires dynamic: true/);
assert.throws(() => api.pools.peds.new(42, [1, 2, 3], { invincible: 0 }), /boolean/);
assert.equal(Ped.all.length, pedCount, 'Unsupported invincibility must fail before creating a ped');
assert.equal(serverPed.invincible, true);
assert.throws(() => { serverPed.invincible = false; }, /dynamic: true/);
serverPed.invincible = true;
assert.equal(api.unwrap(serverPed).invincible, true);
serverPed.customFlag = true;
assert.equal(serverPed.customFlag, true, 'Gamemode custom fields remain supported');
assert.equal(api.unwrap(serverPed).isStaticEntity, true);
assert.equal(api.unwrap(serverPed).frozen, true);
serverPed.controller = player;
assert.equal(api.unwrap(serverPed).netOwner, hostPlayer);
assert.equal(api.unwrap(serverPed).disableMigration, true);
assert.equal(serverPed.controller, player);
serverPed.controller = null;
assert.equal(serverPed.controller, null);
serverPed.controller = player;
serverPed.controller = undefined;
assert.equal(serverPed.controller, null);
assert.equal(api.unwrap(serverPed).disableMigration, true);
const blip = api.pools.blips.new(1, [1, 2, 3], { shortRange: 10 });
const hostBlip = api.unwrap(blip);
assert.equal(hostBlip.shortRange, true);
for (const [value, expected] of [[0, false], [10, true], [true, true], [false, false]]) {
    blip.shortRange = value;
    assert.equal(blip.shortRange, expected);
    assert.equal(hostBlip.shortRange, expected);
}
const shortRangeWrites = hostBlip.shortRangeWrites;
for (const value of ['10', null, undefined, NaN, Infinity, {}, []]) {
    assert.throws(() => { blip.shortRange = value; }, /boolean/);
    assert.equal(hostBlip.shortRange, false);
}
assert.equal(hostBlip.shortRangeWrites, shortRangeWrites, 'Invalid flags must be rejected before calling the host setter');
const labelOptions = { font: 'Arial', los: false, color: [1, 2, 3, 4], dimension: 4, drawDistance: 50 };
const label = api.pools.labels.new('MiNT', [1, 2, 3], labelOptions);
assert.equal(label.text, 'MiNT');
assert.equal(label.font, 'Arial');
assert.equal(label.drawDistance, 50);
assert.equal(api.unwrap(label).faceCamera, true);
assert.equal(api.unwrap(label).align, 2);
label.color = [4, 3, 2, 1];
assert.deepEqual(api.unwrap(label).color, { r: 4, g: 3, b: 2, a: 1 });
const fallbackLabel = api.pools.labels.new('Автобусная остановка', [1, 2, 3], { font: 0, los: false, drawDistance: 15 });
assert.equal(fallbackLabel.font, 'Inter');
assert.equal(api.unwrap(fallbackLabel).font, 'Inter');
assert.equal(fallbackLabel.text, 'Автобусная остановка');
assert.equal(fallbackLabel.drawDistance, 15);
fallbackLabel.font = 4;
assert.equal(api.unwrap(fallbackLabel).font, 'Inter');
fallbackLabel.font = 'CustomFamily';
assert.equal(api.unwrap(fallbackLabel).font, 'CustomFamily');
const defaultLabel = api.pools.labels.new('Без параметров', [0, 0, 0]);
assert.equal(defaultLabel.font, 'Inter');
assert.equal(defaultLabel.los, false);
assert.equal(defaultLabel.drawDistance, 100);
assert.deepEqual(defaultLabel.color, [255, 255, 255, 255]);
assert.equal(api.pools.labels.new('Named font', [0, 0, 0], { font: 'Arial' }).font, 'Arial');
const labelsBeforeInvalid = TextLabel.all.length;
for (const font of [-1, 1.5, NaN, Infinity, 0x100000000, null, false, '']) {
    assert.throws(() => api.pools.labels.new('Invalid font', [0, 0, 0], { font }), /font/);
    assert.throws(() => { fallbackLabel.font = font; }, /font/);
    assert.equal(fallbackLabel.font, 'CustomFamily');
}
assert.throws(() => api.pools.labels.new('Invalid LOS', [0, 0, 0], { font: 0, los: 1 }), /boolean/);
assert.equal(TextLabel.all.length, labelsBeforeInvalid, 'Invalid label options fail before allocating a host entity');
label.los = true;
assert.equal(label.los, true);
assert.equal(api.unwrap(label).getSyncedMeta('mint:ragemp:labelLos'), true);
label.los = false;
assert.equal(label.los, false);
assert.throws(() => { label.drawDistance = 90; }, /not supported/);
assert.equal(player.synced, undefined, 'Host implementation details must not leak as RAGE properties');

Player.local = hostPlayer;
const nativeCalls = [];
let rejectedNative;
let nextBlipHandle = 3000;
const client = createEntities({ ...mint, Checkpoint: ClientCheckpoint, TextLabel: ClientTextLabel }, 'client', {
    native(name, ...args) {
        nativeCalls.push([name, ...args]);
        if (name === rejectedNative) throw new Error('Native color failed');
        if (name === 'addBlipForEntity') return nextBlipHandle++;
        if (name === 'getEntityAlpha') return 153;
        if (name === 'getEntityHeading') return 123.5;
        if (name === 'getEntityHealth') return 175;
        if (name === 'getVehicleNumberPlateText') return 'SFive';
        if (name === 'isEntityDead') return [Player, Vehicle, Ped, ObjectEntity]
            .flatMap(Type => Type.all).find(host => host.scriptID === args[0])?.nativeDead ?? false;
        if (name === 'getPedArmour') return 42;
        if (name === 'getEntityCoords' || name === 'getEntityRotation' || name === 'getOffsetFromEntityInWorldCoords'
            || name === 'getWorldPositionOfEntityBone') {
            return { x: 1, y: 2, z: 3 };
        }
        if (name === 'getAmmoInClip') return [true, 17];
        if (name === 'getAmmoInPedWeapon') return 42;
        if (name === 'getVehicleLightsState') return [true, true, false];
        if (name === 'getVehicleColours') return [undefined, 7, 8];
        if (name === 'getVehicleExtraColours') return [undefined, 9, 10];
        if (name === 'getVehicleCustomPrimaryColour' || name === 'getVehicleNeonColour') return [undefined, 10, 20, 30];
    },
});
const local = client.pools.players.local;
const nameHost = new Player();
const nameSnapshots = new WeakMap();
const nameApi = createEntities(mint, 'server', { getSnapshot: host => nameSnapshots.get(host) });
const named = nameApi.wrap(nameHost);
const clientNamed = client.wrap(nameHost);
nameHost.spatialVolume = nameHost.nonSpatialVolume = 1;
nameHost.isTalking = true;
assert.equal(clientNamed.isVoiceActive, true);
clientNamed.voiceVolume = 0.35;
assert.deepEqual([nameHost.spatialVolume, nameHost.nonSpatialVolume, clientNamed.voiceVolume], [0.35, 0.35, 0.35]);
clientNamed.voiceVolume = 5;
assert.deepEqual([nameHost.spatialVolume, nameHost.nonSpatialVolume], [1, 1]);
assert.throws(() => { clientNamed.voice3d = true; }, /spatial channel/);
for (const invalid of [-1, '1', NaN, Infinity]) assert.throws(() => { clientNamed.voiceVolume = invalid; }, /voice volume/);
Object.defineProperty(nameHost, 'nonSpatialVolume', { configurable: true, set() { throw new Error('lost route'); } });
assert.throws(() => { clientNamed.voiceVolume = 0; }, /lost route/);
assert.equal(nameHost.spatialVolume, 1);
delete nameHost.nonSpatialVolume;
assert.equal(named.name, 'MiNT');
assert.equal(clientNamed.name, 'MiNT');
named.name = 'Иван Сталкер';
assert.equal(named.name, 'Иван Сталкер');
assert.equal(clientNamed.name, 'Иван Сталкер');
assert.equal(nameHost.name, 'MiNT', 'The native authenticated name is never overwritten');
assert.throws(() => { clientNamed.name = 'client override'; }, /not supported/);
for (const invalid of [null, undefined, 42, {}, '', ' leading', 'trailing ', 'bad\nname', 'bad\0name',
    '\u007f', '\ud800', '\udfff', 'x'.repeat(129), 'я'.repeat(65), '😀'.repeat(33)]) {
    assert.throws(() => { named.name = invalid; }, /Player name/);
    assert.equal(named.name, 'Иван Сталкер');
}
named.name = 'я'.repeat(64);
assert.equal(clientNamed.name, 'я'.repeat(64), 'Name bounds count UTF-8 bytes');
named.name = '😀'.repeat(32);
assert.equal(clientNamed.name, '😀'.repeat(32), 'Valid surrogate pairs are accepted');
nameHost.deleteSyncedMeta('mint:ragemp:playerName');
assert.equal(named.name, 'MiNT');
assert.equal(clientNamed.name, 'MiNT');
named.name = 'Final alias';
const savedNameSetter = nameHost.setSyncedMeta;
nameHost.setSyncedMeta = () => { throw new Error('metadata rejected'); };
assert.throws(() => { named.name = 'Failed alias'; }, /metadata rejected/);
nameHost.setSyncedMeta = savedNameSetter;
nameSnapshots.set(nameHost, { name: 'Native disconnect name' });
nameHost.synced.clear();
nameHost.valid = false;
assert.equal(named.name, 'Final alias', 'Successful server writes survive metadata teardown');
assert.throws(() => { named.name = 'Too late'; }, /disconnected/);
nameApi.dispose();
assert.equal(named.name, 'Native disconnect name', 'Disposal clears the alias cache');
const ipHost = new Player();
let ipReads = 0;
Object.defineProperty(ipHost, 'ip', { get() {
    if (!this.valid) throw new Error('Disconnected native IP is unavailable');
    ipReads++;
    return '127.0.0.2';
} });
const privateSnapshots = new WeakMap();
const ipApi = createEntities(mint, 'server', { getSnapshot: host => privateSnapshots.get(host) });
const ipPlayer = ipApi.wrap(ipHost);
assert.equal(ipPlayer.ip, '127.0.0.2');
ipHost.valid = false;
privateSnapshots.set(ipHost, Object.freeze({ name: 'Disconnected without IP' }));
assert.equal(ipPlayer.ip, '127.0.0.2');
assert.equal(ipReads, 1, 'Connection IP is captured once while the native player is valid');
assert.throws(() => { ipPlayer.ip = '127.0.0.3'; }, /not supported/);
const staleIPHost = new Player();
staleIPHost.valid = false;
Object.defineProperty(staleIPHost, 'ip', { get() { throw new Error('Do not read stale native IP'); } });
const staleIPPlayer = ipApi.wrap(staleIPHost);
assert.equal(staleIPPlayer.ip, undefined, 'Missing identity is not fabricated or read from an invalid host');
privateSnapshots.set(staleIPHost, Object.freeze({ ip: '127.0.0.4' }));
assert.equal(staleIPPlayer.ip, '127.0.0.4', 'A real private disconnect snapshot remains a valid fallback');
ipApi.dispose();
assert.equal(local, client.pools.players.atRemoteId(hostPlayer.remoteID));
assert.equal(local, client.pools.players.atHandle(hostPlayer.scriptID));
assert.equal(local.handle, hostPlayer.scriptID);
assert.equal(local.getAlpha(), 153);
local.setAlpha(0);
assert.deepEqual(nativeCalls.at(-1), ['setEntityAlpha', hostPlayer.scriptID, 0, false]);
local.setAlpha(153, true);
assert.deepEqual(nativeCalls.at(-1), ['setEntityAlpha', hostPlayer.scriptID, 153, true]);
local.resetAlpha();
assert.deepEqual(nativeCalls.at(-1), ['resetEntityAlpha', hostPlayer.scriptID]);
assert.equal(local.getHeading(), 123.5);
local.setHeading(270);
assert.deepEqual(nativeCalls.at(-1), ['setEntityHeading', hostPlayer.scriptID, 270]);
assert.equal(local.getHealth(), 175, 'Native getHealth keeps GTA health units');
assert.equal(local.getArmour(), 42);
local.setArmour(50);
assert.deepEqual(nativeCalls.at(-1), ['setPedArmour', hostPlayer.scriptID, 50]);
const savedPlayerHandle = hostPlayer.scriptID;
const previousWeapon = hostPlayer.currentWeapon;
let dead = false, deadReads = 0, weaponReads = 0;
Object.defineProperty(hostPlayer, 'isDead', { configurable: true, get() { deadReads++; return dead; } });
Object.defineProperty(hostPlayer, 'currentWeapon', { configurable: true, get() {
    weaponReads++;
    if (!hostPlayer.scriptID || dead) throw new Error('LocalPlayer.currentWeapon is unavailable');
    return 0xA2719263;
} });
assert.equal(local.weapon, 0xA2719263);
assert.equal(deadReads, 0, 'Healthy reads do not request a second player snapshot');
dead = true;
assert.equal(local.weapon, 0);
assert.equal(local.weapon, 0);
assert.equal(weaponReads, 2, 'Repeated reads while dead must not repeatedly throw');
dead = false;
assert.equal(local.weapon, 0xA2719263);
assert.equal(weaponReads, 3);
Object.defineProperty(hostPlayer, 'currentWeapon', { configurable: true, get() { throw new Error('unrelated'); } });
assert.throws(() => local.weapon, /unrelated/);
Object.defineProperty(hostPlayer, 'isDead', { configurable: true, writable: true, value: false });
assert.throws(() => { local.weapon = 42; }, /not supported/);
hostPlayer.isStreamedIn = true;
assert.ok(client.pools.players.streamed.includes(local));
hostPlayer.isStreamedIn = false;
hostPlayer.scriptID = 0;
assert.equal(local.weapon, 0);
Object.defineProperty(hostPlayer, 'currentWeapon', { configurable: true, writable: true, value: previousWeapon });
assert.equal(client.pools.players.local, local, 'Despawn preserves the local player wrapper');
assert.ok(client.pools.players.toArray().includes(local), 'Despawn does not remove the player from the pool');
assert.ok(!client.pools.players.streamed.includes(local));
const visitedDuringDespawn = [];
client.pools.players.forEachInStreamRange(entity => visitedDuringDespawn.push(entity));
assert.ok(!visitedDuringDespawn.includes(local), 'Stream iteration must not read native state of a despawned local player');
const beforeUnstreamedNative = nativeCalls.length;
assert.throws(() => local.getHealth(), /streamed in/);
assert.throws(() => local.setAlpha(0), /streamed in/);
assert.throws(() => local.getWeaponAmmo(123), /streamed in/);
assert.equal(nativeCalls.length, beforeUnstreamedNative);
hostPlayer.scriptID = savedPlayerHandle;
hostPlayer.isStreamedIn = true;
const visitedAfterSpawn = [];
client.pools.players.forEachInStreamRange(entity => visitedAfterSpawn.push(entity));
assert.ok(visitedAfterSpawn.includes(local), 'The same wrapper returns to stream iteration after spawning');
assert.throws(() => { local.health = 100; }, /not supported/);
assert.throws(() => local.setVariable('admin', true), /server entity/);
assert.throws(() => client.wrap(api.unwrap(vehicle)).destroy(), /not supported/);
const localCar = client.pools.vehicles.new(9, new Vector3(7, 8, 9));
assert.equal(localCar.type, 'vehicle');
assert.equal(localCar.getHeading(), 123.5);
assert.deepEqual(nativeCalls.at(-1), ['getEntityHeading', client.unwrap(localCar).scriptID]);
assert.equal(localCar.setArmour, undefined, 'Armour natives belong only to players and peds');
const bonePosition = localCar.getWorldPositionOfBone(5);
assert.ok(bonePosition instanceof Vector3);
assert.deepEqual(bonePosition, new Vector3(1, 2, 3));
assert.deepEqual(nativeCalls.at(-1), ['getWorldPositionOfEntityBone', client.unwrap(localCar).scriptID, 5]);
const boneHost = client.unwrap(localCar), boneHandle = boneHost.scriptID;
boneHost.scriptID = 0;
const beforeUnavailableBone = nativeCalls.length;
assert.throws(() => localCar.getWorldPositionOfBone(5), /streamed in/);
boneHost.scriptID = boneHandle;
boneHost.valid = false;
assert.throws(() => localCar.getWorldPositionOfBone(5), /streamed in/);
assert.equal(nativeCalls.length, beforeUnavailableBone);
boneHost.valid = true;
const nativeStart = nativeCalls.length;
local.setHealth(150);
assert.deepEqual(nativeCalls.at(-1), ['setEntityHealth', hostPlayer.scriptID, 150, 0, 0]);
local.setInvincible(false);
assert.deepEqual(nativeCalls.at(-1), ['setEntityInvincible', hostPlayer.scriptID, false, false]);
local.setProofs(true, false, false, false, false, false, false, false);
local.setCapsule(0.00001);
local.isFalling();
local.isJumping();
local.isSwimming();
local.isShooting();
local.setConfigFlag(36, false);
local.setEyeColor(2);
local.clearTasksImmediately();
local.clearFacialIdleAnimOverride();
assert.deepEqual(nativeCalls.at(-1), ['clearFacialIdleAnimOverride', hostPlayer.scriptID]);
local.taskMoveNetwork('task_mp_pointing', 0.5, false, 'anim@mp_point', 24);
// RAGE's persistFollowing is a boolean; MiNT's native uses integer flags.
local.taskFollowNavMeshToCoord(1, 2, 3, 1, -1, 1, true, 0);
assert.deepEqual(nativeCalls.at(-1), ['taskFollowNavMeshToCoord', hostPlayer.scriptID, 1, 2, 3, 1, -1, 1, 1, 0]);
local.taskFollowNavMeshToCoord(1, 2, 3, 1, -1, 1, false, 0);
assert.equal(nativeCalls.at(-1)[8], 0);
local.taskFollowNavMeshToCoord(1, 2, 3, 1, -1, 1, 4, 0);
assert.equal(nativeCalls.at(-1)[8], 4, 'existing numeric navigation flags pass through');
assert.deepEqual(local.getCoords(), new Vector3(1, 2, 3));
assert.deepEqual(nativeCalls.at(-1), ['getEntityCoords', hostPlayer.scriptID, true]);
assert.deepEqual(local.getRotation(), new Vector3(1, 2, 3));
assert.deepEqual(nativeCalls.at(-1), ['getEntityRotation', hostPlayer.scriptID, 2]);
assert.deepEqual(local.getOffsetFromInWorldCoords(0, 1, 0), new Vector3(1, 2, 3));
local.setRotation(1, 2, 3);
assert.deepEqual(nativeCalls.at(-1), ['setEntityRotation', hostPlayer.scriptID, 1, 2, 3, 2, true]);
local.setCoordsNoOffset(1, 2, 3);
assert.deepEqual(nativeCalls.at(-1), ['setEntityCoordsNoOffset', hostPlayer.scriptID, 1, 2, 3, true, true, true]);
assert.equal(local.getAmmoInClip(123), 17);
assert.equal(local.getWeaponAmmo(123), 42);
assert.deepEqual(nativeCalls.at(-1), ['getAmmoInPedWeapon', hostPlayer.scriptID, 123]);
localCar.getPedInSeat(-1);
assert.deepEqual(nativeCalls.at(-1), ['getPedInVehicleSeat', client.unwrap(localCar).scriptID, -1, false]);
assert.deepEqual(localCar.getLightsState(1, 1), { lightsOn: true, highbeamsOn: false });
localCar.setDoorBreakable(0, false);
localCar.setSirenSound(true);
localCar.setEnginePowerMultiplier(10);
localCar.setMod(0, 1);
assert.deepEqual(nativeCalls.at(-1), ['setVehicleMod', client.unwrap(localCar).scriptID, 0, 1, false]);
localCar.setMod(23, 2, true);
assert.deepEqual(nativeCalls.at(-1), ['setVehicleMod', client.unwrap(localCar).scriptID, 23, 2, true]);
const clientBot = client.pools.peds.new(1, [0, 0, 0], 0);
assert.equal(clientBot.getWeaponAmmo(456), 42);
assert.deepEqual(nativeCalls.at(-1), ['getAmmoInPedWeapon', client.unwrap(clientBot).scriptID, 456]);
clientBot.setCombatAbility(100);
clientBot.setCombatAttributes(17, true);
clientBot.setRagdollOnCollision(false);
clientBot.taskCombatPed(local, 0, 16);
assert.deepEqual(nativeCalls.at(-1), ['taskCombatPed', client.unwrap(clientBot).scriptID, hostPlayer, 0, 16]);
clientBot.giveWeapon(123, 99, true);
assert.deepEqual(nativeCalls.at(-1), ['giveWeaponToPed', client.unwrap(clientBot).scriptID, 123, 99, false, true]);
clientBot.playAmbientSpeech('GENERIC_HI', 'SPEECH_PARAMS_FORCE');
clientBot.clearFacialIdleAnimOverride();
assert.deepEqual(nativeCalls.at(-1), ['clearFacialIdleAnimOverride', client.unwrap(clientBot).scriptID]);
for (const actor of [local, clientBot]) {
    actor.setRagdollFlag(2);
    actor.setResetRagdollFlag(2);
    actor.setAccuracy(0);
    actor.setUsingActionMode(false, -1, 'DEFAULT_ACTION');
    assert.deepEqual(nativeCalls.slice(-4), [
        ['setRagdollBlockingFlags', actor.handle, 2], ['clearRagdollBlockingFlags', actor.handle, 2],
        ['setPedAccuracy', actor.handle, 0], ['setPedUsingActionMode', actor.handle, false, -1, 'DEFAULT_ACTION'],
    ]);
    actor.setUsingActionMode(true, 1000, 0);
    assert.deepEqual(nativeCalls.at(-1), ['setPedUsingActionMode', actor.handle, true, 1000, null]);
    for (const clipset of [undefined, 0, 1, 'entry']) {
        actor.taskEnterVehicle(-1, 0, -1, 3, 3, clipset);
        assert.deepEqual(nativeCalls.at(-1), ['taskEnterVehicle', actor.handle, -1, 0, -1, 3, 3,
            clipset === 'entry' ? clipset : null]);
    }
    assert.throws(() => actor.taskEnterVehicle(-1, 0, -1, 3, 3, 2), /clipset name/);
    const path = [1, 2, 3, 4, 5, 6, 3, false, 0, 0, false, 0];
    for (const flag of [false, true, 8]) {
        actor.taskGoToCoordAndAimAtHatedEntitiesNearCoord(...path, flag, -1);
        assert.deepEqual(nativeCalls.at(-1), ['taskGoToCoordAndAimAtHatedEntitiesNearCoord',
            actor.handle, ...path, Number(flag), 0xffffffff]);
    }
}
assert.equal(local.isTypingInTextChat, false);
assert.equal(player.isTypingInTextChat, undefined);
assert.equal(player.setRagdollFlag, undefined);
assert.equal(localCar.setAccuracy, undefined);
const streamedObject = client.wrap(new ObjectEntity(9, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 255));
for (const entity of [localCar, streamedObject, clientBot]) {
    const host = client.unwrap(entity);
    assert.equal(entity.isDead(), false, 'isDead belongs to every GTA entity, including objects and vehicles');
    assert.deepEqual(nativeCalls.at(-1), ['isEntityDead', host.scriptID, false]);
    host.nativeDead = true;
    assert.equal(entity.isDead(), true);
    delete host.nativeDead;
    const handle = host.scriptID;
    host.scriptID = 0;
    const callsBeforeUnavailable = nativeCalls.length;
    assert.throws(() => entity.isDead(), /streamed in/);
    assert.equal(nativeCalls.length, callsBeforeUnavailable);
    host.scriptID = handle;
}
const catalogByName = new Map(Object.values(nativeMap).map(entry => [entry[0], entry[2]]));
for (const [name, ...args] of nativeCalls.slice(nativeStart)) {
    const signature = catalogByName.get(name);
    assert.ok(signature, `${name} must exist in the MiNT native catalog`);
    assert.ok(args.length <= signature.length && signature.slice(args.length).every(kind => kind.endsWith('*')),
        `${name} must match MiNT's input and optional output arguments`);
}
assert.equal(player.setInvincible, undefined, 'Client native methods do not leak into server wrappers');
const paletteCar = client.pools.vehicles.new(9, [0, 0, 0], { color: [3, 4] });
assert.deepEqual(nativeCalls.at(-1), ['setVehicleColours', client.unwrap(paletteCar).scriptID, 3, 4]);
const rgbCar = client.pools.vehicles.new(9, [0, 0, 0], { color: [[1, 2, 3], [4, 5, 6]] });
assert.deepEqual(nativeCalls.slice(-2), [
    ['setVehicleCustomPrimaryColour', client.unwrap(rgbCar).scriptID, 1, 2, 3],
    ['setVehicleCustomSecondaryColour', client.unwrap(rgbCar).scriptID, 4, 5, 6],
]);
const showroomCar = client.pools.vehicles.new(9, [0, 0, 0], { numberPlate: 'SFive', locked: false, engine: true });
const showroomHost = client.unwrap(showroomCar);
assert.deepEqual(nativeCalls.slice(-3), [
    ['setVehicleNumberPlateText', showroomHost.scriptID, 'SFive'],
    ['setVehicleDoorsLocked', showroomHost.scriptID, 1],
    ['setVehicleEngineOn', showroomHost.scriptID, true, true, true],
]);
assert.equal(showroomCar.numberPlate, 'SFive', 'Local plate reads the real native visual value');
assert.equal(showroomHost.numberPlateText, '', 'Local visual setters never assign authoritative host fields');
assert.equal(showroomHost.engineOn, false);
assert.equal(showroomHost.lockState, 1);
showroomCar.locked = true;
assert.deepEqual(nativeCalls.at(-1), ['setVehicleDoorsLocked', showroomHost.scriptID, 2]);
showroomCar.engine = false;
assert.deepEqual(nativeCalls.at(-1), ['setVehicleEngineOn', showroomHost.scriptID, false, true, true]);
const remoteCar = client.wrap(api.unwrap(vehicle));
const beforeInvalidVisual = nativeCalls.length;
for (const [key, value] of [['numberPlate', 'SFive'], ['locked', true], ['engine', true]]) {
    assert.throws(() => { remoteCar[key] = value; }, /not supported/);
}
for (const invalid of [undefined, null, 123, '123456789', 'A\0B']) {
    assert.throws(() => { showroomCar.numberPlate = invalid; }, /number plate/);
}
for (const key of ['locked', 'engine']) assert.throws(() => { showroomCar[key] = 1; }, /boolean/);
assert.equal(nativeCalls.length, beforeInvalidVisual, 'Invalid and remote writes never invoke a native');
assert.deepEqual(entityEvents.names(), [], 'Immediate spawn leaves no lifecycle subscriptions');
rejectedNative = 'setVehicleColours';
assert.throws(() => client.pools.vehicles.new(9, [0, 0, 0], { color: [3, 4] }), /Native color failed/);
assert.equal(Vehicle.all.at(-1).valid, false, 'Failed immediate native cleans up the new vehicle');
assert.deepEqual(entityEvents.names(), []);
rejectedNative = undefined;
LocalVehicle.spawnImmediately = false;
const deferredColor = [[11, 22, 33], [44, 55, 66]];
const deferredCar = client.pools.vehicles.new(9, [0, 0, 0], {
    color: deferredColor, numberPlate: 'SFive', locked: true, engine: false,
});
const deferredHost = client.unwrap(deferredCar);
const beforeDeferred = nativeCalls.length;
deferredColor[0][0] = 99;
entityEvents.call('gameEntityCreate', client.unwrap(localCar));
entityEvents.call('gameEntityCreate', deferredHost);
assert.equal(nativeCalls.length, beforeDeferred, 'No native call before the matching vehicle has a handle');
deferredHost.scriptID = 7001;
entityEvents.call('gameEntityCreate', deferredHost);
assert.deepEqual(nativeCalls.slice(-5), [
    ['setVehicleNumberPlateText', deferredHost.scriptID, 'SFive'],
    ['setVehicleDoorsLocked', deferredHost.scriptID, 2],
    ['setVehicleEngineOn', deferredHost.scriptID, false, true, true],
    ['setVehicleCustomPrimaryColour', deferredHost.scriptID, 11, 22, 33],
    ['setVehicleCustomSecondaryColour', deferredHost.scriptID, 44, 55, 66],
]);
entityEvents.call('gameEntityCreate', deferredHost);
assert.equal(nativeCalls.length, beforeDeferred + 5, 'Initial visual options apply exactly once');
assert.deepEqual(entityEvents.names(), []);
const removedCar = client.pools.vehicles.new(9, [0, 0, 0], { color: [1, 2], numberPlate: 'REMOVE', engine: false });
const removedHost = client.unwrap(removedCar);
removedCar.destroy();
removedHost.scriptID = 7002;
entityEvents.call('gameEntityCreate', removedHost);
assert.equal(nativeCalls.length, beforeDeferred + 5, 'Destroyed pending cars never receive native calls');
const externallyRemoved = client.pools.vehicles.new(9, [0, 0, 0], { color: [1, 2] });
const externallyRemovedHost = client.unwrap(externallyRemoved);
externallyRemovedHost.valid = false;
entityEvents.call('baseObjectRemove', externallyRemovedHost);
assert.deepEqual(entityEvents.names(), [], 'Host removal releases pending color subscriptions');
const reentrantCar = client.pools.vehicles.new(9, [0, 0, 0], { color: [7, 8] });
const reentrantHost = client.unwrap(reentrantCar);
let publishDuringRead = true;
Object.defineProperty(reentrantHost, 'scriptID', { get() {
    if (publishDuringRead) {
        publishDuringRead = false;
        entityEvents.call('gameEntityCreate', reentrantHost);
    }
    return 7004;
} });
const beforeReentrant = nativeCalls.length;
entityEvents.call('gameEntityCreate', reentrantHost);
assert.equal(nativeCalls.length, beforeReentrant + 1, 'Synchronous spawn publication during handle access applies color once');
assert.deepEqual(nativeCalls.at(-1), ['setVehicleColours', reentrantHost.scriptID, 7, 8]);
assert.deepEqual(entityEvents.names(), []);
{
    const metro = client.pools.markers.new(2, new Vector3(1, 2, 3), 1, [52, 152, 219, 255]);
    assert.deepEqual(metro.color, [52, 152, 219, 255]);
    assert.deepEqual(client.pools.markers.new(2, new Vector3(), 1, [2, 3, 4]).color, [2, 3, 4, 255]);
    assert.throws(() => client.pools.markers.new(2, new Vector3(), 1, [2, 3, 999]), /RGB/);
}
{
    const ped = client.pools.peds.new(42, [1, 2, 3], 180, 77);
    const host = client.unwrap(ped);
    host.scriptID = 0;
    const start = nativeCalls.length;
    ped.setLodDist(80);
    ped.setLodDist(100);
    ped.setComponentVariation(2, 2, 0, 0);
    ped.setDefaultComponentVariation();
    ped.setComponentVariation(3, 2, 0, 0);
    ped.setComponentVariation(3, 1, 3, 0);
    ped.setPropIndex(1, 0, 0, false);
    ped.taskPlayAnim('dict', 'idle', 8, 1, -1, 1, 0, false, false, false);
    assert.throws(() => ped.setComponentVariation(12, 1, 0, 0), /Component slot/);
    assert.throws(() => ped.taskPlayAnim('dict', 'action', 8, 1, 200, 0, 0, false, false, false), /streamed in/);
    assert.throws(() => ped.getLodDist(), /streamed in/);
    assert.equal(ped.doesExist(), false);
    const remote = new Ped(42, {}, {});
    remote.scriptID = 0;
    assert.throws(() => client.wrap(remote).setLodDist(100), /streamed in/);
    entityEvents.call('gameEntityCreate', host);
    assert.equal(nativeCalls.length, start, 'No native receives an absent handle');
    host.scriptID = 7050;
    entityEvents.call('gameEntityCreate', host);
    entityEvents.call('gameEntityCreate', host);
    assert.deepEqual(nativeCalls.slice(start), [
        ['setEntityLodDist', 7050, 100],
        ['setPedDefaultComponentVariation', 7050],
        ['setPedComponentVariation', 7050, 3, 1, 3, 0],
        ['setPedPropIndex', 7050, 1, 0, 0, false],
        ['taskPlayAnim', 7050, 'dict', 'idle', 8, 1, -1, 1, 0, false, 0, false],
    ]);
    assert.deepEqual(entityEvents.names(), []);
    host.scriptID = 0;
    ped.taskPlayAnim('dict', 'idle', 8, 1, -1, 1, 0, false, false, false);
    ped.clearTasks();
    assert.deepEqual(entityEvents.names(), [], 'Canceling the last pending loop releases listeners');
    ped.setLodDist(101);
    host.scriptID = 7051;
    ped.setLodDist(102);
    entityEvents.call('gameEntityCreate', host);
    assert.deepEqual(nativeCalls.at(-1), ['setEntityLodDist', 7051, 102], 'Newer stream-in writes take precedence');
    host.scriptID = 0;
    ped.setLodDist(103);
    ped.destroy();
    assert.deepEqual(entityEvents.names(), []);
    assert.throws(() => ped.setLodDist(100), /streamed in/);
}
const pendingDisposePed = client.pools.peds.new(42, [1, 2, 3]);
const pendingDisposePedHost = client.unwrap(pendingDisposePed);
pendingDisposePedHost.scriptID = 0;
pendingDisposePed.setLodDist(100);
const pendingDisposeCar = client.pools.vehicles.new(9, [0, 0, 0], { color: [5, 6], numberPlate: 'DISPOSE', locked: true });
const pendingDisposeHost = client.unwrap(pendingDisposeCar);
LocalVehicle.spawnImmediately = true;
{
    const warnings = [];
    const localPickups = createEntities({ ...mint, logWarning: message => warnings.push(message) }, 'client');
    const before = Pickup.all.length;
    assert.equal(localPickups.pools.pickups.new(1, [0, 0, 0]), undefined);
    assert.equal(localPickups.pools.pickups.new(2, [0, 0, 0]), undefined);
    assert.equal(Pickup.all.length, before);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /server.*playerPickup/);
    localPickups.dispose();
}
localCar.setVariable('test', 1);
assert.equal(localCar.data.test, 1);
const localPed = client.pools.peds.new(42, [1, 2, 3], 90, 7);
assert.equal(localPed.frozen, false);
const previewPed = client.pools.peds.new(42, [1, 2, 3], { heading: 51, dimension: 7, frozen: true });
assert.equal(client.unwrap(previewPed).frozen, true);
previewPed.frozen = false;
assert.equal(client.unwrap(previewPed).frozen, false);
assert.throws(() => { previewPed.frozen = 1; }, /boolean/);
assert.throws(() => client.pools.peds.new(42, [1, 2, 3], { frozen: 1 }), /boolean/);
previewPed.destroy();
{
    let early;
    class PublishingPed extends LocalPed {
        constructor(...args) {
            super(...args);
            early = bridge.wrap(this);
            assert.throws(() => { early.frozen = true; }, /not supported/);
        }
    }
    const bridge = createEntities({ ...mint, LocalPed: PublishingPed }, 'client');
    const ped = bridge.pools.peds.new(42, [1, 2, 3], { frozen: true });
    assert.equal(ped, early);
    assert.equal(bridge.unwrap(ped).frozen, true);
    ped.frozen = false;
    assert.equal(bridge.unwrap(ped).frozen, false);
    bridge.dispose();
}
assert.equal(client.unwrap(localPed).useStreaming, true);
assert.equal(localPed.streamingDistance, 500);
const shortRangePed = client.pools.peds.new(42, [1, 2, 3], { heading: 45, dimension: 8, streamingDistance: 125 });
assert.equal(shortRangePed.streamingDistance, 125);
assert.equal(shortRangePed.dimension, 8);
assert.equal(shortRangePed.heading, 45);
assert.throws(() => { shortRangePed.streamingDistance = 250; }, /not supported/);
const pedsBeforeInvalidDistance = Ped.all.length;
for (const invalid of [-1, 100001, NaN, Infinity, '125', null]) {
    assert.throws(() => client.pools.peds.new(42, [1, 2, 3], { streamingDistance: invalid }), /streaming distance/);
}
assert.equal(Ped.all.length, pedsBeforeInvalidDistance, 'Invalid distances fail before host allocation');
assert.throws(() => client.pools.peds.new(42, [1, 2, 3], { invincible: false }), /not supported/);
const localBlip = client.pools.blips.new(1, [1, 2, 3], { shortRange: 10 });
{
    class RadiusBlip extends PointBlip {
        constructor(x, y, z, radius) {
            super(x, y, z);
            this.isRemote = false;
            this.radius = radius;
            this.display = 2;
            this.visible = true;
            const early = bridge.wrap(this);
            assert.throws(() => { early.drawDistance = 10; }, /not supported/);
        }
    }
    const bridge = createEntities({ ...mint, RadiusBlip }, 'client', { disableFrameLoops: true });
    const zone = bridge.pools.blips.new(5, [1, 2, 3], { radius: 50, drawDistance: 100, shortRange: false });
    assert.ok(bridge.unwrap(zone) instanceof RadiusBlip);
    assert.equal(zone.radius, 50);
    assert.equal(zone.drawDistance, 100);
    const area = bridge.unwrap(zone);
    const savedPosition = Player.local.pos;
    Player.local.pos = { x: -477, y: -307, z: 35 };
    zone.drawDistance = 100;
    assert.equal(area.visible, true);
    assert.equal(area.display, 3);
    zone.visible = false;
    assert.equal(area.visible, false);
    zone.visible = true;
    zone.setDisplay(4);
    assert.equal(area.display, 3);
    zone.setAsShortRange(true);
    assert.equal(area.visible, false);
    zone.setAsShortRange(false);
    assert.equal(area.visible, true);
    Player.local.pos = area.pos;
    zone.drawDistance = 50;
    assert.equal(area.display, 4);
    Player.local.pos = { x: -477, y: -307, z: 35 };
    zone.drawDistance = 50;
    zone.drawDistance = 0;
    assert.equal(area.display, 4);
    Player.local.pos = savedPosition;
    assert.throws(() => { zone.radius = 35; }, /not supported/);
    assert.throws(() => bridge.pools.blips.new(5, [1, 2, 3], { radius: -1 }), /radius/);
    assert.equal(bridge.unwrap(bridge.pools.blips.new(5, [1, 2, 3], { radius: 0 })).constructor, PointBlip);
    bridge.dispose();
}
assert.equal(client.unwrap(localBlip).shortRange, true);
localBlip.shortRange = 0;
assert.equal(client.unwrap(localBlip).shortRange, false);
for (const invalid of ['10', null, undefined, NaN, Infinity, {}, []]) {
    assert.throws(() => { localBlip.shortRange = invalid; }, /boolean/);
    assert.equal(client.unwrap(localBlip).shortRange, false);
}
assert.equal(localPed.heading, 90);
assert.equal(localPed.dimension, 7);
assert.equal(client.pools.peds.new(42, [1, 2, 3], undefined, 8).dimension, 8);
assert.throws(() => { localPed.controller = local; }, /not supported/);
localCar.attachTo(local, 0, 1, 2, 3, 4, 5, 6, false, true, false, false, 2, true);
assert.deepEqual(nativeCalls.at(-1), ['attachEntityToEntity', client.unwrap(localCar).scriptID, hostPlayer, 0, 1, 2, 3, 4, 5, 6, false, true, false, false, 2, true, false]);
localCar.detach();
assert.deepEqual(nativeCalls.at(-1), ['detachEntity', client.unwrap(localCar).scriptID, true, true]);
const oldHandle = hostPlayer.scriptID;
hostPlayer.scriptID = 0;
assert.throws(() => localCar.attachTo(local, 0, 0, 0, 0, 0, 0, 0, false, false, false, false, 2, false), /streamed in/);
assert.throws(() => local.detach(), /streamed in/);
hostPlayer.scriptID = oldHandle;
local.setHeadOverlay(5, 1, 0.5, 4, 6);
assert.deepEqual(nativeCalls.at(-2), ['setPedHeadOverlay', hostPlayer.scriptID, 5, 1, 0.5]);
assert.deepEqual(nativeCalls.at(-1), ['setPedHeadOverlayTint', hostPlayer.scriptID, 5, 2, 4, 6]);
{
    const handle = client.unwrap(localPed).scriptID;
    const parents = [21, 3, 0, 21, 3, 0];
    localPed.setHeadBlendData(...parents, undefined, null, 0, true);
    assert.deepEqual(nativeCalls.at(-1), ['setPedHeadBlendData', handle, ...parents, 0, 0, 0, true]);
    localPed.setHeadBlendData(...parents, 0.2, 0.8, 0.35, false);
    assert.deepEqual(nativeCalls.at(-1), ['setPedHeadBlendData', handle, ...parents, 0.2, 0.8, 0.35, false]);
    for (const [input, expected] of [[0, 0], [1, 1], [0.5, 0.5], [25, 0.25], [100, 1]]) {
        localPed.setHeadOverlay(2, 255, input, 1, 1);
        assert.deepEqual(nativeCalls.at(-2), ['setPedHeadOverlay', handle, 2, 255, expected]);
        assert.deepEqual(nativeCalls.at(-1), ['setPedHeadOverlayTint', handle, 2, 1, 1, 1]);
    }
    const count = nativeCalls.length;
    for (const invalid of [-1, 1.1, 101, '100', null, NaN]) {
        assert.throws(() => localPed.setHeadOverlay(2, 0, invalid), /Opacity/);
    }
    assert.equal(nativeCalls.length, count);
}
local.setComponentVariation(3, 4, 5, 0);
assert.deepEqual(nativeCalls.at(-1), ['setPedComponentVariation', hostPlayer.scriptID, 3, 4, 5, 0]);
localCar.setDoorOpen(2, false, true);
assert.deepEqual(nativeCalls.at(-1), ['setVehicleDoorOpen', client.unwrap(localCar).scriptID, 2, false, true]);
localCar.rollDownWindow(0);
assert.deepEqual(nativeCalls.at(-1), ['rollDownWindow', client.unwrap(localCar).scriptID, 0]);
assert.deepEqual(localCar.getColours(0, 0), { colorPrimary: 7, colorSecondary: 8 });
assert.deepEqual(localCar.getExtraColours(), { pearlescentColor: 9, wheelColor: 10 });
assert.deepEqual(localCar.getCustomPrimaryColour(), { r: 10, g: 20, b: 30 });
assert.deepEqual(localCar.getNeonLightsColour(), { r: 10, g: 20, b: 30 });
const localLabel = client.pools.labels.new('Local', [0, 0, 0], labelOptions);
assert.equal(client.pools.labels.new('Client numeric font', [0, 0, 0], { font: 4, los: false }).font, 'Inter');
assert.equal(client.pools.labels.new('Client default font', [0, 0, 0], { los: false }).font, 'Inter');
assert.equal(client.pools.labels.new('Client defaults', [0, 0, 0]).los, false);
const occludedLabel = client.pools.labels.new('Client LOS', [0, 0, 0], { los: true });
assert.equal(occludedLabel.los, true);
assert.equal(client.unwrap(occludedLabel).getMeta('mint:ragemp:labelLos'), true);
localLabel.font = 4;
assert.equal(client.unwrap(localLabel).font, 'Inter');
for (const invalid of [-1, 0.5, NaN, Infinity, 0x100000000, null, false, '']) {
    assert.throws(() => { localLabel.font = invalid; }, /font/);
    assert.equal(localLabel.font, 'Inter');
}
assert.equal(client.unwrap(localLabel).useStreaming, true);
assert.equal(localLabel.dimension, 4);
assert.equal(client.unwrap(localLabel).faceCamera, true);
const remoteLabelHost = new ClientTextLabel('Remote', 'Arial', 16, 1, { x: 0, y: 0, z: 0 }, {}, {}, 0, {}, true, 50);
const remoteLabel = client.wrap(remoteLabelHost);
assert.throws(() => { remoteLabel.text = 'unauthorized'; }, /not supported/);
const localCheckpoint = client.pools.checkpoints.new(1, checkpointPosition, 2, { direction: checkpointTarget });
assert.deepEqual(localCheckpoint.destination, checkpointTarget);
localCheckpoint.destination = new Vector3(80, 90, 100);
assert.deepEqual(client.unwrap(localCheckpoint).nextPos, { x: 80, y: 90, z: 100 });
assert.deepEqual(client.pools.checkpoints.new(1, checkpointPosition, 2).destination, checkpointPosition);
const remoteCheckpointHost = new ClientCheckpoint(1, checkpointPosition, checkpointTarget, 2, 2, {}, {}, 400);
const remoteCheckpoint = client.wrap(remoteCheckpointHost);
remoteCheckpoint.destination = new Vector3(90, 100, 110);
assert.deepEqual(remoteCheckpointHost.nextPos, { x: 90, y: 100, z: 110 }, 'Remote nextPos allows a local visual override');
assert.throws(() => { remoteCheckpoint.destination = { x: 0, y: undefined, z: 0 }; }, /finite/);
assert.throws(() => remoteCheckpoint.destroy(), /not supported/);
const beforeAbsentBlip = nativeCalls.length;
assert.equal(local.blip, 0);
local.destroyBlip();
assert.equal(nativeCalls.length, beforeAbsentBlip, 'Destroying an absent player blip is a no-op');
local.createBlip(1);
assert.equal(local.blip, 3000);
assert.deepEqual(nativeCalls.slice(-2), [['addBlipForEntity', hostPlayer.scriptID], ['setBlipSprite', 3000, 1]]);
const beforeInvalidBlip = nativeCalls.length;
assert.throws(() => local.createBlip('1'), /sprite/);
assert.equal(local.blip, 3000, 'Invalid options do not remove the existing blip');
assert.equal(nativeCalls.length, beforeInvalidBlip);
local.createBlip(2);
assert.deepEqual(nativeCalls.slice(-3), [['removeBlip', [3000]], ['addBlipForEntity', hostPlayer.scriptID], ['setBlipSprite', 3001, 2]]);
hostPlayer.scriptID = 0;
entityEvents.call('gameEntityDestroy', hostPlayer);
assert.equal(local.blip, 0, 'Stream-out releases the native blip even after the ped handle was removed');
assert.deepEqual(nativeCalls.at(-1), ['removeBlip', [3001]]);
assert.throws(() => local.createBlip(1), /streamed in/);
assert.throws(() => local.clearFacialIdleAnimOverride(), /streamed in/);
hostPlayer.scriptID = savedPlayerHandle;
rejectedNative = 'setBlipSprite';
assert.throws(() => local.createBlip(1), /Native color failed/);
assert.equal(local.blip, 0);
assert.deepEqual(nativeCalls.at(-1), ['removeBlip', [3002]], 'Failed setup does not leak the allocated blip');
rejectedNative = undefined;
local.createBlip(1);
entityEvents.call('baseObjectRemove', hostPlayer);
assert.equal(local.blip, 0);
local.createBlip(1);
const blipBeforeDispose = local.blip;
hostPlayer.valid = false;
snapshots.set(hostPlayer, { name: 'Disconnected', position: { x: 9, y: 8, z: 7 }, rotation: { x: 0, y: 0, z: Math.PI }, health: 125, seat: null, vehicleId: null, hwidHash: hostPlayer.hwidHash });
hostPlayer.hwidHash = undefined;
assert.equal(player.serial, 'a'.repeat(64));
assert.equal(player.name, 'Disconnected');
assert.equal(player.position.x, 9);
assert.equal(player.rotation.z, 180);
assert.equal(player.health, 125);
assert.equal(player.seat, -1);
assert.equal(player.vehicle, null);
hostPlayer.getWeaponAmmo = () => { throw new Error('Disconnected native ammo must not be read'); };
assert.equal(player.weaponAmmo, undefined, 'Older snapshots leave ammo unknown instead of fabricating zero');
snapshots.get(hostPlayer).currentAmmo = 23;
assert.equal(player.weaponAmmo, 23, 'Disconnect ammo uses the last authoritative snapshot');
snapshots.get(hostPlayer).currentAmmo = 0;
assert.equal(player.weaponAmmo, 0, 'An empty ammo pool remains a known zero');
assert.equal(api.pools.players.exists(player), false);
client.dispose();
assert.equal(local.blip, 0);
assert.ok(nativeCalls.some(([name, value]) => name === 'removeBlip' && value[0] === blipBeforeDispose), 'Dispose releases player blips');
const callsAfterDispose = nativeCalls.length;
pendingDisposeHost.scriptID = 7003;
entityEvents.call('gameEntityCreate', pendingDisposeHost);
pendingDisposePedHost.scriptID = 7052;
entityEvents.call('gameEntityCreate', pendingDisposePedHost);
assert.equal(nativeCalls.length, callsAfterDispose, 'Disposal cancels deferred native calls');
assert.deepEqual(entityEvents.names(), []);
assert.equal(api.unwrap(vehicle).valid, true);
assert.equal(localCar.valid, false);
assert.equal(localCheckpoint.valid, false);
assert.equal(localLabel.valid, false);
assert.equal(remoteCheckpoint.valid, true);
api.dispose();
assert.equal(vehicle.valid, false);
assert.equal(marker.valid, false);
assert.equal(checkpoint.valid, false);
assert.equal(label.valid, false);
assert.equal(pickup.valid, false);

class RangePlayer extends Player { static all = []; }
const rangeApi = createEntities({ ...mint, Player: RangePlayer }, 'server');
const rangePlayers = Array.from({ length: 5 }, () => new RangePlayer());
rangePlayers[0].pos = { x: 3, y: 4, z: 0 };
rangePlayers[1].pos = { x: 0, y: 0, z: 5 };
rangePlayers[1].dimension = 7;
rangePlayers[2].pos = { x: 3, y: 4, z: 1 };
rangePlayers[3].valid = false;
rangePlayers[4].dimension = 7;
const rangePool = rangeApi.pools.players;
rangePool.callInRange(new Vector3(), 5, 'range.all', [rangeApi.wrap(rangePlayers[0]), 42]);
assert.deepEqual(rangePlayers.map(value => value.lastEvent?.[0]), ['range.all', 'range.all', undefined, undefined, 'range.all']);
assert.equal(rangePlayers[1].lastEvent[1], rangePlayers[0], 'Range broadcasts use normal entity conversion');
assert.equal(rangePlayers[1].lastEvent[2], 42);
rangePool.callInRange(new Vector3(), 5, 7, 'range.dimension');
assert.deepEqual(rangePlayers.map(value => value.lastEvent?.[0]), ['range.all', 'range.dimension', undefined, undefined, 'range.dimension']);
assert.deepEqual(rangePlayers[1].lastEvent, ['range.dimension']);
rangePool.callInRange(new Vector3(), 0, 'range.zero');
assert.deepEqual(rangePlayers[4].lastEvent, ['range.zero']);
assert.equal(rangePlayers[1].lastEvent[0], 'range.dimension');
assert.throws(() => rangePool.callInRange(new Vector3(), -1, 'range.invalid'), /Range/);
assert.throws(() => rangePool.callInRange(new Vector3(), Infinity, 'range.invalid'), /Range/);
assert.throws(() => rangePool.callInRange(new Vector3(), 5, -2, 'range.invalid'), /dimension/i);
assert.throws(() => rangePool.callInRange(new Vector3(), 5, ''), /Event/);
assert.throws(() => rangePool.callInRange(new Vector3(), 5, 'range.invalid', {}), /array/);
for (const value of rangePlayers) delete value.lastEvent;
rangePool.call([rangeApi.wrap(rangePlayers[0]), rangeApi.wrap(rangePlayers[4])], 'selected', [rangeApi.wrap(rangePlayers[1])]);
assert.deepEqual(rangePlayers.map(value => value.lastEvent?.[0]), ['selected', undefined, undefined, undefined, 'selected']);
assert.equal(rangePlayers[0].lastEvent[1], rangePlayers[1]);
rangePool.call([rangeApi.wrap(rangePlayers[4])], 'selected.empty');
assert.deepEqual(rangePlayers[4].lastEvent, ['selected.empty']);
for (const value of rangePlayers) delete value.lastEvent;
for (const invalid of [rangeApi.wrap(rangePlayers[3]), player, vehicle, {}, null, rangePlayers[1]]) {
    assert.throws(() => rangePool.call([rangeApi.wrap(rangePlayers[0]), invalid], 'invalid'), /recipients/);
}
assert.equal(rangePlayers[0].lastEvent, undefined, 'Invalid recipient arrays fail before sending to any player');
assert.throws(() => rangePool.call([rangeApi.wrap(rangePlayers[0])], 'invalid', null), /array/);
rangePool.call('all', [17]);
assert.deepEqual(rangePlayers.map(value => value.lastEvent?.[0]), ['all', 'all', 'all', undefined, 'all']);
assert.deepEqual(rangePlayers[0].lastEvent, ['all', 17]);
rangeApi.dispose();

assert.deepEqual(new Vector3([1, 2, 3]).add(1).toArray(), [2, 3, 4]);
assert.equal(new Vector3(3, 4, 0).length(), 5);
assert.deepEqual(new Vector3().normalize().toArray(), [0, 0, 0]);
assert.deepEqual(new Vector3(1, 0, 0).cross(new Vector3(0, 1, 0)).toArray(), [0, 0, 1]);
const events = new EventHub();
let calls = 0;
const handler = () => { calls++; events.remove('test', handler); return false; };
events.add('test', handler).add({ test: () => { calls++; } });
assert.equal(events.call('test'), false);
assert.equal(events.call('test'), undefined);
assert.equal(calls, 3);
assert.equal(events.getAllOf('test').length, 1);
events.add('other', () => {}).remove(['test', 'other']);
assert.deepEqual(events.names(), []);
events.clear();
assert.equal(events.has('test'), false);
assert.throws(() => events.add('', handler), /Event/);
const spawnHost = new Player();
const spawnPlayer = api.wrap(spawnHost);
const spawnCalls = [];
spawnHost.despawn = () => { spawnCalls.push('despawn'); spawnHost.isSpawned = false; };
spawnHost.spawn = (pos, ...options) => {
    assert.ok(!spawnHost.isSpawned || spawnHost.isDead, 'MiNT rejects spawning a living ped');
    spawnCalls.push(['spawn', pos, ...options]);
};
for (const state of ['unspawned', 'dead', 'alive', 'pendingModel', 'pendingFirstSpawn']) {
    spawnCalls.length = 0;
    spawnHost.isSpawned = !['unspawned', 'pendingFirstSpawn'].includes(state);
    spawnHost.isDead = state === 'dead';
    spawnPlayer.spawn(new Vector3(1, 2, 3));
    assert.deepEqual(spawnCalls, [
        ...(state !== 'dead' ? ['despawn'] : []),
        ['spawn', { x: 1, y: 2, z: 3 }],
    ], state);
}
spawnCalls.length = 0;
spawnHost.isSpawned = true;
spawnPlayer.spawn(new Vector3(1, 2, 3), { dimension: 0, heading: -114.5 });
assert.deepEqual(spawnCalls, ['despawn', ['spawn', { x: 1, y: 2, z: 3 }, { dimension: 0, heading: -114.5 }]]);
spawnCalls.length = 0;
spawnHost.isSpawned = true;
assert.throws(() => spawnPlayer.spawn(new Vector3(), { dimension: -2 }), /dimensions/);
assert.throws(() => spawnPlayer.spawn(new Vector3(), { heading: Infinity }), /heading/);
assert.throws(() => spawnPlayer.spawn(new Vector3(), { direction: 42 }), /option/);
assert.deepEqual(spawnCalls, [], 'Invalid spawn options cannot despawn the player');
assert.throws(() => spawnPlayer.spawn({ x: NaN, y: 0, z: 0 }), /finite/);
assert.deepEqual(spawnCalls, [], 'Invalid coordinates cannot despawn the player');
spawnHost.valid = false;
assert.throws(() => spawnPlayer.spawn(new Vector3(1, 2, 3)), /disconnected/);
assert.deepEqual(spawnCalls, [], 'Invalid players cannot be despawned');
spawnHost.valid = true;
spawnHost.despawn = () => { throw new Error('despawn rejected'); };
assert.throws(() => spawnPlayer.spawn(new Vector3(1, 2, 3)), /despawn rejected/);
assert.deepEqual(spawnCalls, [], 'A failed despawn cannot be followed by spawn');
// Large NPC pools must not enumerate every entity for each existence check,
// or rebuild MiNT's streamed snapshot once per off-screen NPC.
{
    let allReads = 0, streamReads = 0, streamStateReads = 0;
    const records = [];
    class QueryPed extends BaseObject {
        static get all() { allReads++; return records; }
        static get streamedIn() { streamReads++; return records.filter(ped => ped.isStreamedIn); }
    }
    const queryApi = createEntities({ Ped: QueryPed }, 'client');
    const peds = Array.from({ length: 600 }, () => queryApi.wrap(new QueryPed()));
    for (const record of records) Object.defineProperty(record, 'isStreamedIn', {
        get() { streamStateReads++; return this.streamed === true; },
        set(value) { this.streamed = value; },
    });
    allReads = 0;
    for (const ped of peds) assert.equal(queryApi.pools.peds.exists(ped), true);
    assert.equal(allReads, 0, 'Existence checks must not enumerate the NPC pool');
    assert.equal(queryApi.pools.players.exists(peds[0]), false);
    assert.equal(queryApi.pools.peds.exists({ id: peds[0].id }), false);
    records[0].isStreamedIn = true;
    assert.deepEqual(queryApi.pools.peds.streamed, [peds[0]]);
    assert.equal(streamReads, 1, 'One streamed snapshot per query, independent of pool size');
    assert.equal(allReads, 0, 'The bridge does not enumerate all entities after obtaining streamedIn');
    assert.equal(streamStateReads, records.length, 'Only the runtime snapshot reads each stream state');
    records[0].isStreamedIn = false;
    records[1].isStreamedIn = true;
    assert.deepEqual(queryApi.pools.peds.streamed, [peds[1]], 'Stream changes remain immediately visible');
    records[1].valid = false;
    assert.equal(queryApi.pools.peds.exists(peds[1]), false);
    assert.deepEqual(queryApi.pools.peds.streamed, [], 'Destroyed entities are excluded');
    queryApi.dispose();
    assert.equal(queryApi.pools.peds.exists(peds[0]), false);
}
// MiNT's base entity pools include local subclasses; query them once without losing either kind.
for (const [poolName, typeName] of [['peds', 'Ped'], ['vehicles', 'Vehicle'], ['objects', 'Object']]) {
    let allReads = 0, localReads = 0, streamReads = 0;
    const records = [];
    class QueryEntity extends BaseObject {
        static get all() {
            allReads++;
            if (this === QueryLocalEntity) localReads++;
            return records;
        }
        static get streamedIn() {
            streamReads++;
            return QueryEntity.all.filter(entity => entity.isStreamedIn);
        }
    }
    class QueryLocalEntity extends QueryEntity {}
    const remote = new QueryEntity(), local = new QueryLocalEntity();
    if (typeName === 'Object') {
        // LocalObject has its own getter, which refreshes local objects in the real runtime.
        Object.defineProperty(QueryLocalEntity, 'all', { get() {
            localReads++;
            return records.filter(entity => entity instanceof QueryLocalEntity);
        } });
    }
    const queryApi = createEntities({ [typeName]: QueryEntity, ['Local' + typeName]: QueryLocalEntity }, 'client');
    const pool = queryApi.pools[poolName];
    const wrappedRemote = queryApi.wrap(remote), wrappedLocal = queryApi.wrap(local);
    allReads = localReads = 0;
    assert.deepEqual(pool.toArray(), [wrappedRemote, wrappedLocal], `${poolName}: both entity kinds appear once`);
    assert.equal(allReads, 1, `${poolName}: one base pool enumeration`);
    assert.equal(localReads, 0, `${poolName}: no redundant local pool enumeration`);
    assert.equal(wrappedLocal.type, wrappedRemote.type, 'Local subclasses retain the correct bridge kind');
    const visited = [];
    allReads = 0;
    pool.forEach(entity => visited.push(entity));
    assert.deepEqual(visited, [wrappedRemote, wrappedLocal]);
    assert.equal(allReads, 1, `${poolName}: forEach enumerates once`);
    local.isStreamedIn = true;
    allReads = streamReads = 0;
    assert.deepEqual(pool.streamed, [wrappedLocal], `${poolName}: streamed local entity is retained`);
    assert.equal(streamReads, 1, `${poolName}: one base streamed pool query`);
    assert.equal(allReads, 1, `${poolName}: only the runtime streamed snapshot enumerates the base pool`);
    assert.equal(localReads, 0, `${poolName}: streamed query does not enumerate the local pool again`);
    local.isStreamedIn = false;
    remote.isStreamedIn = true;
    assert.deepEqual(pool.streamed, [wrappedRemote], 'Stream changes are immediately visible');
    remote.destroy();
    assert.deepEqual(pool.toArray(), [wrappedLocal], 'Destroyed entities disappear immediately');
    const added = new QueryEntity();
    assert.deepEqual(pool.toArray(), [wrappedLocal, queryApi.wrap(added)], 'New entities are immediately visible');
    local.destroy();
    assert.deepEqual(pool.toArray(), [queryApi.wrap(added)], 'Local removal is immediately visible');
    assert.equal(localReads, 0, `${poolName}: lifecycle changes never require a separate local pool query`);
    queryApi.dispose();
}
// Stream snapshots are authoritative, including an empty snapshot; filter and deduplicate only their entries.
{
    class SnapshotPed extends BaseObject { static all = []; static streamedIn = []; }
    class SnapshotLocalPed extends SnapshotPed {}
    class OtherEntity extends BaseObject { static all = []; }
    const remote = new SnapshotPed(), local = new SnapshotLocalPed(), invalid = new SnapshotPed();
    const other = new OtherEntity();
    invalid.valid = false;
    for (const host of [remote, local, invalid, other]) Object.defineProperty(host, 'isStreamedIn', {
        get() { throw new Error('An authoritative stream snapshot must not recheck entity state'); },
    });
    Object.defineProperty(SnapshotPed, 'all', {
        get() { throw new Error('An authoritative stream snapshot must not enumerate all entities'); },
    });
    const mint = { Ped: SnapshotPed, LocalPed: SnapshotLocalPed, Vehicle: OtherEntity };
    const queryApi = createEntities(mint, 'client');
    const pool = queryApi.pools.peds;
    SnapshotPed.streamedIn = [local, remote, local, invalid, other, remote];
    const expected = [queryApi.wrap(local), queryApi.wrap(remote)];
    assert.deepEqual(pool.streamed, expected, 'Local and remote entities appear once, excluding invalid/wrong kinds');
    const visited = [];
    pool.forEachInStreamRange(entity => visited.push(entity));
    assert.deepEqual(visited, expected);
    SnapshotPed.streamedIn = [];
    assert.deepEqual(pool.streamed, [], 'An empty authoritative snapshot cannot fall back to all entities');
    const serverApi = createEntities(mint, 'server');
    assert.throws(() => serverApi.pools.peds.streamed, /not supported/);
    assert.throws(() => serverApi.pools.peds.forEachInStreamRange(() => assert.fail()), /not supported/);
    serverApi.dispose();
    queryApi.dispose();
}
// Marker/checkpoint/blip/text-label runtime pools expose all without a streamedIn snapshot.
{
    class SnapshotMarker extends BaseObject { static all = []; }
    class OtherEntity extends BaseObject { static all = []; }
    const visible = new SnapshotMarker(), hidden = new SnapshotMarker(), invalid = new SnapshotMarker();
    const other = new OtherEntity();
    visible.isStreamedIn = true;
    hidden.isStreamedIn = false;
    invalid.valid = false;
    for (const host of [invalid, other]) Object.defineProperty(host, 'isStreamedIn', {
        get() { throw new Error('Invalid or wrong-kind entities must not read stream state'); },
    });
    SnapshotMarker.all.push(visible, other);
    const queryApi = createEntities({ Marker: SnapshotMarker, Ped: OtherEntity }, 'client');
    assert.deepEqual(queryApi.pools.markers.streamed, [queryApi.wrap(visible)]);
    visible.isStreamedIn = false;
    assert.deepEqual(queryApi.pools.markers.streamed, []);
    queryApi.dispose();
}
// Native methods resolve a live handle once, rather than snapshotting an entity again in the host marshaller.
{
    class NativePlayer extends Player { static all = []; }
    const host = new NativePlayer();
    let handle = host.scriptID;
    let reads = 0;
    let invalidateOnRead = false;
    Object.defineProperty(host, 'scriptID', { get() {
        reads++;
        assert.ok(host.valid, 'Invalid entities must not read native state');
        if (invalidateOnRead) host.valid = false;
        return handle;
    } });
    const calls = [];
    const queryApi = createEntities({ Player: NativePlayer }, 'client', {
        native(name, value, ...args) {
            const resolved = typeof value === 'number' ? value : value.scriptID;
            calls.push([name, resolved, ...args]);
            return false;
        },
    });
    const wrapped = queryApi.wrap(host);
    assert.equal(wrapped.isFalling(), false);
    assert.equal(reads, 1, 'Validation and native marshalling share one handle read');
    assert.deepEqual(calls.at(-1), ['isPedFalling', handle]);
    handle++;
    wrapped.isFalling();
    assert.equal(reads, 2, 'A changed handle is resolved again on the next call');
    assert.equal(calls.at(-1)[1], handle);
    for (const invalid of [0, -1, 1.5, NaN, Infinity, '12']) {
        handle = invalid;
        assert.throws(() => wrapped.isFalling(), /valid and streamed in/);
    }
    assert.equal(calls.length, 2, 'Unstreamed or malformed handles never reach the native');
    const beforeInvalid = reads;
    host.valid = false;
    assert.throws(() => wrapped.isFalling(), /valid and streamed in/);
    assert.equal(reads, beforeInvalid);
    host.valid = true;
    handle = 1234;
    invalidateOnRead = true;
    assert.throws(() => wrapped.isFalling(), /valid and streamed in/);
    assert.equal(calls.length, 2, 'Synchronous invalidation while resolving a handle prevents native dispatch');
    queryApi.dispose();
}
{
    class MetadataPlayer extends Player {
        static all = [];
        localMeta = new Map();
        streamMeta = new Map();
        setLocalMeta(key, value) { assert.notEqual(value, undefined); this.localMeta.set(key, value); }
        getLocalMeta(key) { return this.localMeta.get(key); }
        getStreamSyncedMeta(key) { return this.streamMeta.get(key); }
        hasStreamSyncedMeta(key) { return this.streamMeta.has(key); }
        getStreamSyncedMetaKeys() { return [...this.streamMeta.keys()]; }
        setStreamSyncedMeta(key, value) { assert.notEqual(value, undefined); this.streamMeta.set(key, value); }
    }
    const owner = new MetadataPlayer(), other = new MetadataPlayer();
    MetadataPlayer.local = owner;
    const metadataHost = {
        BaseObject, Player: MetadataPlayer,
        hasLocalMeta: key => owner.localMeta.has(key), getLocalMeta: key => owner.localMeta.get(key),
    };
    const serverMetadata = createEntities(metadataHost, 'server');
    const clientMetadata = createEntities(metadataHost, 'client');
    const serverOwner = serverMetadata.wrap(owner), clientOwner = clientMetadata.wrap(owner);
    const serverOther = serverMetadata.wrap(other), clientOther = clientMetadata.wrap(other);
    serverOwner.setVariable('same', 'public');
    serverOwner.setOwnVariables({ same: false, privateOnly: { player: serverOther }, zero: 0 });
    assert.equal(owner.synced.get('same'), 'public', 'Private writes must not change public metadata');
    assert.equal(owner.synced.has('privateOnly'), false);
    assert.equal(owner.localMeta.get('privateOnly').player, other);
    assert.equal(serverOwner.getOwnVariable('privateOnly').player, serverOther);
    assert.equal(serverOwner.getVariable('same'), 'public');
    assert.equal(clientOwner.getVariable('same'), false, 'Owner-only values take precedence for the local player');
    assert.equal(clientOwner.data.privateOnly.player, clientOther);
    assert.equal(clientOwner.hasVariable('zero'), true);
    assert.equal(Object.getOwnPropertyDescriptor(clientOwner.data, 'zero').value, 0);
    assert.equal(clientOther.hasVariable('privateOnly'), false, 'Remote wrappers cannot read the local player private catalog');
    assert.equal(clientOther.getVariable('privateOnly'), undefined);
    owner.localMeta.delete('same');
    assert.equal(clientOwner.getVariable('same'), 'public');
    serverOwner.setStreamVariables({ streamOnly: { player: serverOther }, streamFalse: false });
    assert.equal(owner.synced.has('streamOnly'), false, 'Stream writes must not become global metadata');
    assert.equal(owner.localMeta.has('streamOnly'), false);
    assert.equal(serverOwner.getStreamVariable('streamOnly').player, serverOther);
    assert.equal(clientOwner.getStreamVariable('streamOnly').player, clientOther);
    assert.equal(clientOwner.getVariable('streamFalse'), false);
    assert.equal(clientOwner.hasStreamVariable('streamFalse'), true);
    assert.ok(Object.keys(clientOwner.data).includes('streamOnly'));
    owner.streamMeta.delete('streamOnly');
    assert.equal(clientOwner.hasStreamVariable('streamOnly'), false);
    assert.equal(clientOwner.getStreamVariable('streamOnly'), undefined);
    assert.equal(clientOwner.setOwnVariable, undefined);
    assert.equal(clientOwner.setStreamVariable, undefined);
    const cyclic = {}; cyclic.self = cyclic;
    assert.throws(() => serverOwner.setOwnVariable('invalid', cyclic), /Cyclic/);
    assert.throws(() => serverOwner.setStreamVariable('invalid', cyclic), /Cyclic/);
    assert.throws(() => serverOwner.setOwnVariable('invalid', undefined));
    assert.throws(() => serverOwner.setStreamVariable('invalid', undefined));
    assert.equal(owner.localMeta.has('invalid'), false);
    assert.equal(owner.streamMeta.has('invalid'), false);
    serverMetadata.dispose(); clientMetadata.dispose();
}
for (const side of ['server', 'client']) {
    const prototypeApi = createEntities(mint, side), isolatedApi = createEntities(mint, side);
    const first = new Player(), second = new Player();
    first.synced.set('value', 10); second.synced.set('value', 20);
    const a = prototypeApi.wrap(first), b = prototypeApi.wrap(second), isolated = isolatedApi.wrap(first);
    const original = prototypeApi.Player.prototype.getVariable;
    prototypeApi.Player.prototype.getVariable = function (key) { return original.call(this, key) + this.bonus; };
    prototypeApi.Player.prototype.bonus = 3;
    assert.equal(a.getVariable('value'), 13);
    assert.equal(b.getVariable('value'), 23);
    assert.equal(isolated.getVariable('value'), 10);
    assert.equal(Object.getPrototypeOf(a), prototypeApi.Player.prototype);
    assert.equal(prototypeApi.unwrap(a), first);
    assert.equal(prototypeApi.fromHost(first), a);
    assert.equal(prototypeApi.toHost(a), first);
    assert.equal(a instanceof isolatedApi.Player, false);
    assert.equal(Player.prototype.bonus, undefined);
    a.getVariable = () => 99;
    prototypeApi.Player.prototype.bonus = 5;
    assert.equal(a.getVariable('value'), 99, 'Instance methods take priority over prototype overrides');
    assert.equal(b.getVariable('value'), 25, 'Later prototype changes reach existing players');
    delete a.getVariable;
    assert.equal(a.getVariable('value'), 15);
    const third = new Player(); third.synced.set('value', 30);
    assert.equal(prototypeApi.wrap(third).getVariable('value'), 35);
    assert.throws(() => original.call(isolated, 'value'), /active bridge/);
    assert.throws(() => original.call({}, 'value'), /active bridge/);
    prototypeApi.dispose();
    assert.throws(() => original.call(b, 'value'), /disposed/);
    assert.equal(isolated.getVariable('value'), 10);
    isolatedApi.dispose();
}
for (const side of ['server', 'client']) {
    const hashApi = createEntities({ ...mint, LocalObject: ObjectEntity }, side);
    for (const pool of ['vehicles', 'objects', 'peds', ...(side === 'server' ? ['pickups'] : [])]) {
        for (const [input, expected] of [
            [-1992154984, 2302812312], [-0x80000000, 0x80000000], [-1, 0xffffffff],
            [0, 0], [0xffffffff, 0xffffffff], ['prop_safe', 'prop_safe'],
        ]) {
            const entity = hashApi.pools[pool].new(input, [0, 0, 0]);
            assert.equal(entity.model, expected, `${side} ${pool} preserve the full model hash`);
        }
        const entity = hashApi.pools[pool].new(123, [0, 0, 0]);
        const writable = pool !== 'pickups' && (pool !== 'vehicles' || side === 'client');
        if (writable) {
            entity.model = -1992154984;
            assert.equal(entity.model, 2302812312);
        }
        for (const invalid of [-0x80000001, 0x100000000, -1.5, 1.5, NaN, Infinity, -Infinity]) {
            assert.throws(() => hashApi.pools[pool].new(invalid, [0, 0, 0]), /Model hash/);
            if (writable) {
                assert.throws(() => { entity.model = invalid; }, /Model hash/);
                assert.equal(entity.model, 2302812312, 'Invalid assignment preserves the previous model');
            }
        }
    }
    if (side === 'server') {
        const host = new Player(); host.model = 123;
        const player = hashApi.wrap(host);
        player.model = -1;
        assert.equal(host.model, 0xffffffff, 'Player model assignment uses the same hash conversion');
    }
    hashApi.dispose();
}
for (const side of ['server', 'client']) {
    const dimensions = createEntities({ ...mint, ColshapeCylinder, Checkpoint: side === 'client' ? ClientCheckpoint : Checkpoint }, side);
    const tubes = dimensions.pools.colshapes;
    const tube = tubes.newTube(-478.59937, -304.3146, 35.113594, 2, 2, 5);
    assert.equal(tube.dimension, 5);
    assert.equal(dimensions.unwrap(tube).playersOnly, side === 'client');
    assert.equal(tube.isPointWithin(new Vector3(-477.8, -304.9, 35.074234)), true);
    const center = new Vector3(3, 4, 10);
    tube.position = center;
    assert.equal(center.z, 10);
    assert.deepEqual(tube.position, center);
    assert.deepEqual(dimensions.unwrap(tube).pos, { x: 3, y: 4, z: 8 });
    assert.deepEqual(tubes.getClosestInDimension(center, 5, 1), [tube]);
    const nearby = [];
    tubes.forEachInRange(center, 0.5, entry => nearby.push(entry));
    assert.deepEqual(nearby, [tube]);
    const tall = tubes.newTube(0, 0, 10, 6, 1);
    for (const dz of [-6.01, -5.99, 0, 5.99, 6.01])
        assert.equal(tall.isPointWithin(new Vector3(0, 0, 10 + dz)), Math.abs(dz) < 6);
    assert.equal(tall.isPointWithin(new Vector3(1.1, 0, 10)), false);
    assert.throws(() => tubes.newTube(0, 0, 10, '2', 1), /Tube/);
    tube.destroy();
    tall.destroy();
    const blip = dimensions.pools.blips.new(1, [0, 0, 0], { dimension: -1 });
    const checkpoint = dimensions.pools.checkpoints.new(1, [0, 0, 0], 2, { dimension: -1 });
    const shape = dimensions.pools.colshapes.newSphere(0, 0, 0, 5, -1);
    assert.equal(dimensions.unwrap(shape).playersOnly, side === 'client');
    for (const entity of [blip, checkpoint, shape]) {
        assert.equal(dimensions.unwrap(entity).dimension, -2147483648, 'Signed global maps to the global host dimension, not public -1');
        assert.equal(entity.dimension, 0xffffffff);
        entity.dimension = 4;
        entity.dimension = -1;
        assert.equal(entity.dimension, 0xffffffff);
    }
    const byDimension = [], byRange = [];
    dimensions.pools.blips.forEachInDimension(-1, value => byDimension.push(value));
    dimensions.pools.blips.forEachInRange([0, 0, 0], 1, -1, value => byRange.push(value));
    assert.ok(byDimension.includes(blip) && byDimension.every(value => value.dimension === 0xffffffff));
    assert.ok(byRange.includes(blip) && byRange.every(value => value.dimension === 0xffffffff));
    assert.ok(dimensions.pools.blips.getClosestInDimension([0, 0, 0], -1, 1000).includes(blip));
    assert.throws(() => dimensions.pools.blips.new(1, [0, 0, 0], { dimension: -2 }), /dimensions/);
    assert.throws(() => dimensions.pools.blips.forEachInDimension(-2, () => {}), /dimensions/);
    dimensions.dispose();
}
{
    let frame = 8, model = 321, type = 3, exists = true;
    const queries = {
        doesEntityExist: h => h === 42 && exists,
        getEntityType: () => type, getFrameCount: () => frame, getEntityModel: () => model,
        getEntityCoords: (h, alive) => [h, +alive, 3],
        getEntityRotation: (h, order) => [0, order, h],
    };
    const api = createEntities(mint, 'client', { native: (name, ...args) => queries[name](...args) });
    const pool = api.pools.objects, count = pool.length;
    assert.equal(pool.newWeak(0), null);
    assert.equal(pool.newWeak(41), null);
    assert.throws(() => pool.newWeak(1.5), /Object handle/);
    type = 1;
    assert.equal(pool.newWeak(42), null);
    type = 3;
    const prop = pool.newWeak(42);
    assert.equal(prop.isWeak, true);
    assert.equal(prop.doesExist(), true);
    assert.equal(pool.exists(prop), true);
    assert.equal(pool.length, count);
    assert.equal(prop.handle, 42);
    assert.equal(prop.getModel(), 321);
    assert.deepEqual(prop.getCoords(false), new Vector3(42, 0, 3));
    assert.deepEqual(prop.getRotation(2), new Vector3(0, 2, 42));
    assert.throws(() => api.toHost(prop), /plain objects/);
    model++;
    assert.equal(prop.valid, false);
    assert.equal(prop.doesExist(), false);
    model--;
    assert.equal(prop.handle, 0);
    const gone = pool.newWeak(42);
    exists = false;
    assert.equal(gone.valid, false);
    exists = true;
    assert.throws(() => gone.position, /expired/);
    const earlier = pool.newWeak(42);
    frame++;
    assert.throws(() => earlier.rotation, /expired/);
    const current = pool.newWeak(42), other = pool.newWeak(42);
    current.destroy();
    assert.equal(current.valid, false);
    assert.equal(other.valid, true);
    api.dispose();
    assert.equal(other.valid, false);
    assert.throws(() => pool.newWeak(42), /disposed/);
}
{
    class ChatPlayer extends Player { static all = []; model = 123; }
    const owner = ChatPlayer.local = new ChatPlayer(), other = new ChatPlayer();
    const bot = new Ped(1), car = new Vehicle(2);
    let typing = false, occupied = 0, reads = 0;
    const api = createEntities({ ...mint, Player: ChatPlayer }, 'client', {
        isTypingInTextChat: host => host === owner && typing,
        native(name, ...args) {
            assert.deepEqual([name, ...args], ['getVehiclePedIsIn', bot.scriptID, false]);
            ++reads;
            return occupied;
        },
    });
    const local = api.pools.players.local, remote = api.wrap(other), ped = api.wrap(bot);
    assert.equal(local.isTypingInTextChat, false);
    typing = true;
    assert.equal(local.isTypingInTextChat, true);
    assert.equal(remote.isTypingInTextChat, false);
    assert.throws(() => { local.isTypingInTextChat = false; }, TypeError);
    local.setPosition(new Vector3(1, 2, 3));
    assert.deepEqual(owner.pos, { x: 1, y: 2, z: 3 });
    local.setPosition(4, 5, 6);
    assert.deepEqual(owner.pos, { x: 4, y: 5, z: 6 });
    assert.throws(() => local.setPosition(1, 2), /coordinates/);
    assert.throws(() => local.setPosition({ x: 1, y: NaN, z: 3 }), /finite/);
    assert.throws(() => remote.setPosition(1, 2, 3), /not supported/);
    assert.throws(() => { local.model = 555; }, /not supported/);
    assert.equal(owner.model, 123);
    assert.equal(ped.vehicle, null);
    occupied = car.scriptID;
    assert.equal(ped.vehicle, api.wrap(car));
    car.valid = false;
    assert.equal(ped.vehicle, null);
    bot.scriptID = 0;
    assert.equal(ped.vehicle, null);
    assert.throws(() => ped.setRagdollFlag(2), /streamed in/);
    assert.equal(reads, 3);
    owner.valid = false;
    assert.throws(() => local.setPosition(7, 8, 9), /removed player/);
    owner.valid = true;
    api.dispose();
    assert.equal(local.isTypingInTextChat, false);
    assert.throws(() => local.setPosition(7, 8, 9), /disposed/);
}
console.log('Entity, conversion, Vector3 and EventHub checks passed');
