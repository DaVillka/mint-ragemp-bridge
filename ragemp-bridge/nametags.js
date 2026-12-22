import { unsupported } from './shared.js';

const projectionNatives = ['getPedBoneCoords', 'getScreenCoordFromWorldCoord'];
const textNatives = ['setTextFont', 'setTextScale', 'setTextColour', 'setTextCentre',
    'beginTextCommandDisplayText', 'addTextComponentSubstringPlayerName', 'endTextCommandDisplayText'];
const finite = (value, name, minimum = -Infinity) => {
    if (!Number.isFinite(value) || value < minimum) throw new TypeError(`Nametags ${name} must be a finite number >= ${minimum}`);
    return value;
};
const boolean = (value, name) => {
    if (typeof value !== 'boolean') throw new TypeError(`Nametags ${name} must be boolean`);
    return value;
};
const color = (value, name) => {
    if (!Array.isArray(value) || value.length !== 4
        || Array.from(value).some(channel => !Number.isInteger(channel) || channel < 0 || channel > 255)) {
        throw new TypeError(`Nametags ${name} must be [r, g, b, a] bytes`);
    }
    return [...value];
};
const vector = value => value && [value.x, value.y, value.z].every(Number.isFinite);

export function createNametags(mint, natives, entities, game, ensureActive, onChange) {
    let enabled = false;
    let requested = false;
    let returning = true;
    let ordered = false;
    let screenCoordinates = true;
    let maxDistance = Infinity;
    let configured = false;
    let disposed = false;
    let style;

    function active() {
        ensureActive();
        if (disposed) throw new Error('Nametags have been disposed');
    }

    function requireNatives(names) {
        for (const name of names) {
            if (typeof natives[name] !== 'function') unsupported(`nametags: MiNT native ${name} is unavailable`);
        }
    }

    function requireDrawing(next) {
        requireNatives([...textNatives, ...(next.outline ? ['setTextOutline'] : []), ...(next.health ? ['drawRect'] : [])]);
        if (next.health?.border && typeof mint.getScreenResolution !== 'function') {
            unsupported('nametags health border: MiNT getScreenResolution is unavailable');
        }
    }

    function update(font = 6, outline = true, size = 0.5, offset = 0.7, vehOffset = 1,
        textColor = [255, 255, 255, 255], healthSize = [0.06, 0.008], healthColor = [255, 255, 255, 255],
        healthBgColor = [255, 255, 255, 64], healthOffset = 0.5, healthBorder = false) {
        active();
        if (!Number.isInteger(font) || font < 0 || font > 0x7fffffff) throw new TypeError('Nametags font must be a nonnegative 32-bit integer');
        const next = { font, outline: boolean(outline, 'outline'), size: finite(size, 'size', 0),
            offset: finite(offset, 'offset'), vehOffset: finite(vehOffset, 'vehOffset'), color: color(textColor, 'color') };
        if (healthSize !== null) {
            if (!Array.isArray(healthSize) || healthSize.length !== 2) throw new TypeError('Nametags healthSize must be [width, height] or null');
            next.health = { size: Array.from(healthSize, value => finite(value, 'healthSize', 0)),
                color: color(healthColor, 'healthColor'), bgColor: color(healthBgColor, 'healthBgColor'),
                offset: finite(healthOffset, 'healthOffset'), border: boolean(healthBorder, 'healthBorder') };
        }
        if (enabled) requireDrawing(next);
        style = next;
        configured = true;
    }

    update();
    configured = false;
    const api = {
        get enabled() { return enabled; },
        set enabled(value) {
            active();
            boolean(value, 'enabled');
            requireNatives(projectionNatives);
            if (value) requireDrawing(style);
            enabled = value;
            requested = true;
            onChange();
        },
        get orderByDistance() { return ordered; },
        set orderByDistance(value) { active(); ordered = boolean(value, 'orderByDistance'); },
        get useScreen2dCoords() { return screenCoordinates; },
        set useScreen2dCoords(value) { active(); screenCoordinates = boolean(value, 'useScreen2dCoords'); },
        get maxDistance() { return maxDistance; },
        set maxDistance(value) {
            active();
            if (value !== null && (!Number.isFinite(value) || value < 0)) {
                throw new TypeError('Nametags maxDistance must be a finite number >= 0 or null');
            }
            maxDistance = value ?? Infinity;
        },
        get returnRenderNametags() { return returning; },
        set returnRenderNametags(value) {
            active();
            boolean(value, 'returnRenderNametags');
            if (value) requireNatives(projectionNatives);
            returning = value;
            requested = true;
            onChange();
        },
        update,
        set(value) {
            active();
            if (value == null) return;
            if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Nametags style must be an object');
            for (const key of Object.keys(value)) {
                if (!['font', 'outline', 'size', 'offset', 'veh_offset', 'color', 'hbar'].includes(key)) {
                    unsupported(`nametags style ${key}`);
                }
            }
            const bar = value.hbar;
            if (bar != null && (typeof bar !== 'object' || Array.isArray(bar))) throw new TypeError('Nametags hbar must be an object or null');
            for (const key of Object.keys(bar ?? {})) {
                if (!['size', 'color', 'bg_color', 'offset', 'border'].includes(key)) unsupported(`nametags hbar ${key}`);
            }
            update(value.font, value.outline, value.size, value.offset, value.veh_offset, value.color,
                bar === null ? null : bar?.size, bar?.color, bar?.bg_color, bar?.offset, bar?.border);
        },
    };

    function project(position) {
        if (!vector(position)) return;
        const [visible, x, y] = natives.getScreenCoordFromWorldCoord(position.x, position.y, position.z);
        if (visible && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) return [x, y];
    }

    function draw(player, head, screen) {
        game.graphics.drawText(player.name, screen, { font: style.font, scale: style.size,
            color: style.color, outline: style.outline, centre: true });
        const bar = style.health;
        if (!bar) return;
        const point = project({ x: head.x, y: head.y, z: head.z + bar.offset });
        if (!point) return;
        const [x, y] = point;
        const [width, height] = bar.size;
        if (bar.border) {
            const resolution = mint.getScreenResolution();
            if (Number.isFinite(resolution?.x) && Number.isFinite(resolution?.y) && resolution.x > 0 && resolution.y > 0) {
                game.graphics.drawRect(x, y, width + 2 / resolution.x, height + 2 / resolution.y, 0, 0, 0, bar.bgColor[3]);
            }
        }
        game.graphics.drawRect(x, y, width, height, ...bar.bgColor);
        const health = player.health;
        const maximum = player.maxHealth;
        const fraction = Number.isFinite(health) && Number.isFinite(maximum) && maximum > 0
            ? Math.min(1, Math.max(0, health / maximum)) : 0;
        if (fraction > 0) game.graphics.drawRect(x - width * (1 - fraction) / 2, y, width * fraction, height, ...bar.color);
    }

    return {
        api,
        get active() { return !disposed && enabled && returning; },
        frame() {
            if (disposed || !requested || !returning) return;
            const local = mint.Player.local;
            if (!local?.valid) return [];
            const origin = local.pos;
            if (!vector(origin)) return [];
            const candidates = [];
            const limit = maxDistance * maxDistance;
            for (const host of mint.Player.all) {
                if (host === local || !host.valid || !host.isStreamedIn) continue;
                // Each getter crosses into the host. Use one sample for all three axes.
                const pos = host.pos;
                if (!vector(pos)) continue;
                const dx = pos.x - origin.x, dy = pos.y - origin.y, dz = pos.z - origin.z;
                const distance = dx * dx + dy * dy + dz * dz;
                if (!Number.isFinite(distance) || distance > limit) continue;
                const handle = host.scriptID;
                if (!Number.isInteger(handle) || handle <= 0) continue;
                const head = natives.getPedBoneCoords(handle, 31086, 0, 0, 0);
                if (!vector(head)) continue;
                // Existing custom tags keep the head position until styling is explicitly requested.
                const offset = configured || enabled ? (host.vehicle ? style.vehOffset : style.offset) : 0;
                const position = { x: head.x, y: head.y, z: head.z + offset };
                const screen = project(position);
                if (!screen) continue;
                if (!host.valid || !host.isStreamedIn) continue;
                candidates.push({ player: entities.wrap(host), head, position, screen, distance });
            }
            if (ordered) candidates.sort((left, right) => left.distance - right.distance);
            if (enabled) for (const entry of candidates) draw(entry.player, entry.head, entry.screen);
            return candidates.map(({ player, position, screen, distance }) => screenCoordinates
                ? [player, ...screen, distance] : [player, position.x, position.y, position.z, distance]);
        },
        dispose() { disposed = true; enabled = false; },
    };
}
