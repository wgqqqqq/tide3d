//! A single commodity, many independent merchants and a shared merchant fleet.
//! All quantities, prices and clocks are integers. No renderer or JS dependency.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Island {
    pub id: String,
    pub stock: u64,
    pub target: u64,
    pub produce: u64,
    pub consume: u64,
    pub period: u64,
    pub cash: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub islands: Vec<Island>,
    pub ships: usize,
    pub capacity: u64,
    pub travel: u64,
    pub freight: u64,
    pub credits: u64,
}

impl std::str::FromStr for Plan {
    type Err = String;
    fn from_str(text: &str) -> Result<Self, String> {
        serde_json::from_str(text).map_err(|e| format!("Invalid trade plan: {e}"))
    }
}

impl Plan {
    fn validate(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        let max = 1_000_000;
        if !(2..=64).contains(&self.islands.len())
            || !(1..=64).contains(&self.ships)
            || !(1..=max).contains(&self.travel)
            || !(1..=max).contains(&self.capacity)
            || self.credits > max
            || self.freight > max
            || self.islands.iter().any(|i| {
                i.id.trim().is_empty()
                    || i.id.trim() != i.id
                    || i.id.len() > 256
                    || !ids.insert(&i.id)
                    || !(1..=max).contains(&i.target)
                    || !(1..=max).contains(&i.period)
                    || [i.stock, i.produce, i.consume, i.cash]
                        .into_iter()
                        .any(|v| v > max)
            })
        {
            return Err("Invalid trade plan or duplicate island".into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Buy,
    Sell,
    Hold,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Merchant {
    pub stock: u64,
    pub incoming: u64,
    pub reserved: u64,
    pub delivered: u64,
    pub sold: u64,
    pub orders: u64,
    pub produced: u64,
    pub consumed: u64,
    pub shortage: u64,
    pub cash: u64,
}
impl Merchant {
    /// A committed inbound order already satisfies demand. Sell only from
    /// stock in hand. Buying never draws down funds pledged to another ship.
    pub fn quote(&self, target: u64) -> (Decision, u64, u64) {
        if self.stock > target {
            return (
                Decision::Sell,
                1 + 4 * target / self.stock,
                self.stock - target,
            );
        }
        let need = target.saturating_sub(self.stock + self.incoming);
        let bid = 6 + (need * 6).div_ceil(target);
        let volume = need.min((self.cash - self.reserved) / bid);
        if volume > 0 {
            (Decision::Buy, bid, volume)
        } else {
            (Decision::Hold, 6, 0)
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ship {
    pub from: usize,
    pub to: usize,
    pub quantity: u64,
    pub price: u64,
    pub elapsed: u64,
    pub trips: u64,
    pub earned: u64,
    pub spent: u64,
}
impl Ship {
    pub fn active(&self) -> bool {
        self.from != self.to
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ledger {
    pub plan: Plan,
    pub islands: Vec<Merchant>,
    pub ships: Vec<Ship>,
    pub tick: u64,
    pub credits: u64,
    pub earned: u64,
    pub spent: u64,
    pub delivered: u64,
    pub priority: Option<usize>,
    pub remaining: u32,
    pub decisions: u64,
}

impl Ledger {
    fn consistent(&self) -> bool {
        let n = self.islands.len();
        let limit = 1u64 << 53;
        if n != self.plan.islands.len()
            || self.ships.len() != self.plan.ships
            || self.priority.is_some_and(|index| index >= n)
            || [
                self.credits,
                self.tick,
                self.earned,
                self.spent,
                self.delivered,
                self.decisions,
            ]
            .into_iter()
            .any(|v| v >= limit)
            || self.credits + self.spent != self.plan.credits + self.earned
        {
            return false;
        }
        let mut incoming = vec![0; n];
        let mut reserved = vec![0; n];
        let (mut earned, mut spent, mut orders, mut trips, mut sold, mut delivered, mut loaded) =
            (0, 0, 0, 0, 0, 0, 0);
        for s in &self.ships {
            if s.from >= n
                || s.to >= n
                || s.quantity > self.plan.capacity
                || s.elapsed >= self.plan.travel
                || (!s.active() && (s.elapsed != 0 || s.quantity != 0))
                || (s.quantity == 0 && s.price != 0)
                || (s.quantity > 0 && !(7..=12).contains(&s.price))
                || s.trips > self.tick
                || s.spent >= limit
                || s.earned >= limit
            {
                return false;
            }
            incoming[s.to] += s.quantity;
            reserved[s.to] += s.quantity * s.price;
            loaded += u64::from(s.quantity > 0);
            trips += s.trips;
            earned += s.earned;
            spent += s.spent;
        }
        let (mut total, mut initial) = (self.credits, self.plan.credits);
        let mut decisions = 0;
        for (i, (m, p)) in self.islands.iter().zip(&self.plan.islands).enumerate() {
            if [
                m.stock,
                m.cash,
                m.produced,
                m.consumed,
                m.shortage,
                m.delivered,
                m.sold,
                m.orders,
            ]
            .into_iter()
            .any(|v| v >= limit)
                || m.incoming != incoming[i]
                || m.reserved != reserved[i]
                || m.reserved > m.cash
                || m.stock + m.sold + m.consumed != p.stock + m.produced + m.delivered
                || u128::from(m.consumed + m.shortage)
                    != u128::from(self.tick / p.period) * u128::from(p.consume)
                || u128::from(m.produced) > u128::from(self.tick / p.period) * u128::from(p.produce)
            {
                return false;
            }
            decisions += self.tick / p.period;
            total += m.cash;
            initial += p.cash;
            orders += m.orders;
            delivered += m.delivered;
            sold += m.sold;
        }
        decisions == self.decisions
            && earned == self.earned
            && spent == self.spent
            && delivered == self.delivered
            && sold == delivered + incoming.iter().sum::<u64>()
            && orders == trips + loaded
            && u128::from(total) + u128::from(self.plan.freight) * u128::from(orders)
                == u128::from(initial)
    }

    // Quotes refresh after every booking, so a later ship cannot buy the
    // same stock or fill the same demand. Ties use declaration order.
    fn dispatch(&mut self, index: usize) {
        let ship = &mut self.ships[index];
        if ship.active() {
            return;
        }
        let src = ship.from;
        let (role, ask, surplus) = self.islands[src].quote(self.plan.islands[src].target);
        let mut best = None;
        let mut source = None;
        for (j, m) in self.islands.iter().enumerate() {
            if j == src {
                continue;
            }
            let (side, price, volume) = m.quote(self.plan.islands[j].target);
            if side == Decision::Sell && source.is_none_or(|(cost, _)| price < cost) {
                source = Some((price, j));
            }
            if side != Decision::Buy || role != Decision::Sell {
                continue;
            }
            let qty = volume
                .min(surplus)
                .min(self.plan.capacity)
                .min(self.credits.saturating_sub(self.plan.freight) / ask);
            let gross = qty * (price - ask);
            if gross <= self.plan.freight {
                continue;
            }
            let score = (self.priority == Some(j), gross);
            if best.is_none_or(|(old, _, _, _)| score > old) {
                best = Some((score, j, qty, price));
            }
        }
        if let Some((_, dst, qty, price)) = best {
            let charge = ask * qty + self.plan.freight;
            let seller = &mut self.islands[src];
            seller.stock -= qty;
            seller.sold += qty;
            seller.cash += ask * qty;
            let buyer = &mut self.islands[dst];
            buyer.orders += 1;
            buyer.incoming += qty;
            buyer.reserved += qty * price;
            self.credits -= charge;
            self.spent += charge;
            ship.spent += charge;
            ship.to = dst;
            ship.quantity = qty;
            ship.price = price;
        } else if role != Decision::Sell
            && let Some((_, dst)) = source
        {
            // Empty repositioning is included in the round-trip freight.
            ship.to = dst;
        }
    }
}

/// The host keeps a single instance alive across streamed region changes.
pub struct Trade(Ledger);
impl Trade {
    pub fn new(plan: Plan) -> Result<Self, String> {
        plan.validate()?;
        let islands = plan
            .islands
            .iter()
            .map(|p| Merchant {
                stock: p.stock,
                cash: p.cash,
                ..Default::default()
            })
            .collect();
        Ok(Self(Ledger {
            islands,
            ships: vec![Ship::default(); plan.ships],
            credits: plan.credits,
            plan,
            tick: 0,
            earned: 0,
            spent: 0,
            delivered: 0,
            priority: None,
            remaining: 0,
            decisions: 0,
        }))
    }
    pub fn ledger(&self) -> &Ledger {
        &self.0
    }
    pub fn snapshot(&self) -> String {
        serde_json::to_string(&(1u8, &self.0)).expect("Integer trade state")
    }
    pub fn restore(plan: Plan, text: &str) -> Result<Self, String> {
        plan.validate()?;
        let (version, state): (u8, Ledger) =
            serde_json::from_str(text).map_err(|e| format!("Invalid trade checkpoint: {e}"))?;
        if version != 1 || state.plan != plan || !state.consistent() {
            return Err("Inconsistent trade checkpoint or plan".into());
        }
        Ok(Self(state))
    }
    pub fn prioritize(&mut self, id: Option<&str>) -> Result<(), String> {
        self.0.priority = id
            .map(|name| {
                self.0
                    .plan
                    .islands
                    .iter()
                    .position(|p| p.id == name)
                    .ok_or("Unknown island")
            })
            .transpose()?;
        Ok(())
    }
    pub fn step(&mut self, closure: Option<u32>) {
        let s = &mut self.0;
        s.tick += 1;
        s.remaining = closure.unwrap_or_else(|| s.remaining.saturating_sub(1));
        for ship in &mut s.ships {
            if !ship.active() {
                continue;
            }
            ship.elapsed += 1;
            if ship.elapsed < s.plan.travel {
                continue;
            }
            let qty = ship.quantity;
            if qty > 0 {
                let m = &mut s.islands[ship.to];
                let cost = qty * ship.price;
                m.incoming -= qty;
                m.reserved -= cost;
                m.cash -= cost;
                m.stock += qty;
                m.delivered += qty;
                s.credits += cost;
                s.earned += cost;
                s.delivered += qty;
                ship.trips += 1;
                ship.earned += cost;
            }
            ship.from = ship.to;
            ship.quantity = 0;
            ship.price = 0;
            ship.elapsed = 0;
        }
        for (m, p) in s.islands.iter_mut().zip(&s.plan.islands) {
            if !s.tick.is_multiple_of(p.period) {
                continue;
            }
            s.decisions += 1;
            let used = p.consume.min(m.stock);
            m.consumed += used;
            m.shortage += p.consume - used;
            m.stock -= used;
            // The merchant suspends production if it already has a full
            // reserve and enough stock to sell two more target quantities.
            if m.stock + m.incoming < p.target * 3 {
                m.stock += p.produce;
                m.produced += p.produce;
            }
        }
        if s.remaining == 0 {
            for i in 0..s.ships.len() {
                s.dispatch(i);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> Plan {
        let island = |id: &str, stock: u64, produce: u64, consume: u64| Island {
            id: id.into(),
            stock,
            target: 8,
            produce,
            consume,
            period: 60,
            cash: 10_000,
        };
        Plan {
            islands: vec![
                island("farm", 24, 4, 0),
                island("cafe", 0, 0, 2),
                island("bakery", 0, 0, 2),
            ],
            ships: 3,
            capacity: 4,
            travel: 180,
            freight: 2,
            credits: 240,
        }
    }

    #[test]
    fn dispatch_reserves_volume_and_price_and_honors_existing_contracts() {
        let mut market = Trade::new(plan()).unwrap();
        market.prioritize(Some("bakery")).unwrap();
        market.step(Some(2));
        market.step(None);
        assert_eq!(market.ledger().credits, 240);
        market.step(None);
        let s = market.ledger();
        assert_eq!(
            s.ships
                .iter()
                .map(|b| (b.to, b.quantity, b.price))
                .collect::<Vec<_>>(),
            [(2, 4, 12), (2, 4, 9), (1, 4, 12)]
        );
        assert_eq!((s.islands[2].incoming, s.islands[2].reserved), (8, 84));
        assert_eq!(s.islands[2].quote(8).0, Decision::Hold);
        market.prioritize(Some("cafe")).unwrap();
        market.step(Some(200));
        let mut resumed = Trade::restore(plan(), &market.snapshot()).unwrap();
        for step in 5..=900 {
            market.step(None);
            resumed.step(None);
            assert!(market.ledger().consistent());
            if step == 183 {
                let s = resumed.ledger();
                assert!(s.ships.iter().all(|b| !b.active() && b.trips == 1));
                assert_eq!(
                    (s.credits, s.earned, s.spent, s.delivered),
                    (338, 132, 34, 12)
                );
                assert_eq!(s.islands[2].cash, 9916);
                assert_eq!(s.islands[2].reserved, 0);
            }
        }
        assert_eq!(resumed.snapshot(), market.snapshot());
    }

    #[test]
    fn independent_quotes_respect_budgets_and_skip_unprofitable_trips() {
        let mut p = plan();
        p.islands[2].cash = 0;
        p.islands[1].cash = 35;
        let mut m = Trade::new(p.clone()).unwrap();
        m.step(None);
        // The first purchase books 2×12. The lower marginal bid lets the second buy one more unit.
        assert_eq!(m.ledger().islands[1].reserved, 35);
        assert_eq!(m.ledger().islands[1].incoming, 3);
        assert_eq!(m.ledger().islands[2].incoming, 0);
        p.freight = 20;
        let mut m = Trade::new(p).unwrap();
        m.step(None);
        assert!(m.ledger().ships.iter().all(|b| !b.active()));
        assert_eq!(m.ledger().spent, 0);
    }

    #[test]
    fn checkpoints_reject_invalid_reservations_and_reordered_markets() {
        let mut market = Trade::new(plan()).unwrap();
        market.step(None);
        let mut changed = plan();
        changed.islands.swap(1, 2);
        assert!(Trade::restore(changed, &market.snapshot()).is_err());
        market.0.islands[1].reserved += 1;
        assert!(Trade::restore(plan(), &market.snapshot()).is_err());
        market.0.islands[1].reserved -= 1;
        market.0.ships[0].quantity += 1;
        assert!(Trade::restore(plan(), &market.snapshot()).is_err());
    }

    #[test]
    fn empty_fleet_seeks_supply_and_fulfillment_recalculates_after_arrival() {
        let mut p = plan();
        p.islands.swap(0, 1);
        p.travel = 1;
        p.ships = 1;
        let mut m = Trade::new(p).unwrap();
        m.step(None);
        let b = &m.ledger().ships[0];
        assert_eq!((b.from, b.to, b.quantity), (0, 1, 0));
        m.prioritize(Some("bakery")).unwrap();
        m.step(None);
        let b = &m.ledger().ships[0];
        assert_eq!((b.from, b.to, b.quantity), (1, 2, 4));
        m.step(None);
        assert_eq!(m.ledger().islands[2].delivered, 4);
        assert!(m.ledger().consistent());
    }
}
