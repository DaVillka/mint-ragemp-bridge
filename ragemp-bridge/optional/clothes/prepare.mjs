import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../../source-parser.mjs';
import installClothesOffsets from './index.cjs';

const options = { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true };
// Fingerprint only the event call, optional getOffsets helper and adjacent category declarations.
// Whitespace, comments and quote style do not participate. Unknown logic must be ported manually.
const sourceShape = '9c68b58bb84e6b3375b7f7b992ecae29522ff2c9160685076e572385480e5287';
const bundleShape = '3f52d37f533fdebfb595916a2eb9eb392b6ec8929c9117e0516796c4eb90cb28';
function fingerprint(nodes) {
    const syntax = JSON.stringify(nodes, (key, value) => ['start', 'end', 'raw'].includes(key) ? undefined : value);
    return createHash('sha256').update(syntax).digest('hex');
}

function bindsMp(node) {
    switch (node?.type) {
        case 'Identifier': return node.name === 'mp';
        case 'AssignmentPattern': return bindsMp(node.left);
        case 'RestElement': return bindsMp(node.argument);
        case 'ArrayPattern': return node.elements.some(bindsMp);
        case 'ObjectPattern': return node.properties.some(item => bindsMp(item.value ?? item));
        default: return false;
    }
}

export function migrateClothes(source) {
    const installer = installClothesOffsets.toString();
    if (source.includes(installer)) throw new Error('The local clothes.getOffsets handler is already installed');
    const parents = [], matches = [];
    let helperReferences = 0;
    function visit(node) {
        if (!node?.type) return;
        if (node.type === 'WithStatement' || bindsMp(node.id) || bindsMp(node.param) || node.params?.some(bindsMp)) {
            throw new Error('Ambiguous mp binding. Install clothes.getOffsets manually');
        }
        if (node.type === 'Identifier' && node.name === 'getOffsets') helperReferences++;
        if (node.type === 'CallExpression' && node.arguments[0]?.value === 'clothes.getOffsets'
            && (node.callee.property?.name ?? node.callee.property?.value) === 'add') {
            matches.push({ call: node, path: [...parents] });
        }
        parents.push(node);
        for (const child of Object.values(node)) {
            if (Array.isArray(child)) child.forEach(visit);
            else if (child?.type) visit(child);
        }
        parents.pop();
    }
    visit(parse(source, options));
    if (matches.length !== 1) throw new Error('Expected exactly one clothes.getOffsets registration');
    const { call, path } = matches[0];
    const sequence = path.at(-1)?.type === 'SequenceExpression' ? path.pop() : undefined;
    const statement = path.pop(), scope = path.pop();
    const index = scope?.body?.indexOf?.(statement) ?? -1;
    const unknown = () => new Error('Unrecognized clothes.getOffsets structure. Install the handler manually');
    if (index < 0 || statement.type !== 'ExpressionStatement' || statement.expression !== (sequence ?? call)
        || (sequence && sequence.expressions.at(-1) !== call)) throw unknown();
    const next = scope.body.slice(index + 1, index + 4);
    let end = call.end, categories = 'm,c';
    if (sequence) {
        if (scope.type !== 'BlockStatement' || fingerprint([call, next[0]]) !== bundleShape) throw unknown();
    } else {
        if (scope.type !== 'Program' || helperReferences !== 2 || fingerprint([call, ...next]) !== sourceShape) throw unknown();
        end = next[0].end;
        categories = 'clothesTypes,propsTypes';
    }
    // Defer reads until the event fires. The original const declarations follow the registration.
    const replacement = '(' + installer + ')(mp,()=>[' + categories + '])';
    // A leading parenthesis must not turn the preceding statement into a function call.
    const result = source.slice(0, call.start) + (sequence ? replacement : ';' + replacement + ';') + source.slice(end);
    parse(result, options);
    return result;
}

export async function prepareClothes(file, apply = false) {
    const path = resolve(file);
    const directory = dirname(path);
    if (!['index.js', 'main.js'].includes(basename(path)) || basename(directory) !== 'client_packages'
        || basename(dirname(directory)) !== 'gamemode' || relative(path, await realpath(path)) !== '') {
        throw new Error('Expected a regular gamemode/client_packages/index.js or main.js in a resource copy');
    }
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected a private file copy without filesystem links');
    const original = await readFile(path);
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(original);
    const result = migrateClothes(source);
    if (!apply) return;
    const temporary = join(directory, '.clothes-' + randomUUID() + '.tmp');
    const handle = await open(temporary, 'wx', stat.mode);
    try {
        try { await handle.writeFile(result); }
        finally { await handle.close(); }
        if (!(await readFile(path)).equals(original)) throw new Error('Target changed during preparation');
        await rename(temporary, path);
    } catch (error) {
        await unlink(temporary);
        throw error;
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const apply = args[0] === '--apply';
    if (apply) args.shift();
    try {
        if (args.length !== 1 || args[0].startsWith('-')) {
            throw new Error('Usage: node optional/clothes/prepare.mjs [--apply] <gamemode/client_packages/main.js|index.js>');
        }
        await prepareClothes(args[0], apply);
        console.log(apply ? 'Replaced clothes.getOffsets in ' + args[0] : 'Verified clothes.getOffsets. No changes written.');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
