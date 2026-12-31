// Type-check the public TS entries and count direct SDK call sites. Run after
// the Wasm build and installing its type packages (see docs/capabilities.zh-CN.md).
import { engineTypes } from './engine-types.mjs';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  options: { csv: { type: 'boolean' } },
  allowPositionals: true,
});
const ts = createRequire(new URL('../campus/package.json', import.meta.url))('typescript');
const sdk = resolve('target/tide3d-three');
const entries = readdirSync('examples')
  .filter((dir) => existsSync(resolve('examples', dir, 'main.ts')))
  .sort();
const names = positionals.length ? [...new Set(positionals)].sort() : entries;
for (const name of names) if (!entries.includes(name)) throw Error('Unknown example ' + name);
const read = (f) => readFileSync(f, 'utf8');
if (read(sdk + '/index.d.ts') !== read('packages/three/index.d.ts'))
  throw Error('Rebuild target/tide3d-three before checking the SDK');
const deps = JSON.parse(read('packages/three/package.json')).dependencies;
for (const [pkg, version] of Object.entries(deps)) {
  if (JSON.parse(read(sdk + '/node_modules/' + pkg + '/package.json')).version !== version)
    throw Error('Expected ' + pkg + ' ' + version + ' in ' + sdk);
}
const program = ts.createProgram(
  [
    ...names.map((n) => resolve('examples', n, 'main.ts')),
    // The alternate motion driver stays out of the upstream Three build.
    ...(names.includes('orbit-foundry') ? [resolve('examples/orbit-foundry/graph-motion.ts')] : []),
    resolve('packages/engine/composer.d.ts'),
    resolve('tools/three/game-systems.types.ts'),
  ],
  {
    strict: true,
    noEmit: true,
    resolveJsonModule: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: process.cwd(),
    paths: {
      '@tide3d/three': [sdk + '/index.d.ts'],
      ...engineTypes,
    },
  },
);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) {
  console.error(
    ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: (s) => s,
      getCurrentDirectory: process.cwd,
      getNewLine: () => '\n',
    }),
  );
  process.exit(1);
}
const engine = resolve('packages/engine') + sep;
const checker = program.getTypeChecker();
const methods = new Map();
for (const file of program.getSourceFiles()) {
  if (file.isDeclarationFile) continue;
  const path = relative(process.cwd(), file.fileName).split(sep).join('/');
  const [base, example] = path.split('/');
  if (base !== 'examples' || !names.includes(example)) continue;
  function visit(node) {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (declaration?.getSourceFile().fileName.startsWith(engine)) {
        const construct = ts.isConstructSignatureDeclaration(declaration);
        const container = construct ? declaration.parent.parent : declaration.parent;
        const declared = container.name?.getText();
        const owner = ts.isFunctionDeclaration(declaration) ? 'engine'
          : ['GameCore', 'GameServices'].includes(declared) ? 'Game'
          : ['LevelCore', 'LevelServices'].includes(declared) ? 'Level'
          : declared === 'ComponentCore' ? 'ComponentScope' : declared;
        const method = construct || ts.isConstructorDeclaration(declaration)
          ? 'new' : declaration.name?.getText();
        if (!owner || !method) throw Error('Unclassified SDK call in ' + path);
        const key = owner + '.' + method;
        if (!methods.has(key)) methods.set(key, {});
        const row = methods.get(key);
        (row[example] ??= []).push(
          path + '#L' + (file.getLineAndCharacterOfPosition(node.getStart()).line + 1),
        );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}
const count = (r) => Object.keys(r).length;
const sorted = [...methods.entries()].sort(
  ([a, x], [b, y]) => count(y) - count(x) || Number(a > b) - Number(a < b),
);
if (values.csv) {
  const line = (cells) => console.log(cells.map((c) => JSON.stringify(c)).join(','));
  line(['API', 'Examples', ...names, 'First call']);
  for (const [name, row] of sorted)
    line([name, count(row), ...names.map((n) => row[n]?.length ?? 0), Object.values(row)[0][0]]);
} else {
  console.log(
    JSON.stringify(
      {
        examples: names,
        methods: sorted.length,
        reused: sorted.filter(([, r]) => count(r) > 1).length,
        calls: Object.fromEntries(sorted),
      },
      null,
      2,
    ),
  );
}
