/**
 * 無料Web公開（GitHub Pages / Cloudflare Pages / Netlify Drop）用の静的サイト出力スクリプト
 * 実行: node build-static.js
 * 出力: ./docs/ フォルダ（そのままドラッグ＆ドロップやGitHub Pages設定で公開可能！）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const outDir = path.join(__dirname, 'docs');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(outDir, { recursive: true, force: true });
copyDir(path.join(__dirname, 'public'), outDir);
copyDir(path.join(__dirname, 'src'), path.join(outDir, 'src'));
// GitHub Pages で Jekyll 処理をスキップするための .nojekyll
fs.writeFileSync(path.join(outDir, '.nojekyll'), '');

console.log(`✅ 静的公開用フォルダを作成しました: ${outDir}`);
console.log('👉 この docs フォルダを Netlify Drop や GitHub Pages に公開するだけで、スマホ・タブレットから0円で使えます！');
