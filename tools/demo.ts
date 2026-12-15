// 発表用のデモ(仮の端末 5 台。4 台が 1 台ずつ「了解」を返し、1 台だけ返事をしない)
//
// 使い方(サーバーを起動したまま、別のターミナルで。Ctrl+C で止める):
//   npx tsx tools/demo.ts                    dev-005 が返事をしない
//   npx tsx tools/demo.ts --silent dev-003   返事をしない端末を変える
//   npx tsx tools/demo.ts --count 4          dev-001〜004 の 4 台だけ動かす(dev-005 はつながない。4 台とも返事をする)
//   npx tsx tools/demo.ts --gap 3            返事の間隔(秒。既定 2.5)
//
// 管理画面の「一斉送信」で指示を送ると、全員がすぐ「届いた」を返し、3 秒後から 1 台ずつ「了解」を返す。
// 返事をしない端末も、つながったままで「届いた」は返す(= 届いたのに返事がない人)。何度送っても同じ動きをする。
// 画面は 2 秒ごとに読み直すので、間隔を 2 秒より短くすると、2 人ぶんが一度に増えることがある。
//
// 偽の端末と同じ ID を使うので DEV_TOOLS=0 で使う(scenario.ts と同じ)。
// 2026-12-15 追加

import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import mqtt, { type MqttClient } from "mqtt";

if (existsSync(".env")) process.loadEnvFile(".env");
const URL = process.env.MQTT_URL || "mqtt://localhost:1883";

const { values } = parseArgs({
  options: {
    silent: { type: "string", default: "dev-005" },
    gap: { type: "string", default: "2.5" },
    count: { type: "string", default: "5" },
  },
});
const ALL = ["dev-001", "dev-002", "dev-003", "dev-004", "dev-005"];
const count = Number(values.count);
if (!Number.isInteger(count) || count < 1 || count > ALL.length) throw new Error(`--count は 1〜${ALL.length} にしてください`);
const IDS = ALL.slice(0, count);
const FIRST_REPLY_SEC = 3;
const gap = Number(values.gap);
if (!ALL.includes(values.silent)) throw new Error(`--silent は ${ALL.join("、")} のどれかにしてください`);
if (!(gap > 0)) throw new Error("--gap は 0 より大きい秒数にしてください");

const repliers = IDS.filter((id) => id !== values.silent);
const now = () => Math.floor(Date.now() / 1000);
const time = () => new Date().toLocaleTimeString("ja-JP", { hour12: false });

async function start(id: string, index: number): Promise<MqttClient> {
  let seq = Math.floor(Math.random() * 65536); // 端末と同じく乱数から
  let mode = "normal";
  const client = mqtt.connect(URL, {
    clientId: id,
    clean: true, // 前のデモで溜まった下りに返事をしないように、まっさらから始める
    protocolVersion: 4,
    keepalive: 30,
    will: {
      topic: `reray/v1/up/${id}/status`,
      payload: Buffer.from(JSON.stringify({ v: 1, type: "status", src: id, online: false })),
      qos: 1,
      retain: false,
    },
    ...(process.env.MQTT_USER && { username: process.env.MQTT_USER }),
    ...(process.env.MQTT_PASS && { password: process.env.MQTT_PASS }),
  });
  const publish = (type: "status" | "ack", body: Record<string, unknown>) => {
    seq = (seq + 1) & 0xffff;
    client.publish(`reray/v1/up/${id}/${type}`, JSON.stringify({ v: 1, type, src: id, seq, ts: now(), ...body }), { qos: 1 });
  };
  const status = () => publish("status", { battery: 90 - index * 4, glass: true, via: "wifi", mode });

  client.on("message", (_topic, raw) => {
    const msg = JSON.parse(raw.toString("utf8")) as { type?: string; mid?: number; icode?: number; mode?: string; body?: string };
    if (msg.type === "mode" && msg.mode) {
      mode = msg.mode;
      status();
      return;
    }
    if (msg.type !== "text" || typeof msg.mid !== "number") return;
    const mid = msg.mid;
    if (index === 0) console.log(`\n${time()} 本部から: ${msg.body ?? ""}`);
    publish("ack", { ack_mid: mid, ack_kind: 3 }); // 届いた
    if (msg.icode === undefined) return; // 了解は指示にだけ返す
    const order = repliers.indexOf(id);
    if (order < 0) return; // この端末は返事をしない
    setTimeout(() => {
      publish("ack", { ack_mid: mid, ack_kind: 4 }); // 了解
      console.log(`${time()} ${id} 了解(${order + 1} 人目)`);
      if (order === repliers.length - 1 && IDS.includes(values.silent)) console.log(`${time()} ${values.silent} は返事をしません`);
    }, (FIRST_REPLY_SEC + order * gap) * 1000);
  });

  await new Promise<void>((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("error", reject);
  });
  await client.subscribeAsync([`reray/v1/down/${id}/#`, "reray/v1/down/all/#"], { qos: 1 });
  status();
  setInterval(status, 30_000);
  return client;
}

const clients = await Promise.all(IDS.map(start));
console.log(`仮の端末 ${IDS.length} 台がつながりました(${IDS.join("、")})。${IDS.includes(values.silent) ? `返事をしないのは ${values.silent}` : "全員が返事をします"}。管理画面の「一斉送信」から指示を送ってください(Ctrl+C で止める)`);

// 止めたら、画面でも「切れた」になるように、遺言が流れる切り方をする
process.on("SIGINT", () => {
  for (const c of clients) c.stream.destroy();
  process.exit(0);
});
