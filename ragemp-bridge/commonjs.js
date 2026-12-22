// Source values are text or lazy readers for explicitly published client files.
export function createCommonJsRequire(modules, externals = {}) {
    for (const [name, value] of [['modules', modules], ['externals', externals]]) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
            throw new TypeError(`${name} must be a record`);
        }
    }
    const sources = new Map();
    const externalModules = new Map(Object.entries(externals));
    const cache = Object.create(null);
    const packageConfigs = new Map();

    function normalize(request, directory = '') {
        if (typeof request !== 'string' || !request || /[\x00-\x1f\x7f\\]/.test(request)
            || request.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(request)) {
            throw new TypeError('CommonJS module paths must be nonempty relative POSIX paths');
        }
        const parts = directory ? directory.split('/') : [];
        for (const part of request.split('/')) {
            if (!part || part === '.') continue;
            if (part === '..') {
                if (!parts.length) throw new TypeError('CommonJS module path escapes the package root');
                parts.pop();
            } else parts.push(part);
        }
        return parts.join('/');
    }

    for (const [id, source] of Object.entries(modules)) {
        if (normalize(id) !== id || !['string', 'function'].includes(typeof source)) {
            throw new TypeError('CommonJS modules require canonical file IDs and source text or a source reader');
        }
        sources.set(id, source);
    }

    const dirname = id => id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '';
    const join = (directory, name) => directory ? `${directory}/${name}` : name;
    const withoutBom = source => source.replace(/^\uFEFF/, '');
    const directoryOnly = request => /(?:\/|(?:^|\/)\.{1,2})$/.test(request);

    function readSource(id) {
        const entry = sources.get(id);
        const source = typeof entry === 'function' ? entry() : entry;
        if (typeof source !== 'string') throw new TypeError(`CommonJS source reader must return text: ${id}`);
        return withoutBom(source);
    }

    function resolvePath(path, onlyDirectory = false, visited = new Set()) {
        if (!onlyDirectory) {
            for (const id of [path, `${path}.js`, `${path}.cjs`, `${path}.json`]) {
                if (/\.(?:js|cjs|json)$/.test(id) && sources.has(id)) return id;
            }
        }
        const index = ['js', 'cjs', 'json'].map(suffix => join(path, `index.${suffix}`)).find(id => sources.has(id));
        const packageId = join(path, 'package.json');
        if (sources.has(packageId)) {
            if (visited.has(path)) throw new Error(`Circular CommonJS package main: ${packageId}`);
            visited.add(path);
            if (!packageConfigs.has(packageId)) {
                packageConfigs.set(packageId, JSON.parse(readSource(packageId)));
            }
            const config = packageConfigs.get(packageId);
            const main = config !== null && typeof config === 'object' ? config.main : undefined;
            if (main !== undefined && typeof main !== 'string') {
                throw new TypeError(`CommonJS package main must be a string: ${packageId}`);
            }
            if (main) {
                const mainPath = normalize(main, path);
                if (mainPath === path && index) return index;
                const entry = resolvePath(mainPath, directoryOnly(main), visited);
                if (entry) return entry;
            }
        }
        return index;
    }

    function resolve(request, parent) {
        // Explicit host modules are values, not filesystem paths or built-in Node shims.
        if (typeof request === 'string' && request && externalModules.has(request)) return { external: true, id: request };
        const relative = typeof request === 'string' && /^(?:\.{1,2})(?:\/|$)/.test(request);
        const path = normalize(request, relative ? dirname(parent) : '');
        let id = resolvePath(path, directoryOnly(request));
        if (!id && !relative) {
            let directory = dirname(parent);
            while (true) {
                id = resolvePath(join(join(directory, 'node_modules'), path), directoryOnly(request));
                if (id || !directory) break;
                directory = dirname(directory);
            }
        }
        if (id) return { external: false, id };
        const error = new Error(`Cannot find module '${request}' from '${parent || '<root>'}'`);
        error.code = 'MODULE_NOT_FOUND';
        throw error;
    }

    function makeRequire(parent) {
        function require(request) {
            const { id, external } = resolve(request, parent);
            if (external) return externalModules.get(id);
            if (Object.hasOwn(cache, id)) return cache[id].exports;
            const module = { id, filename: id, exports: {}, loaded: false };
            module.require = makeRequire(id);
            cache[id] = module;
            try {
                const source = readSource(id);
                if (id.endsWith('.json')) module.exports = JSON.parse(source);
                else {
                    const filename = id.split('/').map(encodeURIComponent).join('/');
                    const code = source.replace(/^#![^\r\n]*/, '');
                    const initialExports = module.exports;
                    const execute = new Function('exports', 'require', 'module', '__filename', '__dirname',
                        `${code}\n;arguments[5](exports);\n//# sourceURL=mint-commonjs:///${filename}\n`);
                    execute.call(initialExports, initialExports, module.require, module, id, dirname(id) || '.', value => {
                        // RAGE clients replace exports directly; explicit module.exports keeps CommonJS precedence.
                        if (module.exports === initialExports) module.exports = value;
                    });
                }
                module.loaded = true;
                return module.exports;
            } catch (error) {
                delete cache[id];
                throw error;
            }
        }
        require.resolve = request => resolve(request, parent).id;
        require.cache = cache;
        return require;
    }

    return makeRequire('');
}
