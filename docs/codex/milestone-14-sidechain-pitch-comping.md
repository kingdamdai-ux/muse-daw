# Milestone 14 — 外部キー動的スペクトルアンマスキング・Audio-to-MIDI／カスタムグルーヴ抽出・CLAP v9 パラメータ探索＆ステレオテープディレイ・等電力クロスフェード＆マルチテイクコンピング・ブラウザ `.musepack.zip` 双方向ラウンドトリップ（M14-1 〜 M14-5）

## 目標

Milestone 13 で完成したゼロクロス `audio_slice`・複合拍子対応 `arrangement_edit`・CLAP Host `v9` ポリフォニック表現＆任意シンセパラメータ・2 帯域 `stereo-imager` ＆ `bus-limiter`・小節別コンター＆逆相診断基盤（全 201 テスト）をさらに発展させ、AI エージェントが人間のプロデューサー／ミックスエンジニアと同等の閉ループ制作を完結させるための 5 大領域を完成させる：

1. **外部キー対応 Web サイドチェイン DSP（`dynamic-eq` / `vca-compressor` `sidechainSourceId`）＆ 動的スペクトルアンマスキング（`M14-1`）**: Track / Group / Aux / Master インサート上の `dynamic-eq` および `vca-compressor` に `sidechainSourceId`（任意の別トラック ID またはグループバス ID、循環参照検査付き）を開放して 2 入力 `AudioWorklet` で駆動し、`audio_auto_mix` の `auto-unmask`（`dynamic-eq`）を「主役パートが該当帯域で発音している瞬間だけ伴奏をダッキングし、ソロ／休符区間では原音を一切削らない」外部キー方式へ進化させる。
2. **単音 Audio-to-MIDI ピッチ採譜 ＆ 16 分カスタムグルーヴ抽出（`M14-2`）**: ローカル WAV/24-bit FLAC またはセッション `assetId` から YIN 累積平均正規化差分で単音メロディ／ベースライン（`960 PPQN` ノート＋任意の `detuneCents` 微細調律＋スケール吸着）を採譜し、同時にオンセット列から 16 分グリッドの微細タイミング揺らぎ `grooveSpec`（`template: "custom"`, `steps: number[]`、Route A ⇔ CLAP サンプルフレーム完全一致）を抽出・適用できる 1-Undo **`audio_to_midi`**（非破壊 `dryRun: true` 対応、全バックエンド対応）を実装。
3. **CLAP v9 `"synth:*"` パラメータ探索（`catalog_search_sounds`）＆ `stereo-delay` Worklet ＋ カスタム Aux フル DSP チェーン（`M14-3`）**: `catalog_search_sounds` に `patchId` / `includeSynthParams` / `paramQuery` / `maxSynthParams` を追加して AI が登録 CLAP 音源の `"synth:<ParamName>"` と正規化初期値を自律検索できるようにするとともに、分数サンプル補間・ピンポン・帯域制限フィードバック・テープワウ変調を備えた **`stereo-delay`** Worklet とカスタム Aux バスでの多段 M4 DSP チェーン（`fdn-room` / `stereo-delay` → `saturator` → 外部キー `vca-compressor` によるダッキング空間リターン等）を実装。
4. **等電力／S 字オーディオフェード（`fadeShape`）＆ 1-Undo マルチテイク・コンピング（`M14-4`）**: オーディオクリップに `fadeShape: "linear" | "equal_power" | "s_curve"` を導入して無相関クロスフェード中央の `-3 dB` 落ち込みを解消し、複数の録音・バウンス・生成テイク（Audio または MIDI）から指定小節／拍区間を等電力オーバーラップクロスフェード付きで 1 本のトラックへシームレス接合する 1-Undo **`track_comp`** を実装。
5. **ブラウザ `.musepack.zip` 双方向エクスポート・Live DSP UI 統合 ＆ 44 小節ハイブリッド実曲「Aurora Continuum」（`M14-5`）**: ブラウザ UI からインメモリ素材および Base64 録音素材を SHA-256 検証付き `muse-asset://` へ正規化して束ねる `writeMusepack`（**「Musepackをエクスポート」** ボタン）を実装してブラウザ ⇔ MCP 双方向 `.musepack.zip` ラウンドトリップを完結させ、`stereo-delay` Live DSP UI・M14 バッジ、および全 M14 機能を結集した 44 小節・変拍子ハイブリッド実曲「Aurora Continuum」を構築。

`main`（M13 統合済み `6a8f647` 以降）を起点に、**M14-1 → M14-2 → M14-3 → M14-4 → M14-5** の順で 1 件ずつ段階コミット（または PR）を作成する。既存の全 201 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs` で `assert.deepEqual` 検査されている。スキーマ変更時は必ず両ファイルを同一キー・同一制約で同時更新し、`src/core/schema-v2.js` の `validateSchema` がサポートするキーワード（`type`, `const`, `enum`, `minimum`, `maximum`, `exclusiveMinimum`, `minLength`, `maxLength`, `pattern`, `format`, `minItems`, `maxItems`, `prefixItems`, `items`, `required`, `properties`, `additionalProperties`, `$ref`, `anyOf`, `oneOf`, `allOf`, `if`/`then`）のみを使用すること。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio / Node 非依存、`src/audio/*` は DOM / Node 非依存を厳守する。
- **エンジン非依存・ポータブル IR v2**: ローカルファイルパス、`.clap` パス、`pluginId`、生 SHA-256（`muse-asset://<sha256>.<ext>` 論理 URI および `assets[*].sha256` を除く）、`bindings.native` は `MuseProject IR v2` に一切保存しない。また `.musepack.zip` 内には `data:` Base64 埋め込み音声を一切残さない。
- **客観診断と編集の分離**: `audio_analyze_mix`、`harmony_analyze`、`audio_slice({ dryRun: true })`、および `audio_to_midi({ dryRun: true })` は完全に非破壊の読み取り専用動作とし、プロジェクト状態や Undo 履歴を一切変更しない。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M14-1 — 外部キー Web サイドチェイン DSP ＆ 動的スペクトルアンマスキング** | `dynamic-eq` / `vca-compressor` の 2 入力 `sidechainSourceId` 対応（Track / Group / Aux / Master）、`audio_auto_mix` の外部キー `auto-unmask`。 | 外部キー発音中のみ対象帯域／レベルが減衰し、キー無音／ミュート時は `0 dB` 完全通過となり、循環参照が拒否される。 |
| **M14-2 — YIN 単音 Audio-to-MIDI 採譜 ＆ カスタムグルーヴ抽出（`audio_to_midi`）** | `src/audio/analysis/pitch.js`、`$defs.grooveSpec` の `template: "custom"` + `steps`、1-Undo `audio_to_midi`（`melodic` / `groove_only` / `dryRun`）。 | 単音フレーズのピッチ＆`detuneCents` 復元と 16 分カスタムグルーヴ抽出が動作し、Route A と CLAP のカスタムグルーヴフレームが完全一致する。 |
| **M14-3 — CLAP v9 パラメータ探索・`stereo-delay`・カスタム Aux フル DSP** | `catalog_search_sounds` の `patchId` / `includeSynthParams` / `paramQuery` / `maxSynthParams`、`src/audio/dsp/stereo-delay.js`、カスタム Aux 多段 M4 チェーン。 | AI が `"synth:*"` 名と初期値を検索でき、`stereo-delay` とリードキーでダッキングされる Aux 空間リターンが Web / Hybrid 双方で動作する。 |
| **M14-4 — 等電力／S 字フェード（`fadeShape`）＆ マルチテイク・コンピング（`track_comp`）** | `$defs.clip.fadeShape`（`linear` / `equal_power` / `s_curve`）、`src/core/comping.js`、1-Undo `track_comp`（MIDI ＆ Audio オーバーラップクロスフェード）。 | 無相関テイクの `equal_power` クロスフェードが定電力（落ち込みなし・クリックなし）で繋がり、MIDI/Audio マルチテイクが 1-Undo でコンピングされる。 |
| **M14-5 — ブラウザ `.musepack.zip` 書出・Live DSP UI ＆ 44 小節実曲「Aurora Continuum」** | `writeMusepack` と「Musepackをエクスポート」UI、`stereo-delay` Live DSP ＆ M14 バッジ、44 小節・変拍子実曲 `aurora-continuum.mjs`。 | ブラウザ ⇔ MCP 双方向 `.musepack.zip` ラウンドトリップと全テストスイートがパスし、44 小節実曲「Aurora Continuum」が全指標クリアで完走する。 |

---

## Issue M14-1: 外部キー対応 Web サイドチェイン DSP（`dynamic-eq` / `vca-compressor`）＆ 動的スペクトルアンマスキング

### 概要
`insertEffect.sidechainSourceId` を Web Audio の `dynamic-eq` および `vca-compressor` にも開放して 2 入力 `AudioWorklet` で駆動し、`audio_auto_mix` のマスキング解消（`auto-unmask`）が「競合する主役パートが発音している瞬間だけ伴奏の対象帯域をカットし、主役が休符の区間では伴奏を一切削らない」ようにしてください。

### やること
1. **エフェクト検証＆トラック削除クリーンアップ（`src/core/effect-params.js`, `src/core/commands.js`）**
   - `effect-params.js`:
     - `SIDECHAINABLE_EFFECTS = new Set(['clap-fx', 'dynamic-eq', 'vca-compressor'])` を定義し、`validateEffectSettings` でこれら 3 種に対する `sidechainSourceId`（実在する Track ID または Group Bus ID）を許可する。未対応エフェクト種別や存在しない ID／Aux バス ID の指定時は明快なエラーを投げる。
     - 既存の DFS 循環参照検査（`Circular FX sidechain`）で、グループバスの子トラック依存に加えて、`target.kind === 'aux'` の場合はその Aux バスへ `sends`（またはセンドオートメーション）を送っているトラック群も依存辺に含め、Aux → 送信元トラックへの逆流サイドチェイン循環も確実に拒否する。
   - `commands.js`:
     - `configureTrack({ action: 'remove', trackId })` 実行時、残存トラック・全バス・マスターの `inserts` 内で `fx.sidechainSourceId === trackId` を持つ要素から `delete fx.sidechainSourceId` を行い、トラック削除後に孤立参照でバリデーションエラーにならないようにする。
2. **2 入力 AudioWorklet 外部キー検出（`src/audio/dsp/dynamic-eq.js`, `src/audio/dsp/dynamics.js`, `src/audio/dsp/route-effects.worklet.js`, `src/audio/dsp/route-effects.js`）**
   - `createDynamicEq(sampleRate, params, { externalSidechain = false } = {})` → `(input, output, sidechain)`:
     - `externalSidechain === false`（既定）のときは従来どおり `input` から帯域パワーを検出する（既存出力と 1 ビットも変えない）。
     - `externalSidechain === true` のときは `sidechain` 入力のみから帯域検出フィルタ（`detectorZ1` / `detectorZ2`）を駆動し、減衰フィルタ（`filterZ1` / `filterZ2`）は `input` → `output` に適用する。`sidechain` が未接続・空チャンネル・無音（`!sidechain?.[0]?.length`）の場合は検出サンプル `0`（カット量 `0 dB`）として `input` を無減衰通過させる（**決して `input` 自己検出へフォールバックさせないこと**）。
   - `createCompressor(sampleRate, params, { externalSidechain = false } = {})` → `(input, output, sidechain)`:
     - `externalSidechain === false`（既定）のときは従来どおり `linkedPeak(input, frame)` を使う（既存出力と完全一致）。
     - `externalSidechain === true` のときは `sidechain?.[0]?.length ? linkedPeak(sidechain, frame) : 0` からゲインリダクションを算出し、`input` に対してゲイン・`makeupDb`・`driveDb`・`mixPct` を適用する。
   - `route-effects.js` & `route-effects.worklet.js`:
     - `createRouteEffectNode` で `const externalSidechain = Boolean(effect.sidechainSourceId);` を判定し、`numberOfInputs: externalSidechain ? 2 : 1` および `processorOptions: { type: effect.type, params: effect.params, externalSidechain }` を渡す。
     - `RouteEffectProcessor` で `processors[type](sampleRate, params, { externalSidechain })` を生成し、`process(inputs, [output], parameters)` から `this.processBlock(inputs[0] ?? [], output, inputs[1])` を呼ぶ。
3. **Web Audio グラフ配線＆ステム `keyOnly` 解決（`src/audio/render-engine.js`, `src/core/migrate-v1.js`, `src/ui/project-v2.js`）**
   - `migrate-v1.js` の `hasKeys` 判定対象を `clap-fx` だけでなく `sidechainSourceId` を持つすべてのインサート（既に `inserts?.some(f => f.sidechainSourceId)` で判定済み）に保ち、ブラウザ側の `keepBrowserRouteSettings` / `exportBrowserProjectV2` でも Web エフェクト上の `sidechainSourceId`（削除済みトラック参照時は除去）が欠落しないようにする。
   - `render-engine.js`:
     - 有効な Web インサートから `sidechainSourceId` として参照されているトラックには `postFader` ステージング（`eqInput` 入力ゲイン `1`・パン `0`、フェーダー／パンは後段 `postFader` で適用）を有効化し、`HybridBackend` のドライキー仕様と一致させる。
     - `effectNode` が `effect.sidechainSourceId` を持つ場合：
       - キーが非ミュートの Track なら、そのトラックのドライ入力タップ（`channels.get(sourceTrack)?.eqInput`、フリーズトラック時は `trim`）を `connect(node, 0, 1)` で第 2 入力へ接続する。
       - キーが非ミュートの Group Bus なら、そのグループのプリフェーダー合算タップ（`folderBuses.get(sourceFolder)?.dry.preFader`）を `connect(node, 0, 1)` で第 2 入力へ接続する。
       - キー源がミュート（`trackMuted` または `folder.mute`）のときは第 2 入力へ接続せず、`0 dB` 減衰とする。
     - 個別ステム出力および `track_bounce`（`separateTrack` / `routing === 'bus'`）実行時は、レンダー対象のストリップ／バス上で有効な `sidechainSourceId` が参照する非ミュート外部トラック（グループキーの場合はその非ミュート子トラック群、多段チェーン時は推移的に解決）を `keyOnly` に追加し、キー音声を出力に混入させないまま正確な外部サイドチェイン減衰をステムに反映させる。
4. **`audio_auto_mix` の外部キースペクトルアンマスキング化（`mcp/auto-mix.mjs`）**
   - `unmaskPairs(parts, findings, limit)` において、競合ペア `[a, b]` のうち `priority` が高い側（同優先度なら `level` が高い側）を `dominant`、もう一方を `subordinate` とし、`subordinate.channel` に挿入／更新する `auto-unmask`（`type: 'dynamic-eq'`）に **`sidechainSourceId: dominant.id`** を設定する。
5. **テストの追加**
   - `tests/route-effects.test.mjs` & `tests/headless-render.test.mjs`:
     - `createDynamicEq` / `createCompressor`（`externalSidechain: true`）が `sidechain` 無音時に原音を無減衰通過させ、`sidechain` に 1 kHz / 強信号が入った区間だけ正確に減衰させること。
     - 自己参照（Track A → Track A）や循環参照（Track A ⇄ Track B、Group → 子 Track）が `validateProjectV2` で拒否され、キートラック削除時に `sidechainSourceId` が安全にクリーンアップされること。
     - 実ブラウザ `OfflineAudioContext` 上で、`audio_auto_mix` をかけたプロジェクトにおいてリードが休符の小節（例：1〜2 小節のピアノソロ）ではピアノの 1〜2 kHz 帯域が一切削られず、リードが重なる小節（3〜4 小節）でのみ `auto-unmask` が動作してマスキングが減少すること。

### 受け入れ条件
- [ ] `sidechainSourceId` 未指定の既存 `dynamic-eq` / `vca-compressor` の出音が 1 ビットも変わらない。
- [ ] Track / Group / Master 上の外部キー `dynamic-eq` / `vca-compressor` と `audio_auto_mix` の外部キー `auto-unmask` が単体・ヘッドレス実音テストともにパスする。

---

## Issue M14-2: 単音 Audio-to-MIDI ピッチ採譜 ＆ 16 分カスタムグルーヴ抽出（`audio_to_midi` ＆ `grooveSpec.template: "custom"`）

### 概要
WAV / 24-bit FLAC ファイルまたはセッション内のバウンス／録音 `assetId` から単音メロディ・ベースフレーズを `960 PPQN` の MIDI ノート（＋任意の `detuneCents`）へ採譜し、あわせて音声オンセット列から 16 分グリッドのカスタムグルーヴ（`grooveSpec.template: "custom"`, `steps`）を抽出・他トラックへ適用できる **`audio_to_midi`** を実装してください。

### やること
1. **カスタムグルーヴスキーマ＆ Route A ⇔ CLAP 完全一致実装（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/groove.js`, `src/core/migrate-v1.js`, `src/audio/render-engine.js`）**
   - `$defs.grooveSpec` を両スキーマ完全一致で以下のように拡張する：
     ```json
     "grooveSpec": {
       "type": "object",
       "required": ["enabled", "template", "amountPct"],
       "additionalProperties": false,
       "properties": {
         "enabled": { "type": "boolean" },
         "template": { "type": "string", "enum": ["swing-54", "swing-62", "shuffle", "custom"] },
         "amountPct": { "type": "number", "minimum": 0, "maximum": 100 },
         "steps": {
           "type": "array",
           "minItems": 2,
           "maxItems": 16,
           "items": { "type": "number", "minimum": -0.5, "maximum": 0.5 }
         }
       },
       "if": { "properties": { "template": { "const": "custom" } }, "required": ["template"] },
       "then": { "required": ["steps"] }
     }
     ```
   - `src/core/groove.js`:
     - `applyGrooveOffsetTicks` で `const pattern = groove?.enabled && (groove.template === 'custom' ? groove.steps : patterns[groove.template]);` とする（丸め前の浮動小数点 tick 値を返す既存仕様を維持し、Route A の V1 スケール計算と CLAP `v4`/`v5`/`v9` の `48 kHz` フレーム換算を 1 フレームの誤差もなく一致させる）。
   - `migrate-v1.js`（`timingFields` および `fromTransport` / `toTransport`）と `render-engine.js`（`groovePosition`）で `groove.template === 'custom'` と `steps` 配列を双方向保持・適用する。
2. **DOM 非依存 YIN ピッチ採譜＆グルーヴ抽出エンジン（`src/audio/analysis/pitch.js`）**
   - DOM / Web Audio ノード / Node 非依存の純粋 JS モジュールとして以下を実装する：
     - `transcribeAudioToMidi(channels, sampleRate, options = {})`:
       - オプション：`minFreqHz = 55`（`20..2000`）, `maxFreqHz = 1760`（`80..4200`, `maxFreqHz > minFreqHz`）, `clarityThreshold = 0.82`（`0.5..0.99`）, `minNoteMs = 60`（`20..1000`）, `includeDetune = false`, `allowedPitchClasses = null`（`Set<number>` または `null`）。
       - ステレオ入力時はモノラル和 `(L + R) * 0.5` を基本とし、逆相信号でモノ和 RMS が各チャンネル最大 RMS の `0.2` 未満に落ちる場合は最大 RMS チャンネルを採用する。
       - **YIN 推定**: 窓長 `Math.min(4096, Math.max(256, Math.ceil(2 * sampleRate / minFreqHz)))`、ホップ `Math.max(1, Math.round(sampleRate * 0.01))`（`10 ms`）で各フレームの RMS（`-55 dBFS` 以下は無音フレーム）とラグ範囲 `[tauMin, tauMax]`（`tauMin = Math.max(2, Math.floor(sampleRate / maxFreqHz))`, `tauMax = Math.ceil(sampleRate / minFreqHz)`）の差分関数 $d(\tau)$ および累積平均正規化差分 $d'(\tau)$ を計算する。閾値 `yinThreshold = 1 - clarityThreshold` を最初に下回る極小ラグ（なければ最小値ラグが `yinThreshold * 1.25` 未満のとき採用）を 3 点放物線補間して精密周期を求め、連続 MIDI 値 $m = 69 + 12 \log_2((sampleRate / \tau) / 440)$ を得る。
       - **セグメント化**: `detectAudioSlices`（`src/audio/analysis/transients.js`）による同一ピッチ再発音オンセット境界、無音フレーム、または直前フレーム群の中央値からのピッチ跳躍（`>= 0.65` 半音）でノート区間を切り分け、`minNoteMs` 未満の短断片は除外（または同一整数ピッチの直前ノートへ吸収）する。
       - 各ノート区間について有声フレームの連続 MIDI 中央値 `medianMidi` を求め、`allowedPitchClasses?.size` 指定時は最近傍の許可ピッチクラスへ丸めた整数 `pitch`（`0..127`）を決定し、`includeDetune: true` 時は `detuneCents = Math.max(-50, Math.min(50, Math.round((medianMidi - Math.round(medianMidi)) * 100)))`（`0` のときは省略可または `0`）を付与する。区間 RMS（`-48..0 dBFS`）から `velocity`（`1..127`）を算出し、`{ startSec, endSec, durationSec, pitch, velocity, ...(includeDetune && detuneCents ? { detuneCents } : {}) }` の配列を返す。
     - `extractGrooveFromOnsets(onsetsSec, { bpm = 120, stepCount = 8, maxOffsetSteps = 0.35 } = {})`:
       - `stepCount`（`2..16`、既定 `8`）と `stepSec = 60 / bpm / 4`（16 分音符秒数）に基づき、各オンセット秒 `t >= 0` の最近傍 16 分グリッド番号 `gridIndex = Math.round(t / stepSec)` と位相ズレ `deltaSteps = (t - gridIndex * stepSec) / stepSec` を計算する。
       - `Math.abs(deltaSteps) <= maxOffsetSteps`（グリッド近傍の意図的マイクロタイミング）を満たすオンセットを `slot = ((gridIndex % stepCount) + stepCount) % stepCount` ごとに平均し、小数第 4 位程度に丸めた `steps`（観測なしの slot は `0`、範囲 `-0.5..0.5`）を持つ `{ enabled: true, template: 'custom', amountPct: 100, steps }` を返す。
3. **MCP ツール `audio_to_midi`（`mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - MCP ツール **`audio_to_midi`** を追加する（`toolSchemas` では `anyOf: [{ required: ['path'] }, { required: ['assetId'] }]`；`clapToolSchemas` にも含め、CLAP モードでは `assetId` を除いた `required: ['path']` スキーマとして公開する。`tests/mcp-closed-loop.test.mjs` のツール一覧を更新）：
     - 引数：
       - `path?`: `string`, `assetId?`: `string`
       - `mode`: `'melodic' | 'groove_only'`（既定 `'melodic'`）
       - `targetTrackId?`: `string`, `patchId?`: `string`（新規トラック作成時の `instrument.patchId`、既定 `'basic-sine'`）, `name?`: `string`
       - `startBar`: `bar`（既定 `1`）, `sourceBpm?`: `20..400`
       - `minFreqHz`: `20..2000`（既定 `55`）, `maxFreqHz`: `80..4200`（既定 `1760`）, `clarityThreshold`: `0.5..0.99`（既定 `0.82`）, `minNoteMs`: `20..1000`（既定 `60`）
       - `includeDetune`: `boolean`（既定 `false`）, `snapToKey`: `boolean`（既定 `false`）
       - `extractGroove`: `boolean`（既定 `false`；`mode === 'groove_only'` 時は常に `true` 扱い）, `grooveSteps`: `integer 2..16`（既定 `8`）, `applyGrooveTrackIds?`: `string[]`
       - `insertMode`: `'replace_range' | 'merge'`（既定 `'replace_range'`）, `dryRun`: `boolean`（既定 `false`）
     - 動作：
       - `decodeAudioFilePcm` で PCM を取得し、`refBpm = sourceBpm ?? tempoAtTick(project, startTick)` を決定する。
       - `mode === 'melodic'` では `transcribeAudioToMidi`（`snapToKey: true` 時は `keyAtBar(project, startBar)` の有効スケールピッチクラスを渡す）を実行して秒単位ノートを `startBar` 起点の `960 PPQN` 絶対 Tick ノート列（曲末を超えない範囲に収める）へ変換する。ノートが 0 件の場合は無変更でエラーを投げる。
       - `extractGroove || mode === 'groove_only'` のときは、(`mode === 'melodic'` かつ有声ノートが 2 件以上あればノート開始秒列、それ以外は `detectAudioSlices(channels, sampleRate, { mode: 'transients' })` の開始秒列）から `extractGrooveFromOnsets` で `groove` を算出する。
       - `dryRun: true` のときはセッションを一切変更せず `{ sampleRate, durationSec, noteCount: notes.length, notes, ...(groove && { groove }) }` を返す。
       - 通常実行時は **単一 Undo トランザクション（`applyBatch`）** で：
         1. `mode === 'melodic'` の場合、`targetTrackId` 未指定なら新規 `instrument` トラック（`instrument: { patchId }`）を追加（既存トラック指定時は `kind !== 'audio'` を検証）し、`writeClipNotes` で採譜ノートを書き込む。
         2. `groove` が算出され `applyGrooveTrackIds?.length` が指定されていれば各対象トラックに `configureTrack({ action: 'update', trackId, groove })` を適用する（`mode === 'groove_only'` で `applyGrooveTrackIds` 未指定かつ `targetTrackId` 指定時は `targetTrackId` に適用、どちらも未指定時は `setArrangementStructure({ groove })` で楽曲全体のグルーヴに設定）。
4. **テストの追加**
   - 新規 `tests/audio-to-midi.test.mjs`（`test:unit` および `test` に追加）＆ `tests/commands-v2.test.mjs`:
     - `A3 (220 Hz) → C4 (261.63 Hz, +22 cents detune) → D4 (293.66 Hz) → E4 (329.63 Hz)` の合成単音 WAV に対し、`audio_to_midi({ dryRun: true, includeDetune: true })` が 4 音のピッチ `[57, 60, 62, 64]` と第 2 音の `detuneCents`（`+22 ± 3 cents`）を正確に検出し、プロジェクトが無変更であること。
     - 裏 16 分音符を `+15%` 遅らせたパーカッシブ WAV から `audio_to_midi({ mode: 'groove_only', grooveSteps: 4 })` が `steps[1] > 0.1` かつ `steps[0] ≈ 0` のカスタムグルーヴを抽出し、Undo 1 回で完全に元に戻ること。
     - `groove: { enabled: true, template: 'custom', amountPct: 75, steps: [0, 0.12, -0.05, 0.18] }` で Route A（`groovePosition`）と CLAP（`prepareClapRenderV4`）のノート発音フレームが完全一致すること。

### 受け入れ条件
- [ ] `audio_to_midi`（`melodic` / `groove_only` / `dryRun` / `includeDetune` / `snapToKey`）とカスタム `grooveSpec` が純 Node 単体テストおよび全バックエンドで動作する。

---

## Issue M14-3: CLAP v9 パラメータ探索（`catalog_search_sounds`）＆ `stereo-delay` Worklet ＋ カスタム Aux フル DSP チェーン

### 概要
AI が登録済み CLAP 楽器の `"synth:<ParamName>"` パラメータ名と初期値を `catalog_search_sounds` から検索できるようにし、あわせて分数補間テープ／ピンポンディレイ **`stereo-delay`** Worklet とカスタム Aux バスでの多段 M4 DSP チェーン（リードトラックをキーにしたダッキング空間リターン等）を実装してください。

### やること
1. **CLAP v9 `"synth:*"` パラメータ探索（`tools/native/register-clap.mjs`, `tools/native/surge.mjs`, `mcp/backends/clap-catalog.mjs`, `mcp/backends/hybrid.mjs`, `mcp/backends/backend-interface.mjs`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `register-clap.mjs` (`parametersFor`) & `surge.mjs`:
     - 既存の `plugin.synthParameters`（一意なパラメータキー文字列配列）を後方互換のためそのまま維持しつつ、`--inspect-plugin` が返す `default`（`0..1` 正規化値）と `stepped`（真のときのみ `true`）を `plugin.synthParameterInfo = { [key]: { default, ...(stepped && { stepped: true }) } }` としてマップエントリに保存する。
     - `clap-catalog.mjs` でオプショナルな `entry.synthParameterInfo` のスキーマ妥当性（各キーが `synthParameters` に含まれ、`default` が `0..1` の有限数、`stepped` が真偽値または未定義）を検証する。旧形式マップ（`synthParameterInfo` なし、`synthParameters: string[]` のみ）もエラーなく受け入れる。
   - `catalog_search_sounds` の入力スキーマと検索実装を拡張する：
     - 追加オプション引数：
       - `patchId?`: `string`（指定時は `item.patchId === patchId` で厳密一致フィルタ）
       - `includeSynthParams?`: `boolean`（既定 `false`）
       - `paramQuery?`: `string`（空白区切りトークンの大文字小文字無視部分一致フィルタ；空でない文字列が指定された場合は自動的に `includeSynthParams: true` として扱う）
       - `maxSynthParams?`: `integer`（`minimum: 1, maximum: 256`、既定 `64`）
     - 通常の `catalog_search_sounds({})` 呼び出しでは応答サイズを肥大化させないため従来どおり `synthParameters` を返さない。
     - `includeSynthParams === true` または有効な `paramQuery` が指定された場合のみ、CLAP インストゥルメント項目（`entry.synthParameters` を持つパッチ）に以下を付与する：
       - `totalSynthParams`: 登録済み `synthParameters` の総数（フィルタ前件数）
       - `synthParameters`: `paramQuery` にマッチした先頭最大 `maxSynthParams` 件の配列 `[{ param: 'synth:' + key, ...(info && { default: info.default, ...(info.stepped && { stepped: true }) }) }]`
     - ローカル `.clap` / `.fxp` ファイルパス、SHA-256 ハッシュ、`pluginId` は応答に一切含めないこと。
2. **新規 Web M4 AudioWorklet エフェクト：`stereo-delay`（`src/audio/dsp/stereo-delay.js`, `src/core/effect-params.js`, `src/audio/dsp/route-effects.worklet.js`）**
   - `effect-params.js` に `'stereo-delay'` を追加する：
     - `timeMs`: `[375, 10, 2000]`
     - `feedbackPct`: `[35, 0, 92]`
     - `pingPongPct`: `[100, 0, 100]`
     - `lowCutHz`: `[140, 20, 2000]`
     - `highCutHz`: `[6500, 1000, 20000]`
     - `modRateHz`: `[0.6, 0.05, 5]`
     - `modDepthMs`: `[0.8, 0, 4]`
     - `mixPct`: `[35, 0, 100]`
   - `src/audio/dsp/stereo-delay.js`（`createStereoDelay(sampleRate, params)`）:
     - 最大ディレイ長（`Math.ceil(sampleRate * 2.05) + 8` フレーム）の L/R 倍精度リングバッファを確保する。
     - L/R 直交位相（`sin` / `cos`）のサイン LFO により各チャンネルの読み出し遅延フレーム `delayFrames = clamp((timeMs ± modDepthMs * lfo) * sampleRate / 1000, 1, maxFrames - 3)` を算出し、線形または 3 次エルミート／ラグランジュ分数補間でリングバッファからクリックなしに読み出す（`timeMs` の `"fx:<id>:timeMs"` オートメーション中も滑らかにピッチシフト／追従する）。
     - フィードバック経路では 1 次ハイパス（`lowCutHz`）と 1 次ローパス（`Math.max(lowCutHz + 50, highCutHz)`）を通して帯域制限したウェット信号 `wetL, wetR` を作り、`ping = pingPongPct / 100` に応じて：
       - `ping === 0`（純ステレオ）：`writeL = inL + fb * wetL`, `writeR = inR + fb * wetR`
       - `ping === 1`（完全ピンポン）：モノ和入力 `mono = (inL + inR) * 0.5` を左へ入れ、`writeL = mono + fb * wetR`, `writeR = fb * wetL`（第 1 エコーが L、第 2 エコーが R、第 3 エコーが L へ交互跳躍）
       - 中間値 `0 < ping < 1` は両者を連続線形補間する。発散防止のためフィードバック書き込み値には穏やかなソフトクリップまたは有限値ガードを入れる。
     - `mixPct === 0` のときはドライ入力とビット完全一致で出力する。
3. **カスタム Aux バスの多段 M4 DSP チェーン開放（`src/core/effect-params.js`, `src/core/migrate-v1.js`, `src/audio/route-project.js`, `src/audio/render-engine.js`）**
   - カスタム Aux バスで許可する Web エフェクト集合を `AUX_WEB_EFFECTS = ['stereo-chorus', 'stereo-imager', 'stereo-delay', 'saturator', 'vca-compressor', 'dynamic-eq', 'bus-limiter']` に拡張する（**`transient-shaper` は引き続きトラック／グループ専用とし、Aux 指定時は従来どおり `requires a track or group` エラーを投げて `tests/route-effects.test.mjs` の既存契約を維持すること**）。
   - `customAux(bus)`（`migrate-v1.js`）を、`bus?.kind === 'aux'` かつ有効インサートに `AUX_WEB_EFFECTS` または `'clap-fx'` が 1 つ以上含まれる場合 `true` となるように更新する（`type: 'reverb', preset: 'fdn-room'` 単体のみのレガシー `reverb` Aux は従来どおり `false` のままとし、ゴールデンパリティを維持する。一方、`fdn-room` の後ろに `vca-compressor` や `stereo-imager` を直列接続したカスタム Aux バスは `customAux` として扱う）。
   - `route-project.js` の `auxRoutes` 構築で、`bus.inserts.slice(last + 1)` 内の有効な `AUX_WEB_EFFECTS` に加え、`type === 'reverb' && preset === FDN_ROOM` も `{ ...f, type: FDN_ROOM, params: normalizeEffectParams(FDN_ROOM, f.params) }` として `effects` チェーンに含め、`render-engine.js` の `syncAux` でインサート記載順どおりに直列接続＆外部 `sidechainSourceId` キー接続＆ `"fx:<id>:*"` オートメーションが機能するようにする。
4. **テストの追加**
   - `tests/route-effects.test.mjs`:
     - `stereo-delay` で `mixPct: 0` が完全バイパスとなり、`pingPongPct: 100, modDepthMs: 0` のインパルス応答で第 1 エコー（`timeMs`）が左チャンネルのみ、第 2 エコー（`2 * timeMs`）が右チャンネルのみに現れ、繰り返しごとに高域（`highCutHz`）が減衰すること。
   - `tests/clap-backend.test.mjs` & `tests/surge.test.mjs`:
     - `catalog_search_sounds({ patchId: 'synth-lead', paramQuery: 'filter cutoff', maxSynthParams: 10 })` が `'synth:'` プレフィックス付きのパラメータ配列と `default` 値を返し、ローカルパスや `pluginId` を一切漏らさないこと、および通常 `catalog_search_sounds({})` が従来どおりスリムな応答を保つこと。
   - `tests/headless-render.test.mjs`:
     - カスタム Aux バスに `stereo-delay` → `vca-compressor`（`sidechainSourceId`: リードトラック）を設定した際、リード発音中はディレイリターンがダッキングされ、リード停止直後にディレイテールが立ち上がること。

### 受け入れ条件
- [ ] `catalog_search_sounds` の `synth:*` パラメータ検索、`stereo-delay`、およびダッキング可能な多段カスタム Aux DSP チェーンがすべてパスする。

---

## Issue M14-4: 等電力／S 字オーディオフェード（`fadeShape`）＆ 1-Undo マルチテイク・コンピング（`track_comp`）

### 概要
タイムラインオーディオクリップに等電力／S 字フェード曲線 **`fadeShape`** を追加してクロスフェード中央の音量落ち込みを解消し、複数の Audio または MIDI テイクから最良のフレーズ区間を 1-Undo で繋ぎ合わせる **`track_comp`** を実装してください。

### やること
1. **オーディオクリップ `fadeShape` スキーマ＆レンダリング（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/commands.js`, `src/audio/timeline-audio.js`, `mcp/tools/schemas.mjs`）**
   - `$defs.clip.properties` にオプショナルな `fadeShape: { type: "string", enum: ["linear", "equal_power", "s_curve"] }` を両スキーマ完全一致で追加する（未指定時の既定動作は `'linear'` とし、既存プロジェクトの出音を 1 ビットも変えない）。
   - `writeAudioClip`（`commands.js`）および `audio_clip_write`（`schemas.mjs`）で `fadeShape` を受け付けて保存する。
   - `startTimelineAudio`（`src/audio/timeline-audio.js`）:
     - 正規化進行度 $u \in [0, 1]$ に対する曲線関数を定義する：
       - `'linear'`（既定）: $f(u) = u$
       - `'equal_power'`: $f(u) = \sin(\frac{\pi}{2} u)$
       - `'s_curve'`: $f(u) = u^2 (3 - 2u)$
     - クリップ内経過秒 $t \in [0, length]$ におけるエンベロープ振幅を `amp * Math.min(1, rise ? f(Math.min(1, t / rise)) : 1, fall ? f(Math.min(1, (length - t) / fall)) : 1)` とし、`'equal_power'` または `'s_curve'` の場合はフェードイン区間 `[0, rise]` とフェードアウト区間 `[length - fall, length]` をそれぞれ最大 32 分割のサンプル点（途中シーク `elapsed` 以降の点のみ）で `linearRampToValueAtTime` スケジューリングする。これにより 2 つの同振幅・無相関クリップが同じオーバーラップ長 `X` 秒・`fadeShape: 'equal_power'` で重なった際、クロスフェード中央でのパワー和 $\sin^2(\pi/4) + \cos^2(\pi/4) = 1.0$（`0 dB`、落ち込みなし）となることを保証する。
2. **純粋コア・マルチテイクコンピング `src/core/comping.js` ＆ MCP ツール `track_comp`（`src/core/comping.js`, `src/core/commands.js`, `mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - 純粋 JS モジュール `src/core/comping.js` に `compTrack(project, options)` を実装し、`ProjectSession.compTrack` として公開する：
     - 引数：
       - `targetTrackId?`: `string`（省略時はテイク種別に応じた新規 `'audio'` または `'instrument'` トラックを作成）
       - `name?`: `string`, `patchId?`: `string`（MIDI 新規コンプトラック用；省略時は最初の MIDI `sourceTrackId` の `instrument` を複製）
       - `segments`: 1〜128 件の配列。各要素は `{ startBar, beat = 1, endBar, endBeat?, sourceTrackId?, assetId?, asset?, audioOffsetSec?, gainDb?, pitchCents? }`
       - `crossfadeMs`: `0..500`（既定 `20`；MIDI コンピング時は無視）
       - `fadeShape`: `'equal_power' | 's_curve' | 'linear'`（既定 `'equal_power'`）
       - `mode`: `'replace_range' | 'merge'`（既定 `'replace_range'`）
       - `muteSources`: `boolean`（既定 `false`）
     - バリデーション：
       - 各セグメントの開始 Tick `segStart = tickAtBeat(measures, startBar, beat)` と終了 Tick `segEnd = endBeat !== undefined ? tickAtBeat(measures, endBar, endBeat) : measures[endBar].tick`（`endBeat` が拍上限 `beats + 1` 相当の場合は小節末尾も許容、または `startBar..endBar` + `beat` / `durationBeats` でも明確に解決；`segEnd > segStart` 必須）を計算し、全セグメントが時間昇順かつ非重複（`prev.segEnd <= curr.segStart`）であることを検証する。
       - 全セグメントが同一ドメイン（すべて MIDI ノートトラック参照、またはすべて Audio 参照：`audio` トラックの `sourceTrackId` もしくは `assetId`/`path`）であることを検証する（混在はエラー）。
     - **MIDI コンピング動作**:
       - `mode === 'replace_range'` 時は最初のセグメント開始から最後のセグメント終了までの既存ノート／重複 CC をクリアする（または各セグメント区間ごとに置換）。
       - 各セグメント `[segStart, segEnd)` について、`sourceTrackId` から該当区間に重なるノートを `[segStart, segEnd)` 内にクロップ（開始が `segStart` より前の持続音は `segStart` 切り詰めまたはセグメント内オンセット＋境界クロップで破綻なく抽出）し、区間内のコントローラポイント（`cc64` が境界で踏みっぱなしにならないようセグメント終端で適切に解放／次セグメント開始時点の有効値を復元）とともにターゲットトラックへ書き込む。
     - **Audio コンピング動作**:
       - 各セグメントについて：
         - `sourceTrackId` 指定時は、元 `audio` トラック上で `[segStart, segEnd)` をカバーするクリップを探し、そのクリップの `audioAssetId`・経過時間に応じた正確な `audioOffsetSec`（`reverse` / `warp` / `sourceBpm` / `stretchRatio` / `pitchCents` 速度換算込み、既存の `arrangement.js` と同じ時間積分式）・`gainDb`・`pan` 等を引き継ぐ（セグメント側に `gainDb` / `pitchCents` 上書きがあれば加算／優先）。該当区間に元オーディオクリップが存在しない場合はエラーとする。
         - `assetId`（または `SessionStore` が `path` から解決した `assetId` + `asset`）指定時は、`audioOffsetSec ?? 0`（省略時、もし曲頭からの通しテイクであれば `audioOffsetSec` 明示または `0` 起点；仕様として `audioOffsetSec` 未指定時は `0`、ただし `alignToTimeline: boolean` オプションまたは `audioOffsetSec` 指定に対応するとさらに扱いやすい — `alignToTimeline: true` のときは `secondsBetweenTicks(project, 0, segStart)` を自動オフセットにするオプションを設けると通し録音テイクのコンピングが極めて直感的になる！）を用いる。
       - **自動オーバーラップクロスフェード**:
         - `crossfadeSec = crossfadeMs / 1000`。セグメント $k$ と直後セグメント $k+1$ が隣接（`seg[k].segEnd === seg[k+1].segStart`）しており `crossfadeSec > 0` の場合、境界の両側を最大 `halfFadeSec = crossfadeSec / 2`（前クリップの残り素材長および次クリップの手前利用可能オフセット `>= 0`、かつ各セグメント長の `45%` 以内にクランプした共通実効半幅 `h`）だけ相互に延長（前クリップ終端を `+h` 秒相当 Tick 延長、次クリップ開始を `-h` 秒相当 Tick 前倒し＆`audioOffsetSec` を減算）し、その接合端に `fadeOutSec = 2 * h`・`fadeInSec = 2 * h`・`fadeShape` を設定する（独立した端にはクリック防止の `0.003s` 微小フェードを設定）。配置モードはオーバーラップ同士が打ち消し合わないよう、最初にコンプ全体区間 `[firstStart, lastEnd)` の既存クリップを `mode === 'replace_range'` 時に一度除去してから、生成したコンプクリップ群を `merge` 追加する。
     - `muteSources: true` のとき、参照されたすべての `sourceTrackId`（`targetTrackId` と同一のものを除く）の `channel.mute = true` を同一バッチ内で設定する。
   - MCP ツール **`track_comp`** を公開する：
     - `SessionStore.comp` でセグメント内の `path` を `inspectAudio` で事前検証・解決してから `session.compTrack` を **1 Undo** 実行し、解決済みファイルパスを `#assetPaths` に登録する。
     - `clapToolSchemas` にも `track_comp` を含め、CLAP モードでは `sourceTrackId` による MIDI トラックコンピング用のスキーマ（`path` / `assetId` / `crossfadeMs` / `fadeShape` なし）として公開する（これにより全ツール数は Web / Hybrid **30 件**、CLAP **24 件** となる）。
3. **テストの追加**
   - 新規 `tests/track-comp.test.mjs`（`test:unit` および `test` に追加）＆ `tests/headless-render.test.mjs`:
     - 3 本の異なるシンセ／ピアノ MIDI テイクトラックから 1 小節ずつ選ぶ `track_comp`（`muteSources: true`）が、各小節のノートと `cc64` ペダル境界を破綻なく 1 本のトラックへ統合して元 3 トラックをミュートし、Undo 1 回で完全に元に戻ること。
     - 位相の異なる 2 本の持続オーディオテイクを `crossfadeMs: 40, fadeShape: 'equal_power'` でコンピングしてレンダリングした際、接合境界前後の短時間 RMS が定常部から `±0.35 dB` 以内に保たれ（線形フェード時の `-3 dB` ディップが発生せず）、サンプル不連続クリックも発生しないこと。

### 受け入れ条件
- [ ] `fadeShape`（`linear` / `equal_power` / `s_curve`）および 1-Undo `track_comp`（MIDI & Audio、`alignToTimeline`、オーバーラップ等電力クロスフェード、`muteSources`）がすべてパスする。

---

## Issue M14-5: ブラウザ `.musepack.zip` 双方向エクスポート・Live DSP UI 統合 ＆ 44 小節ハイブリッド実曲「Aurora Continuum」

### 概要
ブラウザ UI から `.musepack.zip` を書き出せる **`writeMusepack`**（「Musepackをエクスポート」ボタン）を実装してブラウザ ⇔ MCP 間の完全双方向ポータブルバンドル往復を完成させ、あわせて `stereo-delay` Live DSP UI・M14 バッジ、および Milestone 14 の全機能を結集した **44 小節・変拍子ハイブリッド実曲「Aurora Continuum」** を構築・実機検証してください。

### やること
1. **ブラウザ `.musepack.zip` 双方向エクスポート ＆ UI 統合（`src/ui/project-v2.js`, `index.html`, `src/main.js`, `styles/main.css`）**
   - `writeMusepack(project, { packAssets = new Map(), fetchAsset } = {})` を `src/ui/project-v2.js` に実装する：
     - `validateProjectV2(structuredClone(project))` を起点とする。
     - `doc.assets` 内にブラウザ録音／サンプル読込由来の `data:audio/(?:wav|x-wav|flac);base64,...` が含まれる場合、Base64 を `Uint8Array` にデコードして `crypto.subtle.digest('SHA-256', bytes)` を計算し、`uri: 'muse-asset://' + hash + (isFlac ? '.flac' : '.wav')`, `sha256: hash` に自動昇格させて JSON 内の Base64 を完全に排除する。
     - 参照されるすべての `muse-asset://<sha256>.(wav|flac)` について、`packAssets.get(uri)`（`ArrayBuffer` / `Uint8Array`）または `fetchAsset?.(uri)`（ブラウザでは既定で `fetch('/__muse_sync/assets/' + name)`）からバイト列を取得し、SHA-256 一致および上限（最大 256 エントリ・合計 512 MiB 以内）を検証したうえで、`packZipEntries`（`src/core/zip.js`）により `project.muse.json` と `assets/<name>` 群を格納した `Uint8Array`（`.musepack.zip`）を返す。未解決の `muse-asset://` がある場合は明快なエラーを投げる。
   - `index.html` & `src/main.js`:
     - `index.html` の `#btnProjectExportV2` の隣に `<button id="btnProjectExportMusepack">Musepackをエクスポート</button>` を追加し、`src/main.js` で `exportBrowserProjectV2` → `writeMusepack` → `<projectName>.musepack.zip` ダウンロードおよび `#projectFileStatus` への完了／エラー表示を配線する。
     - Live DSP パネル（`ROUTE_EFFECT_LABELS` ＆スライダー生成対象リスト）に `['stereo-delay', 'ステレオディレイ']` を追加し、リアルタイム調整・再生・IR v2 / Musepack エクスポートに対応する。
     - トラック／バスバッジに `Ext Sidechain`（`sidechainSourceId` 付きインサート存在時）、`Custom Groove`（`groove.template === 'custom'` 時）、`Equal-Power Fade`（`fadeShape && fadeShape !== 'linear'` のクリップ存在時）を追加する。
2. **総合実曲ショーケース「Aurora Continuum」（`tools/native/aurora-continuum.mjs`, `package.json`, `docs/mcp-protocol.md`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:aurora": "node tools/native/aurora-continuum.mjs"` を追加する。
   - **44 小節・122→128 BPM テンポリフト・転調（`D dorian` → `F lydian` → `D minor`）・変拍子インタールード（`4/4` → 29–36 小節 `5/4` Aurora Drift → 37–44 小節 `4/4` Continuum Finale）・14 トラック以上** のフラッグシップ実曲「Aurora Continuum」を MCP ツール群のみで構築する：
     - **`catalog_search_sounds` による自律パラメータ探索**: ハードコードではなく `catalog_search_sounds({ patchId: 'synth-lead', paramQuery: ... })`（または `'synth-pad'`）を呼び出して Surge XT の実在 `"synth:*"` パラメータ（フィルタカットオフやボリューム等）を動的取得し、CLAP Host `v9` の `"synth:*"` オートメーションとポリフォニック `glideCents` / `pan` / `brightness` を駆動する。
     - **`track_bounce` → `audio_to_midi` 採譜＆カスタムグルーヴ共有**: 単音シンセ／ベースモチーフまたはパーカッションを `track_bounce` し、`audio_to_midi` でピッチ（`includeDetune: true`）を別楽器レイヤー（例：`wasm-fm-keys` や `sfz-strings-ensemble`）へ採譜ユニゾン／オクターブ重ねするとともに、抽出したカスタム 16 分グルーヴ（`template: 'custom'`, `steps`）をリズム／アルペジオトラックへ適用する。
     - **`track_comp` マルチテイク・コンピング**: 異なる表情を持つ 3 本のソロフレーズテイク（バウンス済み Audio テイク群、および／または MIDI テイク群。少なくとも 1 組は **Audio テイクの `crossfadeMs: 25, fadeShape: 'equal_power', muteSources: true` コンピング** を含むこと）を `track_comp` で 1 本のベスト・コンプトラックへシームレス接合する。
     - **ダッキング空間 Aux ＆ 外部キースペクトルアンマスキング**: カスタム Aux バスに **`stereo-delay` → `saturator` → `vca-compressor`（`sidechainSourceId`: 主役リード／コンプトラック）** を組んで「リード発音中は邪魔せずフレーズの隙間で広がるダッキング・テープディレイ」を構築し、さらに `Surge XT Effects.clap` Aux リバーブ、`stereo-imager`、`bus-limiter` と組み合わせる。
     - `harmony_analyze` で `avoid_b9` 衝突 `0` 件を確認後、`audio_auto_mix`（外部キー `sidechainSourceId` 付き `auto-unmask` `dynamic-eq` ＋ `auto-mono-bass` が自動構成される）→ `audio_auto_master`（`-13.0 LUFS` / `-1.0 dBTP`）→ `audio_analyze_mix({ includeSections: true, includeStems: true, includeBarMetrics: true })`。
     - 成果物一式：`.muse.json`（`.assets/` 付き）、**`.musepack.zip`**、`.wav`（24-bit/48kHz）、`-16bit-dithered.wav`、`.flac`、`.mid`、`-stems.zip`、`-bus-stems.zip`（`stemMode: "buses", includeReturns: true`）、`-analysis.json`。
   - `tests/hybrid.test.mjs` & `tests/musepack-bounce.test.mjs`（または `tests/headless-render.test.mjs`）に実機統合テストを追加し、以下を検証する：
     - ブラウザ `writeMusepack` で書き出した `.musepack.zip` を `readMusepack` および新規 MCP `SessionStore.manage({ action: 'load' })` の双方で読み込め、SHA-256 と再生音響が一致すること。
     - `Aurora Continuum` の `.muse.json` / `.musepack.zip` ポータビリティ（ローカルパス・Base64・`.clap` パス・`pluginId` 一切なし）、`totalBars === 44`、`5/4` 変拍子区間、外部キー `sidechainSourceId` 付き `dynamic-eq`（`auto-unmask`）および Aux `stereo-delay` + `vca-compressor`、`groove.template === 'custom'`、`fadeShape: 'equal_power'` コンプクリップ、CLAP v9 `"synth:*"` オートメーションの存在確認。
     - `report.bars.length === 44`、`master.findings` に `phase-cancellation` およびクリッピングが `0` 件、`harmony_analyze` の `avoid_b9` が `0` 件、Section Lift `> 2.5 LU`、全体 `-13.0 ± 0.4 LUFS`、True Peak `<= -0.95 dBTP`。
     - 新しい空の `SessionStore` で `Aurora-Continuum.musepack.zip` を `load` して再解析した際、LUFS 差 `< 0.05 LU` で完全再現されること。
3. **ドキュメント更新（`docs/mcp-protocol.md`, `README.md`）**
   - MCP 全 30 ツール（CLAP 24 ツール）一覧、外部キー `dynamic-eq` / `vca-compressor`、`audio_to_midi` ＆カスタムグルーヴ、`catalog_search_sounds` の `synth:*` 検索、`stereo-delay` ＆カスタム Aux チェーン、`fadeShape` ＆ `track_comp`、ブラウザ `.musepack.zip` エクスポート、および `npm run demo:aurora` の説明を簡潔に追記する。

### 受け入れ条件
- [ ] `node --check src/main.js`、`npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid` がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティが 100% 維持される。
