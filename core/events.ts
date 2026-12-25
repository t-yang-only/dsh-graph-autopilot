/** 事件流：events.jsonl 是全部状态的唯一真相源（R-02）。 */

import { readFileSync, existsSync, mkdirSync, openSync, readSync, writeSync, fsyncSync, closeSync, unlinkSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, type Hash } from "node:crypto";
import { invalidate as invalidateBoardCache } from "./cache-state.ts";
import { STATUSES } from "./machine.ts";
import { isProcessAlive, syncDirectorySafely } from "./platform.ts";

export interface GraphEvent {
  ts: string;
  actor: string;
  event: string;
  goal?: string;
  details: Record<string, any>;
}

export function nowIso(): string {
  // 本地时区 ISO（含偏移），与历史手写事件（+08:00）保持一致
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const mm = String(Math.abs(off) % 60).padStart(2, "0");
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${hh}:${mm}`
  );
}

/** 毫秒精度 nowIso：boardProjection 的 generated_at 使用它（g-171），
 *  与 updated_at（goal.md mtimeMs，毫秒级）同秒比较时不会被秒级截断产生负 age。 */
export function nowIsoMs(): string {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const mm = String(Math.abs(off) % 60).padStart(2, "0");
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `.${String(d.getMilliseconds()).padStart(3, "0")}${sign}${hh}:${mm}`
  );
}

export function appendEvent(
  root: string,
  ev: Omit<GraphEvent, "ts"> & { ts?: string },
): GraphEvent {
  const rec: GraphEvent = { ts: ev.ts ?? nowIso(), ...ev } as GraphEvent;
  const key = resolve(root), file = join(root, "events.jsonl");
  const cached = eventSnapshots.get(key);
  let reusable = false;
  try { reusable = !!cached?.appendSafe && cached.fingerprint === eventFileIdentity(file).fingerprint; }
  catch { /* A missing or changed file must be validated on the next read. */ }
  const serialized = JSON.stringify(rec) + "\n";
  // Write and fsync the complete JSONL record before publishing the cache. This
  // prevents a successful tool call from being followed by a torn event after
  // a host crash or forced process termination.
  const fd = openSync(file, "a");
  try {
    writeSync(fd, serialized, undefined, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncDirectorySafely(root);
  if (cached) {
    clearEventSnapshots(key);
    if (reusable) {
      try {
        const after = eventFileIdentity(file);
        if (after.bytes === cached.bytes + Buffer.byteLength(serialized) &&
            after.fingerprint.split(':').slice(0, 2).join(':') === cached.fingerprint.split(':').slice(0, 2).join(':')) {
          // Detach from the caller: appendEvent() still returns a mutable record.
          const added = JSON.parse(serialized) as GraphEvent;
          if (added.event && added.actor) {
            const events = Object.freeze([...cached.events, ...freezeEventSnapshot([added])]);
            storeEventSnapshot(key, { ...after, events, appendSafe: true,
              prefixHash: cached.prefixHash.copy().update(serialized), lineCount: cached.lineCount + 1 });
          }
        }
      } catch { /* Cache maintenance must not alter successful durable writes. */ }
    }
  }
  try {
    invalidateBoardCache(root);
  } catch {
    /* 忽略缓存失效失败 */
  }
  return rec;
}

export function readEvents(root: string): GraphEvent[] {
  const file = join(root, "events.jsonl");
  if (!existsSync(file)) return [];
  return parseEventLines(readFileSync(file, "utf8"));
}

function parseEventLines(text: string, lineOffset = 0): GraphEvent[] {
  const out: GraphEvent[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec: GraphEvent;
    try {
      rec = JSON.parse(line);
    } catch {
      throw new Error(`events.jsonl 第 ${lineOffset + i + 1} 行不是合法 JSON`);
    }
    if (!rec.event || !rec.actor) {
      throw new Error(`events.jsonl 第 ${lineOffset + i + 1} 行缺少 event/actor 字段`);
    }
    out.push(rec);
  }
  return out;
}

type EventSnapshot = { fingerprint: string; bytes: number; events: readonly GraphEvent[]; appendSafe: boolean; prefixHash: Hash; lineCount: number };
const eventSnapshots = new Map<string, EventSnapshot>();
const MAX_SNAPSHOT_ROOTS = 4;
const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;
let snapshotBytes = 0;
const EMPTY_SNAPSHOT: readonly GraphEvent[] = Object.freeze([]);

/** Drop derived data only; the durable event file is never modified. */
export function clearEventSnapshots(root?: string): void {
  if (root === undefined) { eventSnapshots.clear(); snapshotBytes = 0; return; }
  const key = resolve(root), prior = eventSnapshots.get(key);
  if (prior) { snapshotBytes -= prior.bytes; eventSnapshots.delete(key); }
}

function eventFileIdentity(file: string) {
  const st = statSync(file, { bigint: true });
  return { bytes: Number(st.size), fingerprint: [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.birthtimeNs].join(':') };
}

function storeEventSnapshot(key: string, snapshot: EventSnapshot): void {
  if (snapshot.bytes > MAX_SNAPSHOT_BYTES) return;
  while (eventSnapshots.size >= MAX_SNAPSHOT_ROOTS || snapshotBytes + snapshot.bytes > MAX_SNAPSHOT_BYTES) {
    const oldest = eventSnapshots.keys().next().value;
    if (oldest === undefined) break;
    clearEventSnapshots(oldest);
  }
  eventSnapshots.set(key, snapshot); snapshotBytes += snapshot.bytes;
}

/** A valid final record without a newline cannot safely accept a cached append. */
function hasAppendBoundary(file: string, bytes: number): boolean {
  if (!bytes) return true;
  const fd = openSync(file, 'r');
  try {
    const last = Buffer.alloc(1);
    return readSync(fd, last, 0, 1, bytes - 1) === 1 && last[0] === 10;
  } finally { closeSync(fd); }
}

/** Iterative traversal avoids adding a recursion-depth limit to valid JSON logs. */
function freezeEventSnapshot(events: GraphEvent[]): readonly GraphEvent[] {
  const pending: object[] = [events];
  while (pending.length) {
    const item = pending.pop()!;
    for (const value of Object.values(item)) if (value !== null && typeof value === 'object') pending.push(value);
    Object.freeze(item);
  }
  return events;
}

/**
 * Internal read-only view for projections and scheduling. Check disk metadata on
 * every call; never return a cached good view after a corrupt or missing rewrite.
 * readEvents() retains its independent, mutable return values for existing users.
 */
export function readEventSnapshot(root: string): readonly GraphEvent[] {
  const key = resolve(root), file = join(key, 'events.jsonl');
  let before: ReturnType<typeof eventFileIdentity>;
  try { before = eventFileIdentity(file); }
  catch (error) {
    clearEventSnapshots(key);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_SNAPSHOT;
    throw error;
  }
  const cached = eventSnapshots.get(key);
  if (cached?.fingerprint === before.fingerprint) {
    eventSnapshots.delete(key); eventSnapshots.set(key, cached);
    return cached.events;
  }
  clearEventSnapshots(key);
  const raw = readFileSync(file);
  let prefixHash = createHash('sha256');
  let incremental = false;
  if (cached?.appendSafe && raw.length > cached.bytes) {
    // A larger file is not proof of append-only writing: verify every prefix byte.
    // Hash in native code, then parse/freeze only the newly appended records.
    prefixHash.update(raw.subarray(0, cached.bytes));
    incremental = prefixHash.copy().digest('hex') === cached.prefixHash.copy().digest('hex');
  }
  const tail = incremental ? raw.subarray(cached!.bytes) : raw;
  if (!incremental) prefixHash = createHash('sha256');
  prefixHash.update(tail);
  const additions = freezeEventSnapshot(parseEventLines(tail.toString('utf8'), incremental ? cached!.lineCount : 0));
  const events = incremental ? Object.freeze([...cached!.events, ...additions]) : additions;
  let lineCount = incremental ? cached!.lineCount : 0;
  for (let offset = tail.indexOf(10); offset !== -1; offset = tail.indexOf(10, offset + 1)) lineCount++;
  // A concurrent writer may have changed the file during parsing. Return this
  // read, as before, but never label it as a reusable snapshot of the newer file.
  let after: ReturnType<typeof eventFileIdentity>, appendSafe: boolean;
  try { appendSafe = hasAppendBoundary(file, before.bytes); after = eventFileIdentity(file); } catch { return events; }
  if (before.fingerprint !== after.fingerprint || before.bytes > MAX_SNAPSHOT_BYTES) return events;
  storeEventSnapshot(key, { ...before, events, appendSafe, prefixHash, lineCount });
  return events;
}

/**
 * 从事件流重建各版本泳道最终状态：
 * version.created → 存活；version.renamed → slug 变更；version.deleted → 删除。
 * version.released → 状态 released；version.status_changed → 状态切换（g-135）。
 * 返回 Map<slug, { alive, meta }>，其中 alive=false 表示已删除。
 */
export function replayVersionLanes(events: readonly GraphEvent[]): Map<string, { alive: boolean; meta: Record<string, any> }> {
  const lanes = new Map<string, { alive: boolean; meta: Record<string, any> }>();
  for (const ev of events) {
    if (ev.event === "version.created") {
      const slug = ev.details?.version;
      if (!slug) continue;
      lanes.set(slug, {
        alive: true,
        meta: {
          id: ev.details.version_id ?? null,
          name: ev.details.name ?? slug,
          status: ev.details.status ?? "planning",
          created_at: ev.details.created_at ?? ev.ts,
        },
      });
    } else if (ev.event === "version.renamed") {
      const oldSlug = ev.details?.old_slug;
      const newSlug = ev.details?.new_slug;
      if (!oldSlug || !newSlug) continue;
      const existing = lanes.get(oldSlug);
      if (existing && existing.alive) {
        lanes.delete(oldSlug);
        lanes.set(newSlug, {
          alive: true,
          meta: {
            ...existing.meta,
            name: ev.details.new_name ?? existing.meta.name,
          },
        });
      }
    } else if (ev.event === "version.deleted") {
      const slug = ev.details?.version;
      if (!slug) continue;
      const existing = lanes.get(slug);
      if (existing) {
        lanes.set(slug, { ...existing, alive: false });
      }
    } else if (ev.event === "version.released") {
      // g-135：版本发布事件 → 状态设为 released
      const slug = ev.details?.version;
      if (!slug) continue;
      const existing = lanes.get(slug);
      if (existing && existing.alive) {
        lanes.set(slug, {
          alive: true,
          meta: { ...existing.meta, status: "released" },
        });
      }
    } else if (ev.event === "version.status_changed") {
      // g-135：版本状态切换事件（如 working → active）
      const slug = ev.details?.version;
      if (!slug) continue;
      const existing = lanes.get(slug);
      if (existing && existing.alive) {
        lanes.set(slug, {
          alive: true,
          meta: { ...existing.meta, status: ev.details.new_status ?? existing.meta.status },
        });
      }
    }
  }
  return lanes;
}

/**
 * 从事件流重建各目标状态：
 * goal.created → draft（无 version）或 planning（有 version）；
 * goal.planned 在 draft 时 → planning；goal.transition → details.to。
 * （goal.planned 视为 planning 阶段的隐式进入，覆盖规划期未显式迁移的补记场景。）
 * g-140：goal.deleted 为终态——replay 时标记已删除目标，后续事件忽略。
 */
export function replayStatuses(events: readonly GraphEvent[]): Map<string, string> {
  const statuses = new Map<string, string>();
  for (const ev of events) {
    if (!ev.goal) continue;
    // g-140：已删除目标不再响应任何事件
    if (statuses.get(ev.goal) === "deleted") continue;
    if (ev.event === "goal.created") {
      // g-137：带 version → 初始状态 planning；不带 version → draft
      const hasVersion = ev.details?.version != null;
      statuses.set(ev.goal, hasVersion ? "planning" : "draft");
    }
    if (ev.event === "goal.planned" && statuses.get(ev.goal) === "draft") {
      statuses.set(ev.goal, "planning");
    }
    if (
      ev.event === "goal.transition" &&
      typeof ev.details?.to === "string" &&
      (STATUSES as readonly string[]).includes(ev.details.to)
    ) {
      statuses.set(ev.goal, ev.details.to);
    }
    // g-138：goal.postponed 回到 backlog → draft
    if (ev.event === "goal.postponed") {
      statuses.set(ev.goal, "draft");
    }
    // g-140：goal.deleted 终态
    if (ev.event === "goal.deleted") {
      statuses.set(ev.goal, "deleted");
    }
  }
  return statuses;
}

export type MemoryKind = "project" | "user";
export type MemoryScope = "standing" | "on_demand";

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  scope?: MemoryScope; // default: "on_demand"
  /** Internal ACL owner; non-enumerable in returned JSON. */
  owner?: string;
  /** Actor who created this memory (distinguishes human authorization vs agent self-statement). */
  created_by?: string;
  text: string;
  importance?: number;
  source_goal?: string;
  created_at: string;
  updated_at: string;
}

/** Serialize writers per graph root. mkdir is an atomic lock/CAS; the append is fsync'd. */
export function withMemoryLock<T>(root: string, fn: () => T): T {
  const memDir = join(root, "memory");
  mkdirSync(memDir, { recursive: true });
  const lock = join(memDir, ".memory.lock");
  let fd = -1;
  for (let i = 0; i < 600; i++) {
    try {
      fd = openSync(lock, "wx");
      const lease = JSON.stringify({ pid: process.pid, owner: `${process.pid}:${Date.now()}`, expires: Date.now() + 30_000 });
      writeSync(fd, lease, undefined, "utf8"); fsyncSync(fd); break;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      try {
        const lease = JSON.parse(readFileSync(lock, "utf8"));
        let alive = true;
        try {
          alive = isProcessAlive(Number(lease.pid));
        } catch {
          alive = true; // 出错保守判存活，避免在 Windows 权限异常时误抢锁
        }
        if (!alive && Number(lease.expires) < Date.now()) { unlinkSync(lock); continue; }
      } catch {}
      const wait = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(wait, 0, 0, 5);
    }
  }
  if (fd < 0) throw new Error("memory lock timeout");
  try { return fn(); } finally { closeSync(fd); try { unlinkSync(lock); } catch {} }
}

export function appendMemoryEvent(
  root: string,
  ev: Omit<GraphEvent, "ts"> & { ts?: string },
): GraphEvent {
  const rec: GraphEvent = { ts: ev.ts ?? nowIso(), ...ev } as GraphEvent;
  const memDir = join(root, "memory");
  mkdirSync(memDir, { recursive: true });
  const fd = openSync(join(memDir, "memory.jsonl"), "a");
  try {
    writeSync(fd, JSON.stringify(rec) + "\n", undefined, "utf8"); fsyncSync(fd);
    syncDirectorySafely(memDir);
  } finally { closeSync(fd); }
  return rec;
}

export function readMemoryEvents(root: string): GraphEvent[] {
  const file = join(root, "memory", "memory.jsonl");
  if (!existsSync(file)) return [];
  const out: GraphEvent[] = [];
  const lines = readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec: GraphEvent;
    try {
      rec = JSON.parse(line);
    } catch {
      // 容错损坏行（损坏行不中断整体读取与重放）
      continue;
    }
    if (!rec || typeof rec !== "object" || Array.isArray(rec) || typeof rec.event !== "string" || typeof rec.actor !== "string") {
      continue;
    }
    out.push(rec);
  }
  return out;
}

export function memoryDiagnostics(root: string): string[] {
  const file = join(root, "memory", "memory.jsonl"); if (!existsSync(file)) return [];
  const out: string[] = [];
  for (const [i, raw] of readFileSync(file, "utf8").split("\n").entries()) {
    const line = raw.trim(); if (!line) continue;
    try {
      const rec = JSON.parse(line);
      if (!rec || typeof rec !== "object" || Array.isArray(rec) || typeof rec.event !== "string" || typeof rec.actor !== "string") out.push(`memory.jsonl 第 ${i + 1} 行 schema 非法`);
      else if (!["memory.added", "memory.replaced", "memory.removed"].includes(rec.event)) out.push(`memory.jsonl 第 ${i + 1} 行事件类型非法`);
    } catch { out.push(`memory.jsonl 第 ${i + 1} 行不是合法 JSON`); }
  }
  return out;
}

export function replayMemory(events: GraphEvent[]): MemoryEntry[] {
  const entries = new Map<string, MemoryEntry>();
  for (const ev of events) {
    if (ev.event === "memory.added") {
      const id = ev.details?.id;
      const text = ev.details?.text;
      const kind = ev.details?.kind === "user" ? "user" : "project";
      const scope: MemoryScope = ev.details?.scope === "standing" ? "standing" : "on_demand";
      const created_by = typeof ev.details?.created_by === "string" ? ev.details.created_by : (ev.actor || undefined);
      if (!id || typeof text !== "string") continue;
      const entry: MemoryEntry = {
        id,
        kind,
        scope,
        created_by,
        text,
        importance: typeof ev.details?.importance === "number" ? ev.details.importance : undefined,
        source_goal: typeof ev.details?.source_goal === "string" ? ev.details.source_goal : undefined,
        created_at: ev.details?.created_at ?? ev.ts,
        updated_at: ev.details?.updated_at ?? ev.ts,
      };
      if (kind === "user") Object.defineProperty(entry, "owner", { value: ev.actor, enumerable: false, writable: true });
      entries.set(id, entry);
    } else if (ev.event === "memory.replaced") {
      const id = ev.details?.id;
      const text = ev.details?.text;
      if (!id || typeof text !== "string") continue;
      const existing = entries.get(id);
      if (existing) {
        const kind = ev.details?.kind === "user" || ev.details?.kind === "project" ? ev.details.kind : existing.kind;
        const scope = ev.details?.scope === "standing" || ev.details?.scope === "on_demand" ? ev.details.scope : (existing.scope ?? "on_demand");
        const created_by = existing.created_by ?? (typeof ev.details?.created_by === "string" ? ev.details.created_by : ev.actor);
        const updated: MemoryEntry = {
          id: existing.id, kind, scope, created_by, text,
          importance: typeof ev.details?.importance === "number" ? ev.details.importance : existing.importance,
          source_goal: typeof ev.details?.source_goal === "string" ? ev.details.source_goal : existing.source_goal,
          created_at: existing.created_at,
          updated_at: ev.details?.updated_at ?? ev.ts,
        };
        const owner = existing.owner ?? (typeof ev.details?.owner === "string" ? ev.details.owner : undefined);
        if (kind === "user" && owner) Object.defineProperty(updated, "owner", { value: owner, enumerable: false, writable: true });
        entries.set(id, updated);
      }
    } else if (ev.event === "memory.removed") {
      const id = ev.details?.id;
      if (!id) continue;
      entries.delete(id);
    }
  }
  return Array.from(entries.values());
}
