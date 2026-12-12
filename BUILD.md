# 本地构建

在仓库根目录使用 Node.js 20 或更新版本运行 `npm ci` 和 `npm test`。规则测试不需要游戏素材。

## 打包前准备

需要 Python 3.11、Pillow、NumPy、FFmpeg 和 ImageMagick 7。请确保 `python`、`ffmpeg` 和 `magick` 在 PATH 中。请只使用你有权使用的资源。

1. 将原版安装目录的文件放入 `extracted_installer/app/`，将解压后的可执行文件放在 `work/Kawai.unpacked.exe`，将 KAWAI30.CHM 展开到 `extracted/chm/`。保留原始文件名和 Big5 编码。
2. 依次运行 `python tools/extract_assets.py` 和 `python tools/hud_fonts.py`，生成图片、音频及状态栏图集。
3. 将原版标题画面的 768×600 客户区截图放在 `run/scene_title.png`，运行 `python tools/make_title_line.py`，提取底部署名。
4. 自备兼容的 DLS 波表 `gm.dls`、提示音 `web/src/audio/ding.wav` 和警告图标 `web/src/icons/msg_warning.png`。构建工具按原有波表布局和 17 首 MIDI 选取采样，未验证其他音源。

## 输出

运行 `npm run build`。脚本从 npm 依赖生成浏览器端合成器和样式，再构建两个版本并校验。每版在 `web/` 生成标准和精简两份 HTML，精简档使用 AVIF 和 AAC。生成物包含第三方素材，不应提交到源码仓库。

98.css 0.1.20 使用 MIT 许可，构建时去掉外部字体声明。SpessaSynth Lib 4.4.13 和 Core 4.4.16 使用 Apache-2.0 许可。分发时请保留对应许可和声明。
