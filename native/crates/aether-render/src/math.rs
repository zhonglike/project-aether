//! 渲染数学（f32，列主序 Mat4）。呈现层专用：不回写权威，
//! 精度口径为渲染近似（权威状态仍为 f64 场景数据）。

use std::ops::{Add, Mul, Sub};
/// 三维向量（f32）。
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Vec3f {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl std::ops::Add for Vec3f {
    type Output = Vec3f;
    fn add(self, o: Vec3f) -> Vec3f {
        Vec3f::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
}

impl std::ops::Sub for Vec3f {
    type Output = Vec3f;
    fn sub(self, o: Vec3f) -> Vec3f {
        Vec3f::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
}

impl std::ops::Mul for Mat4 {
    type Output = Mat4;
    fn mul(self, o: Mat4) -> Mat4 {
        let a = self.0;
        let b = o.0;
        let mut r = [0.0f32; 16];
        for c in 0..4 {
            for row in 0..4 {
                let mut s = 0.0;
                for k in 0..4 {
                    s += a[k * 4 + row] * b[c * 4 + k];
                }
                r[c * 4 + row] = s;
            }
        }
        Mat4(r)
    }
}

impl Vec3f {
    pub const ZERO: Vec3f = Vec3f {
        x: 0.0,
        y: 0.0,
        z: 0.0,
    };
    pub fn new(x: f32, y: f32, z: f32) -> Self {
        Vec3f { x, y, z }
    }
    pub fn scale(self, s: f32) -> Vec3f {
        Vec3f::new(self.x * s, self.y * s, self.z * s)
    }
    pub fn dot(self, o: Vec3f) -> f32 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    pub fn cross(self, o: Vec3f) -> Vec3f {
        Vec3f::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }
    pub fn length(self) -> f32 {
        self.dot(self).sqrt()
    }
    pub fn normalized(self) -> Vec3f {
        let l = self.length();
        if l > 1e-9 {
            self.scale(1.0 / l)
        } else {
            Vec3f::ZERO
        }
    }
    pub fn min(self, o: Vec3f) -> Vec3f {
        Vec3f::new(self.x.min(o.x), self.y.min(o.y), self.z.min(o.z))
    }
    pub fn max(self, o: Vec3f) -> Vec3f {
        Vec3f::new(self.x.max(o.x), self.y.max(o.y), self.z.max(o.z))
    }
}

/// 列主序 4×4 矩阵（WGSL mat4x4 同布局）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mat4(pub [f32; 16]);

impl Mat4 {
    pub const IDENTITY: Mat4 = Mat4([
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
    ]);

    pub fn transform_point(self, p: Vec3f) -> Vec3f {
        let m = self.0;
        Vec3f::new(
            m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
            m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
            m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
        )
    }

    pub fn translation(t: Vec3f) -> Mat4 {
        let mut m = Mat4::IDENTITY;
        m.0[12] = t.x;
        m.0[13] = t.y;
        m.0[14] = t.z;
        m
    }

    pub fn scaling(s: Vec3f) -> Mat4 {
        let mut m = Mat4::IDENTITY;
        m.0[0] = s.x;
        m.0[5] = s.y;
        m.0[10] = s.z;
        m
    }

    fn rot_x(rad: f32) -> Mat4 {
        let (s, c) = rad.sin_cos();
        let mut m = Mat4::IDENTITY;
        m.0[5] = c;
        m.0[6] = s;
        m.0[9] = -s;
        m.0[10] = c;
        m
    }
    fn rot_y(rad: f32) -> Mat4 {
        let (s, c) = rad.sin_cos();
        let mut m = Mat4::IDENTITY;
        m.0[0] = c;
        m.0[2] = -s;
        m.0[8] = s;
        m.0[10] = c;
        m
    }
    fn rot_z(rad: f32) -> Mat4 {
        let (s, c) = rad.sin_cos();
        let mut m = Mat4::IDENTITY;
        m.0[0] = c;
        m.0[1] = s;
        m.0[4] = -s;
        m.0[5] = c;
        m
    }

    /// TRS 合成：欧拉角为度，序与 Three.js 默认 'XYZ' 对齐
    /// （R = Rx·Ry·Rz，先绕 Z 再 Y 再 X 施加于向量）。
    pub fn from_trs(pos: Vec3f, euler_deg: Vec3f, scale: Vec3f) -> Mat4 {
        let rx = Mat4::rot_x(euler_deg.x.to_radians());
        let ry = Mat4::rot_y(euler_deg.y.to_radians());
        let rz = Mat4::rot_z(euler_deg.z.to_radians());
        Mat4::translation(pos)
            .mul(rx)
            .mul(ry)
            .mul(rz)
            .mul(Mat4::scaling(scale))
    }

    /// 右手 look-at 视图矩阵（相机看向 -Z，WebGPU/Three 同约）。
    pub fn look_at(eye: Vec3f, target: Vec3f, up: Vec3f) -> Mat4 {
        let f = target.sub(eye).normalized();
        let s = f.cross(up).normalized();
        let u = s.cross(f);
        Mat4([
            s.x,
            u.x,
            -f.x,
            0.0,
            s.y,
            u.y,
            -f.y,
            0.0,
            s.z,
            u.z,
            -f.z,
            0.0,
            -s.dot(eye),
            -u.dot(eye),
            f.dot(eye),
            1.0,
        ])
    }

    /// WebGPU 透视投影（NDC z∈[0,1]）。
    pub fn perspective(fov_y_deg: f32, aspect: f32, near: f32, far: f32) -> Mat4 {
        let f = 1.0 / (fov_y_deg.to_radians() * 0.5).tan();
        let mut m = Mat4([0.0; 16]);
        m.0[0] = f / aspect;
        m.0[5] = f;
        m.0[10] = far / (near - far);
        m.0[11] = -1.0;
        m.0[14] = (far * near) / (near - far);
        m
    }

    /// WebGPU 正交投影（NDC z∈[0,1]，阴影相机用）。
    pub fn ortho(left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) -> Mat4 {
        let mut m = Mat4::IDENTITY;
        m.0[0] = 2.0 / (right - left);
        m.0[5] = 2.0 / (top - bottom);
        m.0[10] = 1.0 / (near - far);
        m.0[12] = -(right + left) / (right - left);
        m.0[13] = -(top + bottom) / (top - bottom);
        m.0[14] = near / (near - far);
        m
    }

    /// 法线矩阵（模型矩阵左上 3×3 的逆转置；奇异时退回单位阵）。
    pub fn normal_matrix(self) -> [f32; 12] {
        let m = self.0;
        // 3x3 按列取
        let (a, b, c) = (m[0], m[4], m[8]);
        let (d, e, f) = (m[1], m[5], m[9]);
        let (g, h, i) = (m[2], m[6], m[10]);
        let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
        if det.abs() < 1e-12 {
            return [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        }
        let inv = 1.0 / det;
        // 逆矩阵（行主序计算后转置输出列主序 vec3x3 填充）
        let i00 = (e * i - f * h) * inv;
        let i01 = (c * h - b * i) * inv;
        let i02 = (b * f - c * e) * inv;
        let i10 = (f * g - d * i) * inv;
        let i11 = (a * i - c * g) * inv;
        let i12 = (c * d - a * f) * inv;
        let i20 = (d * h - e * g) * inv;
        let i21 = (b * g - a * h) * inv;
        let i22 = (a * e - b * d) * inv;
        // 逆转置：第 c 列 = 逆的第 c 行
        [i00, i10, i20, 0.0, i01, i11, i21, 0.0, i02, i12, i22, 0.0]
    }
}

/// 轴对齐包围盒。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Aabb {
    pub min: Vec3f,
    pub max: Vec3f,
}

impl Aabb {
    pub fn empty() -> Aabb {
        Aabb {
            min: Vec3f::new(f32::INFINITY, f32::INFINITY, f32::INFINITY),
            max: Vec3f::new(f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY),
        }
    }
    pub fn is_empty(self) -> bool {
        self.min.x > self.max.x
    }
    pub fn expand_point(&mut self, p: Vec3f) {
        self.min = self.min.min(p);
        self.max = self.max.max(p);
    }
    pub fn union(&mut self, o: Aabb) {
        if o.is_empty() {
            return;
        }
        self.expand_point(o.min);
        self.expand_point(o.max);
    }
    pub fn center(self) -> Vec3f {
        self.min.add(self.max).scale(0.5)
    }
    pub fn radius(self) -> f32 {
        self.max.sub(self.min).length() * 0.5
    }
    /// 变换 8 角点后重算 AABB。
    pub fn transformed(self, m: Mat4) -> Aabb {
        let mut out = Aabb::empty();
        for i in 0..8 {
            let p = Vec3f::new(
                if i & 1 == 0 { self.min.x } else { self.max.x },
                if i & 2 == 0 { self.min.y } else { self.max.y },
                if i & 4 == 0 { self.min.z } else { self.max.z },
            );
            out.expand_point(m.transform_point(p));
        }
        out
    }
}
