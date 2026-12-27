// The `fetch` that kairos-mem uses for Kairos (connect.mjs). It is loaded with the first request: most hooks
// make none, and loading HTTPS doubles their start.
export const kairosFetch = async (address, options) => (await import('./connect.mjs')).kairosFetch(address, options);
