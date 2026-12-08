//! 网格：内置图元（尺寸/分段对齐 TS `three-backend.ts`
//! `buildPrimitive`）与资产网格 JSON 格式。
//!
//! 资产网格格式（A4 登记面）：UTF-8 JSON
//! `{"positions":[[x,y,z],...],"normals":[[x,y,z],...]?,
//!   "uvs":[[u,v],...]?,"indices":[i,...]?}`。
//! glTF 等二进制格式 A4 不解码：具名拒绝
//! `RENDER_MESH_ASSET_UNSUPPORTED` 并走洋红降级（不冒充已支持）。

use crate::material::{Color, MaterialDef};
use crate::math::{Aabb, Mat4, Vec3f};
use std::ops::{Add, Sub};

/// 资产网格格式不支持/损坏。
pub const ERR_MESH_ASSET_UNSUPPORTED: &str = "RENDER_MESH_ASSET_UNSUPPORTED";
/// 未知图元名（TS 同口径回退 box；此处具名记录）。
pub const ERR_PRIMITIVE_UNKNOWN: &str = "RENDER_PRIMITIVE_UNKNOWN";

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Vertex {
    pub pos: [f32; 3],
    pub normal: [f32; 3],
    pub uv: [f32; 2],
}

#[derive(Clone, Debug, PartialEq)]
pub struct MeshData {
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
    pub bounds: Aabb,
}

impl MeshData {
    fn finish(mut vertices: Vec<Vertex>, indices: Vec<u32>) -> MeshData {
        let mut bounds = Aabb::empty();
        for v in &vertices {
            bounds.expand_point(Vec3f::new(v.pos[0], v.pos[1], v.pos[2]));
        }
        if bounds.is_empty() {
            bounds = Aabb {
                min: Vec3f::ZERO,
                max: Vec3f::ZERO,
            };
        }
        // 法线归一化（生成器已给方向；零法线回退 +Y 防 NaN）
        for v in &mut vertices {
            let n = Vec3f::new(v.normal[0], v.normal[1], v.normal[2]);
            let n = if n.length() > 1e-9 {
                n.normalized()
            } else {
                Vec3f::new(0.0, 1.0, 0.0)
            };
            v.normal = [n.x, n.y, n.z];
        }
        MeshData {
            vertices,
            indices,
            bounds,
        }
    }

    /// 顶点字节（pos3+normal3+uv2，f32 LE，步长 32B）。
    pub fn vertex_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.vertices.len() * 32);
        for v in &self.vertices {
            for x in v.pos.iter().chain(v.normal.iter()).chain(v.uv.iter()) {
                out.extend_from_slice(&x.to_le_bytes());
            }
        }
        out
    }

    pub fn index_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.indices.len() * 4);
        for i in &self.indices {
            out.extend_from_slice(&i.to_le_bytes());
        }
        out
    }
}

/// 网格部件：组合图元（tree/bush/capsule）拆为多部件，
/// 部件可带自有材质（TS keepMaterial 语义）。
#[derive(Clone, Debug, PartialEq)]
pub struct MeshPart {
    pub mesh: MeshData,
    pub local: Mat4,
    pub material_override: Option<MaterialDef>,
}

fn part(mesh: MeshData) -> MeshPart {
    MeshPart {
        mesh,
        local: Mat4::IDENTITY,
        material_override: None,
    }
}

fn part_at(mesh: MeshData, local: Mat4, mat: MaterialDef) -> MeshPart {
    MeshPart {
        mesh,
        local,
        material_override: Some(mat),
    }
}

fn solid_mat(name: &str, color: &str, roughness: f32) -> MaterialDef {
    let mut m = MaterialDef::default_for("default");
    m.name = name.to_string();
    m.base_color = Color::parse_hex(color).unwrap_or(Color::WHITE);
    m.roughness = roughness;
    m
}

/// 单位盒（1×1×1，中心原点；24 顶点面法线）。
pub fn box_mesh() -> MeshData {
    let faces: [([f32; 3], [[f32; 3]; 4]); 6] = [
        (
            [1.0, 0.0, 0.0],
            [
                [0.5, -0.5, 0.5],
                [0.5, -0.5, -0.5],
                [0.5, 0.5, -0.5],
                [0.5, 0.5, 0.5],
            ],
        ),
        (
            [-1.0, 0.0, 0.0],
            [
                [-0.5, -0.5, -0.5],
                [-0.5, -0.5, 0.5],
                [-0.5, 0.5, 0.5],
                [-0.5, 0.5, -0.5],
            ],
        ),
        (
            [0.0, 1.0, 0.0],
            [
                [-0.5, 0.5, 0.5],
                [0.5, 0.5, 0.5],
                [0.5, 0.5, -0.5],
                [-0.5, 0.5, -0.5],
            ],
        ),
        (
            [0.0, -1.0, 0.0],
            [
                [-0.5, -0.5, -0.5],
                [0.5, -0.5, -0.5],
                [0.5, -0.5, 0.5],
                [-0.5, -0.5, 0.5],
            ],
        ),
        (
            [0.0, 0.0, 1.0],
            [
                [-0.5, -0.5, 0.5],
                [0.5, -0.5, 0.5],
                [0.5, 0.5, 0.5],
                [-0.5, 0.5, 0.5],
            ],
        ),
        (
            [0.0, 0.0, -1.0],
            [
                [0.5, -0.5, -0.5],
                [-0.5, -0.5, -0.5],
                [-0.5, 0.5, -0.5],
                [0.5, 0.5, -0.5],
            ],
        ),
    ];
    let uvs = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
    let mut verts = Vec::new();
    let mut idx = Vec::new();
    for (fi, (n, corners)) in faces.iter().enumerate() {
        let base = (fi * 4) as u32;
        for (ci, c) in corners.iter().enumerate() {
            verts.push(Vertex {
                pos: *c,
                normal: *n,
                uv: uvs[ci],
            });
        }
        idx.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    MeshData::finish(verts, idx)
}

/// XY 平面（1×1，面向 +Z；VN 四边形/纹理面用，渲染内部图元）。
pub fn plane_mesh() -> MeshData {
    let verts = vec![
        Vertex {
            pos: [-0.5, -0.5, 0.0],
            normal: [0.0, 0.0, 1.0],
            uv: [0.0, 1.0],
        },
        Vertex {
            pos: [0.5, -0.5, 0.0],
            normal: [0.0, 0.0, 1.0],
            uv: [1.0, 1.0],
        },
        Vertex {
            pos: [0.5, 0.5, 0.0],
            normal: [0.0, 0.0, 1.0],
            uv: [1.0, 0.0],
        },
        Vertex {
            pos: [-0.5, 0.5, 0.0],
            normal: [0.0, 0.0, 1.0],
            uv: [0.0, 0.0],
        },
    ];
    MeshData::finish(verts, vec![0, 1, 2, 0, 2, 3])
}

/// UV 球（TS SphereGeometry(r, w, h) 对齐）。
pub fn sphere_mesh(radius: f32, width_seg: u32, height_seg: u32) -> MeshData {
    let mut verts = Vec::new();
    let mut idx = Vec::new();
    for iy in 0..=height_seg {
        let v = iy as f32 / height_seg as f32;
        let phi = v * std::f32::consts::PI;
        for ix in 0..=width_seg {
            let u = ix as f32 / width_seg as f32;
            let theta = u * std::f32::consts::TAU;
            let p = Vec3f::new(
                -radius * theta.cos() * phi.sin(),
                radius * phi.cos(),
                radius * theta.sin() * phi.sin(),
            );
            let n = p.normalized();
            verts.push(Vertex {
                pos: [p.x, p.y, p.z],
                normal: [n.x, n.y, n.z],
                uv: [u, 1.0 - v],
            });
        }
    }
    let w = width_seg + 1;
    for iy in 0..height_seg {
        for ix in 0..width_seg {
            let a = iy * w + ix;
            let b = a + w;
            idx.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
        }
    }
    MeshData::finish(verts, idx)
}

/// 圆柱/圆锥侧面+顶底盖（TS CylinderGeometry/ConeGeometry 对齐：
/// 锥为 top radius 0）。
pub fn cylinder_mesh(r_top: f32, r_bottom: f32, height: f32, radial_seg: u32) -> MeshData {
    let mut verts = Vec::new();
    let mut idx = Vec::new();
    let hh = height * 0.5;
    // 侧面
    for iy in 0..=1u32 {
        let (r, y) = if iy == 0 {
            (r_bottom, -hh)
        } else {
            (r_top, hh)
        };
        for ix in 0..=radial_seg {
            let theta = ix as f32 / radial_seg as f32 * std::f32::consts::TAU;
            let (s, c) = theta.sin_cos();
            // 侧面法线（含锥度倾斜近似）
            let slope = (r_bottom - r_top) / height.max(1e-6);
            let n = Vec3f::new(s, slope, c).normalized();
            verts.push(Vertex {
                pos: [r * s, y, r * c],
                normal: [n.x, n.y, n.z],
                uv: [ix as f32 / radial_seg as f32, iy as f32],
            });
        }
    }
    let w = radial_seg + 1;
    for ix in 0..radial_seg {
        let a = ix;
        let b = ix + w;
        idx.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
    }
    // 顶盖（r_top>0 时）与底盖：扇形
    let cap = |verts: &mut Vec<Vertex>, idx: &mut Vec<u32>, r: f32, y: f32, up: bool| {
        if r <= 0.0 {
            return;
        }
        let center = verts.len() as u32;
        verts.push(Vertex {
            pos: [0.0, y, 0.0],
            normal: [0.0, if up { 1.0 } else { -1.0 }, 0.0],
            uv: [0.5, 0.5],
        });
        for ix in 0..=radial_seg {
            let theta = ix as f32 / radial_seg as f32 * std::f32::consts::TAU;
            let (s, c) = theta.sin_cos();
            verts.push(Vertex {
                pos: [r * s, y, r * c],
                normal: [0.0, if up { 1.0 } else { -1.0 }, 0.0],
                uv: [0.5 + 0.5 * s, 0.5 + 0.5 * c],
            });
        }
        for ix in 0..radial_seg {
            let a = center + 1 + ix;
            if up {
                idx.extend_from_slice(&[center, a + 1, a]);
            } else {
                idx.extend_from_slice(&[center, a, a + 1]);
            }
        }
    };
    cap(&mut verts, &mut idx, r_top, hh, true);
    cap(&mut verts, &mut idx, r_bottom, -hh, false);
    MeshData::finish(verts, idx)
}

/// 八面体水晶（TS OctahedronGeometry(0.4) 缩放 (0.7,1.5,0.7)）。
pub fn crystal_mesh() -> MeshData {
    let top = [0.0, 0.6, 0.0];
    let bottom = [0.0, -0.6, 0.0];
    let ring = [
        [0.28, 0.0, 0.0],
        [0.0, 0.0, 0.28],
        [-0.28, 0.0, 0.0],
        [0.0, 0.0, -0.28],
    ];
    let mut verts = Vec::new();
    let mut idx = Vec::new();
    let tri =
        |verts: &mut Vec<Vertex>, idx: &mut Vec<u32>, a: [f32; 3], b: [f32; 3], c: [f32; 3]| {
            let va = Vec3f::new(a[0], a[1], a[2]);
            let vb = Vec3f::new(b[0], b[1], b[2]);
            let vc = Vec3f::new(c[0], c[1], c[2]);
            let n = vb.sub(va).cross(vc.sub(va)).normalized();
            let base = verts.len() as u32;
            for p in [a, b, c] {
                verts.push(Vertex {
                    pos: p,
                    normal: [n.x, n.y, n.z],
                    uv: [0.5, 0.5],
                });
            }
            idx.extend_from_slice(&[base, base + 1, base + 2]);
        };
    for i in 0..4 {
        let a = ring[i];
        let b = ring[(i + 1) % 4];
        tri(&mut verts, &mut idx, top, b, a);
        tri(&mut verts, &mut idx, bottom, a, b);
    }
    MeshData::finish(verts, idx)
}

/// 岩石：二十面体细分 1 次 + TS 同式正弦位移，面法线。
pub fn rock_mesh() -> MeshData {
    let t = (1.0 + 5.0f32.sqrt()) / 2.0;
    let mut base: Vec<Vec3f> = [
        (-1.0, t, 0.0),
        (1.0, t, 0.0),
        (-1.0, -t, 0.0),
        (1.0, -t, 0.0),
        (0.0, -1.0, t),
        (0.0, 1.0, t),
        (0.0, -1.0, -t),
        (0.0, 1.0, -t),
        (t, 0.0, -1.0),
        (t, 0.0, 1.0),
        (-t, 0.0, -1.0),
        (-t, 0.0, 1.0),
    ]
    .iter()
    .map(|(x, y, z)| Vec3f::new(*x, *y, *z).normalized().scale(0.6))
    .collect();
    let faces: [[usize; 3]; 20] = [
        [0, 11, 5],
        [0, 5, 1],
        [0, 1, 7],
        [0, 7, 10],
        [0, 10, 11],
        [1, 5, 9],
        [5, 11, 4],
        [11, 10, 2],
        [10, 7, 6],
        [7, 1, 8],
        [3, 9, 4],
        [3, 4, 2],
        [3, 2, 6],
        [3, 6, 8],
        [3, 8, 9],
        [4, 9, 5],
        [2, 4, 11],
        [6, 2, 10],
        [8, 6, 7],
        [9, 8, 1],
    ];
    let displace = |p: Vec3f| -> Vec3f {
        let n = 1.0 + 0.22 * (p.x * 12.9 + p.y * 7.7 + p.z * 5.3).sin();
        Vec3f::new(p.x * n, p.y * n * 0.8, p.z * n)
    };
    let mut tris: Vec<[Vec3f; 3]> = Vec::new();
    for f in faces {
        let (a, b, c) = (base[f[0]], base[f[1]], base[f[2]]);
        let ab = a.add(b).normalized().scale(0.6);
        let bc = b.add(c).normalized().scale(0.6);
        let ca = c.add(a).normalized().scale(0.6);
        tris.push([a, ab, ca]);
        tris.push([ab, b, bc]);
        tris.push([ca, bc, c]);
        tris.push([ab, bc, ca]);
    }
    base.clear();
    let mut verts = Vec::new();
    let mut idx = Vec::new();
    for t3 in tris {
        let (a, b, c) = (displace(t3[0]), displace(t3[1]), displace(t3[2]));
        let n = b.sub(a).cross(c.sub(a)).normalized();
        let base_i = verts.len() as u32;
        for p in [a, b, c] {
            verts.push(Vertex {
                pos: [p.x, p.y, p.z],
                normal: [n.x, n.y, n.z],
                uv: [0.5, 0.5],
            });
        }
        idx.extend_from_slice(&[base_i, base_i + 1, base_i + 2]);
    }
    MeshData::finish(verts, idx)
}

/// 胶囊（TS CapsuleGeometry(r, length) 近似：圆柱+两半球纬线圈）。
pub fn capsule_mesh(radius: f32, length: f32, radial_seg: u32) -> MeshData {
    let mut verts = Vec::new();
    let mut idx = Vec::new();
    let half = length * 0.5;
    let rings: Vec<(f32, f32)> = {
        let mut r = Vec::new();
        let cap_steps = 6;
        for i in 0..=cap_steps {
            let a = -std::f32::consts::FRAC_PI_2
                + (i as f32 / cap_steps as f32) * std::f32::consts::FRAC_PI_2;
            r.push((radius * a.cos(), -half + radius * a.sin()));
        }
        for i in 1..=cap_steps {
            let a = (i as f32 / cap_steps as f32) * std::f32::consts::FRAC_PI_2;
            r.push((radius * a.cos(), half + radius * a.sin()));
        }
        r
    };
    for (ri, (r, y)) in rings.iter().enumerate() {
        for ix in 0..=radial_seg {
            let theta = ix as f32 / radial_seg as f32 * std::f32::consts::TAU;
            let (s, c) = theta.sin_cos();
            let p = Vec3f::new(r * s, *y, r * c);
            // 法线：相对最近球心方向
            let center_y = y.clamp(-half, half);
            let n = p.sub(Vec3f::new(0.0, center_y, 0.0)).normalized();
            verts.push(Vertex {
                pos: [p.x, p.y, p.z],
                normal: [n.x, n.y, n.z],
                uv: [
                    ix as f32 / radial_seg as f32,
                    ri as f32 / (rings.len() - 1) as f32,
                ],
            });
        }
    }
    let w = radial_seg + 1;
    for ri in 0..rings.len() - 1 {
        for ix in 0..radial_seg {
            let a = (ri as u32) * w + ix;
            let b = a + w;
            idx.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
        }
    }
    MeshData::finish(verts, idx)
}

/// 内置图元部件表（kind 对齐 TS buildPrimitive；未知 kind 回退
/// box 并返回具名警告码）。
pub fn primitive_parts(kind: &str) -> (Vec<MeshPart>, Option<&'static str>) {
    match kind {
        "" | "box" => (vec![part(box_mesh())], None),
        "plane" => (vec![part(plane_mesh())], None),
        "sphere" => (vec![part(sphere_mesh(0.5, 20, 14))], None),
        "cone" => (vec![part(cylinder_mesh(0.0, 0.5, 1.0, 16))], None),
        "cylinder" => (vec![part(cylinder_mesh(0.5, 0.5, 1.0, 16))], None),
        "rock" => (vec![part(rock_mesh())], None),
        "crystal" => {
            let mut m = solid_mat("crystal-builtin", "#7fd4ff", 0.15);
            m.metalness = 0.1;
            m.emissive = Color::parse_hex("#1c5f86").unwrap_or(Color::BLACK);
            m.emissive_intensity = 0.7;
            m.opacity = 0.92;
            (
                vec![MeshPart {
                    mesh: crystal_mesh(),
                    local: Mat4::IDENTITY,
                    material_override: Some(m),
                }],
                None,
            )
        }
        "tree" => {
            let trunk = solid_mat("tree-trunk", "#5a4030", 0.95);
            let leaf = solid_mat("tree-leaf", "#2f6b2f", 0.9);
            (
                vec![
                    part_at(
                        cylinder_mesh(0.09, 0.14, 1.1, 8),
                        Mat4::translation(Vec3f::new(0.0, 0.55, 0.0)),
                        trunk,
                    ),
                    part_at(
                        cylinder_mesh(0.0, 0.85, 1.7, 10),
                        Mat4::translation(Vec3f::new(0.0, 1.7, 0.0)),
                        leaf.clone(),
                    ),
                    part_at(
                        cylinder_mesh(0.0, 0.6, 1.3, 10),
                        Mat4::translation(Vec3f::new(0.0, 2.6, 0.0)),
                        leaf,
                    ),
                ],
                None,
            )
        }
        "bush" => {
            let leaf = solid_mat("bush-leaf", "#3d7a35", 0.9);
            (
                vec![
                    part_at(
                        sphere_mesh(0.45, 12, 9),
                        Mat4::translation(Vec3f::new(0.0, 0.35, 0.0)),
                        leaf.clone(),
                    ),
                    part_at(
                        sphere_mesh(0.32, 12, 9),
                        Mat4::translation(Vec3f::new(0.3, 0.5, 0.15)),
                        leaf,
                    ),
                ],
                None,
            )
        }
        "capsule" => {
            let body = solid_mat("capsule-body", "#2e5f8a", 0.75);
            let head = solid_mat("capsule-head", "#e8c39e", 0.7);
            (
                vec![
                    part_at(
                        capsule_mesh(0.32, 0.85, 14),
                        Mat4::translation(Vec3f::new(0.0, 0.05, 0.0)),
                        body,
                    ),
                    part_at(
                        sphere_mesh(0.21, 16, 12),
                        Mat4::translation(Vec3f::new(0.0, 0.82, 0.0)),
                        head,
                    ),
                ],
                None,
            )
        }
        _ => (vec![part(box_mesh())], Some(ERR_PRIMITIVE_UNKNOWN)),
    }
}

/// 解析资产网格 JSON 字节。失败返回具名码（调用方走洋红降级）。
pub fn parse_asset_mesh(bytes: &[u8]) -> Result<MeshData, &'static str> {
    let text = std::str::from_utf8(bytes).map_err(|_| ERR_MESH_ASSET_UNSUPPORTED)?;
    let v = aether_core_types::parse_json(text).map_err(|_| ERR_MESH_ASSET_UNSUPPORTED)?;
    let obj = v.as_object().ok_or(ERR_MESH_ASSET_UNSUPPORTED)?;
    let positions = obj
        .get("positions")
        .and_then(|p| p.as_array())
        .ok_or(ERR_MESH_ASSET_UNSUPPORTED)?;
    if positions.is_empty() || positions.len() > 4_000_000 {
        return Err(ERR_MESH_ASSET_UNSUPPORTED);
    }
    let vec3s = |key: &str| -> Option<Vec<[f32; 3]>> {
        let arr = obj.get(key)?.as_array()?;
        let mut out = Vec::with_capacity(arr.len());
        for item in arr {
            let c = item.as_array()?;
            if c.len() != 3 {
                return None;
            }
            out.push([
                c[0].as_f64()? as f32,
                c[1].as_f64()? as f32,
                c[2].as_f64()? as f32,
            ]);
        }
        Some(out)
    };
    let pos = vec3s("positions").ok_or(ERR_MESH_ASSET_UNSUPPORTED)?;
    let normals = vec3s("normals");
    let uvs: Option<Vec<[f32; 2]>> = obj.get("uvs").and_then(|u| u.as_array()).map(|arr| {
        arr.iter()
            .filter_map(|item| {
                let c = item.as_array()?;
                if c.len() != 2 {
                    return None;
                }
                Some([c[0].as_f64()? as f32, c[1].as_f64()? as f32])
            })
            .collect()
    });
    let indices: Vec<u32> = match obj.get("indices").and_then(|i| i.as_array()) {
        Some(arr) => {
            let mut out = Vec::with_capacity(arr.len());
            for i in arr {
                let n = i.as_f64().ok_or(ERR_MESH_ASSET_UNSUPPORTED)?;
                if n < 0.0 || n as usize >= pos.len() {
                    return Err(ERR_MESH_ASSET_UNSUPPORTED);
                }
                out.push(n as u32);
            }
            out
        }
        None => (0..pos.len() as u32).collect(),
    };
    if !indices.len().is_multiple_of(3) {
        return Err(ERR_MESH_ASSET_UNSUPPORTED);
    }
    // 法线缺失时按面累加平滑法线
    let computed_normals: Vec<[f32; 3]> = match &normals {
        Some(n) if n.len() == pos.len() => n.clone(),
        _ => {
            let mut acc = vec![Vec3f::ZERO; pos.len()];
            for t in indices.as_chunks::<3>().0 {
                let a = Vec3f::new(
                    pos[t[0] as usize][0],
                    pos[t[0] as usize][1],
                    pos[t[0] as usize][2],
                );
                let b = Vec3f::new(
                    pos[t[1] as usize][0],
                    pos[t[1] as usize][1],
                    pos[t[1] as usize][2],
                );
                let c = Vec3f::new(
                    pos[t[2] as usize][0],
                    pos[t[2] as usize][1],
                    pos[t[2] as usize][2],
                );
                let n = b.sub(a).cross(c.sub(a));
                for &i in t {
                    acc[i as usize] = acc[i as usize].add(n);
                }
            }
            acc.iter()
                .map(|n| {
                    let n = n.normalized();
                    [n.x, n.y, n.z]
                })
                .collect()
        }
    };
    let verts: Vec<Vertex> = pos
        .iter()
        .enumerate()
        .map(|(i, p)| Vertex {
            pos: *p,
            normal: computed_normals[i],
            uv: uvs
                .as_ref()
                .and_then(|u| u.get(i).copied())
                .unwrap_or([0.0, 0.0]),
        })
        .collect();
    Ok(MeshData::finish(verts, indices))
}
