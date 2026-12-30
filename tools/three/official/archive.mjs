// Publish the next baseline only after the full-batch checker succeeds.
// Keep hashes, observed camera paths and comparisons. Raw traces, untested
// candidates, binary assets and absolute paths stay in the local capture.
import { writeFileSync as write, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const cameraFields = [
  'tick',
  'samples',
  'lobes',
  'shaderTime',
  'sampleOrigin',
  'transmissionBatches',
  'transmissionLayers',
  'transparentDoublePasses',
  'reflectionPath',
  'reflectionFilter',
  'motionDraws',
  'motionFallback',
  'filterTargets',
  'transmissive',
  'alphaToCoverage',
  'nodeSurfaceMeshes',
  'nodeProgramMeshes',
  'nodeShaderMeshes',
  'environmentBakes',
  'environmentMap',
  'environmentApproximations',
  'physicalApproximations',
];

function result({ evidence, action, adapters, note, lines, sourceHash, changedLines, ...metrics }) {
  const camera = Object.fromEntries(cameraFields.map((key) => [key, evidence[key]]));
  const fields = ['pointLights', 'dynamicPoints', 'dispatches', 'particles', 'pointer'];
  const witness = [evidence, action].map((frame) =>
    Object.fromEntries(fields.filter((k) => frame?.[k] != null).map((k) => [k, frame[k]])),
  );
  return { ...metrics, camera, ...(Object.keys(witness[0]).length ? { witness } : {}) };
}

export function archive(root, data) {
  const { revision, baseline, summary, additions, experiments } = data;
  const rows = data.rows
    .filter((row) => row.results)
    .map(
      ({
        results,
        rank,
        batch,
        areas,
        id,
        newEntry,
        label,
        goal,
        hint,
        focus,
        tideDiff,
        tideOffDiff,
        tideActionDiff,
        variantDiff,
      }) => {
        const { lines, sourceHash, changedLines } = results[0];
        return {
          rank,
          batch,
          areas,
          id,
          newEntry,
          label,
          goal,
          hint,
          focus,
          tideDiff,
          tideOffDiff,
          tideActionDiff,
          variantDiff,
          lines,
          sourceHash,
          changedLines,
          results: results.map(result),
        };
      },
    );
  const dir = join(root, 'summaries');
  mkdirSync(dir, { recursive: true });
  const save = (name, value) =>
    write(join(dir, name + '.json'), JSON.stringify(value, null, 2) + '\n');
  for (const { name, report } of experiments) save(name, report);
  save('official', { revision, baseline, size: [768, 512], summary, additions, rows });
}
