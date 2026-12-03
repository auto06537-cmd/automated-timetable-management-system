// โมดูลนี้สำรองและตรวจฐานข้อมูล SQLite.
import { constants, copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";

type SqliteStatementLike = {
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
};

type SqliteDatabaseLike = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
  close: () => void;
};

type DatabaseSyncConstructor = new (
  location: string,
  options?: { open?: boolean; readOnly?: boolean },
) => SqliteDatabaseLike;

const nodeRequire = createRequire(resolve("package.json"));
// เปิดฐานข้อมูล SQLite ด้วยโหมดที่ฟังก์ชันสำรองต้องใช้.
function openSqlite(location: string, options?: { open?: boolean; readOnly?: boolean }): SqliteDatabaseLike {
  const { DatabaseSync } = nodeRequire("node:sqlite") as { DatabaseSync: DatabaseSyncConstructor };
  return new DatabaseSync(location, options);
}

export type SqliteIntegritySummary = {
  integrityCheck: string;
  foreignKeyViolations: number;
  counts: {
    workspaces: number;
    schedules: number;
    scheduleGroups: number;
    sharedLessonGroups: number;
    scheduleVersions: number;
    scheduleVersionEntries: number;
    scheduleVersionEntryGroups: number;
    workspacePublications: number;
    auditEvents: number;
    teacherAccounts: number;
  };
  activePublications: Array<{
    workspaceId: number;
    versionId: number;
    versionNo: number;
    entryCount: number;
  }>;
};

export type BackupResult = {
  sourcePath: string;
  backupPath: string;
  sizeBytes: number;
  backupMs: number;
};

export type RestoreResult = {
  backupPath: string;
  restorePath: string;
  sizeBytes: number;
  restoreMs: number;
  verifyMs: number;
  verification: SqliteIntegritySummary;
};

// escape string ก่อนประกอบ SQL literal สำหรับ SQLite.
function escapeSqlLiteral(value: string): string {
  return value.replaceAll("'", "''");
}

/**
 * Creates a transactionally consistent online snapshot of a SQLite database using `VACUUM INTO`.
 * Safe to run while SQLite is in WAL mode without copying stale -wal/-shm sidecar files.
 */
export function backupSqliteDatabase(sourcePath: string, backupPath: string): BackupResult {
  const src = resolve(sourcePath);
  const dst = resolve(backupPath);
  if (!existsSync(src)) {
    throw new Error(`ไม่พบไฟล์ฐานข้อมูลต้นทาง: ${src}`);
  }
  if (existsSync(dst)) {
    throw new Error(`ไฟล์ปลายทางมีอยู่แล้ว กรุณาระบุชื่อไฟล์สำรองใหม่: ${dst}`);
  }
  mkdirSync(dirname(dst), { recursive: true });

  const start = performance.now();
  const db = openSqlite(src, { open: true, readOnly: false });
  try {
    db.exec(`VACUUM INTO '${escapeSqlLiteral(dst)}'`);
  } finally {
    db.close();
  }
  const backupMs = Number((performance.now() - start).toFixed(2));
  const sizeBytes = statSync(dst).size;
  return { sourcePath: src, backupPath: dst, sizeBytes, backupMs };
}

// ตรวจไฟล์สำรอง SQLite ว่าเปิดได้และมีโครงสร้างฐานข้อมูลที่ใช้ได้
export function verifySqliteDatabase(dbPath: string): SqliteIntegritySummary {
  const target = resolve(dbPath);
  if (!existsSync(target)) {
    throw new Error(`ไม่พบไฟล์ฐานข้อมูลสำหรับตรวจสอบ: ${target}`);
  }

  const db = openSqlite(target, { open: true, readOnly: true });
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    const integrityRow = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string } | undefined;
    const fkRows = db.prepare("PRAGMA foreign_key_check").all();

    // นับจำนวนแถวของตารางในฐานข้อมูลที่เปิดไว้.
    const countOf = (table: string) =>
      Number((db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c: number }).c);

    const sharedLessonGroups = Number(
      (
        db.prepare(`
          SELECT COUNT(*) AS c
          FROM "Schedule" s
          WHERE (SELECT COUNT(*) FROM "ScheduleGroup" sg WHERE sg."scheduleId" = s."id") > 1
        `).get() as { c: number }
      ).c,
    );

    const activePublications = (
      db.prepare(`
        SELECT
          wp."workspaceId" AS workspaceId,
          wp."versionId" AS versionId,
          sv."versionNo" AS versionNo,
          (SELECT COUNT(*) FROM "ScheduleVersionEntry" sve WHERE sve."versionId" = wp."versionId") AS entryCount
        FROM "WorkspacePublication" wp
        JOIN "ScheduleVersion" sv ON sv."id" = wp."versionId" AND sv."workspaceId" = wp."workspaceId"
        ORDER BY wp."workspaceId" ASC
      `).all() as Array<{ workspaceId: number; versionId: number; versionNo: number; entryCount: number }>
    ).map(r => ({
      workspaceId: Number(r.workspaceId),
      versionId: Number(r.versionId),
      versionNo: Number(r.versionNo),
      entryCount: Number(r.entryCount),
    }));

    return {
      integrityCheck: integrityRow?.integrity_check ?? "unknown",
      foreignKeyViolations: fkRows.length,
      counts: {
        workspaces: countOf("Workspace"),
        schedules: countOf("Schedule"),
        scheduleGroups: countOf("ScheduleGroup"),
        sharedLessonGroups,
        scheduleVersions: countOf("ScheduleVersion"),
        scheduleVersionEntries: countOf("ScheduleVersionEntry"),
        scheduleVersionEntryGroups: countOf("ScheduleVersionEntryGroup"),
        workspacePublications: countOf("WorkspacePublication"),
        auditEvents: countOf("AuditEvent"),
        teacherAccounts: countOf("TeacherAccount"),
      },
      activePublications,
    };
  } finally {
    db.close();
  }
}

/**
 * Restores a backup snapshot into a brand-new SQLite file (never overwriting an existing DB)
 * and immediately verifies integrity, foreign keys, row counts, and publication pointers.
 */
export function restoreSqliteDatabase(backupPath: string, restorePath: string): RestoreResult {
  const src = resolve(backupPath);
  const dst = resolve(restorePath);
  if (!existsSync(src)) {
    throw new Error(`ไม่พบไฟล์สำรอง: ${src}`);
  }
  if (existsSync(dst)) {
    throw new Error(`ไฟล์ปลายทางสำหรับกู้คืนมีอยู่แล้ว กรุณากู้ลงไฟล์ใหม่: ${dst}`);
  }
  mkdirSync(dirname(dst), { recursive: true });

  const restoreStart = performance.now();
  copyFileSync(src, dst, constants.COPYFILE_EXCL);
  const restoreMs = Number((performance.now() - restoreStart).toFixed(2));

  const verifyStart = performance.now();
  const verification = verifySqliteDatabase(dst);
  const verifyMs = Number((performance.now() - verifyStart).toFixed(2));

  if (verification.integrityCheck !== "ok" || verification.foreignKeyViolations > 0) {
    throw new Error(
      `ไฟล์ที่กู้คืนไม่ผ่านการตรวจความสมบูรณ์ (integrity=${verification.integrityCheck}, fkViolations=${verification.foreignKeyViolations})`,
    );
  }

  return {
    backupPath: src,
    restorePath: dst,
    sizeBytes: statSync(dst).size,
    restoreMs,
    verifyMs,
    verification,
  };
}
