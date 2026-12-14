# Milestone 6 — Route A × Route B ハイブリッド統合 ＆ CLAP フル楽曲解放（M6-1 〜 M6-5）

## 目標

これまで排他モードだった **Route A**（SFZ 実録ドラム／ピアノ／ベース／ストリングス、128小節・任意BPM・テンポ変化、8バンドEQ、VCAコンプ、トランジェントシェイパー、Dynamic EQ、サイドチェイン、実測教会IR・FDNリバーブ、マルチバンドコンプ、True-Peakマキシマイザー、ERBマスキング解析、ブラウザ同期）と **Route B**（Windows C++ CLAP ホスト ＋ Surge XT 1.3.4 実機シンセ）を **`MUSE_AUDIO_BACKEND=hybrid`** として統合する。

C++ でミキサーやエフェクトを再実装するのではなく、**Surge XT トラックを C++ CLAP ホスト（新プロトコル v4）で 48 kHz ドライステムとして一括レンダリングし、そのまま Route A のチャンネルストリップ最上流へ合流させる**ことで、1曲の中で実録ドラム・生楽器・Surge XT 複数パート・M4 DSP・マスタリング・マスキング解析・ブラウザ実音試聴のすべてを同時に使えるようにする。

`main`（M5E 統合済み `ff00fe0` 以降）を起点に、**M6-1 → M6-2 → M6-3 → M6-4 → M6-5** の順で 1 件ずつ PR を作成する。既存の `web` および `clap` バックエンドの動作・テストはすべて維持する。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M6-1 — CLAP通信v4（任意BPM・128小節・余韻・CC/ベンド対応）** | `tools/native/`（C++ ホスト）と `clap-render.mjs` に通信 v4 を追加。120 BPM・8小節制限を解除し、テンポマップ積分フレーム変換・曲末リリース余韻・MIDI CC（CC1/CC11/CC64等）＆ピッチベンド送信に対応する。 | 120 BPM 以外のテンポ・8小節超の曲・サステインペダル（CC64）／ピッチベンド／モジュレーション（CC1）が実機 CLAP ホスト＋Surge XT で発音に反映される。v1〜v3 テストも全て維持。 |
| **M6-2 — Surge XT 16音色拡充 ＆ Route A フォールバック** | `surge.mjs` / `register-surge.mjs` の登録音色を 16 音色（Bass/Chords/Polysynth/Lead/Pad/Pluck/Seq/Keys/Brass）へ拡充し、`clap-catalog.mjs` で任意の有効な登録 `patchId` を許容する。`patch-catalog.js` に同名フォールバック音色を追加。 | Surge XT 実機で全16音色の発音と安定性を確認し、同じ `.muse.json` を Route A（Web / ブラウザUI）で開いてもエラーにならず対応カテゴリのフォールバック音色で鳴る。 |
| **M6-3 — `HybridBackend` 統合（Surge XT × SFZ × M4 DSP 合流）** | `MUSE_AUDIO_BACKEND=hybrid` を追加。CLAP トラックをドライステム化し、ローカル HTTP マウント経由（Base64 肥大化ゼロ）で Route A のチャンネルストリップ最上流へ注入。SFZ音源・M4 DSP・サイドチェイン・実測/FDNリバーブ・マキシマイザー・ERBマスキング解析を一体実行する。 | 1曲内で `sfz-acoustic-kit`（実録ドラム）＋ SFZ生楽器 ＋ Surge XT 複数トラックを混在させ、実録キック→Surgeベースのサイドチェイン、SurgeリードへのFDNリバーブ、ERBマスキング解析、24-bit WAV／FLAC／ステムZIP出力が通る。 |
| **M6-4 — ブラウザライブ同期でのハイブリッド実音プレビュー** | `hybrid` モードの `browser_preview_sync` で、`dev-server.mjs` のバイナリステム配信経由で開いているブラウザ画面へ CLAP プリレンダリング音声も同期し、ブラウザ再生で Surge XT 実音ミックスを試聴可能にする（ノート編集時は即座にフォールバック音源へ自動解除）。 | ローカルブラウザを開いた状態で `hybrid` MCP から `browser_preview_sync` を呼ぶと、16 MiB JSON 制限に引っかからずブラウザ側で Surge XT の実音ステムが再生・書き出しでき、ノート編集でライブ音源へ切り替わる。 |
| **M6-5 — フルバンド実曲デモ「Midnight Circuit」＆統合検証** | `npm run demo:hybrid` と `npm run test:hybrid` を追加。16小節・126 BPM で実録ドラム＋生楽器＋Surge XT 4パート＋サイドチェイン＋M4 DSP＋マスタリングを使う実曲を、MCP 閉ループ（マスキング＆帯域診断→ミックス補正→A/B比較→書き出し）で生成・検証する。 | 実機テストでマスター・全ステムの解析値と実 PCM の一致、マスキング／ピーク健全性（True Peak `≤ -1.0 dBTP`、目標 `-13 LUFS ±1 LU`）を自動検証する。 |

---

## Issue M6-1: CLAP 通信 v4 — 任意 BPM・フル尺（最大128小節）・余韻・MIDI CC／ピッチベンド対応

### 概要
現在 `120 BPM`・`4/4`・`1〜8小節`・ノートオン／オフのみに制限されているネイティブ CLAP レンダリングに **通信プロトコル v4** を追加し、最大 128 小節（余韻含む最大 10 分 = `48000 * 600` フレーム）・任意の BPM／テンポマップ／拍子・曲末のリリース余韻・MIDI コントローラ（CC1 モジュレーション、CC11 エクスプレッション、CC64 サステインペダル等）およびピッチベンドに対応させてください。

### やること
1. **Node 側イベントフレーム変換（`mcp/backends/clap-render.mjs`）**
   - 既存の `prepareClapRender`（v1〜v3 用）の互換性を保ちつつ、v4 プラン生成（例：`prepareClapRenderV4({ project, tailSeconds = 2.5, dryUnityStems = false })` またはオプション拡張）を追加する：
     - 時間変換は `src/core/timeline.js` の `secondsBetweenTicks(project, 0, tick)` を使って `Math.round(seconds * 48000)` で厳密なサンプルフレーム位置へ変換する（これにより任意の `initialBpm`・線形 `tempoMap`・`timeSignatures`・`swing` が C++ 側の複雑な再実装なしで正確にフレーム化される）。
     - 最大 `128` 小節、レンダリング総フレーム数は `Math.ceil((arrangementSeconds + tailSeconds) * 48000)`（上限 `48000 * 600` フレーム）とし、曲末ノートオフ後のシンセリリース余韻を `tailSeconds` 分収められるようにする。
     - クリップ内の `controllers` から以下の MIDI イベントを生成して `events` に時系列マージする（同フレームでは `off` → `cc` / `pitch` → `on` の安定順序）：
       - `cc0`〜`cc127`（特に `cc1`, `cc7`, `cc10`, `cc11`, `cc64`）：`{ frame, type: 'cc', controller, value }`（`0..127` 整数。レーンの `linear` / `bezier` 補間がある場合は適切な刻み、例：20ms = 960フレーム間隔等でサンプル化して滑らかに送る）
       - `pitch`（ピッチベンド `0..16383`、中心 `8192`）：`{ frame, type: 'pitch', value }`
     - 各ブロックまたはテンポ／拍子変更点に応じたトランスポート情報（`tempoSegments` またはブロック先頭用の `{ frame, bpm, numerator, denominator, beatPos, barStartBeat, barNumber }`、最低限 `initialBpm` と `initialTimeSignature` を正しく反映したトランスポート情報）を含める。
2. **C++ ホストのプロトコル v4 対応（`tools/native/render.h`, `host.cpp`, `render.cpp`）**
   - `version == 4` を追加（`version` 1, 2, 3 の既存仕様・エラーメッセージは 100% 維持すること）：
     - `version == 4` では `frames` を `1` 〜 `48000 * 600` の任意の正整数として受け付ける（`frames % 96000 == 0` 制約は v1〜v3 のみ適用）。
     - 各トラックはオプショナルな `preset`（指定時は `openPreset` で SHA-256 と Surge FXP ヘッダーを検証、未指定時は `reference-sine` 等のプリセットなし CLAP プラグインとして動作）を持てるようにする。
     - イベントリストを汎用化し、`clap_event_note_t`（`on` / `off`）に加えて **3 バイト MIDI イベント `clap_event_midi_t`**（`header.space_id = CLAP_CORE_EVENT_SPACE_ID`, `header.type = CLAP_EVENT_MIDI`, `port_index = 0`, CC は `{0xB0, controller, value}`, PitchBend は `{0xE0, lsb, msb}`）を混在送信できるようにする。MIDI イベントが含まれるトラックでは、対象プラグインのノート入力ポートが `CLAP_NOTE_DIALECT_MIDI` をサポートしていることを `checkPorts` で検証する。
     - `clap_event_transport_t` の `tempo`・`tsig_num`・`tsig_denom`・`song_pos_beats`・`song_pos_seconds` を固定 120 BPM ではなくプランから渡されたテンポ・拍子に基づいて計算する（Surge XT のテンポ同期 LFO / ディレイ / アルペジエータが曲の BPM に正確に同期する）。
3. **テストの追加**
   - `tests/clap-backend.test.mjs`: 128 BPM・16小節・テンポ変化・CC64/CC1/PitchBend 補間イベントの v4 プラン変換単体テスト。
   - `tests/native-clap.test.mjs` & `tests/surge.test.mjs`: `muse-clap-host.exe` を再ビルド手順（`tools/native/README.md`）に沿って更新し、実機 Surge XT で ① 96 BPM / 140 BPM・8小節超のレンダリング、② CC64 サステインペダルまたはピッチベンドによる明確な音響変化、③ 曲末ノートオフ後の `tailSeconds` 余韻出力を検証する。

### 受け入れ条件
- [ ] v1〜v3 の既存テスト（`test`, `test:native`, `test:surge`）がすべて無変更または完全互換でパスする。
- [ ] v4 で任意 BPM・最大 128 小節・余韻フレーム・CC／ピッチベンドが実機 Surge XT で動作する。

---

## Issue M6-2: Surge XT 16音色カタログ拡充と Route A ブラウザ試聴フォールバック音色の整備

### 概要
Surge XT 1.3.4 の登録プリセットを現在の 4 音色から **実戦的な 16 音色** に拡充し、同時に `ClapPatchResolver` が `native-patch-map.json` に登録された任意の有効な `patchId` を扱えるように汎用化してください。また、それらの `patchId` を含む `.muse.json` を Route A（Web / ブラウザ UI）で開いた際にも音楽的に自然な音で試聴できるよう、`src/core/patch-catalog.js` と `migrate-v1.js` にフォールバック音色定義を追加してください。

### やること
1. **Surge XT 1.3.4 標準登録音色の 16 音色への拡充（`tools/native/surge.mjs`）**
   - 既存の 4 音色（`synth-bass`, `synth-chords`, `synth-lead`, `synth-pad`）の ID とプリセット割り当ては後方互換のためそのまま維持し、新たに以下のカテゴリを網羅する計 16 音色を公式 1.3.4 ポータブル版の `patches_factory` から選定して SHA-256 固定で登録する：
     - **Bass（計3種）**: 既存 `synth-bass`（`Basses/Bass 1`）に加え、サブ／ディープ系（例：`synth-sub-bass` → `Basses/Deep End` 等）、アタック／プラックベース系（例：`synth-pluck-bass` → `Basses/Attacky` 等）
     - **Chords / Polysynth（計3種）**: 既存 `synth-chords`（`Chords/Maj-Min Saw`）に加え、ポリシンセ／アンセム系 2 種（例：`synth-poly` → `Polysynths/Anthemish 1` 等、`synth-stab`）
     - **Lead（計3種）**: 既存 `synth-lead`（`Leads/Butter`）に加え、ブライト／モノリード系 2 種
     - **Pad（計3種）**: 既存 `synth-pad`（`Pads/Bell Pad`）に加え、ウォームパッド／クワイア系 2 種
     - **Pluck / Arp（計2種）**: プラック 1 種（例：`synth-pluck` → `Plucks/Bell 1` 等）、アルペジオ／シーケンスまたはショートプラック 1 種（例：`synth-arp`）
     - **Keys / Brass（計2種）**: FM/エレピ系（`synth-epiano` → `Keys/DX EP` 等）、シンセブラス系（`synth-brass` → `Brass/Synth Brass 1` 等）
   - ※ 選定時は M5E-1 と同じく全 16 音色を実機プローブし、3 回連続レンダリングの Integrated LUFS 変動幅が `0.5 LU` 以下（ランダム暴れのない安定したパッチ）であることを確認して `docs/codex/milestone-5e-surge.md`（または `milestone-6-hybrid.md`）に実測値を記録すること。
2. **カスタム登録パッチの許容（`mcp/backends/clap-catalog.mjs`, `clap-render.mjs`）**
   - 固定配列 `surgeIds` に含まれる 4 音色しか許可しない制限を解除し、`native-patch-map.json`（`version: 2`）に正当なスキーマ（安全な `patchId` 文字列 `^[a-z0-9][a-z0-9_-]{0,63}$`、実在 `.clap` + SHA-256、Surge XT の場合は実在 `.fxp` + SHA-256）で登録されている任意の `patchId` を検索・検証・レンダリングできるようにする。
3. **Route A（Web / ブラウザ UI）側のフォールバック音色登録（`src/core/patch-catalog.js`, `src/core/migrate-v1.js`）**
   - 上記の `synth-*` 16 音色すべてを `routeAPatches` にも登録し、`migrateV2ToV1`（およびブラウザ再生）でそれぞれの音楽的キャラクターに近い内蔵シンセ／SFZ／WASM FM 設定（例：`synth-epiano` は `electric-piano` 系、`synth-brass` は `orchestral-brass` / `rock-funk-horns` 系、`synth-pad` は緩やかなアタック＋ユニゾン、`synth-sub-bass` はサイン／三角波ローパスベース等）へマッピングする。
   - これにより、Surge XT 未導入の環境や GitHub Pages 上のブラウザ UI で `.muse.json` を開いた場合でも、無音や単調な初期ノコギリ波にならず音楽的なアレンジ試聴が可能になる。
4. **テストの追加**
   - `tests/surge.test.mjs`: 16 音色の登録・検索・実機発音安定性検証（既存テストの `sounds.length` アサーションも 16 音色に合わせて更新、およびユーザー追加カスタムパッチ ID 1件の動作検証）。
   - `tests/migrate-v1-v2.test.mjs` または `tests/headless-render.test.mjs`: `synth-pad` / `synth-epiano` / `synth-sub-bass` 等を使った IR v2 を Route A でレンダリングした際に各フォールバック音色で正常発音することを検証。

### 受け入れ条件
- [ ] 全 16 音色が Surge XT 実機で安定発音し、IR v2 には引き続き `patchId` のみが保存される。
- [ ] Route A 単体でも全 16 音色の `patchId` がエラーなく音楽的なフォールバック音色でレンダリングできる。
- [ ] `npm test`, `npm run test:native`, `npm run test:surge` がすべてパスする。

---

## Issue M6-3: `HybridBackend` 統合（CLAP ドライステム × Route A ミキサー／SFZ／M4 DSP／マスキング解析の合流）

### 概要
`MUSE_AUDIO_BACKEND=hybrid` を新設し、1つのプロジェクト内で **CLAP 登録音源（Surge XT 等）と Route A 音源（SFZ 実録ドラム・グランドピアノ・エレキベース・ストリングス・WASM FM・内蔵音源・オーディオサンプル）を自由に混在**させ、全トラックに対して **8バンドEQ・M4 インサート（VCAコンプ / トランジェントシェイパー / Dynamic EQ）・サチュレーション/イメージャー・サイドチェインダッキング・実測教会IR／FDNリバーブ・ディレイ・マルチバンド・True-Peakマキシマイザー・ERBマスキング解析・全フォーマット書き出し（WAV 16/24/32f, FLAC, MP3, ステムZIP, MIDI）** を実行できるようにしてください。

### やること
1. **ローカル HTTP 経由のゼロ Base64 外部ステム注入機構（`tools/dev-server.mjs`, `src/audio/project-render.js`, `src/audio/render-engine.js`）**
   - 長尺・複数トラックの 48 kHz ステレオ WAV（数十 MB）を Playwright `page.evaluate` の JSON 引数（Base64）で送ると IPC ボトルネックになるため、`createDevServer(rootDir, options)` に一時ステムディレクトリ（またはメモリ／ファイルマップ）をループバック配信する読み取り専用ルート（例：`GET /__muse_stems/<token>/<file>.wav`、トークン一致かつループバック接続のみ許可）を追加する。
   - `project-render.js` の `renderProject` / `analyzeProject` がオプショナルな `externalStems`（`{ [trackId]: urlOrBuffer }`）を受け取れるようにする。
   - `externalStems[track.id]` が存在するトラックでは：
     - 内蔵音源／SFZ／WASM のノート発音（`scheduleTick` 内の当該トラック発音）をスキップする。
     - 代わりに、`fetch` + `decodeAudioData` したドライステレオ `AudioBuffer` を `AudioBufferSourceNode` で再生区間先頭オフセット（`firstTickSeconds`）から再生し、**チャンネルストリップ最上流のトラック入力（`track.vol` / `track.pan` / オートメーション / 8バンドEQ / M4 `routeEffects` / `QualityChain` / サイドチェイン `duck` / フォルダバス / リバーブ・ディレイセンドの手前）** へ接続する（※ CLAP 側ですでに MIDI CC1/CC11/PitchBend をレンダリング済みのため、チャンネルの `midi` サブグラフでの CC11 二重減衰が起きないよう `eqInput` の直前＝`trackInput` 出力から `eqInput` へクリーンに接続すること）。
     - **重要**：当該トラックの `notes` データ自体は保持されるため、**「`sfz-acoustic-kit` の実録キックで Surge XT のベースをサイドチェインダッキングする」** ことも、**「Surge XT のサブキックトラックで別トラックをサイドチェインダッキングする」** ことも、そのままサンプル精度で動作するようにする。
     - `'mix'`・`'stem'`・`'masking'` のすべてのルーティングで同じドライステムが再利用され、M4 インサート通過後のステム書き出しや `includeMasking: true` の ERB マスキング解析が正確に機能するようにする。
2. **`HybridPatchResolver` と `HybridBackend` の実装（`mcp/backends/hybrid.mjs`, `mcp/server-config.mjs`）**
   - `mcp/server-config.mjs`: `MUSE_AUDIO_BACKEND=hybrid`（Windows x64 必須）を追加。公開ツールスキーマは Route A と同じフル機能の `toolSchemas`（全フォーマット出力・`includeMasking`・DSP・バス・オートメーション全対応）を使用する。
   - `HybridPatchResolver`:
     - `ClapPatchResolver`（ローカル `native-patch-map.json` の登録パッチ。ファイル未作成や未設定時は空として扱うか明快なエラーを返す）と Route A の `PatchResolver`（SFZ 実録ドラム／ピアノ／ベース／弦、WASM FM、実測 IR 等）を統合して検索結果を返す。
     - 同一 `patchId`（`synth-bass`, `synth-pad` 等）が両方に存在する場合は **CLAP 登録パッチを優先** し、検索結果に `engine: "clap" | "web"`（任意メタ情報、IR v2 には保存しない）を含めて判別しやすくする。
   - `HybridBackend`:
     - `analyzeMix` / `renderExport` 呼び出し時、プロジェクト内の非ミュート `instrument` トラックのうち CLAP 登録パッチが割り当てられているトラックを抽出する。
     - 該当トラックが 1 本以上あれば、`muse-clap-host.exe`（通信 v4、**各トラック `trackGainDb: 0`, `pan: 0`, `inMix: false`, 個別 `stemPath` 指定** のユニティ・ドライ出力！）を **1回だけ起動** して全 CLAP トラックの 48 kHz ドライ WAV を一時フォルダへ生成する（トラックの `gainDb`・`pan`・ミュート／ソロ・EQ・コンプ・センド等は後段の Route A ミキサー側で一括処理するため二重適用にならない）。
     - CLAP トラックが 0 本の曲ではホストを起動せず、そのまま `WebHeadlessBackend` と同等に処理する。
     - 生成した一時ドライ WAV 群を `WebHeadlessBackend` のローカルサーバー経由で `analyzeProject` / `downloadRender` に渡して最終レンダリング・エンコード（WAV / FLAC / MP3 / ステムZIP）・音響解析を実行し、`finally` で一時ドライ WAV を確実に削除する。
3. **テストの追加**
   - `tests/clap-backend.test.mjs`（模擬ホスト使用、ブラウザ＋Node で常時実行可能）：模擬 CLAP ホストと `HybridBackend` を使い、CLAP トラック＋SFZ トラック混在時のゲイン／パン二重適用がないこと、M4 VCA コンプ・FDN リバーブ・サイドチェイン・ERB マスキング解析・ステム ZIP がすべて機能することを検証。
   - `tests/surge.test.mjs`（実機検証）：`MUSE_AUDIO_BACKEND=hybrid` の MCP サーバーで、`sfz-acoustic-kit`（実録ドラム）＋ `sfz-grand-piano` ＋ Surge XT（`synth-bass` + `synth-lead`）を混在させ、実録キック→Surge ベースのサイドチェインと `fdn-room` リバーブと `includeMasking: true` 解析、24-bit WAV ＆ FLAC 書き出しが通ることを実機検証。

### 受け入れ条件
- [ ] 1曲の中で SFZ 実録音源と Surge XT 実機音源を混在させ、全 M4 DSP・サイドチェイン・空間センド・マスタリング・ERB マスキング解析・全書き出し形式が動作する。
- [ ] トラックの `gainDb` や `pan` が CLAP と Route A で二重適用されない（単体テストで厳密にレベル検証すること）。
- [ ] `npm test`, `npm run test:native`, `npm run test:surge` がすべてパスする。

---

## Issue M6-4: ブラウザライブ同期（`browser_preview_sync`）でのハイブリッド実音プレビュー対応

### 概要
`MUSE_AUDIO_BACKEND=hybrid` で AI が曲を作っている際、開いているブラウザ DAW 画面（`http://localhost:3000`）に対して `browser_preview_sync` を呼ぶと、曲データ（ピアノロール・ミキサー・M4 エフェクト設定）だけでなく **CLAP（Surge XT）トラックのプリレンダリング済みドライ音声もブラウザへ同期** され、ブラウザの「▶ 再生」やブラウザからの WAV 書き出しでも **Surge XT の本物の音** がそのまま鳴るようにしてください。

### やること
1. **`tools/dev-server.mjs` へのプレビューステム一時配信ルート追加**
   - `POST /__muse_sync/push` の JSON 上限（16 MiB）を圧迫しないよう、ループバック限定のバイナリ音声キャッシュエンドポイント（例：`PUT /__muse_sync/stems/<sessionId>/<trackId>.wav` および `GET /__muse_sync/stems/<sessionId>/<trackId>.wav`、古いセッションは直近 1〜2 世代のみメモリまたは一時フォルダに保持して自動破棄、合計容量上限付き）を追加する。
2. **`HybridBackend` / MCP `browser_preview_sync` の連携（`mcp/tools/index.mjs`, `mcp/backends/hybrid.mjs`）**
   - `browser_preview_sync` 呼び出し時、まず開発サーバーに接続中のブラウザクライアントがいるか確認（またはクライアント 0 件なら無駄な CLAP レンダリングをスキップして `{ connected: false, clientCount: 0 }` を即返却！）する。
   - 接続中のブラウザタブが存在し、かつプロジェクトに CLAP トラックが含まれる場合、`HybridBackend` で CLAP トラックのドライ WAV をレンダリングして `/__muse_sync/stems/...` に登録し、SSE `sync` ペイロードに `{ project, play, seekBar, externalStemUrls: { [trackId]: '/__muse_sync/stems/...' } }` を含めて配信する。
3. **ブラウザ UI でのプリレンダリングステム再生と編集時自動フォールバック（`src/main.js` / `src/audio/render-engine.js`）**
   - ブラウザが `externalStemUrls` 付きの同期を受け取ったら、各 WAV を `fetch` + `decodeAudioData` して対象トラックの `externalStemBuffer` として保持し、ライブ再生・ループ再生・シーク再生・ブラウザ書き出しでその実音バッファをチャンネルストリップ（EQ / M4 エフェクト / パン / フェーダー / サイドチェイン / センドの手前）へ流す。
   - ミキサー操作（音量・パン・EQ・M4 コンプ／Dynamic EQ・センドリバーブ・マスタリング変更）はドライステムの後段にあるため、**再レンダリングなしでブラウザ上からリアルタイムに Surge XT の音をミックス調整できる！**
   - ユーザーがブラウザ上でそのトラックの**ノート・ピッチ・音色パッチ自体を編集した場合**は、古い `externalStemBuffer` を自動クリアして即座に Route A フォールバック音源でのリアルタイム発音へ切り替える（次回 MCP から `browser_preview_sync` が来たら再び最新 Surge XT 実音に更新される）。
4. **テストの追加**
   - `tests/headless-render.test.mjs`（模擬 CLAP ホスト＋実ブラウザタブ E2E）：開いている `index.html` に対して `HybridBackend` 構成の MCP から `browser_preview_sync` を呼ぶと、ブラウザ側のトラックが CLAP 実音ステムで再生・WAV 出力され、ブラウザ UI でミキサー EQ/ゲインを変えると実音に反映され、ピアノロールでノートを追加するとフォールバック音源へ自動切替されることを検証する。

### 受け入れ条件
- [ ] ブラウザタブ未接続時は余分な CLAP レンダリングを行わず即座に `{ connected: false }` を返す。
- [ ] ブラウザタブ接続時は 16 MiB JSON 制限に抵触せず Surge XT 実音ステムがブラウザで鳴り、ミックス調整とノート編集時フォールバック切替が動作する。
- [ ] `npm test`, `npm run test:native`, `npm run test:surge` がすべてパスする。

---

## Issue M6-5: フルバンド実曲ショーケース「Midnight Circuit」とハイブリッド Closed-Loop 統合検証

### 概要
Milestone 6 の集大成として、**実録 SFZ ドラム＋実録生楽器＋Surge XT 複数パート＋M4 ミックス／マスタリング DSP＋ERB マスキング診断ループ** をフル活用した 16 小節（Intro 4小節 → Build 4小節 → Chorus/Drop 8小節）・126 BPM の実曲ショーケース **「Midnight Circuit」** を実装し、`npm run demo:hybrid` および `npm run test:hybrid` で検証できるようにしてください。

### やること
1. **フルバンド実曲デモスクリプト（`tools/native/midnight-circuit.mjs` & `package.json` の `"demo:hybrid"`）**
   - `MUSE_AUDIO_BACKEND=hybrid` と同じ `HybridBackend` ＋ MCP ツールハンドラ（`toolSchemas`）を通し、以下の 6 トラック・16 小節（126 BPM、4/4、F#m または Am キー、コード進行・セクションマーカー付き）の楽曲を構築する：
     1. **Drums (`sfz-acoustic-kit`)**: キック・スネア・開閉ハイハット（チョーク＆ラウンドロビン）・タムフィル。インサートに `transient-shaper` と `vca-compressor` を適用。
     2. **Synth Bass (`Surge XT` ベースパッチ)**: グルーヴ感のあるベースライン。**実録ドラムのキックからのサイドチェインダッキング** とローエンド EQ を適用。
     3. **Grand Piano (`sfz-grand-piano`)**: Intro〜Chorus のコードバッキング（`cc64` サステインペダル付き、ローカット EQ でベース帯域を整理）。
     4. **Strings (`sfz-strings-ensemble`)**: Build〜Chorus で広がるサステインコードレイヤー（`openair-patrington` または `fdn-room` リバーブへセンド）。
     5. **Synth Chords / Pluck (`Surge XT` ポリシンセまたはプラックパッチ)**: リズミックなシンセバッキング（`dynamic-eq` でリード帯域の被りを動的カット）。
     6. **Synth Lead (`Surge XT` リードパッチ)**: サビの主旋律（`cc1` モジュレーションまたはピッチベンド表現＋BPM同期ディレイ＆リバーブセンド）。
   - **AI Closed-Loop ミックス＆マスタリング手順の実演**:
     1. 初期ラフミックス状態で `project_manage (snapshot)` を作成し、`audio_analyze_mix({ includeStems: true, includeMasking: true })` を実行。
     2. 各ステムの測定 LUFS / True Peak と ERB マスキング候補をもとに、`mixer_set_channel`（ゲインバランス・EQ ローカット・Dynamic EQ・サイドチェイン深さ）と `master_set_chain`（4x サチュレーション、M/S イメージャー、マルチバンドコンプ、True-Peak マキシマイザー天井 `-1.0 dBTP`）を適用して、マスター統合ラウドネスを **`-13.0 LUFS` 前後（商用ストリーミング基準）** に追い込む。
     3. 仕上げ後のプロジェクト（`.muse.json`）、調整前後比較（`-comparison.json`）、最終解析レポート（`-analysis.json`）、24-bit/48kHz マスター WAV（`.wav`）、24-bit FLAC（`.flac`）、全6トラックのステム ZIP（`-stems.zip`）を `.tmp/Midnight-Circuit/`（または引数指定先、上書き禁止）へ出力する。
2. **実機統合テスト（`tests/hybrid.test.mjs` & `package.json` の `"test:hybrid"`）**
   - MCP stdio 子プロセス（`MUSE_AUDIO_BACKEND=hybrid`）経由で `createMidnightCircuit` を実行し、以下を検証する：
     - `.muse.json` が `validateProjectV2` を通過し、ネイティブパスや SHA-256 を一切含まないポータブルな IR v2 であること。
     - 16 小節（126 BPM）＋リバーブ余韻の 48 kHz 24-bit マスター WAV・FLAC・6本すべてのステム WAV が生成され、無音トラックや NaN/クリップがないこと。
     - マスター実 PCM の再計測値が Integrated LUFS `-13.0 ± 1.2 LU`、True Peak `≤ -0.95 dBTP`（マキシマイザー制御下）、ステレオ位相相関 `> 0.3`（モノラル互換性良好）に収まり、レポート値との差が `0.5 LU` 未満であること。
3. **ドキュメント総仕上げ（`README.md`, `docs/architecture.md`, `docs/mcp-protocol.md`）**
   - `MUSE_AUDIO_BACKEND=hybrid` の設定方法、`npm run demo:hybrid` / `npm run test:hybrid` の実行手順、および Route A / Route B / Hybrid の使い分け表を簡潔に追記する。

### 受け入れ条件
- [ ] `npm test`, `npm run test:native`, `npm run test:surge`, `npm run test:hybrid` の全 4 スイートがすべてパスする。
- [ ] `node --check src/main.js` がパスし、`src/` 配下のゼロビルド ESM・レイヤー境界規約が 100% 維持されている。
