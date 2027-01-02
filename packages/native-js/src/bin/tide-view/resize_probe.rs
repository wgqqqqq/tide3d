//! Opt-in desktop regression. Drive the real window manager after completed
//! frames, never from a timer that includes startup or a blocked acquisition.
use winit::window::Window;

pub(super) struct ResizeProbe {
    limit: u32,
    at: Vec<u32>,
    next: usize,
    original: Option<(u32, u32)>,
    observed: bool,
}

impl ResizeProbe {
    pub(super) fn new(steps: &str, limit: Option<u32>) -> Result<Self, &'static str> {
        let limit = limit.ok_or("TIDE_VIEW_RESIZE_AT requires TIDE_FRAME_LIMIT")?;
        let at: Vec<u32> = steps
            .split(',')
            .map(str::parse)
            .collect::<Result<_, _>>()
            .map_err(|_| "Expected comma-separated maximize,restore frames")?;
        if !at.len().is_multiple_of(2)
            || at[0] == 0
            || at.iter().any(|&step| step >= limit)
            || at.windows(2).any(|w| w[0] >= w[1])
        {
            return Err("Expected increasing maximize,restore pairs before the frame limit");
        }
        Ok(Self {
            limit,
            at,
            next: 0,
            original: None,
            observed: false,
        })
    }

    pub(super) fn after_frame(
        &mut self,
        window: &Window,
        size: (u32, u32),
        remaining: u32,
    ) -> Result<(), &'static str> {
        let frame = self.limit - remaining;
        if let Some(maximize) = self.advance(frame, size)? {
            eprintln!("Resize probe frame {frame}: maximize={maximize}");
            #[cfg(windows)]
            if maximize && tide3d_win32::request_maximize(window) {
                return Ok(());
            }
            window.set_maximized(maximize);
        }
        Ok(())
    }

    fn advance(&mut self, frame: u32, size: (u32, u32)) -> Result<Option<bool>, &'static str> {
        let original = *self.original.get_or_insert(size);
        let maximizing = !self.next.is_multiple_of(2);
        let expected = if maximizing {
            size.0 > original.0 && size.1 > original.1
        } else {
            size == original
        };
        if !self.observed && expected {
            self.observed = true;
            eprintln!("Resize probe frame {frame}: rendered {}x{}", size.0, size.1);
        }
        if self.at.get(self.next) == Some(&frame) {
            if !self.observed {
                return Err("Resize probe missed the requested drawable");
            }
            self.next += 1;
            self.observed = false;
            return Ok(Some(!maximizing));
        }
        if frame == self.limit && (!self.observed || size != original || self.next != self.at.len())
        {
            return Err("Resize probe did not restore the original drawable");
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::ResizeProbe;

    #[test]
    fn requires_complete_bounded_cycles() {
        for s in ["", "3", "0,2", "2,2", "4,2", "2,4,3,5", "2,6"] {
            assert!(ResizeProbe::new(s, Some(6)).is_err());
        }
        assert!(ResizeProbe::new("2,4", None).is_err());
    }

    #[test]
    fn delayed_window_events_must_still_render_each_extent() {
        let small = (1280, 720);
        let large = (1920, 991);
        let mut probe = ResizeProbe::new("1,4", Some(6)).unwrap();
        assert_eq!(probe.advance(1, small), Ok(Some(true)));
        assert_eq!(probe.advance(2, small), Ok(None));
        assert_eq!(probe.advance(3, large), Ok(None));
        assert_eq!(probe.advance(4, large), Ok(Some(false)));
        assert_eq!(probe.advance(5, large), Ok(None));
        assert_eq!(probe.advance(6, small), Ok(None));

        let mut stuck = ResizeProbe::new("1,3", Some(4)).unwrap();
        stuck.advance(1, small).unwrap();
        assert!(stuck.advance(3, small).is_err());
        let mut unreturned = ResizeProbe::new("1,3", Some(4)).unwrap();
        unreturned.advance(1, small).unwrap();
        unreturned.advance(3, large).unwrap();
        assert!(unreturned.advance(4, large).is_err());
    }
}
