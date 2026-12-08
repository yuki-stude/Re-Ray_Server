<!-- このファイルは npm run db:docs で自動生成しています。手で直さないでください(説明は SQL のコメントか tools/db-docs/notes.md を直す) -->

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

> 元にした SQL: 15 表、`db/init/01_schema.sql` → `db/init/02_seed.sql` → `db/init/03_server.sql` を流した結果(版 `6bd10a41a1f1`)。SQL が変わると GitHub Actions が作り直す。

## ER 図

![ER図](DB_ER図.png)

元の図は [`DB_ER図.drawio`](DB_ER図.drawio)(draw.io で開ける)、印刷用は [`DB_ER図.pdf`](DB_ER図.pdf)。実線は外部キー、点線は外部キーを付けずに番号で指している列(消しても過去の記録の番号を残すため)。親の側が「1」(縦棒、○ 付きは 0 か 1)、子の側が「多」(鳥の足)。

## 表の一覧

| まとまり | 表 | 論理名 | 説明 | 列 | 作った場所 |
|---|---|---|---|---|---|
| 一覧表(管理画面で編集する) | [`positions`](#positions) | ポジション | ポジション | 6 | 01_schema.sql |
| 一覧表(管理画面で編集する) | [`signal_codes`](#signal_codes) | 定型信号 | 定型信号 | 10 | 01_schema.sql |
| 一覧表(管理画面で編集する) | [`instruction_codes`](#instruction_codes) | 指示コード | 指示コード | 7 | 01_schema.sql |
| 端末とチャンネル | [`devices`](#devices) | 端末 | 端末 | 14 | 01_schema.sql |
| 端末とチャンネル | [`device_events`](#device_events) | 接続記録 | つながった・切れたの記録 | 5 | 01_schema.sql |
| 端末とチャンネル | [`channels`](#channels) | チャンネル | チャンネル【案】 | 5 | 03_server.sql |
| 端末とチャンネル | [`channel_members`](#channel_members) | チャンネル参加 | グループのチャンネルに入っている端末 | 2 | 03_server.sql |
| 上り(現場 → 本部) | [`signals`](#signals) | 受信信号 | 届いた定型信号 | 13 | 01_schema.sql |
| 上り(現場 → 本部) | [`lora_frames`](#lora_frames) | LoRaフレーム | 出口から届いた LoRa のフレーム | 8 | 01_schema.sql |
| 上り(現場 → 本部) | [`voice_clips`](#voice_clips) | 音声 | 音声【案】 | 13 | 03_server.sql |
| 下り(本部 → 現場) | [`messages`](#messages) | 送信文 | 本部から送ったもの | 11 | 01_schema.sql |
| 下り(本部 → 現場) | [`message_deliveries`](#message_deliveries) | 配信状況 | 誰に送って、どう返ってきたか | 7 | 01_schema.sql |
| 記録・設定 | [`events`](#events) | 送受信の原本 | 受信・送信の原本 | 7 | 03_server.sql |
| 記録・設定 | [`server_settings`](#server_settings) | サーバー設定 | 端末に配る設定の版 | 2 | 03_server.sql |
| 記録・設定 | [`admins`](#admins) | 管理者 | 管理者のログイン | 5 | 01_schema.sql |

## テーブル定義

### 一覧表(管理画面で編集する)

<a id="positions"></a>

#### positions(ポジション)

ポジション

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | ポジション番号 | tinyint unsigned |  |  | PK | 1〜255（0 は「場所なし」で、表には入れない） |
| 2 | `name` | ポジション名 | varchar(30) |  |  |  |  |
| 3 | `note` | メモ | varchar(100) | ○ | NULL |  |  |
| 4 | `lat` | 緯度 | decimal(9,6) | ○ | NULL |  |  |
| 5 | `lon` | 経度 | decimal(9,6) | ○ | NULL |  |  |
| 6 | `updated_at` | 更新日時 | datetime(3) |  | CURRENT_TIMESTAMP(3)(更新時 CURRENT_TIMESTAMP(3)) |  |  |

- 制約 `chk_positions_id`: `(id >= 1)`
- サーバーが書く処理: `createPosition`、`deletePosition`、`updatePosition`
- サーバーが読む処理: `listPositions`、`positionByNo`

<a id="signal_codes"></a>

#### signal_codes(定型信号)

定型信号（統合案 §2.2 の一覧の形）

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `code` | 信号コード | tinyint unsigned |  |  | PK | 1〜31。1 = SOS |
| 2 | `name` | 信号名 | varchar(20) |  |  |  | 「要救助者あり」 |
| 3 | `short_name` | 短縮名 | varchar(10) |  |  |  | 本部の画面の短い名前「要救助」 |
| 4 | `glass_text` | グラス表示文 | varchar(40) |  |  |  | 「送信:要救助者あり {数}人」 |
| 5 | `position_rule` | ポジション指定 | enum('required','optional','none') |  |  |  | ポジションを添えるか |
| 6 | `quantity_rule` | 数量指定 | enum('required','optional','none') |  |  |  | 数量 n を使うか |
| 7 | `quantity_unit` | 数量の単位 | varchar(10) | ○ | NULL |  | 「人」「食」 |
| 8 | `has_direction` | 方角あり | boolean |  | 0 |  | 方角 dir を使うか |
| 9 | `priority` | 優先度 | enum('highest','high','normal') |  | normal |  |  |
| 10 | `is_sos` | SOSか | boolean |  | 0 |  |  |

- 制約 `chk_signal_codes_code`: `(code between 1 and 31)`
- サーバーが書く処理: **まだない**
- サーバーが読む処理: `listSignalCodes`

<a id="instruction_codes"></a>

#### instruction_codes(指示コード)

指示コード（統合案 §2.3 の一覧の形）

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `code` | 指示コード | tinyint unsigned |  |  | PK | 1〜255 |
| 2 | `name` | 指示名 | varchar(20) |  |  |  |  |
| 3 | `uses_position` | ポジションを使う | boolean |  |  |  |  |
| 4 | `text_with_pos` | 文(ポジションあり) | varchar(40) | ○ | NULL |  | 「{ポジション名}へ移動してください」 |
| 5 | `text_without_pos` | 文(ポジションなし) | varchar(40) | ○ | NULL |  | 「その場で待機してください」 |
| 6 | `requires_response` | 返事を求める | boolean |  | 1 |  | 了解・できない を求めるか |
| 7 | `strength` | 指示の強さ | enum('required','request','report') | ○ | NULL |  | 必須／依頼／報告依頼（未決なので空でもよい） |

- 制約 `chk_instruction_codes_code`: `(code >= 1)`
- 制約 `chk_instruction_codes_text`: `(((0 <> uses_position) and (text_with_pos is not null)) or ((0 = uses_position) and (text_without_pos is not null)))`
- サーバーが書く処理: `createInstructionCode`、`updateInstructionCode`
- サーバーが読む処理: `instructionCodeByNo`、`listInstructionCodes`

### 端末とチャンネル

<a id="devices"></a>

#### devices(端末)

端末（いまの状態）

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | 端末番号 | smallint unsigned |  |  | PK | 1 = dev-001 |
| 2 | `owner_name` | 持ち主名 | varchar(30) | ○ | NULL |  |  |
| 3 | `registered` | 登録済み | boolean |  | 0 |  | 【03_server.sql で追加】 |
| 4 | `position_id` | ポジション番号 | tinyint unsigned | ○ | NULL |  |  |
| 5 | `is_online` | 接続中 | boolean |  | 0 |  | 書き換えるのはサーバーだけ |
| 6 | `via` | 経路 | enum('wifi','lora') | ○ | NULL |  |  |
| 7 | `battery` | 電池残量 | tinyint unsigned | ○ | NULL |  |  |
| 8 | `has_glass` | グラス接続 | boolean | ○ | NULL |  | 【03_server.sql で変更】 |
| 9 | `mode` | モード | enum('normal','emergency') | ○ | NULL |  | 【03_server.sql で追加】 |
| 10 | `lat` | 緯度 | decimal(9,6) | ○ | NULL |  |  |
| 11 | `lon` | 経度 | decimal(9,6) | ○ | NULL |  |  |
| 12 | `last_seen_at` | 最終受信日時 | datetime(3) | ○ | NULL |  |  |
| 13 | `last_signal_id` | 最新信号番号 | bigint unsigned | ○ | NULL | FK | 最新の信号（端末一覧で使う。外部キーは最後に ALTER で付ける） |
| 14 | `created_at` | 作成日時 | datetime(3) |  | CURRENT_TIMESTAMP(3) |  |  |

- 外部キー `last_signal_id` → `signals.id`
- 番号で指す(外部キーなし) `position_id` → `positions.id`: 外部キー `fk_devices_positions` は 03_server.sql で外した
- 索引 `fk_devices_positions` (position_id)
- 索引 `fk_devices_signals` (last_signal_id)
- 制約 `chk_devices_battery`: `(battery <= 100)`
- 制約 `chk_devices_id`: `(id between 1 and 65534)`
- サーバーが書く処理: `ensureDevice`、`markOffline`、`markSeen`、`recordSignal`、`recordStatus`、`registerDevice`、`updateOwner`
- サーバーが読む処理: `getDevice`、`getLastSignals`、`listDevices`、`lockDevice`、`recordSignal`

<a id="device_events"></a>

#### device_events(接続記録)

つながった・切れたの記録

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | 記録番号 | bigint unsigned |  |  | PK 自動で増える |  |
| 2 | `device_id` | 端末番号 | smallint unsigned |  |  | FK |  |
| 3 | `kind` | 種類 | enum('online','lastwill','timeout') |  |  |  |  |
| 4 | `battery` | 電池残量 | tinyint unsigned | ○ | NULL |  |  |
| 5 | `created_at` | 記録日時 | datetime(3) |  | CURRENT_TIMESTAMP(3) |  |  |

- 外部キー `device_id` → `devices.id`
- 索引 `idx_device_events_device_id` (device_id, created_at)
- サーバーが書く処理: `markOffline`、`markSeen`
- サーバーが読む処理: **まだない**

<a id="channels"></a>

#### channels(チャンネル)

チャンネル【案】。direct = 本部とその端末の 1 対 1(端末ごとに 1 つ。サーバーが作る)、group = 管理画面で作るグループ。id は端末とやり取りする ch。1 台が入れるのは 8 個まで(サーバーのコードで確かめる)

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | チャンネル番号 | smallint unsigned |  |  | PK 自動で増える |  |
| 2 | `kind` | 種類 | enum('direct','group') |  |  |  |  |
| 3 | `name` | チャンネル名 | varchar(30) |  |  |  |  |
| 4 | `direct_device_id` | 1対1の端末番号 | smallint unsigned | ○ | NULL | FK UK | direct のときの端末（1 台に 1 つ）。group は NULL |
| 5 | `created_at` | 作成日時 | datetime(3) |  |  |  |  |

- 外部キー `direct_device_id` → `devices.id`
- 一意の索引 `direct_device_id` (direct_device_id)
- サーバーが書く処理: `createGroupChannel`、`deleteGroupChannel`、`ensureDirectChannel`、`updateGroupChannel`
- サーバーが読む処理: `channelsWhere`、`ensureDirectChannel`、`updateGroupChannel`

<a id="channel_members"></a>

#### channel_members(チャンネル参加)

グループのチャンネルに入っている端末(チャンネルを消すと一緒に消える)

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `channel_id` | チャンネル番号 | smallint unsigned |  |  | PK FK |  |
| 2 | `device_id` | 端末番号 | smallint unsigned |  |  | PK FK |  |

- 外部キー `channel_id` → `channels.id`(消すと CASCADE)
- 外部キー `device_id` → `devices.id`
- 索引 `idx_channel_members_device` (device_id)
- サーバーが書く処理: `ensureDirectChannel`、`insertMembers`、`updateGroupChannel`
- サーバーが読む処理: `channelsWhere`

### 上り(現場 → 本部)

<a id="signals"></a>

#### signals(受信信号)

届いた定型信号（現場→本部）

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | 信号番号 | bigint unsigned |  |  | PK 自動で増える |  |
| 2 | `device_id` | 端末番号 | smallint unsigned |  |  | FK |  |
| 3 | `seq` | 端末の連番 | smallint unsigned |  |  |  | 8 / 16 ビットどちらでも入る |
| 4 | `code` | 信号コード | tinyint unsigned |  |  |  |  |
| 5 | `position_id` | ポジション番号 | tinyint unsigned | ○ | NULL |  | 0 は NULL にして入れる |
| 6 | `quantity` | 数量 | tinyint unsigned | ○ | NULL |  | n（5〜100） |
| 7 | `direction` | 方角 | tinyint unsigned | ○ | NULL |  | dir（1〜8、1 = 北） |
| 8 | `is_out_of_range` | 範囲外 | boolean |  | 0 |  | 区分外・範囲外でも捨てずに印を付ける |
| 9 | `via` | 経路 | enum('wifi','lora') | ○ | NULL |  | 【03_server.sql で変更】 |
| 10 | `lora_frame_id` | LoRaフレーム番号 | bigint unsigned | ○ | NULL | FK | LoRa で届いたときの元データ |
| 11 | `device_ts` | 端末の時刻 | datetime | ○ | NULL |  |  |
| 12 | `received_at` | 受信日時 | datetime(3) |  | CURRENT_TIMESTAMP(3) |  |  |
| 13 | `handled_at` | 対応日時 | datetime(3) | ○ | NULL |  | SOS を「対応済み」にした時刻 |

- 外部キー `device_id` → `devices.id`
- 外部キー `lora_frame_id` → `lora_frames.id`
- 番号で指す(外部キーなし) `code` → `signal_codes.code`: 外部キー `fk_signals_signal_codes` は 03_server.sql で外した
- 番号で指す(外部キーなし) `position_id` → `positions.id`: 外部キー `fk_signals_positions` は 03_server.sql で外した
- 索引 `fk_signals_lora_frames` (lora_frame_id)
- 索引 `fk_signals_positions` (position_id)
- 索引 `idx_signals_code` (code, received_at)
- 索引 `idx_signals_device_id` (device_id, received_at)
- 索引 `idx_signals_dup` (device_id, seq, received_at)
- 索引 `idx_signals_received_at` (received_at)
- サーバーが書く処理: `handleSignal`、`recordSignal`
- サーバーが読む処理: `getLastSignals`、`listSignals`、`recordSignal`、`signalById`

<a id="lora_frames"></a>

#### lora_frames(LoRaフレーム)

出口から届いた LoRa のフレーム（生のまま）

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | フレーム番号 | bigint unsigned |  |  | PK 自動で増える |  |
| 2 | `gateway_device_id` | 出口の端末番号 | smallint unsigned |  |  | FK | 出口の端末 |
| 3 | `raw` | 生データ | varbinary(64) |  |  |  | フレームのバイト列そのまま |
| 4 | `rssi` | 受信強度 | smallint | ○ | NULL |  | dBm |
| 5 | `snr` | SN比 | tinyint | ○ | NULL |  | dB × 4（符号つき） |
| 6 | `age_ms` | 滞留時間 | int unsigned | ○ | NULL |  | 出口が溜めていた時間 |
| 7 | `is_valid_mic` | 署名一致 | boolean | ○ | NULL |  | 署名が合ったか |
| 8 | `received_at` | 受信日時 | datetime(3) |  | CURRENT_TIMESTAMP(3) |  |  |

- 外部キー `gateway_device_id` → `devices.id`
- 索引 `fk_lora_frames_devices` (gateway_device_id)
- 索引 `idx_lora_frames_received_at` (received_at)
- サーバーが書く処理: **まだない**
- サーバーが読む処理: **まだない**

<a id="voice_clips"></a>

#### voice_clips(音声)

音声【案】。端末が POST /api/voice で送った音の記録。音のファイルそのものは DB に入れず、サーバーのフォルダー(VOICE_DIR)に置く。文字起こしが終わったら messages(kind = transcript)として配り、message_id に結ぶ

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | 音声番号 | bigint unsigned |  |  | PK 自動で増える |  |
| 2 | `device_id` | 端末番号 | smallint unsigned |  |  | FK | 話した端末 |
| 3 | `channel_id` | チャンネル番号 | smallint unsigned |  |  |  | 宛先のチャンネル（消しても番号は残すので外部キーなし） |
| 4 | `seq` | 端末の連番 | smallint unsigned |  |  |  | 端末の番号（同じ番号がもう一度来たら送り直し） |
| 5 | `duration_ms` | 長さ | int unsigned |  |  |  |  |
| 6 | `bytes` | サイズ | int unsigned |  |  |  |  |
| 7 | `status` | 状態 | enum('queued','done','empty','failed') |  |  |  | 文字起こし待ち／配った／声が無かった／あきらめた |
| 8 | `text` | 文字起こし | text | ○ | NULL |  | 文字にした文（切り詰める前） |
| 9 | `error` | エラー | varchar(255) | ○ | NULL |  |  |
| 10 | `message_id` | 送信文番号 | bigint unsigned | ○ | NULL |  | 配った messages.id |
| 11 | `attempts` | 試行回数 | tinyint unsigned |  | 0 |  |  |
| 12 | `received_at` | 受信日時 | datetime(3) |  |  |  |  |
| 13 | `done_at` | 完了日時 | datetime(3) | ○ | NULL |  |  |

- 外部キー `device_id` → `devices.id`
- 番号で指す(外部キーなし) `channel_id` → `channels.id`: チャンネルを消しても番号は残す
- 番号で指す(外部キーなし) `message_id` → `messages.id`: 文字起こしを配った文
- 索引 `idx_voice_clips_dup` (device_id, seq, received_at)
- 索引 `idx_voice_clips_received_at` (received_at)
- サーバーが書く処理: `recordVoice`、`updateVoice`
- サーバーが読む処理: `getVoice`、`listVoices`、`recordVoice`

### 下り(本部 → 現場)

<a id="messages"></a>

#### messages(送信文)

本部から送ったもの（id = mid）

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | 送信文番号 | bigint unsigned |  |  | PK 自動で増える |  |
| 2 | `kind` | 種類 | enum('text','instruction','transcript') |  |  |  |  |
| 3 | `dst_device_id` | 宛先端末番号 | smallint unsigned | ○ | NULL | FK | NULL = 全員 |
| 4 | `channel_id` | チャンネル番号 | smallint unsigned | ○ | NULL |  | 【03_server.sql で追加】 |
| 5 | `from_device_id` | 発言した端末番号 | smallint unsigned | ○ | NULL |  | 【03_server.sql で追加】 |
| 6 | `body` | 本文 | varchar(255) | ○ | NULL |  | 【03_server.sql で変更】上限はグラスの文字数しだい（リーダーに質問中） |
| 7 | `instruction_code` | 指示コード | tinyint unsigned | ○ | NULL | FK |  |
| 8 | `position_id` | ポジション番号 | tinyint unsigned | ○ | NULL |  |  |
| 9 | `seq` | 本部の連番 | smallint unsigned |  |  |  | 本部の連番 |
| 10 | `publish_state` | 送信状態 | enum('sent','failed') | ○ | NULL |  | 【03_server.sql で追加】 |
| 11 | `sent_at` | 送信日時 | datetime(3) |  | CURRENT_TIMESTAMP(3) |  |  |

- 外部キー `dst_device_id` → `devices.id`
- 外部キー `instruction_code` → `instruction_codes.code`
- 番号で指す(外部キーなし) `position_id` → `positions.id`: 外部キー `fk_messages_positions` は 03_server.sql で外した
- 番号で指す(外部キーなし) `channel_id` → `channels.id`: チャンネルを消しても番号は残す
- 番号で指す(外部キーなし) `from_device_id` → `devices.id`: NULL = 本部
- 索引 `fk_messages_instruction_codes` (instruction_code)
- 索引 `fk_messages_positions` (position_id)
- 索引 `idx_messages_dst` (dst_device_id, sent_at)
- 索引 `idx_messages_sent_at` (sent_at)
- 索引 `idx_messages_seq` (seq, sent_at)
- 制約 `chk_messages_body`: `((kind = 'instruction') or (body is not null))`
- 制約 `chk_messages_instruction`: `((kind <> 'instruction') or (instruction_code is not null))`
- サーバーが書く処理: `createMessage`、`setPublishState`
- サーバーが読む処理: `findMessagesBySeq`、`getLastMessageSeq`、`listMessages`、`messageById`

<a id="message_deliveries"></a>

#### message_deliveries(配信状況)

誰に送って、どう返ってきたか

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `message_id` | 送信文番号 | bigint unsigned |  |  | PK FK |  |
| 2 | `device_id` | 端末番号 | smallint unsigned |  |  | PK FK |  |
| 3 | `via_at_send` | 送信時の経路 | enum('wifi','lora','offline') |  |  |  |  |
| 4 | `is_skipped` | 送れなかった | boolean |  | 0 |  | 2026-11-06 追加: LoRa 中の端末に文字を送れなかった |
| 5 | `received_at` | 受信確認日時 | datetime(3) | ○ | NULL |  | 受け取った（ack 種類 3） |
| 6 | `response` | 返事 | enum('accepted','declined') | ○ | NULL |  | 了解（4）／できない（5） |
| 7 | `responded_at` | 返事日時 | datetime(3) | ○ | NULL |  |  |

- 外部キー `device_id` → `devices.id`
- 外部キー `message_id` → `messages.id`
- 索引 `fk_message_deliveries_devices` (device_id)
- サーバーが書く処理: `createMessage`、`recordAck`
- サーバーが読む処理: `listDeliveries`、`listMessages`、`recordAck`

### 記録・設定

<a id="events"></a>

#### events(送受信の原本)

受信・送信の原本。解釈の前に受け取ったそのままを残す(壊れた JSON・遺言・下りの記録も)。LoRa の生データは lora_frames で別

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | 記録番号 | bigint unsigned |  |  | PK 自動で増える |  |
| 2 | `at` | 日時 | datetime(3) |  |  |  | 受信・送信した時刻（サーバーの時計） |
| 3 | `direction` | 向き | varchar(8) |  |  |  | up / down |
| 4 | `topic` | トピック | varchar(255) |  |  |  |  |
| 5 | `payload` | 本文 | mediumtext |  |  |  | 本文そのまま。生渡しのバイナリは 16 進 |
| 6 | `result` | 結果 | varchar(16) |  |  |  | pending / accepted / duplicate / invalid / unmatched / ignored / sent / failed |
| 7 | `note` | 理由 | varchar(255) | ○ | NULL |  | 理由（v!=1、src mismatch など） |

- 索引 `idx_events_at` (at)
- サーバーが書く処理: `saveEvent`、`setEventResult`
- サーバーが読む処理: `listEvents`

<a id="server_settings"></a>

#### server_settings(サーバー設定)

端末に配る設定の版(config_rev)など、1 つだけの値

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `name` | 設定名 | varchar(32) |  |  | PK |  |
| 2 | `value` | 値 | bigint |  |  |  |  |

- サーバーが書く処理: `bumpConfigRev`
- サーバーが読む処理: `bumpConfigRev`、`getConfigRev`

<a id="admins"></a>

#### admins(管理者)

管理者のログイン

| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |
|---|---|---|---|---|---|---|---|
| 1 | `id` | 管理者番号 | int unsigned |  |  | PK 自動で増える |  |
| 2 | `login_id` | ログインID | varchar(30) |  |  | UK |  |
| 3 | `password_hash` | パスワードのハッシュ | varchar(255) |  |  |  |  |
| 4 | `name` | 氏名 | varchar(30) |  |  |  |  |
| 5 | `created_at` | 作成日時 | datetime(3) |  | CURRENT_TIMESTAMP(3) |  |  |

- 一意の索引 `login_id` (login_id)
- サーバーが書く処理: **まだない**
- サーバーが読む処理: **まだない**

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
