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

Mac側の `asset-library/cloud-sync-status.json` に、クラウド保存済みの素材ID・元データの版・確認日時を記録します。アップロード画面はこの情報をもとに共有準備中と共有準備完了を表示します。

同期用の設定・認証情報は `asset-library/cloud-sync-config.json`（0600）に保存します。リポジトリや配布ZIPへ含めないでください。クラウド環境変数 `SYNC_KEY_HASH` は同期キーのSHA-256で、secret扱いです。PINは従来と同じscryptハッシュを同期し、平文を保存しません。

## 動作確認

`node --test tests/worker.test.mjs` で、PIN・回数制限・送信元制限・ログアウト・アカウント無効化、未検証素材の非公開、原本一致、部分取得、署名改ざん・パス改ざん拒否を確認します。公開後は実データの原本・SNS用画像の読み戻しを確認します。

## 制限

新規アップロード・画像変換・Drive保存・名前変更は既存のMac側アプリが担当します。Macを停止する前に「共有準備完了」を確認してください。Google Driveクラウドへの同期はGoogle Driveデスクトップが別途実施します。クラウド配信が完成していても、Drive同期が完了するまでMacを停止しないでください。

サイト・素材のクラウド保管にもサービスの容量・利用制限があります。Google Driveを原本保管先として維持し、クラウド側のコピーは配信に使用します。
