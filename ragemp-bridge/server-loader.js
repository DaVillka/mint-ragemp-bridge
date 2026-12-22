import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function loadServerPackages(root) {
    root = resolve(root instanceof URL ? fileURLToPath(root) : root);
    if (lstatSync(root).isSymbolicLink() || relative(root, realpathSync(root)) !== '') {
        throw new Error('Server package root must not use filesystem links');
    }
    const require = createRequire(join(root, 'package.json'));

    function within(directory, path) {
        const nested = relative(directory, path);
        if (isAbsolute(nested) || nested === '..' || nested.startsWith(`..${sep}`)) {
            throw new Error(`Server package entry escapes its directory: ${path}`);
        }
        return nested;
    }

    function inspect(path) {
        let current = root;
        let status = lstatSync(root);
        for (const part of within(root, path).split(sep).filter(Boolean)) {
            current = join(current, part);
            try { status = lstatSync(current); }
            catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
            if (status.isSymbolicLink()) throw new Error(`Server package entry uses a filesystem link: ${current}`);
        }
        return status;
    }

    function index(directory) {
        const path = join(directory, 'index.js');
        return inspect(path)?.isFile() ? path : null;
    }

    function main(directory) {
        const manifestPath = join(directory, 'package.json');
        if (!inspect(manifestPath)?.isFile()) return null;
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
            throw new TypeError(`Invalid server package.json: ${manifestPath}`);
        }
        if (manifest.main === undefined) return null;
        if (typeof manifest.main !== 'string' || !manifest.main) {
            throw new TypeError(`Server package main must name an entry file: ${manifestPath}`);
        }
        const path = resolve(directory, manifest.main);
        within(directory, path);
        // Discover entry files only; their dependencies use the ordinary Node resolver at execution time.
        for (const candidate of [path, `${path}.js`, `${path}.cjs`, `${path}.mjs`]) {
            if (inspect(candidate)?.isFile()) return candidate;
        }
        throw new Error(`Server package main file does not exist: ${path}`);
    }

    const entry = index(root) ?? main(root);
    const entries = entry ? [entry] : readdirSync(root).sort().flatMap(name => {
        if (name.startsWith('.') || name === 'node_modules') return [];
        const directory = join(root, name);
        if (!inspect(directory)?.isDirectory()) return [];
        const selected = main(directory) ?? index(directory);
        return selected ? [selected] : [];
    });
    for (const path of entries) require(path);
    return entries;
}
