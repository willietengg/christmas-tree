#!/bin/bash
# 重新建置并发布到 GitHub Pages（willietengg/christmas-tree 的 gh-pages 分支）
set -e
cd "$(dirname "$0")"
npm run build
cd dist
touch .nojekyll
git init -q -b gh-pages
git add -A
git commit -q -m "Deploy $(date '+%Y-%m-%d %H:%M')"
git push -f -q https://github.com/willietengg/christmas-tree.git gh-pages
rm -rf .git
echo "✅ 已发布：https://willietengg.github.io/christmas-tree/ （约 1 分钟后生效）"
