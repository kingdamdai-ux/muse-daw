# M5E — Windows x64 での Surge XT 1.3.4 実機検証

[公式リリース](https://github.com/surge-synthesizer/releases-xt/releases/tag/1.3.4) の
`surge-xt-win64-1.3.4-portable-install.zip` を専用の作業フォルダに展開する。
検証した ZIP の SHA-256 は `a5f2376702ad218c0382640ed0c7b9ebb222ba2410a210879899c0f726859d8e`。
バイナリとパッチは再配布しない。[ネイティブホスト](../../tools/native/README.md) を Release でビルド後、PowerShell で以下を実行する。

```powershell
$env:MUSE_SURGE_ROOT = Join-Path $env:TEMP 'muse-m5e-134'
# 展開先の直下に Surge Synth Team フォルダを置く
[System.IO.Directory]::CreateDirectory((Join-Path $env:MUSE_SURGE_ROOT 'Surge Synth Team/SurgeXTUserData'))
npm run test:surge
```

音源の隣に `SurgeXTData` と `SurgeXTUserData` を置く。テストは [固定したハッシュ](../../tools/native/surge.mjs) を検証する。
音源、プリセット、専用環境のいずれかが欠けた場合は失敗する。通常のテストでは外部音源を使用しない。

## 実測結果

- 音源IDは `org.surge-synth-team.surge-xt`。ステレオ入力1組、出力3組、CLAPノート入力1ポート。入力は無音、追加出力は独立バッファに送り、先頭のステレオ出力を採用した。
- `preset-load`、`state`、`render` の拡張を検出。初期化後・有効化前のファイル指定で発音し、オフラインモードで報告遅延は0フレーム。メインスレッドのコールバック要求あり。再起動要求なし。状態の保存・復元は今回使用しない。
- `--probe-surge` で MIDI 60、ベロシティ0.8を1秒発音し、後半1秒を含む2秒の48 kHz・24-bit WAVを測定した。トラックゲインは −6 dB。下表は3回の Integrated LUFS の例。

| patchId | ファクトリー音色 | 1回目 | 2回目 | 3回目 |
| --- | --- | ---: | ---: | ---: |
| synth-bass | Basses/Bass 1 | −19.991 | −19.991 | −19.991 |
| synth-chords | Chords/Maj-Min Saw | −20.453 | −20.464 | −20.454 |
| synth-lead | Leads/Butter | −19.124 | −19.124 | −19.125 |
| synth-pad | Pads/Bell Pad | −32.174 | −32.174 | −32.174 |

当初候補の Pads/Bright は追加の9回で変動幅が約0.85 LUとなったため、約0.00023 LUだった Bell Pad に変更した。
外部音源の評価では音量変動と帯域差を確認する。既存の試験用正弦波は引き続きPCMの完全一致で検証する。

## ホスト通信v3

v2と同じマスターとトラック構成に、各トラックの `preset`（絶対パス `path` と `sha256`）を追加する。
全トラックで同じ Surge XT バイナリを使用する。ホストは読み取り専用でファイルを保持してハッシュと
FXPヘッダーを検証し、新しいインスタンスごとにプリセットを読み込む。120 BPM、4/4拍子で各ブロックの
先頭位置を通知する。音声出力は曲尺までで、末尾の余韻は編曲内に収める。従来の試験音源はv1・v2を使用する。
