// Each workgroup owns one independent network. All decisions are based on
// the same integer snapshot. Only the final projection uses floating point.
export default `
@group(0) @binding(0) var<storage, read_write> state: array<u32>;
@group(0) @binding(1) var<storage, read> data: array<u32>;
@group(0) @binding(2) var<storage, read> controls: array<u32>;
@group(0) @binding(3) var<storage, read_write> output: array<u32>;
@group(0) @binding(4) var<storage, read_write> report: array<u32>;
@group(0) @binding(5) var<uniform> config: vec4u;

const NONE = 0xffffffffu;
const UNITS = 60000.0;
const WIDTH = 128u;

// Queue links are one-based local IDs, with zero denoting an empty link.
// Each FIFO has exactly one tail and at most one admission per tick.
var<workgroup> position: array<i32, 129>;
var<workgroup> departed: array<u32, 129>;
var<workgroup> tails: array<u32, 512>;
var<workgroup> arriving: array<u32, 512>;
var<workgroup> busy: array<atomic<u32>, 128>;
var<workgroup> oldest: array<atomic<u32>, 128>;
var<workgroup> priority: array<atomic<u32>, 128>;
var<workgroup> newClosure: bool;
var<workgroup> totals: array<atomic<u32>, 4>;

fn next_lane(key: u32, open: u32, closed: u32) -> u32 {
    if closed != NONE {
        return controls[4u + key];
    }
    return data[open + key];
}

fn destination(via: u32, goal: u32, home: u32, away: u32) -> u32 {
    return select(goal, select(home, away, via == home), goal == via);
}

fn point(i: u32) -> vec2f {
    return bitcast<vec2f>(vec2u(data[i], data[i + 1u]));
}

fn perpendicular(v: vec2f) -> vec2f {
    return vec2f(-v.y, v.x);
}

// Project the reserved junction interval onto a cubic between offset lanes.
// The same output is consumed as a matrix and packed color, stride 68 bytes.
fn project(id: u32, origin: vec2f, lane: u32, previous: u32, p: i32, gap: i32) {
    let e = 8u + lane * 8u;
    let at = point(e + 3u);
    let u = point(e + 5u);
    let lateral = bitcast<f32>(data[5]);
    let c = at + perpendicular(u) * lateral;
    var pos = c + u * (f32(p) / UNITS);
    var dir = u;
    if p < gap {
        let v = point(8u + previous * 8u + 5u);
        let b = at + perpendicular(v) * lateral;
        let a = b - v * (f32(gap) / UNITS);
        let d = c + u * (f32(gap) / UNITS);
        let t = f32(p + gap) / f32(2 * gap);
        let s = 1.0 - t;
        pos = s*s*s*a + 3.0*s*s*t*b + 3.0*s*t*t*c + t*t*t*d;
        let tangent = 3.0*s*s*(b-a) + 6.0*s*t*(c-b) + 3.0*t*t*(d-c);
        if dot(tangent, tangent) >= 1e-18 {
            dir = normalize(tangent);
        }
    }
    pos += origin;
    let base = id * 17u;
    output[base] = bitcast<u32>(-dir.y);
    output[base + 1u] = 0u;
    output[base + 2u] = bitcast<u32>(dir.x);
    output[base + 3u] = 0u;
    output[base + 4u] = 0u;
    output[base + 5u] = 0x3f800000u;
    output[base + 6u] = 0u;
    output[base + 7u] = 0u;
    output[base + 8u] = bitcast<u32>(-dir.x);
    output[base + 9u] = 0u;
    output[base + 10u] = bitcast<u32>(-dir.y);
    output[base + 11u] = 0u;
    output[base + 12u] = bitcast<u32>(pos.x);
    output[base + 13u] = 0u;
    output[base + 14u] = bitcast<u32>(pos.y);
    output[base + 15u] = 0x3f800000u;
    output[base + 16u] = 0x00ffffffu | (config.y << 24u);
}

@compute @workgroup_size(128)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
    let region = group.x;
    let width = data[0];
    let regions = data[1];
    let nodes = data[2];
    let lanes = data[3];
    let gap = i32(data[4]);
    let open = 8u + lanes * 8u;
    let origins = open + nodes * nodes;
    let id = region * width + i;
    let seed = origins + regions * 2u + id * 3u;
    let base = id * 8u;
    let stats = region * 8u;
    let closed = select(NONE, controls[0], region == controls[1]);
    let present = i < width;
    let me = i + 1u;

    var lane = 0u;
    var previous = 0u;
    var goal = 0u;
    var p = 0i;
    var age = 0u;
    var trips = 0u;
    var d = 0i;
    var ahead = 0u;
    var behind = 0u;
    var home = 0u;
    var away = 0u;
    var cruise = 0i;
    if present {
        lane = state[base];
        previous = state[base + 1u];
        goal = state[base + 2u];
        p = bitcast<i32>(state[base + 3u]);
        age = state[base + 4u];
        trips = state[base + 5u];
        let links = state[base + 7u];
        ahead = links & 255u;
        behind = links >> 8u;
        home = data[seed];
        away = data[seed + 1u];
        cruise = i32(data[seed + 2u]);
    }
    let initialTrips = trips;
    var violations = 0u;
    var rerouted = 0u;
    if i == 0u {
        newClosure = closed != NONE && report[stats + 7u] != closed + 1u;
        departed[0] = 0u;
    }
    if i < 4u {
        atomicStore(&totals[i], 0u);
    }

    for (var tick = 0u; tick < config.x; tick++) {
        // Every invocation, including padding, reaches the same barriers.
        for (var l = i; l < lanes; l += WIDTH) {
            tails[l] = 0u;
            arriving[l] = 0u;
        }
        atomicStore(&busy[i], 0u);
        atomicStore(&oldest[i], 0u);
        atomicStore(&priority[i], 0u);
        position[me] = p;
        departed[me] = 0u;
        workgroupBarrier();

        let e = 8u + lane * 8u;
        let via = data[e + 1u];
        let lengthUnits = i32(data[e + 2u]);
        if present {
            if behind == 0u {
                tails[lane] = me;
            }
            if p < gap {
                atomicStore(&busy[data[e]], 1u);
            }
        }
        workgroupBarrier();

        // A follower reads just its immediate leader. Only queue heads that
        // can clear the downstream tail may contend for a junction.
        var into = NONE;
        let newGoal = destination(via, goal, home, away);
        let key = via * nodes + newGoal;
        if present {
            d = cruise;
            if ahead != 0u {
                d = min(d, max(0i, position[ahead] - p - gap));
            }
            if tick == 0u && newClosure {
                let old = controls[4u + nodes * nodes + key];
                let now = next_lane(key, open, closed);
                rerouted = u32(old != NONE && now != NONE && now != old);
            }
            if p + d > lengthUnits - gap && atomicLoad(&busy[via]) == 0u {
                let dest = next_lane(key, open, closed);
                if dest != NONE {
                    let last = tails[dest];
                    if last == 0u || position[last] >= gap * 2 {
                        into = dest;
                        atomicMax(&oldest[via], age);
                    }
                }
            }
        }
        workgroupBarrier();

        // Two reductions keep all 32 bits of age. Break ties by lower ID.
        if into != NONE && age == atomicLoad(&oldest[via]) {
            atomicMax(&priority[via], WIDTH - i);
        }
        workgroupBarrier();

        let granted = into != NONE && atomicLoad(&priority[via]) == WIDTH - i;
        if granted {
            departed[me] = 1u;
            arriving[into] = me;
        }
        workgroupBarrier();

        // Joining and leaving a lane may happen simultaneously. Ignore the
        // old tail if it also left, and connect a staying tail to its new rear.
        if present {
            if granted {
                let last = tails[into];
                ahead = select(last, 0u, departed[last] != 0u);
                behind = 0u;
                previous = lane;
                lane = into;
                p = p + d - lengthUnits;
                if goal == via {
                    goal = newGoal;
                    trips++;
                }
                violations += u32(lane / 2u == closed);
            } else {
                if departed[ahead] != 0u {
                    ahead = 0u;
                }
                if behind == 0u {
                    behind = arriving[lane];
                }
                d = min(d, max(0i, lengthUnits - gap - p));
                p += d;
            }
            age = select(0u, min(age, NONE - 1u) + 1u, d < cruise);
        }
        workgroupBarrier();
    }

    if present {
        if config.x != 0u {
            state[base] = lane;
            state[base + 1u] = previous;
            state[base + 2u] = goal;
            state[base + 3u] = bitcast<u32>(p);
            state[base + 4u] = age;
            state[base + 5u] = trips;
            state[base + 6u] = u32(d);
            state[base + 7u] = ahead | (behind << 8u);
            let via = data[8u + lane * 8u + 1u];
            let key = via * nodes + destination(via, goal, home, away);
            let stranded = next_lane(key, open, closed) == NONE;
            // Each field holds at most 128, so no carry between bytes.
            let counts = u32(d > 0i) | (u32(d < cruise) << 8u)
                | (u32(stranded) << 16u) | (u32(lane / 2u == closed) << 24u);
            atomicAdd(&totals[0], counts);
            if trips != initialTrips { atomicAdd(&totals[1], trips - initialTrips); }
            if rerouted != 0u { atomicAdd(&totals[2], rerouted); }
            if violations != 0u { atomicAdd(&totals[3], violations); }
        }
        // Remap only the projection. State, links and report slots never move.
        var slot = id;
        if controls[2] != 0u {
            let start = controls[controls[2] + region];
            slot = select(start + i, NONE, start == NONE);
        }
        if slot < config.z {
            project(slot, point(origins + 2u * region), lane, previous, p, gap);
        }
    }
    workgroupBarrier();
    if i == 0u && config.x != 0u {
        let counts = atomicLoad(&totals[0]);
        report[stats] = counts & 255u;
        report[stats + 1u] = (counts >> 8u) & 255u;
        report[stats + 2u] = (counts >> 16u) & 255u;
        report[stats + 3u] += atomicLoad(&totals[1]);
        report[stats + 4u] += atomicLoad(&totals[2]);
        report[stats + 5u] = counts >> 24u;
        report[stats + 6u] += atomicLoad(&totals[3]);
        report[stats + 7u] = closed + 1u;
    }
}
`;
