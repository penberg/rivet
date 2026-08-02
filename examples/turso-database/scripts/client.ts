import { createClient } from "rivetkit/client";
import type { registry } from "../src/index.ts";

const client = createClient<typeof registry>({
	endpoint: process.env.RIVET_ENDPOINT ?? "http://localhost:6420",
});

async function main() {
	console.log("Turso Cloud database demo");

	const notebook = client.notebook.getOrCreate("my-notebook");

	const { databaseName } = await notebook.whichDatabase();
	console.log(`\nBacked by Turso database: ${databaseName}`);

	console.log("\nAdding notes...");
	console.log("Added:", await notebook.addNote("Try Turso with RivetKit"));
	console.log(
		"Added:",
		await notebook.addNote(
			"Partial sync only fetches pages the actor touches",
		),
	);

	console.log("\nAll notes:");
	for (const note of await notebook.listNotes()) {
		console.log(`  #${note.id} ${note.content}`);
	}

	console.log("\nPulling remote changes...");
	console.log("Pulled:", await notebook.sync());

	console.log("\nDone. Check the database in your Turso dashboard.");
}

main().catch((error) => {
	console.error("Error:", error);
	process.exit(1);
});
