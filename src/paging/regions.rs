//! One owner for a moving cell window. A cell coordinates the scene, ECS
//! and page lifetimes. Re-entering the same coordinates creates a new owner.
use super::{Cell, FloatingOrigin, PageFrame, PageKey, PagePool};
use crate::{
    App, Geometry, Instance, InstancesMut, NodeId, Vec3,
    assets::{AssetStream, StreamJob},
    wgpu::Queue,
    world::{Entity, Shape, World},
};
use std::collections::HashMap;

/// A generation-checked cell visit. A fresh visit has a different root.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Region {
    pub cell: Cell,
    /// The region owns this actor and its Cell component. Attach local
    /// resources here to release them automatically on exit.
    pub root: Entity,
}

/// Enter events follow the new view's priority order. Exit events contain
/// expired handles and follow the previous view's order.
#[derive(Default, Debug)]
pub struct RegionFrame {
    pub entered: Vec<Region>,
    pub exited: Vec<Region>,
    pub retained: usize,
    pub reused: usize,
    pub rebased: bool,
}

struct Layer {
    geometry: Geometry,
    count: usize,
    make: Box<dyn Fn(Cell, usize) -> Instance>,
}

#[derive(Default)]
struct Slot {
    node: Option<NodeId>,
    actors: Vec<Entity>,
}

struct Live {
    root: Entity,
    slot: Slot,
}

/// A sliding set of cells with optional local instances and binary pages.
/// Use one manager per scene. Call [Self::clear] before removing a manager
/// from a scene that will continue rendering.
///
/// ```
/// use tide3d::{prelude::*, paging::Regions};
/// let mut app = App::new();
/// let mut regions = Regions::new(16., 2, 1).unwrap()
///     .with_instances(Geometry::Box, 1, |_, _| {
///         Instance::new(0x76ba65).at(8., -0.5, 8.).scale(16., 1., 16.)
///     });
/// let changes = regions.update(&mut app, [0.; 3]).unwrap();
/// let home = changes.entered[0];
/// let actor = regions.spawn(home, Vec3::Y).unwrap();
/// regions.update(&mut app, [1024., 0., 0.]).unwrap();
/// assert!(regions.world().position(actor).is_none());
/// ```
pub struct Regions {
    view: FloatingOrigin,
    world: World,
    scene: Option<usize>,
    live: HashMap<Cell, Live>,
    order: Vec<Cell>,
    free: Vec<Slot>,
    layer: Option<Layer>,
    stream: AssetStream<Vec<u8>, PageKey>,
    page_bytes: usize,
    terrain: Option<crate::Terrain>,
    edited: bool,
}

impl Regions {
    pub fn new(size: f32, radius: u8, fine_radius: u8) -> Result<Self, &'static str> {
        let view = FloatingOrigin::new(size, radius, fine_radius)?;
        if f64::from(size) * f64::from(u32::MAX) > f64::from(f32::MAX) {
            return Err("cell scale cannot be rebased in f32");
        }
        Ok(Self {
            view,
            world: World::new([f32::MIN; 2], [f32::MAX; 2]),
            scene: None,
            live: HashMap::new(),
            order: Vec::new(),
            free: Vec::new(),
            layer: None,
            stream: AssetStream::new(0, Vec::len),
            page_bytes: 0,
            terrain: None,
            edited: false,
        })
    }

    /// Install a paged height field on the first update, rebase it with the
    /// other layers, and detach it on clear. Heights use absolute coordinates.
    pub fn with_terrain(
        mut self,
        color: u32,
        height: impl Fn(f64, f64) -> f32 + Send + Sync + 'static,
    ) -> Self {
        assert!(
            self.scene.is_none(),
            "configure terrain before the first update"
        );
        self.terrain = Some(
            crate::Terrain::in_view(self.view.clone(), std::sync::Arc::new(height)).color(color),
        );
        self
    }

    /// Configure one fixed-size instance group per cell before the first update.
    /// The callback returns cell-local transforms and only runs on entry.
    pub fn with_instances(
        mut self,
        geometry: Geometry,
        count: usize,
        make: impl Fn(Cell, usize) -> Instance + 'static,
    ) -> Self {
        assert!(
            self.scene.is_none(),
            "configure instances before the first update"
        );
        self.layer = Some(Layer {
            geometry,
            count,
            make: Box::new(make),
        });
        self
    }

    /// Reserve an equal byte ceiling for every coarse and fine key. This leaves
    /// no spare warm slots, so all evicted tickets immediately lose authority.
    pub fn with_pages(mut self, page_bytes: usize) -> Result<Self, &'static str> {
        if self.scene.is_some() || page_bytes == 0 || !page_bytes.is_multiple_of(4) {
            return Err("configure a positive aligned page size before the first update");
        }
        let budget = self
            .view
            .pages()
            .len()
            .checked_mul(page_bytes)
            .ok_or("page reservations overflow")?;
        self.page_bytes = page_bytes;
        self.stream = AssetStream::new(budget, Vec::len);
        Ok(self)
    }

    pub fn view(&self) -> &FloatingOrigin {
        &self.view
    }
    pub fn world(&self) -> &World {
        &self.world
    }
    /// Move managed actors or attach components. Entities created directly
    /// here are unmanaged. Use [Self::spawn] for automatic rebase and removal.
    pub fn world_mut(&mut self) -> &mut World {
        self.edited = true;
        &mut self.world
    }

    pub fn region(&self, cell: Cell) -> Option<Region> {
        let root = self.live.get(&cell)?.root;
        self.world.position(root)?;
        Some(Region { cell, root })
    }

    pub fn active(&self) -> impl Iterator<Item = Region> + '_ {
        self.order.iter().filter_map(|&cell| self.region(cell))
    }

    /// Register a movable actor at an offset from this cell's lower corner.
    /// Ownership remains with the original region until [Self::transfer].
    pub fn spawn(&mut self, owner: Region, offset: Vec3) -> Option<Entity> {
        let p = self.view.cell_origin(owner.cell) + offset;
        if self.region(owner.cell) != Some(owner) || !p.is_finite() {
            return None;
        }
        let actor = self.world.spawn(p, Shape::Actor);
        self.live.get_mut(&owner.cell)?.slot.actors.push(actor);
        Some(actor)
    }

    /// Hand an actor to another live visit without changing its entity,
    /// transform or components. Stale visits and unmanaged actors are rejected.
    pub fn transfer(&mut self, actor: Entity, from: Region, to: Region) -> bool {
        if self.region(from.cell) != Some(from)
            || self.region(to.cell) != Some(to)
            || self.world.position(actor).is_none()
        {
            return false;
        }
        let actors = &mut self.live.get_mut(&from.cell).unwrap().slot.actors;
        let Some(index) = actors.iter().position(|&e| e == actor) else {
            return false;
        };
        if from != to {
            actors.swap_remove(index);
            self.live.get_mut(&to.cell).unwrap().slot.actors.push(actor);
        }
        true
    }

    /// Never expose the raw node of a recycled slot to asynchronous producers.
    pub fn instances<'a>(&self, app: &'a mut App, owner: Region) -> Option<InstancesMut<'a>> {
        if self.scene != Some(app.scene.revision().0) || self.region(owner.cell) != Some(owner) {
            return None;
        }
        Some(app.instanced(self.live.get(&owner.cell)?.slot.node?))
    }

    fn retire(&mut self, cell: Cell) -> Region {
        let Live { root, mut slot } = self.live.remove(&cell).unwrap();
        self.world.despawn(root);
        for e in slot.actors.drain(..) {
            self.world.despawn(e);
        }
        self.free.push(slot);
        Region { cell, root }
    }

    /// Retire old owners first, then populate their slots in nearest-first order.
    /// Remaining actors move by the origin delta, preserving their local motion.
    pub fn update(&mut self, app: &mut App, eye: [f64; 3]) -> Result<RegionFrame, &'static str> {
        let scene = app.scene.revision().0;
        if self.scene.is_some_and(|id| id != scene) {
            return Err("regions belong to a different scene");
        }
        if let (Some(owned), Some(current)) = (&self.terrain, &app.terrain)
            && !std::sync::Arc::ptr_eq(&owned.height, &current.height)
        {
            return Err("app already owns another terrain");
        }
        let old_origin = self.view.absolute(Vec3::ZERO);
        let previous = self.view.center();
        let rebased = self.view.update(eye)?;
        if let Some(terrain) = &self.terrain {
            app.terrain
                .get_or_insert_with(|| terrain.clone())
                .follow(&self.view);
        }
        let mut frame = RegionFrame {
            rebased,
            retained: self.live.len(),
            ..Default::default()
        };
        if !rebased && !self.edited && !self.live.is_empty() {
            return Ok(frame);
        }
        self.scene = Some(scene);
        let center = self.view.center();
        let radius = self.view.radius as u32;
        if self.page_bytes != 0 && (self.live.is_empty() || center != previous) {
            self.stream
                .plan(self.view.pages().iter().map(|&p| (p, self.page_bytes)))?;
        }
        let shift = self.view.local(old_origin);
        for i in 0..self.order.len() {
            let cell = self.order[i];
            if cell.x.abs_diff(center.x) > radius
                || cell.z.abs_diff(center.z) > radius
                || self.region(cell).is_none()
            {
                frame.exited.push(self.retire(cell));
            }
        }
        frame.retained = self.live.len();
        self.order.clear();
        for &cell in self.view.cells() {
            self.order.push(cell);
            let origin = self.view.cell_origin(cell);
            let live = if let Some(live) = self.live.get_mut(&cell) {
                if self.edited || rebased {
                    live.slot.actors.retain(|&actor| {
                        let Some(p) = self.world.position(actor) else {
                            return false;
                        };
                        if rebased {
                            self.world.teleport(actor, p + shift);
                        }
                        true
                    });
                }
                if !rebased {
                    continue;
                }
                self.world.teleport(live.root, origin);
                live
            } else {
                let root = self.world.spawn(origin, Shape::Actor);
                self.world.insert(root, cell);
                let mut slot = if let Some(s) = self.free.pop() {
                    frame.reused += 1;
                    s
                } else {
                    Slot::default()
                };
                if let Some(layer) = &self.layer {
                    if let Some(id) = slot.node {
                        let mut group = app.instanced(id);
                        for i in 0..layer.count {
                            group.set_at(i, (layer.make)(cell, i));
                        }
                    } else {
                        slot.node =
                            Some(app.add_instances(layer.geometry, layer.count, |i| {
                                (layer.make)(cell, i)
                            }));
                    }
                }
                frame.entered.push(Region { cell, root });
                self.live.entry(cell).or_insert(Live { root, slot })
            };
            if let Some(node) = live.slot.node {
                app.object(node)
                    .set_position(origin.x, origin.y, origin.z)
                    .set_visible(true);
            }
        }
        self.edited = false;
        Ok(frame)
    }

    /// Drop managed actors, components and page reservations. Keep hidden
    /// instance slots for a restart. Upload once to clear each associated pool.
    pub fn clear(&mut self, app: &mut App) -> Result<(), &'static str> {
        if self.scene.is_some_and(|id| id != app.scene.revision().0) {
            return Err("regions belong to a different scene");
        }
        if let (Some(owned), Some(current)) = (&self.terrain, &app.terrain)
            && std::sync::Arc::ptr_eq(&owned.height, &current.height)
        {
            app.terrain = None;
        }
        while let Some(cell) = self.order.pop() {
            self.retire(cell);
        }
        for slot in &self.free {
            if let Some(node) = slot.node {
                app.object(node).set_visible(false);
            }
        }
        self.stream = AssetStream::new(self.page_bytes * self.view.pages().len(), Vec::len);
        Ok(())
    }

    pub fn stream(&self) -> &AssetStream<Vec<u8>, PageKey> {
        &self.stream
    }
    pub fn next_job(&mut self) -> Option<StreamJob<Vec<u8>, PageKey>> {
        self.stream.next_job()
    }
    /// Retry failed, cancelled or misaligned payloads. A successful complete
    /// page is immutable for the rest of its visit.
    pub fn retry(&mut self, key: PageKey) -> bool {
        let bad = self.stream.error(&key).is_some()
            || self
                .stream
                .get(&key)
                .is_some_and(|page| page.is_empty() || !page.len().is_multiple_of(4));
        bad && self.stream.reload(&key)
    }
    /// Call once per submitted frame, including after a clear or camera cut.
    pub fn upload(&self, pool: &mut PagePool, queue: &Queue) -> PageFrame {
        let demand = if self.live.is_empty() || self.page_bytes == 0 {
            &[][..]
        } else {
            self.view.pages()
        };
        pool.upload_regions(queue, demand, &self.stream)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn managed_terrain_and_transferred_actor_follow_the_live_owner() {
        let mut app = App::new();
        let mut r = Regions::new(8., 1, 0)
            .unwrap()
            .with_terrain(0x44aaff, |_, _| 0.);
        r.update(&mut app, [0.; 3]).unwrap();
        let a = r.region(Cell { x: -1, z: 0 }).unwrap();
        let b = r.region(Cell { x: 0, z: 0 }).unwrap();
        let actor = r.spawn(a, Vec3::X * 8.25).unwrap();
        assert!(r.transfer(actor, a, b));
        assert!(!r.transfer(actor, a, b));
        r.update(&mut app, [8., 0., 0.]).unwrap();
        assert_eq!(r.world().position(actor), Some(Vec3::new(-7.75, 0., 0.)));
        assert_eq!(
            app.terrain.as_ref().unwrap().view().center(),
            r.view().center()
        );
        assert!(!r.transfer(actor, b, a));
        r.clear(&mut app).unwrap();
        assert!(app.terrain.is_none() && r.world().position(actor).is_none());
        app.terrain = Some(crate::Terrain::new(12., |_, _| 0.).unwrap());
        assert!(r.update(&mut app, [0.; 3]).is_err());
        r.clear(&mut app).unwrap();
        assert_eq!(app.terrain.unwrap().view().cell_size(), 12.);
    }
    fn tiles() -> Regions {
        Regions::new(8., 1, 0)
            .unwrap()
            .with_instances(Geometry::Box, 2, |cell, i| {
                Instance::new((cell.x as u32 & 255) << 16).at(i as f32, 0., 0.)
            })
            .with_pages(16)
            .unwrap()
    }

    #[test]
    fn retained_cells_keep_motion_components_and_local_edits() {
        let mut r = tiles();
        let mut app = App::new();
        let home = r.update(&mut app, [0.; 3]).unwrap().entered[0];
        let actor = r.spawn(home, Vec3::new(1., 2., 3.)).unwrap();
        assert!(r.world_mut().teleport(actor, Vec3::new(3., 4., 5.)));
        r.instances(&mut app, home)
            .unwrap()
            .set_color_at(0, 0x123456);
        let next = r.update(&mut app, [8., 8., 0.]).unwrap();
        assert_eq!((next.entered.len(), next.reused, next.retained), (3, 3, 6));
        assert_eq!(r.region(home.cell), Some(home));
        assert_eq!(r.world().get::<Cell>(home.root), Some(&home.cell));
        assert_eq!(r.world().position(actor), Some(Vec3::new(-5., -4., 5.)));
        assert_eq!(
            r.instances(&mut app, home).unwrap().get(0).color,
            Instance::new(0x123456).color
        );
        let y = r.update(&mut app, [8., 0., 0.]).unwrap();
        assert!(y.rebased && y.entered.is_empty() && y.exited.is_empty());
        assert_eq!(r.world().position(actor), Some(Vec3::new(-5., 4., 5.)));
        assert_eq!(app.scene.instances().len(), 18);
        assert!(
            app.scene
                .instances()
                .iter()
                .any(|i| i.color == Instance::new(0x123456).color && i.matrix[12] == -8.)
        );
        let step = r.update(&mut app, [8.125, 0., 0.]).unwrap();
        assert!(!step.rebased && step.retained == 9);
    }

    #[test]
    fn revisits_and_recycled_slots_reject_old_handles_and_tickets() {
        let mut r = tiles();
        let mut app = App::new();
        let home = r.update(&mut app, [0.; 3]).unwrap().entered[0];
        let actor = r.spawn(home, Vec3::X).unwrap();
        let asset = Arc::new(7);
        r.world_mut().insert(home.root, asset.clone());
        r.world_mut().insert(actor, asset.clone());
        let job = r.next_job().unwrap();
        let key = *job.key();
        for x in [128., 0.] {
            let delta = r.update(&mut app, [x, 0., 0.]).unwrap();
            assert_eq!(delta.reused, 9);
            assert_eq!(delta.exited.len(), 9);
        }
        assert_ne!(r.region(home.cell), Some(home));
        assert!(r.world().position(actor).is_none());
        assert!(!r.world_mut().insert(home.root, 12));
        assert!(r.spawn(home, Vec3::ZERO).is_none());
        assert!(r.instances(&mut app, home).is_none());
        assert_eq!(Arc::strong_count(&asset), 1);
        assert!(!job.complete(Ok(vec![1; 16])));
        assert!(r.stream().get(&key).is_none());
        let new_job = r.next_job().unwrap();
        assert_eq!(new_job.key(), &key);
        assert!(new_job.complete(Ok(vec![2; 16])));
        let snapshot = r.stream().get(&key).unwrap();
        r.update(&mut app, [-512., 0., 0.]).unwrap();
        assert_eq!(r.stream().stats().retired_bytes, 16);
        drop(snapshot);
        assert_eq!(r.stream().stats().retired_bytes, 0);
    }

    #[test]
    fn invalid_view_and_foreign_scene_preserve_live_region_and_retries() {
        let mut app = App::new();
        let mut r = tiles();
        let home = r.update(&mut app, [0.; 3]).unwrap().entered[0];
        let job = r.next_job().unwrap();
        let key = *job.key();
        assert!(r.update(&mut app, [f64::NAN; 3]).is_err());
        assert!(r.update(&mut App::new(), [1.; 3]).is_err());
        assert!(r.clear(&mut App::new()).is_err());
        assert_eq!(r.region(home.cell), Some(home));
        assert!(job.complete(Ok(vec![0; 20])));
        assert!(r.stream().error(&key).is_some() && r.retry(key));
        let next = r.next_job().unwrap();
        assert_eq!(*next.key(), key);
        assert!(next.complete(Ok(vec![1; 3])));
        assert!(r.retry(key));
        assert!(r.next_job().unwrap().complete(Ok(vec![2; 4])));
        assert!(!r.retry(key));
        assert!(Regions::new(2., 1, 0).unwrap().with_pages(3).is_err());
    }

    #[test]
    fn manual_despawn_does_not_move_or_delete_the_new_occupant() {
        let mut r = tiles();
        let mut app = App::new();
        let owner = r.update(&mut app, [0.; 3]).unwrap().entered[0];
        let child = r.spawn(owner, Vec3::X).unwrap();
        assert!(r.world_mut().despawn(child));
        let external = r.world_mut().spawn(Vec3::Z, Shape::Actor);
        r.update(&mut app, [8., 0., 0.]).unwrap();
        assert_eq!(r.world().position(external), Some(Vec3::Z));
        r.clear(&mut app).unwrap();
        assert_eq!(r.world().position(external), Some(Vec3::Z));
    }

    #[test]
    fn slots_and_cpu_reservations_remain_bounded_across_restarts() {
        let mut app = App::new();
        let mut r = tiles();
        for i in 0..256 {
            let state = r.update(&mut app, [i as f64 * 8., 2., -1.]).unwrap();
            for owner in state.entered {
                r.spawn(owner, Vec3::ZERO).unwrap();
            }
            let s = r.stream().stats();
            assert_eq!((s.reserved_bytes, s.cache.entries), (160, 10));
            assert_eq!(r.world().query::<Cell>().len(), 9);
            assert_eq!(r.live.len() + r.free.len(), 9);
            assert_eq!(app.scene.instances().len(), 18);
            if i % 32 == 0 {
                let job = r.next_job().unwrap();
                r.clear(&mut app).unwrap();
                assert!(!job.is_current());
                assert!(app.scene.instances().is_empty());
                assert_eq!(r.stream().stats().reserved_bytes, 0);
                assert_eq!(r.active().count(), 0);
            }
        }
    }
}
