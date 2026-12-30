//! Persistent scene queries at gameplay query boundaries. No rendering,
//! physics writes or wall clock. A world may link its existing generational
//! entities to scene IDs, independent of renderer resources and physics slots.
//!
//! ```
//! use tide3d::{Mat4, Vec3, scene_state::{Edit, Node, SceneState}};
//! let mut scene = SceneState::default();
//! let parent = Node { id: 1, parent: None, visible: true, local: Mat4::IDENTITY };
//! let child = Node { id: 2, parent: Some(1), local: Mat4::from_translation(Vec3::Y), ..parent };
//! scene.sync(0, &[Edit::Upsert(child), Edit::Upsert(parent)]).unwrap();
//! scene.sync(24, &[Edit::Upsert(Node { local: Mat4::from_translation(Vec3::X), ..parent })]).unwrap();
//! assert_eq!(scene.get(2).unwrap().world.transform_point3(Vec3::ZERO), Vec3::X + Vec3::Y);
//! ```
use crate::Mat4;
use crate::world::{Entity, MAX_OBJECT_ID as MAX_ID, ObjectId, World};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Node {
    pub id: u32,
    pub parent: Option<u32>,
    pub visible: bool,
    pub local: Mat4,
}

#[derive(Debug, Clone, Copy)]
pub enum Edit {
    Upsert(Node),
    Remove(u32),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WorldNode {
    pub node: Node,
    pub world: Mat4,
    pub world_visible: bool,
}

#[derive(Debug)]
pub struct Error {
    pub code: &'static str,
    pub tick: u32,
    pub id: Option<u32>,
    pub help: &'static str,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} tick={}", self.code, self.tick)?;
        if let Some(id) = self.id {
            write!(f, " id={id}")?;
        }
        write!(f, " {}", self.help)
    }
}
impl std::error::Error for Error {}

#[derive(Default)]
pub struct SceneState {
    tick: u32,
    nodes: BTreeMap<u32, WorldNode>,
    children: BTreeMap<u32, BTreeSet<u32>>,
}

impl SceneState {
    pub fn tick(&self) -> u32 {
        self.tick
    }

    pub fn get(&self, id: u32) -> Option<&WorldNode> {
        self.nodes.get(&id)
    }

    /// Resolve an existing world binding in its corresponding scene. Removing
    /// the node only detaches presentation. A despawn retires the binding.
    pub fn get_entity(&self, world: &World, entity: Entity) -> Option<&WorldNode> {
        let ObjectId::Runtime(id) = world.object_id(entity)? else {
            return None;
        };
        self.get(id)
    }

    /// Includes invisible nodes. Stable order is ascending scene ID.
    pub fn nodes(&self) -> impl ExactSizeIterator<Item = &WorldNode> {
        self.nodes.values()
    }

    /// Publish a coherent forest at the given tick. Queries can skip ticks or
    /// repeat the same tick. Validate the final graph, allowing a child to be
    /// listed before its parent or moved away from a parent being removed.
    pub fn sync(&mut self, tick: u32, edits: &[Edit]) -> Result<(), Error> {
        let fail = |code, id, help| Error {
            code,
            tick,
            id,
            help,
        };
        if tick < self.tick || tick > MAX_ID {
            return Err(fail(
                "TIDE_SCENE_TICK",
                None,
                "use a nondecreasing 24-bit tick",
            ));
        }
        let mut dirty = BTreeMap::new();
        for &edit in edits {
            let (id, value) = match edit {
                Edit::Upsert(n) => (n.id, Some(n)),
                Edit::Remove(id) => (id, None),
            };
            let valid = |id| (1..=MAX_ID).contains(&id);
            if !valid(id) || value.and_then(|n| n.parent).is_some_and(|p| !valid(p)) {
                return Err(fail(
                    "TIDE_SCENE_ID",
                    Some(id),
                    "use positive 24-bit node IDs",
                ));
            }
            if value.is_some_and(|n| !n.local.is_finite()) {
                return Err(fail(
                    "TIDE_SCENE_MATRIX",
                    Some(id),
                    "use a finite local matrix",
                ));
            }
            dirty.insert(id, value);
        }
        // Include unchanged descendants of modified parents. A node that
        // changes parent is itself an explicit edit, so old edges suffice.
        let mut pending: Vec<_> = dirty.keys().copied().collect();
        while let Some(id) = pending.pop() {
            if let Some(children) = self.children.get(&id) {
                for &child in children {
                    dirty.entry(child).or_insert_with(|| {
                        pending.push(child);
                        Some(self.nodes[&child].node)
                    });
                }
            }
        }

        // Follow parent chains iteratively. An untouched ancestor can reuse
        // its cached matrix. Nothing mutates persistent state until all paths
        // resolve, including descendant checks for overflow and missing links.
        let mut resolved = BTreeMap::<u32, WorldNode>::new();
        let mut visited = BTreeSet::new();
        let mut chain = Vec::new();
        for &start in dirty.values().flatten() {
            let mut node = start;
            let (mut world, mut visible) = loop {
                if let Some(cached) = resolved.get(&node.id) {
                    break (cached.world, cached.world_visible);
                }
                if !visited.insert(node.id) {
                    return Err(fail(
                        "TIDE_SCENE_CYCLE",
                        Some(node.id),
                        "break the parent cycle",
                    ));
                }
                chain.push(node);
                let Some(parent) = node.parent else {
                    break (Mat4::IDENTITY, true);
                };
                match dirty.get(&parent) {
                    Some(Some(next)) => node = *next,
                    None if self.nodes.contains_key(&parent) => {
                        let cached = &self.nodes[&parent];
                        break (cached.world, cached.world_visible);
                    }
                    _ => {
                        return Err(fail(
                            "TIDE_SCENE_PARENT",
                            Some(node.id),
                            "add the missing parent or reparent the child",
                        ));
                    }
                }
            };
            while let Some(node) = chain.pop() {
                world *= node.local;
                if !world.is_finite() {
                    return Err(fail(
                        "TIDE_SCENE_MATRIX",
                        Some(node.id),
                        "reduce world transform magnitude",
                    ));
                }
                visible &= node.visible;
                resolved.insert(
                    node.id,
                    WorldNode {
                        node,
                        world,
                        world_visible: visible,
                    },
                );
            }
        }

        for (id, value) in dirty {
            let old_parent = self.nodes.get(&id).and_then(|old| old.node.parent);
            let new_parent = value.and_then(|n| n.parent);
            if old_parent != new_parent {
                if let Some(old) = old_parent {
                    let children = self.children.get_mut(&old).unwrap();
                    children.remove(&id);
                    if children.is_empty() {
                        self.children.remove(&old);
                    }
                }
                if let Some(new) = new_parent {
                    self.children.entry(new).or_default().insert(id);
                }
            }
            if value.is_none() {
                self.nodes.remove(&id);
            }
        }
        self.nodes.extend(resolved);
        self.tick = tick;
        Ok(())
    }

    /// The v1 adapter shared by QuickJS and Wasm. See docs/scene-state.md.
    pub fn sync_batch(&mut self, input: &[f32]) -> Result<(), Error> {
        let number =
            |n: f32| (n.fract() == 0. && (0.0..=MAX_ID as f32).contains(&n)).then_some(n as u32);
        let tick = input.get(1).copied().and_then(number);
        let fail = |code, id, help| Error {
            code,
            tick: tick.unwrap_or(self.tick),
            id,
            help,
        };
        let [1., _, rows @ ..] = input else {
            return Err(fail("TIDE_SCENE_BATCH", None, "supply version 1 and tick"));
        };
        let tick = tick.ok_or_else(|| fail("TIDE_SCENE_TICK", None, "use an integer tick"))?;
        let (rows, tail) = rows.as_chunks::<20>();
        if !tail.is_empty() {
            return Err(fail("TIDE_SCENE_BATCH", None, "use 20 floats per edit"));
        }
        let mut edits = Vec::with_capacity(rows.len());
        for row in rows {
            let id =
                number(row[1]).ok_or_else(|| fail("TIDE_SCENE_ID", None, "use integer IDs"))?;
            let edit = match row[0] {
                1. if matches!(row[3], 0. | 1.) => {
                    let parent = number(row[2])
                        .ok_or_else(|| fail("TIDE_SCENE_ID", Some(id), "use integer parent IDs"))?;
                    Edit::Upsert(Node {
                        id,
                        parent: (parent != 0).then_some(parent),
                        visible: row[3] == 1.,
                        local: Mat4::from_cols_slice(&row[4..]),
                    })
                }
                2. if row[2..].iter().all(|&n| n == 0.) => Edit::Remove(id),
                _ => {
                    return Err(fail(
                        "TIDE_SCENE_BATCH",
                        Some(id),
                        "use upsert with a visibility bit or zero-padded remove",
                    ));
                }
            };
            edits.push(edit);
        }
        self.sync(tick, &edits)
    }

    /// Full v1 world snapshot. No scene mutation or simulation advance.
    pub fn snapshot(&self) -> Vec<f32> {
        let mut out = Vec::with_capacity(3 + 19 * self.nodes.len());
        out.extend([1., self.tick as f32, self.nodes.len() as f32]);
        for item in self.nodes() {
            out.extend([
                item.node.id as f32,
                item.node.parent.unwrap_or(0) as f32,
                u8::from(item.world_visible) as f32,
            ]);
            out.extend(item.world.to_cols_array());
        }
        out
    }
}
