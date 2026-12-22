import { createMigrationWarnings } from './shared.js';

export const trafficLightsMigration =
    'Global traffic-light control is unavailable. Writes are skipped and reads return undefined. '
    + 'Use natives.setEntityTrafficlightOverride on the client for individual lights only.';

const weatherNames = new Set([
    'EXTRASUNNY', 'CLEAR', 'CLOUDS', 'SMOG', 'FOGGY', 'OVERCAST', 'RAIN', 'THUNDER',
    'CLEARING', 'NEUTRAL', 'SNOW', 'BLIZZARD', 'SNOWLIGHT', 'XMAS', 'HALLOWEEN',
]);

export function createWorldServer(mint, send, isReady, active) {
    const clock = { hour: 12, minute: 0, second: 0 };
    const ipls = new Map();
    let appliedTime;
    let weather;

    function broadcast(...args) {
        for (const player of mint.Player.all) {
            if (player.valid && isReady(player)) send(player, 'mint:ragemp:world', args);
        }
    }

    function checkClock(key, value) {
        const max = key === 'hour' ? 23 : 59;
        if (!Number.isInteger(value) || value < 0 || value > max) {
            throw new RangeError(`World time ${key} must be an integer in 0..${max}`);
        }
    }

    function setWeather(value, easeTime) {
        active();
        if (typeof value !== 'string' || !weatherNames.has(value.toUpperCase())) {
            throw new TypeError('Unknown GTA weather name');
        }
        if (!Number.isFinite(easeTime) || easeTime < 0) {
            throw new RangeError('Weather transition duration must be nonnegative milliseconds');
        }
        weather = value.toUpperCase();
        broadcast('weather', weather, easeTime);
    }

    function setIpl(name, enabled) {
        active();
        if (typeof name !== 'string' || !name || name.length > 255 || name.includes('\0')) {
            throw new TypeError('IPL name must contain 1..255 characters without NUL');
        }
        ipls.set(name, enabled);
        broadcast('ipl', name, enabled);
    }

    const time = {
        set(hour = clock.hour, minute = clock.minute, second = clock.second) {
            active();
            for (const [key, value] of Object.entries({ hour, minute, second })) checkClock(key, value);
            Object.assign(clock, { hour, minute, second });
            appliedTime = [hour, minute, second];
            broadcast('time', ...appliedTime);
        },
    };
    for (const key of Object.keys(clock)) {
        Object.defineProperty(time, key, {
            enumerable: true,
            get: () => clock[key],
            set(value) { active(); checkClock(key, value); clock[key] = value; },
        });
    }

    // The per-entity native cannot lock a junction phase or read the global cycle.
    const warn = createMigrationWarnings(mint, 'server');
    const trafficLights = {};
    for (const key of ['locked', 'state']) {
        const skip = () => {
            active();
            warn('mp.world.trafficLights.' + key, trafficLightsMigration);
        };
        Object.defineProperty(trafficLights, key, { enumerable: true, get: skip, set: skip });
    }
    Object.freeze(trafficLights);

    return {
        world: {
            time,
            get weather() { return weather; },
            set weather(value) { setWeather(value, 0); },
            setWeatherTransition: (value, easeTime = 0) => setWeather(value, easeTime),
            requestIpl: name => setIpl(name, true),
            removeIpl: name => setIpl(name, false),
            get trafficLights() { return trafficLights; },
        },
        sync(player) {
            // A newly loaded client receives the final weather, not a fabricated transition phase.
            if (weather !== undefined) send(player, 'mint:ragemp:world', ['weather', weather, 0]);
            if (appliedTime) send(player, 'mint:ragemp:world', ['time', ...appliedTime]);
            for (const [name, enabled] of ipls) send(player, 'mint:ragemp:world', ['ipl', name, enabled]);
        },
    };
}
