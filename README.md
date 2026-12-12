# 连连看3 · 网页重制版

还记得消掉一对牌，左右两边的牌突然往中间挤的那一关吗？《连连看3》的 11 关各有各的排法。刚刚还隔着半个棋盘的两张牌，下一步就可能贴到一起。

<a href="https://dwscdv3.com/play/llk3/modern.html" external>玩现代重制版</a> · <a href="https://dwscdv3.com/play/llk3/classic.html" external>玩忠实复刻版</a> · [GitHub 源码](https://github.com/Dwscdv3/llk3-web)

## 选哪个版本？

- **现代重制版**适合手机，也能用鼠标玩。点选两张牌，或者从一张拖到另一张。竖屏时棋盘跟着转，图案保持正立。想慢慢找就选休闲模式，想和时间赛跑就选计时挑战，两种模式分开排行。
- **忠实复刻版**保留了旧式窗口、菜单、快捷键和游戏说明。按 F1、F2、F3 选择已解锁的难度，F5 提示，F7 暂停。只支持单人游戏，双人和联网菜单暂未开放。

## 怎么玩？

选两张相同的牌，连线只能横着或竖着走，最多转两个弯，途中不能穿过其他牌。别忘了棋盘外沿也能走。遇到没有可消牌的局面，计时模式会消耗生命重新洗牌，休闲模式则免费洗牌。

两个版本都是单文件网页，可以保存到本地离线玩。成绩保存在当前浏览器里，换设备或改用本地文件时不会自动同步。

## 从原版到网页

原版是用 Visual Basic 6 写的 Windows 游戏。这次移植对照了原程序和实际运行画面，用 JavaScript 重写了寻路、发牌、计分和消除后的移动规则。比如有两关看起来都在斜着移动，其实一关把棋盘按行分成上下两半，另一关按列分成左右两半。

源码仓库提供两个版本的代码、测试和构建工具。安装 Node.js 后，运行 `npm ci` 和 `npm test` 就能测试游戏规则。打包网页还需要自行准备资源，详见[构建说明](https://github.com/Dwscdv3/llk3-web/blob/main/BUILD.md)。

## 版权与致谢

感谢原作者 CHEN PROGRAM STUDY。原版帮助将游戏列为免费软件，并注明商业用途需经两位作者同意。部分图像、音效和 MIDI 来自网络，权利归各自权利人所有，具体授权情况尚未核实。

本项目的原创代码采用 [MIT 许可](https://github.com/Dwscdv3/llk3-web/blob/main/LICENSE)。该许可不涵盖原游戏、上述素材或 Windows 资源。在线版含由 Windows 波表制成的采样子集，忠实复刻版还使用了 Windows 提示音。源码仓库不提供这些资源或打包后的网页。

界面使用 [98.css](https://github.com/jdan/98.css)，MIDI 播放使用 [SpessaSynth](https://github.com/spessasus/SpessaSynth)。如需补充署名或联系移除素材，请[提交问题](https://github.com/Dwscdv3/llk3-web/issues)。
