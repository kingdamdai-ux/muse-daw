# Milestone 2 — Codex 引き継ぎ用 Issue 指示書セット（M2-1 〜 M2-5）

このドキュメントは、Milestone 2（`960 PPQN` Project IR v2 ＋ 客観音響解析 ＋ ヘッドレス音声エンジン分離 ＋ コマンド層 ＋ `muse-daw-mcp` サーバー MVP）を **Codex** で順番に実装するための自己完結型 Issue 仕様書です。

## 使い方（Codex への渡し方）
**M2-1 → M2-2 → M2-3 → M2-4 → M2-5** の順に 1 Issue（1 PR）ずつ実行してください。
- **Codex Web / CLI で直接指示する場合**:
  > `AGENTS.md を確認した上で、docs/codex/milestone-2-issues.md の Issue M2-1 を実装してください。`
- **GitHub Issue 経由で起動する場合**:
  各セクション（`## Issue M2-X ...`）をコピーして GitHub Issue として登録してください。

---

## Issue M2-1: `960 PPQN` Project IR v2 バリデータと V1⇔V2 双方向マイグレータを追加する

### 概要
`docs/project-ir-v2.schema.json` に準拠したエンジン非依存プロジェクト表現（`MuseProject IR v2`、`960 PPQN`、フル尺対応、外部アセット分離、抽象 `instrument` パッチ）の生成・検証モジュールと、現行 V1 プロジェクトオブジェクト（`12 ticks/beat`）との双方向変換モジュールを `src/core/` に実装してください。

### やること
1. **`src/core/schema-v2.js`（新規）**
   - `createEmptyProjectV2({ title, initialBpm, totalBars } = {})`: `docs/project-ir-v2.schema.json` に完全準拠する初期 IR v2 オブジェクトを返す。
   - `validateProjectV2(doc)`: `docs/project-ir-v2.schema.json` の必須フィールド・型・数値範囲・`ppqn === 960`・`instrument.patchId`（`bindings.native` 等を持たないこと）を検証し、不正時はわかりやすい日本語または英語メッセージ付き `Error` を投げる（外部 npm バリデータに依存せず純粋 JS で実装すること）。
   - リニア音量（V1 `0..1`）⇔ デシベル（V2 `gainDb`、`0` は `-120 dB` クランプ）の変換ヘルパー `linearToDb(gain)` / `dbToLinear(db)` をエクスポートする。
2. **`src/core/migrate-v1.js`（新規）**
   - `isProjectV2(data)`: `data?.schema === 'muse-daw.project/v2'` を判定する。
   - `migrateV1ToV2(v1Project)`:
     - 時間軸：`TICKS_PER_BEAT = 12` → `V2_PPQN = 960`（`v1TickToV2` で厳密 `×80`）。`stepCount`（16ステップ＝1小節）から `totalBars = Math.max(1, Math.ceil(stepCount / 16))` を算出。`tempoMap`（`bar` 基準 → `tick` 基準）および `midiTempos` / `midiMeters` / `harmony` / `modulationTrack` / `chordTrack` / `sections` を変換。
     - トラック＆ノート：
       - `synth` / `bass` / `sampler`：`notes`（`{ "midi:tick": velocity }` または配列＋`velocities`）と `noteLengths`（未指定時はデフォルト1ステップ＝`240 ticks`）を `clips[0].notes`（`{ id, tick, duration, pitch, velocity }`）へ変換。`midiAutomation`（`cc1`, `cc11`, `cc64`, `pitch` 等）を `clips[0].controllers` へ変換。
       - `drum`：5パート（`kick: 36`, `snare: 38`, `hihat: 42`, `clap: 39`, `tom: 45`）の `steps`・`fractionalHits`・`velocities`・`stepSettings`（`chance` → `probability`、`roll > 1` は等間隔サブノートまたはロール表現）を `kind: "drum"` トラックの `clips[0].notes` に変換。
       - `sample`：`hits` をクリップイベントへ変換し、Base64 Data URL 音声が存在する場合は `assets` マニフェストへ抽出して `assetId` で参照する。
     - ミックス＆音源：トラックの `vol` / `pan` / `mute` / `solo` / `eq` / `inserts` / `reverbSend` / `delaySend` / `sidechain`、`folders` → `kind: "group"` バス、共有リバーブ／ディレイ → `kind: "aux"` バス、`master` / `quality` / `mastering` を変換。`instrument` は `{ patchId, params }` に正規化する（例：`instrumentTone?.preset ?? windPreset ?? (type === 'bass' ? 'synth-bass' : 'basic-' + waveform)`）。
     - **無劣化往復保証**：V2 コアスキーマ外の V1 固有 UI 状態（`scenes`, `lyrics`, `comments`, `videoMarkers`, `mixSnapshots`, `takes` 等）が往復で消えないよう、`migrateV1ToV2(v1, { preserveV1Extras: true })` では別オブジェクトまたはシンボル／メタデータマップとして返すか、安全に復元できる仕組みを用意すること（ただし `validateProjectV2(v2)` 単体が `additionalProperties: false` に違反しないこと）。
   - `migrateV2ToV1(v2Project, v1Extras = null)`:
     - V2（`960 PPQN`）から現行ブラウザエンジン（`src/main.js`）がそのまま読み込める V1 オブジェクトへ逆変換する。
     - `totalBars > 16`（256ステップ超）の場合は、オプション `{ clampToLegacyMaxSteps: false }` でフルステップ数を保持できるようにしつつ、デフォルト動作を明記してテストする。
3. **`tests/migrate-v1-v2.test.mjs`（新規）** ＆ **`package.json` の `test:unit` 更新**
   - 空プロジェクト、複数トラック（ドラム確率/ロール・シンセ和音・ベース・テンポマップ線形変化・転調・EQ・オートメーション）を持つ V1 データの `V1 → V2 → V1` 往復一致テスト。
   - `validateProjectV2` の正常系・異常系（`ppqn !== 960`、`bindings` 混入、範囲外 MIDI ノート等）テスト。

### やらないこと
- `src/main.js` の UI コードや IndexedDB 保存形式はまだ書き換えない（次以降の Issue で段階接続する）。
- `src/core/*` に DOM や Web Audio API 依存を持ち込まない。

### 受け入れ条件
- [ ] `src/core/schema-v2.js` と `src/core/migrate-v1.js` が相対パス `.js` のみの純粋 ESM で実装されている。
- [ ] 生成された V2 オブジェクトが `docs/project-ir-v2.schema.json` の全制約を満たす。
- [ ] `npm run test:unit` および `npm test` がすべてパスする。

### 参考
- `docs/project-ir-v2.schema.json`
- `src/core/constants.js`（`V2_PPQN = 960`, `V1_TO_V2_TICK_SCALE = 80`）
- `src/core/timeline.js`（V1/V2 両対応済みのテンポ積分関数）
- `src/main.js` の `createTrack`（L184付近）、`createEmptyProject`（L315付近）、`parseProject`（L10303付近）

---

## Issue M2-2: 7帯域スペクトラム RMS と客観音響診断レポート生成を追加する

### 概要
AI が自分のミックスバランスを数値で正確に把握できるよう、`src/audio/analysis/` に 7帯域 RMS エネルギー計測・低域ステレオサイド成分計測・`docs/mcp-protocol.md` 準拠の客観ミックス診断レポート生成モジュールを追加してください。

### やること
1. **`src/audio/analysis/spectrum.js`（新規）**
   - DOM および `AudioContext` インスタンスに依存せず、任意のサンプルレート（44.1kHz / 48kHz 等）の PCM `Float32Array[]`（モノラルまたはステレオ）から直接計算できる純粋 DSP 実装にする（Node.js 単体で高速実行できること）。
   - `measure7BandRmsDbfs(channels, sampleRate)`:
     以下の7帯域それぞれのエネルギー（dBFS、無音時は `-Infinity` または `-120` クランプを仕様統一）を算出する（FFT パワースペクトル積分または4次 Linkwitz-Riley / Butterworth バンド分割のいずれでもよいが、パーセバルの定理／帯域分離精度がテストで検証できること）：
     - `sub_20_60` (20–60 Hz)
     - `bass_60_150` (60–150 Hz)
     - `lowMid_150_400` (150–400 Hz)
     - `mid_400_2k` (400–2000 Hz)
     - `presence_2k_6k` (2000–6000 Hz)
     - `brilliance_6k_12k` (6000–12000 Hz)
     - `air_12k_20k` (12000–20000 Hz)
   - `measureLowBandSideDbfs(channels, sampleRate, crossoverHz = 180)`:
     ステレオ信号の Side 成分 `(L - R) / 2` に 180 Hz ローパスを適用した低域サイド RMS (dBFS) を返す（モノラル入力時は `-Infinity`）。
2. **`src/audio/analysis/report.js`（新規）**
   - `buildMixAnalysisReport({ masterChannels, sampleRate, startBar = 1, endBar = 1, arrangementSeconds, stems = [] })`:
     `measureObjectiveAudioMetrics`（`diagnostics.js`）、`inspectExportAudio`（または配列互換ラッパー）、`measure7BandRmsDbfs`、`measureLowBandSideDbfs` を統合し、`docs/mcp-protocol.md` 第3節のスキーマと一致する `{ range, master, stems }` オブジェクトを非同期で返す。
3. **`tests/spectrum-report.test.mjs`（新規）** ＆ **`package.json` の `test:unit` 更新**
   - 40 Hz（Sub）、100 Hz（Bass）、1000 Hz（Mid）、4000 Hz（Presence）、15000 Hz（Air）の単一正弦波を入力した際、該当バンドの dBFS が最大となり隣接外バンドより十分（15 dB 以上）高いことを検証する。
   - 同相ステレオ 80 Hz 信号では `lowBandSideDbfs` が極小（`< -80 dBFS`）になり、逆相ステレオ 80 Hz 信号では高レベルになることを検証する。
   - `buildMixAnalysisReport` の戻り値構造を検証する。

### やらないこと
- **トラック間周波数マスキング警告（`maskingAlerts` 等）は実装しないこと**（`AGENTS.md` 規約通り Phase 4 へ先送り）。

### 受け入れ条件
- [ ] `src/audio/analysis/spectrum.js` と `src/audio/analysis/report.js` が DOM 非依存・相対パス `.js` の ESM として実装されている。
- [ ] `docs/mcp-protocol.md` 第3節の出力フィールド（`integratedLufs`, `shortTermMaxLufs`, `truePeakDbtp`, `samplePeakDbfs`, `rmsDbfs`, `crestFactorDb`, `dcOffsetDb`, `stereo.phaseCorrelation`, `stereo.lowBandSideDbfs`, `bandRmsDbfs`, `findings`）をすべて網羅している。
- [ ] `npm run test:unit` および `npm test` がすべてパスする。

### 参考
- `docs/mcp-protocol.md`（第3節）
- `src/audio/analysis/loudness.js`
- `src/audio/analysis/diagnostics.js`

---

## Issue M2-3: オフライン音声レンダリングエンジンを DOM から分離しヘッドレス実行に対応する

### 概要
`src/main.js` にある音声グラフ構築・スケジューリング・オフライン WAV レンダリング一式から残りの DOM 参照（3箇所）を切り離して `src/audio/` モジュールへ抽出し、UI を一切持たない `tests/headless-runner.html` から V1 / V2 任意のプロジェクト JSON をオフラインレンダリング＆客観音響解析できるようにしてください。

### やること
1. **音声エンジン内の DOM 直接参照のコールバック化**
   - 現在 `src/main.js` の音声エンジン周辺に残っている DOM 参照（`reportPluginError` 内の `$('pluginStatus')` 等）をオプショナルな通知コールバック経由に変更し、`document` に該当要素が存在しないヘッドレス環境でも一切例外が出ないようにする。
2. **`src/audio/render-engine.js`（新規、必要に応じてサブモジュール分割可）への抽出**
   - `buildGraph`、発音関数群（`playDrum`, `playSynth`, `playPitchedNote`, `playSample` 等）、`scheduleTick` / オートメーション / ダッキング、`audibleTracks`、`stemTracks`、`wavDuration`、`renderWav`、`encodeWav` を DOM 非依存モジュールとして切り出し、`src/main.js` からはそれを `import` して使う形にリファクタリングする。
   - ※ 既存のライブ再生・フリーズ・ステム書き出し・プラグイン機能が1ミリも壊れないよう、グローバル `state` を暗黙参照していた箇所は引数 `project` を優先参照するよう整理すること。
3. **`tests/headless-runner.html` の拡張**
   - `window.__MUSE_HEADLESS__` に以下の高水準 API を追加する：
     - `renderProject({ project, startBar, endBar, stems = false, wavFormat = 'pcm24' })`: V1 または V2（`isProjectV2` なら `migrateV2ToV1` で変換、16小節超の曲尺もレンダリング可能にすること！）を受け取り、マスター WAV（および `stems: true` 時は各トラックの AudioBuffer / WAV）をレンダリングする。
     - `analyzeProject({ project, startBar, endBar, includeStems = true })`: オフラインレンダリングを実行し、Issue M2-2 の `buildMixAnalysisReport` による客観音響診断 JSON を返す。
4. **`tests/headless-render.test.mjs` への検証追加**
   - `index.html`（フル UI）のゴールデン WAV 一致テストが引き続きパスすることを確認する。
   - `tests/headless-runner.html`（UI なし）にデモプロジェクト JSON と 20小節の IR v2 プロジェクト JSON をそれぞれ渡し、`analyzeProject` と `renderProject` が正常に完了することをテストする。

### やらないこと
- 既存の音色アルゴリズムやミックス計算式を変更しない（`tests/fixtures/demo-baseline.json` との出音パリティを維持すること）。

### 受け入れ条件
- [ ] `src/audio/**/*.js` 内に `document.` や `$()` の呼び出しが 0 件である。
- [ ] `index.html` の既存デモ書き出しパリティテストが `demo-baseline.json` と一致してパスする。
- [ ] `tests/headless-runner.html` 単体で V1 / V2 プロジェクト（16小節超を含む）のレンダリングと `buildMixAnalysisReport` 取得が動作する。
- [ ] `npm test` がすべてパスする。

### 参考
- `src/main.js`（`buildGraph` L1105付近、`audibleTracks` L1811付近、`scheduleTick` L1943付近、`wavDuration` L12539付近、`renderWav` L12612付近）
- `tests/headless-runner.html`
- `tests/fixtures/demo-baseline.json`

---

## Issue M2-4: IR v2 用のトランザクション編集コマンド層と楽曲サマリ生成を追加する

### 概要
MCP サーバー（および将来の UI）が `MuseProject IR v2` を安全・簡潔・アトミックに編集できるよう、`src/core/commands.js` にコマンド実行エンジン・音楽時間ヘルパー・Undo/Redo 履歴管理・トークン節約用プロジェクト要約関数を実装してください。

### やること
1. **`src/core/commands.js`（新規）**
   - 音楽時間⇔Tick（`960 PPQN`）変換ヘルパー：
     - `barBeatToTick(project, { bar, beat = 1 })` / `beatsToTicks(project, durationBeats)`（拍子変更 `timeSignatures` も考慮）。ノート入力で `tick` 直指定と `{ bar, beat, durationBeats }` 指定の両方を受け付ける。
   - `ProjectSession`（または純粋状態＋履歴スタック管理クラス／関数群）：
     - `getOverview({ includeBarSummary = true } = {})`: 全ノート生配列を含めず、メタ情報・テンポ・拍子・キー／転調・セクション・コード進行・バス一覧・各トラックの設定＆小節ごとのノート数／音域サマリを返す（`docs/mcp-protocol.md` の `project_get_overview` 用）。
     - `setArrangementStructure(params)`: `totalBars`, `initialBpm`, `tempoMap`, `timeSignatures`, `initialKey`, `modulations`, `sections`, `chords` の部分更新。
     - `configureTrack(params)`: トラックの `add` / `update` / `remove`（`name`, `kind`, `role`, `outputBusId`, `instrument`）。
     - `readClipNotes({ trackId, startBar, endBar })`: 指定小節範囲にかかるノートと CC ポイントを返す。
     - `writeClipNotes({ trackId, startBar, endBar, mode = 'replace_range', notes = [], controllers })`: 指定範囲のノート置き換え（`replace_range`）または追記マージ（`merge`）、および `cc1` / `cc11` / `cc64` 等の書き込み。オプションで簡易 `humanize: { timingTicks, velocityRange, seed }`（決定論的 PRNG 使用）をサポートすると AI 打ち込みに有用。
     - `writeAutomation({ targetId, param, points, clearRange })`
     - `configureBus(params)` / `setChannelStrip(params)` / `setMasterChain(params)`
     - `applyBatch(operations)` / `undo()` / `redo()`: 複数操作を 1 トランザクションとして適用し、途中でバリデーションエラー（`validateProjectV2` 失敗等）が起きた場合は変更前の状態へ完全ロールバックする。
2. **`tests/commands-v2.test.mjs`（新規）** ＆ **`package.json` の `test:unit` 更新**
   - 音楽時間（`bar: 2, beat: 2.5, durationBeats: 0.5` → 4/4拍子で `tick: 5280, duration: 480`）によるノート書き込み・範囲差し替え・読み出しテスト。
   - `applyBatch` 途中で不正値が混入した際のアトミックロールバックテスト。
   - `undo()` / `redo()` による完全復元テスト。
   - `getOverview()` がノート生配列を含まず正確な小節別密度を返すテスト。

### やらないこと
- DOM や Web Audio API への依存を入れない。

### 受け入れ条件
- [ ] すべての編集操作後に `validateProjectV2` が保証される。
- [ ] バッチ操作の失敗時に状態が一切破壊されない（アトミック性）。
- [ ] `npm run test:unit` および `npm test` がすべてパスする。

### 参考
- `docs/mcp-protocol.md`（第2節）
- `docs/project-ir-v2.schema.json`
- `src/core/schema-v2.js`

---

## Issue M2-5: `muse-daw-mcp` サーバー MVP と音響解析 Closed-Loop E2E テストを実装する

### 概要
`docs/mcp-protocol.md` に基づき、AI エージェントが標準 MCP（Model Context Protocol: JSON-RPC 2.0 over stdio）経由で「楽曲構成 → トラック・音色設定 → 960 PPQN 打ち込み → オフラインレンダリング＆客観音響解析 → ミックス修正 → WAV/MIDI 書き出し」の閉ループを実行できる `mcp/server.mjs` を実装してください。

### やること
1. **外部 SDK 非依存の軽量 MCP JSON-RPC サーバー（`mcp/server.mjs`）**
   - オフライン環境でも追加パッケージなしで動作するよう、Node.js 標準モジュールのみで MCP (JSON-RPC 2.0 over stdio、`initialize`, `notifications/initialized`, `tools/list`, `tools/call`, `ping`) を実装する（改行区切り JSON-RPC および `Content-Length` ヘッダー形式の両方、または標準 MCP stdio 改行区切り JSON-RPC に準拠すること）。
2. **バックエンド抽象と Route A 常駐 Headless レンダラ（`mcp/backends/`）**
   - `mcp/backends/backend-interface.mjs`:
     - `PatchResolver`（抽象 `patchId` → 内蔵シンセ／ドラムプリセット設定への解決カタログ、`catalog_search_sounds` のデータソースも兼ねる）
     - `AudioBackendAdapter` インターフェース（`analyzeMix`, `renderExport`, `dispose`）
   - `mcp/backends/web-headless.mjs`:
     - `tools/dev-server.mjs` と `playwright-core`（Windows の Chrome/Edge および Linux の `CHROMIUM_PATH` / `/usr/bin/chromium` 等を自動検出）を使い、`tests/headless-runner.html` をオンデマンド起動＆常駐再利用して `analyzeMix` と `renderExport`（16bit WAV / 24bit 48kHz WAV / 32bit float WAV / ステム出力）を実行する。
3. **セッション・スナップショット管理とツール群（`mcp/session-store.mjs`, `mcp/tools/`）**
   - `docs/mcp-protocol.md` のツール群（`project_manage`, `project_get_overview`, `arrangement_set_structure`, `catalog_search_sounds`, `track_configure`, `clip_read`, `clip_write`, `automation_write`, `project_batch_edit`, `bus_configure`, `mixer_set_channel`, `master_set_chain`, `audio_analyze_mix`, `audio_ab_compare`, `audio_export`）を実装する（※ `browser_preview_sync` は任意接続の no-op / ステータス返却スタブでも可）。
   - `package.json` の `"scripts"` に `"mcp": "node mcp/server.mjs"` を追加する。
4. **Closed-Loop E2E テスト（`tests/mcp-closed-loop.test.mjs`）**
   - 子プロセス（またはストリーム結合）で `mcp/server.mjs` を起動し、JSON-RPC で以下の一連の AI 制作ループを実行して検証する：
     1. `tools/list` で全ツールスキーマが取得できること
     2. `project_manage` (`create`) → `arrangement_set_structure`（8小節、120 BPM、Am キー）
     3. `catalog_search_sounds` で音色を検索 → `track_configure` でドラム・ベース・グランドピアノの 3 トラックを構成
     4. `clip_write` で各トラックにノートとペダル（CC64）を打ち込み
     5. `project_manage` (`snapshot`) → `audio_analyze_mix` で LUFS・True Peak・7帯域 RMS を取得
     6. `mixer_set_channel` & `master_set_chain` で EQ ローカット・音量・マキシマイザーを調整 → `audio_ab_compare` でスナップショットとの LUFS / 帯域差分が返ること
     7. `audio_export` (`wav24_48k`) で一時ディレクトリに 24bit / 48kHz WAV が正常に書き出されること（ブラウザ未導入環境ではレンダリングステップのみ適切にスキップまたはモックバックエンドテストと併用すること）
5. **`README.md` への MCP 利用方法追記**
   - Claude Desktop / Antigravity / Cursor / Codex 等の MCP 設定例（`"command": "node", "args": ["/path/to/muse-daw/mcp/server.mjs"]`）を簡潔に追記する。

### やらないこと
- 重い外部 npm 依存を追加しない（既存の `playwright-core` と Node.js 標準モジュールだけで完結させる）。
- 周波数マスキングのヒューリスティック警告は入れない。

### 受け入れ条件
- [ ] `node mcp/server.mjs` が MCP stdio サーバーとして起動し、`tools/list` と全主要 `tools/call` が動作する。
- [ ] AI が MCP ツール呼び出しだけで作曲 → 客観音響解析 → ミックス修正 → A/B比較 → 24bit/48kHz WAV 出力まで完走できることが `tests/mcp-closed-loop.test.mjs` で自動検証されている。
- [ ] `npm run test:unit` および `npm test` がすべてパスする。

### 参考
- `docs/mcp-protocol.md`
- `docs/architecture.md`
- `src/core/commands.js`（Issue M2-4）
- `tests/headless-runner.html`（Issue M2-3）
