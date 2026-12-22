export function unsupported(name, migration) {
    throw new Error(`MiNT RAGE bridge: ${name} is not supported${migration ? `; ${migration}` : ''}`);
}

export function eventRestriction(name, server = false, cef = false) {
    if (name === 'playerEnterPickup') {
        return 'MiNT RAGE bridge: playerEnterPickup is not supported; change pickup logic to playerPickup (confirmed collection, not entry)';
    }
    if ((name === 'playerWeaponShot' || name === 'playerWeaponImpact') && (server || cef)) {
        return `MiNT RAGE bridge: ${name} is not supported on the server or in CEF; register it in the client scripts`;
    }
    if (!server && (name === 'trailerAttached' || name === 'trailerDetached')) {
        return `MiNT RAGE bridge: ${name} is not supported on the client or in CEF; use the server bridge event, or adapt client logic to MiNT entityAttached/entityDetached via mint-client.on and filter AttachmentKind.TrailerHitch`;
    }
    if (name === 'playerDamage' && !server) {
        return 'MiNT RAGE bridge: playerDamage is not supported on the client or in CEF. Use client incomingDamage for local losses or server playerDamage for all players. Use server weaponDamage for hit decisions.';
    }
    if (name === 'incomingDamage') {
        return 'MiNT RAGE bridge: incomingDamage is not supported here. Only client scripts can subscribe to this read-only notification. Use server weaponDamage for hit decisions.';
    }
    if (name === 'meleeActionDamage') {
        return 'MiNT RAGE bridge: meleeActionDamage is not supported. MiNT does not expose isCritical. Use server weaponDamage for melee hits or client incomingDamage for local losses.';
    }
    if (name === 'outgoingDamage' && (server || cef)) {
        return `MiNT RAGE bridge: ${name} is not supported; adapt damage logic to MiNT weaponDamage via mint-client.on or mint-server.on (weapon hit before damage is applied, not final health/armour loss)`;
    }
    if (name === 'explosion') {
        return 'MiNT RAGE bridge: RAGE client event explosion is not supported; move explosion logic to MiNT server explosion via mint-server.on (decision before effect creation; reporter may be null and is not necessarily the attacker)';
    }
    if (name === 'projectile') {
        return 'MiNT RAGE bridge: RAGE client event projectile is not supported; move projectile launch logic to MiNT server startProjectile via mint-server.on (player, position, velocity, ammoHash, weaponHash); projectileExplosion handles detonation, not launch';
    }
    if (name === 'uncaughtException') {
        return 'MiNT RAGE bridge: uncaughtException is not supported; migrate resource error logging to MiNT resourceError via mint-client.on or mint-server.on (error, file, line, stackTrace); return true does not suppress the MiNT log';
    }
    if (name === 'unhandledRejection') {
        return 'MiNT RAGE bridge: unhandledRejection is not supported; handle rejected Promises explicitly with .catch() or try/catch around await; client resourceError does not report unhandled Promise rejections';
    }
    if (name === 'playerRuleTriggered') {
        return 'MiNT RAGE bridge: playerRuleTriggered is not supported; replace RAGE rule notifications with your own server validation and custom events';
    }
    if (name === 'replayEditorRequest') {
        return 'MiNT RAGE bridge: replayEditorRequest is not supported; MiNT has no equivalent replay editor request event; remove this integration or implement your own UI flow';
    }
    if (name === 'pauseMenuItemSelect' || name === 'pauseMenuItemChange') {
        return `MiNT RAGE bridge: ${name} is not supported; replace RAGE pause menu integration with a custom WebView UI and its own events`;
    }
    if ((server || cef) && (name === 'dummyEntityCreated' || name === 'dummyEntityDestroyed')) {
        return `MiNT RAGE bridge: ${name} is not supported on the server or in CEF; register mp.events.add('${name}', handler) in the client scripts; send a custom event if another context needs a notification`;
    }
    if (!server && ['entityModelChange', 'incomingConnection', 'vehicleDeath', 'vehicleDamage'].includes(name)) {
        return `MiNT RAGE bridge: ${name} is not supported on the client or in CEF; register mp.events.add('${name}', handler) in the server scripts`;
    }
    if (server && (name === 'playerCreateWaypoint' || name === 'playerReachWaypoint')) {
        return `MiNT RAGE bridge: ${name} is not supported on the server; register mp.events.add('${name}', handler) in the client scripts; send a custom remote event if the server needs a notification`;
    }
}

// Only registration may degrade to a warning. A restricted name stays reserved
// for local calls, RPC, remote events and WebViews, including incomingDamage.
export function assertSupportedEvent(name, server = false, cef = false) {
    const restriction = eventRestriction(name, server, cef);
    if (restriction) throw new Error(restriction);
}

// These names must also be reserved against custom events from the server.
export const clientStubEvents = Object.freeze([
    'playerEnterPickup', 'trailerAttached', 'trailerDetached', 'playerDamage',
    'entityModelChange', 'incomingConnection', 'vehicleDeath', 'vehicleDamage',
    'playerRuleTriggered', 'meleeActionDamage', 'explosion', 'projectile',
    'pauseMenuItemSelect', 'pauseMenuItemChange', 'replayEditorRequest',
]);

export function eventSubscription(name, side) {
    if (side === 'client' && name === 'incomingDamage') {
        return { mode: 'notification', message: 'Runs after local health or armour loss. Returns are ignored. '
            + 'Requires MiNT localPlayerDamage. Move cancellation and damage rules to server weaponDamage. Do not apply damage again.' };
    }
    const message = eventRestriction(name, side === 'server', side === 'cef');
    if (!message) return;
    if ((side === 'client' && clientStubEvents.includes(name))
        || (side === 'server' && name === 'playerEnterPickup')) {
        return { mode: 'stub', message: 'Subscription skipped. ' + message.replace('MiNT RAGE bridge: ', '') };
    }
    throw new Error(message);
}

export function createMigrationWarnings(mint, side) {
    const warned = new Set();
    return (name, message) => {
        if (warned.has(name)) return;
        warned.add(name);
        const site = new Error().stack?.split('\n').slice(1).find(line =>
            /:\d+:\d+/.test(line) && !/(?:^|[\\/ (])(?:shared|client|server|entities|native-api|game-(?:audio|hud|physics|world)|world-server|voice-client|native-aliases\.generated)\.js:\d+:\d+/.test(line));
        const resource = mint?.resourceName ?? mint?.Resource?.current?.name;
        const context = resource ? side + '/' + resource : side;
        const warning = `MiNT RAGE bridge [${context}] ${name}: ${message}${site ? ' (' + site.trim() + ')' : ''}`;
        if (typeof mint?.logWarning === 'function') mint.logWarning(warning);
        else console.warn(warning);
    };
}

export const vehicleExplosionMigration = 'Client explosion skipped. Check the action on the server and call vehicle.explode() there.';
export const localPickupMigration = 'Local pickup skipped. GTA can grant rewards before server validation. Use server mp.pickups.new and playerPickup, or a local object for visuals.';
export const vehicleExplosionMethods = Object.freeze({
    explodeVehicle: 'explode',
    explodeVehicleInCutscene: 'explodeInCutscene',
    setVehicleTimedExplosion: 'setTimedExplosion',
});

export function skipVehicleExplosion(warn, method, vehicle, ...args) {
    const handle = value => (Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff)
        || (value && typeof value === 'object' && Number.isInteger(value.scriptID) && value.valid === true);
    const flag = value => typeof value === 'boolean' || value === 0 || value === 1;
    if (!handle(vehicle) || (method === 'setTimedExplosion'
        ? args.length !== 2 || !handle(args[0]) || !flag(args[1])
        : args.length !== (method === 'explode' ? 2 : 1) || !args.every(flag))) {
        throw new TypeError('Invalid vehicle.' + method + ' arguments');
    }
    warn('vehicle.' + method, vehicleExplosionMigration);
}

// Cancellation settles only the caller's promise. The MiNT transport may still
// deliver a response, and the remote procedure may already have taken effect.
export function createPendingRpc() {
    const pending = new Set();
    const matches = (entry, peer, name) => entry.peer === peer && (name === undefined || name === entry.name);
    function abort(entry, reason) {
        pending.delete(entry);
        const error = new Error('RPC ' + entry.name + ' ' + reason);
        error.name = 'AbortError';
        entry.reject(error);
    }
    return {
        track(peer, name, response, convert) {
            return new Promise((resolve, reject) => {
                // Object identity distinguishes concurrent invocations, even after ID reuse.
                const entry = { peer, name, reject };
                pending.add(entry);
                Promise.resolve(response).then(value => {
                    if (!pending.delete(entry)) return;
                    try { resolve(convert(value)); }
                    catch (error) { reject(error); }
                }, error => {
                    if (pending.delete(entry)) reject(error);
                });
            });
        },
        has(peer, name) {
            for (const entry of pending) if (matches(entry, peer, name)) return true;
            return false;
        },
        cancel(peer, name, reason = 'cancelled') {
            for (const entry of pending) if (matches(entry, peer, name)) abort(entry, reason);
        },
        dispose() {
            for (const entry of pending) abort(entry, 'cancelled on resource stop');
        },
    };
}

export class Vector3 {
    constructor(x = 0, y, z) {
        if (Array.isArray(x)) [x, y, z] = x;
        else if (x !== null && typeof x === 'object') ({ x, y, z } = x);
        else { y ??= x; z ??= x; }
        if (![x, y, z].every(Number.isFinite)) throw new TypeError('Vector3 requires three finite numbers');
        Object.assign(this, { x, y, z });
    }
    add(value) { const v = new Vector3(value); return new Vector3(this.x + v.x, this.y + v.y, this.z + v.z); }
    subtract(value) { const v = new Vector3(value); return new Vector3(this.x - v.x, this.y - v.y, this.z - v.z); }
    multiply(value) { const v = new Vector3(value); return new Vector3(this.x * v.x, this.y * v.y, this.z * v.z); }
    divide(value) { const v = new Vector3(value); return new Vector3(this.x / v.x, this.y / v.y, this.z / v.z); }
    dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
    cross(v) { return new Vector3(this.y * v.z - this.z * v.y, this.z * v.x - this.x * v.z, this.x * v.y - this.y * v.x); }
    length() { return Math.hypot(this.x, this.y, this.z); }
    distance(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
    distanceSqr(v) { return (this.x - v.x) ** 2 + (this.y - v.y) ** 2 + (this.z - v.z) ** 2; }
    normalize() { return this.length() === 0 ? new Vector3() : this.divide(this.length()); }
    unit() { return this.normalize(); }
    negative() { return this.multiply(-1); }
    negate() { return this.negative(); }
    equals(v) { return this.x === v.x && this.y === v.y && this.z === v.z; }
    angleTo(v) { return Math.acos(Math.max(-1, Math.min(1, this.dot(v) / (this.length() * new Vector3(v).length())))); }
    toAngles() { return [Math.atan2(this.x, this.y), Math.asin(this.z / this.length())]; }
    toArray() { return [this.x, this.y, this.z]; }
    clone() { return new Vector3(this); }
    max() { return Math.max(this.x, this.y, this.z); }
    min() { return Math.min(this.x, this.y, this.z); }
}

export class EventHub {
    #handlers = new Map();
    #reportAsyncError;
    constructor(reportAsyncError) {
        if (reportAsyncError !== undefined && typeof reportAsyncError !== 'function') {
            throw new TypeError('Async event error reporter must be a function');
        }
        this.#reportAsyncError = reportAsyncError;
    }
    static entries(name, handler, validate) {
        const entries = name !== null && typeof name === 'object' ? Object.entries(name) : [[name, handler]];
        return entries.filter(([event, callback]) => {
            if (typeof event !== 'string' || !event || typeof callback !== 'function') {
                throw new TypeError('Event requires a nonempty name and a function');
            }
            return validate?.(event) !== false;
        });
    }
    add(name, handler, validate) {
        // Validate the entire object before registering the first handler.
        for (const [event, callback] of EventHub.entries(name, handler, validate)) {
            const handlers = this.#handlers.get(event) ?? [];
            handlers.push(callback);
            this.#handlers.set(event, handlers);
        }
        return this;
    }
    remove(name, handler) {
        if (Array.isArray(name)) {
            for (const event of name) this.remove(event);
        } else if (name !== null && typeof name === 'object') {
            for (const [event, callback] of Object.entries(name)) this.remove(event, callback);
        } else if (handler === undefined) this.#handlers.delete(name);
        else {
            const remaining = this.getAllOf(name).filter(callback => callback !== handler);
            if (remaining.length) this.#handlers.set(name, remaining);
            else this.#handlers.delete(name);
        }
        return this;
    }
    call(name, ...args) {
        let cancelled = false;
        for (const handler of this.getAllOf(name)) {
            const result = handler(...args);
            if (result === false) cancelled = true;
            else if (this.#reportAsyncError && result && typeof result.then === 'function') {
                Promise.resolve(result).catch(error => this.#reportAsyncError(name, error));
            }
        }
        return cancelled ? false : undefined;
    }
    getAllOf(name) { return [...(this.#handlers.get(name) ?? [])]; }
    has(name) { return this.#handlers.has(name); }
    names() { return [...this.#handlers.keys()]; }
    clear() { this.#handlers.clear(); }
}
