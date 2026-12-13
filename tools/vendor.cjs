const fs = require('node:fs');
const esbuild = require('esbuild');
const css = fs.readFileSync('node_modules/98.css/dist/98.css', 'utf8')
  .replace(/@font-face\{[^}]*\}/g, '')
  .replace(/\/\*# sourceMappingURL=.*?\*\//g, '');
// classicCss 按行筛选 98.css 的控件规则，与本地构建保持相同的分行方式。
fs.writeFileSync('web/src/98.css', css.trimEnd().replace(/}/g, '}\n'));
fs.copyFileSync('node_modules/spessasynth_lib/dist/spessasynth_processor.min.js',
  'web/src/vendor/spessasynth_processor.min.js');
esbuild.buildSync({
  entryPoints: ['web/src/vendor/spessasynth.entry.js'],
  bundle: true, minify: true, format: 'iife',
  outfile: 'web/src/vendor/spessasynth.min.js'
});
