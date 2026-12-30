//! Each runtime owns at most two lazy workers. Only owned byte buffers cross
//! the thread boundary. Dropping the runtime closes both channels without a join
//! on the presentation thread, even if a codec is still finishing an image.
use crate::bridge_profile::Uploads as Func;
use rquickjs::{Ctx, Exception, Object, TypedArray};
use std::{
    cell::RefCell,
    rc::Rc,
    sync::mpsc::{self, Receiver, SyncSender, TryRecvError},
    thread,
    time::Instant,
};

type Pixels = (u32, u32, Vec<u8>);
type Output = (Result<Pixels, String>, f64);

fn decode(bytes: &[u8]) -> Result<Pixels, String> {
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return super::decode_webp(bytes, true);
    } else {
        return Err("Expected a PNG, JPEG or WebP image".into());
    };
    let image = tide3d_gltf::decode_embedded_image(bytes, mime, 64 << 20)?;
    Ok((image.width, image.height, image.rgba))
}

struct Worker {
    input: SyncSender<Vec<u8>>,
    output: Receiver<Output>,
    active: Option<u32>,
}

impl Worker {
    fn new() -> Result<Self, String> {
        let (input, requests) = mpsc::sync_channel::<Vec<u8>>(1);
        let (results, output) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("tide-image".into())
            .spawn(move || {
                while let Ok(bytes) = requests.recv() {
                    let start = Instant::now();
                    let image = decode(&bytes);
                    drop(bytes);
                    if results
                        .send((image, start.elapsed().as_secs_f64() * 1000.))
                        .is_err()
                    {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            input,
            output,
            active: None,
        })
    }
}

#[derive(Default)]
struct Pool {
    workers: Vec<Worker>,
    next: u32,
}

impl Pool {
    fn submit(&mut self, bytes: &[u8]) -> Result<u32, String> {
        if bytes.len() > 32 << 20 {
            return Err("Compressed image exceeds 32 MiB".into());
        }
        let worker = match self.workers.iter().position(|w| w.active.is_none()) {
            Some(i) => &mut self.workers[i],
            None if self.workers.len() < 2 => {
                self.workers.push(Worker::new()?);
                self.workers.last_mut().unwrap()
            }
            None => return Err("Texture workers busy".into()),
        };
        worker
            .input
            .try_send(bytes.to_vec())
            .map_err(|_| "Texture worker unavailable")?;
        self.next = self.next.wrapping_add(1);
        worker.active = Some(self.next);
        Ok(self.next)
    }

    fn collect(&mut self, id: u32, wait: bool) -> Result<Option<Output>, String> {
        let i = self
            .workers
            .iter()
            .position(|w| w.active == Some(id))
            .ok_or("Expired texture request")?;
        let w = &mut self.workers[i];
        // A logic-only simulation has no frame pump. Only that host waits
        // for the result. A renderer never waits on a codec.
        let result = if wait {
            w.output.recv().ok()
        } else {
            match w.output.try_recv() {
                Ok(value) => Some(value),
                Err(TryRecvError::Empty) => return Ok(None),
                Err(TryRecvError::Disconnected) => None,
            }
        };
        w.active = None;
        if result.is_none() {
            self.workers.swap_remove(i);
            return Err("Texture worker stopped".into());
        }
        Ok(result)
    }
}

pub(super) fn bind<'js>(api: &Object<'js>) -> rquickjs::Result<()> {
    let pool = Rc::new(RefCell::new(Pool::default()));
    let jobs = pool.clone();
    api.set(
        "startTextureDecode",
        Func::from(move |ctx: Ctx<'js>, input: TypedArray<'js, u8>| {
            let bytes = input
                .as_bytes()
                .ok_or_else(|| Exception::throw_message(&ctx, "Detached image source"))?;
            jobs.borrow_mut()
                .submit(bytes)
                .map_err(|e| Exception::throw_message(&ctx, &e))
        }),
    )?;
    api.set(
        "pollTextureDecode",
        Func::from(move |ctx: Ctx<'js>, id: u32, discard: bool, wait: bool| {
            let fail = |e: String| Exception::throw_message(&ctx, &e);
            let Some((result, ms)) = pool.borrow_mut().collect(id, wait).map_err(fail)? else {
                return Ok::<_, rquickjs::Error>(None);
            };
            let out = Object::new(ctx.clone())?;
            out.set("decodeMs", ms)?;
            // Never materialize a cancelled RGBA allocation in the JS heap.
            if !discard {
                let (width, height, pixels) = result.map_err(fail)?;
                out.set("width", width)?;
                out.set("height", height)?;
                out.set("data", TypedArray::new(ctx, pixels)?)?;
            }
            Ok(Some(out))
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use image_webp::{ColorType, WebPEncoder};

    #[test]
    fn owned_copy_two_slots_and_stale_tokens() {
        let mut bytes = Vec::new();
        WebPEncoder::new(&mut bytes)
            .encode(&[1, 32, 67, 255], 1, 1, ColorType::Rgba8)
            .unwrap();
        let mut pool = Pool::default();
        let good = pool.submit(&bytes).unwrap();
        bytes.fill(0);
        let bad = pool.submit(&bytes).unwrap();
        assert!(pool.submit(&bytes).is_err());
        assert_eq!(
            pool.collect(good, true).unwrap().unwrap().0.unwrap(),
            (1, 1, vec![1, 32, 67, 255])
        );
        let next = pool.submit(&bytes).unwrap();
        assert!(pool.collect(good, false).is_err());
        for token in [next, bad] {
            assert!(pool.collect(token, true).unwrap().unwrap().0.is_err());
        }
        assert!(pool.workers.iter().all(|w| w.active.is_none()));
        assert_eq!(pool.workers.len(), 2);
    }

    #[test]
    fn logic_host_can_drain_a_cancelled_and_a_successful_job() {
        let mut bytes = Vec::new();
        WebPEncoder::new(&mut bytes)
            .encode(&[12, 34, 56, 255], 1, 1, ColorType::Rgba8)
            .unwrap();
        let result = crate::agent::simulate(&format!(
            r#"
            const bytes = new Uint8Array({bytes:?});
            const decode = __tideHost.decodeTexture;
            const pending = Promise.all([decode(bytes, () => true), decode(bytes, () => false)]);
            bytes.fill(0);
            pending.then(([stale, live]) => globalThis.__tideReplayProbe = [
                !stale.data, live.width, live.height, ...live.data
            ]);
        "#
        ))
        .unwrap();
        assert_eq!(result, serde_json::json!([true, 1, 1, 12, 34, 56, 255]));
    }

    #[test]
    fn frame_does_not_wait_for_a_busy_worker() {
        let (input, _requests) = mpsc::sync_channel(1);
        let (complete, output) = mpsc::sync_channel(1);
        let mut pool = Pool {
            workers: vec![Worker {
                input,
                output,
                active: None,
            }],
            next: 0,
        };
        let token = pool.submit(&[1]).unwrap();
        assert!(pool.collect(token, false).unwrap().is_none());
        complete.send((Ok((1, 1, vec![0; 4])), 5.)).unwrap();
        assert!(pool.collect(token, false).unwrap().is_some());
        assert!(pool.collect(token, false).is_err());
    }
}
