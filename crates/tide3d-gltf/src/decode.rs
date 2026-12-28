use gltf::{Document, json::validation::Checked};
use std::{io::Cursor, sync::Arc};
use tide3d_core::Texture;

/// Validate references and byte ranges before calling the typed glTF readers.
/// Some readers assume these invariants even on malformed input.
pub(super) fn parse(bytes: &[u8]) -> Result<(Document, &[u8]), String> {
    if bytes.len() > 128 * 1024 * 1024
        || bytes.get(8..12) != Some(&(bytes.len() as u32).to_le_bytes()[..])
    {
        return Err("invalid GLB length or GLB larger than 128 MiB".into());
    }
    let glb = gltf::Glb::from_slice(bytes).map_err(|e| e.to_string())?;
    let bin_len = glb.bin.as_ref().ok_or("missing GLB BIN chunk")?.len();
    if !glb.json.len().is_multiple_of(4)
        || !bin_len.is_multiple_of(4)
        || glb.json.len() + bin_len + 28 != bytes.len()
    {
        return Err("expected exactly one aligned JSON and one BIN chunk".into());
    }
    let root = gltf::json::Root::from_slice(&glb.json).map_err(|e| e.to_string())?;
    if root.asset.version != "2.0"
        || root
            .asset
            .min_version
            .as_deref()
            .is_some_and(|v| v != "2.0")
        || !root.extensions_required.is_empty()
    {
        return Err("expected glTF 2.0 without required extensions".into());
    }
    let [buffer] = root.buffers.as_slice() else {
        return Err("expected one GLB buffer".into());
    };
    let len = usize::try_from(buffer.byte_length.0).map_err(|_| "oversize GLB buffer")?;
    if buffer.uri.is_some() || len > bin_len || bin_len - len > 3 {
        return Err("invalid or external GLB buffer".into());
    }
    let bin = &bytes[bytes.len() - bin_len..][..len];

    // gltf-json 1.4 looks up POSITION bounds before checking that index.
    for primitive in root.meshes.iter().flat_map(|m| &m.primitives) {
        if primitive
            .attributes
            .values()
            .any(|a| a.value() >= root.accessors.len())
        {
            return Err("unknown vertex accessor".into());
        }
    }
    for channel in root.animations.iter().flat_map(|a| &a.channels) {
        if channel.target.node.value() >= root.nodes.len()
            || channel.target.path == Checked::Invalid
        {
            return Err("invalid animation target".into());
        }
    }
    for image in &root.images {
        if image.uri.is_some()
            || image.buffer_view.is_none()
            || !matches!(
                image.mime_type.as_ref().map(|m| m.0.as_str()),
                Some("image/png" | "image/jpeg")
            )
        {
            return Err("only embedded PNG and JPEG images are supported".into());
        }
    }
    let doc = Document::from_json(root).map_err(|e| e.to_string())?;
    for view in doc.views() {
        if view.length() == 0
            || view
                .offset()
                .checked_add(view.length())
                .is_none_or(|end| end > len)
        {
            return Err(format!("buffer view {} outside BIN", view.index()));
        }
    }
    for a in doc.accessors() {
        if a.sparse().is_some() {
            return Err("sparse accessors are unsupported".into());
        }
        let view = a.view().ok_or("missing accessor view")?;
        let stride = view.stride().unwrap_or(a.size());
        let end = a
            .count()
            .checked_sub(1)
            .and_then(|n| n.checked_mul(stride))
            .and_then(|n| n.checked_add(a.size()))
            .and_then(|n| n.checked_add(a.offset()));
        if stride < a.size() || end.is_none_or(|v| v > view.length()) {
            return Err(format!(
                "invalid accessor {} byte range or stride",
                a.index()
            ));
        }
    }
    Ok((doc, bin))
}

/// Decode a single embedded glTF image when the scene graph belongs to a
/// different frontend. Charge RGBA storage against its remaining model budget
/// before expanding the bitstream, just as for Model::from_glb.
pub fn decode_embedded_image(
    bytes: &[u8],
    mime_type: &str,
    remaining: usize,
) -> Result<Texture, String> {
    let mut decoder = Decoder::new(&[], 0);
    decoder.remaining = decoder.remaining.min(remaining);
    decoder.decode_image(bytes, mime_type)
}

pub(super) struct Decoder<'a> {
    pub bin: &'a [u8],
    images: Vec<Option<Arc<Texture>>>,
    remaining: usize,
}

impl<'a> Decoder<'a> {
    pub fn new(bin: &'a [u8], images: usize) -> Self {
        Self {
            bin,
            images: vec![None; images],
            remaining: 256 * 1024 * 1024,
        }
    }

    // Bound repeated references to the same input range and compressed images.
    pub fn charge(&mut self, count: usize, stride: usize) -> Result<(), String> {
        self.remaining = self
            .remaining
            .checked_sub(count.saturating_mul(stride))
            .ok_or("expanded GLB resources exceed 256 MiB")?;
        Ok(())
    }

    pub fn image(&mut self, image: gltf::Image<'_>) -> Result<Arc<Texture>, String> {
        if let Some(texture) = &self.images[image.index()] {
            return Ok(texture.clone());
        }
        let gltf::image::Source::View { view, mime_type } = image.source() else {
            return Err("external image".into());
        };
        let bytes = &self.bin[view.offset()..view.offset() + view.length()];
        let texture = Arc::new(self.decode_image(bytes, mime_type)?);
        self.images[image.index()] = Some(texture.clone());
        Ok(texture)
    }

    fn decode_image(&mut self, bytes: &[u8], mime_type: &str) -> Result<Texture, String> {
        match mime_type {
            "image/jpeg" => self.jpeg(bytes),
            "image/png" => self.png(bytes),
            _ => Err("unsupported image MIME type".into()),
        }
    }

    fn jpeg(&mut self, bytes: &[u8]) -> Result<Texture, String> {
        use jpeg_decoder::PixelFormat::{L8, RGB24};
        let mut decoder = jpeg_decoder::Decoder::new(Cursor::new(bytes));
        decoder.read_info().map_err(|e| format!("JPEG: {e}"))?;
        let info = decoder.info().ok_or("missing JPEG header")?;
        let (width, height) = (u32::from(info.width), u32::from(info.height));
        if width > 4096 || height > 4096 || !matches!(info.pixel_format, L8 | RGB24) {
            return Err("expected an 8-bit grayscale or RGB JPEG up to 4096 x 4096".into());
        }
        let pixels = (width * height) as usize;
        self.charge(pixels, 4)?;
        let len = pixels * info.pixel_format.pixel_bytes();
        decoder.set_max_decoding_buffer_size(len);
        let raw = decoder.decode().map_err(|e| format!("JPEG: {e}"))?;
        if raw.len() != len {
            return Err("unexpected JPEG pixel count".into());
        }
        let rgba = if info.pixel_format == L8 {
            raw.into_iter().flat_map(|c| [c, c, c, 255]).collect()
        } else {
            raw.as_chunks::<3>()
                .0
                .iter()
                .flat_map(|c| [c[0], c[1], c[2], 255])
                .collect()
        };
        Ok(Texture {
            width,
            height,
            rgba,
        })
    }

    fn png(&mut self, bytes: &[u8]) -> Result<Texture, String> {
        let mut decoder = png::Decoder::new(Cursor::new(bytes));
        decoder.set_transformations(png::Transformations::normalize_to_color8());
        let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
        let info = reader.info();
        let (width, height) = info.size();
        if width > 4096 || height > 4096 || info.animation_control.is_some() {
            return Err("expected a static PNG up to 4096 x 4096".into());
        }
        let pixels = (width * height) as usize;
        self.charge(pixels, 4)?;
        let mut raw = vec![0; reader.output_buffer_size().ok_or("PNG too large")?];
        let frame = reader.next_frame(&mut raw).map_err(|e| e.to_string())?;
        reader.finish().map_err(|e| e.to_string())?;
        use png::ColorType::*;
        let rgba = match frame.color_type {
            Rgba => raw,
            Rgb => raw
                .as_chunks::<3>()
                .0
                .iter()
                .flat_map(|c| [c[0], c[1], c[2], 255])
                .collect(),
            Grayscale => raw.into_iter().flat_map(|c| [c, c, c, 255]).collect(),
            GrayscaleAlpha => raw
                .as_chunks::<2>()
                .0
                .iter()
                .flat_map(|c| [c[0], c[0], c[0], c[1]])
                .collect(),
            Indexed => return Err("PNG palette was not expanded".into()),
        };
        Ok(Texture {
            width,
            height,
            rgba,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A single neutral grayscale block. Both Huffman tables encode only zero.
    fn gray(width: u16) -> Vec<u8> {
        let mut data = vec![0xff, 0xd8, 0xff, 0xdb, 0, 67, 0];
        data.extend([1; 64]);
        data.extend([0xff, 0xc0, 0, 11, 8, 0, 1]);
        data.extend(width.to_be_bytes());
        data.extend([1, 1, 0x11, 0]);
        for table in [0, 0x10] {
            data.extend([0xff, 0xc4, 0, 20, table, 1]);
            data.extend([0; 16]);
        }
        data.extend([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x3f, 0xff, 0xd9]);
        data
    }

    #[test]
    fn embedded_image_budget_is_charged_in_rgba_bytes() {
        let jpeg = gray(1);
        let image = decode_embedded_image(&jpeg, "image/jpeg", 4).unwrap();
        assert_eq!(image.rgba, [128, 128, 128, 255]);
        assert!(decode_embedded_image(&jpeg, "image/jpeg", 3).is_err());
        assert!(decode_embedded_image(&jpeg, "image/png", 4).is_err());
        assert!(decode_embedded_image(&jpeg, "image/gif", 4).is_err());
    }

    #[test]
    fn jpeg_expands_luma_and_checks_limits_before_decoding() {
        let mut decoder = Decoder::new(&[], 0);
        let image = decoder.jpeg(&gray(1)).unwrap();
        assert_eq!((image.width, image.height), (1, 1));
        assert_eq!(image.rgba, [128, 128, 128, 255]);
        assert!(decoder.jpeg(&gray(4097)).unwrap_err().contains("4096"));
        assert!(decoder.jpeg(b"not jpeg").is_err());
        decoder.remaining = 3;
        assert!(decoder.jpeg(&gray(1)).unwrap_err().contains("256 MiB"));
    }
}
