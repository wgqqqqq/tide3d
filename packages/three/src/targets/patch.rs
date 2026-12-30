use super::{Format, Result, Targets, gpu};

impl Targets {
    /// Update a single-level sampled RGBA8 image. Bindings refer to the same
    /// texture before and after the copy. Queue writes would run *before*
    /// earlier draws in this encoder, so the copy must be an ordered command.
    pub fn patch_image(
        &self,
        device: &gpu::Device,
        encoder: &mut gpu::CommandEncoder,
        [id, x, y, width]: [u32; 4],
        data: &[u8],
    ) -> Result<()> {
        let image = self.images.get(&id).ok_or("Missing texture")?;
        let texture = image.view.texture();
        if image.target
            || texture.mip_level_count() != 1
            || !matches!(image.format, Format::Rgba8Unorm | Format::Rgba8UnormSrgb)
            || width == 0
            || x.checked_add(width).is_none_or(|end| end > image.size.0)
        {
            return Err("Invalid pixel patch destination".into());
        }
        let row = width * 4;
        let height =
            u32::try_from(data.len() / row as usize).map_err(|_| "Oversized pixel patch")?;
        if height == 0
            || !data.len().is_multiple_of(row as usize)
            || y.checked_add(height).is_none_or(|end| end > image.size.1)
        {
            return Err("Invalid pixel patch rows".into());
        }
        let stride = row.next_multiple_of(gpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let size = u64::from(stride) * u64::from(height);
        if size > device.limits().max_buffer_size {
            return Err("Oversized pixel patch".into());
        }
        #[cfg(feature = "frame-tape")]
        crate::tape::record(|| crate::tape::Op::Patch([id, x, y, width], data.to_vec()));
        let staging = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("sampled texture patch"),
            size,
            usage: gpu::BufferUsages::COPY_SRC,
            mapped_at_creation: true,
        });
        {
            let mut mapped = staging
                .slice(..)
                .get_mapped_range_mut()
                .map_err(|_| "Cannot map pixel patch")?;
            for (i, src) in data.chunks_exact(row as usize).enumerate() {
                let offset = i * stride as usize;
                mapped
                    .slice(offset..offset + src.len())
                    .copy_from_slice(src);
            }
        }
        staging.unmap();
        encoder.copy_buffer_to_texture(
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(stride),
                    rows_per_image: None,
                },
            },
            gpu::TexelCopyTextureInfo {
                texture,
                mip_level: 0,
                origin: gpu::Origin3d { x, y, z: 0 },
                aspect: gpu::TextureAspect::All,
            },
            gpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
        Ok(())
    }
}
