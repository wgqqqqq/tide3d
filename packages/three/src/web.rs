mod commands;
use super::{Bridge, packet::PreparedScene};
use commands::Commands;
use std::{
    sync::{Arc, Mutex},
    task::{Poll, Waker},
};
use tide3d::platform::browser::{Surface, error, open};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

/// Decode short effects independently of the canvas and GPU.
#[wasm_bindgen(js_name = decodeSample)]
pub fn decode_sample(bytes: &[u8]) -> Result<Vec<f32>, JsValue> {
    tide3d::gameplay::SoundClip::from_wav(bytes)
        .map(|clip| clip.samples().to_vec())
        .map_err(error)
}

/// Fixed-step game logic. This entry point never opens a canvas or a GPU device.
#[derive(Default)]
#[wasm_bindgen]
pub struct Simulation {
    inner: tide3d::simulation::Simulation,
    scene: tide3d::scene_state::SceneState,
}

#[wasm_bindgen]
impl Simulation {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    #[wasm_bindgen(js_name = createBehaviorGraph)]
    pub fn create_behavior_graph(
        &self,
        program: &[f64],
        outputs: &[u32],
    ) -> Result<super::behavior::BehaviorGraph, JsValue> {
        super::behavior::BehaviorGraph::new(program, outputs).map_err(error)
    }

    #[wasm_bindgen(js_name = createPartition)]
    pub fn create_partition(
        &self,
        config: &[f64],
        points: &[f64],
    ) -> Result<super::partition::PartitionBatch, JsValue> {
        super::partition::PartitionBatch::new(config, points).map_err(error)
    }

    #[wasm_bindgen(js_name = compileScatter)]
    pub fn compile_scatter(&self, rows: &[f64]) -> Result<Vec<f32>, JsValue> {
        tide3d::geometry::compile_scatter(rows).map_err(error)
    }

    #[wasm_bindgen(js_name = createProxy)]
    pub fn create_proxy(&self, rows: &[f32], size: f32) -> Result<Vec<f32>, JsValue> {
        tide3d::geometry::cluster_proxy(rows, size).map_err(error)
    }

    #[wasm_bindgen(js_name = bakeForgeMaterial)]
    pub fn bake_forge_material(
        &self,
        preset: u32,
        resolution: u32,
        seed: u32,
        params: &[f32],
    ) -> Result<Vec<u8>, JsValue> {
        tide3d::forge::bake_material_packet(preset, resolution, seed, params).map_err(error)
    }

    #[wasm_bindgen(js_name = forgeCsgBoolean)]
    pub fn forge_csg_boolean(
        &self,
        op: u32,
        pos_a: &[f32],
        idx_a: &[u32],
        pos_b: &[f32],
        idx_b: &[u32],
    ) -> Result<Vec<f32>, JsValue> {
        tide3d::forge_mesh::csg_boolean(op, pos_a, idx_a, pos_b, idx_b)
            .map(|m| m.to_packet())
            .map_err(error)
    }

    #[wasm_bindgen(js_name = forgeQemSimplify)]
    pub fn forge_qem_simplify(
        &self,
        positions: &[f32],
        uvs: &[f32],
        indices: &[u32],
        target_triangles: u32,
    ) -> Result<Vec<f32>, JsValue> {
        tide3d::forge_mesh::qem_simplify(positions, uvs, indices, target_triangles as usize)
            .map(|m| m.to_packet())
            .map_err(error)
    }

    #[wasm_bindgen(js_name = forgeCompressBc7)]
    pub fn forge_compress_bc7(
        &self,
        rgba_packet: &[u8],
        resolution: u32,
    ) -> Result<Vec<u8>, JsValue> {
        tide3d::forge::compress_material_packet_bc7(rgba_packet, resolution).map_err(error)
    }

    #[wasm_bindgen(js_name = forgeDecompressBc7)]
    pub fn forge_decompress_bc7(
        &self,
        bc7_packet: &[u8],
        resolution: u32,
    ) -> Result<Vec<u8>, JsValue> {
        tide3d::forge::decompress_material_packet_bc7(bc7_packet, resolution).map_err(error)
    }

    #[wasm_bindgen(js_name = forgeEncodeKtx2Bc7)]
    pub fn forge_encode_ktx2_bc7(
        &self,
        rgba: &[u8],
        width: u32,
        height: u32,
        srgb: bool,
    ) -> Result<Vec<u8>, JsValue> {
        tide3d::forge_ktx2::encode_ktx2_bc7(rgba, width, height, srgb).map_err(error)
    }

    #[wasm_bindgen(js_name = forgeDecodeKtx2Bc7)]
    pub fn forge_decode_ktx2_bc7(&self, ktx2: &[u8]) -> Result<Vec<u8>, JsValue> {
        tide3d::forge_ktx2::decode_ktx2_bc7(ktx2)
            .map(|d| d.rgba)
            .map_err(error)
    }

    #[wasm_bindgen(js_name = createDelivery)]
    pub fn create_delivery(
        &self,
        config: &str,
        saved: &str,
    ) -> Result<super::delivery::DeliveryLedger, JsValue> {
        super::delivery::DeliveryLedger::new(config, saved).map_err(error)
    }

    #[wasm_bindgen(js_name = createTrade)]
    pub fn create_trade(
        &self,
        config: &str,
        saved: &str,
    ) -> Result<super::trade::TradeBatch, JsValue> {
        super::trade::TradeBatch::new(config, saved).map_err(error)
    }

    #[wasm_bindgen(js_name = createLogistics)]
    pub fn create_logistics(
        &self,
        count: u32,
        seed: u32,
        config: &str,
        saved: &str,
    ) -> Result<super::logistics::LogisticsBatch, JsValue> {
        super::logistics::LogisticsBatch::new(count, seed, config, saved).map_err(error)
    }

    #[wasm_bindgen(js_name = createSettlement)]
    pub fn create_settlement(
        &self,
        count: u32,
        seed: u32,
        config: &str,
        saved: &str,
    ) -> Result<super::settlement::SettlementBatch, JsValue> {
        super::settlement::SettlementBatch::new(count, seed, config, saved).map_err(error)
    }

    #[wasm_bindgen(js_name = createNetwork)]
    pub fn create_network(
        &self,
        config: &[f64],
        nodes: &[f64],
        edges: &[f64],
        agents: &[f64],
    ) -> Result<super::network::NetworkBatch, JsValue> {
        super::network::NetworkBatch::new(config, nodes, edges, agents).map_err(error)
    }

    #[wasm_bindgen(js_name = createRegions)]
    pub fn create_regions(
        &self,
        config: &[f64],
        nodes: &[f64],
        edges: &[f64],
        starts: &[f64],
        regions: &[f64],
    ) -> Result<super::network::RegionBatch, JsValue> {
        super::network::RegionBatch::new(config, nodes, edges, starts, regions).map_err(error)
    }

    #[wasm_bindgen(js_name = createFlow)]
    pub fn create_flow(
        &self,
        options: &[f64],
        agents: &[f64],
    ) -> Result<super::flow::FlowBatch, JsValue> {
        super::flow::FlowBatch::new(options, agents).map_err(error)
    }

    #[wasm_bindgen(js_name = createTraffic)]
    pub fn create_traffic(
        &self,
        options: &[f64],
        saved: &[u32],
    ) -> Result<super::traffic::TrafficBatch, JsValue> {
        super::traffic::TrafficBatch::new(options, saved).map_err(error)
    }

    #[wasm_bindgen(js_name = createCombat)]
    pub fn create_combat(&self, row: &[f64]) -> Result<super::combat::CombatBattle, JsValue> {
        super::combat::CombatBattle::new(row).map_err(error)
    }

    #[wasm_bindgen(js_name = createEncounter)]
    pub fn create_encounter(&self, row: &[f64]) -> Result<super::encounter::Duel, JsValue> {
        super::encounter::Duel::new(row).map_err(error)
    }

    #[wasm_bindgen(js_name = createSquad)]
    pub fn create_squad(&self, row: &[f64]) -> Result<super::squad::SquadBattle, JsValue> {
        super::squad::SquadBattle::new(row).map_err(error)
    }

    #[wasm_bindgen(js_name = createNavGrid)]
    pub fn create_nav_grid(
        &self,
        width: u32,
        height: u32,
    ) -> Result<super::navigation::Navigation, JsValue> {
        super::navigation::Navigation::new(width, height).map_err(error)
    }

    #[wasm_bindgen(js_name = syncScene)]
    pub fn sync_scene(&mut self, input: &[f32]) -> Result<(), JsValue> {
        self.scene
            .sync_batch(input)
            .map_err(|e| error(e.to_string()))
    }

    #[wasm_bindgen(js_name = sceneSnapshot)]
    pub fn scene_snapshot(&self) -> Vec<f32> {
        self.scene.snapshot()
    }

    pub fn raycast(&self, input: &[f32]) -> Result<Vec<f32>, JsValue> {
        self.inner
            .raycast_packet(input)
            .map_err(|e| error(e.to_string()))
    }

    #[wasm_bindgen(js_name = sweepSphere)]
    pub fn sweep_sphere(&self, input: &[f32]) -> Result<Vec<f32>, JsValue> {
        self.inner
            .sweep_sphere_packet(input)
            .map_err(|e| error(e.to_string()))
    }

    #[wasm_bindgen(js_name = overlapSphere)]
    pub fn overlap_sphere(&self, input: &[f32]) -> Result<Vec<f32>, JsValue> {
        self.inner
            .overlap_sphere_packet(input)
            .map_err(|e| error(e.to_string()))
    }

    #[wasm_bindgen(js_name = characterStates)]
    pub fn character_states(&self) -> Vec<f32> {
        self.inner.character_states_packet()
    }

    pub fn submit(&mut self, input: &[f32]) -> Result<Vec<f32>, JsValue> {
        self.inner.submit(input).map_err(|e| error(e.to_string()))
    }
}

#[wasm_bindgen]
pub struct Backend {
    surface: Surface,
    commands: Commands,
    grouped: bool,
    targets: super::targets::Targets,
    target_palette: super::materials::CameraPalette,
}

#[wasm_bindgen]
pub async fn connect(canvas: HtmlCanvasElement) -> Result<Backend, JsValue> {
    let surface = open(canvas).await?;
    let bridge = Bridge::new(&surface.device, &surface.queue);
    Ok(Backend {
        surface,
        commands: Commands::new(bridge),
        grouped: false,
        targets: Default::default(),
        target_palette: Default::default(),
    })
}

#[wasm_bindgen]
impl Backend {
    #[cfg(feature = "frame-tape")]
    pub fn pass_stats(&self) -> Vec<f64> {
        self.targets.pass_stats().map(|n| n as f64).to_vec()
    }

    /// One synchronous chain may share an encoder across an offscreen
    /// camera and adjacent shader passes. Ordinary render() calls outside a chain still submit immediately.
    pub fn group_passes(&mut self, enable: bool) -> bool {
        if !enable {
            self.commands.flush();
        }
        std::mem::replace(&mut self.grouped, enable)
    }

    /// Host scheduling probe. Affects subsequent offscreen cameras only,
    /// independently of shader grouping, nested scopes and presentation.
    pub fn defer_camera(&mut self, enabled: bool) {
        self.commands.defer_camera = enabled;
    }

    pub fn target_release(&mut self, id: u32) {
        self.target_palette.release(id);
        self.targets.release(id)
    }
    pub fn target_buffer(&mut self, id: u32, bytes: &[u8]) -> Result<(), JsValue> {
        self.targets
            .buffer(&self.surface.device, id, bytes)
            .map_err(error)
    }
    pub fn target_image(
        &mut self,
        id: u32,
        w: u32,
        h: u32,
        flags: u32,
        bytes: &[u8],
    ) -> Result<(), JsValue> {
        self.targets
            .image(
                &self.surface.device,
                &self.surface.queue,
                [id, w, h, flags],
                bytes,
            )
            .map_err(error)
    }
    /// Copy changed RGBA8 rows after any draws sampling the previous revision.
    pub fn target_image_patch(
        &mut self,
        id: u32,
        x: u32,
        y: u32,
        width: u32,
        pixels: &[u32],
    ) -> Result<(), JsValue> {
        let device = &self.surface.device;
        let encoder = self
            .commands
            .pending
            .get_or_insert_with(|| device.create_command_encoder(&Default::default()));
        let result = self.targets.patch_image(
            device,
            encoder,
            [id, x, y, width],
            bytemuck::cast_slice(pixels),
        );
        if !self.grouped || result.is_err() {
            self.commands.flush();
        }
        result.map_err(error)
    }
    pub fn target_program(&mut self, vs: &str, fs: &str, params: &[u32]) -> Result<(), JsValue> {
        self.targets
            .program(
                &self.surface.device,
                self.surface.config.format,
                vs,
                fs,
                params,
            )
            .map_err(error)
    }
    pub fn target_layer(&mut self, id: u32, commands: &[u32], data: &[f32]) -> Result<(), JsValue> {
        self.targets
            .stage_layer(
                self.commands.edit(),
                self.surface.config.format,
                id,
                commands,
                data,
            )
            .map_err(error)
    }

    pub fn target_scene(
        &mut self,
        id: u32,
        view: &[f32],
        palette: &[f32],
    ) -> Result<bool, JsValue> {
        self.commands
            .camera(&self.targets, self.grouped, id, view, palette)
            .map_err(error)?;
        Ok(true)
    }

    pub fn target_scene_materials(
        &mut self,
        id: u32,
        view: &[f32],
        base: f64,
        count: f64,
        data: &[f32],
    ) -> Result<f64, JsValue> {
        self.target_palette
            .submit(id, base, count, data, |palette| {
                self.commands
                    .camera(&self.targets, self.grouped, id, view, palette)
            })
            .map_err(error)
    }

    pub fn target_draw(
        &mut self,
        id: u32,
        w: u32,
        h: u32,
        commands: &[u32],
        data: &[f32],
    ) -> Result<bool, JsValue> {
        if id != 0 && self.grouped {
            // Targets creates independent immutable buffers and views when
            // content changes. Never reuse an encoder across camera draws.
            let device = &self.surface.device;
            let encoder = self
                .commands
                .pending
                .get_or_insert_with(|| device.create_command_encoder(&Default::default()));
            self.targets
                .encode_offscreen(device, &self.surface.queue, encoder, id, commands, data)
                .map_err(error)?;
            Ok(true)
        } else if id != 0 {
            self.targets
                .offscreen(
                    &self.surface.device,
                    &self.surface.queue,
                    id,
                    commands,
                    data,
                )
                .map_err(error)?;
            #[cfg(feature = "frame-tape")]
            super::tape::flush();
            Ok(true)
        } else {
            self.surface.resize(w, h);
            let record = |frame: tide3d::Frame<'_>| self.targets.draw(frame, id, commands, data);
            if self.commands.pending.is_none() {
                return self.surface.draw(record);
            }
            // Targets validates the entire draw before opening the canvas pass.
            // On rejection or a skipped canvas, submit the accepted prefix now.
            let result = self
                .surface
                .draw_with_passes(&mut self.commands.pending, record);
            self.commands.flush();
            result
        }
    }
    #[allow(clippy::too_many_arguments)]
    pub fn upload(
        &mut self,
        id: u32,
        vertices: &[f32],
        indices: Vec<u32>,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        map_id: u32,
        flags: u32,
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .upload_sampled(id, vertices, indices, width, height, rgba, map_id, flags)
            .map_err(error)
    }
    pub fn mip_base(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        flags: u32,
        bytes: &[u8],
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .mip_base(id, width, height, flags, bytes)
            .map_err(error)
    }
    pub fn compressed_formats(&self) -> u32 {
        self.commands.read().compressed_formats()
    }
    #[allow(clippy::too_many_arguments)]
    pub fn compressed_base(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        format_code: u32,
        srgb: bool,
        flags: u32,
        blocks: &[u8],
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .compressed_base(id, width, height, format_code, srgb, flags, blocks)
            .map_err(error)
    }
    pub fn compressed_pbr_image(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        format_code: u32,
        srgb: bool,
        blocks: &[u8],
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .compressed_pbr_image(id, width, height, format_code, srgb, blocks)
            .map_err(error)
    }
    pub fn compressed_residency(&self) -> Vec<f64> {
        self.commands.read().compressed_residency().to_vec()
    }
    pub fn environment_retain(&mut self) -> Result<u32, JsValue> {
        self.commands.edit().environment_retain().map_err(error)
    }

    pub fn environment_bind(&mut self, id: u32) -> bool {
        self.commands.edit().environment_bind(id)
    }

    pub fn environment_release(&mut self, id: u32) {
        self.commands.edit().environment_release(id);
    }

    pub fn environment_image(
        &mut self,
        width: u32,
        height: u32,
        pixels: &[u8],
        srgb: bool,
        flip_y: bool,
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .environment_image(width, height, pixels, srgb, flip_y)
            .map_err(error)
    }
    pub fn projector_image(
        &mut self,
        width: u32,
        height: u32,
        pixels: &[u8],
        srgb: bool,
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .projector_image(width, height, pixels, srgb)
            .map_err(error)
    }
    pub fn environment_sky(&mut self, inputs: &[f32], sigma: f32) -> Result<(), JsValue> {
        self.commands
            .edit()
            .environment_sky(inputs, sigma)
            .map_err(error)
    }
    pub fn environment_cube(
        &mut self,
        side: u32,
        pixels: &[u8],
        hdr: bool,
        srgb: bool,
        sigma: f32,
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .environment_cube(side, pixels, hdr, srgb, sigma)
            .map_err(error)
    }
    pub fn environment_hdr(
        &mut self,
        width: u32,
        height: u32,
        pixels: &[u8],
        flip_y: bool,
        transmission: bool,
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .environment_hdr_probe(width, height, pixels, flip_y, transmission)
            .map_err(error)
    }
    pub fn environment_light(&mut self, intensity: f32, rotation: f32) -> Result<(), JsValue> {
        self.commands
            .edit()
            .environment_light(intensity, rotation)
            .map_err(error)
    }
    pub fn pbr_image(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        pixels: &[u8],
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .pbr_image(id, width, height, pixels)
            .map_err(error)
    }
    #[allow(clippy::too_many_arguments)]
    pub fn pbr_ao(
        &mut self,
        id: u32,
        rough: u32,
        metal: u32,
        normal: u32,
        params: &[f32],
        emission: u32,
        ao: u32,
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .pbr_ao(id, rough, metal, normal, params, emission, ao)
            .map_err(error)
    }
    pub fn pbr_mips(
        &mut self,
        id: u32,
        width: u32,
        height: u32,
        pixels: &[u8],
        srgb: bool,
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .pbr_texture(id, width, height, pixels, Some(srgb))
            .map_err(error)
    }
    pub fn physical_maps(
        &mut self,
        id: u32,
        images: &[u32],
        params: &[f32],
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .physical_maps(id, images, params)
            .map_err(error)
    }
    pub fn pbr_maps(
        &mut self,
        id: u32,
        rough: u32,
        metal: u32,
        normal: u32,
        params: &[f32],
        emission: u32,
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .pbr_maps(id, rough, metal, normal, params, emission)
            .map_err(error)
    }
    pub fn shade(
        &mut self,
        id: u32,
        program: &str,
        rest: &[f32],
        uniforms: &[f32],
        pixels: &[u8],
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .shade(id, program, rest, uniforms, pixels)
            .map_err(error)
    }
    pub fn pose(&mut self, id: u32, rest: &[f32], bones: &[f32]) -> Result<(), JsValue> {
        self.commands.edit().pose(id, rest, bones).map_err(error)
    }
    pub fn update_indices(&mut self, id: u32, indices: &[u32]) -> Result<(), JsValue> {
        self.commands
            .edit()
            .update_indices(id, indices)
            .map_err(error)
    }
    pub fn residency(&self) -> Vec<f64> {
        self.commands.read().residency().to_vec()
    }
    pub fn remove(&mut self, id: u32) {
        self.commands.edit().remove(id);
    }
    pub fn sync(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        transforms: &[f32],
        colors: &[f32],
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .sync(id, slot, parent, transforms, colors)
            .map_err(error)
    }
    pub fn sync_poses(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f64],
        poses: &[u32],
        colors: &[f32],
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .sync_poses(id, slot, parent, poses, colors)
            .map_err(error)
    }
    pub fn transform_setup(
        &mut self,
        id: u32,
        program: &[f64],
        attributes: &[f64],
    ) -> Result<(), JsValue> {
        self.commands
            .edit()
            .transform_setup(id, program, attributes)
            .map_err(error)
    }
    pub fn transform_sync(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        time: f64,
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .transform_sync(id, slot, parent, time)
            .map_err(error)
    }
    pub fn create_kernel(
        &mut self,
        shader: &str,
        groups: u32,
        state: &[u32],
        data: &[u32],
        control: &[u32],
        words: u32,
    ) -> Result<WebKernel, JsValue> {
        let inner = self
            .commands
            .edit()
            .create_kernel(shader, groups, [state, data, control], words)
            .map_err(error)?;
        Ok(WebKernel { inner })
    }
    pub fn advance_kernel(&mut self, kernel: &mut WebKernel, steps: u32) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .advance_kernel(&mut kernel.inner, steps)
            .map_err(error)
    }

    pub fn run_kernel(
        &mut self,
        kernel: &mut WebKernel,
        id: u32,
        slot: u32,
        count: u32,
        steps: u32,
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .run_kernel(&mut kernel.inner, id, slot, count, steps)
            .map_err(error)
    }

    pub fn sync_autonomous(
        &mut self,
        id: u32,
        slot: u32,
        bounds: &[f32],
        values: &[f32],
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .sync_autonomous(id, slot, bounds, values)
            .map_err(error)
    }

    pub fn seek_autonomous(&mut self, id: u32, tick: u32) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .seek_autonomous(id, tick)
            .map_err(error)
    }

    pub fn sync_flow(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        flow: &super::flow::FlowBatch,
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .sync_source(id, slot, parent, flow)
            .map_err(error)
    }

    pub fn sync_network(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        network: &super::network::NetworkBatch,
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .sync_source(id, slot, parent, network)
            .map_err(error)
    }

    pub fn sync_regions(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        regions: &super::network::RegionBatch,
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .sync_regions(id, slot, parent, regions)
            .map_err(error)
    }

    pub fn sync_channel(
        &mut self,
        id: u32,
        parent: &[f32],
        transforms: &[f32],
        colors: &[f32],
    ) -> Result<usize, JsValue> {
        self.commands
            .edit()
            .sync_channel(id, parent, transforms, colors)
            .map_err(error)
    }
    pub fn prewarm_pipelines(
        &mut self,
        view: &[f32],
        palette: &[f32],
    ) -> Result<Vec<u32>, JsValue> {
        let (made, resident) = self
            .commands
            .edit()
            .prewarm_pipelines(self.surface.config.format, view, palette)
            .map_err(error)?;
        Ok(vec![made as u32, resident as u32])
    }

    pub fn frame_uploads(&self) -> Vec<f64> {
        super::frame_uploads(&self.commands.read().frame_graph())
            .map(|x| x as f64)
            .to_vec()
    }

    pub fn raster_pipeline_creations(&self) -> usize {
        self.commands.read().frame_graph().raster_pipeline_creations
    }

    pub fn raster_pipeline_count(&self) -> usize {
        self.commands.read().frame_graph().raster_pipeline_count
    }

    pub fn render(
        &mut self,
        width: u32,
        height: u32,
        view: &[f32],
        palette: &[f32],
    ) -> Result<bool, JsValue> {
        let scene = self.commands.edit();
        self.surface.resize(width, height);
        let result = self.surface.draw(|frame| scene.draw(frame, view, palette));
        scene.layer = None;
        result
    }
    /// Wait for queued work and callback delivery. This includes host latency.
    pub fn completion(&mut self) -> JsValue {
        self.commands.flush();
        wait_for_queue(&self.surface.queue)
    }

    pub fn path(&self) -> String {
        self.commands.read().path()
    }
    pub fn draws(&self) -> usize {
        self.commands.read().draws()
    }
    pub fn instances(&self) -> usize {
        self.commands.read().instances()
    }
    pub fn dispatches(&self) -> u32 {
        self.commands.read().dispatches()
    }
    pub fn adapter(&self) -> String {
        self.surface.adapter.clone()
    }
}

/// A fixed view with GPU resources retained across submissions. JavaScript
/// only supplies the packet once and controls the measurement clock.
#[wasm_bindgen]
pub struct PacketRenderer {
    surface: Surface,
    scene: PreparedScene,
}

#[wasm_bindgen(js_name = preparePacket)]
pub async fn prepare_packet(
    canvas: HtmlCanvasElement,
    bytes: Vec<u8>,
) -> Result<PacketRenderer, JsValue> {
    let surface = open(canvas).await?;
    let scene = PreparedScene::new(&surface.device, &surface.queue, &bytes).map_err(error)?;
    Ok(PacketRenderer { surface, scene })
}

#[wasm_bindgen]
impl PacketRenderer {
    pub fn draw(&mut self) -> Result<bool, JsValue> {
        self.surface.draw(|frame| self.scene.draw(frame))
    }

    /// Wait for queued work and callback delivery. This includes host latency.
    pub fn completion(&self) -> JsValue {
        wait_for_queue(&self.surface.queue)
    }

    pub fn path(&self) -> String {
        self.scene.path()
    }
    pub fn draws(&self) -> usize {
        self.scene.draws()
    }
    pub fn instances(&self) -> usize {
        self.scene.instances()
    }
    pub fn dispatches(&self) -> u32 {
        self.scene.bridge().dispatches()
    }
    pub fn adapter(&self) -> String {
        self.surface.adapter.clone()
    }
}

// Register before returning, but retain only the notification state. Holding
// a wasm-bindgen borrow of the renderer across await would reject the next
// mutable draw while compileAsync is waiting for its uploads to finish.
fn wait_for_queue(queue: &tide3d::wgpu::Queue) -> JsValue {
    let shared = Arc::new(Mutex::new((false, None::<Waker>)));
    let done = shared.clone();
    queue.on_submitted_work_done(move || {
        let waker = {
            let mut state = done.lock().unwrap();
            state.0 = true;
            state.1.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    });
    wasm_bindgen_futures::future_to_promise(async move {
        std::future::poll_fn(|cx| {
            let mut state = shared.lock().unwrap();
            if state.0 {
                return Poll::Ready(());
            }
            state.1 = Some(cx.waker().clone());
            Poll::Pending
        })
        .await;
        Ok(JsValue::UNDEFINED)
    })
    .into()
}

#[wasm_bindgen]
pub struct WebKernel {
    inner: tide3d::instance_kernel::InstanceKernel,
}
#[wasm_bindgen]
impl WebKernel {
    pub fn controls(&self, control: &[u32]) -> Result<(), JsValue> {
        self.inner.controls(control).map_err(error)
    }
    // A separate ticket avoids borrowing the kernel across await.
    pub fn ticket(&self) -> KernelTicket {
        KernelTicket {
            buffer: self.inner.copy_report(),
        }
    }
}
#[wasm_bindgen]
pub struct KernelTicket {
    buffer: tide3d::wgpu::Buffer,
}
#[wasm_bindgen]
impl KernelTicket {
    pub async fn read(self) -> Result<Vec<u32>, JsValue> {
        let slice = self.buffer.slice(..);
        let shared = Arc::new(Mutex::new((None, None::<Waker>)));
        let done = shared.clone();
        slice.map_async(tide3d::wgpu::MapMode::Read, move |result| {
            let waker = {
                let mut state = done.lock().unwrap();
                state.0 = Some(result);
                state.1.take()
            };
            if let Some(w) = waker {
                w.wake();
            }
        });
        std::future::poll_fn(|cx| {
            let mut state = shared.lock().unwrap();
            if let Some(result) = state.0.take() {
                return Poll::Ready(result);
            }
            state.1 = Some(cx.waker().clone());
            Poll::Pending
        })
        .await
        .map_err(|e| error(e.to_string()))?;
        let data =
            bytemuck::cast_slice(&slice.get_mapped_range().map_err(|e| error(e.to_string()))?)
                .to_vec();
        self.buffer.unmap();
        Ok(data)
    }
}

#[cfg(feature = "frame-tape")]
mod recording {
    use super::*;
    use crate::tape::{Player, Recorder};

    #[wasm_bindgen]
    pub struct Recording(Recorder);

    #[wasm_bindgen]
    impl Recording {
        #[wasm_bindgen(constructor)]
        pub fn begin() -> Result<Recording, JsValue> {
            Recorder::start().map(Recording).map_err(error)
        }
        pub fn cut(&mut self) -> Result<(), JsValue> {
            self.0.finish_frame().map_err(error)
        }
        pub fn prepare(self, backend: &Backend) -> Replay {
            Replay(
                self.0
                    .prepare(&backend.surface.device, &backend.surface.queue),
            )
        }
    }

    #[wasm_bindgen]
    pub struct Replay(Player);

    #[wasm_bindgen]
    impl Replay {
        pub fn totals(&self) -> Vec<f64> {
            self.0.totals().to_vec()
        }

        pub fn draw(&mut self, backend: &mut Backend) -> Result<u32, JsValue> {
            let mut count = 0;
            if !backend.surface.draw(|frame| {
                count = self.0.draw(frame)?.draws as u32;
                Ok(())
            })? {
                return Err(error("Surface did not accept the frame"));
            }
            Ok(count)
        }
    }
}
