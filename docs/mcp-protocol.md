# `muse-daw-mcp` プロトコル ＆ 客観音響解析仕様書

## 1. 概要

`muse-daw-mcp` は、AI エージェントが DOM 操作や生 JSON 全体の書き換えを行わずに、`muse-daw` の楽曲構造・打ち込み・音色・ミキシング・オフラインレンダリング・音響解析を精密に扱うための Model Context Protocol (MCP) サーバー仕様です（Milestone 2 で実装）。

- **内部時間基準**: `960 PPQN`（4/4拍子 1小節 = `3840 ticks`、16分音符 = `240 ticks`）。ただし AI が直感的に指定できるよう、`clip_write` 等では `{ bar, beat, durationBeats }` 形式と生 `tick` 形式の両方を受け付けます。
- **バックエンド選択** — 起動時に `MUSE_AUDIO_BACKEND` が未指定または `web` なら、従来の Route A（ヘッドレス Chromium）を使います。`clap` は Windows x64 と x64 版 Node.js でのみ有効です。未知の値や非対応環境では起動に失敗します。

### Hybrid モード

Windows x64、x64 版 Node.js、Chromium と [CLAP の専用登録](codex/milestone-5e-surge.md) を用意し、MCP サーバーに `MUSE_AUDIO_BACKEND=hybrid` を設定します。[使い分けと実行例](../README.md#hybrid-で実録楽器と-surge-xt-をミックスする)の `npm run test:hybrid` は標準入出力での実機テスト、`npm run demo:hybrid` は成果物の保存に使います。

- 公開ツールと出力形式は `web` と同じです。`catalog_search_sounds` の各項目に `engine`（`clap` または `web`）を返します。登録が重複する場合は CLAP を優先します。プロジェクトには抽象的な `patchId` のみを指定します。
- `instrument.params.macro1`〜`macro8` と同名の `automation_write` は 0〜1。step、linear、bezier に対応し、連続区間は20 ms刻みで送信します。割り当てはプリセット依存です。Web代替音色は静的なmacro1をカットオフ、macro2をリリースに反映します。
- 1曲に複数の登録音源バイナリを混在でき、CLAPは合計最大32トラック、128小節、余韻込み600秒までです。未登録の楽器は Web で解決します。登録済みファイルのハッシュ不一致はエラーです。
- 通信v5のドライステムはセッション内で再利用します。ミックス変更のみの解析、比較、同期、書き出しではキャッシュにある音源を再起動しません。`npm run demo:skyline` で一連の操作を確認できます。
- `npm run dev` で開いたタブがあれば、`browser_preview_sync` はドライWAVを別送し、SSEにはプロジェクトと `externalStemUrls` を渡します。未接続ならホストを起動せず `{ "connected": false, "clientCount": 0 }` を返します。開発サーバーはループバック限定で直近2世代、合計512 MiBまで保持します。
- ブラウザ上では音量やEQを変更しても実音を保ちます。ノート、ピッチ、音色の変更で該当トラックを代替音源に切り替えます。次の同期で新しい音声を取得します。同期したWAVや一時URLをプロジェクトに保存することはありません。

### Route B の試験モード

[CLAP の導入手順](../tools/native/README.md)を参照してください。下記のツール一覧は既定の Route A を基準にしています。`clap` の場合は同じツール名を維持し、`tools/list` に次の制限を反映します。

- `catalog_search_sounds` はローカルに登録された `basic-sine` や [Surge XT の16音色](codex/milestone-5e-surge.md)、独自の登録音色を返します。`track_configure` の `instrument.patchId` で選択します。音源とプリセットはレンダリングごとに照合し、パスやハッシュは IR v2 やツール引数に含めません。
- 1曲で使える CLAP バイナリは1つです。Surge XT の場合はトラックごとに登録プリセットを選べます。未登録音色、試験音源との混在、追加パラメータはレンダリング時にエラーになります。外部音源では解析と書き出しで発音にばらつきが生じるため、A/B 比較では同じ登録のまま複数回測った変動幅も考慮してください。
- `audio_export` の音声形式は `wav24_48k` のみです。従来の120 BPM、4/4、1〜8小節のノートだけの曲は通信v1〜v3で従来の長さを保ちます。拡張条件ではv4に切り替え、テンポ・拍子変更、スウィング、CCとベンド、最大128小節、末尾2.5秒の余韻を含め最大600秒まで対応します。9本以上、マクロ指定時、またはゼロ以外のノート別調律指定時は通信v5を使用します。単一バイナリの1〜32本の楽器トラックの全曲出力と標準 MIDI を扱います。DSP、バス、ミキサーオートメーションは非対応です。
- `mixer_set_channel` の固定ゲイン、パン（−1〜1）、ミュート、ソロを反映します。ソロ指定が1本でもあれば、マスターに含めるのはミュートされていないソロトラックだけです。該当トラックがなければ無音です。
- `audio_export` に `stems: true` と `format: "wav24_48k"` を指定すると、マスターを除くステムの ZIP を作り、応答の `stems` に `trackId` と `name` の一覧を返します。全トラックがミュートの場合は ZIP を作らずエラーを返します。
- `audio_analyze_mix` は上記の条件で全曲を一時 WAV に書き出し、24-bit 量子化後のマスターを第3節の形式で計測します。`startBar` と `endBar` は1始まりで両端を含み、省略時はそれぞれ先頭と末尾です。前小節からの持続音を含めて指定区間を切り出し、検出位置は区間先頭を基準に返します。一時 WAV は解析後に削除します。
- `includeStems: true` ではマスターと同じ区間のステム指標も返します。ZIP と個別解析はソロに関係なく非ミュートのトラックをプロジェクト順で扱い、トラックゲインとパンを反映したマスターゲイン適用前の音を使います。省略時・`false`・全ミュート時は `stems: []` です。`includeMasking: true` は非対応です。無音などで計測できないレベルは JSON では `null` です。
- `audio_ab_compare` はスナップショットと現在の曲を順に CLAP で計測します。既定では両方に存在する小節を対象とし、指定範囲がどちらかの曲を超える場合はエラーになります。`delta` は現在値からスナップショットの値を引いた差です。比較には現在登録されている同じ音源を使ってください。
- 未対応の操作やホストの失敗はツールエラーとして返り、同じセッションで編集や再試行ができます。`browser_preview_sync` の試聴にはブラウザの Route A が使われます。

---

## 2. MCP ツールセット（Web / Hybrid 37件、CLAP 27件）

### 2.1 プロジェクト・楽曲構成（Project & Arrangement）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `project_manage` | `action: "create" \| "load" \| "save" \| "snapshot" \| "restore"`, `path?`, `snapshotId?` | プロジェクトの新規作成・読込（V1/V2自動判別）・保存、ミックスA/B比較用スナップショット管理 |
| `project_get_overview` | `includeBarSummary?: boolean` | ノート全件を除外した軽量サマリ（BPM、拍子、キー、セクション一覧、コード進行、トラック一覧・パッチID・ミックス値・小節別発音密度） |
| `arrangement_set_structure` | `totalBars?`, `initialBpm?`, `tempoMap?`, `initialKey?`, `modulations?`, `sections?`, `chords?` | 曲全体の骨格・テンポ変化・転調・コードトラックを一括更新 |

### 2.2 音源カタログ・トラック設定（Sound & Tracks）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `catalog_search_sounds` | `query?`, `category?`, `kind?: "instrument" \| "drum" \| "ir"` | 利用可能な `patchId`（内蔵音源・SFZマルチサンプル・WASM音源・実録リバーブIR）と調整可能パラメータ一覧を検索 |
| `track_configure` | `trackId?`, `action: "add" \| "update" \| "remove"`, `name?`, `kind?`, `role?`, `outputBusId?`, `instrument?` | トラック作成・更新・削除、音楽的役割（`kick`, `sub_bass`, `lead` 等）と抽象 `instrument` パッチの割り当て |

### 2.3 作曲・表現・オートメーション（Composition & Expression）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `clip_read` | `trackId`, `startBar`, `endBar` | 指定小節範囲のノート・CC（サステインペダル CC64・ピッチベンド・モジュレーション等）を取得 |
| `clip_write` | `trackId`, `startBar`, `endBar`, `mode: "replace_range" \| "merge"`, `notes`, `controllers?`, `humanize?` | 指定小節範囲へノートとCCを書き込み。`tick`（960 PPQN）または `{ bar, beat, durationBeats }` 指定に対応 |
| `automation_write` | `targetId`, `param`, `points`, `clearRange?` | トラック／バス／マスターの連続オートメーション（step / linear / bezier）を設定 |
| `project_batch_edit` | `operations: Operation[]` | 複数トラックへの打ち込みやミックス変更を1トランザクション（1 Undo単位）でアトミック実行 |

### 2.4 ミキシング・マスタリング（Mixing & Mastering）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `bus_configure` | `busId?`, `kind: "group" \| "aux"`, `name`, `gainDb?`, `pan?`, `inserts?` | グループバス（Drum Bus 等）およびセンドエフェクトバス（リバーブ／ディレイ）の構成 |
| `mixer_set_channel` | `trackId`, `gainDb?`, `pan?`, `mute?`, `solo?`, `eq?`, `inserts?`, `sends?`, `sidechain?` | チャンネルストリップ一式（8バンドEQ、コンプ、歪み/空間インサート、センド、サイドチェイン）の設定 |
| `master_set_chain` | `gainDb?`, `quality?`, `eq?`, `multiband?`, `maximizer?` | マスターバス（オーバーサンプリング、サチュレーション、M/Sイメージャー、最大8バンドEQ、3バンドマルチバンド、True-Peakマキシマイザー）の設定 |

`mixer_set_channel` の `inserts` に `{ "id": "comp", "type": "vca-compressor", "enabled": true, "params": { "thresholdDb": -18, "ratio": 4 } }` を渡すと、トラックにVCAコンプを適用します。指定できるパラメータは `thresholdDb`（−60〜0 dBFS、既定 −18）、`ratio`（1〜20、既定4）、`kneeDb`（0〜24 dB、既定6）、`attackMs`（0.1〜100 ms、既定10）、`releaseMs`（10〜1000 ms、既定120）、`makeupDb`（−12〜24 dB、既定0）、`driveDb`（0〜12 dB、既定0）です。設定はIR v2に保存され、MCPの解析と書き出しで使われます。`inserts` を更新するときは保持したいインサートも配列に含めます。

`type: "transient-shaper"` は発音直後を `attackDb`、減衰部を `sustainDb` で増減します。両方とも範囲は −12〜12 dB、既定値は 0 dB です。

グループの `bus_configure` では `inserts` に `vca-compressor`、`transient-shaper`、`dynamic-eq` を並べ、`track_configure` の `outputBusId` で子トラックを指定します。`sfz-acoustic-kit` の10ピースに対応する11音はカタログの `notes` で確認できます。短い実測残響にはauxのリバーブで `preset: "openair-rymer"` を指定します。

`bus_configure` で `kind: "aux"` を選び、`inserts` に `{ "id": "room", "type": "reverb", "enabled": true, "preset": "fdn-room" }` を設定すると、共有リバーブにFDNを使用します。調整値は `decaySec`（0.2〜8 秒、既定1.6）、`dampingHz`（1000〜12000 Hz、既定6000）、`preDelayMs`（0〜120 ms、既定20）です。既存のトラックセンドで残響を加え、バスの `gainDb` と `mute` で戻りを調整します。

`type: "dynamic-eq"` は1バンドの動的ピーキングカットです。調整値は `frequencyHz`（20〜18000 Hz、既定250）、`q`（0.2〜12、既定1.4）、`thresholdDb`（−60〜0 dBFS、既定−24）、`maxCutDb`（0〜18 dB、既定6）、`attackMs`（0.1〜100 ms、既定10）、`releaseMs`（10〜1000 ms、既定120）です。

### 2.5 レンダリング・客観音響解析（Render & Objective Ear）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `audio_detect_tempo` | `path` / `assetId`, `alignClip?`, `applyToTransport?`, `applyMeter?`, `dryRun?` | 拍位置とテンポを推定 |
| `audio_separate_stems` | `path` / `assetId`, `mode?`, `startBar?`, `dryRun?` | 位相整合ステムを生成 |
| `audio_analyze_mix` | `includeDelivery?`, `startBar?`, `endBar?`, `includeStems?: boolean`, `includeMasking?: boolean`, `includeSections?: boolean` | マスターとステムの音響指標を返し、指定時は帯域が重なる区間も報告 |
| `audio_ab_compare` | `baselineSnapshotId`, `startBar?`, `endBar?` | スナップショット時点の音響計測値と現在値の差分（LUFS変化、帯域別エネルギー差、ダイナミクス変化）を返却 |
| `midi_import` | `path`, `targetTrackId?`, `startBar?`, `mode?`, `importTransport?`, `importHarmony?`, `transposeSemitones?` | Format 0/1（4 MiB 以下）を960 PPQNに変換。既定は append_tracks。対象指定時は merge または replace_range。拍子変更は小節境界に対応 |
| `clip_transform` | `trackId`, `startBar`, `endBar`, `targetStartBar?`, `repeatCount?`, `mode?`, `transposeSemitones?`, `velocityScale?`, `velocityOffset?`, `quantizeGridBeats?`, `quantizeStrength?` | MIDI・CC・音声を1〜64回複製・変換。バッチ対応 |
| `audio_auto_master` | `profile?`, `targetLufs?`, `ceilingDbtp?`, `referencePath?`, `toneMatchStrength?`, `sideHighpassHz?`, `startBar?`, `endBar?` | web/hybrid のマスター設定を最大5回の測定で調整 |
| `audio_compare_reference` | `referencePath`, `startBar?`, `endBar?`, `maxSeconds?` | ローカル WAV/FLAC 基準音源を保存せずに解析し、LUFS 正規化後の 7 帯域スペクトル差分・LRA 差・Crest 差・低域サイド／位相相関差を返却 |
| `audio_clip_write` | `trackId`, `path`, `startBar`, `beat?`, `assetId?`, `durationBeats?`, `audioOffsetSec?`, `reverse?`, `pitchCents?`, `pan?`, `gainDb?`, `fadeInSec?`, `fadeOutSec?`, `mode?` | web/hybrid の audio トラックに WAV/FLAC を配置 |
| `audio_export` | `outputPath`, `format: "wav16" \| "wav24_48k" \| "wav32f" \| "flac24" \| "mp3" \| "midi"`, `stems?: boolean`, `includeReturns?: boolean`, `stemMode?: "tracks" \| "buses"`, `dither?: boolean`, `startBar?`, `endBar?` | マスター音声・ステムZIP・標準MIDIファイルを書き出し |
| `browser_preview_sync` | `play?: boolean`, `seekBar?: number` | 開いているブラウザ DAW 画面へ編集状態をリアルタイム反映（任意接続時） |

`npm run dev` でローカルのDAWを開いている間、`browser_preview_sync` は現在のIR v2を接続中の全タブに反映します。反映前のプロジェクトはUndoで復元できます。`seekBar` は1始まりで、`play: true` は再生、`play: false` は停止です。自動再生が保留された場合はブラウザ上の再生ボタンから続けられます。

戻り値は `{ connected, clientCount }` です。`MUSE_DEV_SERVER_URL` でMCP側のループバック接続先を指定でき、既定は `http://127.0.0.1:3000` です。開発サーバーや接続中のタブがない場合は `{ connected: false, clientCount: 0 }` を返します。

---

## 3. `audio_analyze_mix` 客観音響解析レポート仕様

初期フェーズ（Milestone 1〜3）では、偽陽性によって AI のミックス判断を誤らせるヒューリスティックなマスキング警告を含めず、**物理的・標準規格的に確定した客観計測値**のみを返します。

```json
{
  "range": {
    "startBar": 1,
    "endBar": 16,
    "sampleRate": 48000,
    "durationSec": 32.0
  },
  "master": {
    "integratedLufs": -12.3,
    "lraLu": 5.8,
    "shortTermMaxLufs": -10.4,
    "truePeakDbtp": -1.02,
    "samplePeakDbfs": -1.08,
    "rmsDbfs": -13.9,
    "crestFactorDb": 12.82,
    "dcOffsetDb": -96.4,
    "stereo": {
      "phaseCorrelation": 0.78,
      "lowBandSideDbfs": -34.2
    },
    "bandRmsDbfs": {
      "sub_20_60": -19.4,
      "bass_60_150": -15.8,
      "lowMid_150_400": -18.9,
      "mid_400_2k": -17.2,
      "presence_2k_6k": -19.6,
      "brilliance_6k_12k": -23.1,
      "air_12k_20k": -31.0
    },
    "findings": []
  },
  "stems": [
    {
      "trackId": "trk_drums",
      "name": "ドラム",
      "role": "rhythm_drums",
      "integratedLufs": -15.6,
      "truePeakDbtp": -2.4,
      "crestFactorDb": 16.1,
      "bandRmsDbfs": {
        "sub_20_60": -21.0,
        "bass_60_150": -18.2,
        "lowMid_150_400": -24.5,
        "mid_400_2k": -22.1,
        "presence_2k_6k": -23.0,
        "brilliance_6k_12k": -24.2,
        "air_12k_20k": -29.8
      }
    }
  ]
}
```

### 診断位置と音量

`master.findings` と `stems[].findings` は既存のフレーム番号に加え、曲頭を基準とする1始まりの `startBar`、`startBeat`、`endBar` を返します。拍は小数を含みます。ピークには最大振幅位置の `peakBar` と `peakBeat`、peak・dc・quiet-track には `valueDb` も付きます。指定範囲の先頭、テンポランプ、拍子変更を反映します。

### 周波数マスキング候補（M4）

`master.lraLu` は[EBU Tech 3342](https://tech.ebu.ch/docs/tech/tech3342.pdf)のラウドネスレンジ（LU）です。3秒のK特性窓を100 msずつ進め、−70 LUFSと相対−20 LUのゲートを通した後、95パーセンタイルと10パーセンタイルの差を求めます。有効窓が2個未満なら `null` です。

`includeSections: true` のときだけ `sections` を返します。追加のレンダーは行いません。指定範囲に重なるセクションを実測小節で切り取り、曲末の余韻を除きます。各要素は `id`、`name`、`startBar`、`endBar`、`durationSec`、`integratedLufs`、`shortTermMaxLufs`、`truePeakDbtp`、`samplePeakDbfs`、`rmsDbfs`、`crestFactorDb`、`bandRmsDbfs` です。該当区間がなければ空配列です。

`includeMasking: true` で `masking: { windowMs: 100, hopMs: 50, findings: [...] }` が応答に加わります。既定値は `false` です。各候補には `tracks`（2トラックのID、名前、役割）、`lowHz`、`highHz`、`startSec`、`endSec`、`score`（0〜1）が含まれます。秒数は要求範囲の開始小節からの経過時間です。

インサート後・共有FX前の発音中のトラックを比較します。各ERB帯域で両トラックが −48 dBFS以上かつ各フレームの最大帯域から20 dB以内にあり、帯域パワーの重複度が0.5以上で3窓続いた区間を候補とします。曲の範囲内でスコアの高い順に最大10件を返します。ミックス設定の判断に使う診断で、EQや音量の変更は手動または別のMCP編集操作で行います。

### M8 の音源・録音・EQ

`npm run clap:register` で検査した音源は、検索結果の `parameters.macro1` などに `label`、正規化した `default`、`min`、`max` を返します。割当がない場合は空オブジェクト、旧マップでは項目を省略します。`clip_write` のノートには `detuneCents`（−1200〜1200）を指定できます。実録ギターとブラスのIDは `sfz-acoustic-guitar` と `sfz-brass-ensemble` です。

`track_configure` で `kind: "audio"` のトラックを追加し、返されたIDで `audio_clip_write` を呼びます。

```json
{"trackId":"track-1","path":"recordings/vocal.wav","startBar":3,"beat":2,"audioOffsetSec":0.25,"gainDb":-6,"fadeInSec":0.05,"fadeOutSec":0.2}
```

モノまたはステレオのWAV/FLACを128 MiBまで指定できます。長さの既定値は素材の残り時間と曲末のうち早い方です。`replace_range` は重なるクリップを置換し、`merge` は重ねます。結果は `clipId`、`assetId`、`startTick`、`durationTicks` です。リポジトリ内の `assets/` は相対パスで再読込でき、外部素材の `muse-asset://` は同一セッションで解決できます。別セッションでは同じ素材を同じ配置条件で再登録してください。

`master_set_chain` のEQは例えば `{"eq":{"enabled":true,"bands":[{"type":"highpass","freqHz":28,"q":0.707,"gainDb":0}]}}` と指定します。トラックと同じバンド形式で最大8段です。無効時は全段をバイパスします。実曲の一連の呼び出しは `npm run demo:meridian` で確認できます。

### 自動マスタリングとバスステム（Web / Hybrid）

`audio_auto_master` は指定小節範囲のマスターを測定し、目標 −24〜−6 LUFS（既定 −13）、True Peak 上限 −6〜−0.1 dBTP（既定 −1）に合わせます。`referencePath` にローカル WAV/FLAC を指定すると、音量を正規化した7帯域差分から90、320、2500、9000 Hzの広帯域EQを生成します。`toneMatchStrength` は0〜1（既定0.5）、`sideHighpassHz` は20〜300 Hzです。基準ファイルのパスは保存しません。

目標との差が0.3 LU以内で上限の超過が0.05 dB以内なら、変更を履歴1件にまとめ、測定値 `before` / `after`、確定設定 `master`、調整回数 `iterations` を返します。無音、測定失敗、未収束時はセッションを変更しません。

`audio_export` の `stems: true` に `stemMode: "buses"` を加えると、グループのインサート・EQ・音量・パン・オートメーション適用後、マスター処理前のステレオ音声と、グループ未所属の直結トラックを同じ長さでZIPに収めます。既定の `"tracks"` は個別トラックを出力します。

### プリフェーダーとリターン

`mixer_set_channel` の `sends[].preFader: true` はトラック音量・パンの前で分岐します。`master_set_chain.inserts` は EQ 後に記載順で処理され、Hybrid では Web DSP と CLAP FX を交互に配置できます。`audio_export` で `stems: true, stemMode: "buses", includeReturns: true` を指定すると、グループと直結トラックに加えて有効なリバーブとディレイの戻り音を個別収録します。

### M11-4 — Sampler and external keys

Web and Hybrid `sampler_configure({trackId, zones})` assigns a user-sampler in one undo step. Supply a WAV/FLAC path per zone with optional rootPitch, pitch and velocity ranges, gainDb, pan, tuneCents, attackMs, releaseMs, offsetSec, loopStartSec, loopEndSec and oneShot. Paths stay in the session. Projects reference audio by asset ID and portable URI. Keep the original files available for rendering and preview.

Hybrid clap-fx inserts may use `sidechainSourceId` to feed a dry track or pre-fader group into stereo input 1 via host v8. The key participates in the FX cache. Feedback routes are invalid.

### M11-5 — 自動ミックスとステム指標

`audio_analyze_mix` の `includeStems: true` は各ステムの `lraLu`、`stereo.phaseCorrelation`、`stereo.lowBandSideDbfs` を同じ PCM から算出します。測定できない値は JSON で `null` です。

Web / Hybrid の `audio_auto_mix` は明示的に呼び出す編集ツールです。任意の `startBar`、`endBar` で測定区間を指定できます。編集はプロジェクト全体のチャンネルに反映されます。

- `balanceRoles` はロールごとの相対音量を最大 ±9 dB 補正します。全体のゲインはマスター処理前のピークが `targetHeadroomDbtp`（−18〜−3、既定 −6）に近づくよう調整します。音量オートメーションやプリフェーダーの戻り音があると目標に届かない場合があります。
- `autoHighpass` は低域を担う楽器を除いてハイパスを設定します。既存の他のバンドを残し、8 バンドを超える場合は追加しません。
- `unmask` は ERB 解析を行い、優先度の低い側に動的 EQ を設定します。`maxDynamicEqTracks` は 0〜16、既定 4 です。上記の真偽値はすべて既定で有効です。通常の解析は引き続きマスキング検出を既定で無効とし、編集を行いません。

戻り値はマスター指標 `before` / `after`、変更したチャンネル設定 `adjustments`、検出件数 `maskingBeforeCount` / `maskingAfterCount` です。無音や測定失敗時は変更されません。成功時の編集は 1 回の Undo で取り消せます。

### M12-1 — 演奏表現

`clip_write` の controllers.cc64 は 64 以上で踏み込み、64 未満で解放します。ノートの articulation で楽器の既定奏法を上書きできます。`sampler_configure` では group / offBy で開閉ハイハットの消音関係を、seqLength / seqPosition で同じ音の交互発音順を設定します。

### M12-2 — 和声と生成

`clip_generate` は trackId、startBar、endBar、pattern（chords / arpeggio / bassline / drums）を指定します。転調と拍子変更に従い、960 PPQN のノートを生成します。chords は voicing、rhythm、strumTicks、sustainPedal、arpeggio は direction、rateBeats、octaves、gatePct、bassline と drums は style に対応します。mode は replace_range または merge です。project_batch_edit でも利用できます。

`harmony_analyze` は startBar、endBar、trackIds を任意指定し、音域、スケールとコード構成音の割合、短9度とスケール外の持続音候補を最大50件返します。プロジェクトは変更しません。

### M12-3 — エフェクトとオートメーション

トラック、グループ、マスターで `stereo-chorus`（rateHz、depthMs、delayMs、feedbackPct、widthPct、mixPct）と `saturator`（driveDb、bias、toneHz、outputDb、mixPct）を使用できます。Hybrid では複数のトラックから同じ Aux の `clap-fx` へ送り、sidechainSourceId で外部キーを指定できます。

`automation_write` の param には EQ の `eq:0:freqHz`（バンド番号 0〜7、freqHz / gainDb / q）、インサート ID を含む `fx:warm:mixPct` などの Web FX パラメーター、音源の macro1〜macro8（0〜1）を指定できます。

### M12-4 — 保存とリサンプリング

`project_manage` の save / load は JSON と `.musepack.zip` を拡張子で判別します。通常保存は `Song.muse.json` と隣の `Song.assets/` に素材を分けます。`bundleAssets: false` は JSON のみです。Musepack は `project.muse.json` と `assets/<sha256>.wav` または `.flac` を含み、最大256エントリ、圧縮前後とも512 MiB以内です。CRC と素材の SHA-256 を検証し、ローカルパスを IR に保存しません。

Web / Hybrid の `track_bounce` に sourceId と任意の startBar / endBar を渡すと、マスター前の音を48 kHz・24-bitで再録します。mode は post_fader、pre_fader、またはトラック専用の dry です。targetTrackId を省略すると新規 Audio トラックになります。targetStartBar、insertMode、name、muteSource を指定でき、追加とミュートを一括で取り消せます。戻り値の assetId は `audio_clip_write` で path の代わりに使えます。

### M12-5 — Luminous Cathedral

Windows x64 の Release ホストと Surge XT 1.3.4（Effects 込み）を用意し、MUSE_SURGE_ROOT を設定して `npm run demo:cathedral -- .tmp/Luminous-Cathedral` を実行します。未作成の出力先に36小節のプロジェクト、素材、Musepack、WAV、FLAC、MIDI、トラック別・バス別ステム、解析 JSON を生成します。ブラウザーでは Musepack 内の素材をメモリー上で解決し、プロジェクトを切り替えると解放します。

### M13-1 — スライス

Web / Hybrid の `audio_slice` は WAV / FLAC の path または登録済み assetId を受け取ります。dryRun で検出位置とレベルを確認し、mode に transients または grid（sourceBpm、sliceBeats）を指定します。target は sampler（既定、endSec 付きゾーンと MIDI）または timeline です。素材を共有し、配置全体を1回で取り消せます。

### M13-2 — 区間編集と旋律

`arrangement_edit` は insert_bars（startBar、barCount）、delete_bars（startBar、endBar）、duplicate_range（startBar、endBar、任意の targetBar と repeatCount）を1回の Undo で扱います。小節番号は1始まりで、endBar を含みます。

`arrangement_set_structure` と `track_configure` の swing、groove（enabled、template、amountPct）は16分グリッドに適用し、トラック指定を優先します。template は swing-54、swing-62、shuffle です。`clip_generate` の melody と countermelody は seed、density、contour を受け取り、対旋律には主旋律の referenceTrackId が必要です。

### M13-3 — CLAP v9 とノート表現

`clip_write` の notes には pan（−1〜1）、glideCents（−2400〜2400）、brightness と pressure（0〜1）を音ごとに指定できます。Route A のシンセ、FM、SFZ も対応します。CLAP では detuneCents と glideCents の合計を±24半音に収めます。

登録済みの書き込み可能パラメーターは、instrument.params と automation_write の param に `synth:Global Volume` のような一意な名前、または `synth:Tone/HarmonicTilt` のようなモジュール付きの名前を使います。値は0〜1です。使用時はホストが v9 に切り替わります。対応状況や効果は音源に依存します。プラグインの場所や登録情報はプロジェクトに保存しません。

### M13-4 — ステレオ幅と小節別診断

`stereo-imager` は crossoverHz を境に lowWidthPct と highWidthPct を独立に調整します。Aux にも対応します。`bus-limiter` はトラック・グループ・マスターで使える64サンプル先読みのステレオリンクリミッターです。mixPct が100のとき ceilingDb でピークを制限します。両方とも fx: レーンで操作できます。

`audio_analyze_mix` に includeBarMetrics: true を渡すと、余韻を除いた小節ごとの秒数、RMS、サンプルピーク、クレストファクター、位相相関を bars に返します。再レンダリングは行いません。−40 dBFS 超の音声で相関が −0.2 を下回る状態が0.5秒続くと phase-cancellation に位置と最低相関を記録します。`audio_auto_mix` は既定でベースや低域サイドの大きなトラックに auto-mono-bass を追加します。autoMonoBass: false で無効化できます。

### M13-5 — Celestial Clockwork

Surge XT 1.3.4 の Windows x64 環境で MUSE_SURGE_ROOT を設定し、Release ホストで `npm run demo:clockwork -- .tmp/Celestial-Clockwork` を実行します。未作成の出力先に、40小節のプロジェクトと素材、Musepack、24-bit WAV、ディザー付き16-bit WAV、FLAC、MIDI、2種類のステム ZIP、小節指標を含む解析 JSON を生成します。

### audio_to_midi

Supply a local `path` or session `assetId` (CLAP accepts path only). The default melodic mode transcribes a monophonic
recording into absolute 960 PPQN notes from `startBar` using `sourceBpm` or the starting tempo. Optional
`snapToKey`, `includeDetune` and `extractGroove` control pitch and timing. Set `dryRun` for read-only results.
Use `mode: "groove_only"` to apply a 2–16 slot custom pattern to `applyGrooveTrackIds`, the target track or the transport.
The audio file is never embedded. All edits undo together.

### Synth parameter discovery

Use `catalog_search_sounds` with exact `patchId` and `paramQuery` (case-insensitive AND terms), or set
`includeSynthParams` to list names without filtering. `totalSynthParams` counts all registered keys.
`maxSynthParams` defaults to 64 (1–256). Use the returned `synth:` names for normalized automation.

### track_comp

Provide ordered non-overlapping `segments` with inclusive `startBar` and `endBar`, optional `beat` and exclusive
`endBeat`. Select one `sourceTrackId` per MIDI take. Web and Hybrid also accept audio tracks or `path` / `assetId`
segments. Use `alignToTimeline` for full takes, or specify `audioOffsetSec`. Adjacent audio takes share a 20 ms
equal-power overlap when both have handles. Adjust `crossfadeMs` and `fadeShape` (linear, equal_power, s_curve).
`muteSources` and target edits share one undo. `audio_clip_write` defaults to linear fades.

### M14 — Aurora Continuum

Web／Hybrid は 37 件、CLAP は下記の共通 27 件を公開します。

| 用途 | 共通ツール |
| --- | --- |
| プロジェクト | `project_manage`, `project_get_overview`, `project_batch_edit`, `browser_preview_sync` |
| 曲構成と音源検索 | `arrangement_set_structure`, `arrangement_edit`, `catalog_search_sounds`, `harmony_analyze`, `harmony_plan` |
| トラックとテイク | `track_configure`, `track_comp`, `midi_import`, `audio_to_midi` |
| クリップ | `clip_read`, `clip_write`, `clip_generate`, `clip_transform` |
| ミキシング | `automation_write`, `bus_configure`, `mixer_set_channel`, `master_set_chain` |
| 解析と書き出し | `audio_analyze_mix`, `audio_ab_compare`, `audio_clean`, `audio_compare_reference`, `audio_detect_tempo`, `audio_export` |

Web／Hybrid の追加 10 件は `audio_harmonize`、`ir_configure`、 `audio_separate_stems`、 `audio_pitch_correct`、`sampler_configure`、`audio_slice`、`track_bounce`、`audio_clip_write`、`audio_auto_mix`、`audio_auto_master` です。
CLAP の `audio_to_midi` はファイル指定、`track_comp` は MIDI テイクのみに対応します。

`catalog_search_sounds` に `patchId` と `paramQuery` を渡すと、登録済みの `synth:*` 名を検索できます。
`audio_to_midi` は単音採譜とカスタムグルーヴ抽出、`track_comp` は複数テイクの接合に使います。
音声の `fadeShape` は linear、equal_power、s_curve の 3 種類です。
`dynamic-eq` と `vca-compressor` に `sidechainSourceId` を指定すると、別トラックまたはグループの音で減衰を制御できます。
カスタム Aux では `stereo-delay`、`saturator`、外部キーの VCA を順に通し、リードの休符で残響を聞かせられます。

ブラウザーの「Musepackをエクスポート」で録音を含むプロジェクトを保存し、MCP の `project_manage` で読み込めます。
Surge XT 1.3.4 と Release ホストを準備して `npm run demo:aurora -- .tmp/Aurora-Continuum` を実行すると、
29〜36 小節に 5/4 拍子を含む 44 小節の曲を新規フォルダーへ書き出します。再実行時は別の出力先を指定してください。

### M15 — Prismatic Odyssey

- `harmony_plan` は `generate`（7 スタイルの機能和声）、`infer_midi`（MIDI トラック）、`detect_audio`（和音 WAV／FLAC）に対応します。`applyKey` で推定キーと転調を反映できます。CLAP の音声指定は `path` のみです。
- `audio_to_midi` の `mode: "drums"` で GM ドラムノートとパーツ別件数を取得できます。`extractGroove` は打点からグルーヴを抽出します。
- `audio_pitch_correct` はモノフォニックな音声テイクの有声部分を PSOLA で補正します。既定ではプロジェクトの転調に追従します。`strengthPct`、`retuneSpeedMs`、`preserveVibratoPct` で補正量、追従時間、ビブラートを設定できます。上記 3 ツールは `dryRun: true` で Undo 履歴を変えずにプレビューできます。
- `gate-expander` と `de-esser` は外部キーとライブ調整に対応します。`audio_auto_mix` の `autoDeEss`、`audio_auto_master` の 3 バンド `glueMultiband` は明示時だけ有効です。`warmthPct` を省略すると既存の音質設定を維持します。
- `bus_configure` でグループに親 `outputBusId` と Aux 宛ての `sends` を設定できます。親子は最大 8 階層です。バスステムには最上位グループと直結トラックが含まれ、`includeReturns` でリターンも出力します。
- `automation_write` の `points` には tick または bar／beat を指定できます。`generator` に startBar、endBar、shape、minValue、maxValue を指定すると拍同期の sine、triangle、saw_up、saw_down、square または区間全体の ramp、exp_rise、exp_fall、s_curve を生成します。同時指定した明示点を優先します。

Surge XT 1.3.4 と既存の CLAP Host v9 を用意し、`npm run demo:odyssey -- .tmp/Prismatic-Odyssey` を実行します。
48 小節の「Prismatic Odyssey」は 124〜132 BPM、4/4 → 6/8 → 7/8 → 4/4 で進行します。
新規出力先には Musepack、素材付き IR v2、24-bit WAV、ディザー付き 16-bit WAV、FLAC、MIDI、トラック／バス別ステム ZIP、音響解析 JSON が保存されます。


### M16 — Astral Convergence

- `audio_detect_tempo` は WAV／FLAC の `path` または `assetId` から BPM、半速・倍速候補、拍と小節頭の秒位置、拍子、安定度を返します。既定は読み取り専用です。`applyToTransport` と `applyMeter` で曲に反映し、`alignClip: {trackId, startBar}` で頭出しワープ配置まで一度に取り消せます。CLAP は path 指定のみで配置には非対応です。`audio_clip_write`、`audio_slice`、`audio_to_midi`、`harmony_plan` は `sourceBpm` 未指定時に `autoDetectBpm: true` で推定できます。
- Web／Hybrid の `audio_separate_stems` は `2stem_hpss`（打楽器と持続音）、`3stem`（既定、低域も分離）、`4stem_spatial`（さらに中央のリード成分を推定）に対応します。`bassCutoffHz` の既定は 170 Hz です。`startBar`、`outputBusId`、`namePrefix`、`muteSourceTrackId` で 24-bit WAV の配置と元トラックのミュートをまとめて指定できます。両ツールとも `dryRun: true` はファイルや履歴を変更しません。
- `clip_transform` の `diatonicSteps: 2` は配置先の調で 3 度上に移高し、短 9 度の衝突を回避します。`targetTrackId` で別トラックへ複製でき、`invert`、`retrograde`、`timeScale`、`octaveDoubling` も併用できます。`clip_generate` の `motif_develop` は `referenceTrackId` の動機を小節長に合わせ、sequence、call_response、embellish の各変奏を生成します。刻みには `ostinato`、和音配置には `quartal` と `spread` を選べます。
- `multiband-compressor` は `sidechainSourceId` で外部キーの帯域別圧縮に対応します。`stereo-phaser` は左右の位相差を調整できます。`dynamic-eq` は `maxBoostDb` が正のとき上向きに動作します。既定値は 0 です。
- `audio_analyze_mix({ includeDelivery: true })` でのみ `delivery` に 400 ms 最大 LUFS と Spotify、Apple Music、YouTube、EBU R128、Club の目標差、減衰量、True Peak 判定を追加します。`audio_auto_master` の `profile` は streaming、apple_music、ebu_r128、club_loud、dynamic_film から選びます。目標 LUFS、ピーク上限、帯域圧縮、温かさ、サイド低域カットは個別指定が優先されます。

Surge XT 1.3.4 と CLAP Host v9 を用意し、`npm run demo:astral -- .tmp/Astral-Convergence` に新しい出力先を指定します。52 小節で 120 から 128 BPM に加速し、4/4 → 3/4 → 7/8 → 4/4 と変化します。音源付きプロジェクト、Musepack、WAV、FLAC、MIDI、トラック／バス別ステムと配信判定付き解析 JSON を保存します。

### M17 — Elysian Resonance

`audio_clean` は録音の DC・低域・クリップ・クリック・定常ノイズを処理し、必要に応じて無音をトリムします。CLAP は `path` と `dryRun: true` による診断に対応します。クリップには `formantCents` と `preserveFormants` を設定でき、`audio_harmonize` は既存の単音テイクから転調追従の声部を作ります。

`clip_generate` に `euclidean` と `transition`、`dnb`、`trap_halftime`、`jazz_ride`、`cinematic_taiko` の各ドラム様式と `fillStyle` を追加しました。`ir_configure` は 5 種の合成空間または音声ファイルをポータブルな IR として登録します。インサートには `convolution-reverb`、`stereo-flanger`、`shimmer-reverb` を使えます。`audio_auto_mix` の `autoSectionRide: true` はセクション密度に合わせて `vol` レーンを生成し、既存の手動レーンは保持します。

Surge XT 1.3.4 と CLAP Host v9 を用意し、`npm run demo:elysian -- .tmp/Elysian-Resonance` に新しい出力先を指定します。56 小節で 118 から 126 BPM に加速し、4/4 → 5/4 → 7/8 → 4/4（F minor → Ab lydian → Db major → F major）で進行します。カスタム `audio-ir` とハーモニートラックを同梱した Musepack、IR v2、WAV、FLAC、MIDI、トラック／バス別ステム ZIP、配信判定付き解析 JSON を保存します。
