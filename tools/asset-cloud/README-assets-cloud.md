# Chill Labo 素材のクラウド配信

GitHub Pagesの閲覧画面、スタッフPINを検証するクラウドAPI、非公開オブジェクトストレージの構成です。Mac miniはアップロード・画像変換・Google Driveへの原本保存を担当し、完成した素材をクラウドへ転送します。クラウドへの保存が確認できた素材は、Mac miniの停止中も閲覧・ダウンロードできます。

## 構成

- 画面: `https://toraikura.github.io/akasaka-building-os-preview/staff/assets/`
- API: `https://chill-labo-asset-delivery.toraikura.chatgpt.site`
- アップロード: `https://manual.chilllabo.tokyo/staff/assets/`
- Google Drive原本: `Chill Labo｜素材置き場` フォルダ。移動・削除しません。
- クラウド: D1に認証・索引、R2に原本・SNS版・プレビューの配信用コピーを保存。

コードを公開しても、写真、ラベル、素材名一覧、PINハッシュ、セッション、同期用認証情報はGitHubへ含めません。素材APIはPIN認証が必要です。ダウンロードには短時間有効な署名付きURLを発行します。

## 同期

`mac/sync_assets.py` は既存のSQLiteを読み取り専用で参照し、処理完了済みの素材を同期します。原本のSHA-256を確認し、小さいファイルはR2のチェックサム検証付き保存、大きなファイルは8 MiB分割送信を行います。すべてのファイルのサイズと識別情報をクラウド側で確認するまで一覧へ公開しません。同期処理は重複登録せず、失敗した素材を次回再試行します。

MacのユーザーLaunchAgent `tokyo.chilllabo.asset-cloud-sync` がログイン時と60秒ごとに起動します。多重起動はファイルロックで防ぎます。インストールには `mac/install_sync_agent.py` を既存アプリのPythonで実行します。原本・SNS版・プレビューの全ファイルが検証できた素材だけを公開します。

Mac側の `asset-library/cloud-sync-status.json` に、クラウド保存済みの素材ID・元データの版・確認日時を記録します。アップロード画面はこの情報をもとに共有準備中と共有準備完了を表示します。

同期用の設定・認証情報は `asset-library/cloud-sync-config.json`（0600）に保存します。リポジトリや配布ZIPへ含めないでください。クラウド環境変数 `SYNC_KEY_HASH` は同期キーのSHA-256で、secret扱いです。PINは従来と同じscryptハッシュを同期し、平文を保存しません。Mac上でスタッフを無効化・PIN変更した場合、次回同期後にクラウドにも反映されます。Mac停止中は最後に同期したスタッフ情報で認証します。

クラウドのサイト入口はインターネットから到達可能ですが、素材一覧・ダウンロードの認可はクラウドAPIで行います。GitHub Pagesの見た目だけのPIN判定は使いません。ファイルの署名URLは短時間で失効するため、スタッフにはギャラリーの固定URLを案内してください。

## 写真名

意味のある元ファイル名・手入力した名前を維持します。`IMG_...`、`DSC_...`、`P1932369` のようなカメラの連番名は自動命名対象です。同名の素材には番号を付けます。判定できない写真やAPI接続に失敗した写真も原本・軽量版を保存し、後から手動で変更できます。APIリクエストの結果が不明な場合は課金の二重実行を避け、自動で再送しません。

既に元ファイル名として登録されたP連番を直す場合だけ `mac/queue_camera_names.py` を使います。`--apply` なしで対象数を確認でき、実行時はDBをバックアップします。手動変更済み・処理中の素材は対象外です。

## 動作確認

`node --test tests/worker.test.mjs` で、PIN・回数制限・送信元制限・ログアウト・アカウント無効化、未検証素材の非公開、原本一致、部分取得、署名改ざん・パス改ざん拒否を確認します。公開後は実データの原本・SNS用画像の読み戻しを確認します。

## スマホで複数の写真を保存

GitHub側の画面で「写真を選択」を押し、SNS用の軽量画像がある素材を10枚まで選べます。選択後は2件ずつ先に画像を読み込み、すべての画像が確認できてから「写真に保存・共有」を有効にします。ボタンのタップから同期的に `navigator.share({files})` を呼ぶため、共有画面を開く際のユーザー操作が維持されます。ZIPには変換しません。

- iPhone: 共有画面の「画像を保存」から写真アプリへ保存します。OSバージョン・ブラウザーで表示が異なる場合があります。
- Android: 端末が提供する共有先を選びます。Web側からカメラ／DCIMフォルダーを指定して書き込むことはできません。保存先が共有画面にない場合は「1枚ずつ保存」を使います。通常の画像ダウンロードの保存場所は端末によって異なり、Downloadフォルダーになる場合があります。
- 共有機能がないブラウザー: 選択済みのSNS用画像を長押しできる保存画面を開きます。各画像のファイル保存リンクもあります。

一度に10枚・合計25 MiBまで。Chrome Androidの共有ファイル数上限に合わせ、スマホのメモリー負荷を抑えます。検索・分類の切り替えでは選択が残り、選択終了・ログアウトで解除されます。キャンセル時は選択・読み込み済み画像を保持します。通信に失敗した画像だけ再試行でき、欠けたままの一括共有は行いません。

共有APIの成功は、写真アプリへの保存完了を保証しません。画面にも「共有先に渡しました」と表示します。対応可否は実ファイルの `navigator.canShare({files})` で確認します。画像と一時URLはブラウザーのメモリー内だけに保持し、選択解除・ログアウト・保存画面を閉じる際に破棄します。クラウドから取得するため、Macが停止中でも利用できます。

検証: `node --test tools/asset-cloud/tests/photo-share.test.mjs`。件数・容量制限、画像形式と内容、選択解除中の通信、再試行、キャンセル時の保持、共有呼び出し時の操作維持、非対応ブラウザーを確認します。

参考: [Web Share仕様](https://www.w3.org/TR/web-share/)、[Androidの共有実装](https://chromium.googlesource.com/chromium/src/+/HEAD/components/browser_ui/webshare/android/java/src/org/chromium/components/browser_ui/webshare/ShareServiceImpl.java)、[Android Chromeで画像を保存](https://support.google.com/chrome/answer/95759?co=GENIE.Platform%3DAndroid)。

## 制限

新規アップロード・画像変換・Drive保存・名前変更は既存のMac側アプリが担当します。Macを停止する前に「共有準備完了」を確認してください。Google Driveクラウドへの同期はGoogle Driveデスクトップが別途実施します。クラウド配信が完成していても、Drive同期が完了するまでMacを停止しないでください。

サイト・素材のクラウド保管にもサービスの容量・利用制限があります。Google Driveを原本保管先として維持し、クラウド側のコピーは配信に使用します。

## 稼働記録（2026-12-03）

Sitesプロジェクト: `appgprj_6b1035605a748191a822ca88d397bcc9`。コードは `Toraikura/akasaka-building-os-preview` の `tools/asset-cloud/` とアップロード側の素材機能 `tools/asset-cloud/mac-uploader/` で管理します。同期設定・PIN・素材データはリポジトリへ追加しません。
