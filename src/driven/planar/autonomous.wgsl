// A 24-byte immutable seed. The last expanded matrix is the live state.
// Coordinates are multiples of 1/1024 within +/-2^14, exact in f32.
struct Seed {
    start: vec2u,
    velocity: vec2u,
    facing: vec2u,
}

struct Instance {
    model: array<u32, 16>,
    color: u32,
}

struct Config {
    count: u32,
    color: u32,
    steps: u32,
    reset: u32,
    lower: vec2i,
    span: vec2u,
}

@group(0) @binding(0) var<storage, read> seeds: array<Seed>;
@group(0) @binding(1) var<storage, read_write> instances: array<Instance>;
@group(0) @binding(2) var<uniform> config: Config;

fn advance(start: vec2u, velocity: vec2u) -> vec2u {
    // Span <= 2^25. This fast path cannot overflow even at maximum speed.
    if config.steps <= 120u {
        return (start + velocity * config.steps) % config.span;
    }
    // Base-64 modular multiplication for arbitrary seeks. Each unreduced
    // intermediate is bounded by (64 + 63) * (2^25 - 1).
    var distance = vec2u(0u);
    for (var shift = 30i; shift >= 0i; shift -= 6i) {
        let digit = (config.steps >> u32(shift)) & 63u;
        distance = (distance * 64u + velocity * digit) % config.span;
    }
    return (start + distance) % config.span;
}

@compute @workgroup_size(64)
fn flow(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if i >= config.count { return; }
    let seed = seeds[i];
    var start = seed.start;
    if config.reset == 0u {
        let live = vec2u(instances[i].model[12], instances[i].model[14]);
        start = vec2u(vec2i(bitcast<vec2f>(live) * 1024.0) - config.lower);
    }
    let next = config.lower + vec2i(advance(start, seed.velocity));
    let position = bitcast<vec2u>(vec2f(next) / 1024.0);
    if config.reset == 0u {
        instances[i].model[12] = position.x;
        instances[i].model[14] = position.y;
        return;
    }
    let negative = seed.facing ^ vec2u(0x80000000u);
    instances[i].model = array<u32, 16>(
        negative.y, 0u, seed.facing.x, 0u,
        0u, 0x3f800000u, 0u, 0u,
        negative.x, 0u, negative.y, 0u,
        position.x, 0u, position.y, 0x3f800000u
    );
    instances[i].color = config.color;
}
