import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { parse } from './source-parser.mjs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeNativeHash, rageTrailingFlag, isTextEntryAlias } from './invoker.js';
import { nativeMap } from './native-map.generated.js';
import { eventSubscription, vehicleExplosionMethods, vehicleExplosionMigration, localPickupMigration } from './shared.js';
import { trafficLightsMigration } from './world-server.js';
import { voiceMigrations } from './voice-client.js';
import { hudCashMigration } from './game-hud.js';
import { localEffects, effectMigration, vehicleMigration, scenarioMigration, damageMigrations,
    trainMigration, lightMigration, trafficMigration } from './game-world.js';

const maxFileBytes = 2 * 1024 * 1024;
const slash = path => path.split(sep).join('/');
function literal(node) {
    if (node?.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked;
    return node?.type === 'Literal' && typeof node.value === 'string' ? node.value : null;
}
const fieldName = key => key?.type === 'PrivateIdentifier' ? '#' + key.name : key?.name ?? literal(key);
const property = node => node?.computed ? literal(node.property) : fieldName(node?.property);

function memberPath(node) {
    if (node?.type === 'ChainExpression') return memberPath(node.expression);
    if (node?.type === 'Identifier') return node.name;
    if (node?.type === 'ThisExpression') return 'this';
    if (node?.type !== 'MemberExpression') return null;
    const parent = memberPath(node.object), key = property(node);
    return parent && key ? `${parent}.${key}` : null;
}

function inside(root, path) {
    const nested = relative(root, path);
    return !isAbsolute(nested) && nested !== '..' && !nested.startsWith(`..${sep}`);
}

const explosionAliases = new Set(['mp.game.network.explodeVehicle',
    ...Object.values(vehicleExplosionMethods).map(method => 'mp.game.vehicle.' + method)]);
const localEffectAliases = new Set(localEffects.map(command => 'mp.game.graphics.' + command + '2'));

function networkFlag(args, index) {
    if (args.slice(0, index + 1).some(arg => arg.type === 'SpreadElement')) return false;
    return args[index]?.type === 'Literal' && [true, 1].includes(args[index].value);
}

function explosionWarning(report, location, callee) {
    report.migrationWarnings.push({ ...location, callee, mode: 'stub', message: vehicleExplosionMigration });
}

function review(report, location, callee, operation, message) {
    report.migrationWarnings.push({ ...location, callee, mode: 'review', operation, message });
}

function numericLiteral(node) {
    if (node?.type === 'Literal' && typeof node.value === 'number') return node.value;
    if (node?.type === 'UnaryExpression' && (node.operator === '-' || node.operator === '+')
        && node.argument.type === 'Literal' && typeof node.argument.value === 'number') {
        return node.operator === '-' ? -node.argument.value : node.argument.value;
    }
}

function inspectRaycast(report, location, callee, args) {
    const match = /^mp\.raycasting\.test(PointToPoint|Capsule)(Async)?$/.exec(callee);
    if (!match) return;
    const ignoreIndex = match[1] === 'Capsule' ? 3 : 2;
    const flagsIndex = ignoreIndex + 1;
    const maxArgs = flagsIndex + (match[2] ? 2 : 1);
    const positions = `Argument ${ignoreIndex + 1} is ignoreEntity. Pass collision masks together in argument ${flagsIndex + 1}.`;
    if (args.filter(arg => arg.type !== 'SpreadElement').length > maxArgs) {
        review(report, location, callee, 'raycast-arity', `Only ${maxArgs} arguments are used. ${positions}`);
    }
    const ignore = args[ignoreIndex];
    if (ignore?.type !== 'ArrayExpression' || args.slice(0, ignoreIndex).some(arg => arg.type === 'SpreadElement')) return;
    const handles = new Set();
    for (const element of ignore.elements) {
        if (element?.type === 'Literal' && element.value === null) continue;
        const handle = numericLiteral(element);
        if (!Number.isInteger(handle)) return;
        if (handle !== 0) handles.add(handle);
    }
    if (handles.size > 1) {
        review(report, location, callee, 'raycast-ignore', `Each GTA probe ignores one handle. Overlapping exclusions may block a reliable result. ${positions}`);
    }
}

// A handler may already deduct health or notify a custom damage system. Check
// literal operations only. Do not evaluate callbacks or expose their arguments.
function inspectDamageHandler(report, file, handler) {
    if (!handler?.body) return;
    function visit(node) {
        if (!node || typeof node.type !== 'string') return;
        let operation;
        if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
            const method = property(node.callee);
            if (['applyDamageTo', 'applyDamageToPed', 'setHealth', 'setEntityHealth', 'setArmour', 'setPedArmour'].includes(method)) {
                operation = method;
            } else if (['mp.events.callRemote', 'mp.events.callRemoteUnreliable', 'mp.events.callRemoteProc'].includes(memberPath(node.callee))) {
                operation = 'remote-event';
            }
        } else if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
            const field = node.left ?? node.argument;
            const key = field.type === 'MemberExpression' && property(field);
            if (['health', 'armour', 'armor'].includes(key)) operation = key + '-write';
        }
        if (operation) report.migrationWarnings.push({ file, line: node.loc.start.line, column: node.loc.start.column + 1,
            event: 'incomingDamage', mode: 'review', operation,
            message: 'Review for a second damage application. The local player has already lost health or armour.' });
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach(visit);
            else if (value && typeof value === 'object') visit(value);
        }
    }
    visit(handler.body);
}

const invokeResults = new Map([
    ['mp.game.invoke', null], ['mp.game.invokeFloat', 'Float'],
    ['mp.game.invokeString', 'String'], ['mp.game.invokeVector3', 'Vector3'],
]);

// Keep coordinates and public API names only. Hash expressions can include private configuration.
function inspectCall(report, node, callee, location) {
    if (!callee) {
        let root = node.callee;
        while (root?.type === 'MemberExpression') root = root.object;
        if (root?.type === 'Identifier' && root.name === 'mp')
            report.dynamicCalls.push({ ...location, reason: 'computed-method' });
        return;
    }
    if (!callee.startsWith('mp.')) return;
    const [first, ...args] = node.arguments;
    const dynamic = reason => report.dynamicCalls.push({ ...location, callee, reason });
    const unsupported = (reason, details = {}) =>
        report.unsupportedCalls.push({ ...location, callee, reason, ...details });
    if (callee === 'mp.game.wait') return unsupported('synchronous-wait');
    if (report.side === 'client' && explosionAliases.has(callee)) return explosionWarning(report, location, callee);
    if (!invokeResults.has(callee)) {
        if (callee.startsWith('mp.events.') && first && literal(first) === null && first.type !== 'ObjectExpression')
            dynamic('event-name');
        return;
    }
    const textHash = literal(first);
    if (first && first.type !== 'Literal' && textHash === null) return dynamic('native-hash');
    let hash;
    const label = isTextEntryAlias(textHash);
    try { if (!label) hash = normalizeNativeHash(textHash ?? first?.value); }
    catch { return unsupported('invalid-native-hash'); }
    const entry = label ? ['addTextEntry', 'Void', ['String', 'String']] : nativeMap[hash];
    if (!entry) return unsupported('native-outside-allowlist');
    const [native, result, parameters] = entry;
    const expected = invokeResults.get(callee);
    if (expected && result !== expected) return unsupported('native-result', { native, result, expected });
    if (args.some(arg => arg.type === 'SpreadElement')) return dynamic('native-spread');
    if (args.length !== parameters.length && rageTrailingFlag(native, parameters, args.length) === undefined)
        return unsupported('native-arity', { native, expected: parameters.length, actual: args.length });
    const references = [];
    for (let index = 0; index < args.length; ++index) {
        if (!parameters[index].endsWith('*')) continue;
        const arg = args[index];
        const position = index + 1;
        if (arg.type === 'Literal' || arg.type === 'ObjectExpression'
            || (arg.type === 'ArrayExpression' && !arg.elements.some(item => item?.type === 'SpreadElement')
                && (arg.elements.length !== 1 || !arg.elements[0])))
            return unsupported('native-output-reference', { native, position });
        references.push(position);
    }
    if (report.side === 'client' && Object.hasOwn(vehicleExplosionMethods, native)) {
        return explosionWarning(report, location, callee);
    }
    report.nativeSignatures.push({ ...location, callee, native, result, references });
}

const entityPools = new Map(Object.entries({
    players: 'player', peds: 'ped', vehicles: 'vehicle', objects: 'object', blips: 'blip',
    markers: 'marker', labels: 'label', checkpoints: 'checkpoint', pickups: 'pickup',
    colshapes: 'colshape', cameras: 'camera', browsers: 'browser',
}));
const receiverHints = new Map([...entityPools.values()].map(name => [name, name]));
for (const [alias, type] of Object.entries({
    localPlayer: 'player', localplayer: 'player', veh: 'vehicle', obj: 'object',
    animal: 'ped', zombie: 'ped', npc: 'ped', bot: 'ped', pilot: 'ped', dealerPed: 'ped',
    plane: 'vehicle', cop: 'player',
}))
    receiverHints.set(alias, type);

// A lexical hint is useful for triage, never a reason to reject a resource.
function memberTable(scope, path) {
    if (path?.startsWith('this.')) return scope.instance;
    const root = /^(mp|global|globalThis)\./.exec(path)?.[1];
    if (!root) return;
    for (let current = scope; current; current = current.parent) {
        if (current.bindings.has(root)) return;
    }
    return scope.globals;
}

function receiver(node, scope) {
    if (node?.type === 'ChainExpression') return receiver(node.expression, scope);
    if (node?.type === 'Identifier') {
        for (let current = scope; current; current = current.parent) {
            if (current.bindings.has(node.name)) return current.bindings.get(node.name);
        }
        const type = receiverHints.get(node.name);
        return type && { type, basis: 'name' };
    }
    if (node?.type === 'MemberExpression') {
        const path = memberPath(node);
        if (path === 'mp.players.local') return { type: 'player', basis: 'local', known: !!memberTable(scope, path) };
        const member = memberTable(scope, path)?.get(path);
        if (member) return member;
        if (property(node) === 'vehicle') {
            const owner = receiver(node.object, scope);
            if (owner?.type === 'player') return { type: 'vehicle', basis: owner.basis };
        }
    }
    if (node?.type === 'CallExpression' || node?.type === 'NewExpression') {
        const path = memberPath(node.callee);
        const match = /^mp\.(\w+)\.(new|newWeak|newValid|at|atHandle|atRemoteId)$/.exec(path);
        const type = match && entityPools.get(match[1]);
        if (type) return { type, basis: match[2] === 'newValid' ? 'name' : 'pool',
            known: match[2] !== 'newValid' && !!memberTable(scope, path) };
    }
}

// Inventory only. Unresolved aliases, event handlers and mod extensions still need runtime checks.
const sides = ['client', 'server', 'cef'];
const aliasName = /^[$A-Z_a-z][$\w]*(?:\.[$A-Z_a-z][$\w]*)*$/u;
export function inspectProject(directory, { side, eventAliases = [] } = {}) {
    if (side !== undefined && !sides.includes(side)) throw new TypeError('Expected side client, server or cef');
    if (!Array.isArray(eventAliases) || eventAliases.some(name => typeof name !== 'string' || !aliasName.test(name)))
        throw new TypeError('Invalid event registration alias');
    const aliases = new Set(eventAliases);
    const root = resolve(directory);
    if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink() || relative(root, realpathSync(root))) {
        throw new Error('Package root must be a real directory without filesystem links');
    }
    const report = {
        root, mode: 'static-inventory', side, entries: [], scannedJavaScript: 0, parsedJavaScript: 0,
        skipped: [], syntaxErrors: [], entryErrors: [], configKeys: [], dependencies: [],
        events: [], mpCalls: [], entityCalls: [], propertyWrites: [], dynamicDependencies: [], topLevelCalls: [], startupHazards: [],
        unsupportedCalls: [], migrationWarnings: [], dynamicCalls: [], nativeSignatures: [],
    };
    const files = new Map(), directories = new Set();
    function scan(directory) {
        for (const item of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const path = join(directory, item.name), file = slash(relative(root, path));
            if (item.name.startsWith('.') || item.name === 'node_modules') continue;
            if (item.isSymbolicLink()) { report.skipped.push({ file, reason: 'filesystem-link' }); continue; }
            if (item.isDirectory()) { directories.add(path); scan(path); continue; }
            if (!item.isFile() || (!['.js', '.cjs', '.mjs'].includes(extname(path)) && item.name !== 'package.json')) continue;
            if (lstatSync(path).size > maxFileBytes) { report.skipped.push({ file, reason: 'over-2-MiB' }); continue; }
            files.set(path, readFileSync(path, 'utf8'));
        }
    }
    scan(root);
    function main(directory) {
        const path = join(directory, 'package.json');
        if (!files.has(path)) return null;
        let manifest;
        try { manifest = JSON.parse(files.get(path)); }
        catch { report.entryErrors.push({ file: slash(relative(root, path)), reason: 'invalid-package-json' }); return null; }
        if (manifest?.main === undefined) return null;
        if (typeof manifest.main !== 'string' || !manifest.main || !inside(directory, resolve(directory, manifest.main))) {
            report.entryErrors.push({ file: slash(relative(root, path)), reason: 'invalid-main' }); return null;
        }
        const entry = resolve(directory, manifest.main);
        const found = [entry, `${entry}.js`, `${entry}.cjs`, `${entry}.mjs`].find(candidate => files.has(candidate));
        if (!found) report.entryErrors.push({ file: slash(relative(root, path)), reason: 'main-not-found-or-skipped' });
        return found ?? null;
    }
    const index = directory => files.has(join(directory, 'index.js')) ? join(directory, 'index.js') : null;
    const rootEntry = index(root) ?? main(root);
    const entries = rootEntry ? [rootEntry] : [...directories].filter(path => dirname(path) === root).sort()
        .flatMap(path => main(path) ?? index(path) ?? []);
    report.entries = entries.map(path => slash(relative(root, path)));
    const configKeys = new Set(), dependencies = new Map(), events = new Map(), calls = new Map();
    const entityCalls = new Map(), writes = new Map();
    function record(map, name, location) {
        if (!map.has(name)) map.set(name, []);
        map.get(name).push(location);
    }
    function registerEvent(callee, name, location, handler) {
        record(events, name, location);
        if (side === undefined) return;
        let policy;
        try {
            policy = eventSubscription(name, side);
        } catch (error) {
            report.unsupportedCalls.push({ ...location, callee, reason: 'unsupported-event', event: name,
                side, message: error.message });
            return;
        }
        if (!policy) return;
        report.migrationWarnings.push({ ...location, callee, event: name, ...policy });
        if (policy.mode === 'notification') inspectDamageHandler(report, location.file, handler);
    }
    for (const [path, source] of files) {
        if (extname(path) === '.json') continue;
        report.scannedJavaScript++;
        const file = slash(relative(root, path));
        let ast;
        try {
            const options = { ecmaVersion: 'latest', locations: true, allowHashBang: true };
            if (extname(path) === '.mjs') ast = parse(source, { ...options, sourceType: 'module' });
            else {
                try { ast = parse(source, { ...options, sourceType: 'script', allowReturnOutsideFunction: true }); }
                catch { ast = parse(source, { ...options, sourceType: 'module' }); }
            }
        } catch (error) {
            // Parser messages can include source tokens. Keep only coordinates so config values stay private.
            report.syntaxErrors.push({ file, line: error.loc?.line ?? null, column: (error.loc?.column ?? -1) + 1 });
            continue;
        }
        report.parsedJavaScript++;
        const require = createRequire(path);
        function dependency(node, requestNode) {
            const location = { file, line: node.loc.start.line, column: node.loc.start.column + 1 };
            const request = literal(requestNode);
            if (request === null) { report.dynamicDependencies.push(location); return; }
            // Never output credentials or URL queries embedded in a module request.
            const name = /[\r\n\u0000]|:\/\/|[?#]/.test(request) || isAbsolute(request)
                ? '[redacted-module-request]' : request;
            let status;
            try { require.resolve(request); status = isBuiltin(request) ? 'builtin' : 'resolved'; }
            catch { status = 'unresolved'; }
            const key = `${name}\0${status}`;
            if (!dependencies.has(key)) dependencies.set(key, { request: name, status, locations: [] });
            dependencies.get(key).locations.push(location);
        }
        // Callbacks and class methods may precede the code that populates a field.
        // Collect unambiguous pool assignments per module and per class first.
        const globals = new Map(), instances = new WeakMap();
        const callbacks = new Map();
        const resolveCallback = node => node?.type === 'Identifier' ? callbacks.get(node.name) : node;
        let collecting = true;
        function visit(node, functionDepth = 0, scope, parent) {
            if (!node || typeof node.type !== 'string') return;
            const fn = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type);
            const staticField = node.type === 'StaticBlock' || (node.type === 'PropertyDefinition' && node.static);
            if (!scope || fn || staticField || node.type === 'ClassBody' || node.type === 'BlockStatement' || node.type === 'CatchClause') {
                scope = { parent: scope, bindings: new Map(), globals, instance: scope?.instance };
                if (node.type === 'ClassBody') {
                    if (collecting) instances.set(node, new Map());
                    scope.instance = instances.get(node);
                } else if (staticField || (fn && node.type !== 'ArrowFunctionExpression'
                    && (parent?.type !== 'MethodDefinition' || parent.static))) scope.instance = undefined;
                for (const param of fn ? node.params : []) {
                    const id = param.type === 'AssignmentPattern' ? param.left : param;
                    if (id.type !== 'Identifier') continue;
                    const type = receiverHints.get(id.name);
                    scope.bindings.set(id.name, type && { type, basis: 'name' });
                }
            }
            if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
                const hint = receiverHints.get(node.id.name);
                const inferred = receiver(node.init, scope);
                const possible = hint && !['ObjectExpression', 'ArrayExpression', 'Literal'].includes(node.init?.type);
                scope.bindings.set(node.id.name, inferred ?? (possible ? { type: hint, basis: 'name' } : undefined));
            }
            if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier') {
                const { name } = node.left;
                let target = scope;
                while (target.parent && !target.bindings.has(name)) target = target.parent;
                target.bindings.set(name, node.operator === '=' ? receiver(node.right, scope) : undefined);
            }
            const nested = functionDepth + (fn ? 1 : 0);
            if (collecting) {
                // A duplicate declaration makes the reference ambiguous across scopes.
                if (side === 'client' && (node.type === 'FunctionDeclaration' || node.type === 'VariableDeclarator')) {
                    const name = node.id?.name;
                    if (name) callbacks.set(name, callbacks.has(name) ? undefined : (node.init ?? node));
                }
                const declaration = node.type === 'PropertyDefinition' && !node.static && node.value != null;
                if (declaration || (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression')) {
                    const key = declaration && (node.computed ? literal(node.key) : fieldName(node.key));
                    const field = declaration ? (key && 'this.' + key) : memberPath(node.left);
                    const table = memberTable(scope, field);
                    const value = declaration ? node.value : node.right;
                    // A lifecycle reset does not contradict a type seen in another handler.
                    if (table && !(value.type === 'Literal' && value.value === null)
                        && !(value.type === 'Identifier' && value.name === 'undefined')) {
                        const hint = (declaration || node.operator === '=') && receiver(value, scope);
                        const type = hint?.type;
                        // Passing a name-only hint through a field must not turn it into proof.
                        const prior = table.get(field);
                        const consistent = type && (!table.has(field) || prior?.type === type);
                        table.set(field, consistent ? { type, basis: 'member', known: hint.known && (!prior || prior.known) } : undefined);
                    }
                }
                return visitChildren(node, nested, scope);
            }
            const location = { file, line: node.loc.start.line, column: node.loc.start.column + 1 };
            const path = memberPath(node);
            if (node.type === 'MemberExpression' && path?.startsWith('mp.') && memberTable(scope, path)) {
                const message = side === 'server' && /^mp\.world\.trafficLights\.(locked|state)$/.test(path)
                    ? trafficLightsMigration
                    : side === 'client' && path.startsWith('mp.voiceChat.') && Object.hasOwn(voiceMigrations, property(node))
                        && memberPath(node.object) === 'mp.voiceChat' ? voiceMigrations[property(node)] : undefined;
                if (message) report.migrationWarnings.push({ ...location, callee: path, mode: 'stub', message });
            }
            if (path?.startsWith('mp.config.')) configKeys.add(path.split('.')[2]);
            if (node.type === 'AssignmentExpression') {
                const left = node.left;
                if (left.type === 'MemberExpression') {
                    const key = property(left);
                    const object = receiver(left.object, scope);
                    const assigned = memberPath(left);
                    if (object && typeof key === 'string' && /^\w+$/.test(key)) {
                        const extension = ['FunctionExpression', 'ArrowFunctionExpression'].includes(node.right.type);
                        record(writes, object.type + '.' + key, { ...location, basis: object.basis, extension });
                        if (side === 'server' && object.known && !extension) {
                            if (object.type === 'label' && key === 'drawDistance') {
                                review(report, location, 'label.drawDistance', 'label-distance',
                                    'Set drawDistance in the options of mp.labels.new. The property is read-only after creation.');
                            } else if (object.type === 'blip' && key === 'model') {
                                review(report, location, 'blip.model', 'blip-sprite',
                                    'Use blip.sprite to change the map icon. Writing blip.model does not update it.');
                            }
                        }
                    } else if (/^mp\.(?:game|voiceChat|system|gui|world|nametags|user)\.\w+(?:\.\w+)*$/.test(assigned)) {
                        record(writes, assigned, location);
                    }
                }
            }
            if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration'
                || (node.type === 'ExportNamedDeclaration' && node.source)) dependency(node, node.source);
            if (node.type === 'ImportExpression') dependency(node, node.source);
            if (node.type === 'CallExpression' || node.type === 'NewExpression') {
                const callee = memberPath(node.callee);
                inspectCall(report, node, callee, location);
                if (side === 'client' && callee?.startsWith('mp.') && memberTable(scope, callee)) {
                    if (memberPath(node.callee.object) === 'mp.game.weapon' && Object.hasOwn(damageMigrations, property(node.callee))) {
                        report.migrationWarnings.push({ ...location, callee, mode: 'stub', message: damageMigrations[property(node.callee)] });
                    } else if (callee === 'mp.pickups.new' || callee === 'mp.game.object.createPortablePickup2') {
                        report.migrationWarnings.push({ ...location, callee, mode: 'stub', message: localPickupMigration });
                    } else if (callee === 'mp.game.ui.setMultiplayerHudCash') {
                        report.migrationWarnings.push({ ...location, callee, mode: 'stub', message: hudCashMigration });
                    } else if (['mp.game.graphics.setLightsState', 'mp.game.graphics.resetLightsState'].includes(callee)) {
                        report.migrationWarnings.push({ ...location, callee, mode: 'stub', message: lightMigration });
                    } else if (callee === 'mp.game.wait') {
                        review(report, location, callee, 'synchronous-wait',
                            'Use await mp.game.waitAsync(ms). Opt into migrateWait for supported readiness loops.');
                    } else if (callee === 'mp.game.vehicle.createMissionTrain') {
                        review(report, location, callee, 'local-train', trainMigration);
                    } else if (callee === 'mp.game.gameplay.clearAreaOfVehicles' && networkFlag(node.arguments, 8)) {
                        review(report, location, callee, 'local-traffic', trafficMigration);
                    } else if (callee === 'mp.game.vehicle.createVehicle' && networkFlag(node.arguments, 5)) {
                        report.migrationWarnings.push({ ...location, callee, mode: 'stub', message: vehicleMigration });
                    } else if (callee === 'mp.game.ped.addScenarioBlockingArea' && networkFlag(node.arguments, 6)) {
                        review(report, location, callee, 'local-scenario', scenarioMigration);
                    } else if (localEffectAliases.has(callee)) {
                        review(report, location, callee, 'local-effect', effectMigration);
                    } else if (callee === 'mp.gui.takeScreenshot') {
                        const compression = numericLiteral(node.arguments[3]);
                        const extra = compression > 0 ? ' Compression level is selected by the system encoder.' : '';
                        review(report, location, callee, 'screenshot',
                            'Declare Screen Capture permission. Await the URL in the same resource. Images are held in memory.' + extra);
                    } else if (callee === 'mp.voiceChat.cleanupAndReload'
                        && ((!node.arguments.some(arg => arg.type === 'SpreadElement') && node.arguments.length !== 3)
                            || node.arguments.some(arg => arg.type === 'Literal' && arg.value !== true))) {
                        review(report, location, callee, 'voice-reload', 'Only cleanupAndReload(true, true, true) is supported.');
                    }
                }
                if (side === 'client' && callee?.startsWith('mp.raycasting.') && memberTable(scope, callee)) {
                    inspectRaycast(report, location, callee, node.arguments);
                }
                if (node.callee.type === 'MemberExpression') {
                    const object = receiver(node.callee.object, scope);
                    const key = property(node.callee);
                    if (object && typeof key === 'string' && /^\w+$/.test(key)) {
                        record(entityCalls, object.type + '.' + key, { ...location, basis: object.basis });
                        if (side === 'client' && key === 'setHeadOverlay' && object.known
                            && (object.type === 'player' || object.type === 'ped')
                            && !node.arguments.slice(0, 2).some(arg => arg.type === 'SpreadElement')) {
                            const opacity = numericLiteral(node.arguments[2]);
                            if (opacity < 0 || opacity > 1) {
                                review(report, location, object.type + '.setHeadOverlay', 'overlay-opacity',
                                    'Argument 3 is opacity in the range 0..1. Use 1 for full opacity.');
                            }
                        }
                        if (side === 'client' && object.type === 'vehicle' && Object.values(vehicleExplosionMethods).includes(key)) {
                            explosionWarning(report, { ...location, basis: object.basis }, 'vehicle.' + key);
                        }
                    } else if (object && key == null) {
                        report.dynamicCalls.push({ ...location, reason: 'computed-entity-method', entity: object.type });
                    }
                }
                if (callee?.startsWith('mp.')) record(calls, callee, location);
                if (callee === 'require') dependency(node, node.arguments[0]);
                if (callee === 'call' && functionDepth === 0) report.topLevelCalls.push(location);
                if (aliases.has(callee) || callee === 'mp.events.add' || (callee === 'mp._events.add' && side === 'client')
                    || (callee === 'mp.events.addLocal' && side === 'server')) {
                    const first = node.arguments[0], name = literal(first);
                    if (name !== null) registerEvent(callee, name, location, resolveCallback(node.arguments[1]));
                    else if (first && first.type !== 'ObjectExpression' && !callee.startsWith('mp.events.'))
                        report.dynamicCalls.push({ ...location, callee, reason: 'event-name' });
                    if (first?.type === 'ObjectExpression') {
                        for (const item of first.properties) {
                            const key = item.computed ? literal(item.key) : item.key?.name ?? literal(item.key);
                            const place = item.key ?? item;
                            const at = { file, line: place.loc.start.line, column: place.loc.start.column + 1 };
                            if (key !== null && key !== undefined) registerEvent(callee, key, at, resolveCallback(item.value));
                            else report.dynamicCalls.push({ ...at, callee, reason: 'event-name' });
                        }
                    }
                }
            }
            visitChildren(node, nested, scope);
        }
        function visitChildren(node, nested, scope) {
            for (const value of Object.values(node)) {
                if (Array.isArray(value)) { for (const child of value) visit(child, nested, scope, node); }
                else if (value && typeof value === 'object' && typeof value.type === 'string') visit(value, nested, scope, node);
            }
        }
        visit(ast);
        collecting = false;
        visit(ast);
    }
    const inventory = map => [...map].sort(([a], [b]) => a.localeCompare(b))
        .map(([name, locations]) => ({ name, count: locations.length, locations }));
    report.configKeys = [...configKeys].sort();
    report.events = inventory(events);
    report.mpCalls = inventory(calls);
    report.entityCalls = inventory(entityCalls);
    report.propertyWrites = inventory(writes);
    report.dependencies = [...dependencies.values()].sort((a, b) => a.request.localeCompare(b.request));
    const base = report.entries.findIndex(file => file.startsWith('base/'));
    if (base > 0) {
        const precedingModules = new Set(report.entries.slice(0, base).map(file => file.split('/')[0]));
        report.startupHazards.push({
            reason: 'base-loads-after-other-packages', baseEntry: report.entries[base],
            precedingEntries: report.entries.slice(0, base),
            topLevelCallsBeforeBase: report.topLevelCalls.filter(item => precedingModules.has(item.file.split('/')[0])),
        });
    }
    return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [root, ...args] = process.argv.slice(2);
    const eventAliases = [];
    let output, side, valid = true;
    for (let i = 0; i < args.length; i += 2) {
        const flag = args[i], value = args[i + 1];
        if (flag === '--output' && !output && value && !value.startsWith('--')) output = value;
        else if (flag === '--side' && !side && sides.includes(value)) side = value;
        else if (flag === '--event-alias' && value && aliasName.test(value)) eventAliases.push(value);
        else valid = false;
    }
    if (!root || !valid) {
        console.error('Usage: node inspect-project.mjs <packages-directory> [--side client|server|cef] [--event-alias fn] [--output <report.json>]');
        process.exitCode = 1;
    } else {
        try {
            const report = inspectProject(root, { side, eventAliases });
            const json = `${JSON.stringify(report, null, 2)}\n`;
            if (output) writeFileSync(resolve(output), json, { encoding: 'utf8', flag: 'wx' });
            else process.stdout.write(json);
        } catch (error) {
            console.error(`Project inspection failed (${error.code ?? error.name}); no mod code was executed.`);
            process.exitCode = 1;
        }
    }
}
