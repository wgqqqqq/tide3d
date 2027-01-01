//! A manifest of physical transfers. The movement system owns fixed-step
//! positions. This ledger owns stock, in-flight loads and arrival receipts.
//! For transfers with a known duration instead, see [crate::supply::Transfer].
use crate::{identity::valid_id, network::Network};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const VERSION: u8 = 1;
const MAX_SAFE: u64 = (1 << 53) - 1;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Site {
    pub id: String,
    pub x: f64,
    pub z: f64,
    pub radius: f64,
    #[serde(default)]
    pub stock: u64,
}

impl Site {
    fn contains(&self, x: f64, z: f64) -> bool {
        let (dx, dz) = (self.x - x, self.z - z);
        dx * dx + dz * dz <= self.radius * self.radius
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Order {
    pub id: String,
    pub carrier: String,
    pub from: String,
    pub to: String,
    pub quantity: u64,
}

/// One commodity, one load per carrier. IDs belong to the application and
/// must survive view eviction, object recycling and declaration reordering.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub sites: Vec<Site>,
    pub orders: Vec<Order>,
}

impl Plan {
    fn site(&self, id: &str) -> Result<usize, String> {
        self.sites
            .binary_search_by(|s| s.id.as_str().cmp(id))
            .map_err(|_| format!("Unknown delivery site: {id}"))
    }

    fn order(&self, id: &str) -> Result<usize, String> {
        self.orders
            .binary_search_by(|o| o.id.as_str().cmp(id))
            .map_err(|_| format!("Unknown delivery order: {id}"))
    }

    fn validate_sites(&self) -> Result<(), String> {
        let mut total = 0u64;
        for site in &self.sites {
            if !valid_id(&site.id)
                || !site.x.is_finite()
                || !site.z.is_finite()
                || !(1e-6..=1e9).contains(&site.radius)
                || site.stock > MAX_SAFE - total
            {
                return Err(format!("Invalid delivery site or total stock: {}", site.id));
            }
            total += site.stock;
        }
        if self.sites.len() < 2 || self.sites.windows(2).any(|pair| pair[0].id == pair[1].id) {
            return Err("Expected distinct delivery sites".into());
        }
        // Only candidate circles with overlapping X intervals need a distance test.
        let mut sorted: Vec<_> = self.sites.iter().collect();
        sorted.sort_unstable_by(|a, b| (a.x - a.radius).total_cmp(&(b.x - b.radius)));
        for (i, a) in sorted.iter().enumerate() {
            for b in &sorted[i + 1..] {
                if b.x - b.radius > a.x + a.radius {
                    break;
                }
                let (dx, dz, r) = (a.x - b.x, a.z - b.z, a.radius + b.radius);
                if dx * dx + dz * dz <= r * r {
                    return Err(format!("Overlapping delivery sites: {} and {}", a.id, b.id));
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Sample {
    tick: u64,
    x: f64,
    z: f64,
}

#[derive(Default)]
struct Progress {
    last: Option<Sample>,
    arrived: bool,
}

// Persist decimal text, including boundary samples. Re-parsing f64 through
// JS or a JSON parser with a different rounding mode must not change a save.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Checkpoint {
    version: u8,
    plan: String,
    stock: Vec<u64>,
    records: Vec<Record>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    order: String,
    sample: Option<(u64, String, String)>,
    arrived: bool,
}

pub struct Delivery {
    plan: Plan,
    stock: Vec<u64>,
    destinations: Vec<usize>,
    progress: Vec<Progress>,
    tick: u64,
}

impl Delivery {
    /// JSON host entry. An empty save starts a manifest.
    pub fn new(config: &str, saved: &str) -> Result<Self, String> {
        let plan =
            serde_json::from_str(config).map_err(|e| format!("Invalid delivery plan: {e}"))?;
        if saved.is_empty() {
            Self::from_plan(plan)
        } else {
            Self::restore(plan, saved)
        }
    }

    /// Reserve all loads before publishing the manifest. Incoming goods cannot
    /// fund another order. Canonical IDs keep state independent of array order.
    pub fn from_plan(mut plan: Plan) -> Result<Self, String> {
        plan.sites.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        plan.orders.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        plan.validate_sites()?;
        if plan.orders.is_empty() || plan.orders.windows(2).any(|p| p[0].id == p[1].id) {
            return Err("Expected distinct delivery orders".into());
        }
        let mut stock: Vec<_> = plan.sites.iter().map(|s| s.stock).collect();
        let mut carriers = HashSet::new();
        let mut destinations = Vec::with_capacity(plan.orders.len());
        for o in &plan.orders {
            if !valid_id(&o.id)
                || !valid_id(&o.carrier)
                || !carriers.insert(&o.carrier)
                || o.from == o.to
                || o.quantity == 0
            {
                return Err(format!(
                    "Invalid delivery order or duplicate carrier: {}",
                    o.id
                ));
            }
            let source = &mut stock[plan.site(&o.from)?];
            *source = source
                .checked_sub(o.quantity)
                .ok_or_else(|| format!("Insufficient stock at {}", o.from))?;
            destinations.push(plan.site(&o.to)?);
        }
        Ok(Self {
            stock,
            destinations,
            progress: (0..plan.orders.len())
                .map(|_| Progress::default())
                .collect(),
            plan,
            tick: 0,
        })
    }

    pub fn stock(&self, site: &str) -> Result<u64, String> {
        Ok(self.stock[self.plan.site(site)?])
    }

    /// The tick of the first accepted pose, or None while the load is in transit.
    pub fn arrival(&self, order: &str) -> Result<Option<u64>, String> {
        let state = &self.progress[self.plan.order(order)?];
        Ok(state.last.filter(|_| state.arrived).map(|s| s.tick))
    }

    /// Observe the authoritative XZ position once per fixed step. A new
    /// receipt and the inventory credit commit together. Repeating the same
    /// observation or visiting the site again cannot credit it a second time.
    pub fn observe(
        &mut self,
        tick: u64,
        order: &str,
        carrier: &str,
        x: f64,
        z: f64,
    ) -> Result<bool, String> {
        let i = self.plan.order(order)?;
        if self.plan.orders[i].carrier != carrier {
            return Err(format!("Wrong carrier for delivery order: {order}"));
        }
        let sample = Sample { tick, x, z };
        self.check_sample(i, sample)?;
        Ok(self.commit(i, sample))
    }

    /// Observe every outstanding order at the named network's committed tick.
    /// Check the entire batch first, so even a missing off-screen carrier cannot
    /// leave half of a manifest credited. Slots and draw order are immaterial.
    pub fn observe_fleet(&mut self, network: &Network) -> Result<usize, String> {
        let tick = network.stats().tick;
        if !(1..=MAX_SAFE).contains(&tick) || tick < self.tick {
            return Err("Invalid or stale delivery tick".into());
        }
        let mut samples = Vec::new();
        for (i, order) in self.plan.orders.iter().enumerate() {
            if self.progress[i].arrived {
                continue;
            }
            let [x, z] = network
                .get(&order.carrier)
                .ok_or_else(|| format!("Missing delivery carrier: {}", order.carrier))?
                .position;
            let sample = Sample { tick, x, z };
            self.check_sample(i, sample)?;
            samples.push((i, sample));
        }
        let mut receipts = 0;
        for (i, sample) in samples {
            receipts += usize::from(self.commit(i, sample));
        }
        Ok(receipts)
    }

    fn check_sample(&self, i: usize, sample: Sample) -> Result<(), String> {
        let Sample { tick, x, z } = sample;
        if !(1..=MAX_SAFE).contains(&tick) || !x.is_finite() || !z.is_finite() {
            return Err("Invalid delivery tick or position".into());
        }
        let last = self.progress[i].last;
        if last != Some(sample) && (tick < self.tick || last.is_some_and(|s| s.tick == tick)) {
            return Err("Stale or conflicting delivery observation".into());
        }
        Ok(())
    }

    fn commit(&mut self, i: usize, sample: Sample) -> bool {
        let state = &mut self.progress[i];
        if state.arrived || state.last == Some(sample) {
            return false;
        }
        let Sample { tick, x, z } = sample;
        let destination = self.destinations[i];
        let accepted = self.plan.sites[destination].contains(x, z);
        if accepted {
            // From-plan conservation bounds every possible balance by MAX_SAFE.
            self.stock[destination] += self.plan.orders[i].quantity;
        }
        state.arrived = accepted;
        state.last = Some(sample);
        self.tick = tick;
        accepted
    }

    /// The caller resolves a persistent carrier ID to its current network
    /// slot. The lazy iterator projects just that agent, even off camera.
    pub fn observe_network(
        &mut self,
        network: &Network,
        order: &str,
        carrier: &str,
        agent: usize,
    ) -> Result<bool, String> {
        if network.key(agent).is_some_and(|key| key != carrier) {
            return Err("Wrong network agent for delivery carrier".into());
        }
        let pose = network.poses().nth(agent).ok_or("Unknown network agent")?;
        self.observe(
            network.stats().tick,
            order,
            carrier,
            pose.position[0],
            pose.position[1],
        )
    }

    fn canonical_plan(&self) -> String {
        serde_json::to_string(&self.plan).expect("finite delivery plan")
    }

    /// Check at a fixed-step checkpoint, after all carrier observations.
    /// An in-flight order needs this tick's pose. Settled orders keep their
    /// original receipt forever, so their last sample can precede this tick.
    pub fn validate_at(&self, tick: u64) -> Result<(), String> {
        if tick > MAX_SAFE || tick < self.tick {
            return Err("Invalid or stale delivery checkpoint tick".into());
        }
        for (order, state) in self.plan.orders.iter().zip(&self.progress) {
            if !state.arrived && state.last.map_or(0, |s| s.tick) != tick {
                return Err(format!(
                    "Missing delivery observation for {} at tick {tick}",
                    order.id
                ));
            }
        }
        Ok(())
    }

    /// Store alongside the movement system's own checkpoint at the same tick.
    pub fn snapshot(&self) -> String {
        let records = self
            .plan
            .orders
            .iter()
            .zip(&self.progress)
            .map(|(o, p)| Record {
                order: o.id.clone(),
                sample: p.last.map(|s| (s.tick, s.x.to_string(), s.z.to_string())),
                arrived: p.arrived,
            })
            .collect();
        serde_json::to_string(&Checkpoint {
            version: VERSION,
            plan: self.canonical_plan(),
            stock: self.stock.clone(),
            records,
        })
        .expect("delivery checkpoint")
    }

    /// Rebuild all credits from accepted samples. Never trust a saved balance
    /// in isolation, or install partially validated state in a live world.
    pub fn restore(plan: Plan, saved: &str) -> Result<Self, String> {
        let mut ledger = Self::from_plan(plan)?;
        let mut state: Checkpoint =
            serde_json::from_str(saved).map_err(|e| format!("Invalid delivery checkpoint: {e}"))?;
        if state.version != VERSION
            || state.plan != ledger.canonical_plan()
            || state.records.len() != ledger.plan.orders.len()
            || state
                .records
                .iter()
                .zip(&ledger.plan.orders)
                .any(|(r, o)| r.order != o.id)
        {
            return Err("Inconsistent delivery plan or checkpoint".into());
        }
        state
            .records
            .sort_unstable_by_key(|r| r.sample.as_ref().map(|s| s.0));
        for r in state.records {
            let accepted = if let Some((tick, x, z)) = r.sample {
                let carrier = ledger.plan.orders[ledger.plan.order(&r.order)?]
                    .carrier
                    .clone();
                ledger.observe(
                    tick,
                    &r.order,
                    &carrier,
                    x.parse().map_err(|_| "Invalid delivery X")?,
                    z.parse().map_err(|_| "Invalid delivery Z")?,
                )?
            } else {
                false
            };
            if accepted != r.arrived {
                return Err("Inconsistent delivery receipt".into());
            }
        }
        if ledger.stock != state.stock {
            return Err("Inconsistent delivery stock".into());
        }
        Ok(ledger)
    }
}

#[cfg(test)]
mod tests;
