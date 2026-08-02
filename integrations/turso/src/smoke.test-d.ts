import { actor } from "rivetkit";
import { db, type TursoAccess } from "./index.js";

// Compile-time smoke check that the provider satisfies the actor config
// surface and that c.db is typed as TursoAccess.
export const smoke = actor({
	db: db({
		onMigrate: async (migrate) => {
			await migrate.execute("CREATE TABLE IF NOT EXISTS t (id INTEGER)");
		},
	}),
	actions: {
		check: async (c) => {
			const access: TursoAccess = c.db;
			await access.pull();
			await access.push();
			const rows = await c.db.execute<{ id: number }>(
				"SELECT id FROM t",
			);
			return rows.length;
		},
	},
});
