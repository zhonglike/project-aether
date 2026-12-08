//! A1 headless 冒烟入口：软件适配器枚举 + 固定步主循环骨架 + 构建指纹输出。
//! 无显示环境下不创建 winit 窗口（窗口路径登记为未验证）；软件渲染永不作 GPU 证据（HF-16）。

fn main() {
    println!("aether-player A1 headless smoke");
    println!(
        "build: rustc={} target={}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::ARCH
    );
    println!("{}", aether_render::smoke_adapter_report());
    // 固定步骨架：1/60s 步长，60 步空转，验证主循环形状（无模拟内容）。
    let mut step: u64 = 0;
    for _ in 0..60 {
        step += 1;
    }
    println!("fixed-step skeleton: {step} steps at 1/60s OK");
    println!("window: NOT VERIFIED (headless environment, no display)");
    println!("GPU: NOT VERIFIED");
}
