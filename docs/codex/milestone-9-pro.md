# Milestone 9 — プロフェッショナル M/S ミキシング・CLAP Audio FX ＆ 遅延補償・リファレンス診断・ライブ同期 UX 完成（M9-1 〜 M9-5）

## 目標

Milestone 8 で確立した 6 大実録 SFZ × Surge XT × タイムライン Audio × Master EQ パイプラインをさらに商用 DAW 水準へ引き上げ、**① リロード／後接続でも自動復帰するライブ同期 UX とバス／マスターオートメーション**、**② M/S 独立 8 バンド EQ・VCA パラレルコンプ・Multiband 厳格スキーマ・16-bit TPDF ディザー**、**③ C++ CLAP ホストの任意レイテンシ遅延補償（PDC）と CLAP Audio FX インサート**、**④ 基準リファレンス音声比較（`audio_compare_reference`）とドラムパーツ別ミキシング**、**⑤ ブラウザ UI 統合と総合実曲「Chrono Horizon」** を実装する。

`main`（`a0a9965` 以降）を起点に、**M9-1 → M9-2 → M9-3 → M9-4 → M9-5** の順で段階実装・検証する。既存の全 136 テストおよび `demo-baseline.json` のゴールデンパリティは 100% 維持する。

---

## Issue M9-1: ライブ同期 UX 完成（後接続自動復元・タイトル反映）＆ バス／マスターオートメーション

1. **`tools/dev-server.mjs`**: 有効な `POST /__muse_sync/push` 成功時に直近 `lastSync`（`play: false` 化）をラッチ保持（参照中ステムセッションを破棄保護）し、新規 `GET /__muse_sync/events` 接続時に即座に `event: sync` でリプレイする。
2. **`src/main.js` / `src/core/migrate-v1.js`**: IR v2 の `meta.title` を `projectTitle` として維持・復元し、存在時は `$('projectName').value` へ反映する（未設定 V1 等では空を維持）。
3. **バス／マスターオートメーション**: `folders[].automation`（グループ `vol` / `pan`）、Aux バス（`reverb` / `delay` 戻り `vol`）、`master.automation.vol` を V2 ⇔ V1 でラウンドトリップし、`render-engine.js` の `scheduleAutomation` でタイムライン反映する。
4. **`src/audio/export-codecs.js`**: `encodeMp3` / `encodeFlac` に `{ yieldToUi = false }` オプションを導入し、ヘッドレス書き出しの待機タイマーを省略する。

## Issue M9-2: M/S 8 バンド EQ・VCA パラレルコンプ・Multiband スキーマ・TPDF ディザー

1. **M/S EQ（`eqBand.channel`）**: `stereo`（既定）/ `mid` / `side` を許可。`mastering-dsp.js` に正確な和差行列 `createMidSideEqChain(c, bands)` を実装し、トラック・マスター両 EQ で利用する（`stereo` のみ時は既存グラフ完全互換）。
2. **VCA パラレルコンプ**: `vca-compressor` に `mixPct`（`0..100`、既定 `100`）を追加し、`dynamics.js` でドライ・ウェット合成する。
3. **`master.multiband` スキーマ化**: `lowHz`, `highHz`, 3要素 `bands` を正式定義・検証。
4. **16-bit TPDF ディザー**: `encodeWav(buffer, 'pcm16', { dither })` に固定シード決定論的 TPDF ディザーを追加（`audio_export` で `dither?: boolean`、既定 `false`）。

## Issue M9-3: C++ CLAP ホスト v6（遅延補償 PDC ＆ CLAP Audio FX インサート）

1. **PDC**: `render.cpp` で `latency->get(p)` を取得し、`frames + latency` 分を処理して先頭 `latency` サンプルをトリムする 0 サンプル遅延補償を実装する。
2. **CLAP Audio FX**: `--inspect-plugin` で `effectCompatible` と書込可能 `params` を返し、`version == 6`（`mode: "fx"`）で入力 WAV → `audio_inputs` → 処理後 WAV 出力に対応。`reference-sine.cpp` に `128` サンプル遅延付き検証 FX `org.muse-daw.reference-delay-fx` を追加し、`Surge XT Effects.clap` を `clap:register` と Hybrid インサート `{ id, type: "clap-fx", preset, enabled, params }` で使えるようにする。

## Issue M9-4: リファレンス音源比較（`audio_compare_reference`）＆ ドラムパーツ個別ミキシング

1. **`audio_compare_reference`**: ローカル WAV / FLAC リファレンスを解析（保持・コピーなし）し、LUFS 正規化後の 7 帯域スペクトル差分・LRA 差・Crest 差・低域サイド／位相相関差を返却する。
2. **ドラムキット別バランス（`instrument.params.kit`）**: `sfz.js` でパーツ ID（`kick`, `snare`, `closed-hihat` 等）ごとの `{ gainDb, pan }` 調整を音価リージョン発音時に適用する。

## Issue M9-5: ブラウザ UI 統合 ＆ 総合実曲ショーケース「Chrono Horizon」

1. **`index.html` / `styles/main.css` / `src/main.js`**: タイムライン Audio クリップ表示、Master EQ・M/S (`stereo/mid/side`) 表示操作、グループバスインサート表示を追加。
2. **`tools/native/chrono-horizon.mjs`（`npm run demo:chrono`）**: M9 全機能を統合した 24 小節・124 BPM 実曲を `tests/hybrid.test.mjs` で検証する。
