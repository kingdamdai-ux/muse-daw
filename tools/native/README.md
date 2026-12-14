# Windows x64 での CLAP レンダリング試験

[ClapBackend](../../mcp/backends/clap.mjs) から C++ ホストを1回起動し、自作の正弦波音源または [Surge XT 1.3.4](../../docs/codex/milestone-5e-surge.md) を読み込んでステレオ WAV を作る。ブラウザと MCP サーバーの既定のレンダラーは引き続き Route A を使う。通常の `npm test` にはネイティブビルドを要求しない。

## ビルド

Windows x64 でリポジトリ直下から PowerShell で実行する。CMake 3.24 以上、C++17 コンパイラ、Node.js と npm を使う。初回の CMake 構成では GitHub からヘッダーを取得する。

### Visual Studio 2022

「C++ によるデスクトップ開発」の MSVC x64 ツールと Windows 10 または 11 SDK を用意する。

```powershell
cmake -S tools/native -B tools/native/build -G "Visual Studio 17 2022" -A x64
cmake --build tools/native/build --config Release
npm run test:native
```

### LLVM-MinGW と Ninja

Windows x64 用の LLVM-MinGW（UCRT 版）の `bin`、Ninja、CMake を PATH に含める。ジェネレーターごとに新しいビルドディレクトリを使う。下記は Visual Studio 版と同じ出力先を使うため、どちらか一方を選ぶ。

```powershell
cmake -S tools/native -B tools/native/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=clang++
cmake --build tools/native/build --config Release
npm run test:native
```

## 依存関係と成果物

- [CLAP 1.2.11](https://github.com/free-audio/clap/tree/e0657772aac32bb40ab383d9bc2e342ee77aab6a) の C ヘッダーと [nlohmann/json 3.12.0](https://github.com/nlohmann/json/releases/tag/v3.12.0) を使う。両方とも MIT ライセンス。[CMakeLists.txt](CMakeLists.txt) に取得先と SHA-256 を固定し、許諾文を `build/licenses/` にコピーする。成果物の配布時には両方の許諾文を添付する。
- Windows の BCrypt で読み込み前に音源の SHA-256 を照合する。追加の npm パッケージは不要。
- `build/Release/muse-clap-host.exe` と `build/Release/reference-sine.clap` が生成される。音源 ID は `org.muse-daw.test.sine`。ビルド成果物とローカルの設定ファイルはコミットしない。
- ホストはユーザーと同じ権限で音源を実行する。試験ではこのビルドで生成した音源を使う。ハッシュ照合はファイルの一致を確認するもので、任意のプラグインを隔離する機能はない。

## MCP サーバーから使う

### 1. 試験音源を登録する

リポジトリ直下で次の PowerShell を実行する。初回登録用なので、既存の設定ファイルがあれば上書きせずに停止する。ビルドし直した場合は音源ファイルを確認し、既存の `basic-sine` のパスと SHA-256 を更新する。

```powershell
$plugin = (Resolve-Path -LiteralPath './tools/native/build/Release/reference-sine.clap' -ErrorAction Stop).Path
$directory = Join-Path $env:LOCALAPPDATA 'muse-daw'
$map = Join-Path $directory 'native-patch-map.json'
$json = @{
  'basic-sine' = @{
    path = $plugin
    pluginId = 'org.muse-daw.test.sine'
    sha256 = (Get-FileHash -LiteralPath $plugin -Algorithm SHA256 -ErrorAction Stop).Hash
  }
} | ConvertTo-Json -Depth 3
New-Item -ItemType Directory -Path $directory -Force | Out-Null
New-Item -ItemType File -Path $map -Value $json -ErrorAction Stop | Out-Null
```

### 2. CLAP 専用の MCP サーバーを起動する

x64 版 Node.js 20 以上を使う。MCP クライアントのサーバー設定例を示す。手元のチェックアウトに合わせて `args` を変更し、クライアントを再起動する。

```json
{
  "mcpServers": {
    "muse-daw-clap": {
      "command": "node",
      "args": ["C:/path/to/muse-daw/mcp/server.mjs"],
      "env": { "MUSE_AUDIO_BACKEND": "clap" }
    }
  }
}
```

環境変数が未指定または `web` の場合は Route A を使う。上記は `basic-sine` の設定例。Surge XT を使う場合は手順1を省き、[専用の音源登録と環境変数](../../docs/codex/milestone-5e-surge.md)を使う。通信v4で最大128小節、余韻込み600秒、1〜8トラックを使える。[音響解析と A/B 比較](../../docs/mcp-protocol.md)は小節範囲を指定できる。マスキング、部分書き出し、DSP には `MUSE_AUDIO_BACKEND=hybrid` と Chromium を使う。起動後に音源登録を修正した場合は、同じセッションで書き出しや解析を再試行できる。

複数トラック、パン、ミュート、ステムには通信バージョン2対応のホストが必要。旧版から更新する場合は上記の手順で Release 版を再ビルドし、音源の SHA-256 が変わった場合は登録を更新する。

### 3. 1小節の音声を書き出す

次の順でツールを呼ぶ。`$trackId` は `track_configure` の戻り値にある `trackId` に、出力先は書き込み可能なフォルダ内の新しい絶対パスに置き換える。

```json
[
  ["project_manage", {"action":"create","title":"CLAP check"}],
  ["arrangement_set_structure", {"totalBars":1,"initialBpm":120}],
  ["track_configure", {"action":"add","name":"Reference","kind":"instrument","instrument":{"patchId":"basic-sine"}}],
  ["mixer_set_channel", {"trackId":"$trackId","gainDb":0,"pan":0}],
  ["master_set_chain", {"gainDb":0}],
  ["clip_write", {"trackId":"$trackId","startBar":1,"endBar":1,"notes":[{"tick":101,"duration":960,"pitch":69,"velocity":127}]}],
  ["audio_export", {"outputPath":"C:/MuseTest/reference.wav","format":"wav24_48k"}]
]
```

成功時は `sampleRate: 48000`、`bytes: 576044` が返る。設定エラーなら `%LOCALAPPDATA%\muse-daw\native-patch-map.json` とハッシュを、`CLAP host failed` なら Release ビルドと音源 ID を確認する。失敗した書き出しで既存の WAV は置き換わらない。

### 4. マスターゲインを変更して音量差を測る

手順3と同じセッションで、2小節目に音を追加してからゲインを変更する。`$trackId` は手順3のトラック ID、`$snapshotId` は下記の `snapshot` 操作が返す `snapshotId` に置き換える。書き出し先には別々の新しいファイル名を指定する。

```json
[
  ["arrangement_set_structure", {"totalBars":2}],
  ["clip_write", {"trackId":"$trackId","startBar":2,"endBar":2,"notes":[{"tick":3840,"duration":3840,"pitch":72,"velocity":96}]}],
  ["audio_analyze_mix", {}],
  ["project_manage", {"action":"snapshot"}],
  ["audio_export", {"outputPath":"C:/MuseTest/before.wav","format":"wav24_48k"}],
  ["master_set_chain", {"gainDb":-6}],
  ["audio_ab_compare", {"baselineSnapshotId":"$snapshotId"}],
  ["audio_export", {"outputPath":"C:/MuseTest/quieter.wav","format":"wav24_48k"}],
  ["project_manage", {"action":"restore","snapshotId":"$snapshotId"}],
  ["audio_analyze_mix", {}],
  ["audio_export", {"outputPath":"C:/MuseTest/restored.wav","format":"wav24_48k"}]
]
```

`audio_ab_compare` の `baseline` が変更前、`current` が変更後、`delta` が変更後から変更前を引いた差になる。この例では `delta.integratedLufs` が約 −6 LU、`delta.rmsDbfs`、`delta.samplePeakDbfs`、`delta.truePeakDbtp` がそれぞれ約 −6 dB になる。比較だけではゲインは変わらない。復元後の解析値は最初の値に戻り、同じ音源とホストを使えば `before.wav` と `restored.wav` の SHA-256 が一致する。

2小節目だけを測る場合は `audio_analyze_mix` に `{"startBar":2,"endBar":2}` を渡す。比較でも同じ範囲を `baselineSnapshotId` と一緒に指定できる。

### 5. トラックを追加してステムを書き出す

手順4で復元した曲に、左寄りのベースを加える。2行目以降の `$bassId` は1行目の戻り値の `trackId` に置き換える。保存先には新しいファイルを指定する。

```json
[
  ["track_configure", {"action":"add","name":"Bass","kind":"instrument","role":"bass","instrument":{"patchId":"basic-sine"}}],
  ["mixer_set_channel", {"trackId":"$bassId","gainDb":-8,"pan":-0.35}],
  ["clip_write", {"trackId":"$bassId","startBar":1,"endBar":2,"notes":[{"tick":0,"duration":3360,"pitch":36,"velocity":100},{"tick":3840,"duration":3360,"pitch":43,"velocity":100}]}],
  ["audio_analyze_mix", {"includeStems":true}],
  ["audio_export", {"format":"wav24_48k","outputPath":"C:/MuseTest/mix.wav"}],
  ["mixer_set_channel", {"trackId":"$bassId","solo":true}],
  ["audio_export", {"format":"wav24_48k","stems":true,"outputPath":"C:/MuseTest/parts.zip"}],
  ["mixer_set_channel", {"trackId":"$bassId","solo":false}]
]
```

ZIP には `1_Reference.wav` と `2_Bass.wav` が入る。ミックスではミュートが優先され、ソロ指定中はソロ対象だけが鳴る。ステムの出力・解析ではソロ中もミュート以外をすべて対象にする。各ステムはトラックのゲインとパンを反映し、マスターゲインは適用しない。全ミュートでは無音のマスターと空のステム解析結果を返し、ZIP 出力はエラーになる。

## 検証範囲

[実機テスト](../../tests/native-clap.test.mjs) は一時フォルダに専用の音源対応表と出力先を作る。ユーザーの設定は変更しない。ホストまたは音源が見つからない場合は失敗する。

- 4/4、120 BPM、1小節の A4 を tick 101 から960 tick 発音する。48 kHz・24-bit PCM、全96,000フレームのうち、発音区間は `[2525, 26525)`。両チャンネルの全サンプルを比較し、RMS と2回の PCM ハッシュを検証する。
- 512フレームのブロック境界での再発音、同じ高さの重複音、曲末のノートオフ、ゲインと24-bitの上下限を検証する。
- 不正なイベント、ハッシュ、音源 ID、出力先の衝突で失敗し、既存ファイルが維持されることを確認する。
- MCP の標準入出力経由で上記の曲を書き出す。音源 ID の不一致でホストが終了した後、同じセッションで登録を直し、最初の WAV と一致することを確認する。
- 手順4の音量差を許容差 ±0.05 で検証する。比較中にホストが異常終了しても同じスナップショットで再試行でき、復元後のレポートと WAV が元に戻ることを確認する。
- Bass、Chords、Melody、Harmony の4トラック・8小節を作成し、個別計測、編集、比較、ソロ・ミュート、ZIP 出力、復元と失敗時の再試行を検証する。別のケースで8トラックの加算と最後の音源の異常終了を確認する。

## ホストの通信仕様

[イベント変換](../../mcp/backends/clap-render.mjs)が作るレンダリング計画に `plugin`（絶対パス `path`、`pluginId`、小文字の `sha256`）と未使用の一時ファイルの絶対パス `outputPath` を加え、UTF-8 JSON 1件を標準入力へ送って閉じる。成功時は標準出力に `{ version, pluginId, frames }` を返す。エラーは標準エラーと非ゼロの終了コードで通知する。

- バージョン1は従来の非ミュート・中央パンの単一トラックでステムを要求しない場合に使用する。
- バージョン2の `tracks` 配列は各要素に `events`、`trackGainDb`、`pan`、`inMix` を持つ。ステムが必要な要素には専用一時フォルダ内の `stemPath` も渡す。1回のホスト起動で対象トラックを順次、独立したインスタンスで処理する。
- 試験音源の左右同一信号に対し、角度を `(pan + 1) × π / 4` として左に √2 × cos、右に √2 × sin を掛ける。中央は左右とも1、左右端は反対側を厳密に0とする。ミックスは倍精度で加算し、マスターゲイン適用後に24-bitへ丸める。単一トラック・中央パンでは従来の合成ゲイン計算を保つ。

- バージョン3は Surge XT 専用。バージョン2の各トラックに `preset` を付加する。ステレオ入力を無音にして、3組のステレオ出力のうち先頭を使う。メインスレッドのコールバック要求を処理する。
- バージョン4の `tracks` は `preset` を省略できる。`tempoSegments` で拍子とテンポ、位置を通知し、`events` でノートのほか MIDI CC と14ビットのピッチベンドを送る。MIDI がある場合は MIDI 対応のノート入力を要求する。Hybrid は全登録楽器をユニティゲイン・中央パンのドライステムにして Route A に渡す。
- バージョン5は1バイナリあたり最大32本を扱い、`{ "frame": 0, "type": "param", "key": "macro1", "value": 0.5 }` でマクロを送る。初期化直後に `Macro 1`〜`Macro 8` または Surge XT の `/Macros/` 内の `M1:`〜`M8:` から ID を確定し、プリセット読込後の名称には依存しない。試験音源は最初の2個に対応する。

対象はオフライン処理、CLAP ノート入力1ポート、レイテンシーなしの音源。試験音源は音声入力なし、ステレオ float32 出力1ポートで最大256声を扱う。UI、リアルタイム演奏、再起動要求は対象外。WAV の検証と最終出力先への置き換え、30秒のタイムアウトは Node 側が担当する。
