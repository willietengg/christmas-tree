#!/bin/bash
# 加密照片 → 建置 → 发布到 GitHub Pages（willietengg/christmas-tree 的 gh-pages 分支）
# 照片原图放在 private-photos/（不会上传），密码存在 .photo-password（不会上传）
set -e
cd "$(dirname "$0")"

if [ -f .photo-password ]; then
  PW="$(cat .photo-password)"
else
  read -r -s -p "设定照片密码: " PW; echo
  [ -n "$PW" ] || { echo "密码不能是空的"; exit 1; }
fi

node scripts/encrypt-photos.mjs "$PW"
npm run build

cd dist
touch .nojekyll
git init -q -b gh-pages
git add -A
git commit -q -m "Deploy $(date '+%Y-%m-%d %H:%M')"
git push -f -q https://github.com/willietengg/christmas-tree.git gh-pages
rm -rf .git
echo "✅ 已发布：https://willietengg.github.io/christmas-tree/ （约 1 分钟后生效）"
