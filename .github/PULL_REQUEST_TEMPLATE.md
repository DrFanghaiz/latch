## 变更说明

简述本次 PR 解决的问题或新增的能力。

## 关联 Issue

- Closes #

## 验证清单

- [ ] `pnpm build` 零错误通过
- [ ] `cargo test --workspace` 全部通过
- [ ] `cargo check -p latch --features custom-protocol` 零警告通过
- [ ] 未引入联网遥测、管理员权限依赖或 UCPD 绕过逻辑
- [ ] 未包含本机 SID、MachineId 或个人路径信息
