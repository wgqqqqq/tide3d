// Upstream r188 WebGL2 equivalent of examples/tide-harbor/stride.ts.
// The original local vertex is projected to world space before displacement.
import * as T from 'three';
export function crewMaterial(idPass, keeper = false) {
  const material = idPass
    ? new T.MeshBasicMaterial({ color: keeper ? 0 : 0xffffff })
    : new T.MeshStandardMaterial({
        vertexColors: true,
        emissive: keeper ? 0x704810 : 0,
        roughness: keeper ? 0.4 : 0.75,
      });
  material.onBeforeCompile = (shader) => {
    const anchor = '#include <begin_vertex>';
    if (!shader.vertexShader.includes(anchor)) throw Error('Missing r188 vertex chunk');
    shader.vertexShader = shader.vertexShader.replace(
      anchor,
      anchor +
        `
      vec4 local=vec4(position,1.);
      #ifdef USE_INSTANCING
        local=instanceMatrix*local;
      #endif
      vec3 wp=(modelMatrix*local).xyz;
      float swing=sin((wp.x+wp.z)*3.75);
      transformed.yz+=vec2(uv.y*swing*swing,uv.x*swing);`,
    );
  };
  return material;
}
