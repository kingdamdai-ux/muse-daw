# Milestone 8 — Web Audio高速化・CLAPマクロ可視化＆汎用登録・6大生楽器完成・タイムラインAudioクリップ・マスターEQ統合（M8-1 〜 M8-5）

## 目標

Milestone 7 で完成した 32 小節・10 トラック＋サブグループバス＋ドライステムキャッシュ基盤（`MUSE_AUDIO_BACKEND=hybrid`）をさらに磨き上げ、**① Web Audio オフラインレンダリングの大幅高速化**、**② CLAP マクロ実名公開・任意の `.clap` プラグイン登録 CLI・ノート単位デチューン（`detuneCents`）**、**③ 実録アコギ＆実録ブラス SFZ 追加による 6 大スタジオ生楽器の完成**、**④ ボーカル・生録音・ライザー・ループ素材を配置できる MCP タイムライン Audio クリップ統合**、**⑤ マスターバス 8 バンド Parametric EQ と小節・拍ローカライズ診断** を実装する。

`main`（M7 統合済み `20f08b3` 以降）を起点に、**M8-1 → M8-2 → M8-3 → M8-4 → M8-5** の順で 1 件ずつ PR を作成する。既存の全テスト（124 件）および `demo-baseline.json` のゴールデンパリティは 100% 維持する。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M8-1 — Web Audio オフラインレンダリング高速化** | コンテンツキー URL による外部ステム `AudioBuffer` LRU キャッシュ、ステム／マスキング時の未使用空間 DSP（`ConvolverNode`/`FDN`/Delay）＆不要 Worklet 省略、オフライン `diagnostics.js` のタイマー待機除去、連続 `audio_export` のマスター PCM 再利用。 | 出力 PCM が従来と完全一致（`demo-baseline.json` 維持）したまま、同一ドライステムの再デコードが `0回` になり、連続 WAV/FLAC 出力でマスター再レンダリングが省略され、`test:hybrid` の実行時間が大幅に短縮される。 |
| **M8-2 — CLAP マクロ実名公開・汎用 CLAP 登録 CLI・`detuneCents` 対応** | `muse-clap-host.exe --inspect-plugin`、`npm run clap:register` CLI、`catalog_search_sounds` での CLAP マクロ実名ラベル＆初期値公開、および `note.detuneCents`（CLAP `NOTE_EXPRESSION_TUNING` ＋ Route A SFZ/Synth）対応。 | `catalog_search_sounds` で Surge XT 全16音色の有効マクロ名（例：`Cutoff` 等）と初期値が取得でき、汎用 CLI で `.clap` を検査・登録でき、`detuneCents` で実機ピッチが正確にシフトする。 |
| **M8-3 — 実録アコギ ＆ 実録ブラス SFZ 同梱（6大生楽器完成）** | CC0 実録マルチサンプル `sfz-acoustic-guitar`（2vel × 2RR）と `sfz-brass-ensemble`（2vel ＋ `loop_sustain`）を合計 `10 MiB` 以下で同梱しカタログ登録。 | アコギの連打でラウンドロビンが切り替わり、ブラスの長音が滑らかに持続・ベロシティ変化し、6大生楽器すべてを使ったアンサンブルが MCP から解析・書き出しできる。 |
| **M8-4 — MCP タイムライン Audio クリップ統合（ボーカル／ループ／FX対応）** | `audio_clip_write` MCP ツール追加。ローカル `.wav`/`.flac` を Base64 肥大化ゼロでタイムラインの任意小節・拍に配置（オフセット・クリップゲイン・フェード対応）し、M4 DSP・マスキング解析・ブラウザライブ同期に対応。 | 外部 WAV/FLAC を MCP で配置し、他トラックとの ERB マスキング検出・サイドチェイン・ブラウザ実音プレビュー同期・マスター＆ステム書き出しができ、IR v2 に OS 絶対パスが混入しない。 |
| **M8-5 — マスター 8バンド EQ・小節/拍ローカライズ診断・実曲「Velvet Meridian」** | `master_set_chain` に 8 バンド Parametric `eq` を追加。`findings` に 1 始まりの `startBar`/`startBeat`/`peakBar`/`peakBeat`/`valueDb` を付与。全機能を統合した実曲「Velvet Meridian」を追加。 | マスター EQ がミックス全体の帯域バランスを補正し、ピーク／無音診断が正確な小節・拍を返し、Audio クリップ＋6大生楽器＋Surge マクロ造形＋マスター EQ を使う実曲テストが高速にパスする。 |

---

## Issue M8-1: Web Audio オフラインレンダリング ＆ ヘッドレスパイプライン高速化

### 概要
`M7-2` で C++ 側のドライステムはキャッシュ化された一方、Web Audio ヘッドレス側（`WebHeadlessBackend` + `project-render.js` + `render-engine.js` + `diagnostics.js`）で発生している重複デコード・未使用リバーブ畳み込み・タイマースロットリング・連続エクスポート時の重複レンダリングを解消し、出音を 1 ビットも変えずに閉ループ制作速度を高速化してください。

### やること
1. **コンテンツキー URL とデコード済み外部ステム `AudioBuffer` キャッシュ（`mcp/backends/clap.mjs`, `mcp/backends/web-headless.mjs`, `src/audio/project-render.js`）**
   - `ClapBackend.withDryStems` が返す各 `stem` オブジェクトに `key`（`stemKey(...)` の 64 文字 16 進 SHA-256）を含める。
   - `WebHeadlessBackend.withStems` は `stem.key`（`^[a-f0-9]{64}$`）がある場合はランダム UUID ではなく安定した URL `/__muse_stems/<key>.wav` を使って配信する（複数トラックが同一 `key` を共有する場合も安全に参照カウントまたは重複許容で扱うこと）。
   - `src/audio/project-render.js` の `loadExternalStems` に、URL が `/__muse_stems/([a-f0-9]{64})\.wav$` に一致する場合のみ有効な **`AudioBuffer` LRU キャッシュ**（上限 `256 MiB`、`buffer.length * buffer.numberOfChannels * 4` で計算）を導入する。これによりミックス調整・マキシマイザー反復・書き出しのたびに数十 MB の WAV を再 `fetch` + `decodeAudioData` する無駄をゼロにする。
2. **個別ステム／マスキング時の未使用空間 DSP・Worklet 省略（`src/audio/render-engine.js`）**
   - **重要（ステム長の一致維持）**：書き出されるステム WAV の総フレーム数（`duration = wavDuration(...)`）は従来通り全ステムで統一したまま、内部グラフの不要な信号処理だけをスキップする。
   - オフラインレンダリング（`!withMeters`）において：
     - `routing === 'masking'` の場合、または対象 `audioProject.tracks` 内に `track.reverbSend > 0` も `track.automation?.reverbSend` の正のポイントも存在しない場合、`ConvolverNode` への `reverbImpulse` 割り当ておよび `fdnReverb` AudioWorklet の生成・ロードをスキップする（`ConvolverNode` に長尺 96 kHz ステレオ IR をセットすると無音入力でも全区間 FFT 畳み込みが走るため、センド 0 のステムでこれを省く効果が極めて大きい）。同様にディレイセンドが 0 の場合はディレイフィードバック網も未接続にできる。
     - `separateTrack`（`routing === 'stem' || routing === 'masking'`）では、`audioProject.tracks` はすでに当該 1 トラックのみに絞られているため、不要な Worklet モジュール読込や他トラックの `instrumentPatches` 初期化が発生しないことを徹底する。
3. **オフライン解析時の UI タイマー待機除去（`src/audio/analysis/diagnostics.js`, `src/main.js`）**
   - `inspectExportAudio(buffer, arrangementSeconds, track = null, options = {})` に `{ yieldToUi = false }` オプションを導入する。
   - 既定（`yieldToUi: false`、ヘッドレス解析・単体テスト・MCP `audio_analyze_mix`）では `setTimeout(..., 0)` によるイベントループ譲渡を行わず一気に走査する（ヘッドレス Chromium での `4ms〜16ms × 数百回` のタイマースロットリング遅延を解消）。ブラウザ UI のエクスポート前検査（`src/main.js`）から呼ぶ箇所のみ `{ yieldToUi: true }` を渡して UI 応答性を保つ。
4. **連続 `audio_export` 時の直近マスター `AudioBuffer` 再利用（`src/audio/project-render.js`）**
   - `renderProject`（`stems === false` のマスター書き出し）または `renderRange` において、直近 1 回分のマスター `AudioBuffer`（入力プロジェクト JSON ＋ 外部ステムキー一覧 ＋ `startBar`/`endBar` ＋ `sampleRate` のハッシュが完全一致する場合のみ）をキャッシュし、`audio_export` で `.wav` → `.flac` → `.mp3` を連続出力する際に 2 回目以降の `OfflineAudioContext` レンダリングをスキップして即座にエンコードへ進むようにする（ランダム要素のない決定論性を損なわないよう、条件が 1 つでも変われば再レンダリングすること）。
5. **テストの追加**
   - `tests/headless-render.test.mjs` / `tests/clap-backend.test.mjs`:
     - コンテンツキー付き外部ステム URL で 2 回連続 `analyzeProject` を呼んだ際、2 回目の HTTP `GET /__muse_stems/<key>.wav` リクエストが発生せずデコード済み `AudioBuffer` が再利用され、かつ計測結果が完全一致すること。
     - 同一プロジェクトに対する連続 `renderProject`（`pcm24` → `pcm16` / FLAC 相当）でマスター出力が完全一致すること。
     - リバーブセンド `> 0` のステムには従来通りリバーブ余韻が含まれ、センド `0` のステムと同一フレーム長で揃うこと。

### 受け入れ条件
- [ ] `demo-baseline.json` および既存の M1〜M7 全テストが 1 ビットの狂いもなくパスする。
- [ ] `src/audio/*` に DOM 依存や Node 組み込み依存がない。

---

## Issue M8-2: CLAP シンセマクロ実名公開・汎用 CLAP 登録 CLI・ノート単位デチューン（`detuneCents`）

### 概要
AI が `catalog_search_sounds` を呼んだ時点で各 CLAP パッチの `macro1`〜`macro8` が何のノブ（`"Cutoff"`, `"Space"`, `"Bell"` 等）なのかと初期値を正確に把握できるようにし、さらに Surge XT 以外の任意の Windows x64 `.clap` シンセを検査・登録できる汎用 CLI（`npm run clap:register`）と、ノート単位のマイクロピッチ表現 `note.detuneCents`（`CLAP_EVENT_NOTE_EXPRESSION` ＋ Route A 対応）を追加してください。

### やること
1. **`muse-clap-host.exe --inspect-plugin` の追加（`tools/native/host.cpp`, `render.cpp`, `render.h`）**
   - `argc == 2 && argv[1] == "--inspect-plugin"` モードを追加する。
   - 標準入力から JSON `{ "pluginPath": "<絶対パス.clap>", "pluginId"?: "<任意>", "presetPath"?: "<絶対パス.fxp>" }` を受け取る（`presetPath` 指定時は既存の Surge FXP ヘッダ検査または CLAP `preset_load` を通す）。
   - `pluginId` 未指定時はファクトリ内の全プラグイン記述子（`id`, `name`, `vendor`, `features`）の一覧を返す。`pluginId` 指定時はインスタンスを `init`（および `presetPath` があれば `from_location` ロード）し、ステレオ音声出力／ノート入力ポートの対応可否（`CLAP_NOTE_DIALECT_CLAP`, `CLAP_NOTE_DIALECT_MIDI`）と、`CLAP_EXT_PARAMS` から解決した `macro1`〜`macro8` のメタデータ配列：
     `{ "key": "macro1", "label": "Cutoff", "default": 0.5, "assigned": true }`
     （Surge XT でロード後の名前が `"M1: -"` や `"-"` 等の未割当マクロは `"assigned": false`、実名が付いているものはプレフィックス `"M1: "` を除いたクリーンなラベル `"Cutoff"` 等と正規化初期値 `(default_value - min_value) / (max_value - min_value)`、または `get_value` の現在正規化値！）を標準出力 JSON で返して終了する。
2. **Surge XT 16 音色のマクロメタデータ公開と汎用登録 CLI（`tools/native/surge.mjs`, `tools/native/register-clap.mjs`, `mcp/backends/clap-catalog.mjs`, `package.json`）**
   - `native-patch-map.json`（`version: 2`）の各パッチエントリにオプショナルな `parameters` オブジェクト（例：`{ "macro1": { "min": 0, "max": 1, "default": 0.5, "label": "Cutoff" }, ... }`、有効な割当済みマクロのみ、または `label` 付き）を保持できるようにする。
   - **後方互換の厳守**：既存のテストフィクスチャ（`tests/clap-backend.test.mjs` のレガシー `basic-sine` マップ等、`entry.parameters` を持たないマップ）では従来通り `entry.parameters === undefined` のまま返し、`entry.parameters` が記述されているエントリではバリデーションしたうえで `ClapPatchResolver.search()`（＝`catalog_search_sounds`）の結果に含める（`surge.mjs` の `checkCatalog` も同様に揃えることで `tests/surge.test.mjs` のカタログ一致テストと完全整合させること）。
   - `surge.mjs` / `register-surge.mjs` がマップを生成する際、`--inspect-plugin`（または静的検証済みテーブル＋プローブ照合）により Surge XT 全 16 音色の実マクロラベルと初期値を `parameters` に記録する。
   - **`tools/native/register-clap.mjs`（`package.json` の `"clap:register": "node tools/native/register-clap.mjs"`）** を新規作成：
     - `--plugin <path.clap> [--list] [--map <native-patch-map.json>] [--plugin-id <id>] --patch-id <patchId> --name <name> --category <category> [--preset <path.fxp>]` を受け付け、`muse-clap-host.exe --inspect-plugin` でポート互換性とマクロ情報を検査し、SHA-256 を計算して `native-patch-map.json`（`version: 2`）へ安全に追加／更新する CLI を実装する。
3. **ノート単位 `detuneCents` 対応（CLAP `CLAP_EVENT_NOTE_EXPRESSION` ＆ Route A）**
   - IR v2 の `noteEvent.detuneCents`（`-1200` 〜 `1200` cent、既定 `0`）を全エンジンで有効化する：
     - **C++ CLAP v5 & `reference-sine.clap`（`tools/native/`）**:
       - `clap-render.mjs`（v5）で `note.detuneCents`（`0` 以外の有限数値、`-1200..1200`）がある場合、対応する `on` イベント（または同フレーム直後の `{ frame: first, type: "tuning", noteId, key, semitones: note.detuneCents / 100 }`）を送出する。
       - `render.h` / `host.cpp` / `render.cpp`: `Event` variant に `clap_event_note_expression_t`（`header.type = CLAP_EVENT_NOTE_EXPRESSION`, `expression_id = CLAP_NOTE_EXPRESSION_TUNING`, `note_id`, `port_index = 0`, `channel = 0`, `key`, `value = semitones`）を追加し、同フレームで `NOTE_ON` の直後にプラグインへ渡す。
       - `reference-sine.cpp`: `CLAP_EVENT_NOTE_EXPRESSION`（`CLAP_NOTE_EXPRESSION_TUNING`）を受信したボイスの発振周波数を `440 * 2 ** ((key - 69 + tuningSemitones) / 12)` に更新する。
       - `muse-clap-host.exe` と `reference-sine.clap` を再ビルドする。
     - **Route A（`src/audio/instruments/sfz.js`, `src/audio/render-engine.js`, `src/core/migrate-v1.js`）**:
       - SFZ・WASM FM・内蔵シンセでもノートの `detuneCents` が失われずピッチ（`playbackRate` またはオシレータ `detune` / 周波数）に反映されるようにする。
4. **テストの追加**
   - `tests/native-clap.test.mjs`: `--inspect-plugin` による `reference-sine.clap` の検査と、`detuneCents: +100`（半音上）および `-50`（クォーター・トーン）での実測周波数シフト検証。
   - `tests/surge.test.mjs`: `catalog_search_sounds` で `synth-pad`（`Bell Pad`）等の `parameters.macro1.label` が実名で返ること、`register-clap.mjs` CLI でローカル `.clap` をマップへ追加登録して検索・レンダリングできること、および Surge XT 実機で `detuneCents` がピッチを変化させることを検証。

### 受け入れ条件
- [ ] 既存の `clap-backend.test.mjs` / `surge.test.mjs` / `native-clap.test.mjs` を含む全スイートがパスする。
- [ ] IR v2 には引き続きネイティブパスやプラグイン固有情報を一切保存しない。

---

## Issue M8-3: 実録アコースティックギター ＆ 実録ブラス SFZ 同梱（6大スタジオ生楽器の完成）

### 概要
これまで内蔵合成波形だったギターとブラス（ホーンセクション）について、再配布可能な **CC0 1.0 Universal 実録マルチサンプルパック 2 種（`sfz-acoustic-guitar`, `sfz-brass-ensemble`）** を同梱し、ドラム・エレキベース・グランドピアノ・ストリングスと合わせた **6大スタジオ生楽器** をすべて本物の実録音源で揃えてください。

### やること
1. **CC0 実録 SFZ パック 2 種の作成と同梱（`assets/instruments/`）**
   - M5A-2 と同じく **CC0 1.0 Universal** の実録オープン音源（例：`Versilian Community Sample Library (VCSL)` `https://github.com/sgossner/VCSL`、または `github.com/sfzinstruments` 配下の CC0 ギター／ブラス録音。合成波形の流用は不可）から選抜し、48 kHz 16-bit FLAC で **2 パック合計 `10 MiB` 以下** に収める：
   - **`assets/instruments/sfz-acoustic-guitar/`**:
     - スティール弦（またはナイロン／アコースティック）ギターの実録撥弦サンプル。
     - 音域 `E2`（MIDI `40`）〜 `E5`（MIDI `76`）以上を短3度〜完全4度間隔程度のルート音でカバー。
     - 弱奏／強奏の **2 ベロシティレイヤー以上 × `seq_length=2` ラウンドロビン**（または隣接テイク RR）を備え、8分／16分のアルペジオやカッティング連打で同一波形が連続しないようにする。自然な `ampeg_release` と `amp_veltrack` を設定する。
   - **`assets/instruments/sfz-brass-ensemble/`**:
     - ブラス・アンサンブル（トランペット／ホルン／トロンボーンセクション、または金管アンサンブル／セクション編成）の実録サンプル。
     - 音域 `C2`（MIDI `36`）〜 `C5`（MIDI `72`）以上をカバー。
     - 2 ベロシティレイヤー以上（柔らかい中弱音と輝かしい強奏）を備え、`loop_mode=loop_sustain` + `loop_start` / `loop_end`（クリックノイズのないゼロクロス／クロスフェード整合ループ）により全音符以上のロングトーンも自然に持続させる。
   - 両フォルダに `instrument.sfz`、`LICENSE-CC0.txt`、`SOURCES.md`（上流リポジトリ URL・ピン留めコミット SHA・録音クレジット・トリムやループ点等の加工内容・ファイル対応表）を必ず同梱する。
2. **カタログ登録（`src/core/patch-catalog.js`）**
   - `routeAPatches` に以下を追加する：
     - `patchId: 'sfz-acoustic-guitar'`, `kind: 'instrument'`, `category: 'guitar'`, `name: 'SFZ Acoustic Guitar'`, `asset: { kind: 'sfz', uri: 'assets/instruments/sfz-acoustic-guitar/instrument.sfz' }`
     - `patchId: 'sfz-brass-ensemble'`, `kind: 'instrument'`, `category: 'brass'`, `name: 'SFZ Brass Ensemble'`, `asset: { kind: 'sfz', uri: 'assets/instruments/sfz-brass-ensemble/instrument.sfz' }`
3. **テストとドキュメント更新**
   - `tests/sfz-patches.test.mjs` & `tests/mcp-closed-loop.test.mjs`:
     - 両パックの SFZ パース・全サンプル存在確認。
     - `sfz-acoustic-guitar` の強弱ベロシティ差と連打時のラウンドロビン波形切替＆再レンダリング再現性検証。
     - `sfz-brass-ensemble` の強弱ベロシティによる高域倍音変化と、`loop_sustain` による 4 秒以上の持続音検証。
     - MCP から 6 大実録生楽器（`sfz-acoustic-kit`, `sfz-electric-bass`, `sfz-grand-piano`, `sfz-acoustic-guitar`, `sfz-strings-ensemble`, `sfz-brass-ensemble`）を同時編成してミックス・書き出しできることを検証。
   - `README.md` の同梱音源一覧に 2 パックと出典を追記する。

### 受け入れ条件
- [ ] 2 パック合計の追加容量が `10 MiB` 以下で、`SOURCES.md` と `LICENSE-CC0.txt` が完備されている。
- [ ] 全テストスイートがパスする。

---

## Issue M8-4: MCP タイムライン Audio クリップ統合（ボーカル・ループ・ライザー素材のゼロ Base64 配置）

### 概要
ボーカル録音、ギターソロ録音、ドラムループ、リバースシンバル／ライザー FX 等の外部 `.wav` / `.flac` ファイルを、MCP から `kind: "audio"` トラックの任意の小節・拍位置へ配置（トリムオフセット・クリップゲイン・フェードイン／フェードアウト対応）し、8バンド EQ・M4 DSP・サイドチェイン・グループバス・ERB マスキング解析・ブラウザライブ試聴・WAV/FLAC/ステム書き出しまで一貫して扱えるようにしてください。

### やること
1. **IR v2 クリップ拡張とポータブル URI 保護（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `src/core/schema-v2.js`, `src/core/commands.js`）**
   - `clip` スキーマに既存の `audioAssetId`・`audioOffsetSec`（`>= 0`）に加え、オプショナルな **`gainDb`（`-60`〜`24`）**、**`fadeInSec`（`0`〜`30`）**、**`fadeOutSec`（`0`〜`30`）** を追加する。
   - **ポータビリティ保護**：`validateProjectV2` で `project.assets[*].uri` に OS 絶対パス（`^[a-zA-Z]:[\\/]`、先頭 `/` または `\\`、`^file:`）が含まれる場合はエラーとして拒否し、相対 POSIX パス（`assets/...` 等）、論理アセット URI（`^muse-asset://[a-f0-9]{64}\.(?:wav|flac)$`）、または既存 V1 互換の `^data:audio/` のみを許可する。
   - `commands.js` に `writeAudioClip(project, { trackId, assetId, asset, startBar, beat = 1, durationBeats, durationTicks, audioOffsetSec = 0, gainDb = 0, fadeInSec = 0, fadeOutSec = 0, mode = 'replace_range' })` を実装する（対象トラックは `kind === 'audio'` 必須。`mode === 'replace_range'` 時は指定区間と重なる既存クリップを置換、`merge` 時はレイヤー追加）。`project_get_overview` の `includeBarSummary` でも Audio クリップが存在する小節を把握できるようサマリ（`audioClipCount` 等、既存フィールド互換維持）を整える。
2. **MCP ツール `audio_clip_write` とゼロ Base64 配信（`mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `mcp/session-store.mjs`, `mcp/backends/web-headless.mjs`, `mcp/backends/hybrid.mjs`, `tools/dev-server.mjs`）**
   - MCP ツール **`audio_clip_write`** を `toolSchemas`（`web` / `hybrid` 用）に追加する（`clap` 単体モードでは非対応エラーまたはスキーマ除外で既存契約を壊さないこと）：
     - 引数：`{ trackId, path, startBar, beat?, durationBeats?, audioOffsetSec?, gainDb?, fadeInSec?, fadeOutSec?, mode? }`。
     - `path` のローカルファイルを読み込み、拡張子（`.wav` / `.flac`）、サイズ上限（`128 MiB`）、実際の RIFF WAVE / `fLaC` ヘッダ（`sampleRate`, `channels: 1..2`, 総フレーム数から `durationSec` 算出）および SHA-256 を検証する（不正ファイルや非音声ファイルはプロジェクトを変更せずエラーにする）。
     - ファイルがリポジトリの `assets/` 配下にある場合は相対パス `assets/...` を `uri` とし、それ以外のローカルファイルは `uri: "muse-asset://<sha256>.<ext>"`（`assetId` は指定または `audio-<sha256先頭12文字>`）として `project.assets` に登録し、実ファイルパスは `SessionStore` 側のプライベートマップ（`assetPaths: Map<uri, localPath>`）にのみ保持する（`.muse.json` 保存時も OS パスは一切出ない。同一セッションや `assets/` 相対パスならそのまま再読込可能）。
     - `durationBeats` 省略時は残り音源長（`durationSec - audioOffsetSec`）に相当する tick 長（曲末を超えない範囲、または正確な tick 長）を自動設定する。
   - **HTTP ストリーミング配信（Base64 変換ゼロ）**：
     - `WebHeadlessBackend` / `HybridBackend` はレンダリング・解析時に `muse-asset://...` を `/__muse_assets/<sha256>.<ext>` へ解決して `headless-runner` に渡し、`dev-server.mjs`（ループバック限定）から `createReadStream` で直接配信する。
     - `browser_preview_sync` でもブラウザタブ接続時に未転送の `muse-asset://...` を `/__muse_sync/assets/<sha256>.<ext>` へ `PUT` ストリーミングアップロードし、ブラウザ側でも外部 Audio クリップがそのままライブ再生・書き出しできるようにする。
3. **Web Audio タイムライン Audio クリップ再生エンジン（`src/audio/project-render.js`, `src/audio/render-engine.js`, `src/main.js`）**
   - IR v2 の `kind: 'audio'` トラックで `clip.audioAssetId` を持つタイムラインクリップがある場合（従来の `notes` による V1 ワンショット `hits` トラックではない場合）、12 MiB Base64 変換を通さず、デコード済み `AudioBuffer`（M8-1 同様に SHA-256 URL でキャッシュ可能）を使ってタイムライン再生する：
     - 各クリップを `startTick`〜`startTick + durationTicks` の実時間区間（オフライン区間指定時は `firstTick..end` との交差区間とオフセット補正を計算！）で `AudioBufferSourceNode` → クリップ用 `GainNode`（`dbToLinear(gainDb)` および `fadeInSec` / `fadeOutSec` のクリックなしリニアランプ） → **`sequenceInput(g, track)`** へ接続する。
     - これにより、タイムライン Audio トラックに対しても **8バンド EQ・M4 コンプ／トランジェントシェイパー／Dynamic EQ・サイドチェイン・グループバス・空間センド・個別ステム出力・`includeMasking: true` の ERB マスキング解析** がすべて完全動作する！
4. **テストの追加**
   - `tests/mcp-closed-loop.test.mjs` & `tests/headless-render.test.mjs`:
     - 一時ディレクトリに生成したステレオ WAV および FLAC（例：ボーカル帯域 1 kHz トーンやスイープライザー）を `track_configure({ action: 'add', kind: 'audio', name: 'Vocal' })` → `audio_clip_write` で 3 小節目 2 拍目にオフセット・ゲイン・フェード付きで配置。
     - ① 指定小節・拍でのみ発音しフェードとゲインが効くこと、② ピアノ／シンセとの 1 kHz 帯域の被りが `audio_analyze_mix({ includeMasking: true })` で検出されること、③ `.muse.json` にローカル絶対パス（`C:\` や `/tmp`）が一切含まれず `validateProjectV2` を通ること、④ `browser_preview_sync` で開いているブラウザタブでも当該 Audio クリップが再生・WAV 出力されること、⑤ 既存の V1 `sample` トラック互換が壊れていないことを検証。

### 受け入れ条件
- [ ] ローカル WAV / FLAC クリップが Base64 変換なしで高速にタイムライン配置・ミックス・解析・ブラウザ同期できる。
- [ ] `.muse.json` に OS 絶対パスが一切混入しない。

---

## Issue M8-5: マスター 8バンド Parametric EQ・小節／拍ローカライズ診断・実曲ショーケース「Velvet Meridian」

### 概要
マスタリング最終段のトーンシェイピングを担う **Master 8-Band Parametric EQ** を `master_set_chain` に追加し、`audio_analyze_mix` の異常・ピーク検出（`findings`）に **1 始まりの小節・拍座標（`startBar`, `startBeat`, `peakBar`, `peakBeat`, `valueDb`）** を付与したうえで、Milestone 8 の全機能を結集した 24 小節クロスオーバー実曲 **「Velvet Meridian」** を実装・検証してください。

### やること
1. **Master 8-Band Parametric EQ の実装（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `src/core/migrate-v1.js`, `src/audio/render-engine.js`, `src/main.js`, `mcp/tools/schemas.mjs`）**
   - `project.master`（および `master_set_chain` 引数スキーマ）にオプショナルな `eq`（`$ref: "#/$defs/channelStrip/properties/eq"` と同構造：`{ enabled: boolean, bands: eqBand[0..8] }`）を追加する。
   - `render-engine.js` のマスターバス経路（`!bypassMaster` 時、`masterQuality` サチュレーション／イメージャーの後、マルチバンドコンプ・リミッター・True-Peak マキシマイザーの前）に最大 8 バンドの `BiquadFilterNode` チェーン（既存の `createEqFilter` / `configureBiquad` を再利用）を組み込む。
   - `master.eq.enabled` が `false` または未指定のときは完全バイパス（ノード未挿入またはユニティ直結）とし、既存プロジェクトや `demo-baseline.json` の出音を 1 ビットも変えない。
   - V2 ⇔ V1 変換およびブラウザの IR v2 インポート／エクスポート／Undo 履歴でも `master.eq` を保持する。
2. **`findings` の小節・拍ローカライズ診断（`src/audio/analysis/report.js`, `mcp/backends/clap-analysis.mjs`, `docs/mcp-protocol.md`）**
   - `buildMixAnalysisReport`（および CLAP 解析レポート）で、`master.findings` と `stems[].findings` の各要素に対し、既存のフレームフィールドを保ったまま、プロジェクトのテンポ／拍子マップ（`startBar` オフセット考慮）から逆算した以下の音楽座標フィールドを付与する：
     - `startBar`（1始まり整数）、`startBeat`（拍内位置、小数第2位程度または正確な数値、1始まり `>= 1`）、`endBar`（1始まり整数）
     - `kind === 'peak'` の場合は最大ピークサンプル位置 `peakFrame` に対応する **`peakBar`** と **`peakBeat`**
     - `value` が線形振幅で記録されている項目（`peak`, `dc`, `quiet-track`）にはデシベル換算値 **`valueDb`**（`20 * Math.log10(value)`）
3. **統合実曲ショーケース「Velvet Meridian」（`tools/native/velvet-meridian.mjs`, `tests/hybrid.test.mjs`, `package.json`）**
   - `package.json` に `"demo:meridian": "node tools/native/velvet-meridian.mjs"` を追加する。
   - `MUSE_AUDIO_BACKEND=hybrid`（MCP ツール経由）で、**24 小節・118 BPM**（`Intro` 1–4 → `Groove/Verse` 5–12 → `Pre-Chorus/Build` 13–16 → `Chorus` 17–24）のファンク／シティポップ×エレクトロニック実曲 **「Velvet Meridian」** を構築する：
     - **6大実録生楽器＋タイムライン Audio＋Surge XT のフル統合**:
       1. `Kit` (`sfz-acoustic-kit`, Drum Bus)
       2. `Electric Bass` (`sfz-electric-bass`, Rhythm/Acoustic Bus)
       3. `Acoustic Guitar` (**新 `sfz-acoustic-guitar`**、16 分カッティング／アルペジオ RR)
       4. `Grand Piano` (`sfz-grand-piano`、`cc64` ペダル)
       5. `Brass Section` (**新 `sfz-brass-ensemble`**、サビのホーンスタブ＆ロングスウェル)
       6. `Strings` (`sfz-strings-ensemble`、サビの広がり)
       7. `Transition FX` (**`kind: "audio"` トラック**：決定論的に生成したステレオ WAV ライザー／スウェル素材を一時ファイルに出力し、**`audio_clip_write`** で Build 15–16 小節にフェードイン付きで配置して Chorus 頭へ繋ぐ！)
       8. Surge XT シンセパート 2〜3 トラック（例：`synth-sub-bass`, `synth-epiano` / `synth-poly`, `synth-bright-lead`）：**`catalog_search_sounds` が返す `parameters.macro*` の実名ラベルをプログラム的に検査して有効マクロを選択・オートメーション** し、リードまたはコードに **`detuneCents`（例：`±8〜12 cents` デュアルボイシング等）** を適用する。
     - **AI Closed-Loop ミックス＆マスタリング**:
       - ラフ解析（`includeStems: true, includeMasking: true, includeSections: true`）→ ERB マスキング診断に基づくバス Dynamic EQ 設定 → **Master 8-Band Parametric EQ（例：`28 Hz` ハイパス＋ローミッド整理＋`10 kHz` ハイシェルフ Air 付加）** ＋ True-Peak マキシマイザー追い込み → `audio_ab_compare` → `.muse.json`・24-bit WAV・FLAC・Stems ZIP 書き出し。
4. **テストとドキュメント総仕上げ**
   - `tests/core-and-analysis.test.mjs` / `tests/mcp-closed-loop.test.mjs`:
     - Master 8-Band EQ の帯域増減効果（例：`100 Hz` ローカットや `8 kHz` ブーストがマスター `bandRmsDbfs` に正確に反映されること）とバイパス時の完全一致検証。
     - 特定小節・拍（例：3小節目 4拍目）に意図的な大音量インパルスを置いた際、`master.findings` の `peakBar === 3`・`peakBeat` が `4` 近傍を正確に指すことの検証。
   - `tests/hybrid.test.mjs`: 「Velvet Meridian」統合テストを追加し、ポータブル IR v2（OS パス混入ゼロ）、`Chorus > Verse + 2.0 LU`、マスター `-13.0 ± 1.0 LUFS`、`True Peak <= -0.95 dBTP`、全ステム非無音、`ClapStemCache` ヒット＆ M8-1 高速化の動作を検証。
   - `README.md`, `docs/architecture.md`, `docs/mcp-protocol.md` に M8 の新機能（`clap:register`、マクロラベル、`detuneCents`、アコギ＆ブラス SFZ、`audio_clip_write`、Master EQ、小節/拍 `findings`、`demo:meridian`）を簡潔に追記する。

### 受け入れ条件
- [ ] `CI_REQUIRE_BROWSER=1 npm test`, `npm run test:native`, `npm run test:surge`, `npm run test:hybrid` の全 4 スイートがすべてパスする。
- [ ] `node --check src/main.js` がパスし、`src/` 配下のゼロビルド ESM・4層依存規約が 100% 維持されている。
