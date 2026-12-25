# Milestone 18 — コンテンツアドレス型マルチステム描画キャッシュ＆並列 OfflineAudioContext・外部キー 16–24 バンド Vocoder ＆ STFT スペクトルモーフィング・手続き型ドラム／シームレスループ自動マルチサンプラー・禁則付き 4 声対位法＆カノン＆ポケット同期・トーナルバランス監査＆60 小節実曲「Hyperion Zenith」（M18-1 〜 M18-5）

## 目標

Milestone 17 で完成したスペクトル音声レストア `audio_clean`・フォルマント制御＆多声ハーモナイザー `audio_harmonize`・ユークリッドポリリズム＆セクショントランジション `rhythm.js`・カスタム畳み込み IR 空間合成 `ir_configure`（`convolution-reverb` / `stereo-flanger` / `shimmer-reverb`）・セクション連動 `autoSectionRide`（全 262 テスト）を基盤に、大編成制作のレンダリング速度と音楽・音響表現の両面を極限まで引き上げる 5 大領域を実装する：

1. **コンテンツアドレス型マルチステム LRU キャッシュ ＆ 上限付き並列 `OfflineAudioContext` 描画エンジン（`M18-1`）**: これまで 50〜60 小節規模の大編成曲において `audio_auto_mix` → `audio_auto_master` → `audio_analyze_mix({ includeStems: true })` → `audio_export({ stems: true })` を通すと約 90〜100 回のフル尺 `OfflineAudioContext` が直列実行されていたボトルネックを解消する。`src/audio/project-render.js` に厳密な依存関係のみを SHA-256 ハッシュ化した **384 MiB 予算付きステム／バス／マスキング `AudioBuffer` LRU キャッシュ** と **最大並列数 4 の `OfflineAudioContext` バッチ描画** を導入し、**出力 PCM を 1 ビットも変えずに（`maxAbsDiff === 0`）** 大編成ミックス〜ステム書き出しを大幅高速化する。
2. **2 入力外部キー対応 16–24 バンド `vocoder` Worklet ＆ オフライン COLA STFT スペクトル・モーフィング（`audio_morph`）（`M18-2`）**: Track / Group / Aux / Master 全対応・2 入力 `sidechainSourceId` 対応のリアルタイム・チャネルボコーダー **`vocoder`**（8〜24 対数バンドパスフィルタバンク＋エンベロープフォロワ＋フォルマントシフト＋高域子音シビランス通過）と、2 つの音声ソースのスペクトル包絡と微細倍音構造を融合してポータブルな 24-bit WAV `muse-asset://` トラックを 1-Undo 生成する **`audio_morph`**（`envelope_transfer` / `spectral_blend` / `rhythmic_gate`）を追加する。
3. **手続き型ドラムキット合成 ＆ レイヤー音源自動マルチサンプリング／シームレスループ構築（`sampler_build`）（`M18-3`）**: 外部 WAV の事前用意なしに 48 kHz 24-bit のマルチベロシティ＆ラウンドロビン＆ハイハットチョーク（`group: 1, offBy: 1`）付きカスタム `user-sampler` ドラムキットを決定論合成する `mode: "drum_kit"` と、既存の任意の楽器トラック／サブグループ（Surge XT + SFZ + FX レイヤー等）を指定ピッチ×ベロシティで単音レンダリングしゼロ交差等電力シームレスループを自動構築して軽量ポータブルな `user-sampler` に変換する `mode: "multisample_bounce"` を備えた 1-Undo **`sampler_build`** を実装する。
4. **禁則付き 4 声 SATB 声部連結（`voice_lead`）・対位法カノン（`canon`）＆ グルーヴポケット同期（`src/core/counterpoint.js`）（`M18-4`）**: 純粋コア `src/core/counterpoint.js` を新設し、`clip_generate` に **平行完全 5 度・平行 8 度・声部交差を厳格禁止** し限定進行音解決と `avoid_b9 === 0` を満たす **`pattern: "voice_lead"`**（2〜4 声）と転調・変拍子追従の模倣対位法 **`pattern: "canon"`** を追加。さらに `clip_transform` に参照トラック（キック等）の打点へ指定オフセット（レイドバック `pocketOffsetTicks`）込みで吸着させる **`alignToTrackId`** を全バックエンド（Web / Hybrid / CLAP）共通で追加する。
5. **リファレンス不要の 7 帯域トーナルバランス監査（`includeTonalBalance`）、ブラウザ Live `vocoder` UI ＆ 60 小節・4 拍子系遷移ハイブリッド実曲「Hyperion Zenith」（`M18-5`）**: `audio_analyze_mix({ includeTonalBalance: true })`（厳格オプトイン）でジャンル別 7 帯域ターゲットコリドー判定を導入し、ブラウザ Live UI・Musepack 往復・**外部ファイル非依存＆スキップなしの自己完結型 60 小節実曲 `tools/native/hyperion-zenith.mjs`（`npm run demo:zenith`）** で全機能を実機証明する。

`main`（M17 統合済み `7976c5d` 以降）を起点に、**M18-1 → M18-2 → M18-3 → M18-4 → M18-5** の順で 1 件ずつ段階コミット（または PR）を作成する。既存の全 262 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。C++ CLAP ホスト（`tools/native/*.cpp`）の再ビルドを要する変更は行わず、既存の CLAP Host v9 バイナリ上で全機能を完結させること。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs` で `assert.deepEqual` 検査されている。変更する場合は必ず両ファイルを完全一致で同時更新し、`src/core/schema-v2.js` がサポートするキーワードのみを使うこと。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio / Node 非依存、`src/audio/*` は DOM / Node 非依存を厳守する。`src/audio/analysis/loudness.js` の `truePeakPhases` および `LoudnessMeter` は標準の `function` / `class` 宣言を維持すること。
- **エンジン非依存・ポータブル IR v2**: ローカルファイルパス、`.clap` パス、`pluginId`、`bindings.native` は `MuseProject IR v2` に一切保存しない。`.musepack.zip` 内には `data:` Base64 埋め込み音声を一切残さない。
- **客観診断と編集の分離 ＆ 自己完結ショーケース厳守**: `tests/spectrum-report.test.mjs` が検査する既定の `audio_analyze_mix` 応答キー（`['master', 'range', 'stems']` および `report.master` の既存キー）を一切変更しないこと。`dryRun: true` は完全非破壊とすること。また **M18-5 のショーケース `tools/native/hyperion-zenith.mjs` および `tests/hybrid.test.mjs` は外部 `.tmp` ファイルに一切依存せず、`t.skip` なしでゼロから 60 小節全曲を生成・検証する完全自己完結実装とすること**。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M18-1 — コンテンツアドレス型マルチステムキャッシュ＆並列描画** | `src/audio/project-render.js`（384 MiB ステム LRU キャッシュ＋並列数 4 バッチ描画）、`stemReuseCount` テレメトリ。 | 未キャッシュ直列描画と **ビット完全一致（`maxAbsDiff === 0`）** を保ちつつ、マスター変更後や連続解析・ステム書き出しで未変更ステムが 100% 再利用される。 |
| **M18-2 — 外部キー `vocoder` Worklet ＆ STFT `audio_morph`** | `src/audio/dsp/vocoder.js`（2 入力 8–24 バンド）、`src/audio/dsp/spectral-morph.js`、1-Undo `audio_morph`。 | 外部モジュレータによるシンセキャリアのフォルマント変調（無音時無出力）および 3 モード STFT モーフィングが 1-Undo 動作する。 |
| **M18-3 — 手続き型キット＆自動マルチサンプラー `sampler_build`** | `src/audio/dsp/sample-designer.js`、1-Undo `sampler_build`（`drum_kit` ＆ `multisample_bounce`）。 | チョーク＆ラウンドロビン付き合成キットと、クリックなしシームレスループ付きリサンプリング多音域 `user-sampler` が 1-Undo 構築＆Musepack 往復できる。 |
| **M18-4 — 4 声対位法 `voice_lead`・`canon` ＆ ポケット同期** | `src/core/counterpoint.js`、`clip_generate`（`voice_lead`, `canon`）、`clip_transform`（`alignToTrackId`, `pocketOffsetTicks`）。 | 平行 5/8 度・声部交差ゼロ＆`avoid_b9 === 0` の 4 声進行、転調追従カノン、キックへのベースポケット吸着が全バックエンドでパスする。 |
| **M18-5 — `includeTonalBalance`・Live UI ＆ 60 小節「Hyperion Zenith」** | `src/audio/analysis/tonal-balance.js`、`audio_analyze_mix({ includeTonalBalance })`、Live UI、自己完結 60 小節 `hyperion-zenith.mjs`。 | 全テストスイートがパスし、60 小節・4 拍子系遷移「Hyperion Zenith」がスキップなしで Spotify/YouTube 準拠・トーナルコリドー適合・Musepack 再読込一致で完走する。 |

---

## Issue M18-1: コンテンツアドレス型マルチステム LRU キャッシュ ＆ 上限付き並列 `OfflineAudioContext` 描画エンジン

### 概要
`src/audio/project-render.js` のステム・バス・マスキング個別描画に厳密なコンテンツアドレス型 LRU キャッシュと上限付き並列 `OfflineAudioContext` 実行を導入し、出力音声のビット完全一致を維持したまま大編成プロジェクトの解析・自動ミックス・自動マスタリング・ステム書き出しを大幅に高速化してください。

### やること
1. **厳密な依存スコープに基づく SHA-256 ステムキャッシュキー設計（`src/audio/project-render.js`）**
   - `render-engine.js` の実際の信号経路に即して、キャッシュキーが過不足なく依存入力を捕捉するよう設計する（`externalStems` に `stemUrl` 形式以外の生 `AudioBuffer` や非対応 URL が渡された場合は安全のため `masterKey` と同様キャッシュを無効化する）：
     - **共通必須要素**: `[routing, startBar, endBar, sampleRate, totalDurationFrames, project.transport, project.harmony]`（`totalDurationFrames = Math.ceil(sampleRate * duration)` を含めることで、他トラックの残響テール伸縮による書き出しフレーム長変化も厳密に区別する）。
     - **対象トラック＋推移的サイドチェイン依存（`routing === 'stem'` / `'masking'`）**:
       - 対象 `track` 自身の IR v2 定義（`trackIndex` 込み — `note.probability` がトラックインデックスに依存するため！）。
       - 対象 `track` が `channel.sidechain`（`mode === 'audio'` またはノートトリガー）や `channel.inserts[].sidechainSourceId` で直接・間接に参照するすべてのキートラックおよびキーグループバス（と、その配下トラック群）の定義。
       - 上記トラック群が参照する `externalStems[id]` の URL と `project.assets[assetId]` メタデータ。
     - **`routing === 'stem'` 固有の依存要素**:
       - `render-engine.js` では `routing === 'stem'` 時に `masterQuality`（`project.master?.quality`）が適用され、またトラックがレガシー `reverb` / `delay` センドを持つ場合は該当レガシー Aux バス（および参照 `audio-ir` アセット）が鳴る。したがって `routing === 'stem'` のキーには `project.master?.quality ?? null` とレガシー `reverb` / `delay` バス定義（または対象トラックのセンド有無に応じた該当バス定義）を含める。
       - **重要**: `project.master.gainDb`、`project.master.eq`、`project.master.multiband`、`project.master.maximizer`、`project.master.inserts`、`project.master.automation`、およびサイドチェイン無関係の他トラックの `channel` 設定は `routing === 'stem'` のキーに含めない！これにより：
         - `audio_auto_mix` で一部トラックのみが調整された際の未変更トラック再測定、
         - `audio_auto_master`（`warmthPct` 未変更または確定後）→ `audio_analyze_mix({ includeStems: true })` → `audio_export({ stems: true, format: 'wav24_48k' })` の連続呼び出し
         において、15〜20 本の個別ステムが **再レンダリング 0 回（100% キャッシュヒット）** で即座に返る。
     - **`routing === 'masking'` 固有の依存要素**:
       - `render-engine.js` で `masking` は `masterQuality` も共有センドも通らないため、`project.master` 全体および無関係トラック・Aux バスをキーから完全に除外できる。
     - **`routing === 'bus'`（`stemMode === 'buses'` のトップレベルグループステム）**:
       - サブツリー内の全グループバス・所属非ミュートトラック・推移的サイドチェインキー依存・関連 `externalStems` / `assets` をハッシュ化し、`project.master` は除外する。
2. **384 MiB 予算付き LRU `AudioBuffer` キャッシュ ＆ クローン保護（`src/audio/project-render.js`, `mcp/backends/web-headless.mjs`, `mcp/backends/hybrid.mjs`）**
   - キャッシュ容量上限を `384 * 1024 * 1024` バイト（各エントリ `buffer.length * buffer.numberOfChannels * 4` バイト換算）とする LRU マップを実装する。
   - 保存時およびヒット返却時は必ず `copyMaster`（`copyBuffer`）で独立した `AudioBuffer` を複製し、呼び出し側による PCM 書き換えからキャッシュ内部バッファを保護する。
   - `renderProject` および `analyzeProject` の返却メタデータ（ただし **`analyzeProject` が返す公開 `report` JSON には余計なトップレベルキーを絶対に追加しないこと！** `tests/spectrum-report.test.mjs` の `assert.deepEqual(Object.keys(report).sort(), ['master', 'range', 'stems'])` を厳守するため、`renderProject` の戻り値 `{ master: { ..., reused }, stems, stemReusedCount }` や `window.__MUSE_HEADLESS__.stemCacheStats?.()` で公開する）および `WebHeadlessBackend.stemReuseCount` / `HybridBackend.stemReuseCount` でヒット数を確認できるようにする。
3. **上限付き並列 `OfflineAudioContext` バッチ描画（`STEM_CONCURRENCY = 4`）**
   - `includeStems`（トラックステム／バスステム／Aux リターン）および `includeMasking` のキャッシュミス分をレンダリングする際、1 本ずつ `await` 直列実行するのではなく、最大同時実行数 `4` のワーカープールで並列 `renderWav` を走らせる。
   - **順序不変条件**: 並列完了順にかかわらず、`onStem` の呼び出し順および `report.stems` / `masking` への登録順は従来と **100% 同一のプロジェクト定義順** を維持する。
4. **テストの追加**
   - `tests/headless-render.test.mjs`:
     - 外部サイドチェイン付きトラック・レガシーリバーブセンド付きトラック・独立トラックを含む複数トラックプロジェクトで、(1) 初回 `analyzeProject({ includeStems: true, includeMasking: true })` → (2) `master.maximizer` / `master.eq` / `master.gainDb` のみを変更して再度 `analyzeProject({ includeStems: true })` ＆ `renderProject({ stems: true, wavFormat: 'pcm24' })` を呼んだ際、`stemReusedCount` が全トラック分ヒットし、かつキャッシュクリア後の新規レンダリング波形と全サンプル完全一致（`maxAbsDiff === 0`）すること。
     - サイドチェインのキートラックのノートまたは音量を変更した場合は、被サイドチェイントラックのステムキャッシュキーが正しく無効化されて再描画されること。

### 受け入れ条件
- [ ] `demo-baseline.json` を含む既存全テストが 1 ビットの狂いもなくパスし、未変更ステムのキャッシュ再利用と並列描画が実証される。

---

## Issue M18-2: 2 入力外部キー対応 `vocoder` Worklet ＆ オフライン COLA STFT スペクトル・モーフィング（`audio_morph`）

### 概要
外部モジュレータ（`sidechainSourceId`）でシンセ／楽器キャリアを喋らせるリアルタイム **`vocoder`** AudioWorklet と、2 つの音声素材の包絡・倍音・リズムゲートを STFT 領域で融合する 1-Undo **`audio_morph`** を実装してください。

### やること
1. **`vocoder` エフェクト定義 ＆ AudioWorklet 実装（`src/core/effect-params.js`, `src/audio/dsp/vocoder.js`, `src/audio/dsp/route-effects.worklet.js`）**
   - `src/core/effect-params.js`:
     - `AUX_WEB_EFFECTS`、`SIDECHAINABLE_EFFECTS`、および `effects` に `'vocoder'` を追加する：
       - `bands`: `[16, 8, 24]`
       - `lowHz`: `[90, 40, 300]`
       - `highHz`: `[9000, 2500, 16000]`
       - `q`: `[4.5, 1.5, 12]`
       - `attackMs`: `[3, 0.2, 50]`
       - `releaseMs`: `[35, 5, 300]`
       - `formantShiftSemitones`: `[0, -12, 12]`
       - `sibilancePct`: `[25, 0, 100]`
       - `mixPct`: `[100, 0, 100]`
     - `normalizeEffectParams` で `(params.lowHz ?? 90) >= (params.highHz ?? 9000)` のとき明快なエラーを投げる。
   - `src/audio/dsp/vocoder.js`（`createVocoder(sampleRate, params, { externalSidechain = false } = {})`）:
     - バンド数 `N = Math.max(8, Math.min(24, Math.round(params.bands)))`。`lowHz` から `Math.min(params.highHz, sampleRate * 0.44)` まで対数等間隔の中心周波数列 $f_k$（$k = 0 \dots N-1$）を構成する。
     - **モジュレータ分析バンク**: `modSource = externalSidechain ? sidechain : input` のモノラル和（または L/R リンク）を各中心周波数 $f_k$（先鋭度 `params.q`）の 2 次双二次バンドパスに通し、整流振幅（または 2 乗検波平方根）を `timeCoefficient(params.attackMs, sampleRate)` / `timeCoefficient(params.releaseMs, sampleRate)` で平滑化して包絡 $e_k(t)$ を得る。
       - **外部キー厳格規則**: `externalSidechain === true` で `sidechain` が未接続／無音のときはモジュレータ入力は `0` であり、絶対に `input` 自己検出へフォールバックしない（キャリアがモジュレータ無音区間では完全にゲートされること）。
     - **キャリア合成バンク ＆ シビランス注入**: ステレオ `input` の各チャンネルを、フォルマントシフト後の中心周波数 $f'_k = \text{clamp}(f_k \cdot 2^{\text{formantShiftSemitones} / 12}, 30, sampleRate \cdot 0.45)$ の 2 次バンドパスに通し、対応する包絡ゲイン $e_k(t) \cdot \text{makeup}(N, q)$（狭帯域化によるエネルギー低下を補償する適切な正規化係数 $\approx \sqrt{q}$）を掛けて全バンド加算する。さらにモジュレータの `5500 Hz` 1 次ハイパス成分を `sibilancePct / 100 * 0.35` で加算して子音の明瞭度を確保し、`mixPct / 100` でドライ信号とブレンドする（`mixPct === 0` 時は完全バイパス）。
   - `route-effects.worklet.js`: `processors` に `vocoder: createVocoder` を登録する。
2. **COLA STFT スペクトル・モーフィング ＆ MCP `audio_morph`（`src/audio/dsp/spectral-morph.js`, `mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`）**
   - `src/audio/dsp/spectral-morph.js`（純粋 JS、DOM / Node 非依存、`createStft` を `./stft.js` から import）で `morphAudioChannels(carrierChannels, modulatorChannels, sampleRate, { mode = 'envelope_transfer', morphPct = 75, smoothHz = 350 } = {})` を実装する：
     - バリデーション：`['envelope_transfer', 'spectral_blend', 'rhythmic_gate'].includes(mode)`、`morphPct` `0..100`、`smoothHz` `80..2000`、有効な 1〜2 チャンネル入力。出力フレーム長は `carrierChannels[0].length`（`modulatorChannels` が短い場合はループ参照、長い場合は先頭切り出しでキャリア長に揃える；チャンネル数不一致時はモノラルをステレオ複製してキャリアチャンネル数に揃える）。
     - 50% 正弦窓 COLA STFT 上でフレームごとに処理：
       - `'envelope_transfer'`: キャリアとモジュレータそれぞれの平滑対数スペクトル包絡 $\ln E_C(f), \ln E_M(f)$（窓幅 `smoothHz`）を抽出し、ブレンド比 $\alpha = \text{morphPct} / 100$ で目標包絡 $E_{\text{target}}(f) = E_C(f)^{1 - \alpha} \cdot E_M(f)^{\alpha}$ を作り、キャリア複素スペクトルに実数ゲインマスク $\text{clamp}(E_{\text{target}}(f) / (E_C(f) + 10^{-12}), 0, 16)$ を掛けて COLA 再合成する。
       - `'spectral_blend'`: 各ビンの振幅を $|X_{\text{out}}| = (1 - \alpha)|X_C| + \alpha|X_M|$ で補間し、位相は $(1 - \alpha)|X_C| \ge \alpha|X_M|$ ならキャリア位相、それ以外はモジュレータ位相を採用して再合成する。
       - `'rhythmic_gate'`: モジュレータの平滑包絡パワーから正規化ゲートマスク $G(f) = (\frac{E_M(f)}{E_M(f) + \theta})^{\alpha}$ を作り、キャリアのリズムと帯域開閉をモジュレータのグルーヴに追従させる。
     - 出力 `{ channels, sampleRate, frames, durationSec, rmsDbfs, samplePeakDbfs }` を返す。
   - MCP **`audio_morph`** を `toolSchemas`（Web / Hybrid）に追加する：
     - 引数：`carrierPath?` / `carrierAssetId?` / `carrierTrackId?`（いずれか 1 つ）、`modulatorPath?` / `modulatorAssetId?` / `modulatorTrackId?`（いずれか 1 つ）、`mode?`: `'envelope_transfer' | 'spectral_blend' | 'rhythmic_gate'`、`morphPct?`: `0..100`、`smoothHz?`: `80..2000`、`targetTrackId?`: `string`、`name?`: `string`、`outputBusId?`: `string`、`startBar?`: `bar`（既定 `1`）、`endBar?`: `bar`、`insertMode?`: `'replace_range' | 'merge'`、`dryRun?`: `boolean`（既定 `false`）。
     - `dryRun: true` は完全非破壊で音響メトリクス `{ sampleRate, durationSec, mode, morphPct, rmsDbfs, samplePeakDbfs }` のみ返却。
     - 通常実行時は 24-bit WAV `muse-asset://<sha256>.wav` として一時書き出しし、**1-Undo `applyBatch`** で新規（または既存 `targetTrackId`）オーディオトラックへ配置して `{ trackId, clipId, assetId, ...metrics }` を返す。
3. **テストの追加**
   - 新規 `tests/vocoder-morph.test.mjs`（`test:unit` および `test` に追加）＆ `tests/headless-render.test.mjs`:
     - `vocoder`（`externalSidechain: true`）において、キャリアに広帯域ノコギリ和音を入れモジュレータが無音のときは出力 RMS が `-80 dBFS` 以下にゲートされ、モジュレータに `600 Hz` フォルマントバーストを入れたときはその時間窓・帯域のみキャリアが明瞭に発音し、`formantShiftSemitones: +7` で出力スペクトル重心が上方に移動し、`mixPct: 0` で完全バイパスになること。
     - `audio_morph` の 3 モードすべてが有限・非クリッピングの位相整合波形を生成し、`dryRun: true` 非破壊および通常実行の 1-Undo 配置が動作すること。

### 受け入れ条件
- [ ] 2 入力 `vocoder` Worklet および 3 モード STFT `audio_morph`（単体・ヘッドレス実グラフ・1-Undo）がすべてパスする。

---

## Issue M18-3: 手続き型ドラムキット合成 ＆ 自動マルチサンプリング／シームレスループ構築（`sampler_build`）

### 概要
手続き型 24-bit ドラムキット合成（`mode: "drum_kit"`）と、任意の既存トラック／グループの単音レンダリング＆シームレスループ自動検出による多音域サンプラー化（`mode: "multisample_bounce"`）を 1-Undo で行う **`sampler_build`** を実装してください。

### やること
1. **DOM 非依存サンプル合成 ＆ シームレスループ設計器（`src/audio/dsp/sample-designer.js`）**
   - 純粋 JS（DOM / Web Audio ノード / Node 非依存）で以下を実装する：
     - **`synthesizeDrumKitSamples({ style = 'electronic_808', sampleRate = 48000, roundRobins = 2, velocityLayers = 2, tuneSemitones = 0, driveDb = 3, seed = 1 } = {})`**:
       - バリデーション：`['electronic_808', 'punchy_studio', 'cinematic_impact', 'fm_perc'].includes(style)`、`roundRobins` `1..4`、`velocityLayers` `1..3`、`tuneSemitones` `-12..12`、`driveDb` `0..18`。
       - 8 ピース標準 GM マッピング（Kick `36`, Rim `37`, Snare `38`, Clap `39`, Closed Hat `42`, Low Tom `45`, Open Hat `46`, Crash `49`）に対し、`velocityLayers × roundRobins` の決定論的ステレオ `Float32Array[2]` ワンショット波形と対応する `samplerZone` メタデータを生成する：
         - Kick: 指数ピッチスイープ正弦／倍音ボディ＋トランジェントクリック＋`driveDb` ソフト飽和（`electronic_808` はロングサブテール、`punchy_studio` はタイト減衰）。
         - Snare / Rim / Clap: 2 モード胴鳴り共振＋バンドパスノイズスナッピー／マルチタップハンドクラップ。
         - Closed Hat (`42`, `group: 1`) / Open Hat (`46`, `group: 1, offBy: 1`) / Crash (`49`): 非整数比 6 オシレータ金属 FM／リング変調＋高域バンドパス包絡（**Closed Hat 発音で Open Hat が自動消音されるチョーク設定付き**）。
         - Low Tom (`45`): ピッチベンド付き胴鳴りタム。
         - 各ベロシティレイヤーで `lowVelocity..highVelocity`（`1..127` を隙間なく分割）と明るさ・ドライブを変化させ、各ラウンドロビン（`seqLength: roundRobins, seqPosition: 1..roundRobins`）で微小なピッチ／ノイズシード変奏を与える。全サンプル DC ゼロ・末尾フェードアウト付き。
     - **`prepareMultisampleZoneAudio(channels, sampleRate, { autoLoop = true, normalizeDbfs = -1 } = {})`**:
       - 先頭の無音（`< -65 dBFS`）を最大 `2 ms` のプリロールを残してトリムして発音遅延を排除し、ピークを `normalizeDbfs` に正規化する。
       - `autoLoop === true` かつ有効波形長が `0.25s` 以上ある場合、定常部（例：全長の `30%..88%` 区間）から正方向ゼロ交差（`x[i - 1] <= 0 && x[i] > 0`）の候補点を探し、ループ長 `>= 0.08s` を保ちつつ開始点と終了点近傍（`~12 ms` 窓）の正規化相互相関（または L2 誤差）が最良となる `[loopStartFrame, loopEndFrame]` を選択する。さらにループ境界直前に `crossfadeFrames`（`~8..15 ms`）の線形／等電力ブレンドを施すことで、ループ折り返し時の波形値と勾配を連続化して **クリックノイズを完全にゼロ** にし、`{ channels, loopStartSec, loopEndSec, durationSec }` を返す（短すぎてループ不可の場合はワンショット減衰として `{ channels, durationSec }` を返す）。
2. **MCP ツール `sampler_build`（`mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - `toolSchemas` に **`sampler_build`** を追加する（`clapToolSchemas` には含めない。これによりツール総数は Web/Hybrid **39 件**、CLAP **27 件** となる。`tests/mcp-closed-loop.test.mjs` を更新）：
     - 共通引数：`mode`: `'drum_kit' | 'multisample_bounce'`（必須）、`targetTrackId?`: `string`、`name?`: `string`、`outputBusId?`: `string`、`dryRun?`: `boolean`（既定 `false`）。
     - **`mode: 'drum_kit'` 専用引数**: `style?`: `'electronic_808' | 'punchy_studio' | 'cinematic_impact' | 'fm_perc'`、`roundRobins?`: `1..4`（既定 `2`）、`velocityLayers?`: `1..3`（既定 `2`）、`tuneSemitones?`: `-12..12`、`driveDb?`: `0..18`、`seed?`: `integer`。
     - **`mode: 'multisample_bounce'` 専用引数**: `sourceId`: `string`（既存の楽器トラック ID または `kind: 'group'` バス ID）、`pitches?`: `integer[]`（`1..16` 個、昇順ユニーク `12..108`、既定 `[36, 48, 60, 72]`）、`velocities?`: `integer[]`（`1..3` 個、`1..127`、既定 `[96]`）、`noteDurationSec?`: `0.2..4`（既定 `1.2`）、`releaseMs?`: `10..3000`（既定 `220`）、`autoLoop?`: `boolean`（既定 `true`）、`muteSource?`: `boolean`（既定 `false`）。
       - `multisample_bounce` のレンダリング手順：セッションを一切変更しないクローンプロジェクト（`120 BPM`, `4/4`, 必要小節数、`master: { gainDb: 0 }`）上で、対象トラック（または対象グループ配下の全非ミュート子楽器トラック）の全既存クリップを空にし、各 `(rootPitch, velocity)` について先頭 `tick: 0` に単音ノートを置いて `backend.renderExport`（`bounce` 経路、48 kHz 24-bit）で単音 PCM を取得 → `prepareMultisampleZoneAudio` で頭出し＆シームレスループ構築 → 隣接 `pitches` の中点で `0..127` 全音域を隙間なくカバーする `[lowPitch, highPitch]` とベロシティ区間 `[lowVelocity, highVelocity]` を自動割当して `samplerZone` 群を構築する。
     - `dryRun: true` 時は一時ファイル残置も履歴変更も行わず、生成予定の `{ mode, zoneCount, sampleCount, zones }` プレビューのみ返す。
     - 通常実行時は全サンプルを 24-bit WAV `muse-asset://<sha256>.wav` として登録し、**1-Undo `applyBatch`** で `targetTrackId`（未指定または未存在なら新規 `kind: 'instrument'` トラック作成：`drum_kit` 時は `role: 'rhythm_drums'`）への `configureSampler`（＋`muteSource: true` 時の元トラック／グループミュート）を適用し、`{ trackId, mode, zoneCount, assetCount, zones }` を返す。
3. **テストの追加**
   - 新規 `tests/sampler-build.test.mjs`（`test:unit` および `test` に追加）＆ `tests/headless-render.test.mjs`:
     - `synthesizeDrumKitSamples` が 4 スタイルすべてで有効・DC ゼロのサンプル群とハイハットチョーク設定（`42` と `46` の `group`/`offBy`）＋ラウンドロビン `seqLength` を生成し、`sampler_build({ mode: 'drum_kit' })` が 1-Undo で `user-sampler` を構築すること。
     - `prepareMultisampleZoneAudio` が持続倍音波形に対して境界不連続（ステップジャンプ）のないシームレスループ区間 `[loopStartSec, loopEndSec]` を見つけること。
     - ヘッドレス実グラフで `wasm-fm-keys`（またはシンセ＋エフェクトグループ）を `sampler_build({ mode: 'multisample_bounce', pitches: [48, 60, 72], autoLoop: true })` でマルチサンプル化したトラックに長い和音（3 秒持続）を演奏させた際、元の単音録音長を超えてクリックなく滑らかに持続発音し、`.musepack.zip` 往復が成功すること。

### 受け入れ条件
- [ ] `sampler_build` の `drum_kit` モードおよび `multisample_bounce` モード（シームレスループ・チョーク・ラウンドロビン・`dryRun`・1-Undo・Musepack 往復）がすべてパスする。

---

## Issue M18-4: 禁則付き 4 声 SATB 声部連結（`voice_lead`）・対位法カノン（`canon`）＆ グルーヴポケット同期（`src/core/counterpoint.js`）

### 概要
Layer 1 純粋コア `src/core/counterpoint.js` を新設し、古典〜現代オーケストレーションの声部連結規則を満たす **`pattern: "voice_lead"`**、転調・変拍子対応の模倣対位法 **`pattern: "canon"`**、およびベース／伴奏をドラムのポケットへ精密同期させる **`clip_transform` の `alignToTrackId` / `pocketOffsetTicks`** を実装してください。

### やること
1. **純粋コア対位法 ＆ 声部連結エンジン（`src/core/counterpoint.js`, `src/core/harmony.js`, `mcp/tools/schemas.mjs`）**
   - Layer 1 純粋 JS モジュール `src/core/counterpoint.js`（`src/core/*` のみ import）を新設する：
     - **`pattern: 'voice_lead'`（`clip_generate`）**:
       - 追加スキーマ引数：`voiceCount?: integer`（`2..4`、既定 `4`）。
       - `start..end` 内の `activeChordsInRange` 各和音区間について、`registerMidi`（既定 `60`）を中心とする厳密昇順の $V$ 声部配置 $P_t = [p_0 < p_1 < \dots < p_{V-1}]$（声部交差禁止、隣接声部間隔は低域を除き原則 `<= 16` 半音、全構成音クラスを可能な限り網羅し `bass` 指定時は最低声部 $p_0 \equiv \text{bass} \pmod{12}$）の候補集合を列挙し、ビタビ動的計画法（DP）で最適声部進行列を選択する：
         - **遷移コスト関数**:
           1. **平行完全 5 度・平行 8 度／同度の禁止（大ペナルティ `+10000`）**: 任意の 2 声部 $(u < v)$ がともに同方向へ移動（$\Delta p_u \cdot \Delta p_v > 0$）し、移動後（または移動前後とも）の音程 $(p_v - p_u) \bmod 12$ が `0`（完全 8 度／同度）または `7`（完全 5 度）になる遷移を禁止。
           2. **外声の隠伏 5 度／8 度抑制**: 最低声部と最高声部が同方向へ跳躍して完全 5 度／8 度に至る遷移にペナルティ。
           3. **限定進行音の自然な解決（ボーナス／小ペナルティ）**: 前和音の短 7 度・長 7 度音が `1..2` 半音下行解決、およびドミナント和音の長 3 度（導音）が次主和音根音へ半音上行解決する遷移を優遇。
           4. **共通音保持＆最小声部移動**: $\sum_v |p_{t, v} - p_{t-1, v}|$（`> 7` 半音の大跳躍には追加コスト）を最小化。
           5. **`avoid_b9` ゼロ保証**: 和音構成音に対して短 9 度衝突するピッチ候補を事前除外。
       - 選択された $P_t$ を `rhythm`（`'whole' | 'half' | 'syncopated' | 'offbeat' | 'strum'`）、`gatePct`、`sustainPedal`、`articulation` に従って出力する。
     - **`pattern: 'canon'`（`clip_generate`）**:
       - 追加スキーマ引数：`delayBeats?: positive`（既定 `2`）、`diatonicSteps?: integer`（`-14..14`、既定 `-4`＝5 度下の応答）、`invert?: boolean`（既定 `false`）。`referenceTrackId` 必須。
       - `referenceTrackId` の `start..end` 区間ノート列を読み取り、各ノートの開始時刻をローカル拍基準で `delayBeats` 拍だけ後方へシフト（`end` を超えるノートは切り捨てまたは区間終端クランプ）し、シフト先時刻のローカルキー・転調・アクティブ和音に対して反行（`invert: true` 時）＋ダイアトニック度数移高 `degreePitch(project, targetTick, pitch, diatonicSteps, true)`（`avoid_b9` 自動回避）を施した模倣対位法パートを生成する。
2. **グルーヴポケット同期変換（`src/core/counterpoint.js`, `src/core/commands.js`, `mcp/tools/schemas.mjs`）**
   - `clip_transform`（`transformClips`）に以下のオプショナル引数を追加する：
     - `alignToTrackId?: string`（参照 MIDI トラック ID；自身以外の既存トラックでノートが存在すること）
     - `referencePitch?: integer`（`0..127`；指定時は参照トラックの該当ピッチのみを基準アンカーにする。例：ドラムのキック `36`）
     - `alignWindowBeats?: number`（`minimum: 0.05, maximum: 2`、既定 `0.25`＝16 分音符半径）
     - `alignStrength?: number`（`minimum: 0, maximum: 1`、既定 `0.85`）
     - `pocketOffsetTicks?: integer`（`minimum: -120, maximum: 120`、既定 `0`；正値でキックより僅かに後ろにタメるレイドバックポケット、負値で前ノリ）
   - 変換先区間の各ノート `tick` について、参照トラック上のアンカーオンセット列から最近傍の `anchorTick` を探し、`|tick - anchorTick| <= Math.round(localBeatTicks * alignWindowBeats)` のとき `desired = anchorTick + pocketOffsetTicks` へ向けて `newTick = Math.round(tick + (desired - tick) * alignStrength)`（区間範囲 `[dest.start, dest.end - 1]` クランプ、および同ピッチ後続ノートと重ならないよう `duration` 調整）へ移動する。
3. **テストの追加**
   - 新規 `tests/counterpoint-pocket.test.mjs`（`test:unit` および `test` に追加）：
     - `I -> IV -> V7 -> vi -> ii7 -> V7 -> I`（および転調を含む進行）に対する `clip_generate({ pattern: 'voice_lead', voiceCount: 4 })` で、全和音遷移にわたり **声部交差 0 件・平行完全 5 度 0 件・平行 8 度 0 件・`avoid_b9` 0 件** であることを数学的に検証。
     - 主題メロディに対する `clip_generate({ pattern: 'canon', referenceTrackId, delayBeats: 2, diatonicSteps: -4 })` が `4/4` → `5/4` 境界と転調を跨いで `avoid_b9 === 0` の模倣応答を生成すること。
     - スウィング／ヒューマナイズされたドラムトラック（キック `36`）に対し、グリッドベタ打ちのベーストラックを `clip_transform({ alignToTrackId: drumId, referencePitch: 36, alignStrength: 1, pocketOffsetTicks: 12 })` で変換すると、キック同時発音ベースの全ノートが正確に `kickTick + 12` へ整列し、1-Undo で元に戻ること。

### 受け入れ条件
- [ ] 平行 5/8 度禁則 `voice_lead`、転調・変拍子対応 `canon`、および `alignToTrackId` ポケット同期が全バックエンドでパスする。

---

## Issue M18-5: オプトイン 7 帯域トーナルバランス監査（`includeTonalBalance`）、ブラウザ Live `vocoder` UI ＆ 60 小節実曲「Hyperion Zenith」

### 概要
リファレンス音源不要の 7 帯域スペクトルバランス監査 `audio_analyze_mix({ includeTonalBalance: true })` を追加し、ブラウザ Live `vocoder` UI ＆ M18 バッジ統合、および **外部ファイル非依存・スキップなしの自己完結型 60 小節・4 拍子系遷移ハイブリッド実曲「Hyperion Zenith」** を構築・実機検証してください。

### やること
1. **オプトイン 7 帯域トーナルバランス監査（`src/audio/analysis/tonal-balance.js`, `src/audio/analysis/report.js`, `src/audio/project-render.js`, `mcp/backends/clap-analysis.mjs`, `mcp/tools/schemas.mjs`）**
   - `src/audio/analysis/tonal-balance.js`（純粋 JS、DOM / Node 非依存）を新設し、`evaluateTonalBalance(bandRmsDbfs, integratedLufs, profile = 'modern_pop')` を実装する：
     - プロファイル：`'modern_pop' | 'electronic' | 'orchestral_hybrid' | 'acoustic_jazz'`（未知のプロファイルはエラー）。
     - 統合ラウドネス `integratedLufs`（非有限の無音時は全バンド `relDb: null, status: 'silent'`、`overallInCorridorCount: 0`）を基準とした各帯域の相対レベル `relDb = bandRmsDbfs[band] - integratedLufs` を算出し、各プロファイルのスタジオ標準 7 帯域ターゲットコリドー `[lowDb, highDb]` と比較する：
       - 例（`'modern_pop'` 基準コリドー目安、フルバンド商業ミックスの実測分布に適合する現実的な幅 `~8..11 dB` を設定）：
         - `sub_20_60`: `[-16, -5]`
         - `bass_60_150`: `[-11, -2]`
         - `lowMid_150_400`: `[-13, -4]`
         - `mid_400_2k`: `[-11, -2]`
         - `presence_2k_6k`: `[-15, -5]`
         - `brilliance_6k_12k`: `[-21, -9]`
         - `air_12k_20k`: `[-30, -14]`
         - （`'electronic'` はサブ／高域寄りに、`'orchestral_hybrid'` は中低域〜ダイナミック寄りに、`'acoustic_jazz'` は自然な高域ロールオフ寄りにコリドーを定義）。
       - 各帯域について `{ relDb, lowDb, highDb, deltaDb, status: 'in_range' | 'low' | 'high' }`（コリドー内なら `deltaDb: 0`、下回れば `relDb - lowDb`、上回れば `relDb - highDb`）を算出し、`subToBassDeltaDb = bandRmsDbfs.sub_20_60 - bandRmsDbfs.bass_60_150` と `overallInCorridorCount`（`0..7`）をまとめて返す。
   - **厳格オプトイン契約**: `audio_analyze_mix`（`toolSchemas` および `clapToolSchemas` 両方）に `includeTonalBalance?: boolean`（既定 `false`）と `tonalProfile?: 'modern_pop' | 'electronic' | 'orchestral_hybrid' | 'acoustic_jazz'` を追加し、**`includeTonalBalance === true` のときだけ** `report.tonalBalance` を付与する（省略／`false` 時は既存キーを 1 つも変えない）。
2. **ブラウザ Live `vocoder` UI・M18 バッジ ＆ Musepack 往復（`src/main.js`, `src/ui/project-v2.js`）**
   - `src/main.js`:
     - `ROUTE_EFFECT_LABELS` および `mountRouteTrackEffects` のライブスライダー生成対象に `['vocoder', 'ボコーダー']` を追加する。
     - バッジ表示に `vocoder`（`sidechainSourceId` 有り時は `Vocoder SC`、無し時は `Vocoder`）および `user-sampler` のマルチサンプル／カスタムキットバッジ（`zones.length >= 2` 時に `Multisample`）を追加する。
   - `tests/musepack-bounce.test.mjs`: ブラウザ `writeMusepack` → `readMusepack` → 新規 MCP セッション読込で、外部キー `vocoder`・`sampler_build` ゾーン＆アセット・`audio_morph` WAV が欠落なく完全往復することを検証する。
3. **60 小節・4 拍子系遷移ハイブリッド実曲ショーケース「Hyperion Zenith」（`tools/native/hyperion-zenith.mjs`, `package.json`, `docs/mcp-protocol.md`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:zenith": "node tools/native/hyperion-zenith.mjs"` を追加する。
   - **重要（スキップ禁止・外部ファイル依存禁止）**: `tools/native/hyperion-zenith.mjs` は `createHyperionZenith(call, dir)` をエクスポートし、既存の `.tmp` ファイル等に一切依存せず `project_manage({ action: 'create', title: 'Hyperion Zenith' })` からゼロベースで **60 小節・122→130 BPM・3 回転調（`D minor` → 17 小節 `F lydian` → 33 小節 `Bb major` → 45 小節 `D major`）・4 拍子系遷移（1–16 小節 `4/4` → 17–24 小節 `6/8` → 25–32 小節 `5/4` → 33–42 小節 `7/8` → 43–60 小節 `4/4`）・16 トラック以上** のフル編成ハイブリッド実曲を構築する：
     - **`M18-3` `sampler_build` 両モード実証**: `sampler_build({ mode: 'drum_kit', style: 'punchy_studio', roundRobins: 2, velocityLayers: 2 })` で構築したチョーク＆ラウンドロビン付きカスタムキットトラックと、FM／シンセレイヤーを `sampler_build({ mode: 'multisample_bounce', pitches: [48, 60, 72], autoLoop: true })` でリサンプリングした持続マルチサンプラートラックを演奏に組み込む。
     - **`M18-4` `voice_lead`・`canon`・ポケット同期実証**: ストリングスアンサンブルに 4 声 **`pattern: 'voice_lead'`**（平行 5/8 度ゼロ）、`5/4` & `7/8` ブリッジに対位法 **`pattern: 'canon'`**、そしてエレクトリックベースにキック（`referencePitch: 36`）への **`clip_transform({ alignToTrackId, pocketOffsetTicks: 10 })`** ポケット吸着を適用する。
     - **`M18-2` 外部キー `vocoder` ＆ `audio_morph` 実証**: 浄化・ハーモナイズしたボーカル／リードステム（またはリズムモジュレータ）を `sidechainSourceId` として Surge XT `synth-chords` トラックの 16 バンド **`vocoder`** を駆動し、さらにストリングスバウンス×パーカッションバウンスを **`audio_morph({ mode: 'rhythmic_gate' })`**（または `'envelope_transfer'`）でクロス合成したトランジション音響トラックを配置する。
     - **空間音響・オートミックス・マスタリング・全形式書き出し**:
       - `ir_configure` カスタム `hall` / `cathedral` `audio-ir` Aux ＋ `shimmer-reverb` Aux ＋ `Surge XT Effects.clap` Aux ＋ ダッキング `stereo-delay` Aux ＋ 外部キー `multiband-compressor` ＋ Surge XT `"synth:*"` パラメータ LFO／カーブ。
       - `audio_auto_mix({ autoMonoBass: true, autoDeEss: true, autoSectionRide: true })` → `audio_auto_master({ profile: 'streaming', warmthPct: 22 })` → `audio_analyze_mix({ includeDelivery: true, includeTonalBalance: true, tonalProfile: 'modern_pop', includeSections: true, includeBarMetrics: true, includeStems: true })`。
       - `harmony_analyze` で `avoid_b9 === 0` を検証し、成果物一式（`Hyperion-Zenith.muse.json` + `.assets/`、`Hyperion-Zenith.musepack.zip`、`.wav`、`-16bit-dithered.wav`、`.flac`、`.mid`、`-stems.zip`、`-bus-stems.zip`［`stemMode: "buses", includeReturns: true`］、`-analysis.json`）を保存する。
   - `tests/hybrid.test.mjs` に **スキップなしの統合テスト** を追加し、以下を検証する：
     - `totalBars === 60`、4 種の拍子遷移（`6/8`, `5/4`, `7/8`, `4/4`）、3 回転調、ポータビリティ（ローカルパス・Base64・`pluginId`・`.clap` 一切なし）、`vocoder`（`sidechainSourceId` 付き）、`sampler_build` によるマルチゾーン `user-sampler` 2 系統（ドラムキット＆ループ付きマルチサンプル）、`audio_morph` トラック、`audio-ir` アセットの存在。
     - **`M18-1` ステムキャッシュヒット検証**: ショーケース実行完了時点で `backend.stemReuseCount > 0`（少なくとも最終ステム解析→ステム ZIP 書き出し等で 15 件以上のステム再利用が発生していること）を確認。
     - `report.bars.length === 60`、`phase-cancellation` 0 件、クリッピング 0 件、`avoid_b9` 0 件、Section Lift `>= 4.5 LU`、**`-14.0 ± 0.4 LUFS`**、True Peak **`<= -0.95 dBTP`**、`delivery.targets.spotify.compliant && delivery.targets.youtube.compliant`、`tonalBalance.overallInCorridorCount >= 5`、および新規 `SessionStore` での `Hyperion-Zenith.musepack.zip` 再読込 LUFS 差 `< 0.05 LU`。
4. **ドキュメント更新（`docs/mcp-protocol.md`, `README.md`）**
   - MCP 全 39 ツール（CLAP 27 ツール）一覧、マルチステムキャッシュ高速化、`vocoder` ＆ `audio_morph`、`sampler_build`、`voice_lead` / `canon` / ポケット同期、`includeTonalBalance`、および `npm run demo:zenith` の説明を簡潔に追記する。

### 受け入れ条件
- [ ] `node --check src/main.js`、`npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid`（`Hyperion Zenith` スキップなし完走）がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティおよび `tests/spectrum-report.test.mjs` の既存レポート契約が 100% 維持される。
