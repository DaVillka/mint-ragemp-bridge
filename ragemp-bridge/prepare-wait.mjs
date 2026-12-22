import { parse } from './source-parser.mjs';

// Opt-in migration of polling loops. Keep the original test, initializer and first
// synchronous fast path, including for minified for(init; !ready(); ) loops.
const readiness = new Set([
    'mp.game.audio.prepareAlarm', 'mp.game.streaming.hasAnimDictLoaded',
    'mp.game.streaming.hasModelLoaded', 'mp.game.streaming.hasAnimSetLoaded',
    'mp.game.graphics.hasStreamedTextureDictLoaded',
]);
const synchronous = new Set(['render', 'incomingDamage', 'outgoingDamage', 'playerWeaponShot',
    'playerDamage', 'playerDeath', 'projectile', 'explosion']);
const listeners = new Set(['mp.events.add', 'mp._events.add', 'gm.events.add']);
const functions = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'FunctionDeclaration']);
const options = { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true };

function path(node) {
    if (node?.type === 'ThisExpression') return 'this';
    if (node?.type === 'Identifier') return node.name;
    if (node?.type === 'MemberExpression' && !node.computed && !node.optional)
        return path(node.object) + '.' + node.property.name;
}

function shadows(node) {
    switch (node?.type) {
        case 'Identifier': return node.name === 'mp' || node.name === 'gm';
        case 'AssignmentPattern': return shadows(node.left);
        case 'RestElement': return shadows(node.argument);
        case 'ArrayPattern': return node.elements.some(shadows);
        case 'ObjectPattern': return node.properties.some(p => shadows(p.value ?? p));
        default: return false;
    }
}

function callbackKind(node, parent, owner) {
    if (node.generator || node.body.type !== 'BlockStatement') return;
    if (parent?.type === 'MethodDefinition' && !parent.computed && !parent.static
        && parent.key.name === 'LoadTextureDictionary' && owner?.type === 'ClassBody') return 'sprite';
    if (parent?.type === 'CallExpression' && listeners.has(path(parent.callee)) && parent.arguments[1] === node) {
        const event = parent.arguments[0].value;
        if (typeof event === 'string' && !synchronous.has(event)) return 'event';
    }
    // Some packages keep a paired start/stop controller. A stop during loading
    // must prevent the continuation from starting an animation after release.
    if (parent?.type === 'Property' && parent.key.name === 'start' && !parent.computed && !parent.method
        && node.type === 'FunctionExpression' && owner?.type === 'ObjectExpression'
        && owner.properties.some(p => p.key?.name === 'active' && !p.computed)
        && owner.properties.some(p => p.key?.name === 'stop' && !p.computed && functions.has(p.value?.type)))
        return 'controller';
}

function pollingLoop(call, ancestors, kind) {
    if (call.optional || call.arguments.length !== 1 || call.arguments[0].value !== 0) return;
    let index = ancestors.length - 1;
    let body = ancestors[index--];
    if (body.type !== 'ExpressionStatement') return;
    if (ancestors[index]?.type === 'BlockStatement' && ancestors[index].body.length === 1) body = ancestors[index--];
    const loop = ancestors[index];
    if (!(loop?.type === 'WhileStatement' || (loop?.type === 'ForStatement' && !loop.update))
        || loop.body !== body || ancestors[index - 1]?.type === 'LabeledStatement') return;
    const test = loop.test;
    if (kind === 'sprite') {
        if (test?.type === 'UnaryExpression' && test.operator === '!'
            && path(test.argument) === 'this.IsTextureDictionaryLoaded') return loop;
        return;
    }
    if (test?.type !== 'UnaryExpression' || test.operator !== '!' || test.argument.type !== 'CallExpression'
        || !readiness.has(path(test.argument.callee))) return;
    return loop;
}

// NativeUI requests a dictionary from a synchronous property setter. Keep the
// request synchronous and defer just the last draw until its dictionary is ready.
function spriteEdits(scope, source) {
    const { node, owner, loops } = scope;
    const [loop] = loops;
    const body = node.body.body;
    const method = (name, kind) => owner.body.find(m => m.kind === kind && m.key.name === name && !m.static && !m.computed)?.value;
    const getter = method('IsTextureDictionaryLoaded', 'get')?.body.body;
    const draw = method('Draw', 'method');
    const request = loop.init ?? body[0]?.expression;
    const last = draw?.body.body.at(-1);
    const drawCall = last?.expression;
    const key = draw?.params[0]?.name;
    if (loops.length !== 1 || body.at(-1) !== loop || body.length !== (loop.init ? 1 : 2)
        || path(request?.callee) !== 'mp.game.graphics.requestStreamedTextureDict'
        || path(request.arguments[0]) !== 'this._textureDict'
        || getter?.length !== 1 || path(getter[0].argument?.callee) !== 'mp.game.graphics.hasStreamedTextureDictLoaded'
        || path(getter[0].argument.arguments[0]) !== 'this._textureDict'
        || !key || draw.params.some(shadows) || last?.type !== 'ExpressionStatement'
        || path(drawCall?.callee) !== 'mp.game.graphics.drawSprite'
        || path(drawCall.arguments[0]) !== key) return;
    const load = loop.init ? source.slice(request.start, request.end) + ';' : '';
    const guard = 'if(!mp.game.graphics.hasStreamedTextureDictLoaded(' + key + '))return;';
    return [[loop.start, loop.end, load], [last.start, last.start, guard]];
}

export function migrateWaits(source) {
    const ancestors = [], scopes = [], edits = [];
    let total = 0, migrated = 0;
    function visit(node, scope) {
        if (!node?.type) return;
        if (functions.has(node.type) || node.type === 'Program') {
            const kind = callbackKind(node, ancestors.at(-1), ancestors.at(-2));
            if (shadows(node.id) && scope) scope.shadow = true;
            scope = { node, parent: scope, kind, owner: ancestors.at(-2),
                shadow: node.params?.some(shadows) || shadows(node.id), loops: [] };
            scopes.push(scope);
        }
        if (node.type === 'VariableDeclarator' && shadows(node.id) || node.type === 'CatchClause' && shadows(node.param)
            || node.type === 'ClassDeclaration' && shadows(node.id) || node.type === 'WithStatement') scope.shadow = true;
        if (node.type === 'ReturnStatement' && node.argument) scope.returnsValue = true;
        if (node.type === 'CallExpression' && path(node.callee) === 'mp.game.wait') {
            total++;
            scope.loops.push(pollingLoop(node, ancestors, scope.kind));
        }
        ancestors.push(node);
        for (const child of Object.values(node)) {
            if (Array.isArray(child)) { for (const item of child) visit(item, scope); }
            else if (child?.type) visit(child, scope);
        }
        ancestors.pop();
    }
    visit(parse(source, options));
    let counter = '__mintWaitBudget';
    while (source.includes(counter)) counter += '_';
    for (const scope of scopes) {
        const { node, loops, kind } = scope;
        if (!kind || !loops.length || scope.returnsValue || loops.some(loop => !loop)) continue;
        let outer = scope;
        while (outer && !outer.shadow) outer = outer.parent;
        if (outer) continue;
        if (kind === 'sprite') {
            const changes = spriteEdits(scope, source);
            if (changes) { edits.push(...changes); migrated++; }
            continue;
        }
        if (!node.async) edits.push([node.start, node.start, 'async ']);
        for (const loop of loops) {
            const active = kind === 'controller';
            const timeout = active ? 'this.active=false;return;' : 'throw new Error("RAGE polling timeout");';
            edits.push([loop.start, loop.start, '{let ' + counter + '=600;']);
            edits.push([loop.body.start, loop.body.end, '{if(!' + counter + '--){' + timeout +
                '}await mp.game.waitAsync(0);' + (active ? 'if(!this.active)return;' : '') + '}}']);
            migrated++;
        }
    }
    for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0]))
        source = source.slice(0, start) + text + source.slice(end);
    if (edits.length) parse(source, options);
    return { source, migrated, remaining: total - migrated };
}
