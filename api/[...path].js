// Vercel entry point. Every /api/* request runs the same handler as the local server; Vercel
// serves the pages in public/ directly.
export { handler as default } from '../server.js';
