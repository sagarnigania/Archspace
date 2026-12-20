import session from "express-session";
import { eq, lt } from "drizzle-orm";
import { pgDb } from "./index.js";
import * as schema from "./schema.js";

const DEFAULT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export class PostgresSessionStore extends session.Store {
  get(sid: string, callback: (err?: unknown, session?: session.SessionData | null) => void): void {
    pgDb
      .select({ sess: schema.appSessions.sess, expire: schema.appSessions.expire })
      .from(schema.appSessions)
      .where(eq(schema.appSessions.sid, sid))
      .limit(1)
      .then((rows) => {
        if (!rows.length) return callback(null, null);
        const row = rows[0];
        if (row.expire && row.expire.getTime() < Date.now()) {
          void this.destroy(sid, () => callback(null, null));
          return;
        }
        return callback(null, row.sess as session.SessionData);
      })
      .catch((error) => {
        console.error("Session store get failed:", error);
        callback(new Error("Database query failed. Please try again later.", { cause: error }));
      });
  }

  set(sid: string, sess: session.SessionData, callback?: (err?: unknown) => void): void {
    const maxAge = typeof sess.cookie?.maxAge === "number" ? sess.cookie.maxAge : DEFAULT_TTL_MS;
    const expire = new Date(Date.now() + maxAge);
    pgDb
      .insert(schema.appSessions)
      .values({ sid, sess: sess as unknown as Record<string, unknown>, expire })
      .onConflictDoUpdate({
        target: schema.appSessions.sid,
        set: { sess: sess as unknown as Record<string, unknown>, expire },
      })
      .then(() => callback?.())
      .catch((error) => {
        console.error("Session store set failed:", error);
        callback?.(new Error("Database query failed. Please try again later.", { cause: error }));
      });
  }

  destroy(sid: string, callback?: (err?: unknown) => void): void {
    pgDb
      .delete(schema.appSessions)
      .where(eq(schema.appSessions.sid, sid))
      .then(() => callback?.())
      .catch((error) => {
        console.error("Session store destroy failed:", error);
        callback?.(new Error("Database query failed. Please try again later.", { cause: error }));
      });
  }

  touch(sid: string, sess: session.SessionData, callback?: (err?: unknown) => void): void {
    const maxAge = typeof sess.cookie?.maxAge === "number" ? sess.cookie.maxAge : DEFAULT_TTL_MS;
    const expire = new Date(Date.now() + maxAge);
    pgDb
      .update(schema.appSessions)
      .set({ expire })
      .where(eq(schema.appSessions.sid, sid))
      .then(() => callback?.())
      .catch((error) => {
        console.error("Session store touch failed:", error);
        callback?.(new Error("Database query failed. Please try again later.", { cause: error }));
      });
  }

  pruneExpired(): Promise<void> {
    return pgDb
      .delete(schema.appSessions)
      .where(lt(schema.appSessions.expire, new Date()))
      .then(() => undefined)
      .catch((error) => {
        console.error("Session store prune failed:", error);
      });
  }
}
