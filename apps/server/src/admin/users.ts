import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AdminSessionUser, AdminUser, UserRole } from '@wedding/shared';
import type { DB } from '../db';

export const SUPER_USER_ID = 1;

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  password_hash: string | null;
  disabled_at: number | null;
  created_at: number;
}

const SCRYPT_KEY_LEN = 32;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, SCRYPT_KEY_LEN).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null): boolean {
  if (!storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length !== SCRYPT_KEY_LEN) return false;
  const actual = scryptSync(password, salt, SCRYPT_KEY_LEN);
  return timingSafeEqual(actual, expected);
}

const toAdminUser = (row: UserRow): AdminUser => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  role: row.role,
  disabled: row.disabled_at !== null,
  createdAt: row.created_at,
});

export const toSessionUser = (row: UserRow): AdminSessionUser => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  role: row.role,
});

export function listModerators(db: DB): AdminUser[] {
  const rows = db
    .prepare(
      `SELECT id, username, display_name, role, password_hash, disabled_at, created_at
         FROM users
        WHERE role = 'moderator'
        ORDER BY created_at DESC, id DESC`,
    )
    .all() as UserRow[];
  return rows.map(toAdminUser);
}

export function findUserById(db: DB, id: number): UserRow | undefined {
  return db
    .prepare(
      `SELECT id, username, display_name, role, password_hash, disabled_at, created_at
         FROM users
        WHERE id = ?`,
    )
    .get(id) as UserRow | undefined;
}

export function findUserByUsername(db: DB, username: string): UserRow | undefined {
  return db
    .prepare(
      `SELECT id, username, display_name, role, password_hash, disabled_at, created_at
         FROM users
        WHERE username = ?`,
    )
    .get(username) as UserRow | undefined;
}

export function createModerator(
  db: DB,
  input: { username: string; displayName: string; passcode: string },
  now: number,
): AdminUser {
  const hash = hashPassword(input.passcode);
  const info = db
    .prepare(
      `INSERT INTO users (username, display_name, role, password_hash, created_at)
       VALUES (?, ?, 'moderator', ?, ?)`,
    )
    .run(input.username, input.displayName, hash, now);
  return toAdminUser(findUserById(db, Number(info.lastInsertRowid))!);
}

export function updateModerator(
  db: DB,
  id: number,
  patch: { displayName?: string; passcode?: string; disabled?: boolean },
  now: number,
): AdminUser | null {
  const existing = findUserById(db, id);
  if (!existing || existing.role !== 'moderator') return null;

  const sets: string[] = [];
  const params: (string | number | null)[] = [];

  if (patch.displayName !== undefined) {
    sets.push('display_name = ?');
    params.push(patch.displayName);
  }
  if (patch.passcode !== undefined) {
    sets.push('password_hash = ?');
    params.push(hashPassword(patch.passcode));
  }
  if (patch.disabled !== undefined) {
    sets.push('disabled_at = ?');
    params.push(patch.disabled ? now : null);
  }

  if (sets.length > 0) {
    params.push(id);
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ? AND role = 'moderator'`).run(...params);
  }
  return toAdminUser(findUserById(db, id)!);
}
