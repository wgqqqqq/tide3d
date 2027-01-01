// Internal hooks only. Loading a scene asset must not import a level manager.
export const inspectGroup = Symbol('inspectGroup');
export const levelHost = Symbol('levelHost');
export const physicsReady = Symbol('physicsReady');
export const levelTransition = Symbol('levelTransition');
// Scene assets and building scopes can retire clones, tags and bodies together.
export const sceneScope = Symbol('sceneScope');
// A named flow can lend its committed Rust network to another simulation.
export const networkSource = Symbol('networkSource');
