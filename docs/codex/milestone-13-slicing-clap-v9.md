# Milestone 13 — ゼロクロス・トランジェント／ビートスライス（`audio_slice`）・楽曲構造編集＆主旋律／対旋律生成・CLAP Host v9 ポリフォニックノート表現＆任意シンセパラメータ・2帯域ステレオイメージャ＆バスリミッタ（M13-1 〜 M13-5）

## 目標

Milestone 12 で完成した `CC64` ペダル／奏法・純粋コア和声＆伴奏生成・EQ/Web-FX オートメーション・共有 Aux `clap-fx`・`.musepack.zip` ＆ `track_bounce` リサンプリング基盤（全 190 テスト）をさらに発展させ、プロフェッショナル音楽制作と AI 自律アレンジメントにおける 5 大領域を完成させる：

1. **ゼロクロス・トランジェント＆グリッドスライス（`M13-1`）**: 外部 WAV/FLAC または `track_bounce` で生成したセッションアセットからアタック位置（デュアル包絡＋プリエンファシスオンセット＋ステレオゼロクロス）または拍グリッドを検出し、**単一アセット共有（`samplerZone.endSec` / SFZ `end`）のまま 1-Undo で `user-sampler` チョップ楽器＋`960 PPQN` トリガー MIDI 化** または **タイムライン Audio スライス展開** を行う **`audio_slice`**（非破壊 `dryRun: true` 対応）を実装。
2. **非破壊アレンジ構造編集・共通グルーヴテンプレート・主旋律／対旋律生成（`M13-2`）**: 全トラックの MIDI / Audio クリップ・オートメーション・テンポ／拍子・コード・転調・セクションを 1-Undo で一括挿入・削除・区間複製する **`arrangement_edit`**、Route A と CLAP で同一オフセットを生む楽曲／トラック別 **`groove`**（`swing-54`, `swing-62`, `shuffle`）＆トラック別 `swing`、および `clip_generate` の **`melody`（主旋律）・`countermelody`（既存メロディの間隙を補完する対旋律）** 生成を追加。
3. **C++ CLAP Host v9 — ポリフォニック・ノート表現（MPE-lite）＆任意名前付きシンセパラメータ開放（`M13-3`）**: 和音中の特定の 1 音だけを連続ピッチグライド（`glideCents`）・個別パン（`pan`）・明るさ（`brightness`）・プレッシャー（`pressure`）制御できるポリフォニック `CLAP_EVENT_NOTE_EXPRESSION`（Route A 音源も共通対応）と、`macro1..8` に縛られず Surge XT 等の任意の書き込み可能シンセ内部パラメータ（`"synth:<ParamName>"`）を設定・連続オートメーションできる **CLAP Host `version == 9`** を実装。
4. **2 帯域 `stereo-imager` ＆ `bus-limiter` Worklet・小節別コンター＆逆相診断・`autoMonoBass`（`M13-4`）**: 低域モノラル化＋高域ワイド化を 1 基で行う `stereo-imager` とグループバス用ルックアヘッドピーク制御 `bus-limiter` を追加し、`audio_analyze_mix` に追加レンダー 0 回の小節別エネルギーコンター（`includeBarMetrics`）と逆相警告（`phase-cancellation`）、`audio_auto_mix` に低域サイド成分の自動モノラル引き締め（`autoMonoBass`）を統合。
5. **ブラウザ UI 統合 ＆ 40 小節変拍子ハイブリッド実曲「Celestial Clockwork」（`M13-5`）**: ライブ DSP UI への `stereo-imager` / `bus-limiter` 統合、M13 バッジ＆ラウンドトリップ保護、および `4/4` ⇔ `7/8` 変拍子・リサンプリングブレイクビーツチョップ・主旋律＋対旋律・CLAP v9 ポリフォニックグライドを結集した 40 小節ショーケースの構築。

`main`（M12 統合済み `6f2cfdc` 以降）を起点に、**M13-1 → M13-2 → M13-3 → M13-4 → M13-5** の順で 1 件ずつ段階コミット（または PR）を作成する。既存の全 190 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs` で `assert.deepEqual` 検査されている。スキーマ変更時は必ず両ファイルを同一キー・同一制約で同時更新し、`src/core/schema-v2.js` の `validateSchema` がサポートするキーワードのみを使用すること。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio / Node 非依存、`src/audio/*` は DOM / Node 非依存を厳守する。
- **エンジン非依存・ポータブル IR v2**: ローカルファイルパス、Base64 波形、`.clap` パス、生 SHA-256（`muse-asset://<sha256>.<ext>` 論理 URI を除く）、`bindings.native` は `MuseProject IR v2` に一切保存しない。
- **客観診断と編集の分離**: `audio_analyze_mix`、`harmony_analyze`、および `audio_slice({ dryRun: true })` は完全に非破壊の読み取り専用動作とし、プロジェクト状態や Undo 履歴を一切変更しない。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M13-1 — ゼロクロス・トランジェント／ビートスライス（`audio_slice`）** | `samplerZone.endSec` ＆ SFZ `end` フレーム終端、`src/audio/analysis/transients.js`、1-Undo スライス展開ツール `audio_slice`（`sampler` / `timeline` / `dryRun`）。 | 単一 `assetId` 共有のまま各サンプラーゾーンが `endSec` でクリックなく停止し、トランジェント／グリッドスライスと MIDI 再配置が 1-Undo で動作する。 |
| **M13-2 — `arrangement_edit`・共通 `groove`・`melody` / `countermelody`** | `src/core/groove.js`（Route A & CLAP 共通）、構造編集 `arrangement_edit`（`insert_bars` / `delete_bars` / `duplicate_range`）、`clip_generate` の `melody` / `countermelody`。 | 小節挿入・削除・複製で全クリップ／オートメーション／テンポ／拍子／和声／セクションが 1 Tick の誤差もなく同期移動し、生成主旋律・対旋律の `avoid_b9` が 0 件となる。 |
| **M13-3 — CLAP Host v9（ポリフォニック Note Expression ＆ 任意 `synth:*` パラメータ）** | `noteEvent` の `pan` / `glideCents` / `brightness` / `pressure`（Route A & CLAP v9 対応）、C++ ホスト `version == 9` の楽器名前付きパラメータ＆ノート表現ランプ。 | 和音中の 1 音のみのピッチグライド＆パンと `"synth:<ParamName>"` オートメーションが `reference-sine.clap` および `Surge XT.clap` 実機で動作する。 |
| **M13-4 — `stereo-imager` & `bus-limiter`・小節別コンター＆逆相診断・`autoMonoBass`** | 2 帯域 M/S `stereo-imager`、ルックアヘッド `bus-limiter`、`audio_analyze_mix` の `includeBarMetrics` ＆ `phase-cancellation`、`audio_auto_mix` の `autoMonoBass`。 | 低域モノラル化＋高域ワイド化・バスピーク抑制・逆相区間の小節/拍検出・追加レンダー 0 回の小節別指標がすべて検証される。 |
| **M13-5 — ブラウザ UI 統合 ＆ 40 小節変拍子実曲「Celestial Clockwork」** | ライブ DSP UI への `stereo-imager` / `bus-limiter` 追加、M13 バッジ、40 小節・変拍子（`4/4`→`7/8`→`4/4`）実曲 `celestial-clockwork.mjs`。 | 全テストスイートがパスし、バウンス→`audio_slice`・主旋律＋対旋律・`arrangement_edit`・CLAP v9 表現・`.musepack.zip` 再読込検証を含む「Celestial Clockwork」が完走する。 |

---

## Issue M13-1: ゼロクロス・トランジェント／グリッドスライス（`src/audio/analysis/transients.js`・`samplerZone.endSec`・`audio_slice`）

### 概要
オーディオファイルや `track_bounce` 生成アセットを複数ファイルに分割複製することなく、トランジェント（または拍グリッド）＋ステレオゼロクロス位置で検出し、単一アセット参照のまま **`user-sampler` チョップ楽器＋`960 PPQN` MIDI パターン** または **タイムライン Audio スライス群** として 1-Undo で展開できる **`audio_slice`** を実装してください。

### やること
1. **`samplerZone.endSec` スキーマ＆ SFZ `end` フレーム境界対応（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/schema-v2.js`, `src/audio/instruments/sfz.js`, `src/audio/instruments/route-a-patches.js`）**
   - `$defs.samplerZone.properties` にオプショナルな `endSec: { type: "number", exclusiveMinimum: 0 }` を両スキーマ完全一致で追加する（`sampler_configure` の入力スキーマにも自動反映される）。
   - `validateProjectV2` で `zone.endSec !== undefined && (zone.offsetSec ?? 0) >= zone.endSec` の場合にバリデーションエラーを投げる。
   - `sfz.js`:
     - `INTEGER_OPCODES` に `end: [0, Number.MAX_SAFE_INTEGER]` を追加し、`createSfzPatch` で `region.end !== undefined && (region.end >= region.buffer.length || (region.offset ?? 0) > region.end)` をエラーとする。
     - `tailSeconds` 計算時、非ループリージョンに `region.end !== undefined` がある場合はバッファ全長ではなく `(region.end + 1 - (region.offset ?? 0)) / region.buffer.sampleRate` を基準秒数として使い、長尺素材の一部スライスだけを鳴らす際にレンダー余韻が不要に伸びないようにする。
     - `playRegion` で `!loop && region.end !== undefined` のとき、有効スライス長 `sliceSec = (((region.end + 1) / source.buffer.sampleRate) - offset) / source.playbackRate.value` から `naturalEnd = time + Math.max(0, sliceSec)` を定め、`oneShot` 時を含め `naturalEnd` 直前にクリック防止の微小フェードアウト（`Math.min(0.003, sliceSec * 0.2)` 秒）をかけて `source.stop(naturalEnd)` で正確に停止させる。
   - `route-a-patches.js`: `user-sampler` ゾーン変換で `zone.endSec !== undefined` のとき `end: Math.min(buffer.length - 1, Math.max(0, Math.round(zone.endSec * buffer.sampleRate) - 1))` をリージョンへ渡す（サンプルレート保持判定 `preserveFrames` にも `region.end !== undefined` を含める）。
2. **純粋 DSP トランジェント＆ゼロクロス検出エンジン（`src/audio/analysis/transients.js`）**
   - DOM / Node 非依存で `detectAudioSlices(channels, sampleRate, options = {})` を実装する：
     - オプション：`mode = 'transients' | 'grid'`, `sensitivity = 0.5`（`0..1`）, `minSliceMs = 90`（`20..2000`）, `maxSlices = 32`（`1..64`）, `bpm = 120`, `sliceBeats = 0.5`。
     - `mode === 'transients'`:
       - 全チャンネル平均パワーまたは絶対値に対しプリエンファシス（高域アタック強調 `y[n] = x[n] - 0.85 * x[n - 1]`）をかけ、高速包絡（時定数 `~2 ms`）と低速包絡（時定数 `~35 ms`）の正の差分比（オンセットフラックス）をホップ単位（例：`2〜4 ms`）で算出する。
       - ノイズフロア（`-55 dBFS` 以下は無視）と `sensitivity` に応じた適応閾値および最小間隔 `minSliceMs` で局所ピークを抽出し（先頭付近に有意信号があれば `frame 0` または最初の立ち上がりを第 1 スライスとし、最大 `maxSlices` 件まで保持）、各スライス境界を前後 `±5 ms` 以内でステレオ振幅和 `|L| + |R|` が最小（または同符号ゼロクロス）となるフレームへスナップする。
     - `mode === 'grid'`:
       - `stepFrames = Math.max(1, Math.round((60 / bpm) * sliceBeats * sampleRate))` ごとに分割境界を置き（最大 `maxSlices` 件）、同様に近傍 `±3 ms` 以内の最小振幅／ゼロクロス点へスナップする。
     - 各スライス（終端は次のスライス開始フレーム、最終スライスは素材終端フレーム）について `{ index, startFrame, endFrame, startSec, endSec, peakDbfs, rmsDbfs }` を返す。無音またはスライス 0 件の場合は空配列を返す。
3. **MCP ツール `audio_slice`（`mcp/reference-compare.mjs`, `mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - `reference-compare.mjs` の WAV / 24-bit `libflac.js` / Headless Chromium PCM デコーダを `decodeAudioFilePcm(filePath)` としてエクスポートし、`SessionStore` からローカル `path` または既存セッション `assetId`（`project.assets[assetId]` の `muse-asset://` または `assets/` 相対パス）のどちらからでも PCM を高速デコードできるようにする。
   - Web / Hybrid 用 MCP ツール **`audio_slice`** を追加する（`clapToolSchemas` では除外、`tests/mcp-closed-loop.test.mjs` のツール一覧を更新）：
     - 入力スキーマ（`anyOf: [{ required: ['path'] }, { required: ['assetId'] }]`）：
       - `path?`: `string`, `assetId?`: `string`, `trackId?`: `string`
       - `target`: `'sampler' | 'timeline'`（既定 `'sampler'`）
       - `mode`: `'transients' | 'grid'`（既定 `'transients'`）
       - `sensitivity`: `0..1`（既定 `0.5`）, `minSliceMs`: `20..2000`（既定 `90`）, `maxSlices`: `1..64`（既定 `32`）
       - `sliceBeats`: `positive`（既定 `0.5`）, `sourceBpm?`: `20..400`
       - `startBar`: `bar`（既定 `1`）, `rootStartPitch`: `integer 0..115`（既定 `36`）
       - `oneShot`: `boolean`（既定 `true`）, `writeMidiPattern`: `boolean`（既定 `true`）, `insertMode`: `'replace_range' | 'merge'`（既定 `'replace_range'`）, `dryRun`: `boolean`（既定 `false`）
     - 動作：
       - `dryRun: true` のときはセッションを一切変更せず `{ sampleRate, durationSec, sliceCount, slices }` のみを返す。
       - スライスが 0 件の場合は無変更でエラーを投げる。
       - `target === 'sampler'`: **単一 Undo トランザクション（`applyBatch`）** で（`trackId` 未指定なら新規 `instrument` トラックを作成し）、単一 `assetId` を参照する `zones`（`i` 番目：`rootPitch = lowPitch = highPitch = rootStartPitch + i`、`127` 超過分は切り詰め、`offsetSec: s.startSec`, `endSec: s.endSec`, `oneShot`）を `configureSampler` で設定し、さらに `writeMidiPattern !== false` のときは `refBpm = sourceBpm ?? tempoAtTick(project, startTick)` を基準に各スライスの開始・持続秒数を `960 PPQN` Tick に換算したノート列を `startBar` から書き込む（必要に応じ曲末を超えない範囲に収める）。
       - `target === 'timeline'`: **単一 Undo トランザクション** で（`trackId` 未指定なら新規 `audio` トラックを作成し）、`refBpm` 基準の各スライス開始位置へ `writeAudioClip`（`audioOffsetSec: s.startSec`, スライス長に対応する `durationTicks`, `fadeInSec: 0.002`, `fadeOutSec: 0.004`）を一括配置する。
4. **テストの追加**
   - 新規 `tests/audio-slice.test.mjs`（`test:unit` または `test` に追加）および `tests/sfz-patches.test.mjs`:
     - `0.0s, 0.25s, 0.5s, 0.75s` に異なる周波数バースト（例：110 Hz, 440 Hz, 1760 Hz, 3520 Hz）を持つ 1 秒 WAV に対し、`audio_slice({ mode: 'transients', dryRun: true })` が 4 スライスを正確に検出しプロジェクトが無変更であること。
     - `target: 'sampler'` で `project.assets` が 1 エントリのみのまま、ノート `36` だけを鳴らした際に第 1 スライス（110 Hz、0.25 秒）だけが再生されて第 2 スライス以降の 440/1760/3520 Hz が一切漏れないこと、および Undo 1 回で完全に元に戻ること。
     - `track_bounce` で生成した `assetId` をそのまま `audio_slice({ assetId, target: 'timeline', mode: 'grid', sliceBeats: 0.5 })` でスライス展開できること。

### 受け入れ条件
- [ ] `demo-baseline.json` および既存の全 190 テストが 100% 維持される。
- [ ] `samplerZone.endSec`・ゼロクロストランジェント検出・`audio_slice`（`sampler` / `timeline` / `dryRun`）がすべてパスする。

---

## Issue M13-2: 非破壊アレンジ構造編集（`arrangement_edit`）・共通グルーヴ（`groove`）・主旋律／対旋律生成（`melody` / `countermelody`）

### 概要
楽曲全体の小節挿入・削除・区間複製を 1-Undo で一括実行する **`arrangement_edit`**、Route A と CLAP の双方で同一のマイクロタイミングを生む **`groove`** テンプレート、および `clip_generate` の **`melody`（主旋律）・`countermelody`（対旋律）** 生成を実装してください。

### やること
1. **共通グルーヴテンプレートエンジン＆スキーマ（`src/core/groove.js`, `docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/migrate-v1.js`, `src/audio/render-engine.js`, `mcp/backends/clap-render.mjs`）**
   - スキーマに `$defs.grooveSpec` を両ファイル完全一致で追加する：
     ```json
     "grooveSpec": {
       "type": "object",
       "required": ["enabled", "template", "amountPct"],
       "additionalProperties": false,
       "properties": {
         "enabled": { "type": "boolean" },
         "template": { "type": "string", "enum": ["swing-54", "swing-62", "shuffle"] },
         "amountPct": { "type": "number", "minimum": 0, "maximum": 100 }
       }
     }
     ```
   - `transport.properties` にオプショナルな `groove: { $ref: "#/$defs/grooveSpec" }` を追加し、`tracks.items.properties` にオプショナルな `swing: { type: "number", minimum: 0, maximum: 0.5 }` と `groove: { $ref: "#/$defs/grooveSpec" }` を追加する。`arrangement_set_structure`（`swing`, `groove`）と `track_configure`（`swing`, `groove`）でも設定可能にする。
   - `src/core/groove.js`（純粋 JS）：
     - `applyGrooveOffsetTicks(tick, { swing = 0, groove, ppqn = 960 })` を実装する。16 分音符グリッド（`stepTicks = ppqn / 4 = 240`）上の位置に対し、既存 `swing`（裏 16 分音符 `+swing * stepTicks`）と `groove`（`enabled && amountPct > 0` 時：`swing-54` `[0, 0.08 * stepTicks]`, `swing-62` `[0, 0.24 * stepTicks]`, `shuffle` `[0, 1/3 * stepTicks, 0, 0.25 * stepTicks]` に `amountPct / 100` を乗じたオフセット；意図的な 3 連符等の非グリッド音符はそのまま維持）を算出する。
     - トラック個別の `track.swing` / `track.groove` があればそれを優先し、未指定時は `transport.swing` / `transport.groove` を継承する。`groove` 未設定時の既存プロジェクトでは従来の `swing` 計算と 1 Tick の差も生じないこと。
     - `clap-render.mjs`（v4 / v5 / v9）と `migrate-v1.js` ⇔ `render-engine.js` の双方でこのグルーヴ設定を反映させる。
2. **アトミック楽曲構造編集 `arrangement_edit`（`src/core/commands.js`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `ProjectSession` に `editArrangement` を追加し、`editingTools` に **`arrangement_edit`** として登録する（`project_batch_edit` および `clapToolSchemas` を含む全バックエンドで利用可能）：
     - 引数：`{ action: "insert_bars" | "delete_bars" | "duplicate_range", startBar, endBar?, barCount?, targetBar?, repeatCount = 1 }`。
     - `insert_bars`（`startBar`, `barCount: 1..128`）：`startBar` の先頭 Tick `insertTick` に、`startBar` 時点の有効拍子 `barTicks` × `barCount` 分の空白区間を挿入する。`insertTick` 以降の全トラッククリップ（MIDI / Audio）、トラック／バス／マスターのオートメーションポイント、`tempoMap`、`timeSignatures`（`bar >= startBar` を `+barCount`）、`modulations`、`chords`、`sections`（`startBar` をまたぐセクションは延長、以降はシフト）を一括更新し、`transport.totalBars += barCount`（上限 `4096`）とする。
     - `delete_bars`（`startBar`, `endBar`）：削除区間 `[delStartTick, delEndTick)` を除去する。区間内に完全に含まれるクリップ・ノート・ポイント・コード・セクションは削除し、区間境界をまたぐクリップ／ノート／コード／セクションは適切にトリム／分割または短縮したうえで、`delEndTick` 以降の全要素を `-(delEndTick - delStartTick)`（小節番号は `-(endBar - startBar + 1)`）前詰めする（残り `totalBars >= 1` を保証）。
     - `duplicate_range`（`startBar`, `endBar`, `targetBar = endBar + 1`, `repeatCount = 1..32`）：`[startBar, endBar]` の全トラッククリップ（範囲重なりノート・CC・Audio クリップを区間内に切り出し）・オートメーション・コード・テンポ／拍子変化・セクションを抽出し、`targetBar` の位置へ `spanBars * repeatCount` 小節分を挿入（後続小節を後ろへシフト）して展開する。
3. **`clip_generate` の `melody`（主旋律）＆ `countermelody`（対旋律）生成（`src/core/harmony.js`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `clip_generate` の `pattern` enum に `'melody'` と `'countermelody'` を追加し、オプション `seed: integer`（既定 `1`）、`density: 0.1..1`（既定 `0.65`）、`contour: 'arch' | 'ascending' | 'descending' | 'wave'`（既定 `'arch'`）、`referenceTrackId: string` を追加する：
     - `pattern === 'melody'`:
       - シード付き決定論 PRNG と `contour`（フレーズ内の目標ピッチ曲線）を用い、強拍には現在のコード構成音（3rd / 5th / 7th / 9th 等）、弱拍には有効スケールの経過音（隣接度数ステップ中心、跳躍後は逆行解決）を配置し、2〜4 小節ごとに音楽的な休符（ブレス）とリズムモチーフ反復を持たせる。すべてのノートについて `avoid_b9` 衝突を起こさないピッチのみを選択する。
     - `pattern === 'countermelody'`:
       - `referenceTrackId`（指定必須；存在しない場合は明快なエラー）の `[startBar, endBar]` 内の既存ノート列を読み取り、主旋律が休符または長音保持（`>= 1.5` 拍）している拍で能動的に動き（コール＆レスポンス）、主旋律と同時発音するタイミングでは主旋律から 3 度・6 度・10 度（または完全 5 度）の協和スケール／コード構成音を選び、短 2 度／短 9 度衝突を完全に回避する対旋律を生成する。
4. **テストの追加**
   - `tests/commands-v2.test.mjs` & `tests/harmony-compose.test.mjs`:
     - `arrangement_edit` の `insert_bars` → `duplicate_range` → `delete_bars` で MIDI ノート・Audio クリップ・オートメーション・変拍子・転調・コード・セクションが正確にシフト＆トリムされ、各操作が 1-Undo で完全復元されること。
     - `melody` と `countermelody` が同一 `seed` で完全再現・異 `seed` で変化し、`harmony_analyze` で `avoid_b9` が `0` 件かつ `inScaleRatio === 1`（ダイアトニック進行時）であり、`countermelody` の発音オンセットの過半数が主旋律の非オンセット隙間または協和音程に位置すること。
     - `groove`（`swing-54`, `shuffle`）が Route A と CLAP のタイムラインで一致すること。

### 受け入れ条件
- [ ] `arrangement_edit`・`groove`・`melody` / `countermelody` が純粋 JS コアで高速動作し、全バックエンドで利用できる。

---

## Issue M13-3: C++ CLAP Host v9（ポリフォニック・ノート表現 ＆ 任意名前付きシンセパラメータ）

### 概要
`MuseProject IR v2` の `noteEvent` にポリフォニック表現（`pan`, `glideCents`, `brightness`, `pressure`）を導入して Route A と **C++ CLAP Host `version == 9`** の双方で実働させ、さらに CLAP 楽器プラグインの任意の書き込み可能パラメータ（`"synth:<ParamName>"`）を直接設定・連続オートメーションできるようにしてください。

### やること
1. **`noteEvent` ポリフォニック表現スキーマ＆ Route A 実装（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/migrate-v1.js`, `src/audio/instruments/sfz.js`, `src/audio/instruments/wasm-fm.js`, `src/audio/render-engine.js`）**
   - `$defs.noteEvent.properties` に以下のオプショナルフィールドを両スキーマ完全一致で追加する：
     - `pan`: `{ type: "number", minimum: -1, maximum: 1 }`
     - `glideCents`: `{ type: "number", minimum: -2400, maximum: 2400 }`
     - `brightness`: `{ type: "number", minimum: 0, maximum: 1 }`
     - `pressure`: `{ type: "number", minimum: 0, maximum: 1 }`
   - `migrate-v1.js`: 未指定時は既存出力を変えず、指定時のみ V1 トラック（`notePans`, `noteGlides`, `noteBrightness`, `notePressures` 等）へ双方向ラウンドトリップ保持する。
   - Route A 音源での反映（すべて未指定時は既存波形と 1 ビットも変えないこと）：
     - `sfz.js`: ボイス単位で `pan` を既存 `piecePan` / `region.pan` に加算クランプ（`-1..1`）し、`glideCents` 指定時は `source.detune`（または `playbackRate`）を発音開始 `time` からノート終了 `time + duration` にかけて連続ランプさせ、`brightness` 指定時はボイスローパスフィルタ（`brightness < 1`〜強調）またはゲインシェイプ、`pressure` 指定時はサステインレベル補正に反映する。
     - `wasm-fm.js` & `fm-worklet.js`: ボイスごとに `pan`（ステレオ出力または後段パンナー）、`glideCents`（開始〜終了フレームにわたる `increment` 補間）、`brightness`（変調指数 `modulationIndex * (0.4 + 1.2 * brightness)` スケーリング）、`pressure`（エンベロープレベル補正）を反映する。
     - `render-engine.js` 内蔵シンセ：ノートごとの `pan`、`glideCents`（`voice.detune.linearRampToValueAtTime`）、`brightness`（ボイスフィルタカットオフ倍率 `2 ** ((brightness - 0.5) * 2)`）、`pressure`（サステインレベル／ビブラート深さ強調）を反映する。
2. **C++ CLAP Host `version == 9` ＆ `reference-sine.clap` 拡張（`tools/native/host.cpp`, `tools/native/render.cpp`, `tools/native/reference-sine.cpp`）**
   - `host.cpp`:
     - `version == 9` を `v5` 互換の拡張楽器プロトコルとして受理する（`v1`〜`v8` は完全不変）。
     - `v9` の `parseTrack` では：
       1. イベント配列内でアクティブな `(noteId, key)` に対する `"type": "expr"` を受理し、`expression` に応じて `clap_event_note_expression_t` を生成する：
          - `"tuning"` → `CLAP_NOTE_EXPRESSION_TUNING`（値範囲 `-24..24` 半音）
          - `"pan"` → `CLAP_NOTE_EXPRESSION_PAN`（値範囲 `0..1`、`0` 左・`0.5` 中央・`1` 右）
          - `"brightness"` → `CLAP_NOTE_EXPRESSION_BRIGHTNESS`（値範囲 `0..1`）
          - `"pressure"` → `CLAP_NOTE_EXPRESSION_PRESSURE`（値範囲 `0..1`）
          - 同一フレーム内では `NOTE_OFF` → `PARAM_VALUE` / `MIDI` → `NOTE_ON` → `NOTE_EXPRESSION` の順序を許可する。
       2. トラックオブジェクト上のオプショナルな `"params"`（`{ [name]: 0..1 }`）と昇順 `"paramEvents"`（`[{ frame, name, value }]`）を `plan.paramSettings` に読み込む。
   - `render.cpp`:
     - `bindFxParams`: 生成した `initEvents` を `events` にマージする際、楽器トラックでは既にノートイベントが存在するため、単純な `events.begin()` 挿入ではなく、フレーム時刻 `header().time` と同フレーム内イベント優先度（`NOTE_OFF: 0`, `PARAM_VALUE / MIDI: 1`, `NOTE_ON: 2`, `NOTE_EXPRESSION: 3`）で `std::stable_sort` する。
     - `inspectPlugin`: `(compatible || effectCompatible) && params` のときに書き込み可能パラメータ配列 `params`（`name`, `module`, `default`, `stepped`）を出力する。
   - `reference-sine.cpp`:
     - `Voice` の位相を `double phase = 0` のサンプル積算（`const auto currentPhase = v.phase; v.phase += v.step;`）とし、`pan = 0.5`, `brightness = 0.0`, `pressure = 0.0` を保持する（初期状態では既存の `cos(step * age)`・モノ中央出力と完全一致）。
     - `CLAP_EVENT_NOTE_EXPRESSION` で `TUNING`、`PAN`（ボイス別に `panGains(2 * v.pan - 1)` で L/R 加算）、`BRIGHTNESS`（第 4 倍音 `0.35 * v.brightness * std::cos(4 * currentPhase)` 加算）、`PRESSURE`（振幅 `1 + 0.5 * v.pressure` 倍）を反映する。
     - 第 3 パラメータ `"HarmonicTilt"`（`id = 2`, `module = "Tone"`, `0..1`, 既定 `0`：第 2 倍音 `0.4 * tilt * std::cos(2 * currentPhase)` 加算）を公開する。
   - `cmake --build tools/native/build --config Release` を実行して `muse-clap-host.exe` と `reference-sine.clap` を更新する。
3. **Node / Hybrid バックエンド v9 連携（`tools/native/register-clap.mjs`, `tools/native/register-surge.mjs`, `mcp/backends/clap-catalog.mjs`, `clap-render.mjs`, `clap.mjs`, `hybrid.mjs`, `stem-cache.mjs`）**
   - 楽器登録マップで検査済みの書き込み可能シンセパラメータ名（一意な `name` および `module + "/" + name`）を保持・照合できるようにする（`catalog_search_sounds` の出力が肥大化しすぎないよう、カタログ一覧には従来どおり `macro1..macro8` を基本返却しつつ、任意クエリや内部検証マップでは全書き込み可能パラメータを解決可能にする）。
   - トラックの `instrument.params` または `track.automation` に `"synth:<ParamName>"`（値 `0..1`）が含まれる場合、またはノートに `pan` / `glideCents` / `brightness` / `pressure` が含まれる場合、`clap-render.mjs` はプロトコル `version: 9` のプランを生成する（いずれも未使用の曲は従来どおり `v1`〜`v5` を維持）。
   - `glideCents` はノート発音フレームからノート終了フレームまで 960 フレーム（20 ms @ 48 kHz）刻み＋終端直前フレームで `(detuneCents + progress * glideCents) / 100` の `tuning` ノート表現イベントを出力し、`pan` は `(pan + 1) * 0.5` に変換して Note-On 直後に送信する。
   - `ClapStemCache` のドライステムハッシュキーに v9 ノート表現と `"synth:*"` パラメータ／オートメーションが漏れなく含まれるようにする。
4. **テストの追加**
   - `tests/native-clap.test.mjs`:
     - `reference-sine.clap`（v9）で C4（固定・左パン `pan: -1`）と G4（`glideCents: 1200` で G5 へ連続グライド・右パン `pan: 1`）を同時発音させた際、左チャンネルは終始 `~261.63 Hz` のままで右チャンネルのみ周波数が 2 倍へ滑らかに上昇すること、および `"synth:Tone/HarmonicTilt"`（または `"synth:HarmonicTilt"`）オートメーションで第 2 倍音が変化すること。
   - `tests/surge.test.mjs` & `tests/headless-render.test.mjs`:
     - 実機 `Surge XT.clap` で v9 ポリフォニックノート表現と `"synth:..."` パラメータ制御＋キャッシュ再利用が動作すること。
     - Route A（SFZ / WASM FM / 内蔵シンセ）でもノート別 `pan` と `glideCents` がステレオ分離・周波数遷移として計測されること。

### 受け入れ条件
- [ ] C++ CLAP ホスト v1〜v9 の全テストがパスし、既存 v1〜v8 の出力が 1 ビットも変わらない。
- [ ] Route A と CLAP v9 の双方でポリフォニックノート表現が動作し、CLAP 楽器の `"synth:*"` パラメータ制御＆オートメーションが動作する。

---

## Issue M13-4: 2 帯域 `stereo-imager` ＆ `bus-limiter` Worklet・小節別コンター＆逆相診断・`autoMonoBass`

### 概要
商用ミキシングの要となる 2 帯域 M/S 幅制御 **`stereo-imager`** とグループバス用ピーク制御 **`bus-limiter`** を Web M4 AudioWorklet に追加し、あわせて `audio_analyze_mix` に追加レンダー 0 回の **小節別エネルギーコンター（`includeBarMetrics`）** と **逆相警告（`phase-cancellation`）**、`audio_auto_mix` に低域サイド成分を自動整理する **`autoMonoBass`** を統合してください。

### やること
1. **新規 Web M4 AudioWorklet エフェクト：`stereo-imager` ＆ `bus-limiter`（`src/audio/dsp/stereo-imager.js`, `src/audio/dsp/bus-limiter.js`, `src/core/effect-params.js`, `src/audio/dsp/route-effects.worklet.js`）**
   - `src/audio/dsp/stereo-imager.js`（`'stereo-imager'`）:
     - パラメータ：`crossoverHz: [160, 40, 800]`, `lowWidthPct: [0, 0, 200]`, `highWidthPct: [125, 0, 200]`, `mixPct: [100, 0, 100]`。
     - 位相整合 2 帯域クロスオーバー（Linkwitz-Riley 2 次または 4 次相当の完全再構成ロー／ハイ分割）により信号を下帯域と上帯域に分け、それぞれの Mid `M = (L + R) * 0.5` と Side `S = (L - R) * 0.5` に対し `S' = S * (widthPct / 100)` を適用して `L' = M + S'`, `R' = M - S'` で再合成する。`lowWidthPct: 100, highWidthPct: 100` のとき全帯域フラット（ユニティ再構成）となり、`lowWidthPct: 0` で `crossoverHz` 以下が完全モノラルになる。Track / Group / Aux / Master で利用・`"fx:<id>:<param>"` オートメーション可能にする。
   - `src/audio/dsp/bus-limiter.js`（`'bus-limiter'`）:
     - パラメータ：`thresholdDb: [-6, -36, 0]`, `ceilingDb: [-1, -24, 0]`, `releaseMs: [60, 5, 500]`, `softClipPct: [30, 0, 100]`, `mixPct: [100, 0, 100]`。
     - ステレオリンクの短いルックアヘッド（例：64 サンプルリングバッファ）ピークリミッタと、`softClipPct > 0` で天井手前のトランジェントを滑らかに丸めるソフトニー飽和を組み合わせ、`mixPct === 100` 時に出力サンプルピークが `ceilingDb`（誤差 `+0.05 dB` 以内）を決して超えないようにする。Track / Group / Master で利用・オートメーション可能にする。
2. **`audio_analyze_mix` の小節別コンター（`includeBarMetrics`）＆ 逆相診断（`phase-cancellation`）（`src/audio/analysis/diagnostics.js`, `src/audio/analysis/report.js`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `inspectExportAudio`（`diagnostics.js`）:
     - 2ch ステレオ信号の `100 ms` 窓走査において、窓 RMS が `EXPORT_DIAGNOSIS.quiet`（`-40 dBFS`）より大きく、かつ窓内ステレオ位相相関 `sumLR / sqrt(sumLL * sumRR)` が `-0.2` 未満となる窓を記録し、`EXPORT_DIAGNOSIS.minimumGapSeconds`（`0.5 秒`）以上連続した区間を `{ kind: 'phase-cancellation', first, end, value: minCorrelation, ... }`（`report.js` で `correlation: Number(item.value.toFixed(3))` および `startBar`, `startBeat`, `endBar` 付き）として `findings` に報告する。
   - `buildMixAnalysisReport`（`report.js`）＆ `audio_analyze_mix`（`schemas.mjs`、`clapToolSchemas` 含む）：
     - `audio_analyze_mix` にオプショナルな `includeBarMetrics: boolean`（既定 `false`）を追加する。
     - `includeBarMetrics: true` のとき、既にレンダリング済みの `masterChannels` を各小節フレーム境界（`barFrames` またはテンポ・拍子積分、余韻除外）でスライスし、追加レンダリング 0 回で `bars: [{ bar, durationSec, rmsDbfs, samplePeakDbfs, crestFactorDb, phaseCorrelation }]` を応答に含める。
3. **`audio_auto_mix` の `autoMonoBass` 統合（`mcp/auto-mix.mjs`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `audio_auto_mix` の入力スキーマにオプショナルな `autoMonoBass: boolean`（既定 `true`）を追加する。
   - `autoMonoBass` が真のとき、可聴ステムのうち低域主役ロール（`bass` / `sub`）または低域エネルギーに対して低域サイド成分が過大なトラック（例：`Number.isFinite(stem.stereo?.lowBandSideDbfs) && stem.stereo.lowBandSideDbfs > -34 && (stem.bandRmsDbfs.bass_60_150 - stem.stereo.lowBandSideDbfs) < 12`）に対し、既存インサートを壊さず `{ id: 'auto-mono-bass', type: 'stereo-imager', enabled: true, params: { crossoverHz: 140, lowWidthPct: 0, highWidthPct: 100, mixPct: 100 } }` を追加／更新し、他のミックス調整と合わせて単一 Undo バッチでコミットする。
4. **テストの追加**
   - `tests/route-effects.test.mjs`:
     - `stereo-imager` で `lowWidthPct: 100, highWidthPct: 100` が入力波形を忠実に再構成し、`lowWidthPct: 0, highWidthPct: 150` で 80 Hz 逆相／広帯域信号の `measureLowBandSideDbfs` が `-45 dBFS` 以下に落ちつつ 4 kHz サイドエネルギーが増大すること。
     - `bus-limiter` で `+6 dBFS` 過大入力バーストのピークが指定 `ceilingDb`（例：`-3 dBFS`）以下に確実に抑えられること。
   - `tests/spectrum-report.test.mjs` & `tests/mcp-tools.test.mjs`:
     - `R = -0.9 * L` の逆相区間を含む信号で `phase-cancellation` finding が正確な `startBar` / `startBeat` で検出され、通常ステレオ信号では発火しないこと。
     - `includeBarMetrics: true` で各小節の `rmsDbfs` / `phaseCorrelation` が返ること、および `audio_auto_mix` がワイドなシンセベースに `auto-mono-bass` を適用して低域サイドエネルギーを削減すること。

### 受け入れ条件
- [ ] `stereo-imager`・`bus-limiter`・`includeBarMetrics`・`phase-cancellation`・`autoMonoBass` がすべてパスし、既存テストに一切回帰がない。

---

## Issue M13-5: ブラウザ UI 統合 ＆ 40 小節変拍子ハイブリッド実曲ショーケース「Celestial Clockwork」

### 概要
ブラウザ UI のライブ DSP パネルおよびタイムラインバッジに Milestone 13 の新機能を統合し、バウンス→ゼロクロス `audio_slice`・変拍子構造編集 `arrangement_edit`・主旋律＋対旋律生成・CLAP Host v9 ポリフォニック表現＆任意シンセパラメータ・2 帯域 `stereo-imager` / `bus-limiter` を結集した **40 小節・変拍子ハイブリッド実曲「Celestial Clockwork」** を構築・実機検証してください。

### やること
1. **ブラウザ UI 統合（`src/main.js`, `src/ui/project-v2.js`, `styles/main.css`）**
   - **ライブ DSP UI**: `mountRouteTrackEffects`（Track / Group / Master）のエフェクト追加選択肢・パラメータスライダーに `stereo-imager` と `bus-limiter` を追加し、リアルタイム再生・調整・IR v2 書き出しに対応する。
   - **M13 バッジ＆ラウンドトリップ保護**:
     - `mountTimelineRouteBadges` 等で `Sliced Sampler`（`endSec` 付きゾーンを持つ `user-sampler`）、`Groove`（トラックまたはトランスポート `groove.enabled` 時）、`Note Expr / Glide`（`glideCents` / `pan` / `brightness` / `pressure` 付きノート存在時）、および `Synth Param Auto`（`"synth:*"` パラメータ／オートメーション存在時）バッジを表示する。
     - `exportBrowserProjectV2`（`src/ui/project-v2.js`）で `samplerZone.endSec`、`transport.groove` / `track.groove` / `track.swing`、`noteEvent` 表現フィールド、`"synth:*"` パラメータ＆オートメーションがブラウザ操作後も欠落しないことを保証する。
2. **総合実曲ショーケース「Celestial Clockwork」（`tools/native/celestial-clockwork.mjs`, `package.json`, `docs/mcp-protocol.md`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:clockwork": "node tools/native/celestial-clockwork.mjs"` を追加する。
   - **40 小節・126→130 BPM テンポリフト・変拍子ブリッジ（`4/4` → 25–32 小節 `7/8` Clockwork Bridge → 33–40 小節 `4/4` Grand Finale）・13 トラック** のフラッグシップ実曲「Celestial Clockwork」を MCP ツール群のみで構築する：
     - まず 32 小節骨格を作成し、`arrangement_edit`（`insert_bars` または `duplicate_range`）を用いて `7/8` 変拍子ブリッジとクライマックスを含む 40 小節構造へ非破壊編集展開する。
     - `clip_generate` でコード伴奏（`CC64` ペダル付き `sfz-grand-piano`）、アルペジオ、ベースライン、ドラムに加え、**`melody`（Surge XT リード主旋律）と `countermelody`（ストリングス／FM ベル対旋律）** を生成し、リズム隊に **`groove: { enabled: true, template: "swing-54", amountPct: 60 }`** を適用。
     - `harmony_analyze` で全トラックの `avoid_b9` 衝突が `0` 件であることを客観確認。
     - パーカッション／ドラムモチーフを **`track_bounce`** でバウンスし、その `assetId` を **`audio_slice`**（`target: "sampler"` のゼロクロス・ブレイクビーツ再配置 ＆ `target: "timeline"` のグリッチフィル）で単一アセット共有のままスライス展開。
     - **CLAP Host v9** により Surge XT パッド／リードの和音内ポリフォニック `glideCents`・ノート別 `pan` / `brightness` および `"synth:..."` 内部シンセパラメータオートメーションを駆動し、共有 Aux `Surge XT Effects.clap` 空間リターンと連携。
     - Drum Group Bus に **`bus-limiter`**、Synth Group Bus に **`stereo-imager`** を挿し、`audio_auto_mix`（`autoMonoBass: true`）→ `audio_auto_master`（`-13.0 LUFS` / `-1.0 dBTP`）→ `audio_analyze_mix({ includeSections: true, includeStems: true, includeBarMetrics: true })`。
     - 成果物一式：`.muse.json`（`.assets/` 付き）、**`.musepack.zip`**、`.wav`（24-bit/48kHz）、`-16bit-dithered.wav`、`.flac`、`.mid`、`-stems.zip`、`-bus-stems.zip`（`stemMode: "buses", includeReturns: true`）、`-analysis.json`。
   - `tests/hybrid.test.mjs` に `Celestial Clockwork` の実機統合テストを追加し、以下を検証する：
     - `.muse.json` および `.musepack.zip` 内 `project.muse.json` のポータビリティ検査（ローカルパス・Base64・`.clap` パス一切なし）。
     - `doc.transport.totalBars === 40`、`7/8` 拍子変更、`samplerZone` の単一 `assetId` + `endSec` 共有、v9 ノート表現 & `"synth:*"` オートメーション、`stereo-imager` & `bus-limiter` の検証。
     - `report.bars.length === 40`、`master.findings` に `phase-cancellation` およびクリッピングが `0` 件、`harmony_analyze` の `avoid_b9` が `0` 件、Chorus/Finale Lift `> 2.5 LU`、全体 `-13.0 ± 0.4 LUFS`、True Peak `<= -0.95 dBTP`。
     - 新しい空の `SessionStore` で `Celestial-Clockwork.musepack.zip` を `load` して再解析した際、LUFS 差 `< 0.05 LU` で完全再現されること。
3. **ドキュメント更新（`docs/mcp-protocol.md`, `README.md`）**
   - 新規 MCP ツール（`audio_slice`, `arrangement_edit`、計 25 ツール）、`groove`、CLAP v9 ノート表現＆`"synth:*"` パラメータ、`stereo-imager` / `bus-limiter`、`includeBarMetrics` / `phase-cancellation` / `autoMonoBass`、および `npm run demo:clockwork` の説明を簡潔に追記する。

### 受け入れ条件
- [ ] `node --check src/main.js`、`npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid` がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティが 100% 維持される。
