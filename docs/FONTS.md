# 字体说明

## 站点主字体：阿里巴巴普惠体 3.0

- 字体：**Alibaba PuHuiTi 3.0**（Regular / Medium / Bold / Heavy）
- 授权：阿里巴巴官方免费商用字体，允许个人与企业免费使用；具体条款以阿里巴巴普惠体官方页面为准。
- 来源：用户提供的 `阿里巴巴普惠体` 字体文件。
- 本地化：已用 `fontTools` 按站点字符集裁剪为 **WOFF2 子集**，每个字重约 **190–215 KB**，放在 `frontend/public/fonts/`：
  - `AlibabaPuHuiTi-Regular.woff2`
  - `AlibabaPuHuiTi-Medium.woff2`
  - `AlibabaPuHuiTi-Bold.woff2`
  - `AlibabaPuHuiTi-Heavy.woff2`
- 使用：`index.css` 里 `@font-face` 注册，`--font-sans-family` / `--font-display-family` 统一指向该字体；`index.html` 预加载 Regular 与 Heavy。
- 回退：子集未覆盖的生僻字/用户输入会回退到 `Noto Sans SC` / 系统 sans。

## 保留的展示字体

- `Teko`：仅用于 ALGS `APEXNEXUS` 英文 wordmark 与少量英文数字展示，不承担中文正文。
- `JetBrains Mono`：仅用于时间、编号、代码类等宽信息。

## 为什么做子集

完整 OTF 单字重约 6.5 MB，四个字重直接上线会拖慢首屏；按站点已有字符裁剪后总大小从约 26 MB 降到 **< 1 MB**，同时保留中文标题与正文所需的字形。