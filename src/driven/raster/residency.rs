// Keep at most the last compatible set. This budget applies only while
// inactive. An active view always gets the attachments its material needs.
const IDLE_LIMIT: u8 = 60;
const IDLE_BYTES: u64 = 64 << 20;

pub(super) struct Residency {
    bytes: u64,
    idle: u8,
    pub fresh: bool,
}

impl Residency {
    pub fn new(size: (u32, u32), scratch: bool, samples: u32, shared_depth: bool) -> Self {
        // Logical texel bytes, not driver allocations. Account for narrow
        // images whose mip chain can be almost twice the base level.
        let (mut w, mut h) = (u64::from(size.0), u64::from(size.1));
        let mut bytes = if shared_depth {
            0
        } else {
            4 * w * h * u64::from(samples)
        };
        if samples > 1 {
            bytes += 8 * w * h * u64::from(samples);
        }
        loop {
            bytes += 8 * w * h * if scratch { 2 } else { 1 };
            if w == 1 && h == 1 {
                break;
            }
            w = (w / 2).max(1);
            h = (h / 2).max(1);
        }
        Self {
            bytes,
            idle: 0,
            fresh: true,
        }
    }

    pub fn park(&mut self) -> bool {
        self.idle = self.idle.saturating_add(1);
        self.fresh = false;
        self.idle <= IDLE_LIMIT && self.bytes <= IDLE_BYTES
    }

    pub fn reuse(&mut self) {
        self.idle = 0;
        self.fresh = false;
    }

    pub fn active(&self) -> bool {
        self.idle == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inactive_attachments_are_bounded_by_bytes_and_draws() {
        let mut target = Residency::new((1920, 1080), true, 1, false);
        assert!(target.fresh && target.active());
        assert!(target.park() && !target.active());
        target.reuse();
        assert!(target.active() && !target.fresh);
        for _ in 0..IDLE_LIMIT {
            assert!(target.park());
        }
        assert!(!target.park());
        assert!(!Residency::new((1920, 1080), false, 4, false).park());
        assert!(!Residency::new((3840, 2160), false, 1, true).park());
        assert_eq!(Residency::new((1, 4), false, 1, true).bytes, 7 * 8);
    }
}
