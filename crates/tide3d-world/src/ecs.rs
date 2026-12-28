//! Type-indexed sparse sets on the world's existing generational entity slots.
use crate::{Entity, Jobs, Shape, Vec3, World};
use std::{
    any::{Any, TypeId},
    collections::HashMap,
};

/// Any owned, thread-safe value can be a component. Use different Rust types
/// for distinct roles such as Velocity and Steering.
pub trait Component: Any + Send + Sync {}
impl<T: Any + Send + Sync> Component for T {}

trait Erased: Any + Send + Sync {
    fn erase(&mut self, entity: Entity);
}

#[derive(Default)]
pub(super) struct Components(HashMap<TypeId, Box<dyn Erased>>);

impl Components {
    pub(super) fn despawn(&mut self, entity: Entity) {
        for column in self.0.values_mut() {
            column.erase(entity);
        }
    }
    fn column<T: Component>(&self) -> Option<&Column<T>> {
        let c = self.0.get(&TypeId::of::<T>())?;
        (c.as_ref() as &dyn Any).downcast_ref()
    }
    fn column_mut<T: Component>(&mut self) -> Option<&mut Column<T>> {
        let c = self.0.get_mut(&TypeId::of::<T>())?;
        (c.as_mut() as &mut dyn Any).downcast_mut()
    }
}

struct Column<T> {
    // Slot index -> packed row. A missing slot has no entry or usize::MAX.
    sparse: Vec<usize>,
    entities: Vec<Entity>,
    values: Vec<T>,
}

impl<T: Component> Erased for Column<T> {
    fn erase(&mut self, e: Entity) {
        self.remove(e);
    }
}

impl<T> Column<T> {
    fn row(&self, e: Entity) -> Option<usize> {
        let i = *self.sparse.get(e.index)?;
        (self.entities.get(i) == Some(&e)).then_some(i)
    }
    fn insert(&mut self, e: Entity, value: T) {
        if let Some(i) = self.row(e) {
            self.values[i] = value;
            return;
        }
        if self.sparse.len() <= e.index {
            self.sparse.resize(e.index + 1, usize::MAX);
        }
        self.sparse[e.index] = self.entities.len();
        self.entities.push(e);
        self.values.push(value);
    }
    fn remove(&mut self, e: Entity) -> Option<T> {
        let i = self.row(e)?;
        self.sparse[e.index] = usize::MAX;
        self.entities.swap_remove(i);
        if let Some(moved) = self.entities.get(i) {
            self.sparse[moved.index] = i;
        }
        Some(self.values.swap_remove(i))
    }
    fn get(&self, e: Entity) -> Option<&T> {
        self.values.get(self.row(e)?)
    }
}

impl World {
    /// Attach or replace a value. Stale or foreign handles return false.
    /// Despawning removes every attached value before the slot can be reused.
    pub fn insert<T: Component>(&mut self, e: Entity, value: T) -> bool {
        if self.body(e).is_none() {
            return false;
        }
        let col = self
            .components
            .0
            .entry(TypeId::of::<T>())
            .or_insert_with(|| {
                Box::new(Column::<T> {
                    sparse: Vec::new(),
                    entities: Vec::new(),
                    values: Vec::new(),
                })
            });
        (col.as_mut() as &mut dyn Any)
            .downcast_mut::<Column<T>>()
            .unwrap()
            .insert(e, value);
        true
    }

    pub fn get<T: Component>(&self, e: Entity) -> Option<&T> {
        self.components.column::<T>()?.get(e)
    }

    pub fn get_mut<T: Component>(&mut self, e: Entity) -> Option<&mut T> {
        let col = self.components.column_mut::<T>()?;
        let row = col.row(e)?;
        col.values.get_mut(row)
    }

    pub fn remove<T: Component>(&mut self, e: Entity) -> Option<T> {
        self.components.column_mut::<T>()?.remove(e)
    }

    /// Iterate packed storage. Removal swaps the last row into the gap.
    /// Retain Entity handles, never row indices.
    pub fn query<T: Component>(&self) -> impl ExactSizeIterator<Item = (Entity, &T)> {
        let (keys, values) = self
            .components
            .column::<T>()
            .map(|c| (c.entities.as_slice(), c.values.as_slice()))
            .unwrap_or_default();
        keys.iter().copied().zip(values)
    }

    pub fn query_mut<T: Component>(&mut self) -> impl ExactSizeIterator<Item = (Entity, &mut T)> {
        let (keys, values) = self
            .components
            .column_mut::<T>()
            .map(|c| (c.entities.as_slice(), c.values.as_mut_slice()))
            .unwrap_or_default();
        keys.iter().copied().zip(values)
    }

    /// Join in the first column's packed order. Components may be inserted
    /// in unrelated orders and may cover different subsets of the world.
    pub fn query2<A: Component, B: Component>(&self) -> impl Iterator<Item = (Entity, &A, &B)> {
        let b = self.components.column::<B>();
        self.query::<A>()
            .filter_map(move |(e, a)| Some((e, a, b?.get(e)?)))
    }

    pub fn for_each_mut<T: Component>(
        &mut self,
        jobs: Jobs,
        visit: impl Fn(Entity, &mut T) + Sync,
    ) {
        if let Some(col) = self.components.column_mut::<T>() {
            jobs.for_each(&mut col.values, |i, v| visit(col.entities[i], v));
        }
    }

    /// Update the first column from a second read-only column, skipping
    /// missing pairs. The two component types must be distinct.
    pub fn for_each_pair<A: Component, B: Component>(
        &mut self,
        jobs: Jobs,
        visit: impl Fn(Entity, &mut A, &B) + Sync,
    ) {
        let a = TypeId::of::<A>();
        let b = TypeId::of::<B>();
        assert_ne!(a, b, "use for_each_mut for a single component type");
        let [Some(left), Some(right)] = self.components.0.get_disjoint_mut([&a, &b]) else {
            return;
        };
        let left = (left.as_mut() as &mut dyn Any)
            .downcast_mut::<Column<A>>()
            .unwrap();
        let right = (right.as_ref() as &dyn Any)
            .downcast_ref::<Column<B>>()
            .unwrap();
        jobs.for_each(&mut left.values, |i, value| {
            let e = left.entities[i];
            if let Some(other) = right.get(e) {
                visit(e, value, other);
            }
        });
    }

    /// Reposition all actors carrying T, using independent per-slot updates.
    /// Like teleport, this clamps XZ, ignores nonfinite targets and bypasses
    /// contact tests. Use step or move_by for swept obstacle and trigger logic.
    /// A previously built nearby index is rebuilt on the next selective query.
    pub fn update_actors<T: Component>(
        &mut self,
        jobs: Jobs,
        target: impl Fn(Entity, Vec3, &T) -> Vec3 + Sync,
    ) {
        let Some(col) = self.components.column::<T>() else {
            return;
        };
        if col.values.is_empty() {
            return;
        }
        // Discard before mutation so even a panicking callback cannot leave
        // the neighbor grid pointing to old positions.
        self.grid = None;
        let (owner, min, max) = (self.id, self.min, self.max);
        jobs.for_each(&mut self.slots, |index, slot| {
            let Some(body) = slot.body.as_mut() else {
                return;
            };
            if body.shape != Shape::Actor {
                return;
            }
            let e = Entity {
                owner,
                index,
                generation: slot.generation,
            };
            let Some(value) = col.get(e) else { return };
            let p = target(e, body.position, value);
            if p.is_finite() {
                body.position =
                    Vec3::new(p.x.clamp(min[0], max[0]), p.y, p.z.clamp(min[1], max[1]));
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    fn world() -> World {
        World::new([-100.; 2], [100.; 2])
    }

    #[test]
    fn despawning_clears_all_columns_and_recycled_slots_stay_scoped() {
        let mut w = world();
        let old = w.spawn(Vec3::ZERO, Shape::Actor);
        let last = w.spawn(Vec3::X, Shape::Actor);
        let foreign = world().spawn(Vec3::ZERO, Shape::Actor);
        let data = Arc::new(42);
        assert!(w.insert(old, data.clone()));
        assert!(w.insert(old, 3_u32));
        assert!(w.insert(old, 4_u32));
        assert!(w.insert(last, 5_u32));
        assert_eq!(w.query::<u32>().len(), 2);
        assert_eq!(w.get::<u32>(old), Some(&4));
        assert_eq!(w.get::<u32>(foreign), None);
        assert!(!w.insert(foreign, 0_u32));
        assert!(w.despawn(old));
        assert_eq!(Arc::strong_count(&data), 1);
        let next = w.spawn(Vec3::X, Shape::Actor);
        assert_eq!(old.index, next.index);
        assert!(w.get::<u32>(next).is_none());
        assert!(w.insert(next, 7_u32));
        for invalid in [old, foreign] {
            assert!(w.get_mut::<u32>(invalid).is_none());
            assert!(!w.insert(invalid, 18_u32));
            assert_eq!(w.remove::<u32>(invalid), None);
        }
        assert_eq!(w.get::<u32>(next), Some(&7));
        // Removing the old row moved the last packed entity to its place.
        assert_eq!(w.remove::<u32>(last), Some(5));
        assert_eq!(w.query::<u32>().collect::<Vec<_>>(), [(next, &7)]);
    }

    #[test]
    fn joins_skip_missing_rows_and_follow_keys_across_column_orders() {
        let mut w = world();
        let ids = (0..7)
            .map(|_| w.spawn(Vec3::ZERO, Shape::Actor))
            .collect::<Vec<_>>();
        assert_eq!(w.query_mut::<u64>().len(), 0);
        for (i, &e) in ids.iter().enumerate() {
            w.insert(e, i as u64);
        }
        for i in [6, 1, 4] {
            w.insert(ids[i], (i * 2) as u16);
        }
        w.remove::<u64>(ids[1]);
        w.for_each_pair::<u64, u16>(Jobs::auto().with_grain(1), |_, a, b| *a += u64::from(*b));
        let pairs = w
            .query2::<u64, u16>()
            .map(|(e, a, b)| (e, *a, *b))
            .collect::<Vec<_>>();
        assert_eq!(pairs, [(ids[6], 18, 12), (ids[4], 12, 8)]);
        assert_eq!(w.get::<u64>(ids[5]), Some(&5));
        for (_, a) in w.query_mut::<u64>() {
            *a *= 10;
        }
        *w.get_mut::<u64>(ids[3]).unwrap() += 1;
        assert_eq!(w.get::<u64>(ids[3]), Some(&31));
        assert_eq!(w.query2::<u64, bool>().count(), 0);
    }

    #[test]
    fn actor_updates_respect_bounds_shape_and_nearby_queries() {
        let mut w = world();
        let actor = w.spawn(Vec3::ZERO, Shape::Actor);
        let trigger = w.spawn(Vec3::X, Shape::Trigger { radius: 1. });
        for _ in 0..130 {
            w.spawn(Vec3::splat(50.), Shape::Actor);
        }
        assert_eq!(w.nearby(Vec3::ZERO, 0.1), [actor]);
        assert!(w.grid.is_some());
        for e in [actor, trigger] {
            w.insert(e, Vec3::new(150., 12., -150.));
        }
        let jobs = Jobs::new(3).with_grain(1);
        w.update_actors::<Vec3>(jobs, |_, p, v| p + *v);
        assert_eq!(w.position(trigger), Some(Vec3::X));
        let end = Vec3::new(100., 12., -100.);
        assert!(w.nearby(Vec3::ZERO, 0.1).is_empty());
        assert_eq!(w.nearby(end, 0.1), [actor]);
        w.update_actors::<Vec3>(jobs, |_, _, _| Vec3::NAN);
        assert_eq!(w.position(actor), Some(end));
    }
}
