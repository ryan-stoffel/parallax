// Where each file is. An address has a hash of what it holds, so the build knows it and nobody types it:
// build.mjs puts its own tables in the place of these. That file says how the addresses work.

/** The address of each model, by its name, such as `keys.bin`, of each screen, such as `phone-inbox.avif`, and of the docs' search.json. */
export const files = {};
/** The address of stage.js, of the scripts it needs, and of those a scene needs besides, by its element. */
export const code = { stage: "", others: [], scenes: {} };
