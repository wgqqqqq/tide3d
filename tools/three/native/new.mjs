import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

import { binaryExtensions } from './game-bundle.mjs';

const [dir, lang] = process.argv.slice(2);
if (!dir || !['js', 'ts'].includes(lang)) throw Error('Expected new PATH --lang ts|js');
const root = resolve(import.meta.dirname, '../../..');
const sdk = relative(dir, root).replaceAll('\\', '/');
const entry = 'main.' + lang;
await mkdir(dir); // Refuse to overwrite an existing project.
await copyFile(join(import.meta.dirname, 'starter.js'), join(dir, entry));
if (lang === 'ts') {
  const modules = binaryExtensions.map(
    (ext) => "declare module '*" + ext + "' { const bytes: Uint8Array; export default bytes; }",
  );
  await writeFile(join(dir, 'assets.d.ts'), modules.join('\n') + '\n');
}
const json = (file, object) => writeFile(join(dir, file), JSON.stringify(object, null, 2) + '\n');
await json('package.json', {
  private: true,
  type: 'module',
  scripts: { play: 'node tide.mjs play', build: 'node tide.mjs build' },
  dependencies: {
    '@tide3d/three': 'file:' + sdk + '/packages/three',
    '@tide3d/engine': 'file:' + sdk + '/packages/engine',
  },
});
await json(lang === 'ts' ? 'tsconfig.json' : 'jsconfig.json', {
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    paths: {
      '@tide3d/three': [sdk + '/target/tide3d-three/index.d.ts'],
      '@tide3d/three/webgpu': [sdk + '/target/tide3d-three/webgpu.d.ts'],
      '@tide3d/engine': [sdk + '/packages/engine/index.d.ts'],
      '@tide3d/engine/forge': [sdk + '/packages/engine/forge.d.ts'],
      '@tide3d/engine/kits': [sdk + '/packages/engine/kits.d.ts'],
      'three/*': [sdk + '/target/tide3d-three/node_modules/@types/three/*'],
    },
    types: [],
  },
  include: lang === 'ts' ? [entry, 'assets.d.ts'] : [entry],
});
await writeFile(join(dir, '.gitignore'), 'node_modules/\n');
await writeFile(
  join(dir, 'tide.mjs'),
  [
    "import { resolve } from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    'const root = resolve(import.meta.dirname, ' + JSON.stringify(sdk) + ');',
    'process.chdir(root);',
    'process.argv.splice(3, 0, resolve(import.meta.dirname, ' + JSON.stringify(entry) + '));',
    "await import(pathToFileURL(resolve(root, 'tools/three/native/game.mjs')));",
    '',
  ].join('\n'),
);
await writeFile(
  join(dir, 'README.md'),
  [
    '# Tide3D game',
    '',
    'Edit ' +
      entry +
      '. Run commands from this directory. The host uses your local Tide3D checkout.',
    'Run npm install --install-links for editor types. No package install is needed here to play.',
    '',
    '```sh',
    'npm run play -- --platform desktop',
    'npm run play -- --platform web',
    'npm run play -- --platform ios',
    'npm run play -- --platform android',
    'npm run build -- --platform web',
    'npm run build -- --platform android --device',
    'npm run build -- --platform ios --device',
    '```',
    '',
    'Use --device only with mobile builds for hardware. The iOS device bundle requires development signing.',
    'Use a booted iOS simulator or Android arm64 emulator. The mobile development slot dev.tide3d.game is shared across projects.',
    'Set a unique saveKey when saving progress. To relocate the engine, update tide.mjs and package.json.',
    '',
  ].join('\n'),
);
console.log(
  'Created ' +
    join(dir, entry) +
    '\n  cd ' +
    JSON.stringify(dir) +
    '\n  npm run play -- --platform desktop',
);
