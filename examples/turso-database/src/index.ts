import { db } from "@tursodatabase/rivet-experimental";
import { actor, setup } from "rivetkit";

export type Note = {
	id: number;
	content: string;
	created_at: number;
};

// Each notebook actor gets its own Turso Cloud database, provisioned on
// first use and opened through the Turso sync engine with partial sync.
export const notebook = actor({
	db: db({
		onMigrate: async (db) => {
			await db.execute(`
				CREATE TABLE IF NOT EXISTS notes (
					id INTEGER PRIMARY KEY AUTOINCREMENT,
					content TEXT NOT NULL,
					created_at INTEGER NOT NULL
				)
			`);
		},
	}),
	actions: {
		addNote: async (c, content: string) => {
			const createdAt = Date.now();
			await c.db.execute(
				"INSERT INTO notes (content, created_at) VALUES (?, ?)",
				content,
				createdAt,
			);
			const rows = await c.db.execute<Note>(
				"SELECT * FROM notes ORDER BY id DESC LIMIT 1",
			);
			return rows[0];
		},
		listNotes: async (c) => {
			return await c.db.execute<Note>(
				"SELECT * FROM notes ORDER BY created_at DESC",
			);
		},
		deleteNote: async (c, id: number) => {
			await c.db.execute("DELETE FROM notes WHERE id = ?", id);
			return { id };
		},
		// Pulls the latest remote changes into the local replica, e.g. after
		// writing to the database from outside the actor.
		sync: async (c) => {
			const changed = await c.db.pull();
			return { changed };
		},
		whichDatabase: (c) => {
			return { databaseName: c.db.databaseName };
		},
	},
});

export const registry = setup({
	use: { notebook },
});

registry.start();
