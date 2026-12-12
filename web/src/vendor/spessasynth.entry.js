/* SpessaSynth 主线程包的裁剪入口（esbuild tree-shake 用，不参与构建）。
 *
 * 为什么要裁：引擎、解析器、sequencer 全都跑在 worklet 里，
 * 主线程那份 spessasynth.min.js 里带的是同一套 core，运行时一次都不执行。
 *
 * 复现步骤（需要联网装 npm 包）：
 *   npm i spessasynth_lib@4.4.13 esbuild
 *   npx esbuild spessasynth.entry.js --bundle --minify --format=iife \
 *       --outfile=spessasynth.min.js
 *
 * 结果：872 419 B → 552 125 B（deflate+base64 后 351.4 KB → 245.1 KB）。
 * 原始包保留在同目录 spessasynth.full.min.js，随时可回退。
 * 裁剪后导出面仍是 { WorkletSynthesizer, Sequencer }，music.js 无需改动。
 */
import { WorkletSynthesizer, Sequencer } from 'spessasynth_lib';
window.SpessaSynth = { WorkletSynthesizer, Sequencer };
