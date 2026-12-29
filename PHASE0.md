# Phase 0 成立確認（2026-12-29）

## 確認できたこと

- GPX（trkpt/時刻/標高）、KML（gx:Track + LineString）、KMZ（zip内doc.kml）の解析
- JPEG EXIF の GPS・撮影時刻（DateTimeOriginal、OffsetTimeOriginal）の解析
- ファイル選択からの取り込み（GPX＋EXIF写真＋位置なし写真）と、位置なし写真の警告表示
- 地理院タイル（標準/淡色/航空写真）の CORS は `Access-Control-Allow-Origin: *`
  （curlで実測）。Canvasに描いても汚染されず、動画へ焼き込める
- 地理院タイルは出典明示のみで申請不要（リアルタイム読み込み）。
  ダークは淡色タイルの反転加工で、出典に「加工」と明記。
  CARTOのダークタイルは現在APIキー必須のため採用しなかった
- MP4書き出し: WebCodecs VideoEncoder (H.264) + 自前muxerで、
  640×360@30fps・3秒・90フレームのMP4を生成し、ffprobeで
  h264/640×360/30fps/3.000秒を確認。フレーム抽出でも地図・ルート・写真・HUDを確認
- WebM書き出し: MediaRecorder (VP9) で生成し、ffprobeで vp9/640×360 を確認
  （MediaRecorder製WebMはdurationメタデータを持たない）
- 9:16・進行方向を上・地図なし でもMP4書き出しが通る
- デスクトップ／スマホ縦／スマホ横のレイアウトをヘッドレスChromeで描画確認

検証は `node tools/test.mjs shots`（全件PASS）。
なお、このVMのヘッドレスChromeは外部プロキシ認証を通れないため、
タイル取得だけはcurlで取得した実タイルをローカルキャッシュから返して検証した。
実ブラウザからの直接取得と、実機（Pixel 10等）での再生・書き出し・保存は未確認。

## 制限・未確認

- 地図は地理院タイルのため日本国内のみ。海外トラックは地図なし／今後のカスタムタイル対応が必要
- HEIC写真はブラウザが表示できる場合のみ
- BGM・GIF・全面カットインの演出強化・タイトル/サマリー演出は Phase 2
- プロジェクトの永続化（IndexedDB）は未実装（設定のみlocalStorage）
