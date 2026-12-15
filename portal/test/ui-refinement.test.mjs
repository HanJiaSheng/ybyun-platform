import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const publicFile = (name) => new URL(`../public/${name}`, import.meta.url);
const read = (name) => existsSync(publicFile(name)) ? readFileSync(publicFile(name), 'utf8') : '';

test('one shared refinement stylesheet is loaded last by all four public shells', () => {
  for (const name of ['index.html', 'admin.html', 'pricing.html', 'docs.html']) {
    const html = read(name);
    assert.match(html, /href="\/ui-refinement\.css\?v=design0831"/);
    const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(styles.at(-1), '/ui-refinement.css?v=design0831');
  }
});

test('customer and admin shells enhance model cards without replacing their application', () => {
  for (const name of ['index.html', 'admin.html']) {
    const html = read(name);
    assert.match(html, /model-card-details\.css\?v=design0831/);
    assert.match(html, /<script defer src="\/model-card-details\.js\?v=design0831"><\/script>/);
    assert.ok(html.indexOf('/model-card-details.js') > html.indexOf('/app.js?'));
  }
});

test('homepage headline keeps complete Chinese phrases on dedicated lines', () => {
  for (const name of ['index.html', 'admin.html']) {
    assert.match(read(name), /class="hero-title"[^>]*><span>一个平台，<\/span><span>接入全部主流大模型<\/span><\/h1>/);
  }
});

test('shared tokens unify headers and preserve a compact responsive capability grid', () => {
  const css = read('ui-refinement.css');
  for (const variable of ['--ui-primary', '--ui-muted', '--ui-header-height', '--ui-content-max', '--ui-radius', '--ui-motion']) {
    assert.ok(css.includes(variable), variable);
  }
  assert.match(css, /\.price-header/);
  assert.match(css, /\.docs-header/);
  assert.match(css, /data-topnav="landing"/);
  assert.match(css, /grid-template-columns:\s*1fr auto 1fr/);
  assert.match(css, /\.landing-card-grid[^{]*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.landing-card\[data-target-view\][^{]*\{[^}]*min-height:\s*240px/);
  assert.match(css, /@media\s*\(max-width:\s*640px\)/);
});

test('price presentation is compact and numbers are aligned without repricing logic', () => {
  const css = read('ui-refinement.css');
  assert.match(css, /\.price-hero\s*\{[^}]*min-height:\s*0/);
  assert.match(css, /\.price-cell[^}]*text-align:\s*right/);
  assert.match(css, /font-variant-numeric:\s*tabular-nums/);
  assert.match(css, /\.price-table-wrap\s*\{[^}]*max-height:/);
  assert.match(css, /\.price-table th\s*\{[^}]*position:\s*sticky/);
});

test('motion is restrained, focus is visible, and informational cards stay still', () => {
  const css = read('ui-refinement.css');
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /\.profile-grid article:hover[^{]*\{[^}]*transform:\s*none/);
  assert.match(css, /\.hero-live[^{]*\{[^}]*animation:\s*none/);
});

test('mobile document drawer and anchor spacing follow the taller shared header', () => {
  const css = read('ui-refinement.css');
  assert.match(css, /\.sidebar-mask\s*\{\s*top:\s*var\(--ui-header-height\)/);
  assert.match(css, /scroll-padding-top:\s*calc\(var\(--ui-header-height\)\s*\+\s*16px\)/);
  assert.match(css, /\.docs-header\.docs-header\s*\{\s*grid-template-columns:\s*1fr auto auto/);
});

test('legacy landing overrides cannot inset mobile navigation or recolor the shared header', () => {
  const css = read('ui-refinement.css');
  assert.match(css, /html:not\(\[data-portal-mode="admin"\]\) \.login\s*\{\s*padding:\s*0/);
  assert.match(css, /\.login \.topnav\[data-topnav="landing"\][^{]*\{\s*background:\s*rgba\(255,\s*255,\s*255,\s*\.96\)\s*!important/);
});
