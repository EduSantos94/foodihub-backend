/**
 * Spreadsheet import routes read their own, bigger body (express.json 5mb) AFTER authentication, so the global
 * 100kb parser in server.ts must skip them: /api/<resource>/import, /api/<resource>/import-history,
 * /api/<resource>/import-aiqfome...
 */
export const IMPORT_PATH = /^\/api\/[a-z-]+\/import(-[a-z]+)?$/;
