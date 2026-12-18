// Next.js instrumentation hook — runs once per server instance, before it
// serves requests. Migrations apply here (append-only, idempotent via the
// Drizzle journal) so a fresh clone or a new Docker container comes up
// without a manual `npm run db:migrate`; then the in-process job scheduler
// boots so reminders and the digest fire without any request traffic.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const path = await import("node:path");
    const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
    const { db } = await import("@/db/client");
    const { recordBoot } = await import("@/lib/boot-state");
    try {
      migrate(db, {
        // Relative to cwd: the repo root in dev, /app in the Docker image
        // (the Dockerfile copies the migrations to the same relative path).
        migrationsFolder: path.join(process.cwd(), "src/db/migrations"),
      });
      recordBoot({ migrated: true, failed: false });
    } catch (err) {
      // Loud, but never take the server down with a half-readable DB —
      // every page will surface the underlying error anyway. The health
      // address answers 503 from here on, so whoever runs this copy can
      // tell without reading its log.
      recordBoot({ migrated: false, failed: true });
      console.error("[rolo] migration on boot failed:", err);
    }
    // Job changes that are not news are cleared before anything reads
    // them (SPEC §5, 2026-12-18; the scheduler repeats this). A failure
    // here is logged and never keeps the server from starting.
    try {
      const { settleOpenChanges } = await import("@/server/changes-core");
      const cleared = settleOpenChanges();
      const n = cleared.reworded + cleared.headline_title + cleared.expired;
      if (n > 0) console.log(`[rolo] job changes cleared from Today: ${cleared.reworded} reworded, ${cleared.headline_title} headline titles, ${cleared.expired} older than the shelf life`);
    } catch (err) {
      console.error("[rolo] boot repairs failed:", err);
    }
    const { startScheduler } = await import("@/jobs/scheduler");
    startScheduler();
  }
}
