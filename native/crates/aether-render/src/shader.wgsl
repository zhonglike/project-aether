// Aether A4 PBR 着色器（呈现层）。光照模型对齐 TS
// MeshStandardMaterial 基础面：GGX + Lambert(π 归一) +
// 半球环境光 + 方向光阴影(PCF 3x3) + 点/聚光物理衰减近似 +
// ACES Filmic(Three 同式 Narkowicz 拟合, exposure/0.6 预缩放)。
// 偏差源登记见 docs/evidence/g15a-a4/render/PREREGISTRATION.md。

struct Light {
    // xyz: 方向光=光行进方向; 点/聚光=世界位置. w: kind(0 dir,1 point,2 spot)
    pos_or_dir: vec4<f32>,
    // rgb: 线性颜色×强度(TS 换算后). w: range(点/聚光)
    color: vec4<f32>,
    // x: cos_inner, y: cos_outer, z: decay, w: enabled
    params: vec4<f32>,
};

struct FrameUniform {
    view_proj: mat4x4<f32>,
    light_vp: mat4x4<f32>,
    camera_pos: vec4<f32>,
    hemi_sky: vec4<f32>,    // rgb 线性, w 强度
    hemi_ground: vec4<f32>, // rgb 线性
    lights: array<Light, 5>,
};

struct MaterialUniform {
    base_color: vec4<f32>, // rgb 线性, a 不透明度
    emissive: vec4<f32>,   // rgb 线性×强度, w 金属度
    params: vec4<f32>,     // x 粗糙度, y unlit, z has_map, w has_rough_map
};

struct ModelUniform {
    model: mat4x4<f32>,
    normal0: vec4<f32>,
    normal1: vec4<f32>,
    normal2: vec4<f32>,
    flags: vec4<f32>, // x receive_shadow
};

@group(0) @binding(0) var<uniform> frame: FrameUniform;
@group(0) @binding(1) var shadow_map: texture_depth_2d;
@group(0) @binding(2) var shadow_sampler: sampler_comparison;

@group(1) @binding(0) var<uniform> material: MaterialUniform;
@group(1) @binding(1) var base_tex: texture_2d<f32>;
@group(1) @binding(2) var base_sampler: sampler;
@group(1) @binding(3) var rough_tex: texture_2d<f32>;

@group(2) @binding(0) var<uniform> model_u: ModelUniform;

struct VsOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) world_pos: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) shadow_pos: vec3<f32>,
};

@vertex
fn vs_main(
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
) -> VsOut {
    var out: VsOut;
    let wp = model_u.model * vec4<f32>(pos, 1.0);
    out.world_pos = wp.xyz;
    let nm = mat3x3<f32>(model_u.normal0.xyz, model_u.normal1.xyz, model_u.normal2.xyz);
    out.world_normal = normalize(nm * normal);
    out.uv = uv;
    out.clip = frame.view_proj * wp;
    let sp = frame.light_vp * wp;
    out.shadow_pos = vec3<f32>(sp.x * 0.5 + 0.5, 0.5 - sp.y * 0.5, sp.z);
    return out;
}

@vertex
fn vs_shadow(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
    return frame.light_vp * model_u.model * vec4<f32>(pos, 1.0);
}

const PI: f32 = 3.14159265358979;

fn ggx_d(n_dot_h: f32, roughness: f32) -> f32 {
    let a = roughness * roughness;
    let a2 = a * a;
    let d = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
    return a2 / (PI * d * d);
}

fn smith_g(n_dot_l: f32, n_dot_v: f32, roughness: f32) -> f32 {
    let a = roughness * roughness;
    let k = a * 0.5;
    let gl = n_dot_l / (n_dot_l * (1.0 - k) + k);
    let gv = n_dot_v / (n_dot_v * (1.0 - k) + k);
    return gl * gv;
}

fn fresnel(cos_theta: f32, f0: vec3<f32>) -> vec3<f32> {
    return f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - cos_theta, 5.0);
}

fn shadow_factor(shadow_pos: vec3<f32>, n_dot_l: f32) -> f32 {
    if (shadow_pos.x < 0.0 || shadow_pos.x > 1.0 || shadow_pos.y < 0.0 || shadow_pos.y > 1.0 || shadow_pos.z > 1.0) {
        return 1.0;
    }
    let bias = 0.0006 + 0.0025 * (1.0 - n_dot_l);
    let texel = 1.0 / 1024.0;
    var sum = 0.0;
    for (var dy = -1; dy <= 1; dy += 1) {
        for (var dx = -1; dx <= 1; dx += 1) {
            let uv = shadow_pos.xy + vec2<f32>(f32(dx), f32(dy)) * texel;
            sum += textureSampleCompare(shadow_map, shadow_sampler, uv, shadow_pos.z - bias);
        }
    }
    return sum / 9.0;
}

fn aces(color: vec3<f32>) -> vec3<f32> {
    // Three ACESFilmicToneMapping: exposure 预缩放 /0.6 + Narkowicz 拟合
    let x = color * (1.1 / 0.6);
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
    var albedo = material.base_color.rgb;
    var alpha = material.base_color.a;
    if (material.params.z > 0.5) {
        let tex = textureSample(base_tex, base_sampler, in.uv);
        albedo = albedo * tex.rgb;
        alpha = alpha * tex.a;
    }
    if (material.params.y > 0.5) {
        // unlit（VN 背景/立绘）：直出，不经光照与色调映射
        return vec4<f32>(albedo + material.emissive.rgb, alpha);
    }
    var roughness = clamp(material.params.x, 0.04, 1.0);
    if (material.params.w > 0.5) {
        roughness = clamp(roughness * textureSample(rough_tex, base_sampler, in.uv).g, 0.04, 1.0);
    }
    let metalness = material.emissive.w;
    let n = normalize(in.world_normal);
    let v = normalize(frame.camera_pos.xyz - in.world_pos);
    let n_dot_v = max(dot(n, v), 0.0);
    let f0 = mix(vec3<f32>(0.04), albedo, metalness);
    let diffuse_color = albedo * (1.0 - metalness);

    // 半球环境光（Three 物理光照: irradiance = mix*intensity,
    // 漫反射 = irradiance * diffuse/π）
    let hemi = mix(frame.hemi_ground.rgb, frame.hemi_sky.rgb, n.y * 0.5 + 0.5) * frame.hemi_sky.w;
    var color = diffuse_color * hemi / PI;

    for (var i = 0; i < 5; i += 1) {
        let light = frame.lights[i];
        if (light.params.w < 0.5) {
            continue;
        }
        let kind = light.pos_or_dir.w;
        var l: vec3<f32>;
        var attenuation = 1.0;
        if (kind < 0.5) {
            l = normalize(-light.pos_or_dir.xyz);
        } else {
            let to_light = light.pos_or_dir.xyz - in.world_pos;
            let dist = length(to_light);
            l = to_light / max(dist, 1e-4);
            let range = light.color.w;
            // Three getDistanceAttenuation 近似
            var att = 1.0 / max(pow(dist, light.params.z), 0.01);
            if (range > 0.0) {
                let f = clamp(1.0 - pow(dist / range, 4.0), 0.0, 1.0);
                att = att * f * f;
            }
            attenuation = att;
            if (kind > 1.5) {
                // 聚光方向：光源位置指向原点（TS 默认 target）
                let sdir = normalize(-light.pos_or_dir.xyz);
                let cos_angle = dot(-l, sdir);
                attenuation = attenuation * smoothstep(light.params.y, light.params.x, cos_angle);
            }
        }
        let n_dot_l = max(dot(n, l), 0.0);
        if (n_dot_l <= 0.0) {
            continue;
        }
        var shadow = 1.0;
        if (kind < 0.5 && model_u.flags.x > 0.5) {
            shadow = shadow_factor(in.shadow_pos, n_dot_l);
        }
        let h = normalize(l + v);
        let n_dot_h = max(dot(n, h), 0.0);
        let v_dot_h = max(dot(v, h), 0.0);
        let d = ggx_d(n_dot_h, roughness);
        let g = smith_g(n_dot_l, n_dot_v, roughness);
        let f = fresnel(v_dot_h, f0);
        let specular = (d * g * f) / max(4.0 * n_dot_l * n_dot_v, 1e-4);
        let diffuse = diffuse_color / PI;
        let irradiance = light.color.rgb * attenuation * n_dot_l * shadow;
        color += (diffuse + specular) * irradiance;
    }

    color += material.emissive.rgb;
    return vec4<f32>(aces(color), alpha);
}
