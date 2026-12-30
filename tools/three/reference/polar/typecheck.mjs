// Same strict options and public declarations as the isolated author check.
import { engineTypes } from '../../engine-types.mjs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { main } from './harness.mjs';
const ts = createRequire(resolve('tools/campus/package.json'))('typescript');
const sdk = resolve('target/tide3d-three');
for (const version of ['v1', 'v2'])
  for (const pure of [true, false]) {
    const entry = main(pure, version);
    const program = ts.createProgram([entry], {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      baseUrl: process.cwd(),
      skipLibCheck: true,
      paths: {
        '@tide3d/three': [sdk + '/index.d.ts'],
        ...engineTypes,
        three: [sdk + '/node_modules/@types/three/index.d.ts'],
      },
    });
    const diags = ts.getPreEmitDiagnostics(program);
    console.log(ts.version, version, pure ? 'three' : 'tide', diags.length);
    if (diags.length) {
      console.error(
        ts.formatDiagnostics(diags, {
          getCanonicalFileName: (x) => x,
          getCurrentDirectory: () => process.cwd(),
          getNewLine: () => '\n',
        }),
      );
      process.exitCode = 1;
    }
  }
