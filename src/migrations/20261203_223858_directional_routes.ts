import {
  type MigrateDownArgs,
  type MigrateUpArgs,
  sql,
} from '@payloadcms/db-postgres';

export async function up({ db }: MigrateUpArgs): Promise<void> {
  // Keep the legacy columns readable while the previous deployment is live.
  await db.execute(sql`
    ALTER TABLE "routes" ADD COLUMN "directional" boolean DEFAULT false;
    ALTER TABLE "_routes_v" ADD COLUMN "version_directional" boolean DEFAULT false;

    UPDATE "routes"
    SET "directional" = true
    WHERE "hide_arrows" IS NOT TRUE
      AND ("city", "route_id") IS DISTINCT FROM ('chattanooga', 'Riverwalk_trail-test-public');

    UPDATE "_routes_v"
    SET "version_directional" = true
    WHERE "version_hide_arrows" IS NOT TRUE
      AND ("version_city", "version_route_id") IS DISTINCT FROM ('chattanooga', 'Riverwalk_trail-test-public');
  `);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "routes" DROP COLUMN "directional";
    ALTER TABLE "_routes_v" DROP COLUMN "version_directional";
  `);
}
