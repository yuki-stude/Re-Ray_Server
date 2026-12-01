# Re-Ray DB設計書

晩ご飯はtype-C「Re-Ray」のサーバー(Re-Ray_Server)が使う MySQL 8.4 のデータベースの設計書。ER 図・表の一覧・テーブル定義は `db/init` の SQL から自動で作っているので、いつも今の SQL と同じ形になっている。

## 決まりごと

| 項目 | 決めたこと |
|---|---|
| DB | MySQL 8.4(Docker の `mysql` サービス、外から 3307)。文字コード utf8mb4 |
| 時刻 | 日本時間(`+09:00`)で持つ。受け取った時刻はサーバーの時計を正とする |
| 端末 ID | 数値で持つ(1 = `dev-001`)。`dev-001` の形は画面と MQTT の出入り口で付け外しする |
| 命名 | 英小文字と `_`。表は複数形、主キーは `id`、ほかの表を指す列は `単数形_id`、時刻は `_at`、はい／いいえは `is_`・`has_`。制約は `chk_表_中身`、外部キーは `fk_表_指す表`、索引は `idx_表_列` |
| ポジション番号 | 1〜255。0 は「場所なし」で、DB では NULL |
| 記録 | 消さない。ポジションやチャンネルを消しても過去の記録の番号は残すので、そこには外部キーを付けない(ER 図の点線) |
| SQL の分け方 | `01_schema.sql` = 表(DB 担当の案)、`02_seed.sql` = 一覧表の最初の中身、`03_server.sql` = サーバーが 01 に足したもの(取り込まれたら 01 に移す) |

<!-- ここに自動生成の部分が入る -->

## 1 回の連絡でどの表に行が増えるか

| 連絡 | 増える・変わる行 |
|---|---|
| 端末が MQTT で何か送った(すべて) | `events` に原本を 1 行(結果 `pending` → 判定後に `accepted`・`duplicate`・`invalid` など) |
| 定型信号(Wi-Fi) | `signals` に 1 行、`devices` の `last_signal_id`・`last_seen_at` を上書き(知らない端末なら `devices` に `registered = FALSE` で作る) |
| 定型信号(LoRa の出口から) | 生のフレームを `events` に残す。`lora_frames`・`signals` への分解はまだ作っていない |
| 端末の状態(status) | `devices` の電池・グラス・モードを上書き、つながったときは `device_events` に `online` を 1 行 |
| 切れた(遺言・時間切れ) | `devices.is_online = FALSE`、`device_events` に `lastwill`・`timeout` を 1 行 |
| 本部が文や指示を送った | `messages` に 1 行、宛先の端末ごとに `message_deliveries` を 1 行。MQTT に流せたかを `messages.publish_state` に |
| 端末の受け取り・了解・できない(ack) | `message_deliveries` の `received_at`・`response`・`responded_at` |
| 端末が声を送った(POST /api/voice) | `voice_clips` に 1 行(`queued`)。文字起こしが済むと `messages`(`kind = transcript`)と `message_deliveries` を作り、`voice_clips.message_id` に結ぶ |
| 管理画面でチャンネルを作る・直す | `channels`・`channel_members`。端末に配る設定の版は `server_settings`(`config_rev`)を上げる |

## まだ決まっていないこと

- `03_server.sql` の中身(外部キーを外す、`events`、チャンネル、音声、`devices.mode` など)は「DB 修正依頼の案」のまま。DB 担当が `01_schema.sql` に取り込んだら 03 から消す
- `instruction_codes.strength`(必須／依頼／報告依頼)は未決なので NULL を許している
- 本部が打つ文の上限は 40 文字のまま(グラスの文字数しだい)。列は文字起こしの文のために 255 文字にしてある
- `lora_frames` と `admins` は表だけあり、サーバーはまだ書いていない(LoRa の分解・管理画面のログインを作るとき使う)
