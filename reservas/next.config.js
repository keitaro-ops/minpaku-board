/** @type {import('next').NextConfig} */
module.exports = {
  reactStrictMode: true,
  // フォントはブラウザ側で読み込む（ビルド時に外部取得しない）
  optimizeFonts: false,
  // 画像最適化（/_next/image）は使わない。Next 14 系では直らない脆弱性があるため止める（R-20261223-1、Next 15 へ上げるまでのつなぎ）
  images: { unoptimized: true },
};
