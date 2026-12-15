# Milestone 10 — フルチェーン CLAP Audio FX v7（テンポ同期＆自動化）・高度タイムライン Audio・実音／低域限定サイドチェイン・空間バス M/S EQ・AI 自律マスタリング（M10-1 〜 M10-5）

## 目標

Milestone 9 で完成したプロフェッショナル M/S ミキシング・CLAP PDC & トラック Audio FX・`audio_compare_reference`・ドラムピース別ミックス基盤（全 150 テスト）をさらに引き上げ、商用 DAW 水準のフルチェーン・ハイブリッド制作と AI 自律マスタリングを完成させる：

1. **C++ CLAP ホスト v7 ＆ Group Bus / Master `clap-fx` 解放（`M10-1`）**: CLAP Audio FX への正確なテンポ／拍子トランスポート供給、FX パラメータのタイムラインオートメーション（`"fx:<insertId>:<paramName>"`）、およびグループバス／マスターチェーンへの `clap-fx` インサート対応。
2. **タイムライン Audio クリップの表現力拡張（`M10-2`）**: `audio_clip_write` とタイムライン再生エンジンでのサンプル精度リバース（`reverse`）、ピッチ／再生レート変更（`pitchCents`）、クリップ単位パン（`pan`）対応。
3. **実音駆動（Audio-Driven）＆ 低域限定（Low-Band）サイドチェインダッキング（`M10-3`）**: 2 入力 `AudioWorklet` による実波形エンベロープ追従（`mode: "audio"`）と、位相整合クロスオーバーによる低域のみの透明なダッキング（`maxFreqHz`）対応。
4. **Group / Aux バス 8-Band M/S EQ・Ping-Pong ステレオディレイ・決定論的 `note.probability` 解禁（`M10-4`）**: リバーブ／ディレイの濁りを除去する Abbey Road 式 Aux バス M/S EQ、L/R 交互反射の Ping-Pong ディレイ、および全バックエンド（SFZ / WASM FM / Synth / CLAP）共通の決定論的ノート発音確率。
5. **AI 自律ターゲットマスタリング（`audio_auto_master`）・Bus Stems ZIP 出力・UI 統合・総合実曲「Solaris Eclipse」（`M10-5`）**: 目標 LUFS / True Peak / 基準音源トーンバランスへ自動収束させる `audio_auto_master`、グループバス単位のステム ZIP 出力（`stemMode: "buses"`）、ブラウザ UI バッジ統合、および 28 小節・126 BPM の総合実曲検証。

`main`（M9 統合済み `cc62222` 以降）を起点に、**M10-1 → M10-2 → M10-3 → M10-4 → M10-5** の順で 1 件ずつ PR（または段階コミット）を作成する。既存の全 150 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs`（`browser validation rules match every constraint in the documented schema`）で `assert.deepEqual` 検査されている。スキーマ変更時は必ず両方を同一制約で同時更新すること。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio 非依存、`src/audio/*` は DOM 非依存を厳守する。
- **エンジン非依存 IR v2**: `.clap` パス、SHA-256、生の CLAP `param_id` / `cookie` は `MuseProject IR v2` に一切保存せず、ローカルの `native-patch-map.json` 側に隔離する。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M10-1 — C++ CLAP ホスト v7（FX テンポ同期＆自動化）＆ Bus/Master `clap-fx`** | `muse-clap-host.exe` v7（FX への `tempoSegments` & `paramEvents` 供給）、トラック・グループバス・マスターでの `clap-fx` インサート＆ `"fx:<insertId>:<paramName>"` 自動化とステムキャッシュ統合。 | BPM 変更に CLAP FX のテンポ情報が追従し、FX パラメータの時間変化と Group Bus / Master 上の `Surge XT Effects.clap` 処理がキャッシュ再利用込みで動作する。 |
| **M10-2 — タイムライン Audio クリップ拡張（Reverse / Pitch / Pan）** | `clip` スキーマと `audio_clip_write` に `reverse?: boolean`, `pitchCents?: -2400..2400`, `pan?: -1..1` を追加し、`timeline-audio.js` で部分シーク整合レンダリングを実装。 | リバース・ピッチシフト・左右パン付き Audio クリップが、曲頭からのフルレンダリングと途中小節（`startBar > 1`）からの部分レンダリングでサンプル一致する。 |
| **M10-3 — 実音駆動（Audio-Driven）＆ 低域限定（Low-Band）サイドチェイン** | `sidechain` に `mode?: "note" \| "audio"`, `maxFreqHz?: 40..2000`, `attackMs?: 0.5..100` を追加し、2 入力 `AudioWorklet` エンベロープ＆クロスオーバーダッキングを実装。 | Audio ドラムループの実波形アタックでベースがダッキングされ、`maxFreqHz: 160` 指定時に 160 Hz 以下のみが減衰し中高域倍音が無傷で維持される。 |
| **M10-4 — Group/Aux バス 8-Band M/S EQ・Ping-Pong ディレイ・決定論的 `probability`** | `buses[].eq` 対応（Aux リバーブ／ディレイの Pre-FX M/S EQ を含む）、Aux `delay` の `pingPong?: boolean` 対応、`src/core/probability.js` による全バックエンド共通の決定論的 `note.probability` 解禁。 | Aux リバーブバスの低域／Side カット EQ と Ping-Pong L/R 交互反射が計測で確認でき、`probability` が SFZ と CLAP の双方で決定論的に再現される。 |
| **M10-5 — `audio_auto_master`・Bus Stems 出力・UI 統合・実曲「Solaris Eclipse」** | 目標 LUFS / Ceiling / リファレンス自動整合ツール `audio_auto_master`、`audio_export` の `stemMode?: "tracks" \| "buses"`、ブラウザ UI バッジ統合、28 小節実曲 `solaris-eclipse.mjs`。 | `audio_auto_master` が目標 LUFS `±0.3 LU`・True Peak 上限以内に収束し、Bus Stems ZIP・UI 表示・「Solaris Eclipse」実機テストがすべてパスする。 |

---

## Issue M10-1: C++ CLAP ホスト v7（FX テンポ同期＆パラメータオートメーション）＆ Group Bus / Master `clap-fx` 解放

### 概要
現在 `version == 6` の CLAP Audio FX は固定 `120 BPM / 4/4` トランスポートかつ静的初期パラメータのみで、またインサート先もトラックに限定されています。C++ ホストを `version == 7`（v6 互換維持）へ拡張して **楽曲のテンポマップ／拍子同期** と **FX パラメータのタイムラインオートメーション** に対応させ、さらに **Group Bus および Master チェーンにも `clap-fx` をインサート（コンテンツアドレスキャッシュ付き）** できるようにしてください。

### やること
1. **C++ ホスト `version == 7` と検証 FX 拡張（`tools/native/render.h`, `host.cpp`, `render.cpp`, `reference-sine.cpp`）**
   - `parsePlan` で `version == 6 || version == 7` を FX モードとして受理する（`version == 6` の既存リクエスト／レスポンス互換は完全維持）。
   - `version == 7` では既存の `inputPath`, `outputPath`, `frames`, `params` に加え、オプショナルな `tempoSegments`（v4/v5 と同一形式）と `paramEvents`（`[{ "frame": <uint32>, "name": "<paramKey>", "value": <0.0..1.0> }]`、`frame <= frames` の昇順）を受理する。
   - `bindFxParams` を拡張し、初期 `params`（`frame = 0`）に加えて `paramEvents` の各イベントも同じ書き込み可能パラメータ解決ロジック（`info.name` または `module + "/" + info.name`、`min_value .. max_value` 線形変換、`CLAP_PARAM_IS_STEPPED` 丸め、`id` & `cookie` 設定）で `clap_event_param_value_t` に変換し、`track.events` にフレーム昇順で格納する。
   - `reference-sine.cpp` の `org.muse-daw.reference-delay-fx` を拡張：
     - ブロック途中の `CLAP_EVENT_PARAM_VALUE`（`"Gain"`）変更をサンプル位置 `header->time` から正確に反映する。
     - 2 つ目の書き込み可能パラメータ `"TempoEcho"`（`0..1`、既定 `0.0`）を追加し、`value > 0` かつ `process->transport` が存在するとき、現在の `transport->tempo`（BPM）から計算した短い拍同期オフセット（例：`round(sampleRate * 60.0 / (transport->tempo * 16.0))` サンプル遅れ）に `value * 0.5` のエコーを加算することで、`npm run test:native` 単体で「BPM 120 と BPM 150 でエコー到達サンプル位置が正確に変化すること」と「曲中での FX パラメータ自動化」の両方を決定論的に検証できるようにする。
   - `cmake --build tools/native/build --config Release` を実行し、`muse-clap-host.exe` と `reference-sine.clap` を再ビルドする。
2. **スキーマ・バリデーション拡張（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `src/core/schema-v2.js`, `src/core/effect-params.js`, `mcp/tools/schemas.mjs`）**
   - `master.properties` にオプショナルな `inserts: { type: "array", items: { $ref: "#/$defs/insertEffect" } }` を追加し、`master_set_chain`（`editingTools.master_set_chain`）および `migrate-v1.js` / `src/ui/project-v2.js` で保持・ラウンドトリップできるようにする。
   - `validateEffectSettings` を更新：
     - Group Bus（`bus.kind === 'group'`）の `bus.inserts` で `type: 'clap-fx'` を許可する（Aux バス `bus.kind === 'aux'` では引き続き拒否）。
     - `project.master.inserts` 内の各エフェクトを検証し、`type: 'clap-fx'`（および `isTrackEffect(effect.type)`）を許可する（Route A Web 側でも `master.inserts` に `isTrackEffect` があれば適用または安全に保持、`clap-fx` は Web 単体時はパススルー）。
   - CLAP FX パラメータのタイムラインオートメーションキーとして、トラック・グループバス・マスターの `automation` オブジェクトで **`"fx:<insertId>:<paramName>"`** 形式のキーを許可し、`validateProjectV2` でその全ポイントの `value` が `0..1` の有限数であることを検証する。
3. **Node / Hybrid パイプライン統合とキャッシュ（`mcp/backends/clap-render.mjs`, `clap.mjs`, `stem-cache.mjs`, `hybrid.mjs`, `web-headless.mjs`, `src/audio/project-render.js`, `src/audio/render-engine.js`）**
   - `clap-render.mjs` から楽曲の `tempoSegments` とフレーム変換クロックを構築する共通ヘルパー、および `automation` から指定 `insert.id` 用の `"fx:<insertId>:<paramName>"` レーンを 960 フレーム（20 ms）刻みで補間して `paramEvents` 配列を生成するヘルパーを公開する（該当 `paramName` が登録 FX パッチの `parameters` に存在しない場合は明快なエラーを投げる）。
   - `ClapBackend.renderAudioFx` は `tempoSegments` または `paramEvents` が渡された場合（または既定で）`version: 7` リクエストを送信し、`fxStemKey`（`stem-cache.mjs`）のハッシュ入力にも `protocolVersion: 7`, `tempoSegments`, `paramEvents` を含める。
   - **Group Bus および Master の `clap-fx` 実行経路（`HybridBackend`）**:
     - **Group Bus `clap-fx`**: Group Bus `bus` に有効な `clap-fx` がある場合、そのバスへ出力する非ミュート子トラック群のプリフェーダー合算音声（バスの `clap-fx` より前にある Web M4 インサートは適用、`bus.gainDb = 0, bus.pan = 0`、センド除外）を 48 kHz 24-bit WAV にバウンスして `clap-fx` チェーンへ通し（`ClapStemCache` でキャッシュ）、ミックスレンダリング時（`routing === 'mix'`）に当該グループバスの `clap-fx` 後〜フェーダー前の信号として注入する。なお個別トラックステム（`includeStems: true` / `stems: true`）およびマスキング解析では従来通り各子トラック固有の音声を出力し、子トラックの Aux センドも維持すること。
     - **Master `clap-fx`**: `project.master.inserts` に有効な `clap-fx` がある場合、マスターの `quality` + `eq` 適用後（`multiband` / `maximizer` / `master.gainDb` / `master.automation` 適用前）の 48 kHz 24-bit サブミックスに `clap-fx` チェーンをキャッシュ適用し、続けて残りのマスターダイナミクス（`multiband` → `maximizer` → マスターフェーダー／オートメーション → 書き出しエンコード／ディザー）を通して最終出力と計測レポートを生成する。
4. **テストの追加**
   - `tests/native-clap.test.mjs`: `reference-delay-fx`（v7）で BPM 変更により `"TempoEcho"` のエコーフレーム位置が正確に変化すること、および `"Gain"` の `paramEvents` 時間オートメーションがサンプル精度で効くことを検証。
   - `tests/surge.test.mjs`: `Surge XT Effects.clap` を Group Bus および Master の `inserts` に挿入し、さらに `"fx:<insertId>:Output Mix"` オートメーションで小節ごとにエフェクト量が変化し、未変更再実行時に `hostRuns` が増えずキャッシュヒットすることを検証。

### 受け入れ条件
- [ ] v1〜v6 の既存 CLAP / Surge / Hybrid テストがすべてパスする。
- [ ] トラック・グループバス・マスターすべての `clap-fx` がポータブル IR v2 を維持し、キャッシュ再利用される。

---

## Issue M10-2: タイムライン Audio クリップの表現力拡張（Reverse / Pitch / Pan）

### 概要
タイムライン Audio クリップ（`audio_clip_write`）で、リバースシンバルやリバースコードスイープを作る **`reverse`**、楽曲のキーやテンポ感に合わせてピッチと再生速度を変える **`pitchCents`**、およびクリップごとのステレオ定位 **`pan`** を扱えるようにしてください。

### やること
1. **スキーマと MCP ツール拡張（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `src/core/commands.js`, `mcp/tools/schemas.mjs`）**
   - `$defs.clip.properties` および `audio_clip_write` の入力スキーマに以下を追加する：
     - `pitchCents`: `{ type: "number", minimum: -2400, maximum: 2400 }`（省略時 `0`、±2 オクターブ）
     - `reverse`: `{ type: "boolean" }`（省略時 `false`）
     - `pan`: `{ type: "number", minimum: -1, maximum: 1 }`（省略時 `0`）
   - `commands.js` の `writeAudioClip` で：
     - `durationBeats` 未指定時の既定クリップ長計算において、`pitchCents` による再生速度倍率 `rate = 2 ** ((pitchCents ?? 0) / 1200)` を考慮し、残りソース秒数を `(asset.durationSec - audioOffsetSec) / rate` としてクリップ長を決定する。
     - 指定された `pitchCents`（非 0 または明示指定時）、`reverse`（`true` 時）、`pan`（非 0 または明示指定時）をクリップオブジェクトに保存する。
2. **サンプル精度のタイムライン再生・部分シーク整合（`src/audio/timeline-audio.js`）**
   - `rate = 2 ** ((pitchCents ?? 0) / 1200)` とする。
   - タイムライン上の実効クリップ再生秒数を `length = Math.min(secondsBetweenTicks(project, start, end), (buffer.duration - audioOffsetSec) / rate)` とする（`length <= 0` の場合はスキップ）。
   - **`reverse: true` の処理**:
     - 当該クリップが使用するソース区間 `[audioOffsetSec, audioOffsetSec + length * rate]`（フレームインデックス `[startFrame, endFrame)`）のサンプル列を時間反転させた派生 `AudioBuffer` を作成する（同一 `(buffer, startFrame, endFrame)` に対して `WeakMap` 等でキャッシュして重複コピーを防ぐ）。
     - 派生リバースバッファに対してオフセット `elapsed * rate`、ソース消費秒数 `(last - elapsed) * rate`、`source.playbackRate.value = rate` で再生する。これにより、1 小節目からのフルレンダリングと途中小節（例：`startBar: 2`）からの部分レンダリング、および `fadeInSec` / `fadeOutSec` エンベロープが **1 サンプルの狂いもなく完全一致** する。
   - **`reverse` 未指定（順再生）の処理**:
     - `source.playbackRate.value = rate` とし、`source.start(time, audioOffsetSec + elapsed * rate, (last - elapsed) * rate)` で再生する。
   - **`pan` の処理**:
     - `(pan ?? 0) !== 0` かつ `context.createStereoPanner` が利用可能な場合のみ `StereoPannerNode`（`panner.pan.value = pan`）を `gain` と `destination` の間に接続し、`onended` で切断する（`pan === 0` の既定時は従来通り追加ノードなし）。
3. **テストの追加**
   - `tests/commands-v2.test.mjs`: `audio_clip_write` の `pitchCents` による既定 `durationTicks` スケーリングと範囲外値（`pitchCents: 3000`, `pan: 2`）のバリデーション拒否テスト。
   - `tests/headless-render.test.mjs`:
     - 上昇ランプ／チャープ WAV を `reverse: true` で配置した際、出力波形が時間反転（下降）になり、かつ `startBar: 1` フルレンダリングの後半と `startBar: 2` 部分レンダリングの先頭が誤差 `< 1e-4` で一致すること。
     - `pitchCents: 1200` でゼロ交差周波数が 2 倍（1 オクターブ上）になり、`pan: -0.8` で左チャネルエネルギーが右チャネルより明確に大きくなること。

### 受け入れ条件
- [ ] 既存の `audio_clip_write` / `timeline-audio` テストおよび `demo-baseline.json` が 100% 維持される。
- [ ] フルレンダリング・部分小節レンダリング・ブラウザライブシーク再生のすべてで `reverse` / `pitchCents` / `pan` が整合動作する。

---

## Issue M10-3: 実音駆動（Audio-Driven）＆ 低域限定（Low-Band）サイドチェインダッキング

### 概要
従来の MIDI ノートオン直線ランプに加え、トリガートラックの **実音声波形（Audio ドラムループ・SFZ 実録キック・CLAP パーカッション等すべて）** に反応する `mode: "audio"` と、対象トラックの **指定周波数以下の低域だけを透明にダッキングして中高域のアタックや倍音を無傷で残す `maxFreqHz`** を実装してください。

### やること
1. **スキーマとマイグレーション拡張（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `src/core/migrate-v1.js`）**
   - `$defs.channelStrip.properties.sidechain.properties` にオプショナルな 3 フィールドを追加する：
     - `mode`: `{ type: "string", enum: ["note", "audio"] }`（既定 `"note"`）
     - `attackMs`: `{ type: "number", minimum: 0.5, maximum: 100 }`（既定 `8`）
     - `maxFreqHz`: `{ type: "number", minimum: 40, maximum: 2000 }`（省略時は全帯域ダッキング）
   - `migrate-v1.js` で V1 `track.sidechain` ⇔ V2 `channel.sidechain` の変換時に `mode`（`"audio"` 時）、`attackMs`、`maxFreqHz` が失われずラウンドトリップするようにする（未設定時は従来フィールドのみ出力し、既存マイグレーションテストを壊さないこと）。
2. **2 入力 AudioWorklet ダッカーの実装（`src/audio/dsp/route-effects.worklet.js` または新規 `src/audio/dsp/sidechain.js`, `src/audio/route-project.js`, `src/audio/render-engine.js`）**
   - **`muse-sidechain-ducker` AudioWorkletProcessor（`numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2]`）**:
     - `inputs[0]`: 被ダッキング対象トラックのステレオ信号。
     - `inputs[1]`: ソーストラックから分岐したキー信号（`inputs[1]` が未接続または空配列の場合はキー振幅 `0` として安全に扱うこと）。
     - **キー検出**: キー信号の左右ピーク（`maxFreqHz` が指定されている場合はキー検出側にも 1 次または 2 次ローパスを通してハイハット等の高域成分による誤ダッキングを防ぎ、キック／低域打音に集中させる）に対し、`attackMs` / `releaseMs` の 1 次指数エンベロープフォロワーを適用してダッキングゲイン $g \in [1 - \text{depthPct}/100, 1]$ を算出する（一般的なドラム／キックレベル `-24 dBFS` 〜 `0 dBFS` で滑らかに目標深さまで減衰するようスケーリングする）。
     - **帯域選択（`maxFreqHz`）**:
       - `maxFreqHz` 未指定時は全帯域に $g$ を乗算する（`out = in * g`）。
       - `maxFreqHz` 指定時は位相整合クロスオーバー（例：Linkwitz-Riley 2 次＝1 次オールパス整合または双二次 LP/HP ペアで $g = 1$ のとき `low + high === input` がサンプル精度で完全再構成されるフィルタ）により低域 `low` と中高域 `high` に分離し、`out = low * g + high` を出力する。
   - **`route-project.js` & `render-engine.js` の配線**:
     - `mode === 'audio'` の場合、`sourceTrackId` には `instrument` / `drum` / `audio` の全トラック種別を指定可能とする（自己参照および循環でない単方向分岐：ソーストラックのポストソース／チャンネル出力から Worklet の `input 1` へ `connect(duckerNode, 0, 1)` する。なおソーストラックがミュートされている場合はキーを送らない）。
     - `mode` が未指定（または `'note'`）かつ `maxFreqHz` も `attackMs` も未指定の既存ケースでは、従来の `duckControl` + `ConstantSourceNode` 経路をそのまま使用して既存の全サイドチェインテストの数値一致を 100% 保つ。`mode === 'note'` で `maxFreqHz` が指定された場合も低域のみがダッキングされるようにする（ノートトリガーパルスをキー入力にするかクロスオーバー経路を共用する）。
     - `loadRouteEffects` と同様、高度なサイドチェイン（`mode === 'audio'` または `maxFreqHz !== undefined`）を使用するトラックが存在するときのみ Worklet モジュールをロードする。
3. **テストの追加**
   - `tests/route-effects.test.mjs`: ダッカー DSP 単体関数で、キー無音時に `low + high` が入力波形と誤差 `< 1e-6` で完全一致（フラット再構成）し、キー入力＋`maxFreqHz: 150` 時に `60 Hz` 正弦波のみが大きく減衰して `2000 Hz` 正弦波の RMS 変化が `0.3 dB` 以内に留まることを検証。
   - `tests/mcp-closed-loop.test.mjs`: `audio` トラックに配置した 4 つ打ちキック WAV クリップを `sourceTrackId`（`mode: "audio", maxFreqHz: 160, depthPct: 75`）として持続シンセベース（`55 Hz` サブ ＋ `1500 Hz` 倍音）にサイドチェインをかけ、キック発音区間で `sub_20_60` / `bass_60_150` 帯域が明確に減衰しつつ `mid_400_2k` 以上の帯域が保たれることを検証。

### 受け入れ条件
- [ ] 既存の `mode: "note"` サイドチェインテストおよび `demo-baseline.json` が 100% そのままパスする。
- [ ] Audio トラックを含む任意のトラックをトリガーにした実音・低域限定ダッキングがオフライン書き出し・解析・ライブ再生で動作する。

---

## Issue M10-4: Group / Aux バス 8-Band M/S EQ・Ping-Pong ステレオディレイ・決定論的 `note.probability` 解禁

### 概要
Group Bus と Aux Bus（リバーブ／ディレイ）に最大 8 バンドの M/S Parametric EQ（`bus.eq`）を導入して Abbey Road 式の空間帯域シェイピングを可能にし、さらにステレオ Ping-Pong ディレイ（`pingPong`）と、Route A・CLAP・Hybrid 全バックエンド共通の決定論的 `note.probability` を実装してください。

### やること
1. **Group / Aux バス 8-Band M/S EQ（`src/core/schema-v2-rules.js`, `docs/project-ir-v2.schema.json`, `mcp/tools/schemas.mjs`, `src/core/commands.js`, `src/core/migrate-v1.js`, `src/audio/render-engine.js`）**
   - `buses.items.properties` にオプショナルな `eq: { $ref: "#/$defs/channelStrip/properties/eq" }` を追加し、`bus_configure` から設定・更新できるようにする。
   - `migrate-v1.js` で Group Bus（`folders[].eq`）および Aux Bus（`busEq.reverb`, `busEq.delay` 等、未設定時は出力しないクリーンな形式）として V2 ⇔ V1 双方向ラウンドトリップさせ、`src/main.js` / `src/ui/project-v2.js` でも保持する。
   - `render-engine.js` で `connectMidSideEq`（`src/audio/dsp/mastering-dsp.js`）を用いて配線する：
     - **Group Bus**: グループインサート（M4 DSP / `clap-fx`）の後、グループフェーダー／パンの前に `folder.eq`（`enabled === true && bands.length > 0` 時のみ接続、無効時は直結でオーバーヘッドゼロ）を通す。
     - **Aux Bus（`reverb` / `delay`）**: センド合算入力（`verbInput` / `delayInput`）からエフェクト本体（`verb` / `delay`）へ入る直前（Pre-FX）に `busEq` を通す。これによりリバーブへの低域（例：`highpass 250 Hz`）や歯擦音（`lowpass 7000 Hz`）、センター被り（`channel: "mid"` Peaking カット）を美しく整理できるようにする。
2. **Ping-Pong ステレオディレイ（`src/core/migrate-v1.js`, `src/audio/render-engine.js`）**
   - Aux `delay` バスのインサート `params` にオプショナルな `delayPingPong: boolean`（およびエイリアスまたは正規名として V1 `delayPingPong` ⇔ V2 Aux delay insert `params.delayPingPong`、既定 `false`）を追加する。
   - `delayPingPong === true` のとき、センド入力のモノ和 `0.5 * (L + R)` を左ディレイ `delayL`（時間 $T$）→ ダンピング `dampL` へ入れ、左出力に出すと同時に右ディレイ `delayR`（時間 $T$）→ ダンピング `dampR` へ送り、`dampR` からフィードバックゲイン `fb`（周回あたり）で `delayL` に戻すステレオ L → R → L 交互ピンポン回路を構成する（`delayPingPong` が `false` または未指定のときは既存のディレイ回路と 1 ビットも変えないこと）。
3. **決定論的 `note.probability` の全バックエンド共通解禁（`src/core/probability.js`, `mcp/backends/clap-render.mjs`, `src/audio/render-engine.js`）**
   - 新規 `src/core/probability.js`（純粋 JS、DOM / Web Audio / Node 非依存）を作成し、`shouldTriggerNoteProbability(probability = 100, trackIndex = 0, absoluteTick = 0, pitch = 60, pass = 0)` を実装する：
     - `probability >= 100` なら常に `true`、`probability <= 0` なら常に `false`。
     - `0 < probability < 100` のときは `(trackIndex, Math.round(absoluteTick), pitch, pass)` を 32-bit 整数ハッシュ（SplitMix32 / Murmur3 最終アバランシェ混合）にかけ、`[0, 1)` の一様疑似乱数値 `< probability / 100` で判定する。
   - `mcp/backends/clap-render.mjs` の `requireSupport((note.probability ?? 100) === 100, ...)` 制限を撤廃し、`shouldTriggerNoteProbability(note.probability ?? 100, trackIndex, start, key, 0)` が `false` のノートをスキップする（同じ入力からは常に同じイベント列が生成されるため `ClapStemCache` とも完全整合する）。
   - Web Audio 側（SFZ・WASM FM・シンセ等の IR v2 ノート再生）でも `note.probability` を保持・評価し、Route A と CLAP / Hybrid で同一の発音確率ふるまいに揃える（既存の V1 5 パートドラム `drumStepTriggers` は既存テスト互換のため維持してよい）。
4. **テストの追加**
   - `tests/core-and-analysis.test.mjs` & `tests/clap-backend.test.mjs`: `shouldTriggerNoteProbability` の統計的一様性（例：1000 ノート中 `probability: 50` で `450..550` 発音）・完全再現性、および CLAP プランでの確率間引きテスト。
   - `tests/mcp-closed-loop.test.mjs`: Aux リバーブバスへの M/S EQ（低域ハイパス）で残響低域が減衰すること、および `delayPingPong: true` で単発センター打音のディレイ反射が最初に左・次に右へ交互に現れることを検証。

### 受け入れ条件
- [ ] `bus.eq` 未設定時および `delayPingPong: false` 時は既存グラフ・`demo-baseline.json` と完全一致する。
- [ ] `note.probability` が SFZ・FM・CLAP 全トラックでエラーなく決定論的に機能する。

---

## Issue M10-5: AI 自律マスタリング（`audio_auto_master`）・Bus Stems 出力・UI 統合・総合実曲「Solaris Eclipse」

### 概要
AI が 1 回のツール呼び出しで目標ラウドネス・True Peak 天井・基準曲トーンバランスへミックスを追い込める **`audio_auto_master`** と、グループバス単位のステム ZIP 出力 **`stemMode: "buses"`** を追加し、ブラウザ UI への M10 バッジ統合と 28 小節・126 BPM の新フラッグシップ実曲 **「Solaris Eclipse」** で Milestone 10 全体を検証してください。

### やること
1. **新規 MCP ツール `audio_auto_master`（`mcp/auto-master.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - 入力スキーマ：
     - `targetLufs`: `{ type: "number", minimum: -24, maximum: -6 }`（既定 `-13`）
     - `ceilingDbtp`: `{ type: "number", minimum: -6, maximum: -0.1 }`（既定 `-1.0`）
     - `referencePath`: `{ type: "string", minLength: 1 }`（任意：ローカル `.wav` / `.flac` 基準音源）
     - `toneMatchStrength`: `{ type: "number", minimum: 0, maximum: 1 }`（既定 `0.5`、`referencePath` 指定時のブロード EQ 補正強度）
     - `sideHighpassHz`: `{ type: "number", minimum: 20, maximum: 300 }`（任意：指定時は Master EQ に `channel: "side"` のハイパスを追加／更新）
     - `startBar`, `endBar`（任意：解析対象小節範囲）
   - 処理フロー：
     1. 事前状態のスナップショットと `before = await analyzeMix({ project, startBar, endBar, includeStems: false })` を取得（無音ミックス `!Number.isFinite(before.master.integratedLufs)` の場合はエラーでロールバック）。
     2. `referencePath` 指定時は `analyzeReferenceAudio` / `compareMixToReference` の LUFS 正規化 7 帯域差分から、過剰な共振を作らない滑らかなブロード EQ バンド（Low Shelf `90 Hz`, Peaking `320 Hz`, Peaking `2500 Hz`, High Shelf `9000 Hz`、`Q = 0.707 .. 1.0`、各ゲインを `±3.5 * toneMatchStrength` dB 以内にクランプ）を生成し、`sideHighpassHz` があれば先頭に加えて Master 8 バンド以内の `eq` を構成する。
     3. Maximizer（`enabled: true, ceilingDbtp, releaseMs: 50`）と必要に応じて `master.gainDb`（`-120..12`）を最大 5 反復で調整し、`|after.master.integratedLufs - targetLufs| <= 0.35` かつ `after.master.truePeakDbtp <= ceilingDbtp + 0.05` に収束させる。
     4. 最終的な `master` 設定変更をセッションの **単一 Undo 履歴エントリ** として確定する（途中で例外が起きた場合は元のセッション状態を完全に復元すること）。
     5. `{ before: before.master, after: after.master, master: session.getProject().master, iterations }` を返す。
   - **注意**: `tests/mcp-closed-loop.test.mjs` の `tools/list` ツール名一覧アサーションに `'audio_auto_master'` を追加すること（`clapToolSchemas` では Master DSP 非対応のため `audio_clip_write` と同様に除外してよい）。
2. **Group Bus Stems ZIP 出力（`mcp/tools/schemas.mjs`, `src/audio/project-render.js`）**
   - `audio_export` の引数にオプショナルな `stemMode: choice('tracks', 'buses')`（既定 `'tracks'`）を追加する（`stems: true` と併用）。
   - `stemMode === 'buses'` のとき、各 Group Bus（`project.buses` の `kind === 'group'` で非ミュートかつ可聴子トラックを持つもの）ごとに、そのグループバスに属する子トラック群＋グループバスインサート（M4 DSP / `clap-fx`）＋グループバス EQ ＋グループバスフェーダー／パン／オートメーションを通したステレオ音声（マスターフェーダー／マスターダイナミクス前、全ステム同一フレーム長）をレンダリングし、どのグループバスにも属さない非ミュート直結トラックがあればそれも個別エントリとして加え、ZIP アーカイブとして書き出す。
3. **ブラウザ UI 統合（`src/main.js`, `styles/main.css`）**
   - タイムライン Audio クリップバッジ（`.timeline-audio-clips`）に、`reverse: true` 時の `Reverse` 表記、`pitchCents` 指定時のピッチ表記（例：`Pitch +1200c`）、`pan` 指定時のパン表記を追加する。
   - グループバスバッジ（`.folder-insert-badges`）に `bus.eq?.enabled` 時の `Bus EQ` バッジおよび `clap-fx` バッジを表示し、トラックバッジに `mode: "audio"` / `maxFreqHz` サイドチェインバッジ（例：`Audio SC ≤160Hz`）を表示する。
4. **総合実曲ショーケース「Solaris Eclipse」（`tools/native/solaris-eclipse.mjs`, `package.json`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:solaris": "node tools/native/solaris-eclipse.mjs"` を追加する。
   - **126 BPM・28 小節・10 トラック**（`Intro` 1–4, `Verse` 5–12, `Build` 13–16, `Drop/Chorus` 17–24, `Outro` 25–28）の実曲「Solaris Eclipse」を構築し、Milestone 10 の全機能を統合する：
     - `Surge XT Effects.clap` の v7 テンポ同期＆ `"fx:..."` パラメータオートメーション（Group Bus または Lead トラック）
     - `reverse: true` & `pitchCents` を使ったリバーススイープ Audio クリップ（Build → Drop 遷移）
     - `mode: "audio", maxFreqHz: 150` によるキック実波形からの低域限定サイドチェインダッキング
     - Aux Reverb バスの Abbey Road M/S EQ（低域＆Side 整理）＋ Ping-Pong ステレオディレイ ＋ `note.probability` による繊細なパーカッション／ハイハット変奏
     - `audio_auto_master`（基準 WAV トーンマッチング ＋ `-13.0 LUFS` / `-1.0 dBTP` 自動収束）
     - `.muse.json`、`.wav`（24-bit/48kHz）、`-16bit-dithered.wav`（TPDF Dither）、`.flac`（24-bit）、`-stems.zip`（Track Stems）、`-bus-stems.zip`（`stemMode: "buses"`）の一気通貫書き出し。
   - `tests/hybrid.test.mjs` に `Solaris Eclipse` の実機統合テストを追加し、ポータブル IR 検査・Chorus Lift `> 2 LU`・ラウドネス `-13 ± 0.5 LUFS`・True Peak `<= -0.95 dBTP`・ステムキャッシュ再利用・Bus Stems ZIP 検証を行う。

### 受け入れ条件
- [ ] `npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid`、`node --check src/main.js` がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティが 100% 維持される。
