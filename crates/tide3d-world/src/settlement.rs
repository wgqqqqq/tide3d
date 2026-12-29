//! One persistent fixed-step supply chain. A region owns presentation only.
//! Worker assignments and freight advance in the same transaction, including
//! while the destination is unloaded. JSON is confined to creation/checkpoints.
use crate::{
    economy::{Economy, Recipe},
    supply::advance_closure,
    workforce::ProductionCrew,
};

pub struct Settlement {
    industry: Economy,
    workforce: ProductionCrew,
    remaining: u32,
}

impl Settlement {
    pub fn new(count: u32, seed: u32, config: &str, saved: &str) -> Result<Self, String> {
        let recipe = serde_json::from_str(config)
            .map_err(|e| format!("Invalid economy configuration: {e}"))?;
        Self::restore(count, seed, recipe, saved)
    }

    /// Native games need no script host or JSON configuration.
    pub fn from_recipe(count: u32, seed: u32, recipe: Recipe) -> Result<Self, String> {
        Self::restore(count, seed, recipe, "")
    }

    pub fn restore(count: u32, seed: u32, recipe: Recipe, saved: &str) -> Result<Self, String> {
        let (version, remaining, industry, workers): (u8, u32, String, String) = if saved.is_empty()
        {
            (2, 0, String::new(), String::new())
        } else {
            serde_json::from_str(saved).map_err(|_| "Invalid settlement checkpoint")?
        };
        if version != 2 || (!saved.is_empty() && (industry.is_empty() || workers.is_empty())) {
            return Err("Invalid settlement version or incomplete checkpoint".into());
        }
        let industry = Economy::restore(recipe, &industry)?;
        let workforce = ProductionCrew::new(count, seed, &workers)?;
        if industry.tick() != workforce.tick() {
            return Err("Settlement clocks disagree".into());
        }
        Ok(Self {
            industry,
            workforce,
            remaining,
        })
    }

    pub fn snapshot(&self) -> String {
        serde_json::to_string(&(
            2u8,
            self.remaining,
            self.industry.snapshot(),
            self.workforce.snapshot(),
        ))
        .expect("integer and string checkpoint")
    }

    /// Pass Some(n) to close for n ticks including this one, Some(0) to
    /// reopen. The report and the dispatch logic describe the same tick.
    pub fn step(&mut self, closure: Option<u32>, hire: bool) {
        advance_closure(&mut self.remaining, closure);
        let closed = self.remaining > 0;
        self.workforce.step(self.industry.needs(closed));
        self.industry
            .step_with(closed, hire, self.workforce.staffing());
    }

    pub fn economy(&self) -> &Economy {
        &self.industry
    }
    pub fn workers(&self) -> &ProductionCrew {
        &self.workforce
    }
    pub fn remaining(&self) -> u32 {
        self.remaining
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resume_before_delivery_without_a_script_host() {
        let recipe = Recipe {
            stock: 0,
            reserve: 8,
            capacity: 8,
            batch: 6,
            crew: 3,
            input: 2,
            output: 1,
            period: 3,
            travel: 2,
            detour: 5,
            hire_cost: 1,
            freight: 2,
            price: 8,
            credits: 5,
        };
        let mut first = Settlement::from_recipe(12, 42, recipe).unwrap();
        first.step(Some(4), true);
        first.step(None, false);
        assert_eq!(first.economy().shipment(), (0, 5, true));
        let mut second = Settlement::restore(12, 42, recipe, &first.snapshot()).unwrap();
        for _ in 0..5 {
            first.step(None, false);
            second.step(None, false);
        }
        assert_eq!(first.remaining(), 0);
        assert_eq!(first.economy().shipment(), (0, 0, false));
        assert_eq!(first.snapshot(), second.snapshot());
        assert_eq!(first.economy().tick(), 7);
        assert_eq!(second.workers().tick(), 7);
    }
}
