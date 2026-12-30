import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(root, 'docs/index.html'), 'utf8');

test('site: title and OGP point at the product page', () => {
  assert.match(html, /<title>faceboard/);
  assert.ok(html.includes('content="https://freddiefujiwara.com/faceboard/"'));
  assert.ok(html.includes('content="https://freddiefujiwara.com/faceboard/ogp.png"'));
});

test('site: logo, screenshot and OGP files exist and are referenced relatively', () => {
  for (const name of ['logo.svg', 'logo-white.svg', 'logo-white.png', 'wordmark.svg', 'ogp.svg', 'ogp.png', 'screenshot.png', 'screenshot-talking.png']) {
    assert.ok(existsSync(path.join(root, 'docs', name)), name);
  }
  assert.ok(html.includes('<link rel="icon" href="logo.svg"'));
  assert.ok(html.includes('<img class="mark" src="logo.svg"'));
  assert.ok(html.includes('<img class="wordmark" src="wordmark.svg"'));
  assert.ok(html.includes('<img src="screenshot.png"'));
  assert.ok(html.includes('<img src="screenshot-talking.png"'));
  assert.ok(!html.includes('src="/faceboard/logo.svg"'));
});

test('site: three language buttons and a translation for every key', () => {
  for (const lang of ['ja', 'en', 'zh']) {
    assert.ok(html.includes(`data-lang="${lang}"`), lang);
  }
  const keys = [
    ...html.matchAll(/data-i18n="([^"]+)"/g),
    ...html.matchAll(/data-i18n-alt="([^"]+)"/g),
  ].map((m) => m[1]);
  assert.ok(keys.length >= 20);
  for (const key of new Set(keys)) {
    const occurrences = html.split(`"${key}":`).length - 1;
    assert.equal(occurrences, 3, key);
  }
});

test('site: start command, usage commands and the local URL', () => {
  for (const cmd of ['npx faceboard serve', 'faceboard show', 'faceboard wait', 'faceboard idle']) {
    assert.ok(html.includes(cmd), cmd);
  }
  assert.ok(html.includes('127.0.0.1:2525'));
});

test('site: related package links and footer', () => {
  for (const name of ['faceboard', 'faceboard-ui', 'board-json-ui', 'faceboard-muse']) {
    assert.ok(html.includes(`https://www.npmjs.com/package/${name}`), name);
  }
  assert.ok(html.includes('href="https://github.com/freddiefujiwara/faceboard"'));
  assert.ok(html.includes('href="https://freddiefujiwara.com/"'));
  assert.doesNotMatch(html, /#share=|#magic=|ghp_|github_pat_|sk-[A-Za-z0-9]{20,}/);
});

test('site: English wide video is embedded with poster', () => {
  assert.ok(html.includes('<video class="video" controls'));
  assert.ok(html.includes('poster="faceboard-cm-en-poster.jpg"'));
  assert.ok(html.includes('<source src="faceboard-cm-en.mp4" type="video/mp4"'));
  for (const name of ['faceboard-cm-en.mp4', 'faceboard-cm-en-poster.jpg']) {
    assert.ok(existsSync(path.join(root, 'docs', name)), name);
  }
  // The video box must hug the 16:9 picture: without height:auto the
  // height="1080" attribute leaves a tall box with large top/bottom bars
  // on narrow (phone) screens.
  assert.match(html, /\.video\{[^}]*width:100%;height:auto;[^}]*aspect-ratio:16\/9;[^}]*margin:0;padding:0;/);
});
