// 构建 lib/cm-editor.js：把 CodeMirror 6 + 我们的编辑器源码打成单个 ESM 文件。
// 用法：在 tools/cm 下先 npm install，再 npm run build。产物提交进仓库，运行时不依赖 node_modules。
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

await build({
    entryPoints: [path.join(here, 'src/entry.js')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    banner: { js: '/* AppleCore editor bundle: CodeMirror 6 (MIT) + editor adapted from TauriTavern (AGPL-3.0). Built by tools/cm. */' },
    outfile: path.join(here, '../../lib/cm-editor.js'),
});
console.log('built lib/cm-editor.js');
