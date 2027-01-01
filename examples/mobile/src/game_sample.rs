//! Optional checkpoints for an interactive package. Keep only anonymous
//! input counts. Never load a replay or write to the game's saves.
use std::{
    collections::HashSet,
    fs, io,
    path::PathBuf,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tide3d::platform::TouchPhase;
#[path = "../../common/telemetry.rs"]
mod telemetry;

// The host samples immediately after queue.present returns. Each interval
// includes pacing and backpressure. Nothing here measures scan-out or adds
// waits to the device queue. Only the separate measurement package opts in.
#[derive(Default)]
struct Timeline {
    minute: u32,
    previous_us: Option<u64>,
    start_us: u64,
    size: Option<(u32, u32)>,
    resized: bool,
    intervals: Vec<u64>,
}

impl Timeline {
    fn record(&mut self, now: u64, size: (u32, u32)) -> bool {
        if self.minute >= 20 {
            return false;
        }
        self.resized |= *self.size.get_or_insert(size) != size;
        let Some(previous) = self.previous_us.replace(now) else {
            self.start_us = now;
            return false;
        };
        self.intervals.push(now - previous);
        now - self.start_us >= 60_000_000
    }
}

pub struct GameSample {
    directory: PathBuf,
    sha: String,
    started: Instant,
    launch: u128,
    frames: u64,
    idle_presents: u64,
    fingers: HashSet<u64>,
    peak: usize,
    first_frame: Option<f64>,
    first_touch: Option<f64>,
    interruptions: u32,
    pending: bool,
    timeline: Option<Timeline>,
    adapter: Option<String>,
}

impl GameSample {
    pub fn new(directory: PathBuf, sha: &str) -> Self {
        Self {
            directory,
            sha: sha.to_owned(),
            started: Instant::now(),
            launch: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
            frames: 0,
            idle_presents: 0,
            fingers: HashSet::new(),
            peak: 0,
            first_frame: None,
            first_touch: None,
            interruptions: 0,
            pending: false,
            timeline: None,
            adapter: None,
        }
    }
    pub fn start_timeline(&mut self, adapter: String) {
        self.timeline = Some(Timeline::default());
        self.adapter = Some(adapter);
    }
    pub fn measuring(&self) -> bool {
        self.timeline
            .as_ref()
            .is_some_and(|sheet| sheet.minute < 20)
    }
    #[cfg(target_os = "ios")]
    pub fn capture_display(&self, view: &mut super::ios_display::Display) -> io::Result<()> {
        let Some(sheet) = &self.timeline else {
            return Ok(());
        };
        if cfg!(target_abi = "sim") || view.captured {
            return Ok(());
        }
        // Let asynchronous callbacks for the end of minute 20 catch up.
        // The early diagnostic is never accepted as a full recording.
        let finish = sheet.minute == 20
            && self.started.elapsed().as_micros() >= u128::from(sheet.start_us) + 2_000_000;
        if !finish && self.frames != 151 {
            return Ok(());
        }
        let (acquired, stamps) = view.read(self.frames as usize, finish);
        let output = serde_json::json!({
            "source":"MTLDrawable", "gameSha256": self.sha, "launchUnixMs": self.launch,
            "pid":std::process::id(), "presentCalls": self.frames, "acquired":acquired,
            "blurCount":self.interruptions, "peakTouches":self.peak, "idlePresents":self.idle_presents,
            "elapsedMs":self.started.elapsed().as_secs_f64()*1000., "stampsUs": stamps,
        });
        let name = if finish {
            "game-display"
        } else {
            "game-display-probe"
        };
        let tmp = self.directory.join("game-display.tmp");
        fs::write(&tmp, output.to_string())?;
        fs::rename(tmp, self.directory.join(format!("{name}.json")))
    }
    pub fn blur(&mut self) {
        self.fingers.clear();
        self.interruptions += 1;
        self.pending = true;
    }
    pub fn delivered(&mut self, id: u64, phase: TouchPhase) {
        match phase {
            TouchPhase::Start => {
                self.fingers.insert(id);
                if self.fingers.len() > self.peak {
                    self.peak = self.fingers.len();
                    self.pending = true;
                }
            }
            TouchPhase::End | TouchPhase::Cancel => {
                self.fingers.remove(&id);
            }
            TouchPhase::Move => {}
        }
    }
    pub fn presented(&mut self, width: u32, height: u32, animate: bool) -> io::Result<()> {
        self.presented_at(
            width,
            height,
            animate,
            self.started.elapsed().as_micros() as u64,
        )
    }
    fn presented_at(
        &mut self,
        width: u32,
        height: u32,
        animate: bool,
        now_us: u64,
    ) -> io::Result<()> {
        self.frames += 1;
        let boundary = self
            .timeline
            .as_mut()
            .is_some_and(|s| s.record(now_us, (width, height)));
        if !animate {
            self.idle_presents += 1;
            // A static scene may never reach the regular sample boundary.
            if self.idle_presents == 1 {
                self.pending = true;
                eprintln!("Tide3D JS idle after {} presents", self.frames);
            }
        }
        if !std::mem::take(&mut self.pending)
            && !boundary
            && !matches!(self.frames, 1 | 151)
            && !self.frames.is_multiple_of(600)
        {
            return Ok(());
        }
        let elapsed = now_us as f64 / 1000.;
        self.first_frame.get_or_insert(elapsed);
        if self.peak > 0 {
            self.first_touch.get_or_insert(elapsed);
        }
        let mut output = serde_json::json!({
            "schema":1, "gameSha256": self.sha, "launchUnixMs":self.launch,
            "width":width, "height":height, "presentCalls": self.frames,
            "idlePresents": self.idle_presents, "animationRequests": self.frames - self.idle_presents,
            "elapsedMs":elapsed, "firstPresentMs":self.first_frame,
            "firstTouchPresentMs":self.first_touch,"peakTouches":self.peak,
            "blurCount": self.interruptions, "process":telemetry::sample()
        });
        fs::create_dir_all(&self.directory)?;
        if let Some(sheet) = &mut self.timeline {
            if boundary {
                sheet.minute += 1;
            }
            output["timeline"] = serde_json::json!({
                "minutes":sheet.minute,"adapter": self.adapter,"resized":sheet.resized,
                "debug":cfg!(debug_assertions),
                "virtualBuild":cfg!(target_abi="sim") || (cfg!(target_os="android") && option_env!("TIDE_ANDROID_EMULATOR")==Some("1")),
            });
            #[cfg(all(target_os = "ios", not(target_abi = "sim")))]
            {
                output["timeline"]["displaySource"] = "MTLDrawable".into();
            }
            if boundary {
                let mut interval = output.clone();
                interval["startUs"] = sheet.start_us.into();
                interval["endUs"] = now_us.into();
                interval["intervalsUs"] = serde_json::to_value(&sheet.intervals)?;
                let tmp = self.directory.join("game-minute.tmp");
                fs::write(&tmp, interval.to_string())?;
                fs::rename(
                    tmp,
                    self.directory
                        .join(format!("game-minute-{}.json", sheet.minute)),
                )?;
                sheet.intervals.clear();
                sheet.start_us = now_us;
            }
        }
        let tmp = self.directory.join("game-session.tmp");
        fs::write(&tmp, output.to_string())?;
        fs::rename(tmp, self.directory.join("game-session.json"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeline_keeps_slow_frames_and_stops_after_twenty_complete_minutes() {
        let dir = std::env::temp_dir().join(format!("tide3d-intervals-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let mut sample = GameSample::new(dir.clone(), "digest");
        sample.start_timeline("GPU".to_owned());
        assert!(sample.measuring());
        sample.presented_at(800, 600, true, 50).unwrap();
        sample.presented_at(800, 600, true, 59_999_999).unwrap();
        assert!(!dir.join("game-minute-1.json").exists());
        sample.presented_at(800, 600, true, 60_001_050).unwrap();
        let first: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("game-minute-1.json")).unwrap()).unwrap();
        assert_eq!(first["intervalsUs"], serde_json::json!([59_999_949, 1051]));
        assert_eq!(first["timeline"]["resized"], false);
        sample.blur();
        for i in 2..=21 {
            sample
                .presented_at(801, 600, true, i * 60_000_000 + 1050)
                .unwrap();
        }
        let last: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("game-minute-20.json")).unwrap()).unwrap();
        assert_eq!(last["intervalsUs"], serde_json::json!([60_000_000]));
        assert_eq!(last["timeline"]["minutes"], 20);
        assert_eq!(last["timeline"]["resized"], true);
        assert_eq!(last["blurCount"], 1);
        assert!(!sample.measuring());
        assert!(!dir.join("game-minute-21.json").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn checkpoints_count_frame_demand_across_idle_input_and_blur() {
        let dir = std::env::temp_dir().join(format!("tide3d-idle-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let mut sample = GameSample::new(dir.clone(), "test");
        let checkpoint = || {
            let bytes = fs::read(dir.join("game-session.json")).unwrap();
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()
        };
        for _ in 0..120 {
            sample.presented(800, 600, true).unwrap();
        }
        sample.presented(800, 600, false).unwrap();
        let idle = checkpoint();
        assert_eq!(idle["presentCalls"], 121);
        assert_eq!(idle["animationRequests"], 120);
        assert_eq!(idle["idlePresents"], 1);

        sample.delivered(1, TouchPhase::Start);
        sample.presented(800, 600, true).unwrap();
        assert_eq!(checkpoint()["peakTouches"], 1);
        sample.blur();
        sample.presented(600, 800, false).unwrap();
        let resumed = checkpoint();
        assert_eq!(resumed["presentCalls"], 123);
        assert_eq!(resumed["animationRequests"], 121);
        assert_eq!(resumed["idlePresents"], 2);
        assert_eq!(resumed["blurCount"], 1);
        assert_eq!(resumed["width"], 600);
        fs::remove_file(dir.join("game-session.json")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
