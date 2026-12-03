import {
  type MigrateDownArgs,
  type MigrateUpArgs,
  sql,
} from '@payloadcms/db-postgres';

export async function up({ db }: MigrateUpArgs): Promise<void> {
  // Keep the legacy columns readable while the previous deployment is live.
  // They are already absent from this migration's snapshot, so
  // `pnpm db:migrate:create` will never generate their drop: removing
  // "hide_arrows" / "version_hide_arrows" needs a hand-written follow-up
  // migration once this deployment is the only one reading routes.
  await db.execute(sql`
    ALTER TABLE "routes" ADD COLUMN "is_directional" boolean DEFAULT false;
    ALTER TABLE "_routes_v" ADD COLUMN "version_is_directional" boolean DEFAULT false;

    UPDATE "routes"
    SET "is_directional" = true
    WHERE "hide_arrows" IS NOT TRUE
      AND ("city", "route_id") IS DISTINCT FROM ('chattanooga', 'Riverwalk_trail-test-public');

    UPDATE "_routes_v"
    SET "version_is_directional" = true
    WHERE "version_hide_arrows" IS NOT TRUE
      AND ("version_city", "version_route_id") IS DISTINCT FROM ('chattanooga', 'Riverwalk_trail-test-public');
  `);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Carry Directional choices made since deploy back to the legacy flag the
  // restored code reads; otherwise it reverts to the values at migration time
  // and shows arrows on every route created since.
  await db.execute(sql`
    UPDATE "routes" SET "hide_arrows" = NOT COALESCE("is_directional", false);
    UPDATE "_routes_v"
    SET "version_hide_arrows" = NOT COALESCE("version_is_directional", false);

    ALTER TABLE "routes" DROP COLUMN "is_directional";
    ALTER TABLE "_routes_v" DROP COLUMN "version_is_directional";
  `);
}
