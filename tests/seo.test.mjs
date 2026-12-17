import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const root = 'https://luitclub.github.io/';
const pages = { '': read('index.html'), join: read('join.html'), register: read('register.html') };
const jsonLd = html => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/g)]
  .map(([, json]) => JSON.parse(json));

test('OpenSEO title, description, H1 and canonical checks stay clean on sitemap pages and noindex holds on /join & /register', () => {
  const urls = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  assert.deepEqual(urls, [root]);
  assert.ok(read('robots.txt').includes('Sitemap: ' + root + 'sitemap.xml'));
  const titles = new Set();
  const descriptions = new Set();
  for (const [slug, html] of Object.entries(pages)) {
    const title = html.match(/<title>([^<]+)<\/title>/)[1].replaceAll('&amp;', '&');
    const description = html.match(/name="description" content="([^"]+)"/)[1];
    assert.ok(title.length >= 10 && title.length <= 60, title);
    assert.ok(description.length >= 70 && description.length <= 160, description);
    titles.add(title);
    descriptions.add(description);
    assert.equal(html.match(/property="og:title" content="([^"]+)"/)[1].replaceAll('&amp;', '&'), title);
    assert.equal(html.match(/property="og:description" content="([^"]+)"/)[1], description);
    const markup = jsonLd(html)[0];
    const page = (markup['@graph'] || [markup]).find(node => node['@type'] === 'WebPage');
    assert.equal(page.name, title);
    assert.equal(page.url, root + slug);
    assert.equal((html.match(/<h1\b/g) || []).length, 1, title);
    assert.equal(html.match(/rel="canonical" href="([^"]+)"/)[1], root + slug);
    assert.equal(html.match(/property="og:url" content="([^"]+)"/)[1], root + slug);
    assert.doesNotMatch(html, /<meta name="keywords"/i);
    assert.doesNotMatch(html, /<video\b/i, 'Keep background video out of static HTML to avoid Video indexing warnings');
    assert.doesNotMatch(html, /"startDate"|"validFrom"/, 'No hardcoded event dates');
    assert.match(html, /<script src="\/sunday\.js/);
    assert.match(html, /data-next-run/);
    if (slug === '') {
      assert.doesNotMatch(html, /noindex/i);
      assert.match(html, /data-next-run="event"/);
    } else {
      assert.match(html, /<meta name="robots" content="noindex, follow" \/>/);
      assert.doesNotMatch(html, /data-next-run="event"/);
    }
  }
  assert.equal(titles.size, Object.keys(pages).length);
  assert.equal(descriptions.size, Object.keys(pages).length);
});

test('the club, local place names and public guides are connected', () => {
  const graph = jsonLd(pages[''])[0]['@graph'];
  const website = graph.find(node => node['@type'] === 'WebSite');
  const club = graph.find(node => node['@type'] === 'SportsOrganization');
  assert.equal(website.publisher['@id'], club['@id']);
  assert.ok(website.alternateName.includes('Luitclub'));
  assert.ok(club.alternateName.includes('Luitclub'));
  assert.ok(club.alternateName.includes('Luit Run Club'));
  assert.ok(club.sameAs.includes('https://www.instagram.com/luitclub/'));
  assert.ok(club.location.hasMap);
  assert.equal(club.location.address.addressLocality, 'Dibrugarh');
  assert.match(pages[''], /data-video-src="\/videos\/hero\.mp4"/);
  assert.match(pages.register, /data-video-src="\/videos\/hero\.mp4"/);
  for (const name of [club.location.name, ...club.location.alternateName]) {
    assert.ok(pages[''].includes(name), name);
    assert.ok(pages.join.includes(name), name);
  }
  assert.match(pages[''], /href="\/join"/);
  assert.match(pages.join, /href="\/register"/);
  assert.match(pages.register, /href="\/join"/);
  const faq = jsonLd(pages['']).find(node => node['@type'] === 'FAQPage');
  const visible = pages[''].split('<div class="faq-list">')[1].split('</section>')[0].replace(/<[^>]*>/g, '');
  for (const question of faq.mainEntity) {
    assert.ok(visible.includes(question.name + question.acceptedAnswer.text), question.name);
  }
});

function renderRun(instant, format) {
  const slot = { dataset: { nextRun: format }, replaceChildren(time) { this.time = time; } };
  const scripts = [];
  runInNewContext(read('sunday.js'), {
    Date: class extends Date { constructor(value = instant) { super(value); } },
    document: {
      querySelector: () => slot,
      createElement: () => ({}),
      head: { appendChild: script => scripts.push(JSON.parse(script.textContent)) },
    },
  });
  return { time: slot.time, scripts };
}

test('one event matches the visible Sunday across the 6 AM IST cutoff and year boundary', () => {
  for (const [instant, day] of [
    ['2026-12-17T06:00:00Z', '2026-12-20'],
    ['2026-12-19T23:59:59Z', '2026-12-20'],
    ['2026-12-20T00:29:59Z', '2026-12-20'],
    ['2026-12-20T00:30:00Z', '2026-12-27'],
    ['2026-12-27T14:00:00Z', '2027-01-03'],
  ]) {
    const { time, scripts } = renderRun(instant, 'event');
    assert.equal(time.dateTime, day + 'T05:30:00+05:30');
    assert.match(time.textContent, /Sunday/);
    assert.equal(scripts.length, 1);
    assert.equal(scripts[0]['@type'], 'SportsEvent');
    assert.equal(scripts[0].url, root);
    assert.equal(scripts[0].mainEntityOfPage['@id'], root + '#page');
    assert.equal(scripts[0].startDate, time.dateTime);
    assert.equal(scripts[0].endDate, day + 'T07:00:00+05:30');
    assert.equal(scripts[0].performer.name, 'Luit Club');
    const monday = new Date(day);
    monday.setUTCDate(monday.getUTCDate() - 6);
    assert.equal(scripts[0].offers.validFrom, monday.toISOString().slice(0, 10) + 'T00:00:00+05:30');
    assert.equal(scripts[0].offers.url, root + 'register');
    assert.equal(scripts[0].offers.price, 0);
    for (const format of ['', 'short', 'long']) {
      const summary = renderRun(instant, format);
      assert.equal(summary.time.dateTime, time.dateTime);
      assert.equal(summary.scripts.length, 0);
    }
  }
});

test('mistyped URLs suggest only known public pages without redirecting', () => {
  for (const [pathname, expected] of [
    ['/luitclb', '/'], ['/liutclub', '/'], ['/litclub', '/'], ['/Luit-Clbu/', '/'],
    ['/dibrugar-running-club', '/'], ['/routes', '/'], ['/chowkidingi', '/'],
    ['/jion', '/join'], ['/guide', '/join'], ['/regiser', '/register'],
    ['/registratoin.html', '/register'], ['/signup', '/register'],
    ['/private/missing', undefined], ['/admin', undefined], ['/%3Cscript%3E', undefined],
  ]) {
    let href;
    const location = Object.freeze({ pathname });
    runInNewContext(read('route-hint.js'), {
      location,
      document: {
        createElement: () => ({}),
        getElementById: () => ({ replaceChildren: (_, link) => { href = link.href; } }),
      },
    });
    assert.equal(href, expected, pathname);
  }
});

test('crew posts serve compressed WebP variants with dimensions on static hosting', async () => {
  const mount = {
    innerHTML: '',
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const elements = new Map([
    ['club-posts', mount],
    ['post-reader', { querySelector: () => null, addEventListener() {} }],
    ['reader-title', {}],
    ['reader-meta', {}],
    ['reader-cover', {}],
    ['reader-body', {}],
  ]);
  runInNewContext(read('site.js'), {
    window: { location: { hostname: 'luitclub.github.io' }, matchMedia: () => ({ matches: true }) },
    document: { getElementById: id => elements.get(id) || null, querySelector: () => null, querySelectorAll: () => [] },
    Intl, URL, Number, String, Date, Math, Promise,
    fetch: async () => ({ ok: false, status: 404, headers: { get: () => 'text/html' } }),
  });
  await new Promise(r => setTimeout(r, 20));
  assert.match(mount.innerHTML, /crew-showed-up-640\.webp/);
  assert.match(mount.innerHTML, /width="640" height="1138"/);
});
