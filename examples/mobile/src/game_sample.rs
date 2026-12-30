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
        }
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
        self.frames += 1;
        if !animate {
            self.idle_presents += 1;
            // A static scene may never reach the regular sample boundary.
            if self.idle_presents == 1 {
                self.pending = true;
                eprintln!("Tide3D JS idle after {} presents", self.frames);
            }
        }
        if !std::mem::take(&mut self.pending)
            && !matches!(self.frames, 1 | 151)
            && !self.frames.is_multiple_of(600)
        {
            return Ok(());
        }
        let elapsed = self.started.elapsed().as_secs_f64() * 1000.;
        self.first_frame.get_or_insert(elapsed);
        if self.peak > 0 {
            self.first_touch.get_or_insert(elapsed);
        }
        let output = serde_json::json!({
            "schema":1, "gameSha256": self.sha, "launchUnixMs":self.launch,
            "width":width, "height":height, "presentCalls": self.frames,
            "idlePresents": self.idle_presents, "animationRequests": self.frames - self.idle_presents,
            "elapsedMs":elapsed, "firstPresentMs":self.first_frame,
            "firstTouchPresentMs":self.first_touch,"peakTouches":self.peak,
            "blurCount": self.interruptions, "process":telemetry::sample()
        });
        fs::create_dir_all(&self.directory)?;
        let tmp = self.directory.join("game-session.tmp");
        fs::write(&tmp, output.to_string())?;
        fs::rename(tmp, self.directory.join("game-session.json"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
