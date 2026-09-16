# Neptune.AI Desktop (Tauri)

Tauri 2.x 包装的桌面客户端 — 直接复用 Next.js 前端，编译产物 ~5MB（webview 用系统的）。

## 开发

```bash
# 需要先装 Rust:  https://rustup.rs/
pnpm install
pnpm dev          # 启动 Next.js dev (localhost:3000) + 打开 Tauri 窗口
```

## 构建

```bash
pnpm build        # 自动调 pnpm --filter @linkfox/web build，输出原生安装包
```

产物：
- macOS: `src-tauri/target/release/bundle/dmg/Neptune.AI_*.dmg`
- Windows: `src-tauri/target/release/bundle/msi/Neptune.AI_*.msi`
- Linux: `src-tauri/target/release/bundle/{deb,appimage}/`

## 桌面专属优势

| 项 | Web | Desktop |
|---|---|---|
| 启动速度 | 5-10s（包含 DNS / TLS） | < 1s（本地 webview） |
| 离线缓存 | Service Worker | 完整支持 |
| 系统通知 | 浏览器权限 | 原生 OS 推送 |
| 拖拽上传 | ✓ | ✓ + 文件系统 API 更强 |
| 多窗口 | 受限 | 任意多窗口 |
| 快捷键 | 全局快捷键不可 | `Cmd+Shift+N` 全局 |
| 包体积 | -（按需加载） | **~5MB**（vs Electron 100MB+） |

## 加桌面专属能力（后续）

在 `src-tauri/src/lib.rs` 加 `#[tauri::command]` 函数：

- 系统托盘 + 后台通知
- 全局快捷键（按 `Cmd+Shift+N` 唤出 Neptune chat）
- 屏幕截图（拖到 chat 直接当源图）
- 桌面右键菜单 ("Send to Neptune")
- 本地缓存 Memory（offline-first）

前端通过 `import { invoke } from '@tauri-apps/api/core'` 调用。

## 图标

`src-tauri/icons/` 需要：
- 32x32.png, 128x128.png, 128x128@2x.png
- icon.icns (mac), icon.ico (win)

用 `pnpm tauri icon <source.png>` 一键生成全套。
