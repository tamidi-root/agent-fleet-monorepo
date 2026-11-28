import { runMigrations } from "../migrate";

//-- `yarn migration`: runs pending migrations, or, when models changed, writes a new script into
//-- src/migration/scripts and updates src/migration/metadata.json for review.
runMigrations({ writeNewScripts: true })
    .then((result) => {
        console.log(result);
        process.exit(0);
    })
    .catch((err) => {
        console.error(err?.message || err);
        process.exit(1);
    });
