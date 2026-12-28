// Static API inventory. Parse only, with no imports or execution of the application.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

if (!process.argv[2]) throw Error('Expected the local TypeScript source directory');
const src = resolve(process.argv[2]);
const here = dirname(fileURLToPath(import.meta.url));
const kit = resolve(here, '../../packages/three/index.d.ts');
const types = join(here, 'node_modules/@types/three');
const output = resolve(process.env.TIDE_JS_OUT || 'target/campus');
const declaration = process.argv[3] ? resolve(process.argv[3]) : kit;
if (output === src || output.startsWith(src + '/'))
  throw Error('Select output outside application source');
function state() {
  const git = (...args) =>
    execFileSync('git', ['--no-optional-locks', '-C', src, '-c', 'core.fsmonitor=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  try {
    return {
      head: git('rev-parse', 'HEAD'),
      directory: git('rev-parse', '--show-prefix'),
      clean: !git('status', '--porcelain'),
    };
  } catch {
    return null;
  }
}
const initial = state();
const files = readdirSync(src, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && /\.tsx?$/.test(f.name) && !f.name.endsWith('.d.ts'))
  .map((f) => join(f.parentPath, f.name))
  .sort();
if (!files.length) throw Error('No TypeScript sources in input');
const opts = {
  noEmit: true,
  skipLibCheck: true,
  strict: true,
  types: [],
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ESNext,
  jsx: ts.JsxEmit.Preserve,
  paths: {
    three: [join(types, 'index.d.ts')],
    'three/addons/*': [join(types, 'examples/jsm/*')],
    'three/*': [join(types, '*')],
  },
};
const host = ts.createCompilerHost(opts);
const adapterText = readFileSync(declaration, 'utf8');
const read = host.readFile;
host.readFile = (path) => (path === kit ? adapterText : read(path));
const program = ts.createProgram([...files, kit], opts, host);
const checker = program.getTypeChecker();
const decl = program
  .getSourceFile(kit)
  .statements.find((s) => ts.isClassDeclaration(s) && s.name.text === 'TideRenderer');
const adapter = checker.getTypeAtLocation(decl);
function declared(key) {
  let t = adapter;
  for (const part of key.split('.')) {
    const p = t.getProperty(part);
    if (!p) return false;
    t = checker.getTypeOfSymbolAtLocation(p, decl);
  }
  return true;
}
const bins = {
  constructors: new Map(),
  renderer: new Map(),
  firstArgumentMismatch: new Map(),
  material: new Map(),
  materialWrites: new Map(),
  addons: new Map(),
  browser: new Map(),
};
const sourceHash = createHash('sha256');
let lines = 0,
  syntaxErrors = 0;
for (const file of files) {
  const sf = program.getSourceFile(file);
  const name = relative(src, file).replaceAll('\\', '/');
  sourceHash.update(name + '\0' + sf.text + '\0');
  lines += sf.text.trimEnd().split(/\r?\n/).length;
  syntaxErrors += program.getSyntacticDiagnostics(sf).length;
  function add(bin, key, node) {
    const list = bins[bin].get(key) ?? [];
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    list.push([name, line + 1, character + 1]);
    bins[bin].set(key, list);
  }
  function visit(n) {
    if (ts.isImportDeclaration(n) && n.moduleSpecifier.text.startsWith('three/'))
      add('addons', n.moduleSpecifier.text, n);
    if (ts.isNewExpression(n)) {
      const symbol = checker
        .getTypeAtLocation(n.expression)
        .getConstructSignatures()[0]
        ?.getReturnType()
        .getSymbol();
      if (symbol?.declarations?.some((d) => d.getSourceFile().fileName.startsWith(types + '/')))
        add('constructors', symbol.name, n);
    }
    if (ts.isPropertyAccessExpression(n)) {
      const key = n.name.text;
      const symbol = checker.getSymbolAtLocation(n.name);
      if (
        symbol?.declarations?.some(
          (d) =>
            d.getSourceFile().fileName === join(types, 'src/renderers/WebGLRenderer.d.ts') &&
            ts.isClassDeclaration(d.parent) &&
            d.parent.name.text === 'WebGLRenderer',
        )
      ) {
        let path = key,
          member = n;
        while (
          ts.isPropertyAccessExpression(member.parent) &&
          member.parent.expression === member
        ) {
          member = member.parent;
          path += '.' + member.name.text;
        }
        add('renderer', path, n.name);
        // Restrict this check to ordinary, concrete first parameters. A member's
        // existence alone says nothing about accepting offscreen targets.
        const method = adapter.getProperty(key);
        if (
          method &&
          ts.isCallExpression(n.parent) &&
          n.parent.expression === n &&
          n.parent.arguments.length
        ) {
          const args = checker.getTypeAtLocation(n.parent.arguments[0]);
          const signatures = checker.getTypeOfSymbolAtLocation(method, decl).getCallSignatures();
          if (
            signatures.length &&
            signatures.every(
              (s) =>
                s.parameters.length &&
                !s.typeParameters &&
                !checker.isTypeAssignableTo(
                  args,
                  checker.getTypeOfSymbolAtLocation(s.parameters[0], decl),
                ),
            )
          ) {
            add('firstArgumentMismatch', key, n.name);
          }
        }
      }
      if (
        ['onBeforeCompile', 'customProgramCacheKey'].includes(key) &&
        symbol?.declarations?.some((d) =>
          d.getSourceFile().fileName.startsWith(types + '/src/materials/'),
        )
      ) {
        add('material', key, n.name);
        if (
          ts.isBinaryExpression(n.parent) &&
          n.parent.left === n &&
          n.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        )
          add('materialWrites', key, n.name);
      }
      if (
        ts.isIdentifier(n.expression) &&
        ['document', 'window', 'navigator'].includes(n.expression.text)
      )
        add('browser', n.expression.text + '.' + key, n);
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
}
function summarize(entries) {
  const order = Array.from(entries.keys()).sort();
  return Object.fromEntries(
    order.map((key) => {
      const sites = entries.get(key);
      return [key, { count: sites.length, files: new Set(sites.map((s) => s[0])).size, sites }];
    }),
  );
}
const inventory = Object.fromEntries(
  Object.entries(bins).map(([key, bin]) => [key, summarize(bin)]),
);
for (const [key, item] of Object.entries(inventory.renderer)) item.declared = declared(key);
const missing = Object.entries(inventory.renderer).filter(([, item]) => !item.declared);
const missingSites = missing.flatMap(([, item]) => item.sites);
const final = state();
const report = {
  repository: { initial, final },
  source: { hash: sourceHash.digest('hex'), files: files.length, lines, syntaxErrors },
  typescript: ts.version,
  types: JSON.parse(readFileSync(join(types, 'package.json'))).version,
  adapterHash: createHash('sha256').update(adapterText).digest('hex'),
  missingRenderer: {
    paths: missing.map(([key]) => key),
    references: missingSites.length,
    files: [...new Set(missingSites.map((s) => s[0]))].sort(),
  },
  totals: Object.fromEntries(
    Object.entries(inventory).map(([group, items]) => {
      const sites = Object.values(items).flatMap((i) => i.sites);
      return [
        group,
        {
          paths: Object.keys(items).length,
          references: sites.length,
          files: new Set(sites.map((s) => s[0])).size,
        },
      ];
    }),
  ),
  ...inventory,
};
mkdirSync(output, { recursive: true });
writeFileSync(join(output, 'audit.json'), JSON.stringify(report) + '\n');
console.log(
  report.repository,
  report.source,
  report.missingRenderer,
  report.totals,
  report.firstArgumentMismatch,
);
