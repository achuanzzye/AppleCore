// 把 script/AppleCore.json 的脚本内容打包进插件，供「安装配套脚本」按钮使用。
// 改了 script/AppleCore.json 之后必须重新跑一次：
//   node tools/script-content/generate.mjs
// （插件运行时不读 JSON 文件，只认生成的 src/script/content.js）
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const json = JSON.parse(readFileSync(join(root, 'script', 'AppleCore.json'), 'utf8'));
const out = `// 自动生成，别手改。来源：script/AppleCore.json（跑 node tools/script-content/generate.mjs 重新生成）\nexport const SCRIPT_NAME = ${JSON.stringify(json.name)};\nexport const SCRIPT_ID = ${JSON.stringify(json.id)};\nexport const SCRIPT_INFO = ${JSON.stringify(json.info ?? '')};\nexport const SCRIPT_CONTENT = ${JSON.stringify(json.content)};\n`;
writeFileSync(join(root, 'src', 'script', 'content.js'), out);
console.log(`wrote src/script/content.js (${json.content.length} chars of script)`);
