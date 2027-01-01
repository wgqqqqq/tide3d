//! QuickJS binding for host-managed external asset packs (`__tideAssetPack`).
//! Games pass logical IDs only, never filesystem paths or URLs.
#![forbid(unsafe_code)]

use rquickjs::{Ctx, Exception, Object, TypedArray, function::Func};
use std::sync::Arc;
use tide3d::asset_pack::AssetPackReader;

pub(crate) fn bind<'js>(ctx: &Ctx<'js>, pack: Arc<AssetPackReader>) -> rquickjs::Result<()> {
    let api = Object::new(ctx.clone())?;
    let manifest_reader = Arc::clone(&pack);
    api.set(
        "manifestJson",
        Func::from(move || manifest_reader.manifest_json()),
    )?;
    let bytes_reader = Arc::clone(&pack);
    api.set(
        "read",
        Func::from(
            move |ctx: Ctx<'js>, id: String| -> rquickjs::Result<TypedArray<'js, u8>> {
                match bytes_reader.read(&id) {
                    Ok(bytes) => TypedArray::<u8>::new(ctx, bytes),
                    Err(err) => Err(Exception::throw_message(&ctx, &err.to_string())),
                }
            },
        ),
    )?;
    let stats_reader = Arc::clone(&pack);
    api.set("statsJson", Func::from(move || stats_reader.stats_json()))?;
    ctx.globals().set("__tideAssetPack", api)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide3d::asset_pack::{AssetManifest, FnAssetSource, SourceError, sha256_hex};

    #[test]
    fn quickjs_asset_pack_reads_and_reports_missing_id() {
        let payload = b"hello-glb-bytes".to_vec();
        let manifest = AssetManifest::parse_json(&format!(
            "{{\"version\":1,\"entries\":[\
              {{\"id\":\"west\",\"path\":\"assets/west.glb\",\"version\":\"{}\",\"bytes\":{},\"kind\":\"model\",\"deps\":[]}},\
              {{\"id\":\"east\",\"path\":\"assets/east.glb\",\"version\":\"{}\",\"bytes\":{},\"kind\":\"model\",\"deps\":[]}}\
            ]}}",
            sha256_hex(&payload),
            payload.len(),
            sha256_hex(&payload),
            payload.len(),
        ))
        .unwrap();
        let source = FnAssetSource::new(move |rel| match rel {
            "assets/west.glb" => Ok(payload.clone()),
            _ => Err(SourceError::NotFound(rel.to_owned())),
        });
        let reader = Arc::new(AssetPackReader::new(manifest, Box::new(source)));
        let rt = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&rt).unwrap();
        context.with(|ctx| {
            bind(&ctx, Arc::clone(&reader)).unwrap();
            ctx.eval::<(), _>(
                r#"
                const m = JSON.parse(__tideAssetPack.manifestJson());
                if (m.version !== 1 || m.entries.length !== 2) throw Error('manifest');
                const w = __tideAssetPack.read('west');
                if (!(w instanceof Uint8Array) || w.byteLength !== 15) throw Error('west');
                let caught = '';
                try { __tideAssetPack.read('east'); } catch (e) { caught = String(e); }
                if (!caught.includes('TIDE_ASSET_MISSING east')) throw Error('missing: ' + caught);
                const stats = JSON.parse(__tideAssetPack.statsJson());
                if (stats.west.requests !== 1 || stats.west.bytesRead !== 15) throw Error('stats west');
                if (stats.east.failures !== 1) throw Error('stats east');
            "#,
            )
            .unwrap();
        });
    }
}
