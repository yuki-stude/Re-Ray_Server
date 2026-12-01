// DB の設計書(ER 図＋テーブル定義書)を db/init の SQL から作る
//
// 使い方(Docker の MySQL を起動したまま):
//   npm run db:docs          docs/DB設計書.md と docs/DB設計書.html を作り直す
//   npm run db:docs:check    作り直した結果が今のファイルと違えば失敗する(CI 用)
//
// しくみ:
//   1. MySQL に一時のスキーマ reray_docs を作り、db/init/*.sql を名前の順に流す(reray の中身には触らない)
//   2. information_schema から、流した結果の表・列・キー・索引・制約を読む(01 と 03 を重ねた本当の形)
//   3. 列の説明は SQL の行末の「-- コメント」から、表の説明は CREATE TABLE の直前のコメントから取る
//   4. どの処理がその表を読み書きするかは src/storage/mysql.ts から拾う
//   5. 手書きの文章は tools/db-docs/notes.md、表のまとまりと「外部キーなしの参照」は tools/db-docs/config.json
// 生成物は手で直さない。説明を直すときは SQL のコメントか notes.md を直して作り直す。
//
// 接続: .env の DB_HOST・DB_PORT と、root(DB_ROOT_PASS)。スキーマを作るので root が要る

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import mysql from "mysql2/promise";

if (existsSync(".env")) process.loadEnvFile(".env");

const CHECK = process.argv.includes("--check");
const INIT_DIR = "db/init";
const OUT_MD = "docs/DB設計書.md";
const OUT_HTML = "docs/DB設計書.html";
const ER_DRAWIO_NAME = "DB_ER図.drawio";
const ER_PDF_NAME = "DB_ER図.pdf";
const ER_PNG_NAME = "DB_ER図.png";
const OUT_DRAWIO = `docs/${ER_DRAWIO_NAME}`;
const OUT_PDF = `docs/${ER_PDF_NAME}`;
const OUT_PNG = `docs/${ER_PNG_NAME}`;
const NOTES = "tools/db-docs/notes.md";
const CONFIG = "tools/db-docs/config.json";
const STORAGE = "src/storage/mysql.ts";
const DOCS_DB = "reray_docs";
const SPLIT = "<!-- ここに自動生成の部分が入る -->";

// ---------- 型 ----------
type Column = {
  name: string;
  type: string; // COLUMN_TYPE(例: smallint unsigned)
  dataType: string; // DATA_TYPE(例: smallint)
  nullable: boolean;
  default: string | null;
  key: string; // PRI / UNI / MUL / ""
  extra: string;
  comment: string;
  addedIn: string | null; // ALTER で足したファイル
  modifiedIn: string | null;
};
type Fk = { name: string; column: string; refTable: string; refColumn: string; onDelete: string };
type SoftRef = { table: string; column: string; refTable: string; refColumn: string; note: string };
type Index = { name: string; unique: boolean; columns: string[] };
type Table = {
  name: string;
  comment: string;
  createdIn: string;
  columns: Column[];
  fks: Fk[];
  softRefs: SoftRef[];
  indexes: Index[];
  checks: { name: string; clause: string }[];
  writers: string[];
  readers: string[];
};
type Config = {
  groups: { name: string; tables: string[] }[];
  softRefs: SoftRef[];
  tableDescriptions?: Record<string, string>; // SQL のコメントで足りない表の説明(あればこちらを使う)
  erLayout?: string[][]; // ER 図の箱の並び(左の列から、上から)
  logicalNames?: Record<string, Record<string, string>>; // 表と列の日本語名。"_" が表の名前
};

// ---------- 1. SQL のファイルとコメントを読む ----------
const sqlFiles = readdirSync(INIT_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const sqlTexts = sqlFiles.map((f) => ({ file: f, text: readFileSync(join(INIT_DIR, f), "utf8").replace(/\r\n/g, "\n") }));

type Parsed = {
  tableOrder: string[];
  tableComment: Map<string, string>;
  tableFile: Map<string, string>;
  colComment: Map<string, string>; // "表.列"
  added: Map<string, string>;
  modified: Map<string, string>;
  declaredFks: Map<string, { table: string; column: string; refTable: string; refColumn: string }>;
  droppedFks: Map<string, string>; // 外部キー名 → 外したファイル
};

function parseSql(): Parsed {
  const p: Parsed = {
    tableOrder: [],
    tableComment: new Map(),
    tableFile: new Map(),
    colComment: new Map(),
    added: new Map(),
    modified: new Map(),
    declaredFks: new Map(),
    droppedFks: new Map(),
  };
  for (const { file, text } of sqlTexts) {
    let pending: string[] = []; // 直前のコメント行
    let ctx: { table: string; kind: "create" | "alter" } | null = null;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (line.startsWith("--")) {
        if (!ctx) pending.push(line.replace(/^[-\s]+/, "").replace(/\s*-{3,}\s*$/, "").trim());
        continue;
      }
      if (line === "") {
        if (!ctx) pending = [];
        continue;
      }
      const [code = "", ...rest] = line.split(/\s--\s?/);
      const comment = rest.join(" -- ").trim();
      let m: RegExpMatchArray | null;
      if ((m = code.match(/^CREATE TABLE (\w+)/i))) {
        ctx = { table: m[1]!, kind: "create" };
        if (!p.tableOrder.includes(m[1]!)) p.tableOrder.push(m[1]!);
        p.tableComment.set(m[1]!, pending.filter(Boolean).join(" "));
        p.tableFile.set(m[1]!, file);
      } else if ((m = code.match(/^ALTER TABLE (\w+)\s*(.*)$/i))) {
        ctx = { table: m[1]!, kind: "alter" };
        handleAlter(m[1]!, m[2]!, comment, file);
      } else if (ctx?.kind === "create") {
        const fk = code.match(/CONSTRAINT\s+(\w+)\s+FOREIGN KEY\s*\((\w+)\)\s*REFERENCES\s+(\w+)\s*\((\w+)\)/i);
        if (fk) p.declaredFks.set(fk[1]!, { table: ctx.table, column: fk[2]!, refTable: fk[3]!, refColumn: fk[4]! });
        const col = code.match(/^(\w+)\s+(?!KEY\b)[A-Z]/i);
        if (col && !/^(CONSTRAINT|INDEX|PRIMARY|UNIQUE|KEY|CHECK)$/i.test(col[1]!) && comment) {
          p.colComment.set(`${ctx.table}.${col[1]!}`, comment);
        }
      } else if (ctx?.kind === "alter") {
        handleAlter(ctx.table, code, comment, file);
      }
      if (ctx && code.trimEnd().endsWith(";")) {
        ctx = null;
        pending = [];
      }
    }
  }
  function handleAlter(table: string, code: string, comment: string, file: string) {
    let m: RegExpMatchArray | null;
    for (const d of code.matchAll(/DROP FOREIGN KEY (\w+)/gi)) p.droppedFks.set(d[1]!, file);
    if ((m = code.match(/ADD COLUMN (\w+)/i))) {
      p.added.set(`${table}.${m[1]!}`, file);
      if (comment) p.colComment.set(`${table}.${m[1]!}`, comment);
    }
    if ((m = code.match(/MODIFY (?:COLUMN )?(\w+)/i))) p.modified.set(`${table}.${m[1]!}`, file);
    if ((m = code.match(/ADD CONSTRAINT\s+(\w+)\s+FOREIGN KEY\s*\((\w+)\)\s*REFERENCES\s+(\w+)\s*\((\w+)\)/i))) {
      p.declaredFks.set(m[1]!, { table, column: m[2]!, refTable: m[3]!, refColumn: m[4]! });
    }
  }
  return p;
}

// ---------- 2. MySQL に流して information_schema を読む ----------
async function readSchema() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3307),
    user: process.env.DB_ROOT_USER || "root",
    password: process.env.DB_ROOT_PASS,
    multipleStatements: true,
    charset: "utf8mb4",
  });
  try {
    await conn.query(`DROP DATABASE IF EXISTS ${DOCS_DB}`);
    await conn.query(`CREATE DATABASE ${DOCS_DB} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
    await conn.query(`USE ${DOCS_DB}`);
    for (const { file, text } of sqlTexts) {
      try {
        await conn.query(text);
      } catch (e) {
        throw new Error(`${INIT_DIR}/${file} を流せませんでした: ${(e as Error).message}`);
      }
    }
    const q = async <T>(sql: string) => (await conn.query(sql, [DOCS_DB]))[0] as T[];
    const cols = await q<{ t: string; c: string; ty: string; dt: string; n: string; d: string | null; k: string; x: string }>(
      `SELECT TABLE_NAME t, COLUMN_NAME c, COLUMN_TYPE ty, DATA_TYPE dt, IS_NULLABLE n, COLUMN_DEFAULT d, COLUMN_KEY k, EXTRA x
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    );
    const fks = await q<{ t: string; name: string; c: string; rt: string; rc: string; del: string }>(
      `SELECT k.TABLE_NAME t, k.CONSTRAINT_NAME name, k.COLUMN_NAME c, k.REFERENCED_TABLE_NAME rt, k.REFERENCED_COLUMN_NAME rc, r.DELETE_RULE del
         FROM information_schema.KEY_COLUMN_USAGE k
         JOIN information_schema.REFERENTIAL_CONSTRAINTS r
           ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
        WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME`,
    );
    const idx = await q<{ t: string; name: string; nu: number | string; c: string }>(
      `SELECT TABLE_NAME t, INDEX_NAME name, NON_UNIQUE nu, COLUMN_NAME c
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    );
    const checks = await q<{ t: string; name: string; clause: string }>(
      `SELECT tc.TABLE_NAME t, cc.CONSTRAINT_NAME name, cc.CHECK_CLAUSE clause
         FROM information_schema.CHECK_CONSTRAINTS cc
         JOIN information_schema.TABLE_CONSTRAINTS tc
           ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME
        WHERE cc.CONSTRAINT_SCHEMA = ? ORDER BY tc.TABLE_NAME, cc.CONSTRAINT_NAME`,
    );
    return { cols, fks, idx, checks };
  } finally {
    await conn.query(`DROP DATABASE IF EXISTS ${DOCS_DB}`).catch(() => {});
    await conn.end();
  }
}

// ---------- 3. どの処理が読み書きするか(src/storage/mysql.ts) ----------
function scanStorage(): Map<string, { writers: Set<string>; readers: Set<string> }> {
  const out = new Map<string, { writers: Set<string>; readers: Set<string> }>();
  if (!existsSync(STORAGE)) return out;
  const text = readFileSync(STORAGE, "utf8");
  // メソッド(async xxx( )と、ファイルの下の方の関数(async function xxx( / function xxx( )で区切る
  // クラスのメソッド(字下げ 2 つ)と、ファイル直下の関数
  const heads = [
    ...text.matchAll(/^(?: {2}(?:private |static |public )*(?:async )?|(?:export )?(?:async )?function )(\w+)\s*[(<]/gm),
  ].filter((m) => !/^(constructor|if|for|while|switch|catch|return|await|throw)$/.test(m[1]!));
  heads.forEach((h, i) => {
    const body = text.slice(h.index!, i + 1 < heads.length ? heads[i + 1]!.index : text.length);
    for (const m of body.matchAll(/\b(INSERT INTO|UPDATE|DELETE FROM|FROM|JOIN)\s+([a-z_]+)/g)) {
      const e = out.get(m[2]!) ?? { writers: new Set(), readers: new Set() };
      (m[1]! === "FROM" || m[1]! === "JOIN" ? e.readers : e.writers).add(h[1]!);
      out.set(m[2]!, e);
    }
  });
  return out;
}

// ---------- 組み立て ----------
function cleanClause(s: string) {
  return s.replace(/`/g, "").replace(/_utf8mb4\\?'/g, "'").replace(/\\'/g, "'");
}

async function build() {
  const parsed = parseSql();
  const schema = await readSchema();
  const config = JSON.parse(readFileSync(CONFIG, "utf8")) as Config;
  LOGICAL = config.logicalNames ?? {};
  const usage = scanStorage();

  const names = [...new Set(schema.cols.map((c) => c.t as string))];
  const order = [...parsed.tableOrder.filter((t) => names.includes(t)), ...names.filter((t) => !parsed.tableOrder.includes(t)).sort()];
  const actualFkNames = new Set(schema.fks.map((f) => f.name));

  const tables: Table[] = order.map((t) => {
    const columns: Column[] = schema.cols
      .filter((c) => c.t === t)
      .map((c) => ({
        name: c.c!,
        type: c.ty!,
        dataType: c.dt!,
        nullable: c.n === "YES",
        default: c.d,
        key: c.k ?? "",
        extra: (c.x ?? "").replace(/DEFAULT_GENERATED\s*/i, "").trim(),
        comment: parsed.colComment.get(`${t}.${c.c}`) ?? "",
        addedIn: parsed.added.get(`${t}.${c.c}`) ?? null,
        modifiedIn: parsed.modified.get(`${t}.${c.c}`) ?? null,
      }));
    const fks: Fk[] = schema.fks
      .filter((f) => f.t === t)
      .map((f) => ({ name: f.name, column: f.c, refTable: f.rt, refColumn: f.rc, onDelete: f.del }));
    // SQL で付けたが、あとで外した外部キー → 番号で指す参照として残す
    const dropped: SoftRef[] = [...parsed.declaredFks]
      .filter(([n, d]) => d.table === t && !actualFkNames.has(n))
      .map(([n, d]) => ({ ...d, note: `外部キー \`${n}\` は ${parsed.droppedFks.get(n) ?? "あとで"} で外した` }));
    const softRefs = [...dropped, ...config.softRefs.filter((s) => s.table === t)];
    const indexes: Index[] = [];
    for (const i of schema.idx.filter((x) => x.t === t)) {
      const name = String(i.name);
      const found = indexes.find((x) => x.name === name);
      if (found) found.columns.push(String(i.c));
      else indexes.push({ name, unique: Number(i.nu) === 0, columns: [String(i.c)] });
    }
    const u = usage.get(t);
    return {
      name: t,
      comment: config.tableDescriptions?.[t] ?? parsed.tableComment.get(t) ?? "",
      createdIn: parsed.tableFile.get(t) ?? "",
      columns,
      fks,
      softRefs,
      indexes,
      checks: schema.checks.filter((c) => c.t === t).map((c) => ({ name: c.name, clause: cleanClause(c.clause) })),
      writers: [...(u?.writers ?? [])].sort(),
      readers: [...(u?.readers ?? [])].sort(),
    };
  });

  // 設定の誤りは止める(古い設定のまま黙って作らない)
  const problems: string[] = [];
  for (const s of config.softRefs) {
    const tb = tables.find((x) => x.name === s.table);
    if (!tb || !tb.columns.some((c) => c.name === s.column)) problems.push(`config.json の softRefs: ${s.table}.${s.column} がありません`);
    if (!tables.some((x) => x.name === s.refTable)) problems.push(`config.json の softRefs: 表 ${s.refTable} がありません`);
  }
  for (const g of config.groups) for (const t of g.tables) if (!names.includes(t)) problems.push(`config.json の groups: 表 ${t} がありません`);
  for (const t of Object.keys(config.tableDescriptions ?? {}))
    if (!names.includes(t)) problems.push(`config.json の tableDescriptions: 表 ${t} がありません`);
  if (problems.length) throw new Error(problems.join("\n"));

  const grouped = new Set(config.groups.flatMap((g) => g.tables));
  const groups = [...config.groups];
  const rest = order.filter((t) => !grouped.has(t));
  if (rest.length) groups.push({ name: "まとまり未設定(config.json の groups に足す)", tables: rest });

  const hash = createHash("sha256")
    .update(sqlTexts.map((s) => s.file + "\n" + s.text).join("\n"))
    .digest("hex")
    .slice(0, 12);
  return { tables, groups, hash, layout: config.erLayout ?? [] };
}

// ---------- 日本語の名前(論理名) ----------
let LOGICAL: Config["logicalNames"] = {};
const missingNames = new Set<string>();
function tableName(t: string): string {
  const n = LOGICAL?.[t]?.["_"];
  if (!n) missingNames.add(t);
  return n ?? t;
}
function colName(t: string, c: string): string {
  const n = LOGICAL?.[t]?.[c];
  if (!n) missingNames.add(`${t}.${c}`);
  return n ?? c;
}

// ---------- ER 図(drawio。授業の ER 図と同じ形) ----------
// 白い箱・黒い線。見出しは表の日本語名、主キーの段の下に区切り線、外部キーには「(FK)」。
// 線は主キーの行から外部キーの行へ、直角に引き、親の側が「1」、子の側が「多」(鳥の足)
const xmlAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function drawioXml(tables: Table[], layout: string[][], hash: string): string {
  const W = 260, HEAD = 32, ROW = 28, GAPX = 170, GAPY = 70, X0 = 90, LANE = 12;
  const known = new Set(layout.flat());
  const cols = [...layout.map((c) => c.filter((n) => tables.some((t) => t.name === n)))];
  const rest = tables.map((t) => t.name).filter((n) => !known.has(n));
  if (rest.length) cols.push(rest);
  const colOf = new Map<string, number>();
  cols.forEach((names, ci) => names.forEach((n) => colOf.set(n, ci)));

  // 線(外部キーと、番号で指す列)
  type Edge = { child: string; column: string; parent: string; parentColumn: string; soft: boolean };
  const edges: Edge[] = [];
  for (const t of tables) {
    for (const f of t.fks) edges.push({ child: t.name, column: f.column, parent: f.refTable, parentColumn: f.refColumn, soft: false });
    for (const s of t.softRefs) edges.push({ child: t.name, column: s.column, parent: s.refTable, parentColumn: s.refColumn, soft: true });
  }
  // 隣でない列どうしの線は、箱の上の通り道(レーン)を通す。その本数だけ箱を下げる
  const far = edges.filter((e) => Math.abs(colOf.get(e.parent)! - colOf.get(e.child)!) > 1);
  const Y0 = 100 + LANE * (far.length + 1);

  const pos = new Map<string, { x: number; y: number; col: number }>();
  let maxY = 0;
  cols.forEach((names, ci) => {
    let y = Y0;
    for (const n of names) {
      const t = tables.find((x) => x.name === n)!;
      pos.set(n, { x: X0 + ci * (W + GAPX), y, col: ci });
      y += HEAD + ROW * t.columns.length + GAPY;
    }
    maxY = Math.max(maxY, y);
  });
  // 主キーを先に並べた順の、行の真ん中の高さ
  const orderedCols = (t: Table) => [...t.columns.filter((c) => c.key === "PRI"), ...t.columns.filter((c) => c.key !== "PRI")];
  const rowY = (tn: string, cn: string) => {
    const t = tables.find((x) => x.name === tn)!;
    return pos.get(tn)!.y + HEAD + ROW * orderedCols(t).findIndex((c) => c.name === cn) + ROW / 2;
  };
  const id = (t: string, c?: string) => (c ? `t_${t}__${c}` : `t_${t}`);
  const cells: string[] = [];
  cells.push(
    `<mxCell id="title" value="${xmlAttr("Re-Ray ER図")}" style="text;html=1;align=left;verticalAlign=middle;fontSize=20;fontStyle=1;fontColor=#000000;" vertex="1" parent="1"><mxGeometry x="${X0}" y="20" width="400" height="34" as="geometry" /></mxCell>`,
    `<mxCell id="legend" value="${xmlAttr(`db/init の SQL から自動生成(版 ${hash})。実線 = 外部キー、点線 = 外部キーを付けずに番号で指す列`)}" style="text;html=1;align=left;verticalAlign=middle;fontSize=12;fontColor=#555555;" vertex="1" parent="1"><mxGeometry x="${X0}" y="56" width="900" height="24" as="geometry" /></mxCell>`,
  );
  for (const t of tables) {
    const p = pos.get(t.name)!;
    const pk = t.columns.filter((c) => c.key === "PRI");
    const ordered = orderedCols(t);
    const fkCols = new Set(t.fks.map((f) => f.column));
    cells.push(
      `<mxCell id="${xmlAttr(id(t.name))}" value="${xmlAttr(tableName(t.name))}" style="shape=table;startSize=${HEAD};container=1;collapsible=0;childLayout=tableLayout;fixedRows=1;rowLines=0;columnLines=0;html=1;align=center;verticalAlign=middle;resizeLast=1;fillColor=#FFFFFF;strokeColor=#000000;fontSize=13;fontColor=#000000;" vertex="1" parent="1"><mxGeometry x="${p.x}" y="${p.y}" width="${W}" height="${HEAD + ROW * ordered.length}" as="geometry" /></mxCell>`,
    );
    ordered.forEach((c, i) => {
      const lastPk = pk.length > 0 && i === pk.length - 1;
      const label = colName(t.name, c.name) + (fkCols.has(c.name) ? "(FK)" : "");
      cells.push(
        `<mxCell id="${xmlAttr(id(t.name, c.name))}" value="" style="shape=tableRow;horizontal=0;startSize=0;swimlaneHead=0;swimlaneBody=0;fillColor=none;collapsible=0;dropTarget=0;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;top=0;left=0;right=0;bottom=${lastPk ? 1 : 0};strokeColor=#000000;" vertex="1" parent="${xmlAttr(id(t.name))}"><mxGeometry y="${HEAD + ROW * i}" width="${W}" height="${ROW}" as="geometry" /></mxCell>`,
        `<mxCell id="${xmlAttr(id(t.name, c.name))}__c" value="${xmlAttr(label)}" style="shape=partialRectangle;connectable=0;fillColor=none;overflow=hidden;html=1;top=0;left=0;right=0;bottom=0;align=left;spacingLeft=8;verticalAlign=middle;fontSize=13;fontColor=#000000;" vertex="1" parent="${xmlAttr(id(t.name, c.name))}"><mxGeometry width="${W}" height="${ROW}" as="geometry"><mxRectangle width="${W}" height="${ROW}" as="alternateBounds" /></mxGeometry></mxCell>`,
      );
    });
  }

  // 線の通り道: 縦の線は箱と箱のすき間(gap)だけを通す。gap g は列 g の左。1 本ずつ少しずらす
  const left = (ci: number) => X0 + ci * (W + GAPX);
  const right = (ci: number) => left(ci) + W;
  const used = new Map<number, number>();
  const slot = (g: number) => {
    const k = used.get(g) ?? 0;
    used.set(g, k + 1);
    return 22 + k * LANE;
  };
  let lane = 0;
  // 親の主キーごとにまとめて、同じ行から出る線を並べる
  const sorted = [...edges].sort((x, y) => (x.parent + x.child + x.column).localeCompare(y.parent + y.child + y.column));
  for (const e of sorted) {
    const a = colOf.get(e.parent)!, b = colOf.get(e.child)!;
    const y1 = rowY(e.parent, e.parentColumn), y2 = rowY(e.child, e.column);
    const pts: [number, number][] = [];
    let exitX: number, entryX: number;
    if (a < b) {
      [exitX, entryX] = [1, 0];
      const x1 = right(a) + slot(a + 1);
      if (b === a + 1) pts.push([x1, y1], [x1, y2]);
      else {
        const ly = Y0 - LANE * ++lane;
        const x2 = left(b) - slot(b);
        pts.push([x1, y1], [x1, ly], [x2, ly], [x2, y2]);
      }
    } else if (a > b) {
      [exitX, entryX] = [0, 1];
      const x1 = left(a) - slot(a);
      if (a === b + 1) pts.push([x1, y1], [x1, y2]);
      else {
        const ly = Y0 - LANE * ++lane;
        const x2 = right(b) + slot(b + 1);
        pts.push([x1, y1], [x1, ly], [x2, ly], [x2, y2]);
      }
    } else {
      [exitX, entryX] = [0, 0];
      const x1 = left(a) - slot(a);
      pts.push([x1, y1], [x1, y2]);
    }
    const child = tables.find((x) => x.name === e.child)!;
    const col = child.columns.find((c) => c.name === e.column)!;
    const start = col.nullable ? "ERzeroToOne" : "ERone";
    const end = col.key === "UNI" ? "ERzeroToOne" : "ERoneToMany";
    const points = pts.map(([x, y]) => `<mxPoint x="${x}" y="${y}" />`).join("");
    cells.push(
      `<mxCell id="${xmlAttr(`e_${e.child}__${e.column}`)}" style="edgeStyle=none;rounded=0;html=1;exitX=${exitX};exitY=0.5;exitDx=0;exitDy=0;entryX=${entryX};entryY=0.5;entryDx=0;entryDy=0;startArrow=${start};startFill=0;endArrow=${end};endFill=0;strokeColor=#000000;${e.soft ? "dashed=1;" : ""}" edge="1" parent="1" source="${xmlAttr(id(e.parent, e.parentColumn))}" target="${xmlAttr(id(e.child, e.column))}"><mxGeometry relative="1" as="geometry"><Array as="points">${points}</Array></mxGeometry></mxCell>`,
    );
  }
  const pageW = X0 * 2 + cols.length * (W + GAPX);
  return `<mxfile host="app.diagrams.net" agent="Re-Ray tools/db-docs.ts" type="device">
  <diagram id="reray-er" name="Re-Ray ER図">
    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${pageW}" pageHeight="${maxY}" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
${cells.map((c) => "        " + c).join("\n")}
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
`;
}

// ---------- Markdown ----------

const esc = (s: string) => s.replace(/\|/g, "\\|");

function generatedMd(d: Awaited<ReturnType<typeof build>>): string {
  const { tables, groups } = d;
  const out: string[] = [];
  out.push("## ER 図", "");
  out.push(`![ER図](${ER_PNG_NAME})`, "");
  out.push(
    `元の図は [\`${ER_DRAWIO_NAME}\`](${ER_DRAWIO_NAME})(draw.io で開ける)、印刷用は [\`${ER_PDF_NAME}\`](${ER_PDF_NAME})。` +
      "実線は外部キー、点線は外部キーを付けずに番号で指している列(消しても過去の記録の番号を残すため)。親の側が「1」(縦棒、○ 付きは 0 か 1)、子の側が「多」(鳥の足)。",
    "",
  );

  out.push("## 表の一覧", "");
  out.push("| まとまり | 表 | 論理名 | 説明 | 列 | 作った場所 |", "|---|---|---|---|---|---|");
  for (const g of groups)
    for (const n of g.tables) {
      const t = tables.find((x) => x.name === n)!;
      out.push(
        `| ${g.name} | [\`${t.name}\`](#${t.name}) | ${tableName(t.name)} | ${esc(firstSentence(t.comment))} | ${t.columns.length} | ${t.createdIn} |`,
      );
    }
  out.push("");

  out.push("## テーブル定義", "");
  for (const g of groups) {
    out.push(`### ${g.name}`, "");
    for (const n of g.tables) {
      const t = tables.find((x) => x.name === n)!;
      out.push(`<a id="${t.name}"></a>`, "", `#### ${t.name}(${tableName(t.name)})`, "");
      if (t.comment) out.push(t.comment, "");
      out.push("| # | 列 | 論理名 | 型 | NULL | 既定値 | キー | 説明 |", "|---|---|---|---|---|---|---|---|");
      t.columns.forEach((c, i) => out.push(`| ${i + 1} | ${colCells(t, c).map(esc).join(" | ")} |`));
      out.push("");
      const extras: string[] = [];
      for (const f of t.fks)
        extras.push(`- 外部キー \`${f.column}\` → \`${f.refTable}.${f.refColumn}\`${f.onDelete !== "NO ACTION" && f.onDelete !== "RESTRICT" ? `(消すと ${f.onDelete})` : ""}`);
      for (const s of t.softRefs) extras.push(`- 番号で指す(外部キーなし) \`${s.column}\` → \`${s.refTable}.${s.refColumn}\`: ${s.note}`);
      for (const i of t.indexes.filter((x) => x.name !== "PRIMARY"))
        extras.push(`- ${i.unique ? "一意の索引" : "索引"} \`${i.name}\` (${i.columns.join(", ")})`);
      for (const c of t.checks) extras.push(`- 制約 \`${c.name}\`: \`${c.clause}\``);
      extras.push(`- サーバーが書く処理: ${t.writers.length ? t.writers.map((w) => `\`${w}\``).join("、") : "**まだない**"}`);
      extras.push(`- サーバーが読む処理: ${t.readers.length ? t.readers.map((w) => `\`${w}\``).join("、") : "**まだない**"}`);
      out.push(...extras, "");
    }
  }
  return out.join("\n");
}

function firstSentence(s: string) {
  const i = s.search(/[（(。]/);
  return i > 0 ? s.slice(0, i) : s;
}

function colCells(t: Table, c: Column): string[] {
  const keys = [
    c.key === "PRI" ? "PK" : "",
    t.fks.some((f) => f.column === c.name) ? "FK" : "",
    c.key === "UNI" ? "UK" : "",
    c.extra.includes("auto_increment") ? "自動で増える" : "",
  ].filter(Boolean);
  const marks = [c.addedIn ? `【${c.addedIn} で追加】` : "", c.modifiedIn ? `【${c.modifiedIn} で変更】` : ""].join("");
  const onUpdate = c.extra.match(/on update (.+)/i);
  const def = c.default === null ? (c.nullable ? "NULL" : "") : c.default;
  return [
    `\`${c.name}\``,
    colName(t.name, c.name),
    c.type === "tinyint(1)" ? "boolean" : c.type,
    c.nullable ? "○" : "",
    (def ?? "") + (onUpdate ? `(更新時 ${onUpdate[1]})` : ""),
    keys.join(" "),
    marks + c.comment,
  ];
}

function buildMd(d: Awaited<ReturnType<typeof build>>): string {
  const notes = readFileSync(NOTES, "utf8").replace(/\r\n/g, "\n");
  const [head = "", tail = ""] = notes.split(SPLIT);
  const banner = [
    "<!-- このファイルは npm run db:docs で自動生成しています。手で直さないでください(説明は SQL のコメントか tools/db-docs/notes.md を直す) -->",
    "",
  ].join("\n");
  const src = `> 元にした SQL: ${d.tables.length} 表、${sqlFiles.map((f) => `\`db/init/${f}\``).join(" → ")} を流した結果(版 \`${d.hash}\`)。SQL が変わると GitHub Actions が作り直す。`;
  return [banner, head.trim(), "", src, "", generatedMd(d), tail.trim(), ""].join("\n");
}

// ---------- HTML(印刷で PDF にできる 1 ファイル) ----------
function inline(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img class="er" src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
}

function mdToHtml(md: string): string {
  const lines = md.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith("<!--")) { i++; continue; }
    if (/^<a id="[\w]+"><\/a>$/.test(line)) { out.push(line); i++; continue; }
    if (line.startsWith("```")) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.startsWith("```"); i++) body.push(lines[i]!);
      out.push(`<pre><code>${body.join("\n").replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`);
      i++;
      continue;
    }
    const h = line.match(/^(#{1,4}) (.*)$/);
    if (h) {
      const n = h[1]!.length;
      out.push(`<h${n}>${inline(h[2]!)}</h${n}>`);
      i++;
      continue;
    }
    if (line.startsWith("|")) {
      const rows: string[] = [];
      for (; i < lines.length && lines[i]!.startsWith("|"); i++) rows.push(lines[i]!);
      const cells = (r: string) =>
        r.slice(1, -1).split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, "|")));
      const [hd = "", , ...body] = rows;
      out.push(
        `<div class="tw"><table><thead><tr>${cells(hd).map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
          body.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("") +
          "</tbody></table></div>",
      );
      continue;
    }
    if (/^\s*[-*] /.test(line)) {
      const items: string[] = [];
      for (; i < lines.length && /^\s*[-*] /.test(lines[i]!); i++) items.push(`<li>${inline(lines[i]!.replace(/^\s*[-*] /, ""))}</li>`);
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\d+\. /.test(line)) {
      const items: string[] = [];
      for (; i < lines.length && /^\d+\. /.test(lines[i]!); i++) items.push(`<li>${inline(lines[i]!.replace(/^\d+\. /, ""))}</li>`);
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }
    if (line.startsWith("> ")) {
      out.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
      i++;
      continue;
    }
    if (line.trim() === "") { i++; continue; }
    const para: string[] = [];
    for (; i < lines.length && lines[i]!.trim() !== "" && !/^(#|\||```|> |\s*[-*] |\d+\. |<)/.test(lines[i]!); i++) para.push(lines[i]!);
    if (!para.length) { out.push(inline(line)); i++; continue; }
    out.push(`<p>${inline(para.join(""))}</p>`);
  }
  return out.join("\n");
}

function buildHtml(md: string): string {
  const title = md.match(/^# (.*)$/m)?.[1] ?? "DB設計書";
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<!-- npm run db:docs で自動生成。手で直さない -->
<style>
:root { --bg:#f5f7fa; --surface:#fff; --fg:#1b2433; --muted:#5b6678; --line:#d6dce6; --accent:#1f3a5f; --accent-soft:#e3eaf3; --mark:#9a5b00;
  --font:"BIZ UDPGothic","Hiragino Sans","Yu Gothic",sans-serif; --code:"Consolas","M PLUS 1 Code",ui-monospace,monospace; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#11161f; --surface:#182030; --fg:#e4e9f1; --muted:#9aa5b8; --line:#2c3850; --accent:#8fb3e0; --accent-soft:#1f2c42; --mark:#f0b860; color-scheme:dark; } }
:root[data-theme="dark"] { --bg:#11161f; --surface:#182030; --fg:#e4e9f1; --muted:#9aa5b8; --line:#2c3850; --accent:#8fb3e0; --accent-soft:#1f2c42; --mark:#f0b860; color-scheme:dark; }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font-family:var(--font); line-height:1.7; }
main { max-width:1080px; margin:0 auto; padding:24px 16px 64px; }
h1 { font-size:1.7rem; color:var(--accent); margin:0 0 8px; }
h2 { font-size:1.35rem; border-bottom:2px solid var(--accent); padding-bottom:4px; margin-top:2.4em; }
h3 { font-size:1.15rem; margin-top:2em; color:var(--accent); }
h4 { font-size:1.05rem; margin:1.8em 0 .4em; font-family:var(--code); }
code { font-family:var(--code); font-size:.92em; background:var(--accent-soft); padding:0 .25em; border-radius:3px; }
blockquote { margin:1em 0; padding:8px 12px; border-left:4px solid var(--accent); background:var(--surface); color:var(--muted); }
.tw { overflow-x:auto; }
table { border-collapse:collapse; width:100%; background:var(--surface); font-size:.9rem; }
th, td { border:1px solid var(--line); padding:4px 8px; text-align:left; vertical-align:top; }
th { background:var(--accent-soft); white-space:nowrap; }
td:nth-child(2) code, td:first-child code { white-space:nowrap; }
pre { background:var(--surface); border:1px solid var(--line); padding:12px; overflow-x:auto; border-radius:6px; }
img.er { display:block; max-width:100%; height:auto; background:#fff; border:1px solid var(--line); border-radius:6px; }
ul, ol { padding-left:1.4em; }
@media print {
  body { background:#fff; color:#000; font-size:10pt; }
  main { max-width:none; padding:0; }
  h2 { break-before:page; }
  h4, table { break-inside:avoid-page; }
  .tw { overflow:visible; }
  img.er { border:none; }
}
</style>
</head>
<body>
<main>
${mdToHtml(md)}
</main>
</body>
</html>
`;
}

// ---------- PDF・PNG の書き出し(draw.io の本体を使う) ----------
// 探す順: 環境変数 DRAWIO_BIN → Windows の標準の場所 → PATH の drawio。
// CI(Linux)では xvfb-run の下で動かし、DRAWIO_EXTRA_ARGS に --no-sandbox などを入れる
function findDrawio(): string | null {
  if (process.env.DRAWIO_BIN) return process.env.DRAWIO_BIN;
  const win = "C:\\Program Files\\draw.io\\draw.io.exe";
  if (process.platform === "win32" && existsSync(win)) return win;
  const r = spawnSync(process.platform === "win32" ? "where" : "which", ["drawio"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0]!.trim() : null;
}

function exportEr(): boolean {
  const bin = findDrawio();
  if (!bin) {
    console.warn(`draw.io が見つからないので ${OUT_PDF}・${OUT_PNG} は作り直していません(DRAWIO_BIN で場所を指定できます)`);
    return false;
  }
  const extra = (process.env.DRAWIO_EXTRA_ARGS ?? "").split(/\s+/).filter(Boolean);
  const run = (args: string[]) => {
    const r = spawnSync(bin, [...extra, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`draw.io の書き出しに失敗しました: ${r.stderr || r.stdout || r.error?.message}`);
  };
  run(["-x", "-f", "pdf", "--crop", "-b", "20", "-o", OUT_PDF, OUT_DRAWIO]);
  run(["-x", "-f", "png", "-s", "2", "-b", "20", "-o", OUT_PNG, OUT_DRAWIO]);
  return true;
}

// ---------- 実行 ----------
const FORCE_EXPORT = process.argv.includes("--export");
const d = await build();
const drawio = drawioXml(d.tables, d.layout, d.hash);
const md = buildMd(d);
const html = buildHtml(md);
if (missingNames.size) console.warn(`日本語名(config.json の logicalNames)が無いもの: ${[...missingNames].join("、")}`);
// テキストのものだけ比べる(PDF・PNG は書き出すたびにバイトが変わるので、drawio が変わったときだけ作り直す)
const outputs: [string, string][] = [
  [OUT_MD, md],
  [OUT_HTML, html],
  [OUT_DRAWIO, drawio],
];
const same = (p: string, s: string) => existsSync(p) && readFileSync(p, "utf8").replace(/\r\n/g, "\n") === s;
if (CHECK) {
  const stale = outputs.filter(([p, s]) => !same(p, s)).map(([p]) => p);
  if (!existsSync(OUT_PDF) || !existsSync(OUT_PNG)) stale.push(`${OUT_PDF}・${OUT_PNG}(ありません)`);
  if (stale.length) {
    console.error(`DB 設計書が SQL と合っていません: ${stale.join("、")}\n  npm run db:docs を流して、できたファイルもコミットしてください。`);
    process.exit(1);
  }
  console.log(`DB 設計書は最新です(${d.tables.length} 表、版 ${d.hash})`);
} else {
  const erChanged = !same(OUT_DRAWIO, drawio) || !existsSync(OUT_PDF) || !existsSync(OUT_PNG);
  for (const [p, s] of outputs) if (!same(p, s)) writeFileSync(p, s);
  const exported = (erChanged || FORCE_EXPORT) && exportEr();
  console.log(
    `作りました: ${OUT_MD}、${OUT_HTML}、${OUT_DRAWIO}${exported ? `、${OUT_PDF}、${OUT_PNG}` : ""}(${d.tables.length} 表、版 ${d.hash})`,
  );
}
