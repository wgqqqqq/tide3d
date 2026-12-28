//! Synchronous checkpoints scoped to a directory chosen by the host.
//! Games pass logical keys, never filesystem paths.
use rquickjs::{Ctx, Exception, Object, function::Func};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

fn file(dir: &Path, key: &str) -> io::Result<PathBuf> {
    if key.is_empty() || key.len() > 112 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected a save key of 1–112 UTF-8 bytes",
        ));
    }
    let name: String = key.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
    Ok(dir.join(format!("slot-{name}.json")))
}

fn read(dir: &Path, key: &str) -> io::Result<Option<String>> {
    let path = file(dir, key)?;
    match fs::symlink_metadata(&path) {
        Ok(m) if m.file_type().is_file() => fs::read_to_string(path).map(Some),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected a save file",
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}
fn write(dir: &Path, key: &str, data: &str) -> io::Result<()> {
    use io::Write;
    let path = file(dir, key)?;
    fs::create_dir_all(dir)?;
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut out = fs::File::create_new(&temp)?;
    let result = out.write_all(data.as_bytes()).and_then(|_| out.sync_all());
    drop(out);
    let result = result.and_then(|_| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub(crate) fn bind(ctx: &Ctx<'_>, dir: PathBuf) -> rquickjs::Result<()> {
    let api = Object::new(ctx.clone())?;
    let root = dir.clone();
    api.set(
        "getItem",
        Func::from(move |ctx: Ctx<'_>, key: String| {
            read(&root, &key).map_err(|e| Exception::throw_message(&ctx, &e.to_string()))
        }),
    )?;
    api.set(
        "setItem",
        Func::from(move |ctx: Ctx<'_>, key: String, data: String| {
            write(&dir, &key, &data).map_err(|e| Exception::throw_message(&ctx, &e.to_string()))
        }),
    )?;
    ctx.globals().set("__tideStorage", api)
}

#[test]
fn checkpoint_survives_runtime_restart() {
    let dir = std::env::temp_dir().join(format!("tide-storage-test-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    for script in [
        "const s=__tideStorage; s.setItem('../灯塔','1'); s.setItem('../灯塔','2');",
        "if (__tideStorage.getItem('../灯塔')!=='2'||__tideStorage.getItem('other')!=null) throw Error('save');",
    ] {
        let rt = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&rt).unwrap();
        context.with(|ctx| {
            bind(&ctx, dir.clone()).unwrap();
            ctx.eval::<(), _>(script).unwrap();
        });
    }
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    fs::remove_dir_all(dir).unwrap();
}
