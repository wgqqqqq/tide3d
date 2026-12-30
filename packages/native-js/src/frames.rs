//! Backpressure for a native renderer with no swapchain. Presented frames
//! already have surface acquisition and must not be paced a second time.
use std::collections::VecDeque;
use tide3d::wgpu as gpu;

/// Tracks the final submission of each logical frame on one queue. A fence for
/// that submission also covers all earlier offscreen passes on the same queue.
pub struct OffscreenFrames {
    limit: usize,
    pending: VecDeque<gpu::SubmissionIndex>,
}

impl Default for OffscreenFrames {
    fn default() -> Self {
        Self::new(2)
    }
}

impl OffscreenFrames {
    /// Zero disables tracking for unconstrained measurements. One serializes
    /// frames. Two allows the CPU to prepare the next frame while the GPU works.
    pub fn new(limit: usize) -> Self {
        Self {
            limit,
            pending: VecDeque::new(),
        }
    }

    /// Call before drawing, including before any intermediate submissions.
    /// Returns true if the oldest fence was checked, even if already complete.
    pub fn begin(&mut self, device: &gpu::Device) -> Result<bool, gpu::PollError> {
        make_room(&mut self.pending, self.limit, |index| {
            device.poll(gpu::PollType::Wait {
                submission_index: Some(index.clone()),
                timeout: None,
            })
        })
    }

    /// Call once with the last submission returned by this frame's queue.
    pub fn submitted(&mut self, index: gpu::SubmissionIndex) {
        if self.limit != 0 {
            assert!(self.pending.len() < self.limit, "missing frame begin");
            self.pending.push_back(index);
        }
    }

    /// Unconfirmed fences, an upper bound on actual frames in flight.
    pub fn tracked(&self) -> usize {
        self.pending.len()
    }

    /// Wait through the final submission on this queue. A failed poll keeps
    /// the fence for retry. No other queue or newer submission is required.
    pub fn drain(&mut self, device: &gpu::Device) -> Result<(), gpu::PollError> {
        if let Some(last) = self.pending.back() {
            device.poll(gpu::PollType::Wait {
                submission_index: Some(last.clone()),
                timeout: None,
            })?;
            self.drained();
        }
        Ok(())
    }

    /// A blocking readback or explicit queue drain already covered these frames.
    pub fn drained(&mut self) {
        self.pending.clear();
    }
}

fn make_room<T>(
    pending: &mut VecDeque<T>,
    limit: usize,
    wait: impl FnOnce(&T) -> Result<gpu::PollStatus, gpu::PollError>,
) -> Result<bool, gpu::PollError> {
    if limit == 0 || pending.len() < limit {
        return Ok(false);
    }
    if wait(&pending[0])?.is_queue_empty() {
        pending.clear();
    } else {
        pending.pop_front();
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pressure_waits_only_for_the_oldest_frame_and_respects_queue_empty() {
        let mut frames = VecDeque::new();
        for limit in [0, 1, 2] {
            assert!(!make_room(&mut frames, limit, |_| unreachable!()).unwrap());
        }
        frames.push_back(4);
        assert!(!make_room(&mut frames, 2, |_| unreachable!()).unwrap());
        frames.push_back(9);
        let checked = make_room(&mut frames, 2, |&oldest| {
            assert_eq!(oldest, 4);
            Ok(gpu::PollStatus::WaitSucceeded)
        });
        assert!(checked.unwrap());
        assert_eq!(frames, [9]);
        frames.push_back(13);
        make_room(&mut frames, 2, |_| Ok(gpu::PollStatus::QueueEmpty)).unwrap();
        assert!(frames.is_empty());
    }

    #[test]
    fn failed_wait_does_not_release_a_slot() {
        let mut frames = VecDeque::from([17]);
        assert!(make_room(&mut frames, 1, |_| Err(gpu::PollError::Timeout)).is_err());
        assert_eq!(frames, [17]);
        make_room(&mut frames, 1, |_| Ok(gpu::PollStatus::WaitSucceeded)).unwrap();
        assert!(frames.is_empty());
    }
}
