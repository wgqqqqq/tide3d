
// Ordered, material-preserving meshlet selection. Each row owns a disjoint
// output range. Nothing here reorders triangles within an opaque primitive.
struct Cluster {
    lo: vec3f, first: u32,
    hi: vec3f, count: u32,
    row: u32, pad0: u32, pad1: u32, pad2: u32,
}
struct Span { begin: u32, end: u32, offset: u32, capacity: u32 }
@group(1) @binding(3) var<storage,read> clusters:array<Cluster>;
@group(1) @binding(4) var<storage,read_write> ranks:array<u32>;
@group(1) @binding(5) var<storage,read> spans:array<Span>;
@group(1) @binding(6) var<storage,read> original:array<u32>;
@group(1) @binding(7) var<storage,read_write> compacted:array<u32>;

fn cluster_box(c:Cluster)->Single {
    return Single(singles[c.row].model, c.lo*0.5+c.hi*0.5,c.count,c.hi*0.5-c.lo*0.5,0u);
}

@compute @workgroup_size(64)
fn test_clusters(@builtin(global_invocation_id) id:vec3u) {
    if (id.x >= arrayLength(&clusters)) {return;}
    let row = cluster_box(clusters[id.x]);
    let shown = detail(row.model,row.center,row.extent,false)==0u;
    ranks[id.x]=select(0u,row.indices,shown);
}

@compute @workgroup_size(64)
fn test_clusters_hiz(@builtin(global_invocation_id) id:vec3u) {
    if (id.x >= arrayLength(&clusters)) {return;}
    let row = cluster_box(clusters[id.x]);
    let shown = detail(row.model,row.center,row.extent,false)==0u && !hidden(row);
    ranks[id.x]=select(0u,row.indices,shown);
}

const REJECTED = 0xffffffffu;

// An exclusive scan per primitive. Lane order and chunk order both follow the
// original stream. This also clears stale draw counts after a camera cut.
@compute @workgroup_size(64)
fn rank_clusters(@builtin(workgroup_id) group:vec3u, @builtin(local_invocation_index) lane:u32) {
    let span = spans[group.x];
    var count=0u;
    for (var base=span.begin; base<span.end; base+=64u) {
        let i=base+lane;
        var n=0u;
        if (i<span.end) { n=ranks[i]; }
        let before=prefix(lane,vec2u(n,0u)).x;
        if (i<span.end) {
            ranks[i]=select(REJECTED,span.offset+count+before,n!=0u);
        }
        count+=offsets_by_lane[63].x;
        workgroupBarrier();
    }
    if (lane==0u) {
        commands[group.x]=Command(count,select(0u,1u,count>0u),0u,0,0u);
    }
}

@compute @workgroup_size(64)
fn pack_clusters(@builtin(workgroup_id) group:vec3u, @builtin(num_workgroups) grid:vec3u,
                 @builtin(local_invocation_index) lane:u32) {
    let i=group.y*grid.x+group.x;
    if (i>=arrayLength(&clusters) || ranks[i]==REJECTED) { return; }
    let c=clusters[i];
    let dst=ranks[i];
    for (var j=lane;j<c.count;j+=64u) {
        compacted[dst+j]=original[c.first+j];
    }
}
