import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// A standalone distribution carries its own Acorn. Never resolve a parser from the mod.
const parserPath = '../../server-core-node/deps/acorn/acorn/dist/acorn.mjs';
let parser = new URL('./vendor/acorn.mjs', import.meta.url);
if (!existsSync(parser)) parser = new URL(parserPath, import.meta.url);
if (!existsSync(parser) && process.env.MINT_RAGE_BRIDGE) {
    const root = process.env.MINT_RAGE_BRIDGE;
    parser = pathToFileURL(resolve(root, 'vendor/acorn.mjs'));
    if (!existsSync(parser)) parser = pathToFileURL(resolve(root, parserPath));
}
if (!existsSync(parser)) throw new Error('Set MINT_RAGE_BRIDGE to the MiNT tools/ragemp-bridge source directory');
export const { parse } = await import(parser.href);
