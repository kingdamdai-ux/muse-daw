# Milestone 11 — プロ信号経路完成・タイムライン Audio WSOLA ワープ＆ループ・SMF 960 PPQN インポート・CLAP Host v8 2入力サイドチェイン＆カスタムサンプラー・AI 自律ミキシング（M11-1 〜 M11-5）

## 目標

Milestone 10 で完成したフルチェーン CLAP FX v7・実音低域サイドチェイン・空間バス M/S EQ・`audio_auto_master`・Bus Stems 出力基盤（全 162 テスト）をさらに引き上げ、商用 DAW 水準のオーディオ時間軸制御、外部 MIDI 資産の双方向運用、信号経路の完全化、ネイティブ 2 入力サイドチェイン FX ＆カスタムサンプラー音源、および **AI 自律ミキシング（`audio_auto_mix`）→ 自律マスタリング（`audio_auto_master`）の二段閉ループ制作** を完成させる：

1. **プロ信号経路の完成（`M11-1`）**: IR v2 定義済み `sends[].preFader` の実配線、`master.inserts` 上の Web M4 DSP（`vca-compressor` / `transient-shaper` / `dynamic-eq`）実配線（`clap-fx` との混在多段バウンス対応）、Aux Return（Reverb / Delay）ステム出力（`includeReturns`）、および `browser_preview_sync` の `previewStems` アセットパス引き回し修正。
2. **タイムライン Audio WSOLA ワープ＆シームレスループ（`M11-2`）**: 4 次 Butterworth アンチエイリアス＋ステレオ位相リンク WSOLA によるピッチ独立タイムストレッチ（`warp` / `stretchRatio` / `sourceBpm`）とマイクロクロスフェード付きシームレスループ（`loop`）対応（フルレンダリングと `startBar > 1` 部分シークのサンプル精度一致）。
3. **Standard MIDI（`.mid`）960 PPQN インポート ＆ クリップ変換（`M11-3`）**: 純粋 JS SMF（Format 0/1）デコーダによる `midi_import`（任意 PPQN → `960 PPQN`、テンポ／拍子／調号／CC／PitchBend／GM ドラム＆音色推論）と、モチーフの複製・反復・移調・ベロシティ調整・クオンタイズを行う `clip_transform`。
4. **C++ CLAP ホスト v8（2 入力外部サイドチェイン FX）＆ ローカル WAV/FLAC サンプラー音源（`M11-4`）**: CLAP FX の第 2 ステレオ入力バス（Port 1）へ任意のトラック／グループ音声を供給する `version == 8`（`sidechainSourceId`）、およびローカル WAV / FLAC ワンショットをゼロ Base64 でポリフォニック楽器・カスタムドラムキット化する `sampler_configure`（`patchId: "user-sampler"`）。
5. **AI 自律ミキシング（`audio_auto_mix`）・ステム詳細テレメトリ・UI 統合・総合実曲「Aetherial Pulse」（`M11-5`）**: ステム別 `lraLu` & `stereo` 指標追加、ロール別ゲインステージング＋不要低域 HPF＋ERB マスキング `dynamic-eq` 自動ポケット形成を単一 Undo で行う `audio_auto_mix`、ブラウザ UI バッジ統合、および 32 小節・128 BPM の新フラッグシップ実曲検証。

`main`（M10 統合済み `a914feb` 以降）を起点に、**M11-1 → M11-2 → M11-3 → M11-4 → M11-5** の順で 1 件ずつ段階コミット（または PR）を作成する。既存の全 162 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs`（`browser validation rules match every constraint in the documented schema`）で `assert.deepEqual` 検査されている。スキーマ変更時は必ず両ファイルを同一キー・同一制約で同時更新すること。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio / Node 非依存、`src/audio/*` は DOM / Node 非依存を厳守する。
- **エンジン非依存・ポータブル IR v2**: ローカルファイルパス、Base64 波形、`.clap` パス、生 SHA-256（`muse-asset://<sha256>.<ext>` 論理 URI を除く）、`bindings.native` は `MuseProject IR v2` に一切保存しない。
- **客観解析と編集の分離**: `audio_analyze_mix` は引き続き読み取り専用の客観計測ツールとして維持し、ミックス変更は明示的に `audio_auto_mix` が呼ばれたときのみ単一 Undo 履歴として実行する。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M11-1 — プロ信号経路完成（Pre-Fader・Master Web DSP・Aux Return Stems）** | `sends[].preFader` 実配線、`master.inserts` の Web M4 DSP 実配線＆Hybrid 多段バウンス、`audio_export` の `includeReturns?: boolean`、`previewStems` の `assetPaths` 引き回し修正。 | トラックフェーダー `-120 dB` でも `preFader: true` センドから残響が出力され、`master.inserts` の Web DSP と `stemMode: "buses", includeReturns: true` のプリマスター合算一致が検証される。 |
| **M11-2 — タイムライン Audio WSOLA ワープ＆シームレスループ** | `clip` と `audio_clip_write` に `warp`, `stretchRatio`, `sourceBpm`, `loop` を追加し、`src/audio/dsp/warp.js` のステレオ同期 WSOLA でシーク整合再生を実装。 | ピッチを変えずにテンポ伸縮（および長さを変えずにピッチシフト）・ループ展開され、`startBar: 1` フル出力と `startBar > 1` 部分出力が誤差 `< 1e-4` で一致する。 |
| **M11-3 — SMF 960 PPQN インポート（`midi_import`）＆ `clip_transform`** | `src/core/midi-smf.js`（Format 0/1 純粋 JS デコーダ）、MCP `midi_import`、および複製・反復・移調・クオンタイズ編集ツール `clip_transform`。 | `encodeMidi` → `midi_import` で `960 PPQN` ノート・CC・テンポ・拍子が往復一致し、`clip_transform` が単一 Undo（`project_batch_edit` 併用可）で動作する。 |
| **M11-4 — CLAP Host v8（2入力サイドチェインFX）＆ `user-sampler`** | `muse-clap-host.exe` v8（Port 1 `sidechainPath` 供給）＆ `insertEffect.sidechainSourceId`、およびゼロ Base64 サンプラー `sampler_configure`（`patchId: "user-sampler"`）。 | `reference-delay-fx` と `Surge XT Effects.clap` への外部サイドチェイン音声供給およびキャッシュ再利用が動作し、ローカル WAV/FLAC ワンショットがポリフォニック楽器／キットとして鳴る。 |
| **M11-5 — `audio_auto_mix`・ステム詳細指標・UI 統合・実曲「Aetherial Pulse」** | ステム `lraLu` & `stereo` 指標、AI 自律ミキシング `audio_auto_mix`、ブラウザ UI バッジ統合、32 小節・128 BPM 実曲 `aetherial-pulse.mjs`。 | `audio_auto_mix` がマスキング削減＆ヘッドルーム整列を 1 Undo で達成し、`audio_auto_master` と連携した 32 小節実曲「Aetherial Pulse」実機テストがすべてパスする。 |

---

## Issue M11-1: プロ信号経路の完成（Pre-Fader Sends・Master Web M4 DSP・Aux Return Stems・Preview Assets 修正）

### 概要
IR v2 スキーマに定義済みだった `channel.sends[].preFader` と `master.inserts` の Web M4 DSP（`vca-compressor` / `transient-shaper` / `dynamic-eq`）を実音声グラフへ接続し、さらにバスステム出力で空間リターン（Reverb / Delay）を含められる `includeReturns` と `previewStems` のアセットパス引き回しを整備してください。

### やること
1. **`sends[].preFader` のマイグレーション＆音声配線（`src/core/migrate-v1.js`, `src/audio/render-engine.js`, `src/ui/project-v2.js`, `src/main.js`）**
   - `migrate-v1.js`: `channel.sends` の `preFader: true` と V1 トラックの `reverbPreFader: true` / `delayPreFader: true` を双方向ラウンドトリップさせる（`false` または未指定時は従来通りフィールド自体を出力せず、既存マイグレーションテストと `demo-baseline.json` を 1 ビットも変えないこと）。
   - `render-engine.js`:
     - トラックに `reverbPreFader` も `delayPreFader` も設定されていない既定時は、既存のチャンネル配線（`inputs.get(source)` → `eqInput` → ... → `duck.gain` → `dry` & `sends`）を一切変更しない。
     - いずれかのセンドが `preFader === true` のトラックでは、前段のトラックフェーダー（通常トラックは `inputs.get(track)`、`drum` トラックは `drumBus`；個別ドラムピース `part.vol` / `part.pan` はそのまま維持）をユニティ（`gain = 1, pan = 0`）とし、`duck.gain` の直後に `postFader = trackInput(track, ...)` を置いて `track.vol` / `track.pan` および `vol` / `pan` オートメーションを `postFader` 側へ適用する。
     - `preFader === true` のセンドは `postFader` 前の `duck.gain` から分岐し、`preFader` でないセンドおよび `dry` 出力は `postFader.output` から分岐する（ただし `trackMuted(track, project)` または他トラックの Solo により当該トラック自体が非可聴の場合は Pre-Fader センドも出力しない）。
2. **`master.inserts` の Web M4 DSP 実配線と Hybrid 多段統合（`src/audio/dsp/route-effects.js`, `src/audio/route-project.js`, `src/audio/project-render.js`, `src/audio/render-engine.js`, `mcp/backends/hybrid.mjs`）**
   - `route-effects.js` に `prepareMasterEffects(project)` を追加し、`project.master?.inserts` 内の有効な `isTrackEffect(effect.type)` を正規化して返す。`prepareProjectRouteAudio` の戻り値に `masterEffects` を含める。
   - `render-engine.js`:
     - `routeEffectsReady` の条件に `!bypassMaster && audioProject.masterEffects?.length > 0` を追加する。
     - マスターチェーンにおいて Master M/S EQ（`masterFilters`、または `masterFx` 注入時の `masterInput`）の直後、`first ?? last`（`multiband` / `compressor` / `maximizer` / `limiter` / `output`）の直前に `routeAudio.masterEffects` の `AudioWorkletNode` 列を直列接続する（`@master` バウンス時 `bounce === '@master'` でも `masterFilters` → `masterEffects` → `c.destination` の順に通す）。
   - `hybrid.mjs` & `project-render.js`:
     - `project.master.inserts` に Web M4 DSP と `clap-fx` が混在する場合（例：`dynamic-eq` → `clap-fx` → `vca-compressor`）、Group Bus の多段バウンスと同様に、各有効 `clap-fx` より前の Web インサートのみを `pre.master.inserts` に入れて `@master` バウンス→`clap-fx` 処理を行い、`project-render.js` で `audioProject.masterFx` が存在する場合は最後の有効 `clap-fx` より後ろの Web インサート（`master.inserts.slice(last + 1)`）のみを `prepareProjectRouteAudio` に渡す。
3. **Aux Return Stems 出力（`mcp/tools/schemas.mjs`, `src/audio/project-render.js`, `src/audio/render-engine.js`, `docs/mcp-protocol.md`）**
   - `audio_export` の入力スキーマにオプショナルな `includeReturns: boolean` を追加する（`includeReturns: true` で `stems` が真でない場合は明快なエラーを投げる。`clapToolSchemas` では Aux DSP 非対応のため含めない）。
   - `project-render.js` / `render-engine.js`:
     - `includeStems && includeReturns` のとき、有効かつ非ミュートで送信元可聴トラックが存在する Aux バス（`reverb`, `delay`）ごとに、当該 Aux バスのウェット戻り信号（Pre-FX Aux M/S EQ ＋ FDN / IR / Convolver / Ping-Pong Delay ＋ `verbWet` / `delayWet` レベル＆Aux オートメーション適用後、マスターチェーン前）をマスター／他ステムと同一フレーム長でレンダリングし、ZIP アーカイブおよび `stems` メタデータ（例：`trackId: bus.id`, `name: bus.name`, `role: 'aux'`）に追加する。
4. **`browser_preview_sync` の `previewStems` アセットパス引き回し修正（`mcp/tools/index.mjs`）**
   - `syncBrowserPreview` 内の `backend.previewStems?.(project, new URL(base), paths)` に第 3 引数 `paths` を渡し、`muse-asset://` タイムライン音声やサンプラー音源を含む Hybrid プロジェクトでも `previewStems` 内の Web ドライ／グループ／マスターバウンスが失敗しないようにする。
5. **テストの追加**
   - `tests/mcp-closed-loop.test.mjs` & `tests/headless-render.test.mjs`:
     - トラックの `gainDb: -120`（ドライ完全無音）でも `sends: [{ busId: 'reverb', gainDb: 0, preFader: true }]` によりリバーブ成分がマスターに出力されること（`preFader: false` では無音になること）。
     - `master_set_chain` の `inserts` に `dynamic-eq` / `vca-compressor` を設定した際、Web 単体および Hybrid の双方でマスター出力波形に実効反映されること。
     - `stemMode: 'buses', includeReturns: true` で書き出した Group Stems ＋ Direct Stems ＋ Aux Return Stems のサンプル和が、マスター処理オフ（`master: { gainDb: 0 }`）のフルミックス波形と高精度一致（RMS 差 `< -60 dBFS`）すること。

### 受け入れ条件
- [ ] `demo-baseline.json` および既存の全 162 テストが 100% 維持される。
- [ ] `preFader`・`master.inserts` Web DSP・`includeReturns`・`previewStems` `assetPaths` がすべてパスする。

---

## Issue M11-2: タイムライン Audio WSOLA ワープ＆シームレスループ（ピッチ独立タイムストレッチ・BPM 追従）

### 概要
`render-engine.js` 内の 4 次 Butterworth アンチエイリアス＋ステレオ位相リンク WSOLA アルゴリズムを共通 DSP モジュールへ抽出し、タイムライン Audio クリップ（`audio_clip_write`）で **ピッチを変えずに時間を伸縮するタイムストレッチ（および長さを変えずにピッチを変えるピッチシフト）**、**`sourceBpm` からの楽曲テンポ自動追従**、および **マイクロクロスフェード付きシームレスループ（`loop`）** を実装してください。

### やること
1. **スキーマと MCP ツール拡張（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `src/core/commands.js`, `mcp/tools/schemas.mjs`）**
   - `$defs.clip.properties` および `audio_clip_write` の入力スキーマに以下を追加する（両スキーマファイル完全一致）：
     - `warp`: `{ type: "boolean" }`（省略時 `false`）
     - `stretchRatio`: `{ type: "number", minimum: 0.25, maximum: 4 }`（ソース進行速度倍率：`2.0` で半分の時間＝2倍速、`0.5` で2倍の時間＝半速、ピッチ維持）
     - `sourceBpm`: `{ type: "number", minimum: 20, maximum: 400 }`（素材本来の BPM。指定時はクリップ開始位置の楽曲テンポ `localBpm` から `localBpm / sourceBpm` で自動ストレッチ）
     - `loop`: `{ type: "boolean" }`（省略時 `false`。`true` のとき `durationTicks` 区間全体にわたって素材区間を反復再生）
   - `commands.js` の `writeAudioClip`:
     - `stretchRatio` と `sourceBpm` が同時指定された場合はエラーにして曖昧さを防ぐ。
     - ワープ有効判定を `const warped = Boolean(warp || stretchRatio !== undefined || sourceBpm !== undefined)` とする。
     - `durationBeats`（および `durationTicks`）未指定時の既定クリップ長計算において、`warped` が真のときは `pitchCents` で長さをスケーリングせず、`rate = stretchRatio ?? (sourceBpm ? tempoAtTick(project, startTick) / sourceBpm : 1)`（`0.25..4` の範囲外になる場合はエラー）を用いて `(asset.durationSec - audioOffsetSec) / rate` から `durationTicks` を算出する。`warped` が偽のときは M10 既存の varispeed 計算を維持する。
     - 指定された `warp`, `stretchRatio`, `sourceBpm`, `loop` をクリップに保存する。
2. **ステレオ同期 WSOLA ＆ ループ DSP モジュール（`src/audio/dsp/warp.js`, `src/audio/render-engine.js`, `src/audio/timeline-audio.js`）**
   - 新規 `src/audio/dsp/warp.js`（純粋 Web Audio / TypedArray、DOM・Node 非依存）を作成し、`render-engine.js` の `filterSamplerChannel` とステレオ共通グレイン探索 WSOLA を抽出・汎用化する：
     - `warpAudioRegion(context, buffer, { offsetSec = 0, sourceDurationSec, stretchRatio = 1, pitchCents = 0, reverse = false })`:
       - 対象ソース区間 `[firstFrame, endFrame)` を切り出し（`reverse` が真ならサンプル反転を適用）、`stretchRatio`（グレイン進行比）と `pitchRatio = 2 ** (pitchCents / 1200)`（グレイン内読み出し比、`pitchRatio > 1` 時は 4 次 Butterworth LP アンチエイリアス適用）で WSOLA 合成した 1 周期分の `AudioBuffer` を生成する。同一 `(buffer, firstFrame, endFrame, stretchRatio, pitchCents, reverse)` に対して `WeakMap` でキャッシュする。
   - `timeline-audio.js`:
     - `!warp && stretchRatio === undefined && sourceBpm === undefined && !loop` の既定時は、M10 既存の再生経路（`playbackRate.value = rate`）をそのまま使用する。
     - ワープまたはループ有効時は：
       - `warped` が真なら `effectiveStretch = stretchRatio ?? (sourceBpm ? tempoAtTick(project, start * V1_TO_V2_TICK_SCALE) / sourceBpm : 1)`（`0.25..4` クランプ）と `pitchCents` で 1 周期バッファ（再生レート `1.0`）を得る。`warped` が偽で `loop: true` のみ指定された場合は `pitchCents` を varispeed 適用またはリサンプルした 1 周期バッファを得る。
       - `loop: true` のときは、クリップ全体の秒数 `clipSpanSec = secondsBetweenTicks(project, start, end)` にわたって 1 周期バッファを反復配置する（周期境界でのクリックノイズを防ぐため、周期長が十分長い場合は末尾・先頭 64 サンプル程度の滑らかなマイクロクロスフェードで繋いだループバッファまたはサンプル整合スケジュールを構成する）。
       - 再生開始位置 `elapsed` と再生長 `last - elapsed`・フェード包絡（`fadeInSec` / `fadeOutSec`）をタイムライン基準で切り出すことで、**`startBar: 1` フルレンダリングと `startBar > 1` 部分レンダリングがサンプル精度で一致** するようにする。
3. **テストの追加**
   - `tests/commands-v2.test.mjs`: `warp: true, pitchCents: 1200` で既定 `durationTicks` が変化しないこと、`sourceBpm: 120` を `150 BPM` 楽曲に置くと既定秒数が `120 / 150` 倍（同じ拍数）に揃うこと、および `stretchRatio` と `sourceBpm` の同時指定や範囲外値のバリデーション拒否テスト。
   - `tests/headless-render.test.mjs`:
     - 440 Hz 正弦波 WAV（1 秒）に対し `warp: true, stretchRatio: 0.5, pitchCents: 0` で長さが 2 秒に伸びつつ基本周波数が `440 Hz`（`±3%` 以内）に保たれること、また `warp: true, stretchRatio: 1.0, pitchCents: 1200` で長さが 1 秒のまま周波数が `880 Hz`（1 オクターブ上）になること。
     - `loop: true` で 1 小節素材を 4 小節クリップに展開した際、4 小節すべてに音声が出力され、かつ `startBar: 1` フルレンダリングの 3 小節目と `startBar: 3` 部分レンダリングの先頭が誤差 `< 1e-4` で一致すること。

### 受け入れ条件
- [ ] ワープ／ループ未指定クリップの既存挙動・全テストが 100% 維持される。
- [ ] ピッチ独立タイムストレッチ・`sourceBpm` 追従・シームレスループ・部分シーク一致がすべてパスする。

---

## Issue M11-3: Standard MIDI（`.mid`）960 PPQN インポート（`midi_import`）＆ クリップ変換（`clip_transform`）

### 概要
外部の Standard MIDI File（`.mid`、Format 0 / 1）を `960 PPQN` 精度で IR v2 に取り込む **`midi_import`** と、既存フレーズの複製・反復展開・移調・ベロシティ調整・グリッドクオンタイズを 1 コールで行う **`clip_transform`** を追加してください。

### やること
1. **純粋 JS `960 PPQN` SMF デコーダ（`src/core/midi-smf.js`）**
   - DOM / Web Audio / Node 非依存（`Uint8Array` / `ArrayBuffer` + `DataView`）の `parseSmfBytes(bytes)` を実装する：
     - `MThd` 検証：Format `0` または `1`、拍ベース正整数 `division`（SMPTE 負 division は明快なエラーで拒否）。
     - 各 `MTrk` チャンク解析：VLQ デルタタイム、Running Status、Note On（`0x90, vel > 0`）と Note Off（`0x80` または `0x90, vel == 0`）の `(channel, pitch)` FIFO ペアリング（未閉ノートはトラック終端でクローズ、最小長 `>= 1` tick）、Control Change（`0xb0` → `cc0`..`cc127`）、Pitch Bend（`0xe0` → `pitch`: `0..16383`）、Program Change（`0xc0` → 最初のプログラム番号を記録）、SysEx スキップ、`0xff 0x2f` End of Track 検証。
     - メタイベント：トラック名（`0xff 0x03`）、テンポ（`0xff 0x51` → `bpm = 60000000 / us`、`4..1000` クランプまたは検証）、拍子（`0xff 0x58` → `numerator`, `denominator = 2 ** dd`）、調号（`0xff 0x59` → シャープ／フラット数 `-7..7` と長短調 `0|1` から `root: 0..11`, `scale: 'major' | 'minor'` への変換）。
     - すべての時刻を `Math.round(rawTick * 960 / division)` で `V2_PPQN = 960` に変換する。
     - GM チャンネル＆プログラムからの既定音色推論ヘルパー：`channel === 9`（MIDI Ch.10）は `{ kind: 'instrument', patchId: 'sfz-acoustic-kit', role: 'rhythm_drums' }`、それ以外は Program Change 番号帯（Piano `0..7` → `sfz-grand-piano`, Bass `32..39` → `sfz-electric-bass` / `synth-bass`, Guitar `24..31` → `sfz-acoustic-guitar`, Strings `40..51` → `sfz-strings-ensemble`, Brass `56..63` → `sfz-brass-ensemble`, Synth Lead `80..87` → `synth-lead`, Pad `88..95` → `synth-pad` 等、未指定時は `sfz-grand-piano`）へマッピングする。
2. **セッション編集コマンド：`importMidiData` ＆ `transformClips`（`src/core/commands.js`）**
   - `importMidiData(project, { parsed, targetTrackId, startBar = 1, mode = 'append_tracks', importTransport = false, importHarmony = false, transposeSemitones = 0 })`:
     - `importTransport: true` のとき（`targetTrackId` 未指定時）、SMF の拍子・テンポマップ（tick 0 は `initialBpm`、以降は `tempoMap` `curve: 'step'`）を反映し、ノート終端が収まるよう必要に応じて `transport.totalBars` を拡張する（上限 `4096` 小節）。`importHarmony: true` で調号イベントがあれば `initialKey` / `modulations` も更新する。
     - `targetTrackId` 指定時は、SMF 内の全チャンネルのノート（ドラム以外のとき `transposeSemitones` 適用、`0..127` クランプまたは検証）と CC を `startBar` オフセット付きで対象トラックへ `replace_range` または `merge` 書き込みする。
     - `mode === 'append_tracks'`（`targetTrackId` 未指定）時は、非空チャンネルグループごとに新規トラックを作成して `startBar` から配置し、追加された `trackIds` と `importedNotes` 件数、`totalBars` を返す。
   - `transformClips(project, { trackId, startBar, endBar, targetStartBar, repeatCount = 1, mode = 'replace_range', transposeSemitones = 0, velocityScale = 1, velocityOffset = 0, quantizeGridBeats, quantizeStrength = 1 })`:
     - `[startBar, endBar]`（小節数 `spanBars = endBar - startBar + 1`）にある MIDI ノート＆コントローラおよび Audio クリップを抽出する。
     - MIDI ノートには：`transposeSemitones`（結果が `0..127` 外ならエラー）、`Math.round(velocity * velocityScale + velocityOffset)`（`1..127` クランプ）、および `quantizeGridBeats` 指定時は小節先頭基準のグリッド間隔 `gridTicks` に対し `tick = Math.round(tick + (nearestGrid - tick) * quantizeStrength)` を適用する。
     - Audio クリップには：`transposeSemitones !== 0` のとき `pitchCents = (clip.pitchCents ?? 0) + transposeSemitones * 100`（`-2400..2400` 検証）を適用する。
     - 出力先 `destStart = targetStartBar ?? startBar` から `repeatCount`（`1..64`）回分（必要なら `totalBars` 超過時は明快な `RangeError`）、各反復区間に `mode`（`'replace_range'` または `'merge'`）で書き込む。
3. **MCP ツール公開（`mcp/tools/midi.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - `editingTools` に `clip_transform` を追加する（`project_batch_edit` 内でも実行可能、`clapToolSchemas` にも含める）。
   - `toolSchemas`（および `clapToolSchemas`）に `midi_import`（引数：`path`, `targetTrackId?`, `startBar?`, `mode?`, `importTransport?`, `importHarmony?`, `transposeSemitones?`）を追加する（ファイルサイズ上限 4 MiB、不正ファイル時はセッション無変更でエラー）。
   - `tests/mcp-closed-loop.test.mjs` の `tools/list` ツール名一覧を更新する。
4. **テストの追加**
   - `tests/core-and-analysis.test.mjs` & `tests/commands-v2.test.mjs`:
     - `480 PPQN` の Format 1 SMF バイト列が `960 PPQN`（正確に 2 倍 tick）に変換され、テンポ・3/4 拍子変更・CC64・PitchBend・Ch.10 ドラムが正しく復元されること。
     - `encodeMidi(project)` で書き出した `.mid` を `midi_import` で新規プロジェクトに取り込んだ際、全トラックのノート（`tick`, `duration`, `pitch`, `velocity`）とコントローラが一致すること。
     - `clip_transform` による 4 小節フレーズの `repeatCount: 2, transposeSemitones: 5, quantizeGridBeats: 0.25` 展開および Undo 1 回での完全復元テスト。

### 受け入れ条件
- [ ] `src/core/midi-smf.js` が純粋 JS で動作し、`midi_import` と `clip_transform` が Web / CLAP / Hybrid 全バックエンドで利用できる。

---

## Issue M11-4: C++ CLAP ホスト v8（2 入力外部サイドチェイン FX）＆ ローカル WAV/FLAC サンプラー音源（`user-sampler`）

### 概要
C++ CLAP ホストを `version == 8` に拡張して Audio FX の第 2 ステレオ入力ポート（Port 1 = Sidechain Key Input）へ別トラック／バスの音声を供給できるようにし、さらに任意のローカル WAV / FLAC ワンショットをゼロ Base64 でクロマチック楽器やカスタムドラムキットとして演奏できる **`sampler_configure`（`patchId: "user-sampler"`）** を実装してください。

### やること
1. **C++ ホスト `version == 8` 外部サイドチェイン FX 入力（`tools/native/render.h`, `host.cpp`, `render.cpp`, `reference-sine.cpp`）**
   - `TrackPlan` に `std::vector<float> sidechainAudio;` を追加し、`parsePlan` で `version == 6 || version == 7 || version == 8` を FX モードとして受理する（v6 / v7 完全後方互換）。
   - `version == 8` では v7 の全機能（`tempoSegments`, `paramEvents`）に加え、オプショナルな `sidechainPath`（絶対パスの 48 kHz ステレオ WAV）を受理して `readWavStereo48k` で `track.sidechainAudio` に読み込む。
   - `render.cpp` の `process` ループ内で、`plan.fx && ports.inputs >= 2 && !plan.sidechainAudio.empty()` のとき、`buses[4]` に対応する `samples[8][i]` / `samples[9][i]` へ `plan.sidechainAudio` の L/R サンプル（`2 * frame < plan.sidechainAudio.size()` の範囲、超過分は `0`）をコピーする。
   - `reference-sine.cpp` の `org.muse-daw.reference-delay-fx` を拡張：
     - `fxAudio` の入力ポート数を `2`（Port 0: Main Stereo, Port 1: Sidechain Stereo、いずれも 2ch stereo）にする（Port 1 未供給時はホスト側でゼロ埋めされているため既存の v6 / v7 テストは 1 ビットも変わらない）。
     - 第 3 パラメータ `"SidechainDuck"`（`id = 2`, `0..1`, 既定 `0.0`）を追加し、`duck > 0` かつ `process->audio_inputs_count >= 2` のとき、サンプル `i` における Port 1 のピーク振幅 `sc = max(|in1L[i]|, |in1R[i]|)` を用いて出力サンプルに `max(0.0, 1.0 - duck * min(1.0, sc * 2.0))` を乗算する。これにより `npm run test:native` 単体で Port 1 サイドチェイン入力によるサンプル精度ダッキングを決定論的に検証できる。
   - `cmake --build tools/native/build --config Release` を実行し、`muse-clap-host.exe` と `reference-sine.clap` を再ビルドする。
2. **`clap-fx` の `sidechainSourceId` スキーマ＆ Hybrid パイプライン（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `src/core/effect-params.js`, `src/core/schema-v2.js`, `mcp/backends/clap.mjs`, `stem-cache.mjs`, `hybrid.mjs`）**
   - `$defs.insertEffect.properties` にオプショナルな `sidechainSourceId: { type: "string", minLength: 1 }` を追加する。
   - `validateEffectSettings`（または `validateProjectV2`）で：`sidechainSourceId` は `type === 'clap-fx'` のみで許可し、参照先が存在するトラック ID またはグループバス ID であり、かつ自己参照や循環参照でないことを検証する。
   - `HybridBackend`: `effect.sidechainSourceId` が指定されている場合、対象トラックのドライステム（CLAP トラックなら `stemMap.get(srcId)`、Web/Audio トラックなら `#renderWebDryStem`）または対象グループバスのプリフェーダーバウンスを取得し、`ClapBackend.renderAudioFx` に `sidechainPath`（`version: 8`）として渡す。`fxStemKey` のハッシュ入力にも `sidechainKey` を含めてキャッシュ整合性を保つ。
3. **ローカル WAV / FLAC サンプラー音源 `user-sampler` ＆ `sampler_configure`（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `src/core/patch-catalog.js`, `src/core/commands.js`, `mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `src/audio/instruments/route-a-patches.js`, `src/audio/route-project.js`）**
   - `routeAPatches` に `{ patchId: 'user-sampler', kind: 'instrument', category: 'sampler', name: 'Custom Multi-Zone Sampler' }` を追加する。
   - スキーマに `$defs.samplerZone` を定義し、`$defs.instrumentSpec.properties` に `zones: { type: "array", minItems: 1, maxItems: 128, items: { $ref: "#/$defs/samplerZone" } }` を追加する：
     - `samplerZone` プロパティ：`assetId`（必須 `string`, `minLength: 1`）、`rootPitch`（`0..127`, 既定 `60`）、`lowPitch`（`0..127`, 既定 `0`）、`highPitch`（`0..127`, 既定 `127`）、`lowVelocity`（`1..127`, 既定 `1`）、`highVelocity`（`1..127`, 既定 `127`）、`gainDb`（`-60..24`）、`pan`（`-1..1`）、`tuneCents`（`-1200..1200`）、`attackMs`（`0..2000`）、`releaseMs`（`1..5000`）、`offsetSec`（`minimum: 0`）、`loopStartSec`（`minimum: 0`）、`loopEndSec`（`exclusiveMinimum: 0`）、`oneShot`（`boolean`）。
     - `validateProjectV2` で各ゾーンの `lowPitch <= highPitch`、`lowVelocity <= highVelocity`、`loopStartSec < loopEndSec`（両方指定時）、および `project.assets[zone.assetId]?.kind === 'audio'` を検証する。
   - 新規 MCP ツール **`sampler_configure`**（Web / Hybrid 対応、`clapToolSchemas` では除外）：
     - 引数：`{ trackId, zones: [{ path, assetId?, rootPitch?, lowPitch?, highPitch?, lowVelocity?, highVelocity?, gainDb?, pan?, tuneCents?, attackMs?, releaseMs?, offsetSec?, loopStartSec?, loopEndSec?, oneShot? }] }`
     - `SessionStore` で各 `zone.path` を `inspectAudio(path)` で検査して `muse-asset://<sha256>.<ext>`（または `assets/` 相対 URI）を解決・登録し、`ProjectSession.configureSampler` で `track.kind = 'instrument'`, `track.instrument = { patchId: 'user-sampler', zones: [...] }` を単一 Undo でコミットする。
     - `SessionStore.audioPaths(project)` を拡張し、`track.clips` だけでなく `track.instrument.zones` が参照する `muse-asset://` も収集する。
   - `route-a-patches.js` & `route-project.js`:
     - `prepareRouteAPatches(project, tracks, sampleRate, assetBase)` に `assetBase` を渡し、`patchId === 'user-sampler'` のトラックでは各ゾーンの音声（`muse-asset://` の場合は SHA-256 整合検証＋`cachedDecode`、`assets/` の場合は既存ロード）をデコードし、`createSfzPatch` のリージョン配列（`pitch_keycenter`, `lokey`, `hikey`, `lovel`, `hivel`, `volume`, `pan`, `tune`, `ampeg_attack`, `ampeg_release`, `offset`, `loop_mode: oneShot ? 'one_shot' : (loopEndSec ? 'loop_continuous' : 'no_loop')`, `loop_start`, `loop_end`, `buffer`）へ変換して再生する。`hasRouteAudio` でも `patchId === 'user-sampler'`（または `track.instrument.zones?.length`）を真と判定する。
4. **テストの追加**
   - `tests/native-clap.test.mjs`: `reference-delay-fx`（v8）に `sidechainPath`（パルス WAV）と `"SidechainDuck": 1.0` を渡した際、パルス区間のみメイン信号が正確に減衰すること。
   - `tests/surge.test.mjs`: `Surge XT Effects.clap` に `sidechainSourceId` を指定して v8 実行とキャッシュヒット（再実行時 `hostRuns` 増分 0）が成立すること。
   - `tests/headless-render.test.mjs` & `tests/mcp-closed-loop.test.mjs`: `sampler_configure` で 440 Hz（`rootPitch: 69`）のワンショット WAV を登録し、MIDI ノート `69` と `81`（1 オクターブ上）を打ち込んでレンダリングした際、それぞれ `440 Hz` と `880 Hz` で発音し、`.muse.json` にローカルパスや Base64 が一切含まれないこと。

### 受け入れ条件
- [ ] C++ CLAP ホスト v1〜v8 の全テストと `Surge XT Effects.clap` サイドチェインテストがパスする。
- [ ] `user-sampler` がヘッドレス書き出し・解析・`browser_preview_sync` のすべてでゼロ Base64 で動作する。

---

## Issue M11-5: AI 自律ミキシング（`audio_auto_mix`）・ステム詳細テレメトリ・UI 統合・総合実曲「Aetherial Pulse」

### 概要
`audio_analyze_mix` のステム指標に `lraLu` と `stereo` 情報を追加したうえで、ロール別ゲインステージング・不要低域ハイパス整理・ERB マスキング検出箇所への `dynamic-eq` 自動ポケット形成を 1 Undo で実行する **`audio_auto_mix`** を実装し、ブラウザ UI バッジ統合と 32 小節・128 BPM の新フラッグシップ実曲 **「Aetherial Pulse」** で Milestone 11 全体を統合検証してください。

### やること
1. **ステム詳細テレメトリ追加（`src/audio/analysis/report.js`, `docs/mcp-protocol.md`）**
   - `buildMixAnalysisReport` の `stems[]` 各要素に `lraLu`（`measureObjectiveAudioMetrics` から取得済み）と `stereo: { phaseCorrelation, lowBandSideDbfs: measureLowBandSideDbfs(channels, sampleRate) }` を追加する（追加レンダリング 0 回）。
2. **新規 MCP ツール `audio_auto_mix`（`mcp/auto-mix.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - 入力スキーマ（Web / Hybrid 対応、`clapToolSchemas` では除外）：
     - `targetHeadroomDbtp`: `{ type: "number", minimum: -18, maximum: -3 }`（既定 `-6.0`）
     - `balanceRoles`: `{ type: "boolean" }`（既定 `true`）
     - `autoHighpass`: `{ type: "boolean" }`（既定 `true`）
     - `unmask`: `{ type: "boolean" }`（既定 `true`）
     - `maxDynamicEqTracks`: `{ type: "integer", minimum: 0, maximum: 16 }`（既定 `4`）
     - `startBar`, `endBar`（任意：解析対象小節範囲）
   - 処理フロー：
     1. `before = await analyzeMix({ project, startBar, endBar, includeStems: true, includeMasking: unmask })` を計測（発音ステムがない／無音ミックス `!Number.isFinite(before.master.integratedLufs)` の場合は無変更でエラーを投げる）。
     2. **`autoHighpass`**: 非ミュートの可聴トラックについて、`role`（またはパッチカテゴリ）が低域主役（`kick`, `sub_bass`, `bass`, `rhythm_drums` 等）でない場合、不要超低域を除去する穏やかな `highpass` バンド（例：`vocal` / `lead` `110 Hz`, `guitar` / `keys` / `brass` / `strings` / `pad` / `arp` / `chords` `85 Hz`, `hihat` / `cymbal` / `percussion` `160 Hz`、`q: 0.707`, `gainDb: 0`）をチャンネル `eq` に設定する（既存の非ハイパスバンドは保持し、8 バンド上限を超えないようにする）。
     3. **`unmask`**: `unmask && before.masking?.findings?.length` のとき、スコア上位のペアから `role` 優先度（`vocal / lead > kick / snare / rhythm_drums > sub_bass / bass > keys / guitar / brass / strings > pad / chords / arp / fx`）に従って「帯域を譲る側」のトラックを選び、まだ `auto-unmask` インサートが付いていないトラック最大 `maxDynamicEqTracks` 本に対して、`{ id: 'auto-unmask', type: 'dynamic-eq', enabled: true, params: { frequencyHz: Math.round(Math.sqrt(f.lowHz * f.highHz)), q: 1.8, thresholdDb: -26, maxCutDb: 3.5, attackMs: 10, releaseMs: 120 } }` を既存 `channel.inserts` を壊さずに追加／更新する。
     4. **`balanceRoles`**: `balanceRoles` が真のとき、発音ステムの `integratedLufs` と `role` 別相対ターゲットオフセット（例：`kick` / `rhythm_drums` / `vocal` / `lead`: `0 dB`, `sub_bass` / `bass`: `-1.5 dB`, `keys` / `guitar` / `brass` / `chords`: `-3.5 dB`, `strings` / `pad` / `arp`: `-5.5 dB`, `fx`: `-7 dB`）から各トラックの相対ゲイン補正量（`±9 dB` 以内にクランプ）を算出し、あわせてマスターチェーン前相当のピーク余裕が `targetHeadroomDbtp` 付近に揃うよう全非ミュートトラックの `channel.gainDb` をシフトする。
     5. すべてのトラック変更を `session.applyBatch(...)` により **単一 Undo 履歴エントリ** としてアトミック適用し（失敗時はセッション完全無変更）、`after = await analyzeMix({ project: session.getProject(), startBar, endBar, includeStems: true, includeMasking: unmask })` を計測して `{ before: before.master, after: after.master, adjustments, maskingBeforeCount, maskingAfterCount }` を返す。
   - `tests/mcp-closed-loop.test.mjs` の `tools/list` アサーションに `'audio_auto_mix'` を追加する。
3. **ブラウザ UI 統合（`src/main.js`, `styles/main.css`）**
   - `.timeline-audio-clips` バッジに `warp` / `stretchRatio` / `sourceBpm` / `loop` 表記（例：`Warp`, `120 BPM`, `Loop`）を追加する。
   - トラックバッジに `user-sampler` のゾーン数バッジ（例：`Sampler (3 zones)`）、`preFader` センドバッジ（`Pre-Fader`）、および `clap-fx` の `sidechainSourceId` バッジ（`CLAP SC`）を表示し、マスターセクションに有効な `master.inserts` バッジを表示する。
4. **総合実曲ショーケース「Aetherial Pulse」（`tools/native/aetherial-pulse.mjs`, `package.json`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:aether": "node tools/native/aetherial-pulse.mjs"` を追加する。
   - **128 BPM・32 小節・11 トラック**（`Intro` 1–4, `Verse` 5–12, `Pre-Chorus` 13–16, `Drop/Chorus` 17–24, `Bridge` 25–28, `Outro` 29–32）の新フラッグシップ実曲「Aetherial Pulse」を構築し、Milestone 11 の全機能を統合する：
     - 生成した `.mid` モチーフを `midi_import` で `960 PPQN` 取り込み ＆ `clip_transform` でサビ（17–24 小節）へ反復・移調展開
     - `sourceBpm: 120` のステレオパーカッション／テクスチャ WAV ループを `warp: true, loop: true, pitchCents: 200` で `128 BPM` にピッチ独立ワープ＆ループ配置
     - 生成したワンショット WAV 群を `sampler_configure`（`user-sampler`）でマルチゾーン・カスタム楽器として演奏
     - `Surge XT Effects.clap`（v8 `sidechainSourceId`）による外部サイドチェイン FX 処理 ＋ `sends[].preFader: true` 残響スウェル ＋ `master.inserts` の Web `dynamic-eq`
     - **`audio_auto_mix`（ロール整列＋不要低域 HPF＋ERB マスキング `dynamic-eq` 解消）→ `audio_auto_master`（基準 WAV トーンマッチ＋`-13.0 LUFS` / `-1.0 dBTP` 収束）** の自律二段仕上げ
     - `.muse.json`、`.wav`（24-bit/48kHz）、`-16bit-dithered.wav`、`.flac`、`.mid`、`-stems.zip`（Track Stems）、および **`-bus-stems.zip`（`stemMode: "buses", includeReturns: true`）** の一気通貫出力。
   - `tests/hybrid.test.mjs` に `Aetherial Pulse` の実機統合テストを追加し、ポータブル IR 検査・Chorus Lift `> 2 LU`・ラウドネス `-13 ± 0.35 LUFS`・True Peak `<= -0.95 dBTP`・`audio_auto_mix` によるマスキングまたはヘッドルーム改善・ステムキャッシュ再利用・Aux Return 込み Bus Stems ZIP 検証を行う。

### 受け入れ条件
- [ ] `npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid`、`node --check src/main.js` がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティが 100% 維持される。
