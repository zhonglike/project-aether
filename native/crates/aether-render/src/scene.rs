//! 渲染场景构建：从 ECS 镜像（权威只读投影）+ 资产租约构建
//! CPU 侧渲染资源表（网格/材质/纹理/光源/相机）。
//!
//! 生命周期衔接（A3 generation 句柄）：资产网格与纹理经
//! [`SceneAssetLease`] 句柄解析；句柄失效（卸载后）具名拒绝
//! （`ASSET_STALE_HANDLE` 等 A3 码透传）并走洋红降级，
//! 绝不崩溃、绝不静默以占位冒充真实资产（G15A_DESIGN §6.1）。
//! 构建是纯函数式只读：不回写镜像、不触权威（HF-11 方向）。

use std::collections::BTreeMap;
use std::ops::{Add, Mul, Sub};

use aether_assets::{AssetHandle, AssetStore, SceneAssetLease};
use aether_core_types::Value;
use aether_ecs::{EcsMirror, EntityHandle};

use crate::material::{Color, MaterialDef, MaterialIssue};
use crate::math::{Aabb, Mat4, Vec3f};
use crate::mesh::{parse_asset_mesh, primitive_parts, MeshData, Vertex};
use crate::texture::{parse_texture, TextureData};

/// 资产缺失（场景引用了未注册/未加载资产）。
pub const ERR_ASSET_MISSING: &str = "RENDER_ASSET_MISSING";
/// 光源超出着色器容量被截断（具名记录）。
pub const ERR_LIGHT_TRUNCATED: &str = "RENDER_LIGHT_TRUNCATED";
/// 法线贴图 A4 着色器未支持（具名记录，字段保留）。
pub const ERR_NORMAL_MAP_UNSUPPORTED: &str = "RENDER_NORMAL_MAP_UNSUPPORTED";

/// 场景背景（TS three-backend 同值）。
pub const BACKGROUND_HEX: &str = "#101318";

/// 一条构建问题（具名，不中断构建）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RenderIssue {
    pub code: &'static str,
    pub entity: Option<String>,
    pub message: String,
}

/// 光源（对齐 TS Light 组件 + three-backend 强度换算）。
#[derive(Clone, Debug, PartialEq)]
pub struct LightDef {
    pub kind: LightKind,
    /// 线性 RGB（已乘 TS 强度换算：dir×2.2 / point×20 / spot×30）。
    pub color_linear: [f32; 3],
    pub position: Vec3f,
    /// 方向光/聚光方向（指向原点，TS 默认 target）。
    pub direction: Vec3f,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LightKind {
    Directional,
    Point,
    Spot,
}

/// 相机定义（场景 Camera 组件或构图公式产出）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CameraDef {
    pub eye: Vec3f,
    pub target: Vec3f,
    pub up: Vec3f,
    pub fov_y_deg: f32,
    pub near: f32,
    pub far: f32,
}

impl CameraDef {
    pub fn view_proj(&self, aspect: f32) -> Mat4 {
        Mat4::perspective(self.fov_y_deg, aspect, self.near, self.far).mul(Mat4::look_at(
            self.eye,
            self.target,
            self.up,
        ))
    }
}

/// 网格来源（报告与指纹用）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MeshSource {
    Primitive(String),
    Asset { asset_id: String, generation: u32 },
    Terrain,
    Missing,
}

/// 一条绘制项。
#[derive(Clone, Debug, PartialEq)]
pub struct DrawItem {
    pub entity: String,
    pub mesh_index: usize,
    pub source: MeshSource,
    pub material: MaterialDef,
    pub world: Mat4,
    pub cast_shadow: bool,
    pub receive_shadow: bool,
    /// 资产网格句柄（生命周期校验用；图元为 None）。
    pub asset_handle: Option<AssetHandle>,
}

/// CPU 侧渲染场景（GPU 上传的输入；设备丢失恢复的唯一重建源）。
#[derive(Clone, Debug)]
pub struct RenderScene {
    pub draws: Vec<DrawItem>,
    pub meshes: Vec<MeshData>,
    /// 纹理表：assetId → (句柄, 数据)。
    pub textures: BTreeMap<String, (AssetHandle, TextureData)>,
    /// 渲染层补载的纹理句柄（租约外）；场景销毁时经
    /// release_assets 释放，释放后句柄失效（generation+1）。
    pub owned_texture_handles: Vec<AssetHandle>,
    pub lights: Vec<LightDef>,
    pub camera: Option<CameraDef>,
    pub bounds: Aabb,
    pub background: Color,
}

/// 构建报告：问题清单 + 计数（证据与测试断言面）。
#[derive(Clone, Debug, Default)]
pub struct BuildReport {
    pub issues: Vec<RenderIssue>,
    pub material_issues: Vec<MaterialIssue>,
    pub draw_count: usize,
    pub mesh_count: usize,
    pub texture_count: usize,
    pub light_count: usize,
    pub missing_count: usize,
}

fn issue(report: &mut BuildReport, code: &'static str, entity: Option<&str>, message: String) {
    report.issues.push(RenderIssue {
        code,
        entity: entity.map(|s| s.to_string()),
        message,
    });
}

fn world_transform(mirror: &EcsMirror, handle: EntityHandle) -> Mat4 {
    let mut chain: Vec<Mat4> = Vec::new();
    let mut cur = Some(handle);
    while let Some(h) = cur {
        let t = mirror.transform(h).ok().flatten().unwrap_or_default();
        chain.push(Mat4::from_trs(
            Vec3f::new(
                t.position.x as f32,
                t.position.y as f32,
                t.position.z as f32,
            ),
            Vec3f::new(
                t.rotation.x as f32,
                t.rotation.y as f32,
                t.rotation.z as f32,
            ),
            Vec3f::new(t.scale.x as f32, t.scale.y as f32, t.scale.z as f32),
        ));
        cur = mirror.parent(h);
    }
    let mut world = Mat4::IDENTITY;
    for m in chain.iter().rev() {
        world = world.mul(*m);
    }
    world
}

fn is_visible(mirror: &EcsMirror, handle: EntityHandle) -> bool {
    let mut cur = Some(handle);
    while let Some(h) = cur {
        if let Some(Value::Bool(false)) = mirror.entity_field(h, "visible") {
            return false;
        }
        cur = mirror.parent(h);
    }
    true
}

fn resolve_texture(
    asset_id: &str,
    lease: &SceneAssetLease,
    store: &mut AssetStore,
    textures: &mut BTreeMap<String, (AssetHandle, TextureData)>,
    owned_handles: &mut Vec<AssetHandle>,
    report: &mut BuildReport,
    entity: &str,
) {
    if textures.contains_key(asset_id) {
        return;
    }
    // 材质纹理字段（mapAssetId 等）不在 A3/TS closure 的
    // ASSET_FIELDS 收集面内（A4 发现，已登记）：租约无此资产时
    // 由渲染层经 store.load 补载，句柄归 RenderScene 所有
    // （release_assets 释放），generation 语义不变。
    let handle = match lease.handle_of(asset_id) {
        Some(h) => h,
        None => match store.load(asset_id) {
            Ok(h) => {
                owned_handles.push(h);
                h
            }
            Err(e) => {
                issue(
                    report,
                    leak_code(e.code),
                    Some(entity),
                    format!("texture asset {asset_id} load rejected: {}", e.message),
                );
                return;
            }
        },
    };
    match store.bytes(handle) {
        Ok(bytes) => match parse_texture(bytes) {
            Ok(tex) => {
                textures.insert(asset_id.to_string(), (handle, tex));
            }
            Err(code) => issue(
                report,
                code,
                Some(entity),
                format!("texture asset {asset_id} rejected; white fallback"),
            ),
        },
        Err(e) => issue(
            report,
            // A3 码为 &'static str 常量集合；透传其语义名
            leak_code(e.code),
            Some(entity),
            format!("texture asset {asset_id} handle rejected: {}", e.message),
        ),
    }
}

/// A3 错误码是 &'static str 常量；此处按值映射回静态码表，
/// 未知码归一为 ASSET_MISSING（不泄漏内存、不伪造新码）。
fn leak_code(code: &str) -> &'static str {
    match code {
        "ASSET_MISSING" => aether_assets::ERR_ASSET_MISSING,
        "ASSET_HASH_MISMATCH" => aether_assets::ERR_ASSET_HASH_MISMATCH,
        "ASSET_NOT_LOADED" => aether_assets::ERR_ASSET_NOT_LOADED,
        "ASSET_STALE_HANDLE" => aether_assets::ERR_ASSET_STALE_HANDLE,
        "ASSET_LEASE_INVALID" => aether_assets::ERR_ASSET_LEASE_INVALID,
        _ => aether_assets::ERR_ASSET_MISSING,
    }
}

fn terrain_mesh(scene: &Value) -> Option<MeshData> {
    let terrain = scene.get("terrain")?;
    let grid = terrain.get("grid")?;
    let width = grid.get("width")?.as_f64()? as usize;
    let depth = grid.get("depth")?.as_f64()? as usize;
    let cell = grid.get("cellSize")?.as_f64()? as f32;
    let origin_x = grid.get("originX")?.as_f64()? as f32;
    let origin_z = grid.get("originZ")?.as_f64()? as f32;
    let tile_size = grid.get("tileSize")?.as_f64()? as usize;
    if width < 2 || depth < 2 || tile_size == 0 || width > 4096 || depth > 4096 {
        return None;
    }
    let tiles = grid.get("tiles")?.as_object()?;
    let mut heights = vec![0.0f32; width * depth];
    for (key, tile) in tiles {
        let mut it = key.split(',');
        let tx: usize = it.next()?.parse().ok()?;
        let tz: usize = it.next()?.parse().ok()?;
        let arr = tile.as_array()?;
        let tw = tile_size.min(width.saturating_sub(tx * tile_size));
        let td = tile_size.min(depth.saturating_sub(tz * tile_size));
        if arr.len() != tw * td {
            continue;
        }
        for j in 0..td {
            for i in 0..tw {
                let h = arr[j * tw + i].as_f64().unwrap_or(0.0) as f32;
                heights[(tz * tile_size + j) * width + (tx * tile_size + i)] = h;
            }
        }
    }
    let mut verts = Vec::with_capacity(width * depth);
    for j in 0..depth {
        for i in 0..width {
            let x = origin_x + i as f32 * cell;
            let z = origin_z + j as f32 * cell;
            let h = heights[j * width + i];
            let hx = heights[j * width + (i + 1).min(width - 1)]
                - heights[j * width + i.saturating_sub(1)];
            let hz = heights[(j + 1).min(depth - 1) * width + i]
                - heights[j.saturating_sub(1) * width + i];
            let n = Vec3f::new(-hx, 2.0 * cell, -hz).normalized();
            verts.push(Vertex {
                pos: [x, h, z],
                normal: [n.x, n.y, n.z],
                uv: [i as f32 / (width - 1) as f32, j as f32 / (depth - 1) as f32],
            });
        }
    }
    let mut idx = Vec::new();
    for j in 0..depth - 1 {
        for i in 0..width - 1 {
            let a = (j * width + i) as u32;
            let b = a + width as u32;
            idx.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
        }
    }
    let mut bounds = Aabb::empty();
    for v in &verts {
        bounds.expand_point(Vec3f::new(v.pos[0], v.pos[1], v.pos[2]));
    }
    Some(MeshData {
        vertices: verts,
        indices: idx,
        bounds,
    })
}

impl RenderScene {
    /// 从镜像+租约构建渲染场景。确定性：实体按 uuid 序处理，
    /// 同输入产出逐字相同的绘制表（指纹可断言）。
    pub fn build(
        mirror: &EcsMirror,
        lease: &SceneAssetLease,
        store: &mut AssetStore,
    ) -> (RenderScene, BuildReport) {
        let mut report = BuildReport::default();
        let scene_value = mirror.to_scene();
        let settings = scene_value.get("settings").cloned().unwrap_or(Value::Null);
        let materials_raw = settings.get("materials").cloned().unwrap_or(Value::Null);

        let mut meshes: Vec<MeshData> = Vec::new();
        let mut mesh_keys: BTreeMap<String, usize> = BTreeMap::new();
        let mut textures: BTreeMap<String, (AssetHandle, TextureData)> = BTreeMap::new();
        let mut owned_texture_handles: Vec<AssetHandle> = Vec::new();
        let mut draws: Vec<DrawItem> = Vec::new();
        let mut lights: Vec<LightDef> = Vec::new();
        let mut camera: Option<CameraDef> = None;
        let mut bounds = Aabb::empty();
        let mut material_cache: BTreeMap<String, MaterialDef> = BTreeMap::new();

        let get_mesh = |meshes: &mut Vec<MeshData>,
                        mesh_keys: &mut BTreeMap<String, usize>,
                        key: String,
                        make: &dyn Fn() -> MeshData|
         -> usize {
            if let Some(&i) = mesh_keys.get(&key) {
                return i;
            }
            let i = meshes.len();
            meshes.push(make());
            mesh_keys.insert(key, i);
            i
        };

        // 地形（TS terrain-mesh 对应面：高度场网格 + ground 材质近似）
        if let Some(tm) = terrain_mesh(&scene_value) {
            let mi = get_mesh(&mut meshes, &mut mesh_keys, "terrain".to_string(), &|| {
                terrain_mesh(&scene_value).expect("terrain checked")
            });
            let _ = tm;
            let mat = resolve_material("ground", &materials_raw, &mut material_cache, &mut report);
            bounds.union(meshes[mi].bounds);
            draws.push(DrawItem {
                entity: "__terrain__".to_string(),
                mesh_index: mi,
                source: MeshSource::Terrain,
                material: mat,
                world: Mat4::IDENTITY,
                cast_shadow: false,
                receive_shadow: true,
                asset_handle: None,
            });
        }

        let mut entities: Vec<(EntityHandle, String)> = mirror
            .entities()
            .into_iter()
            .map(|(h, u)| (h, u.to_string()))
            .collect();
        entities.sort_by(|a, b| a.1.cmp(&b.1));

        let mut dir_count = 0usize;
        let mut point_count = 0usize;

        for (handle, uuid) in &entities {
            let handle = *handle;
            if !is_visible(mirror, handle) {
                continue;
            }
            let world = world_transform(mirror, handle);

            if let Some(cam) = mirror.get_component(handle, "Camera") {
                if camera.is_none() {
                    let fov = cam.get("fov").and_then(|v| v.as_f64()).unwrap_or(60.0) as f32;
                    let near = cam.get("near").and_then(|v| v.as_f64()).unwrap_or(0.1) as f32;
                    let far = cam.get("far").and_then(|v| v.as_f64()).unwrap_or(1000.0) as f32;
                    let eye = world.transform_point(Vec3f::ZERO);
                    let fwd = world
                        .transform_point(Vec3f::new(0.0, 0.0, -1.0))
                        .sub(eye)
                        .normalized();
                    camera = Some(CameraDef {
                        eye,
                        target: eye.add(fwd),
                        up: Vec3f::new(0.0, 1.0, 0.0),
                        fov_y_deg: fov.clamp(1.0, 179.0),
                        near: near.max(0.001),
                        far: far.max(0.01),
                    });
                }
            }

            if let Some(light) = mirror.get_component(handle, "Light") {
                let kind_s = light
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .unwrap_or("point");
                let color = light
                    .get("color")
                    .and_then(|v| v.as_str())
                    .and_then(Color::parse_hex)
                    .unwrap_or(Color::WHITE);
                let intensity = light
                    .get("intensity")
                    .and_then(|v| v.as_f64())
                    .filter(|x| x.is_finite())
                    .unwrap_or(1.0) as f32;
                let pos = world.transform_point(Vec3f::ZERO);
                let (kind, scale) = match kind_s {
                    "directional" => (LightKind::Directional, 2.2),
                    "spot" => (LightKind::Spot, 30.0),
                    _ => (LightKind::Point, 20.0),
                };
                let accept = match kind {
                    LightKind::Directional => {
                        dir_count += 1;
                        dir_count <= 1
                    }
                    _ => {
                        point_count += 1;
                        point_count <= 4
                    }
                };
                if accept {
                    let lin = color.to_linear();
                    lights.push(LightDef {
                        kind,
                        color_linear: [
                            lin[0] * intensity * scale,
                            lin[1] * intensity * scale,
                            lin[2] * intensity * scale,
                        ],
                        position: pos,
                        direction: Vec3f::ZERO.sub(pos).normalized(),
                    });
                } else {
                    issue(
                        &mut report,
                        ERR_LIGHT_TRUNCATED,
                        Some(uuid),
                        format!("light kind {kind_s} exceeds shader capacity; truncated"),
                    );
                }
            }

            let Some(mr) = mirror.get_component(handle, "MeshRenderer") else {
                continue;
            };
            let material_name = mr
                .get("material")
                .and_then(|v| v.as_str())
                .unwrap_or("default")
                .to_string();
            let cast_shadow = mr
                .get("castShadow")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let receive_shadow = mr
                .get("receiveShadow")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let asset_id = mr
                .get("mesh")
                .and_then(|m| m.get("assetId"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            let scene_mat = resolve_material(
                &material_name,
                &materials_raw,
                &mut material_cache,
                &mut report,
            );
            // 纹理解析（base/roughness 支持；normal 具名未支持）
            if let Some(tex_id) = &scene_mat.map_asset_id {
                resolve_texture(
                    tex_id,
                    lease,
                    store,
                    &mut textures,
                    &mut owned_texture_handles,
                    &mut report,
                    uuid,
                );
            }
            if let Some(tex_id) = &scene_mat.roughness_map_asset_id {
                resolve_texture(
                    tex_id,
                    lease,
                    store,
                    &mut textures,
                    &mut owned_texture_handles,
                    &mut report,
                    uuid,
                );
            }
            if scene_mat.normal_map_asset_id.is_some() {
                issue(
                    &mut report,
                    ERR_NORMAL_MAP_UNSUPPORTED,
                    Some(uuid),
                    format!("material {material_name} normalMap preserved but not sampled in A4"),
                );
            }

            if !asset_id.is_empty() {
                // 资产网格路径（generation 句柄衔接）
                let resolved: Result<(usize, AssetHandle, u32), (&'static str, String)> =
                    match lease.handle_of(&asset_id) {
                        None => Err((
                            ERR_ASSET_MISSING,
                            format!("mesh asset {asset_id} is not in the scene lease"),
                        )),
                        Some(h) => match store.bytes(h) {
                            Ok(bytes) => match parse_asset_mesh(bytes) {
                                Ok(mesh) => {
                                    let key = format!("asset:{asset_id}#{}", h.generation());
                                    let i = get_mesh(&mut meshes, &mut mesh_keys, key, &|| {
                                        mesh.clone()
                                    });
                                    Ok((i, h, h.generation()))
                                }
                                Err(code) => {
                                    Err((code, format!("mesh asset {asset_id} rejected by parser")))
                                }
                            },
                            Err(e) => Err((
                                leak_code(e.code),
                                format!("mesh asset {asset_id} handle rejected: {}", e.message),
                            )),
                        },
                    };
                match resolved {
                    Ok((mi, h, gen)) => {
                        bounds.union(meshes[mi].bounds.transformed(world));
                        draws.push(DrawItem {
                            entity: uuid.clone(),
                            mesh_index: mi,
                            source: MeshSource::Asset {
                                asset_id: asset_id.clone(),
                                generation: gen,
                            },
                            material: scene_mat,
                            world,
                            cast_shadow,
                            receive_shadow,
                            asset_handle: Some(h),
                        });
                    }
                    Err((code, msg)) => {
                        issue(&mut report, code, Some(uuid), msg);
                        report.missing_count += 1;
                        let mi = get_mesh(
                            &mut meshes,
                            &mut mesh_keys,
                            "missing-box".to_string(),
                            &crate::mesh::box_mesh,
                        );
                        bounds.union(meshes[mi].bounds.transformed(world));
                        draws.push(DrawItem {
                            entity: uuid.clone(),
                            mesh_index: mi,
                            source: MeshSource::Missing,
                            material: MaterialDef::missing_magenta(),
                            world,
                            cast_shadow,
                            receive_shadow,
                            asset_handle: None,
                        });
                    }
                }
                continue;
            }

            // 图元路径
            let primitive = mr
                .get("primitive")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let (parts, warn) = primitive_parts(&primitive);
            if let Some(code) = warn {
                issue(
                    &mut report,
                    code,
                    Some(uuid),
                    format!("unknown primitive {primitive}; box fallback (TS parity)"),
                );
            }
            for (pi, part) in parts.into_iter().enumerate() {
                let key = format!("prim:{primitive}:{pi}");
                let mesh_clone = part.mesh.clone();
                let mi = get_mesh(&mut meshes, &mut mesh_keys, key, &|| mesh_clone.clone());
                let w = world.mul(part.local);
                bounds.union(meshes[mi].bounds.transformed(w));
                draws.push(DrawItem {
                    entity: uuid.clone(),
                    mesh_index: mi,
                    source: MeshSource::Primitive(primitive.clone()),
                    material: part.material_override.unwrap_or_else(|| scene_mat.clone()),
                    world: w,
                    cast_shadow,
                    receive_shadow,
                    asset_handle: None,
                });
            }
        }

        report.draw_count = draws.len();
        report.mesh_count = meshes.len();
        report.texture_count = textures.len();
        report.light_count = lights.len();

        (
            RenderScene {
                draws,
                meshes,
                textures,
                owned_texture_handles,
                lights,
                camera,
                bounds,
                background: Color::parse_hex(BACKGROUND_HEX).unwrap_or(Color::BLACK),
            },
            report,
        )
    }

    /// 绘制表指纹（确定性断言：同场景两跑逐字一致）。
    /// 释放渲染层补载的纹理句柄（租约内句柄归租约所有，不在此释放）。
    /// 释放后句柄失效，后续 upload/validate 以 A3 码具名拒绝。
    pub fn release_assets(&mut self, store: &mut AssetStore) {
        for handle in self.owned_texture_handles.drain(..) {
            let _ = store.release(handle);
        }
    }

    pub fn fingerprint(&self) -> String {
        let mut rows: Vec<Value> = Vec::new();
        for d in &self.draws {
            let mut m = aether_core_types::Map::new();
            m.insert("entity".into(), Value::String(d.entity.clone()));
            m.insert("source".into(), Value::String(format!("{:?}", d.source)));
            m.insert("material".into(), d.material.to_value());
            m.insert(
                "world".into(),
                Value::Array(
                    d.world
                        .0
                        .iter()
                        .map(|x| {
                            Value::Number(
                                aether_core_types::Number::from_f64(*x as f64).expect("finite"),
                            )
                        })
                        .collect(),
                ),
            );
            rows.push(Value::Object(m));
        }
        let mut root = aether_core_types::Map::new();
        root.insert("draws".into(), Value::Array(rows));
        root.insert(
            "lights".into(),
            Value::Number(aether_core_types::Number::from(self.lights.len())),
        );
        aether_core_types::state_hash(&Value::Object(root))
    }
}

fn resolve_material(
    name: &str,
    materials_raw: &Value,
    cache: &mut BTreeMap<String, MaterialDef>,
    report: &mut BuildReport,
) -> MaterialDef {
    if let Some(m) = cache.get(name) {
        return m.clone();
    }
    let raw = materials_raw.get(name);
    let def = MaterialDef::resolve(name, raw, &mut report.material_issues);
    cache.insert(name.to_string(), def.clone());
    def
}

/// 构图相机（预登记公式，TS 对照 harness 同式）：
/// bounds 中心为目标，方位 35°、仰角 25°、fov 60°。
pub fn framing_camera(bounds: Aabb) -> CameraDef {
    let center = if bounds.is_empty() {
        Vec3f::ZERO
    } else {
        bounds.center()
    };
    let radius = if bounds.is_empty() {
        1.0
    } else {
        bounds.radius().max(0.5)
    };
    let az = 35.0f32.to_radians();
    let el = 25.0f32.to_radians();
    let dir = Vec3f::new(az.sin() * el.cos(), el.sin(), az.cos() * el.cos());
    let dist = radius / (30.0f32.to_radians().tan()) * 1.15;
    CameraDef {
        eye: center.add(dir.scale(dist)),
        target: center,
        up: Vec3f::new(0.0, 1.0, 0.0),
        fov_y_deg: 60.0,
        near: (dist / 100.0).max(0.01),
        far: dist * 10.0 + 100.0,
    }
}
