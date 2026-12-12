# 连连看3 · 网页重制版

《连连看3》是用 Visual Basic 6 开发的 Windows 游戏。本项目对照原程序和实际运行结果，用 JavaScript 重新实现了发牌、寻路、计分和消除后的牌面移动规则。两个网页版本均支持单人游戏，共有三种难度、11 个关卡。

- 现代重制版　<a href="https://dwscdv3.com/play/llk3/modern.html" external>标准版</a> · <a href="https://dwscdv3.com/play/llk3/modern.min.html" external>最小化版（有损压缩）</a>
- 忠实复刻版　<a href="https://dwscdv3.com/play/llk3/classic.html" external>标准版</a> · <a href="https://dwscdv3.com/play/llk3/classic.min.html" external>最小化版（有损压缩）</a>

最小化版使用 AVIF 压缩图像、AAC 压缩音效和波表采样，游戏规则与标准版相同。

[GitHub 源码](https://github.com/Dwscdv3/llk3-web)

## 版本说明

- **现代重制版**支持鼠标和触屏，可点选或拖动连线。竖屏时棋盘旋转 90°，牌面图案保持正立。计时挑战和休闲模式各有独立排行榜。
- **忠实复刻版**保留原版的窗口、菜单、快捷键和游戏说明。F1、F2、F3 分别对应三个难度，解锁后可用。F5 显示提示，F7 暂停或继续游戏。双人和联网功能尚未实现。

两个版本均为单文件网页，保存到本地后可离线运行。成绩保存在当前浏览器中，在线版与本地文件之间、不同设备之间均不会自动同步。

## 游戏规则

两张相同的牌可以通过横线和竖线相连时，即可消除。连线最多转弯两次，可以经过棋盘外沿，不能穿过其他牌。消除后，剩余牌按当前关卡的规则移动。

现代重制版中，无牌可消时，计时挑战会消耗一次生命重新洗牌，休闲模式重新洗牌不消耗生命。

## 测试与构建

源码仓库包含两个版本的代码、测试和构建工具。安装 Node.js 后，在仓库根目录依次运行 `npm ci` 和 `npm test` 即可执行规则测试。打包网页还需自行准备资源，详见[构建说明](https://github.com/Dwscdv3/llk3-web/blob/main/BUILD.md)。

## 版权与许可

原作由 CHEN PROGRAM STUDY 开发。原版帮助将游戏列为免费软件，并注明商业用途需经两位作者同意。部分图像、音效和 MIDI 来自网络，权利归各自权利人所有，具体授权情况尚未核实。

本项目的原创代码采用 [MIT 许可](https://github.com/Dwscdv3/llk3-web/blob/main/LICENSE)。该许可不涵盖原游戏、上述素材或 Windows 资源。在线版含由 Windows 波表制成的采样子集，忠实复刻版还使用了 Windows 提示音。源码仓库不提供这些资源或打包后的网页。

界面使用 [98.css](https://github.com/jdan/98.css)，MIDI 播放使用 [SpessaSynth](https://github.com/spessasus/SpessaSynth)。署名补充和素材移除请求可通过 [GitHub Issues](https://github.com/Dwscdv3/llk3-web/issues) 提交。
