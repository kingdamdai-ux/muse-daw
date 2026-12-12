# Windows x64 での CLAP レンダリング試験（M5B-2）

[ClapBackend](../../mcp/backends/clap.mjs) から C++ ホストを1回起動し、自作の正弦波音源を読み込んでステレオ WAV を作る。ブラウザと MCP サーバーの既定のレンダラーは引き続き Route A を使う。通常の `npm test` にはネイティブビルドを要求しない。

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

## 検証範囲

[実機テスト](../../tests/native-clap.test.mjs) は一時フォルダに専用の音源対応表と出力先を作る。ユーザーの設定は変更しない。ホストまたは音源が見つからない場合は失敗する。

- 4/4、120 BPM、1小節の A4 を tick 101 から960 tick 発音する。48 kHz・24-bit PCM、全96,000フレームのうち、発音区間は `[2525, 26525)`。両チャンネルの全サンプルを比較し、RMS と2回の PCM ハッシュを検証する。
- 512フレームのブロック境界での再発音、同じ高さの重複音、曲末のノートオフ、ゲインと24-bitの上下限を検証する。
- 不正なイベント、ハッシュ、音源 ID、出力先の衝突で失敗し、既存ファイルが維持されることを確認する。

## ホストの通信仕様

[イベント変換](../../mcp/backends/clap-render.mjs)が作るバージョン1のレンダリング計画に `plugin`（絶対パス `path`、`pluginId`、小文字の `sha256`）と未使用の一時ファイルの絶対パス `outputPath` を加え、UTF-8 JSON 1件を標準入力へ送って閉じる。成功時は標準出力に `{ version, pluginId, frames }` を返す。エラーは標準エラーと非ゼロの終了コードで通知する。

対象はオフライン処理、CLAP ノート入力1ポート、音声入力なし、ステレオ float32 出力1ポート、レイテンシーなしの音源。試験音源は最大256声を扱う。UI、リアルタイム演奏、再起動やメインスレッドのコールバックを要求する音源は対象外。WAV の検証と最終出力先への置き換え、30秒のタイムアウトは Node 側が担当する。
