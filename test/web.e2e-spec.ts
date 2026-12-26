import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PUBLIC_DIR, serveWebUi } from '../src/web.js';

// Phase 9 chat UI: served by the same serveWebUi() that main.ts calls.
let app: NestExpressApplication;

beforeAll(async () => {
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication<NestExpressApplication>();
  serveWebUi(app);
  await app.init();
});

afterAll(async () => {
  await app.close();
});

describe('chat UI', () => {
  it('serves the page at / with a strict CSP', async () => {
    const res = await request(app.getHttpServer()).get('/').expect(200).expect('Content-Type', /html/);

    expect(res.text).toContain('<title>Memora</title>');
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    expect(res.headers['content-security-policy']).not.toContain('unsafe-inline');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('serves the script and stylesheet the page links', async () => {
    await request(app.getHttpServer()).get('/app.js').expect(200).expect('Content-Type', /javascript/);
    await request(app.getHttpServer()).get('/style.css').expect(200).expect('Content-Type', /css/);
  });

  it('leaves the API routes to their controllers', async () => {
    await request(app.getHttpServer()).get('/health').expect(200).expect('Content-Type', /json/);
    await request(app.getHttpServer()).get('/conversations?limit=1').expect(200).expect('Content-Type', /json/);
  });

  // The CSP forbids inline code: an inline <script> or style attribute would silently not run.
  it('keeps index.html free of inline script and style', () => {
    const html = readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8');

    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\son[a-z]+=/); // inline event handlers
  });

  // Replies and memories are untrusted text: the script never writes HTML.
  it('renders text without innerHTML', () => {
    const js = readFileSync(join(PUBLIC_DIR, 'app.js'), 'utf8');

    expect(js).not.toMatch(/\.(?:inner|outer)HTML\s*\+?=|insertAdjacentHTML\(|document\.write\(/);
  });
});
