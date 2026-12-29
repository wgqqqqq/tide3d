//! Fixed-step production and transport primitives. Users own balances, policy,
//! links, labour and the meaning of a delivery. All time values are ticks.
use serde::{Deserialize, Serialize};

/// A single committed load. The payload can hold a destination, quote or route.
/// Only the owner of its slot may accept it. Empty moves are allowed.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Transfer<T> {
    pub terms: T,
    pub quantity: u64,
    pub departed: u64,
    pub duration: u64,
}

impl<T> Transfer<T> {
    /// Reserve the carrier and debit the source as one operation.
    pub fn dispatch(
        slot: &mut Option<Self>,
        stock: &mut u64,
        quantity: u64,
        departed: u64,
        duration: u64,
        terms: T,
    ) -> Result<(), &'static str> {
        if slot.is_some() || duration == 0 || departed.checked_add(duration).is_none() {
            return Err("Busy carrier or invalid journey");
        }
        *stock = stock.checked_sub(quantity).ok_or("Insufficient stock")?;
        *slot = Some(Self {
            terms,
            quantity,
            departed,
            duration,
        });
        Ok(())
    }

    pub fn in_flight(&self, tick: u64) -> bool {
        self.departed <= tick
            && self
                .departed
                .checked_add(self.duration)
                .is_some_and(|due| due > tick)
    }

    /// Take the completed transfer once. The caller settles its terms.
    pub fn receive(slot: &mut Option<Self>, tick: u64) -> Option<Self> {
        slot.take_if(|order| {
            order
                .departed
                .checked_add(order.duration)
                .is_some_and(|due| tick >= due)
        })
    }
}

/// One input and one output per cycle. Idle periods do not accumulate.
/// This policy does not imply a sale, staff role or destination.
#[derive(Debug, Clone, Copy)]
pub struct Recipe {
    pub input: u64,
    pub output: u64,
    pub period: u64,
}

impl Recipe {
    /// A blocked cycle changes neither the input quantity nor its deadline.
    pub fn produce(self, stock: &mut u64, due: &mut u64, tick: u64) -> Option<u64> {
        if tick < *due || self.period == 0 {
            return None;
        }
        let next = tick.checked_add(self.period)?;
        *stock = stock.checked_sub(self.input)?;
        *due = next;
        Some(self.output)
    }

    pub(crate) fn reorder_at(self, travel: u64) -> u64 {
        self.input.saturating_mul(travel.div_ceil(self.period))
    }
}

/// A new command replaces the interval, counting the current tick.
pub fn advance_closure(remaining: &mut u32, command: Option<u32>) {
    *remaining = command.unwrap_or_else(|| remaining.saturating_sub(1));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_dispatch_never_consumes_stock_and_a_late_delivery_only_settles_once() {
        let mut slot = None;
        let mut input = 4;
        for (quantity, duration) in [(5, 3), (2, 0), (1, u64::MAX)] {
            assert!(
                Transfer::dispatch(&mut slot, &mut input, quantity, 5, duration, "clinic").is_err()
            );
            assert_eq!(input, 4);
            assert!(slot.is_none());
        }
        Transfer::dispatch(&mut slot, &mut input, 3, 5, 2, "clinic").unwrap();
        assert!(Transfer::dispatch(&mut slot, &mut input, 1, 5, 1, "lab").is_err());
        assert_eq!(input, 1);
        assert!(Transfer::receive(&mut slot, 6).is_none());
        let arrived = Transfer::receive(&mut slot, 10).unwrap();
        assert_eq!((arrived.terms, arrived.quantity), ("clinic", 3));
        assert!(Transfer::receive(&mut slot, 10).is_none());
    }

    #[test]
    fn a_stalled_cycle_consumes_once_and_resumes_from_the_actual_completion_tick() {
        let cycle = Recipe {
            input: 2,
            output: 3,
            period: 5,
        };
        let (mut input, mut due) = (1, 5);
        assert_eq!(cycle.produce(&mut input, &mut due, 50), None);
        assert_eq!((input, due), (1, 5));
        input += 3;
        assert_eq!(cycle.produce(&mut input, &mut due, 50), Some(3));
        assert_eq!(cycle.produce(&mut input, &mut due, 50), None);
        assert_eq!((input, due), (2, 55));
    }
}
