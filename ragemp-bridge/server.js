import { EventHub, Vector3, unsupported, assertSupportedEvent, createPendingRpc, eventSubscription, createMigrationWarnings } from './shared.js';
import { createEntities } from './entities.js';
import { normalizeNativeHash } from './invoker.js';
import { createWorldServer } from './world-server.js';
import { createVoiceServer } from './voice-server.js';
import { createDummies } from './dummies.js';

const prefix = 'mint:ragemp:';
const unavailableEvents = new Set([
    'playerCreateWaypoint', 'playerReachWaypoint', 'playerEnterPickup',
]);
const builtinEvents = new Set([
    ...unavailableEvents, 'playerJoin', 'playerQuit', 'playerReady', 'playerDeath', 'playerSpawn',
    'playerChat', 'playerCommand', 'playerEnterVehicle', 'playerStartEnterVehicle', 'playerExitVehicle',
    'playerWeaponChange', 'playerEnterColshape', 'playerExitColshape', 'playerEnterCheckpoint',
    'playerExitCheckpoint', 'entityCreated', 'entityDestroyed', 'vehicleHornToggle', 'vehicleSirenToggle',
    'packagesLoaded', 'serverShutdown', 'incomingConnection', 'playerPickup',
    'playerStartExitVehicle', 'playerStreamIn', 'playerStreamOut', 'entityModelChange', 'playerDamage', 'vehicleDamage',
    'trailerAttached', 'trailerDetached', 'vehicleDeath',
]);

function validateName(name) {
    if (typeof name !== 'string' || !name || name.includes('\0') || Buffer.byteLength(name) > 128) {
        throw new TypeError('Event name must contain 1..128 UTF-8 bytes without NUL');
    }
    if (name.startsWith(prefix)) throw new Error(`The event prefix ${prefix} is reserved by the MiNT bridge`);
}

function checkName(name) {
    validateName(name);
    assertSupportedEvent(name, true);
}

function checkRemoteName(name) {
    checkName(name);
    if (builtinEvents.has(name)) throw new Error(`Built-in event ${name} cannot be sent as a custom remote event`);
}

function remotePolicy(policy) {
    if (policy === undefined) return null;
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)
        || Object.keys(policy).some(key => !['events', 'procedures', 'authorize'].includes(key)))
        throw new TypeError('Expected a remote policy with events, procedures and optional authorize');
    const names = (list = []) => {
        if (!Array.isArray(list)) throw new TypeError('Remote names must be an array');
        for (const name of list) checkRemoteName(name);
        return new Set(list);
    };
    const { authorize } = policy;
    if (authorize !== undefined && typeof authorize !== 'function') throw new TypeError('Expected a remote authorization callback');
    return { events: names(policy.events), procedures: names(policy.procedures), authorize };
}

export function createServerBridge(mint, { remote } = {}) {
    const policy = remotePolicy(remote);
    const warn = createMigrationWarnings(mint, 'server');
    const reportAsyncError = (name, error) => mint.logError(`RAGE async event '${name}': ${error?.stack ?? error}`);
    const hub = new EventHub(reportAsyncError);
    const local = new EventHub(reportAsyncError);
    const data = new EventHub(reportAsyncError);
    const commands = new Map();
    const procedures = new Map();
    const pendingRpc = createPendingRpc();
    const remoteListeners = new Map();
    const hostListeners = [];
    const internalListeners = [];
    const readyPlayers = new WeakSet();
    const snapshots = new WeakMap();
    const exitStates = new WeakMap();
    const playerStreams = new Map();
    const chatLastAction = new Map();
    let disposed = false;
    let connectionListener;
    let dummies;

    function active() {
        if (disposed) throw new Error('MiNT RAGE server bridge has been disposed');
    }

    function send(player, event, args) {
        active();
        if (!player?.valid) throw new Error('Cannot send an event to a disconnected player');
        return player.emit(event, ...entities.toHost(args));
    }

    const worldState = createWorldServer(mint, send, player => readyPlayers.has(player), active);
    const voice = createVoiceServer(mint, active);
    const entities = createEntities(mint, 'server', {
        checkCall(event) { active(); checkRemoteName(event); },
        convert: (value, incoming) => dummies?.convert(value, incoming),
        enableVoiceTo: voice.enableVoiceTo,
        disableVoiceTo: voice.disableVoiceTo,
        voiceListeners: voice.voiceListeners,
        getSnapshot: player => snapshots.get(player),
        outputChatBox: (player, message) => send(player, prefix + 'chat:message', [message]),
        notify(player, message) {
            if (typeof message !== 'string' || message.includes('\0') || Buffer.byteLength(message) > 4096) {
                throw new TypeError('Notification must be a string of up to 4096 UTF-8 bytes without NUL');
            }
            send(player, prefix + 'notify', [message]);
        },
        call(player, event, args) {
            checkRemoteName(event);
            if (!Array.isArray(args)) throw new TypeError('player.call requires an argument array');
            return send(player, event, args);
        },
        callUnreliable(player, event, args) {
            active();
            checkRemoteName(event);
            if (!player?.valid) throw new Error('Cannot send an event to a disconnected player');
            return mint.emitClientUnreliable(player, event, ...entities.toHost(args));
        },
        invoke: (player, hash, args) => send(player, prefix + 'invoke', [normalizeNativeHash(hash), ...args]),
        async callProc(player, event, args) {
            active();
            checkRemoteName(event);
            if (!player.valid) throw new Error('Cannot call a procedure on a disconnected player');
            const response = player.emitRpc(event, ...entities.toHost(args));
            return pendingRpc.track(player, event, response, entities.fromHost);
        },
        hasPendingRpc(player, name) {
            active();
            if (name !== undefined) checkRemoteName(name);
            return pendingRpc.has(player, name);
        },
        cancelPendingRpc(player, name) {
            active();
            if (name !== undefined) checkRemoteName(name);
            pendingRpc.cancel(player, name);
        },
    });
    dummies = createDummies('server', {
        active,
        toHost: entities.toHost,
        fromHost: entities.fromHost,
        players: () => mint.Player.all.filter(player => player.valid && readyPlayers.has(player)),
        send(player, operation, ...args) {
            active();
            if (!player.valid || !mint.emitClient(player, prefix + 'dummy', operation, ...entities.toHost(args))) {
                throw new Error('MiNT RAGE bridge: failed to send dummy catalog update');
            }
        },
        changed: (key, dummy, value, oldValue) => data.call(key, dummy, value, oldValue),
    });

    function broadcastLifecycle(name, player, args) {
        for (const observer of mint.Player.all) {
            if (observer !== player && observer.valid && readyPlayers.has(observer)) {
                send(observer, prefix + 'lifecycle:' + name, args);
            }
        }
    }

    function publicSnapshot(snapshot) {
        const result = {};
        if (!snapshot) return result;
        for (const key of ['name', 'dimension', 'model', 'health', 'maxHealth', 'armour', 'maxArmour',
            'currentWeapon', 'seat', 'vehicleId', 'interior', 'isDead']) {
            if (snapshot[key] !== undefined) result[key] = snapshot[key];
        }
        for (const key of ['position', 'rotation', 'velocity']) {
            if (snapshot[key]) {
                const { x, y, z } = snapshot[key];
                result[key] = { x, y, z };
            }
        }
        return result;
    }

    function on(name, handler) {
        mint.on(name, handler);
        hostListeners.push([name, handler]);
    }

    function onInternal(name, handler) {
        mint.onClient(prefix + name, handler);
        internalListeners.push([prefix + name, handler]);
    }

    function removeRemote(name) {
        const listener = remoteListeners.get(name);
        if (listener) mint.offClient(name, listener);
        remoteListeners.delete(name);
    }

    function removeConnectionListener() {
        if (connectionListener) mint.off('connectionQueueAdd', connectionListener);
        connectionListener = undefined;
    }

    function addConnectionListener() {
        if (connectionListener) return;
        connectionListener = info => {
            try {
                for (const handler of hub.getAllOf('incomingConnection')) {
                    // This is ordinary admission after BootGate, never boot authorization or a Player session.
                    // MiNT has no storefront/gameType. hwidHash is its own serial namespace.
                    const result = handler(info.ip, info.hwidHash, info.socialClubName, info.socialID, undefined);
                    if (result && typeof result.then === 'function') {
                        Promise.resolve(result).catch(() => {});
                        throw new TypeError('RAGE incomingConnection handlers must return synchronously');
                    }
                    if (result === true) {
                        info.decline('Connection rejected by incomingConnection');
                        return false;
                    }
                }
                info.accept();
            } catch (error) {
                info.decline('incomingConnection handler failed');
                throw error;
            }
        };
        mint.on('connectionQueueAdd', connectionListener);
    }

    function allowed(player, name, kind) {
        if (disposed || !player?.valid) return false;
        if (!policy) return true;
        if (!(player instanceof mint.Player) || !readyPlayers.has(player)) return false;
        if (!policy.authorize) return true;
        const result = policy.authorize(entities.wrap(player), name, kind);
        if (result && typeof result.then === 'function') {
            Promise.resolve(result).catch(error => reportAsyncError(name, error));
            throw new TypeError('Remote authorization must return a synchronous boolean');
        }
        return result === true;
    }

    function validateSubscription(name) {
        validateName(name);
        const rule = eventSubscription(name, 'server');
        if (rule) {
            warn(name, rule.message);
            return rule.mode !== 'stub';
        }
    }

    function addEvent(name, handler) {
        active();
        for (const [event, callback] of EventHub.entries(name, handler, validateSubscription)) {
            registerEvent(event, callback);
        }
    }

    function registerEvent(name, handler) {
        hub.add(name, handler);
        if (name === 'incomingConnection') addConnectionListener();
        if (!builtinEvents.has(name) && !remoteListeners.has(name) && (!policy || policy.events.has(name))) {
            const listener = (player, ...args) => {
                if (allowed(player, name, 'event')) hub.call(name, entities.wrap(player), ...entities.fromHost(args));
            };
            mint.onClient(name, listener);
            remoteListeners.set(name, listener);
        }
    }

    function removeEvent(name, handler) {
        if (Array.isArray(name)) {
            for (const event of name) removeEvent(event);
        } else if (name !== null && typeof name === 'object') {
            for (const [event, callback] of Object.entries(name)) removeEvent(event, callback);
        } else {
            hub.remove(name, handler);
            if (!hub.has(name)) removeRemote(name);
            if (name === 'incomingConnection' && !hub.has(name)) removeConnectionListener();
        }
    }

    const events = {
        add: addEvent,
        remove: removeEvent,
        call(name, ...args) { active(); checkName(name); return hub.call(name, ...args); },
        getAllOf: name => hub.getAllOf(name),
        get binded() { return Object.fromEntries(hub.names().map(name => [name, true])); },
        get bindedProc() { return Object.fromEntries([...procedures.keys()].map(name => [name, true])); },
        reset() {
            for (const name of remoteListeners.keys()) removeRemote(name);
            removeConnectionListener();
            hub.clear();
        },
        addLocal(name, handler) {
            active();
            local.add(name, handler, validateSubscription);
        },
        removeLocal: (name, handler) => local.remove(name, handler),
        callLocal(name, ...args) { active(); checkName(name); return local.call(name, ...args); },
        resetLocal: () => local.clear(),
        addProc(name, handler) {
            active();
            checkRemoteName(name);
            if (typeof handler !== 'function') throw new TypeError('Procedure requires a function');
            if (policy && !policy.procedures.has(name)) throw new Error(`Procedure is not in the remote policy: ${name}`);
            events.removeProc(name);
            const listener = async (player, ...args) => {
                if (!player?.valid) throw new Error('RPC source player is disconnected');
                if (!allowed(player, name, 'procedure')) throw new Error('RPC request denied');
                const result = await handler(entities.wrap(player), ...entities.fromHost(args));
                return result === undefined ? undefined : entities.toHost(result);
            };
            mint.onRpc(name, listener);
            procedures.set(name, listener);
        },
        removeProc(name) {
            const listener = procedures.get(name);
            if (listener) mint.offRpc(name, listener);
            procedures.delete(name);
        },
        addCommand(name, handler) {
            active();
            if (name !== null && typeof name === 'object') {
                for (const [command, callback] of Object.entries(name)) events.addCommand(command, callback);
                return;
            }
            if (typeof name !== 'string' || !name || /[\s/\0]/u.test(name) || typeof handler !== 'function') {
                throw new TypeError('Command requires a name without whitespace or slash and a function');
            }
            commands.set(name, handler);
        },
        removeCommand: name => commands.delete(name),
        addDataHandler(key, handler) { active(); data.add(key, handler); },
        removeDataHandler: (key, handler) => data.remove(key, handler),
    };

    on('playerConnect', player => {
        broadcastLifecycle('join', player, [player.id]);
        hub.call('playerJoin', entities.wrap(player));
    });
    on('playerDisconnect', (player, reason, snapshot) => {
        entities.finishSpawn(player, false);
        pendingRpc.cancel(player, undefined, 'cancelled on disconnect');
        if (snapshot) snapshots.set(player, snapshot);
        const wrapped = entities.wrap(player);
        if (snapshot) {
            // The native snapshot owns the authenticated name; only this bridge copy carries the RP alias.
            snapshot = { ...snapshot, name: wrapped.name };
            snapshots.set(player, snapshot);
        }
        readyPlayers.delete(player);
        playerStreams.delete(player);
        const observers = [];
        for (const [observer, streamed] of playerStreams) {
            if (streamed.get(player.id) !== player) continue;
            streamed.delete(player.id);
            if (streamed.size === 0) playerStreams.delete(observer);
            observers.push(observer);
        }
        dummies.forget(player);
        exitStates.delete(player);
        chatLastAction.delete(player);
        broadcastLifecycle('quit', player, [player.id, publicSnapshot(snapshot)]);
        voice.disconnect(player);
        for (const observer of observers) {
            if (observer.valid && readyPlayers.has(observer)) {
                hub.call('playerStreamOut', wrapped, entities.wrap(observer));
            }
        }
        // MiNT exposes a reason string, not RAGE's disconnect/timeout/kicked classification.
        hub.call('playerQuit', wrapped, 'disconnect', reason);
    });
    onInternal('ready', player => {
        if (!player?.valid) return;
        if (!readyPlayers.has(player)) {
            for (const other of mint.Player.all) {
                if (other !== player && other.valid) send(player, prefix + 'lifecycle:join', [other.id, true]);
            }
        }
        worldState.sync(player);
        dummies.sync(player);
        if (!readyPlayers.has(player)) {
            readyPlayers.add(player);
            hub.call('playerReady', entities.wrap(player));
        }
        if (player.valid) send(player, prefix + 'ready', []);
    });
    onInternal('player:stream:reset', (player, ...args) => {
        if (player instanceof mint.Player && player.valid && readyPlayers.has(player) && args.length === 0) {
            playerStreams.delete(player);
        }
    });
    onInternal('player:stream', (observer, ...args) => {
        if (!(observer instanceof mint.Player) || !observer.valid || !readyPlayers.has(observer)
            || args.length !== 2) return;
        const [id, entering] = args;
        if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff || id === observer.id
            || typeof entering !== 'boolean') return;
        let streamed = playerStreams.get(observer);
        let player;
        if (entering) {
            player = mint.Player.getByID(id);
            if (!(player instanceof mint.Player) || !player.valid || streamed?.get(id) === player) return;
            if (!streamed) playerStreams.set(observer, streamed = new Map());
            streamed.set(id, player);
        } else {
            player = streamed?.get(id);
            if (!player) return;
            streamed.delete(id);
            if (streamed.size === 0) playerStreams.delete(observer);
        }
        // The transport supplies the observer; only its own client stream is being reported.
        hub.call(entering ? 'playerStreamIn' : 'playerStreamOut', entities.wrap(player), entities.wrap(observer));
    });
    on('playerDimensionChange', player => {
        if (player.valid && readyPlayers.has(player)) dummies.sync(player);
    });
    on('playerDeath', (player, killer, weapon) => {
        if (player.valid && readyPlayers.has(player)) {
            send(player, prefix + 'lifecycle:death', [weapon, killer instanceof mint.Player && killer.valid ? killer : null]);
        }
        hub.call('playerDeath', entities.wrap(player), weapon, entities.wrap(killer));
    });
    on('playerSpawn', player => {
        entities.finishSpawn(player, true);
        hub.call('playerSpawn', entities.wrap(player));
    });
    on('entityModelChange', (entity, oldModel) => hub.call('entityModelChange', entities.wrap(entity), oldModel));
    on('vehicleDestroy', vehicle => hub.call('vehicleDeath', entities.wrap(vehicle)));
    on('playerDamage', (player, _attacker, healthLoss, armourLoss) => {
        if (healthLoss > 0 || armourLoss > 0) {
            hub.call('playerDamage', entities.wrap(player), healthLoss, armourLoss);
        }
    });
    on('vehicleDamage', (vehicle, _attacker, bodyLoss, _additionalBodyLoss, engineLoss) => {
        // RAGE exposes body/engine losses only; tank and additional body damage are separate MiNT channels.
        if (bodyLoss > 0 || engineLoss > 0) {
            hub.call('vehicleDamage', entities.wrap(vehicle), bodyLoss, engineLoss);
        }
    });
    // MiNT/donor extension: collection has already passed server checks and made this pickup inactive.
    on('playerPickup', (player, pickup) => hub.call('playerPickup', entities.wrap(player), entities.wrap(pickup)));
    on('playerWeaponChange', (player, oldWeapon, weapon) => {
        hub.call('playerWeaponChange', entities.wrap(player), oldWeapon, weapon);
    });
    for (const [source, target] of [
        ['playerEnteringVehicle', 'playerStartEnterVehicle'], ['playerEnteredVehicle', 'playerEnterVehicle'],
    ]) {
        on(source, (player, vehicle, seat) => {
            exitStates.delete(player);
            hub.call(target, entities.wrap(player), entities.wrap(vehicle), seat - 1);
        });
    }
    on('playerLeftVehicle', (player, vehicle) => {
        exitStates.delete(player);
        hub.call('playerExitVehicle', entities.wrap(player), entities.wrap(vehicle));
    });
    on('playerChangedVehicleSeat', player => exitStates.delete(player));
    onInternal('vehicle:startExit', (player, vehicle, seat, starting) => {
        if (!(player instanceof mint.Player) || !player.valid
            || !readyPlayers.has(player) || !(vehicle instanceof mint.Vehicle) || !vehicle.valid
            || player.vehicle !== vehicle || !Number.isInteger(seat) || seat !== player.seat - 1
            || typeof starting !== 'boolean') return;
        const previous = exitStates.get(player);
        if (!starting) {
            if (previous?.vehicle === vehicle && previous.seat === seat) previous.active = false;
            return;
        }
        if (!hub.has('playerStartExitVehicle')) return;
        const now = performance.now();
        if (previous && (previous.active || now - previous.time < 250)) return;
        exitStates.set(player, { vehicle, seat, active: true, time: now });
        // The client reports only its own intent; current occupancy remains server-authoritative.
        hub.call('playerStartExitVehicle', entities.wrap(player));
    });
    for (const [source, direction] of [['entityEnterColshape', 'Enter'], ['entityLeaveColshape', 'Exit']]) {
        on(source, (shape, entity) => {
            const player = entities.wrap(entity);
            if (player?.type !== 'player') return;
            const wrappedShape = entities.wrap(shape);
            const kind = wrappedShape?.type === 'checkpoint' ? 'Checkpoint' : 'Colshape';
            hub.call(`player${direction}${kind}`, player, wrappedShape);
        });
    }
    for (const [source, target] of [['baseObjectCreate', 'entityCreated'], ['baseObjectRemove', 'entityDestroyed']]) {
        on(source, object => {
            const entity = entities.wrap(object);
            if (entity) hub.call(target, entity);
        });
    }
    for (const [source, target] of [['entityAttached', 'trailerAttached'], ['entityDetached', 'trailerDetached']]) {
        on(source, (parent, child, kind) => {
            if (kind === mint.AttachmentKind.TrailerHitch
                && parent instanceof mint.Vehicle && child instanceof mint.Vehicle) {
                hub.call(target, entities.wrap(parent), entities.wrap(child));
            }
        });
    }
    on('vehicleHorn', (vehicle, _reporter, state) => hub.call('vehicleHornToggle', entities.wrap(vehicle), state));
    on('vehicleSiren', (vehicle, state) => hub.call('vehicleSirenToggle', entities.wrap(vehicle), state));
    for (const name of ['syncedMetaChange', 'streamSyncedMetaChange']) {
        on(name, (entity, key, value, oldValue) => {
            const wrapped = entities.wrap(entity);
            if (wrapped) data.call(key, wrapped, entities.fromHost(value), entities.fromHost(oldValue));
        });
    }
    on('resourceStart', errored => { if (!errored) hub.call('packagesLoaded'); });
    on('resourceStop', () => {
        try { hub.call('serverShutdown'); } finally { dispose(); }
    });

    function chatInput(player, text) {
        if (!(player instanceof mint.Player) || !player.valid || typeof text !== 'string'
            || text.length > 256 || text.includes('\0')) return;
        const cleaned = text.trim();
        if (!cleaned) return;
        const now = performance.now();
        const previous = chatLastAction.get(player);
        if (previous !== undefined && now - previous < 250) return;
        chatLastAction.set(player, now);
        return cleaned;
    }

    function command(player, text) {
        const cleaned = text.trim().replace(/^\//u, '').trim();
        if (!cleaned) return;
        const [name, ...args] = cleaned.split(/\s+/u);
        const wrapped = entities.wrap(player);
        if (hub.call('playerCommand', wrapped, cleaned) === false) return;
        commands.get(name)?.(wrapped, args.join(' '), ...args);
    }
    onInternal('command', (player, text) => {
        const cleaned = chatInput(player, text);
        if (cleaned) command(player, cleaned);
    });
    onInternal('chat', (player, text, literal = false) => {
        if (typeof literal !== 'boolean') return;
        const cleaned = chatInput(player, text);
        if (!cleaned) return;
        if (!literal && cleaned.startsWith('/')) command(player, cleaned);
        else if (hub.has('playerChat')) hub.call('playerChat', entities.wrap(player), cleaned);
        else entities.pools.players.broadcast(`${entities.wrap(player).name}: ${cleaned}`);
    });

    const config = {};
    for (const [rageName, mintName] of Object.entries({
        name: 'name', maxplayers: 'players', port: 'port', bind: 'host', announce: 'announce',
        gamemode: 'gamemode', website: 'website', language: 'language',
        'stream-distance': 'streamingDistance',
    })) {
        Object.defineProperty(config, rageName, { enumerable: true, get: () => mint.getServerConfig()[mintName] });
    }

    function dispose() {
        if (disposed) return;
        try { dummies.clear(); }
        catch (error) { mint.logError(`RAGE dummy cleanup: ${error?.message ?? error}`); }
        disposed = true;
        pendingRpc.dispose();
        playerStreams.clear();
        for (const [name, handler] of hostListeners) mint.off(name, handler);
        for (const [name, handler] of internalListeners) mint.offClient(name, handler);
        for (const name of remoteListeners.keys()) removeRemote(name);
        for (const name of procedures.keys()) events.removeProc(name);
        removeConnectionListener();
        hub.clear();
        local.clear();
        data.clear();
        commands.clear();
        chatLastAction.clear();
        voice.dispose();
        dummies.dispose();
        entities.dispose();
    }

    return {
        ...entities.pools, Player: entities.Player, dummies: dummies.pool, Vector3, events, world: worldState.world, config, dispose,
        joaat: value => mint.hash(value),
        console: {
            logInfo: (...args) => mint.log(...args),
            logWarning: (...args) => mint.logWarning(...args),
            logError: (...args) => mint.logError(...args),
            clear: () => unsupported('mp.console.clear', 'clear the terminal outside the resource; MiNT server logging has no console-clear API'),
        },
    };
}
