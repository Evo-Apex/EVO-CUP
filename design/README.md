# ApexNexus DESIGN 库

两套可执行的设计规范，作为前台主题与后台模板的“记忆”：

| 目录 | 来源 | 用途 |
| --- | --- | --- |
| `ALGS_DESIGN/` | 参考 [ALGS 官网](https://algs.ea.com/en) 的转播视觉语言 | 主皮肤（apex）与赛事相关内容模板 |
| `EVO_DESIGN/` | 用户提供的 EVO DESIGN 规范原件 | 第三皮肤（evo）与后台运营模板 |

## 使用约定

1. **token 优先**：页面只消费语义 token（`--bg` / `--panel` / `--fg` / `--accent` / `--font-display`），不写死色值。
2. **布局模板**：ALGS_DESIGN 提供侧栏 + 顶部赛程条 + 大 Hero；EVO_DESIGN 提供三平面与 0.571 斜切。
3. **组件样例**：每个目录的 `components.html` 可用浏览器直接打开，作为视觉验收基准。
4. **新增主题**：复制一个目录 → 改 `tokens.css` 与 `components.html` → 在 `frontend/src/index.css` 注册 `data-skin`。

## 文件

- `ALGS_DESIGN/README.md`：版式、字阶、色板、动效与栅格
- `ALGS_DESIGN/tokens.css`：可直接引入的 CSS 变量
- `ALGS_DESIGN/components.html`：按钮 / 卡片 / 赛程条 / 榜单样例
- `EVO_DESIGN/`：EVO 原始规范、组件 HTML 与 tokens.css
