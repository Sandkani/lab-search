import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSql } from './labs.js';

const STORE = join(process.cwd(), 'data', 'admin-files.json');
const MAX_BYTES = 2_500_000;

let tableReady = false;

function safeName(name) {
  const base = String(name || 'file').split(/[/\\]/).pop().trim();
  const cleaned = base.replace(/[^\w.\- ()\u0E00-\u0E7F]/g, '_').slice(0, 180);
  return cleaned || 'file';
}

function decodeContent(content) {
  const clean = String(content || '').replace(/\s/g, '');
  if (!clean || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error('ข้อมูลไฟล์ไม่ถูกต้อง');
  }
  const bytes = Buffer.from(clean, 'base64').length;
  if (!bytes) throw new Error('ไฟล์ว่าง');
  if (bytes > MAX_BYTES) throw new Error('ไฟล์ใหญ่เกิน 2.5 MB');
  return { clean, bytes };
}

function metaOf(row) {
  return {
    id: Number(row.id),
    filename: row.filename,
    mime: row.mime || '',
    size: Number(row.size_bytes ?? row.size ?? 0),
    updatedAt: row.updated_at || row.updatedAt || null,
  };
}

async function ensureTable(sql) {
  if (tableReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS admin_files (
      id          SERIAL PRIMARY KEY,
      filename    TEXT NOT NULL,
      mime        TEXT DEFAULT '',
      size_bytes  INTEGER DEFAULT 0,
      content     TEXT NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  tableReady = true;
}

function loadJsonStore() {
  if (!existsSync(STORE)) return [];
  const parsed = JSON.parse(readFileSync(STORE, 'utf8'));
  return Array.isArray(parsed) ? parsed : [];
}

function saveJsonStore(rows) {
  try {
    writeFileSync(STORE, JSON.stringify(rows), 'utf8');
  } catch {
    throw new Error('บันทึกไฟล์ไม่ได้ — บนเซิร์ฟเวอร์ต้องตั้ง DATABASE_URL');
  }
}

export async function listFiles() {
  const sql = getSql();
  if (!sql) {
    return loadJsonStore()
      .map(metaOf)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }
  await ensureTable(sql);
  const rows = await sql`
    SELECT id, filename, mime, size_bytes, updated_at
    FROM admin_files
    ORDER BY updated_at DESC, id DESC
  `;
  return rows.map(metaOf);
}

export async function getFile(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) return null;
  const sql = getSql();
  if (!sql) {
    const row = loadJsonStore().find((item) => Number(item.id) === numId);
    return row ? { ...metaOf(row), content: row.content } : null;
  }
  await ensureTable(sql);
  const rows = await sql`
    SELECT id, filename, mime, size_bytes, content, updated_at
    FROM admin_files
    WHERE id = ${numId}
  `;
  if (!rows.length) return null;
  return { ...metaOf(rows[0]), content: rows[0].content };
}

export async function saveFile({ id, filename, mime, content }) {
  const { clean, bytes } = decodeContent(content);
  const name = safeName(filename);
  const type = String(mime || '').slice(0, 180);
  const sql = getSql();

  if (!sql) {
    const rows = loadJsonStore();
    const now = new Date().toISOString();
    if (id) {
      const numId = Number(id);
      const index = rows.findIndex((item) => Number(item.id) === numId);
      if (index < 0) throw new Error('ไม่พบไฟล์');
      rows[index] = {
        ...rows[index],
        filename: name,
        mime: type,
        size_bytes: bytes,
        content: clean,
        updated_at: now,
      };
      saveJsonStore(rows);
      return metaOf(rows[index]);
    }
    const nextId = rows.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
    const row = {
      id: nextId,
      filename: name,
      mime: type,
      size_bytes: bytes,
      content: clean,
      updated_at: now,
    };
    rows.push(row);
    saveJsonStore(rows);
    return metaOf(row);
  }

  await ensureTable(sql);
  if (id) {
    const numId = Number(id);
    const rows = await sql`
      UPDATE admin_files
      SET filename = ${name},
          mime = ${type},
          size_bytes = ${bytes},
          content = ${clean},
          updated_at = NOW()
      WHERE id = ${numId}
      RETURNING id, filename, mime, size_bytes, updated_at
    `;
    if (!rows.length) throw new Error('ไม่พบไฟล์');
    return metaOf(rows[0]);
  }
  const rows = await sql`
    INSERT INTO admin_files (filename, mime, size_bytes, content)
    VALUES (${name}, ${type}, ${bytes}, ${clean})
    RETURNING id, filename, mime, size_bytes, updated_at
  `;
  return metaOf(rows[0]);
}

export async function deleteFile(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw new Error('ไม่พบไฟล์');
  const sql = getSql();
  if (!sql) {
    const rows = loadJsonStore();
    const next = rows.filter((item) => Number(item.id) !== numId);
    if (next.length === rows.length) throw new Error('ไม่พบไฟล์');
    saveJsonStore(next);
    return { ok: true };
  }
  await ensureTable(sql);
  const rows = await sql`DELETE FROM admin_files WHERE id = ${numId} RETURNING id`;
  if (!rows.length) throw new Error('ไม่พบไฟล์');
  return { ok: true };
}
