import {
    EventHub, Vector3, unsupported, assertSupportedEvent, createPendingRpc, eventSubscription,
    clientStubEvents, createMigrationWarnings,
} from './shared.js';
import { createEntities, entityAlphaKey } from './entities.js';
import { createPlatformClient } from './platform-client.js';
import { createGameApi } from './native-api.js';
import { createBrowserRpc } from './browser-rpc.js';
import { createWorldClient } from './world-client.js';
import { createCameras } from './cameras.js';
import { createRaycasting } from './raycasting.js';
import { createChatClient } from './chat-client.js';
import { voiceMigrations } from './voice-client.js';
import { createDummies } from './dummies.js';
import { createNametags } from './nametags.js';
import { createLabelOcclusion, labelProbeSettings } from './label-occlusion.js';

const prefix = 'mint:ragemp:';
const maxPendingRemoteEvents = 64;
const uint32 = value => typeof value === 'bigint' && value >= 0n && value <= 0xffffffffn
    ? Number(value) : value;

function disconnectSnapshot(snapshot) {
    const copy = { ...snapshot };
    for (const key of ['dimension', 'model', 'health', 'maxHealth', 'armour', 'maxArmour',
        'currentWeapon', 'seat', 'vehicleId', 'interior']) {
        const value = copy[key];
        if (typeof value === 'bigint' && value >= -0x80000000n && value <= 0xffffffffn) copy[key] = Number(value);
    }
    return copy;
}
const builtinEvents = new Set([
    'playerReady', 'playerSpawn', 'playerJoin', 'playerQuit', 'playerDeath', 'playerResurrect',
    'playerCreateWaypoint', 'playerRemoveWaypoint', 'playerReachWaypoint', 'playerEnterVehicle', 'playerLeaveVehicle',
    'playerStartEnterVehicle', 'playerStartExitVehicle', 'playerWeaponChange',
    'playerWeaponShot', 'playerWeaponImpact', 'outgoingDamage', 'incomingDamage',
    'playerStartTalking', 'playerStopTalking', 'entityStreamIn', 'entityStreamOut',
    'entityCreated', 'entityDestroyed', 'entityControllerChange', 'consoleCommand', 'playerEnterColshape', 'playerExitColshape',
    'playerEnterCheckpoint', 'playerExitCheckpoint', 'browserCreated', 'browserDomReady',
    'browserDestroyed', 'browserLoadingFailed', 'click', 'render', 'resourceStop', 'playerChat', 'playerCommand',
    'dummyEntityCreated', 'dummyEntityDestroyed',
    ...clientStubEvents, 'uncaughtException', 'unhandledRejection',
]);

function validateEventName(name) {
    if (typeof name !== 'string' || !name || name.startsWith(prefix)) {
        throw new TypeError('Expected a non-reserved event name');
    }
}

function eventName(name, cef = false) {
    validateEventName(name);
    assertSupportedEvent(name, false, cef);
    return name;
}

function remoteEventName(name) {
    eventName(name);
    if (name === 'dummyEntityCreated' || name === 'dummyEntityDestroyed' ||
        name === 'playerWeaponShot' || name === 'playerWeaponImpact' || name === 'outgoingDamage') {
        throw new Error('Engine event names cannot be used as custom remote events or procedures');
    }
    return name;
}

// toHost already copies records/arrays and unwraps entities; copy its binary leaves before deferring.
function snapshotRemoteBytes(value) {
    if (value instanceof Uint8Array) return value.slice();
    if (Array.isArray(value) || (value && Object.getPrototypeOf(value) === null)) {
        for (const key of Object.keys(value)) value[key] = snapshotRemoteBytes(value[key]);
    }
    return value;
}

export function installClientTimers(mint, scope = globalThis) {
    for (const name of ['setTimeout', 'setInterval']) {
        if (scope[name] === undefined) scope[name] = (callback, delay = 0, ...args) => mint[name](callback, delay, ...args);
    }
    for (const name of ['clearTimeout', 'clearInterval']) {
        if (scope[name] === undefined) scope[name] = id => mint[name](id);
    }
}

function bindEntityAlpha(mint, natives, listen) {
    // Metadata can arrive before the GTA handle. Read it again on creation and local respawn.
    const applied = new Map();
    function refresh(entity) {
        if (!entity?.valid || typeof entity.getStreamSyncedMeta !== 'function' || 'alpha' in entity) return;
        if (!(entity instanceof mint.Player || (mint.Vehicle && entity instanceof mint.Vehicle)
            || (mint.Ped && entity instanceof mint.Ped))) return;
        const value = uint32(entity.getStreamSyncedMeta(entityAlphaKey));
        const last = applied.get(entity);
        if (value == null && !last) return;
        if (value != null && (!Number.isInteger(value) || value < 0 || value > 255)) return;
        const handle = entity.scriptID;
        if (!Number.isInteger(handle) || handle <= 0) return;
        if (value == null || value === 255) {
            if (last?.handle === handle) natives.resetEntityAlpha(handle);
            applied.delete(entity);
        } else {
            natives.setEntityAlpha(handle, value, false);
            applied.set(entity, { handle, value: natives.getEntityAlpha(handle) });
        }
    }
    function release() {
        for (const [entity, { handle, value }] of applied) {
            // Do not reset a replacement ped or overwrite a later change by another script.
            if (entity.valid && entity.scriptID === handle && natives.getEntityAlpha(handle) === value) {
                natives.resetEntityAlpha(handle);
            }
        }
        applied.clear();
    }
    listen('streamSyncedMetaChange', (entity, key) => { if (key === entityAlphaKey) refresh(entity); });
    listen('gameEntityCreate', refresh);
    listen('spawned', () => refresh(mint.Player.local));
    listen('entityModelChange', entity => { if (entity === mint.Player.local) refresh(entity); });
    listen('gameEntityDestroy', entity => applied.delete(entity));
    listen('baseObjectRemove', entity => applied.delete(entity));
    listen('disconnect', release);
    for (const entity of mint.Entity?.streamedIn ?? []) refresh(entity);
    return release;
}

export function createClientBridge(mint, natives, options = {}) {
    const { packageRoot = '', disableFrameLoops = false, waitForLocalPed = false } = options;
    const labelLos = labelProbeSettings(options.labelLos);
    if (typeof packageRoot !== 'string' || (packageRoot !== ''
        && (!/^[A-Za-z0-9_./-]+$/.test(packageRoot)
            || packageRoot.split('/').some(part => !part || part === '.' || part === '..')))) {
        throw new TypeError('packageRoot must be a relative resource directory without dot segments');
    }
    const warn = createMigrationWarnings(mint, 'client');
    const playerSnapshots = new WeakMap();
    let dummies;
    let labelOcclusion;
    const entities = createEntities(mint, 'client', {
        warn,
        disableFrameLoops,
        coerceSafeIntegers: options.coerceSafeIntegers === true,
        convert: (value, incoming) => dummies?.convert(value, incoming),
        getSnapshot: player => playerSnapshots.get(player),
        isTypingInTextChat: player => player === mint.Player.local && chatInputActive,
        labelLosChanged: host => labelOcclusion?.refresh(host),
        native(name, ...args) {
            if (typeof natives[name] !== 'function') return unsupported(`MiNT native ${name}`);
            return natives[name](...args);
        },
    });
    const cleanups = [];
    const procs = new Map();
    const pendingRpc = createPendingRpc();
    const dataHandlers = new Map();
    const keyHandlers = new Map();
    const invokeCallback = (name, handler, ...args) => {
        const result = handler(...args);
        if (result && typeof result.then === 'function')
            Promise.resolve(result).catch(error => mint.logError(`RAGE async callback '${name}': ${error?.stack ?? error}`));
        return result;
    };
    let renderTick;
    let defaultVehicleEntering = true;
    let stateTick;
    let wasDead;
    let exitAttempt;
    let clickGeneration = 0;
    let clickQueue = Promise.resolve();
    let disposed = false;
    let ready = false;
    const streamedPlayers = new Map();
    const pendingRemoteEvents = [];
    let cursorVisible = false;
    let controlsFrozen = false;
    let chatInputActive = false;
    const listen = (name, callback) => {
        mint.on(name, callback);
        cleanups.push(() => mint.off(name, callback));
    };
    const ensureActive = () => {
        if (disposed) throw new Error('RAGE bridge has been disposed');
    };
    // A failing frame handler must not starve the other HUD or input callbacks.
    const renderErrors = new WeakMap();
    function renderFailure(handler, error) {
        if (disposed) return;
        const now = Date.now();
        const last = renderErrors.get(handler);
        if (last && now >= last.time && now - last.time < 5000) {
            last.repeats++;
            return;
        }
        const repeats = last?.repeats ? ` (${last.repeats} similar errors suppressed)` : '';
        renderErrors.set(handler, { time: now, repeats: 0 });
        mint.logError(`RAGE event 'render'${repeats}: ${error?.stack ?? error}`);
    }
    function render(...args) {
        let cancelled = false;
        for (const handler of events.getAllOf('render')) {
            try {
                const result = handler(...args);
                if (result === false) cancelled = true;
                else if (result && typeof result.then === 'function')
                    Promise.resolve(result).catch(error => renderFailure(handler, error));
            } catch (error) { renderFailure(handler, error); }
        }
        return cancelled ? false : undefined;
    }
    function syncRenderTick() {
        const needed = !disposed && !disableFrameLoops && (!defaultVehicleEntering || events.has('render') || nametagRenderer.active);
        if (needed && renderTick === undefined) {
            renderTick = mint.everyTick(() => {
                // A respawn or model swap can invalidate the local ped for several frames.
                if (waitForLocalPed) {
                    const player = mint.Player.local;
                    if (!player?.valid || !(player.scriptID > 0)) return;
                }
                if (!defaultVehicleEntering) natives.disableControlAction(0, 23, true); // INPUT_ENTER
                let tags;
                try { tags = nametagRenderer.frame(); }
                catch (error) {
                    renderFailure(nametagRenderer.frame, error);
                    tags = [];
                }
                if (tags === undefined) events.call('render');
                else events.call('render', tags);
            });
        } else if (!needed && renderTick !== undefined) {
            mint.clearEveryTick(renderTick);
            renderTick = undefined;
        }
    }
    const combatEvents = [
        { event: 'playerWeaponShot', host: 'playerWeaponShot', callback: weaponShot, listening: false },
        { event: 'playerWeaponImpact', host: 'playerWeaponImpact', callback: weaponImpact, listening: false },
        { event: 'outgoingDamage', host: 'weaponDamage', callback: weaponDamage, listening: false },
        { event: 'incomingDamage', host: 'localPlayerDamage', callback: incomingDamage, listening: false },
    ];
    function weaponShot(shot) {
        const target = shot.targetEntity;
        events.call('playerWeaponShot', new Vector3(shot.targetPosition),
            target?.valid ? entities.wrap(target) : undefined);
    }
    function weaponImpact(position) {
        events.call('playerWeaponImpact', new Vector3(position));
    }
    function incomingDamage(source, hash, healthLoss, armourLoss) {
        if (disposed || !mint.Player.local?.valid || !Number.isFinite(healthLoss) || healthLoss < 0
            || !Number.isFinite(armourLoss) || armourLoss < 0 || !(healthLoss + armourLoss > 0)) return;
        const target = entities.wrap(mint.Player.local);
        if (!target) return;
        const attacker = source?.valid ? entities.wrap(source) ?? undefined : undefined;
        const player = attacker?.type === 'player' ? attacker : undefined;
        for (const handler of events.getAllOf('incomingDamage')) {
            try {
                const result = invokeCallback('incomingDamage', handler, attacker, player, target, hash, -1, healthLoss + armourLoss);
                if (typeof result === 'boolean' || typeof result === 'number') {
                    warn('incomingDamage return', 'Ignored. Use weaponDamage on the server to cancel or change a hit.');
                }
            } catch (error) {
                mint.logError(`RAGE event 'incomingDamage': ${error?.stack ?? error}`);
            }
        }
    }
    function weaponDamage(target, hash, damage, _offset, _part, source, boneId) {
        if (disposed || !target?.valid || !source?.valid || source !== mint.Player.local) return;
        const victim = entities.wrap(target), shooter = entities.wrap(source);
        if (!victim || !shooter) return;
        let index = -1;
        if ((victim.type === 'player' || victim.type === 'ped') && Number.isInteger(boneId) && boneId >= 0) {
            const handle = target.scriptID;
            if (handle > 0) index = natives.getPedBoneIndex(handle, boneId);
        }
        // Only a synchronous true vetoes a hit in RAGE. A numeric return must
        // never replace damage or pass through to the MiNT decision event.
        let cancelled = false;
        for (const handler of events.getAllOf('outgoingDamage')) {
            try {
                const result = invokeCallback('outgoingDamage', handler, shooter, victim, shooter, hash, index, damage);
                if (result === true) cancelled = true;
            } catch (error) {
                mint.logError(`RAGE event 'outgoingDamage': ${error?.stack ?? error}`);
            }
        }
        if (cancelled) return false;
    }
    function syncCombatEvents() {
        for (const entry of combatEvents) {
            const needed = !disposed && events.has(entry.event);
            if (needed === entry.listening) continue;
            if (needed) mint.on(entry.host, entry.callback);
            else mint.off(entry.host, entry.callback);
            entry.listening = needed;
        }
    }
    class Events extends EventHub {
        call(name, ...args) {
            eventName(name);
            if (name === 'render') return render(...args);
            try { return super.call(name, ...args); }
            catch (error) {
                mint.logError(`RAGE event '${name}': ${error?.stack ?? error}`);
                throw error;
            }
        }
        callLocal(name, ...args) {
            return this.call(name, ...args);
        }
        add(name, callback) {
            ensureActive();
            super.add(name, callback, name => {
                validateEventName(name);
                const policy = eventSubscription(name, 'client');
                if (policy) {
                    warn(name, policy.message);
                    if (policy.mode === 'stub') return false;
                }
                if (name === 'outgoingDamage' && typeof natives.getPedBoneIndex !== 'function') {
                    unsupported('client event outgoingDamage', 'requires MiNT weaponDamage and getPedBoneIndex');
                }
                if ((name === 'playerWeaponShot' || name === 'playerWeaponImpact') && mint.WeaponShotTargetType?.RaycastHit !== 1) {
                    unsupported(`${name} on this MiNT client`, 'update the MiNT client to a build with WeaponShotTargetType');
                }
                if (name === 'click' && ['getCursorPos', 'isCursorVisible', 'raycastFromScreen'].some(key => typeof mint[key] !== 'function')) {
                    unsupported('client event click: cursor raycast API is unavailable');
                }
            });
            syncCombatEvents();
            syncRenderTick();
            syncStateTick();
            return this;
        }
        remove(name, callback) {
            super.remove(name, callback);
            syncCombatEvents();
            if (name === 'click' || (Array.isArray(name) && name.includes('click'))
                || (name && typeof name === 'object' && Object.hasOwn(name, 'click'))) clickGeneration++;
            syncRenderTick();
            syncStateTick();
            return this;
        }
        callRemote(name, ...args) {
            ensureActive();
            const event = remoteEventName(name);
            const values = entities.toHost(args);
            if (ready) return mint.emitServer(event, ...values);
            if (pendingRemoteEvents.length >= maxPendingRemoteEvents) {
                throw new Error(`RAGE callRemote startup queue limit exceeded (${maxPendingRemoteEvents} events)`);
            }
            pendingRemoteEvents.push([event, ...snapshotRemoteBytes(values)]);
            return true;
        }
        callRemoteUnreliable(name, ...args) {
            ensureActive();
            return mint.emitServerUnreliable(remoteEventName(name), ...entities.toHost(args));
        }
        callRemoteProc(name, ...args) {
            ensureActive();
            const response = mint.emitRpc(remoteEventName(name), ...entities.toHost(args));
            return pendingRpc.track(null, name, response, entities.fromHost);
        }
        hasPendingRpc(name) {
            ensureActive();
            if (name !== undefined) remoteEventName(name);
            return pendingRpc.has(null, name);
        }
        cancelPendingRpc(name) {
            ensureActive();
            if (name !== undefined) remoteEventName(name);
            pendingRpc.cancel(null, name);
        }
        addProc(name, handler) {
            ensureActive();
            eventName(name);
            if (builtinEvents.has(name)) throw new Error('Engine event names cannot be used as procedures');
            if (typeof handler !== 'function') throw new TypeError('Expected a procedure handler');
            this.removeProc(name);
            const callback = async (...args) => entities.toHost(await handler(...entities.fromHost(args)));
            mint.onRpc(name, callback);
            procs.set(name, callback);
        }
        removeProc(name) {
            const callback = procs.get(name);
            if (callback) mint.offRpc(name, callback);
            procs.delete(name);
        }
        addDataHandler(key, handler) {
            ensureActive();
            if (typeof key !== 'string' || typeof handler !== 'function') {
                throw new TypeError('Expected metadata key and handler');
            }
            if (!dataHandlers.has(key)) dataHandlers.set(key, new Set());
            dataHandlers.get(key).add(handler);
        }
        removeDataHandler(key, handler) {
            if (handler) dataHandlers.get(key)?.delete(handler);
            else dataHandlers.delete(key);
        }
        callBrowser(browser, name, ...args) { browser.call(name, ...args); }
        clear() {
            super.clear();
            syncCombatEvents();
        }
        reset() {
            this.clear();
            clickGeneration++;
            clickQueue = Promise.resolve();
            if (renderTick !== undefined) mint.clearEveryTick(renderTick);
            renderTick = undefined;
            syncRenderTick();
            syncStateTick();
        }
    }
    const events = new Events((name, error) => mint.logError(`RAGE async event '${name}': ${error?.stack ?? error}`));
    dummies = createDummies('client', {
        active: ensureActive,
        toHost: entities.toHost,
        fromHost: entities.fromHost,
        lifecycle: (name, type, dummy) => events.call(name, type, dummy),
        changed(key, dummy, value, oldValue) {
            for (const handler of dataHandlers.get(key) ?? []) invokeCallback(`data:${key}`, handler, dummy, value, oldValue);
        },
    });
    const receiveDummy = (...args) => dummies.receive(...args);
    mint.onServer(`${prefix}dummy`, receiveDummy);
    cleanups.push(() => mint.offServer(`${prefix}dummy`, receiveDummy));
    const finishExit = (notify = true) => {
        if (!exitAttempt) return;
        const previous = exitAttempt;
        exitAttempt = undefined;
        if (notify && !disposed && previous.vehicle.valid) {
            mint.emitServer(`${prefix}vehicle:startExit`, previous.vehicle, previous.seat - 1, false);
        }
        syncStateTick();
    };
    function pollState() {
        if (disposed) return;
        const player = mint.Player.local;
        if (exitAttempt && (!player?.valid || player.vehicle !== exitAttempt.vehicle
            || player.seat !== exitAttempt.seat || !player.isLeavingVehicle)) finishExit();
        if (events.has('playerResurrect')) {
            const dead = player?.valid ? player.isDead : undefined;
            const resurrected = wasDead === true && dead === false;
            wasDead = dead;
            if (resurrected) events.call('playerResurrect');
        }
    }
    function syncStateTick() {
        if (!events.has('playerResurrect')) wasDead = undefined;
        const needed = !disposed && !disableFrameLoops && (exitAttempt || events.has('playerResurrect'));
        if (needed && stateTick === undefined) stateTick = mint.everyTick(pollState);
        else if (!needed && stateTick !== undefined) {
            mint.clearEveryTick(stateTick);
            stateTick = undefined;
        }
    }
    const game = createGameApi(natives, entities.unwrap, (callback, ms) => mint.setTimeout(callback, ms), mint,
        handle => {
            for (const name of ['players', 'vehicles', 'objects', 'peds']) {
                const entity = entities.pools[name].atHandle(handle);
                if (entity) return entity;
            }
        }, warn, options.missionTrains);
    Object.defineProperty(game.controls, 'useDefaultVehicleEntering', {
        enumerable: true,
        get() { ensureActive(); return defaultVehicleEntering; },
        set(value) {
            ensureActive();
            if (typeof value !== 'boolean') throw new TypeError('useDefaultVehicleEntering must be boolean');
            if (value === defaultVehicleEntering) return;
            defaultVehicleEntering = value;
            syncRenderTick();
        },
    });
    const nametagRenderer = createNametags(mint, natives, entities, game, ensureActive, syncRenderTick);
    const raycasting = createRaycasting(natives, entities, ensureActive, mint);
    if (!disableFrameLoops) labelOcclusion = createLabelOcclusion(mint, entities, raycasting, labelLos);
    else mint.logWarning('RAGE FPS diagnostic: continuous bridge frame loops and gamemode render are disabled');
    const cameras = createCameras(game);
    cleanups.push(() => cameras.dispose());
    const remote = (name, ...args) => {
        if (typeof name === 'string' && !name.startsWith(prefix) && !builtinEvents.has(name)) {
            events.call(name, ...entities.fromHost(args));
        }
    };
    mint.onServer(remote);
    cleanups.push(() => mint.offServer(remote));
    const invoke = (hash, ...args) => game.invoke(hash, ...args);
    mint.onServer(`${prefix}invoke`, invoke);
    cleanups.push(() => mint.offServer(`${prefix}invoke`, invoke));
    const notify = message => {
        if (typeof message !== 'string' || message.includes('\0')) throw new TypeError('Invalid notification text');
        game.graphics.notify(message);
    };
    mint.onServer(`${prefix}notify`, notify);
    cleanups.push(() => mint.offServer(`${prefix}notify`, notify));
    cleanups.push(createWorldClient(mint, natives));
    cleanups.push(bindEntityAlpha(mint, natives, listen));
    function sendStreamEvent(name, ...args) {
        // MiNT can drain the remote stream after invalidating the local player, before disconnect.
        if (!mint.Player.local?.valid) return;
        try {
            if (mint.emitServer(prefix + name, ...args) === false) {
                mint.logError(`RAGE ${name} notification was rejected by MiNT`);
            }
        } catch (error) {
            mint.logError(`RAGE ${name} notification failed: ${error?.message ?? error}`);
        }
    }
    function reportPlayerStream(player, entering) {
        if (disposed || !ready || !(player instanceof mint.Player) || player === mint.Player.local) return;
        const previous = streamedPlayers.get(player);
        if (entering) {
            if (!player.valid || previous !== undefined) return;
            const id = player.remoteID;
            if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) return;
            streamedPlayers.set(player, id);
            sendStreamEvent('player:stream', id, true);
        } else if (previous !== undefined) {
            streamedPlayers.delete(player);
            // The GTA handle or host state may already be gone; retain only the network id.
            sendStreamEvent('player:stream', previous, false);
        }
    }
    listen('gameEntityCreate', entity => reportPlayerStream(entity, true));
    listen('gameEntityDestroy', entity => reportPlayerStream(entity, false));
    listen('baseObjectRemove', entity => reportPlayerStream(entity, false));
    cleanups.push(() => streamedPlayers.clear());
    const readyAck = () => {
        if (!disposed && !ready) {
            ready = true;
            streamedPlayers.clear();
            sendStreamEvent('player:stream:reset');
            for (const player of mint.Player.streamedIn ?? []) reportPlayerStream(player, true);
            for (const [name, ...args] of pendingRemoteEvents.splice(0)) {
                if (disposed || !ready) break;
                try {
                    if (mint.emitServer(name, ...args) === false) {
                        mint.logError(`RAGE callRemote startup event '${name}' was rejected by MiNT`);
                    }
                } catch (error) {
                    mint.logError(`RAGE callRemote startup event '${name}' failed: ${error?.message ?? error}`);
                }
            }
            events.call('playerReady');
        }
    };
    mint.onServer(`${prefix}ready`, readyAck);
    cleanups.push(() => mint.offServer(`${prefix}ready`, readyAck));
    const requestReady = () => {
        if (!disposed && !ready && mint.Player.local?.valid) mint.emitServer(`${prefix}ready`);
    };
    listen('resourceStart', requestReady);
    listen('connectionComplete', requestReady);
    listen('spawned', requestReady);
    const readyTimer = mint.setTimeout(requestReady, 0);
    cleanups.push(() => mint.clearTimeout(readyTimer));
    const joinedPlayers = new Map();
    const pendingJoins = new Map();
    const joinPlayer = id => {
        const player = entities.unwrap(entities.pools.players.atRemoteId(id));
        if (!player || player === mint.Player.local) return;
        const previous = joinedPlayers.get(id);
        if (previous && previous !== player) return; // Wait for the old membership's ordered quit relay.
        const initial = pendingJoins.get(id);
        pendingJoins.delete(id);
        if (previous === player) return;
        joinedPlayers.set(id, player);
        if (!initial) events.call('playerJoin', entities.wrap(player));
    };
    const lifecycle = (name, callback) => {
        mint.onServer(`${prefix}lifecycle:${name}`, callback);
        cleanups.push(() => mint.offServer(`${prefix}lifecycle:${name}`, callback));
    };
    lifecycle('join', (id, initial = false) => {
        id = uint32(id);
        if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff || typeof initial !== 'boolean'
            || id === mint.Player.local?.remoteID) return;
        if (!pendingJoins.has(id) && pendingJoins.size >= 4096) throw new RangeError('Pending player join limit exceeded');
        pendingJoins.set(id, pendingJoins.get(id) === false ? false : initial);
        joinPlayer(id);
    });
    lifecycle('quit', (id, snapshot) => {
        id = uint32(id);
        if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) return;
        const player = joinedPlayers.get(id);
        if (!player) { pendingJoins.delete(id); return; }
        joinedPlayers.delete(id);
        streamedPlayers.delete(player);
        if (snapshot && typeof snapshot === 'object') playerSnapshots.set(player, disconnectSnapshot(snapshot));
        try { events.call('playerQuit', entities.wrap(player)); }
        finally { if (pendingJoins.has(id)) joinPlayer(id); }
    });
    lifecycle('death', (reason, killer) => {
        reason = uint32(reason);
        if (!mint.Player.local?.valid || !Number.isInteger(reason) || reason < 0 || reason > 0xffffffff) return;
        if (killer !== null && !(killer instanceof mint.Player)) return;
        events.call('playerDeath', entities.wrap(mint.Player.local), reason, killer?.valid ? entities.wrap(killer) : null);
    });
    listen('baseObjectCreate', entity => {
        if (entity === mint.Player.local) requestReady();
        if (entity instanceof mint.Player && pendingJoins.has(entity.remoteID)) joinPlayer(entity.remoteID);
    });
    listen('disconnect', () => {
        ready = false;
        pendingRpc.cancel(null, undefined, 'cancelled on disconnect');
        streamedPlayers.clear();
        pendingRemoteEvents.length = 0;
        joinedPlayers.clear();
        pendingJoins.clear();
        wasDead = undefined;
        clickGeneration++;
        clickQueue = Promise.resolve();
        finishExit(false);
        dummies.clear();
    });
    // MiNT uses 1 for the driver. RAGE client events use the GTA seat index (-1).
    // The server exit relay above and below keeps its zero-based wire contract.
    const eventSeat = seat => seat - 2;
    function streamArguments(entity) {
        const wrapped = entities.wrap(entity);
        return wrapped?.type === 'object' && !wrapped.notifyStreaming ? null : [wrapped];
    }
    const mappings = {
        consoleCommand: ['consoleCommand', (name, ...args) => [[name, ...args].join(' ')]],
        spawned: ['playerSpawn', () => []],
        waypointCreated: ['playerCreateWaypoint', position => [new Vector3(position)]],
        waypointRemoved: ['playerRemoveWaypoint', () => []],
        waypointReached: ['playerReachWaypoint', () => [entities.wrap(mint.Player.local)]],
        enteredVehicle: ['playerEnterVehicle', (vehicle, seat) => { finishExit(); return [entities.wrap(vehicle), eventSeat(seat)]; }],
        leftVehicle: ['playerLeaveVehicle', (vehicle, seat) => { finishExit(); return [entities.wrap(vehicle), eventSeat(seat)]; }],
        startEnteringVehicle: ['playerStartEnterVehicle', (vehicle, seat, player) =>
            player === mint.Player.local ? [entities.wrap(vehicle), eventSeat(seat)] : null],
        playerWeaponChange: ['playerWeaponChange', (oldWeapon, newWeapon) => [oldWeapon, newWeapon]],
        playerStartTalking: ['playerStartTalking', player => [entities.wrap(player)]],
        playerStopTalking: ['playerStopTalking', player => [entities.wrap(player)]],
        gameEntityCreate: ['entityStreamIn', streamArguments],
        gameEntityDestroy: ['entityStreamOut', streamArguments],
        baseObjectCreate: ['entityCreated', entity => [entities.wrap(entity)]],
        baseObjectRemove: ['entityDestroyed', entity => [entities.wrap(entity)]],
    };
    listen('startLeavingVehicle', (vehicle, seat, player) => {
        if (player !== mint.Player.local || !vehicle?.valid) return;
        if (exitAttempt && (exitAttempt.vehicle !== vehicle || exitAttempt.seat !== seat)) finishExit();
        if (!exitAttempt) {
            exitAttempt = { vehicle, seat };
            mint.emitServer(`${prefix}vehicle:startExit`, vehicle, seat - 1, true);
            syncStateTick();
        }
        return events.call('playerStartExitVehicle', entities.wrap(vehicle), eventSeat(seat));
    });
    listen('netOwnerChange', (entity, owner) => {
        const wrapped = entities.wrap(entity);
        if (wrapped) events.call('entityControllerChange', wrapped, owner ? entities.wrap(owner) : null);
    });
    for (const [hostName, [rageName, convert]] of Object.entries(mappings)) {
        listen(hostName, (...args) => {
            const values = convert(...args);
            if (values && !values.includes(null)) return events.call(rageName, ...values);
        });
    }
    for (const [hostName, action] of [['entityEnterColshape', 'Enter'], ['entityLeaveColshape', 'Exit']]) {
        listen(hostName, (shape, entity) => {
            if (entity !== mint.Player.local) return;
            const wrapped = entities.wrap(shape);
            if (wrapped) events.call(`player${action}${wrapped.type === 'checkpoint' ? 'Checkpoint' : 'Colshape'}`, wrapped);
        });
    }
    for (const name of ['syncedMetaChange', 'streamSyncedMetaChange']) {
        listen(name, (entity, key, value, oldValue) => {
            for (const handler of dataHandlers.get(key) ?? []) {
                invokeCallback(`data:${key}`, handler, entities.wrap(entity), entities.fromHost(value), entities.fromHost(oldValue));
            }
        });
    }
    listen('localMetaChange', (key, value, oldValue) => {
        const player = entities.wrap(mint.Player.local);
        if (!player) return;
        for (const handler of dataHandlers.get(key) ?? []) {
            invokeCallback(`data:${key}`, handler, player, entities.fromHost(value), entities.fromHost(oldValue));
        }
    });

    const keyCode = key => {
        if (!Number.isInteger(key) || key < 0 || key > 255) throw new TypeError('Expected key code 0..255');
        return key;
    };
    const keys = {
        bind(key, down, handler) {
            ensureActive();
            if (typeof down !== 'boolean' || typeof handler !== 'function') throw new TypeError('Invalid key binding');
            // Legacy binders pass parseInt(emptySlot) when the user has no key assigned.
            if (Number.isNaN(key)) {
                warn('mp.keys.bind', 'Skipped an unassigned key (NaN). Bind a key code from 0 to 255.');
                return;
            }
            keyCode(key);
            const name = `${key}:${down}`;
            if (!keyHandlers.has(name)) keyHandlers.set(name, new Set());
            keyHandlers.get(name).add(handler);
        },
        unbind(key, down, handler) {
            if (Number.isNaN(key)) return;
            const name = `${keyCode(key)}:${down}`;
            if (handler) keyHandlers.get(name)?.delete(handler);
            else keyHandlers.delete(name);
        },
        isDown: key => mint.isKeyDown(keyCode(key)),
        isUp: key => !mint.isKeyDown(keyCode(key)),
    };
    for (const [name, down] of [['keydown', true], ['keyup', false]]) {
        listen(name, key => {
            for (const handler of [...(keyHandlers.get(`${key}:${down}`) ?? [])]) invokeCallback(`key:${key}:${down}`, handler);
            if (!events.has('click') || (key !== 1 && key !== 2) || !mint.isCursorVisible()) return;
            const absolute = mint.getCursorPos(false);
            const relative = mint.getCursorPos(true);
            const generation = clickGeneration;
            const handlers = events.getAllOf('click');
            // Launch at the input event's camera snapshot; preserve down/up order when rays finish out of order.
            const ray = mint.raycastFromScreen(absolute.x, absolute.y);
            const result = Promise.resolve(ray).then(value => ({ value }), error => ({ error }));
            clickQueue = clickQueue.then(() => result).then(({ value, error }) => {
                if (disposed || generation !== clickGeneration) return;
                if (error) throw error;
                const args = [absolute.x, absolute.y, down ? 'down' : 'up', key === 1 ? 'left' : 'right',
                    relative.x, relative.y, new Vector3(value.position), value.entity];
                for (const handler of handlers) if (events.getAllOf('click').includes(handler)) invokeCallback('click', handler, ...args);
            }).catch(error => { if (!disposed) mint.logError(`RAGE click: ${error?.message ?? error}`); });
        });
    }
    const cursor = {
        get visible() { return cursorVisible; },
        set visible(value) { this.show(true, value); },
        get position() { const pos = mint.getCursorPos(false); return [pos.x, pos.y]; },
        show(freezeControls, state) {
            ensureActive();
            if (typeof freezeControls !== 'boolean' || typeof state !== 'boolean') throw new TypeError('Expected booleans');
            if (cursorVisible !== state) mint.showCursor(state);
            cursorVisible = state;
            const freeze = state && freezeControls;
            if ((controlsFrozen || chatInputActive) !== (freeze || chatInputActive)) mint.toggleGameControls(!(freeze || chatInputActive));
            controlsFrozen = freeze;
        },
    };
    const chat = createChatClient(mint, events, { setInputActive(active) {
        const previous = controlsFrozen || chatInputActive;
        chatInputActive = active;
        if (previous !== (controlsFrozen || chatInputActive)) mint.toggleGameControls(!(controlsFrozen || chatInputActive));
    } });
    cleanups.push(createPlatformClient(mint, natives, game, chat, entities));
    const captures = new Map();
    const browsers = createBrowsers(mint, events, ensureActive, (name, args) => {
        const handler = procs.get(eventName(name));
        if (!handler) throw new Error(`Unknown client procedure: ${name}`);
        return handler(...args);
    }, packageRoot, chat, captures, options.browserPages);
    let storageData;
    const storage = {
        sessionData: {},
        get data() { return storageData ??= mint.LocalStorage.get(`${prefix}storage`) ?? {}; },
        flush() {
            mint.LocalStorage.set(`${prefix}storage`, this.data);
            mint.LocalStorage.save();
        },
    };
    const flushStorage = () => {
        if (storageData === undefined) return;
        try { storage.flush(); }
        catch (error) { mint.logError(`RAGE storage save failed: ${error?.message ?? error}`); }
    };
    listen('disconnect', flushStorage);
    function voiceWarning(name) {
        ensureActive();
        warn('mp.voiceChat.' + name, voiceMigrations[name]);
    }
    const mp = {
        ...entities.pools, Player: entities.Player, dummies: dummies.pool, Vector3, events, game, cameras, keys, browsers, storage,
        version: Object.freeze({ core: mint.version }),
        nametags: nametagRenderer.api, raycasting,
        system: {
            get isFocused() { ensureActive(); return mint.isGameFocused(); },
            get isFullscreen() { ensureActive(); return mint.isFullScreen(); },
        },
        discord: {
            update(details, state) { ensureActive(); mint.Discord.setRichPresence(details, state); },
            clear() { ensureActive(); mint.Discord.clearRichPresence(); },
        },
        // Some client libraries store the function and invoke it without a receiver.
        _events: Object.freeze({ add: events.add.bind(events), remove: events.remove.bind(events) }),
        ...(options.clientJoaat === false ? {} : {
            joaat: value => Array.isArray(value) ? value.map(mint.hash) : mint.hash(value),
        }),
        gui: {
            chat: chat.api, cursor, execute: code => chat.execute(encodeBrowserSource(code)),
            get isGpuRenderingEnabled() { return mint.WebView.gpuAccelerationActive; },
            takeScreenshot(name, type, quality, compressionQuality) {
                ensureActive();
                if (typeof name !== 'string' || name.length > 128 || name.includes('..')
                    || !/^[a-z0-9_-][a-z0-9_.-]*\.(?:jpe?g|png|bmp)$/i.test(name)) {
                    throw new TypeError('Expected a simple JPG, JPEG, PNG or BMP name without a path (max 128 bytes)');
                }
                const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
                if (type !== (extension === 'bmp' ? 2 : extension === 'png' ? 1 : 0)) {
                    throw new TypeError('Screenshot type must match the file extension (0 JPG, 1 PNG, 2 BMP)');
                }
                for (const value of [quality, compressionQuality]) {
                    if (!Number.isInteger(value) || value < 0 || value > 100) {
                        throw new RangeError('Screenshot quality and compressionQuality must be integers from 0 to 100');
                    }
                }
                if (typeof mint.takeWebViewScreenshot !== 'function') {
                    return unsupported('mp.gui.takeScreenshot', 'requires a MiNT client with takeWebViewScreenshot');
                }
                if (compressionQuality !== 0) {
                    warn('mp.gui.takeScreenshot', 'MiNT uses the system encoder compression level. Only JPEG quality is configurable.');
                }
                const capture = type === 0 ? mint.takeWebViewScreenshot(name, quality) : mint.takeWebViewScreenshot(name);
                const url = 'http://screenshots/' + name;
                captures.set(url, capture);
                const clear = () => { if (captures.get(url) === capture) captures.delete(url); };
                capture.then(clear, clear);
                // RAGE callers may ignore the return value. Keep the rejection observable for callers using await.
                capture.catch(error => {
                    if (!disposed) mint.logError(`RAGE mp.gui.takeScreenshot: ${error?.message ?? error}`);
                });
                return capture;
            },
        },
        voiceChat: {
            get minVad() { voiceWarning('minVad'); },
            set minVad(value) { voiceWarning('minVad'); },
            get lastVad() { voiceWarning('lastVad'); },
            getPreprocessingParam(param) { voiceWarning('getPreprocessingParam'); },
            setPreprocessingParam(param, value) { voiceWarning('setPreprocessingParam'); },
            cleanupAndReload(input, output, processing) {
                ensureActive();
                if (arguments.length !== 3 || input !== true || output !== true || processing !== true) {
                    return unsupported('partial voice reload', 'use cleanupAndReload(true, true, true)');
                }
                const voice = mint.Voice;
                if (!voice || typeof mint.getVoiceConnectionState !== 'function'
                    || mint.VoiceConnectionState?.Connected === undefined || !('inputDevice' in voice)) {
                    warn('mp.voiceChat.cleanupAndReload', 'Reload skipped. MiNT Voice device controls are unavailable.');
                    return false;
                }
                try {
                    if (mint.getVoiceConnectionState() !== mint.VoiceConnectionState.Connected) {
                        warn('mp.voiceChat.cleanupAndReload', 'Reload skipped. Wait until the voice session is connected.');
                        return false;
                    }
                    // MiNT reopens both endpoints asynchronously on a single device selection.
                    const capture = voice.inputDevice;
                    voice.inputDevice = capture;
                } catch {
                    warn('mp.voiceChat.cleanupAndReload.device', 'Reload was not queued. Check the selected audio devices.');
                    return false;
                }
            },
            get isAllowed() {
                ensureActive();
                const allowed = mint.Voice?.inputAvailable;
                if (typeof allowed !== 'boolean') return unsupported('voiceChat.isAllowed', 'requires MiNT Voice.inputAvailable');
                return allowed;
            },
            get muted() { return mint.Voice.muteInput; },
            set muted(value) {
                ensureActive();
                if (typeof value !== 'boolean') throw new TypeError('Voice mute must be boolean');
                mint.Voice.muteInput = value;
            },
            get defaultVolume() { return mint.Voice.outputVolume / 100; },
            set defaultVolume(value) {
                ensureActive();
                if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError('Voice volume must be 0..1');
                mint.Voice.outputVolume = Math.round(value * 100);
            },
        },
        console: {
            logInfo: (...args) => mint.log(...args),
            logWarning: (...args) => mint.logWarning(...args),
            logError: (...args) => mint.logError(...args),
            logFatal: (...args) => mint.logError(...args),
        },
        dispose() {
            if (disposed) return;
            try { dummies.clear(); }
            catch (error) { mint.logError(`RAGE dummy cleanup: ${error?.message ?? error}`); }
            disposed = true;
            pendingRpc.dispose();
            pendingRemoteEvents.length = 0;
            captures.clear();
            finishExit(false);
            joinedPlayers.clear();
            pendingJoins.clear();
            const release = callback => {
                try { callback(); }
                catch (error) { mint.logError(`RAGE bridge cleanup: ${error?.message ?? error}`); }
            };
            release(() => labelOcclusion?.dispose());
            release(() => raycasting.dispose());
            release(() => nametagRenderer.dispose());
            release(() => chat.dispose());
            release(() => dummies.dispose());
            release(() => events.reset());
            for (const name of [...procs.keys()]) release(() => events.removeProc(name));
            for (const browser of browsers.toArray()) release(() => browser.destroy());
            if (cursorVisible) release(() => mint.showCursor(false));
            if (controlsFrozen) release(() => mint.toggleGameControls(true));
            cursorVisible = controlsFrozen = false;
            for (const cleanup of cleanups.splice(0).reverse()) release(cleanup);
            keyHandlers.clear();
            dataHandlers.clear();
            release(() => entities.dispose());
            release(() => game.dispose());
            flushStorage();
        },
    };
    listen('resourceStop', () => mp.dispose());
    return mp;
}

function encodeBrowserSource(code) {
    if (typeof code !== 'string') throw new TypeError('Expected JavaScript source');
    const chunks = [];
    let chunk = '', chunkBytes = 0, totalBytes = 0;
    for (const character of code) {
        const point = character.codePointAt(0);
        const bytes = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
        totalBytes += bytes;
        // Reserve framing space below the 64 KiB WebView event budget.
        if (totalBytes > 60 * 1024) throw new RangeError('Browser execute source exceeds 60 KiB UTF-8');
        if (chunkBytes + bytes > 16 * 1024) {
            chunks.push(chunk);
            chunk = '';
            chunkBytes = 0;
        }
        chunk += character;
        chunkBytes += bytes;
    }
    chunks.push(chunk);
    return chunks.length === 1 ? code : chunks;
}

function createBrowsers(mint, events, ensureActive, invokeClientProc, packageRoot, chat, captures, browserPages) {
    const browsers = new Map();
    const imagePage = 'http://resource/screenshot/index.html';
    const isCapture = url => /^http:\/\/screenshots\/[\w-][\w.-]*\.(?:png|jpe?g|bmp)$/iu.test(url)
        && !url.includes('..') && url.length <= 147;
    let nextId = 0;
    const normalizeUrl = value => {
        if (typeof value !== 'string' || !value) throw new TypeError('Expected browser URL');
        if (browserPages && Object.hasOwn(browserPages, value)) value = 'package://' + browserPages[value];
        const httpPackage = value.startsWith('http://package/');
        if (!httpPackage && !value.startsWith('package://')) return value;
        const path = httpPackage ? value.slice(15).replace(/\/+/g, '/') : value.slice(10);
        if (!path || /[\\?#]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
            throw new TypeError('Invalid package:// resource path');
        }
        return `http://resource/${packageRoot ? packageRoot + '/' : ''}${path}`;
    };
    const pool = {
        get length() { return browsers.size; },
        get size() { return browsers.size; },
        at: id => browsers.get(id) ?? null,
        exists: browser => typeof browser === 'number' ? browsers.has(browser) : !!browser && browsers.get(browser.id) === browser,
        toArray: () => [...browsers.values()],
        toArrayFast: () => [...browsers.values()],
        forEach(callback) { pool.toArray().forEach(callback); },
        forEachFast(callback) { pool.forEach(callback); },
        apply(callback, ...args) { for (const browser of pool.toArray()) callback(browser, ...args); },
        [Symbol.iterator]() { return pool.toArray()[Symbol.iterator](); },
        new(url) { return create(url); },
        newHeadless(url, width, height, forceFlip = false) {
            if (forceFlip !== false) {
                return unsupported('headless browser forceFlip', 'use false and draw the runtime texture through headlessTextureDict/headlessTextureName');
            }
            if (![width, height].every(value => Number.isInteger(value) && value >= 1 && value <= 2048)) {
                throw new RangeError('Headless browser dimensions must be 1..2048');
            }
            return create(url, { output: 'runtimeTexture', size: { x: width, y: height } });
        },
    };
    function create(url, options) {
        ensureActive();
        const requested = normalizeUrl(url);
        let image = isCapture(requested) ? requested : undefined;
        let capture = captures.get(image);
        let imageRequest = 0;
        const initial = image ? imagePage : requested;
        const view = new mint.WebView(options ? { ...options, url: initial } : initial);
        const id = nextId++;
        const queued = [];
        let loaded = false;
        let destroyed = false;
        let pageSession;
        const check = () => {
            ensureActive();
            if (destroyed) throw new Error('Browser has been destroyed');
        };
        const send = (name, ...args) => {
            check();
            if (loaded) view.emit(name, ...args);
            else queued.push([name, ...args]);
        };
        const rpc = createBrowserRpc((kind, ...args) => send(`${prefix}browser:rpc:${kind}`, ...args),
            invokeClientProc, { setTimeout: (cb, ms) => mint.setTimeout(cb, ms), clearTimeout: id => mint.clearTimeout(id) });
        const navigating = () => { ++imageRequest; loaded = false; queued.length = 0; rpc.reset(); chat.onReload(browser); };
        const localChatPage = () => !image && typeof view.url === 'string' && view.url.startsWith('http://resource/');
        const runScript = payload => send(`${prefix}browser:exec`, payload);
        const browser = {
            id, type: 'browser',
            markAsChat() {
                check();
                if (options || !localChatPage()) throw new Error('Chat requires a local, non-headless resource browser');
                chat.mark(browser, loaded, runScript, localChatPage);
            },
            get valid() { return !destroyed && view.valid; },
            get url() { return image ?? view.url; },
            set url(value) {
                check();
                const next = normalizeUrl(value);
                const photo = isCapture(next) ? next : undefined;
                if (image && photo) view.reload(true);
                else view.url = photo ? imagePage : next;
                image = photo;
                capture = captures.get(photo);
                chat.unmark(browser);
                navigating();
            },
            get headlessTextureDict() { return view.textureDict; },
            get headlessTextureName() { return view.textureName; },
            get active() { return view.isVisible; },
            set active(value) { check(); view.isVisible = value; },
            get inputEnabled() { return view.focused; },
            set inputEnabled(value) { check(); if (value) view.focus(); else view.unfocus(); },
            execute(code) { runScript(encodeBrowserSource(code)); },
            executeCached(code) {
                // ponytail: same behavior without compilation caching; add caching only if profiling needs it.
                this.execute(code);
            },
            call(name, ...args) { send(`${prefix}browser:call`, eventName(name, true), ...args); },
            reload(ignoreCache = false) { check(); view.reload(ignoreCache); navigating(); },
            sendMouseMoveEvent(x, y) { check(); if (!view.sendMouseMove(x, y)) return unsupported('browser manual mouse input on this output'); },
            sendMouseClickEvent(button, x, y, isUp) {
                check();
                if (!Number.isInteger(button) || button < 0 || button > 2 || typeof isUp !== 'boolean') {
                    throw new TypeError('Expected mouse button 0..2 and boolean isUp');
                }
                this.sendMouseMoveEvent(x, y);
                if (!view.sendMouseButton(['left', 'middle', 'right'][button], !isUp)) return unsupported('browser mouse click');
            },
            destroy() {
                if (destroyed) return;
                destroyed = true;
                browsers.delete(id);
                chat.unmark(browser);
                queued.length = 0;
                rpc.dispose();
                view.off(`${prefix}browser:ready`, onReady);
                view.off(`${prefix}image:open`, onImageOpen);
                view.off(`${prefix}image:result`, onImageResult);
                view.off(`${prefix}browser:event`, onEvent);
                view.off(`${prefix}browser:focus`, onFocus);
                view.off(`${prefix}browser:typing`, onTyping);
                view.off(`${prefix}browser:chat`, onChat);
                view.off(`${prefix}browser:command`, onCommand);
                view.off(`${prefix}browser:rpc:request`, rpc.receiveRequest);
                view.off(`${prefix}browser:rpc:response`, rpc.receiveResponse);
                view.off('loadStart', onLoadStart);
                view.off('loadError', onLoadError);
                view.destroy();
                events.call('browserDestroyed', browser);
            },
            callProc(name, ...args) { check(); return rpc.call(eventName(name, true), ...args); },
        };
        // MiNT serves screenshots only as subresources of this resource's own main frame.
        // A JPEG cannot perform the normal HTML bootstrap. Wait for capture AND image load.
        const onImageOpen = async () => {
            if (destroyed || !image || view.url !== imagePage) return;
            const current = ++imageRequest;
            try {
                if (capture) await capture;
                if (!destroyed && current === imageRequest && view.url === imagePage) {
                    view.emit(prefix + 'image:show', current, image);
                }
            } catch {
                if (!destroyed && current === imageRequest) onLoadError();
            }
        };
        const onImageResult = (request, success) => {
            if (destroyed || !image || view.url !== imagePage || request !== imageRequest || !request) return;
            ++imageRequest;
            if (success !== true) return onLoadError();
            loaded = true;
            queued.length = 0;
            events.call('browserDomReady', browser);
        };
        const onReady = session => {
            if (destroyed || image) return;
            if (loaded && pageSession !== session) navigating();
            pageSession = session;
            loaded = true;
            if (localChatPage()) chat.onReady(browser);
            else chat.unmark(browser);
            for (const args of queued.splice(0)) {
                if (args[0] === `${prefix}browser:rpc:request` && !rpc.hasPending(args[1])) continue;
                view.emit(...args);
            }
            events.call('browserDomReady', browser);
        };
        const onEvent = (name, ...args) => {
            eventName(name);
            if (builtinEvents.has(name)) throw new Error('Browser cannot emit engine events');
            events.call(name, ...args);
        };
        const onFocus = value => {
            if (typeof value !== 'boolean') throw new TypeError('CEF focus must be a boolean');
            browser.inputEnabled = value;
        };
        const onTyping = value => { check(); chat.setTyping(browser, value); };
        const onChat = value => { check(); chat.submit(value, false); };
        const onCommand = value => { check(); chat.submit(value, true); };
        const onLoadStart = () => {
            if (destroyed) return;
            if (!localChatPage()) chat.unmark(browser);
            // Preserve work queued before the very first document becomes ready.
            if (loaded) navigating();
        };
        const onLoadError = () => {
            if (destroyed) return;
            chat.unmark(browser);
            navigating();
            events.call('browserLoadingFailed', browser);
        };
        view.on(`${prefix}browser:ready`, onReady);
        view.on(`${prefix}image:open`, onImageOpen);
        view.on(`${prefix}image:result`, onImageResult);
        view.on(`${prefix}browser:event`, onEvent);
        view.on(`${prefix}browser:focus`, onFocus);
        view.on(`${prefix}browser:typing`, onTyping);
        view.on(`${prefix}browser:chat`, onChat);
        view.on(`${prefix}browser:command`, onCommand);
        view.on(`${prefix}browser:rpc:request`, rpc.receiveRequest);
        view.on(`${prefix}browser:rpc:response`, rpc.receiveResponse);
        view.on('loadStart', onLoadStart);
        view.on('loadError', onLoadError);
        browsers.set(id, browser);
        events.call('browserCreated', browser);
        return browser;
    }
    return pool;
}
