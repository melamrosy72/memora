import { fileURLToPath } from 'node:url';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Phase 9 chat UI (option A): static files from <repo>/public, same origin as the API (no CORS).
// Resolves from src/ (tests) and dist/ (build) alike: both sit one level below the repo root.
export const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

// The page renders LLM output and memory text: a strict CSP is the backstop if a render path ever uses
// innerHTML. No inline script or style is allowed, so the page keeps its JS and CSS in files.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

// Called by main.ts and by the e2e test, so the test exercises the same setup.
export function serveWebUi(app: NestExpressApplication) {
  app.useStaticAssets(PUBLIC_DIR, {
    setHeaders: (res) => {
      res.setHeader('Content-Security-Policy', CSP);
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  });
}
