//! 权威边界测试骨架（A1，NAT 系列映射见 docs/g15a/HF11_24_TEST_MAP.md）。
//! 骨架测试登记状态：结构断言类为可运行断言；行为类为 #[ignore] 占位，
//! 占位不得写成已通过（A2 实现后逐项启用）。

#[test]
fn nat_l1_40_authority_api_only_via_command_submit() {
    // NAT-L1-40（部分）：authority 公开写入入口仅命令提交形状；A1 占位必须具名拒绝。
    assert_eq!(
        aether_authority::submit_command_placeholder("{}"),
        Err("NAT_NOT_IMPLEMENTED_A1")
    );
}

#[test]
#[ignore = "A2 实现后启用：NAT-L1-10 fencing 双写者（旧持有者 append 零字节中止）"]
fn nat_l1_10_fencing_double_writer() {}

#[test]
#[ignore = "A2 实现后启用：NAT-L1-41 绕过尝试注入（直改镜像后结算被复算拒绝）"]
fn nat_l1_41_bypass_attempt_rejected() {}

#[test]
#[ignore = "A2 实现后启用：NAT-L1-42 双进程同场景竞争恰一成功"]
fn nat_l1_42_lease_contention_single_holder() {}
