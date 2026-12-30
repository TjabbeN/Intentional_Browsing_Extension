// Lockdown: triggers, duration and the pause page.
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { EXT, SAMPLE_POLICY, loadBackground, loadConfigModule, checker } = require('./helpers');

const t = checker();
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const TRIGGERS = ['go.microsoft.com/fwlink/?LinkId=2171120', 'ocid=HelpPane', 'https://www.lock.example/now'];
const MIN = 60 * 1000;

/** Loads the worker and waits for its startup, which reloads stored state. */
async function settled(policy) {
  const b = loadBackground(policy);
  await b.run('ready');
  b.ctx.__policy = policy;
  b.run('config = parseManagedConfig(__policy); spiralEvents = []; lockdownExpiresAt = 0;');
  return b;
}

(async () => {
  t.section('config parsing');
  {
    const { run } = loadConfigModule();
    const parse = (policy) => JSON.parse(run(`(() => {
      const c = parseManagedConfig(${JSON.stringify(policy)});
      return JSON.stringify({ triggers: c.lockdownTriggers, minutes: c.lockdownMinutes,
        message: c.lockdownMessage, skipped: c.skipped, count: c.counts.lockdownTriggers, present: c.present });
    })()`));
    const d = parse({});
    t.expect('defaults: no triggers, 30 minutes, no message', d.triggers.length === 0 && d.minutes === 30 && d.message === '');
    const c = parse({ lockdownTriggers: [...TRIGGERS, 'ab', '', 12, 'has space'], lockdownMinutes: 45, lockdownMessage: '  Hello  ' });
    t.expect('triggers normalised (case, scheme, www)',
      JSON.stringify(c.triggers) === JSON.stringify(['go.microsoft.com/fwlink/?linkid=2171120', 'ocid=helppane', 'lock.example/now']));
    t.expect('malformed triggers skipped and counted', c.skipped.lockdownTriggers === 4 && c.count === 3);
    t.expect('minutes read', c.minutes === 45);
    t.expect('message trimmed', c.message === 'Hello');
    t.expect('minutes as a string', parse({ lockdownMinutes: '20' }).minutes === 20);
    for (const bad of [0, -5, 2000, 'soon', true]) {
      const r = parse({ lockdownMinutes: bad });
      t.expect(`minutes ${JSON.stringify(bad)} ignored`, r.minutes === 30 && r.skipped.lockdownMinutes === 1);
    }
    t.expect('long message cut to 500', parse({ lockdownMessage: 'x'.repeat(900) }).message.length === 500);
    t.expect('a value key alone counts as configuration', parse({ lockdownMinutes: 10 }).present === true);
  }

  t.section('trigger addresses');
  const b = await settled({ ...SAMPLE_POLICY, lockdownTriggers: TRIGGERS });
  const isTrigger = (url) => b.run(`isLockdownTrigger(${JSON.stringify(url)})`);
  for (const url of [
    'https://go.microsoft.com/fwlink/?LinkId=2171120',
    'http://go.microsoft.com/fwlink/?linkid=2171120&clcid=0x409',
    'https://www.bing.com/search?q=get+help+with+file+explorer&form=T00032&ocid=HelpPane-BingIA',
    'https://lock.example/now',
    'https://www.lock.example/now?x=1'
  ]) t.expect(`trigger ${url}`, isTrigger(url));

  t.section('ordinary pages stay ordinary');
  for (const url of [
    'https://go.microsoft.com/fwlink/?LinkId=21711201',
    'https://go.microsoft.com/fwlink/?LinkId=2171121',
    'https://support.microsoft.com/en-us/windows',
    'https://www.bing.com/search?q=helppane',
    'https://lock.example/nowhere',
    'https://example.com/?next=https://lock.example/nowadays',
    'chrome-extension://test/pause.html',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  ]) t.expect(`not a trigger ${url}`, !isTrigger(url));
  {
    const none = await settled(SAMPLE_POLICY);
    t.expect('no triggers configured: nothing matches',
      !none.run(`isLockdownTrigger('https://go.microsoft.com/fwlink/?LinkId=2171120')`));
  }

  t.section('opening a trigger');
  {
    const x = await settled({ ...SAMPLE_POLICY, lockdownTriggers: TRIGGERS, lockdownMinutes: 45 });
    const url = 'https://go.microsoft.com/fwlink/?LinkId=2171120';
    x.run(`handleTabUpdated(7, { url: ${JSON.stringify(url)} }, { id: 7, url: ${JSON.stringify(url)} })`);
    await tick();
    const left = x.run('lockdownExpiresAt - Date.now()');
    t.expect('lockdown starts', x.run('isLockdownActive()'));
    t.expect('lasts lockdownMinutes', left > 44 * MIN && left <= 45 * MIN);
    t.expect('tab shows the pause page', x.updated.length === 1 && x.updated[0].id === 7 &&
      x.updated[0].url === 'chrome-extension://test/pause.html');
    t.expect('tab is not closed', x.removed.length === 0);
    t.expect('trigger removed from history', x.scrubbed.includes(url));
    t.expect('does not count as a block', x.run('spiralEvents.length') === 0);

    // A trigger extends a running lockdown but never shortens it.
    x.run('lockdownExpiresAt = Date.now() + 120 * 60 * 1000');
    x.run('startLockdownNow()');
    t.expect('longer lockdown kept', x.run('lockdownExpiresAt - Date.now()') > 119 * MIN);
    x.run('lockdownExpiresAt = Date.now() + 5 * 60 * 1000');
    x.run('startLockdownNow()');
    t.expect('shorter lockdown extended', x.run('lockdownExpiresAt - Date.now()') > 44 * MIN);
  }
  {
    const y = await settled({ ...SAMPLE_POLICY, lockdownTriggers: TRIGGERS });
    const url = 'https://www.bing.com/search?q=help&ocid=HelpPane-BingIA';
    y.run(`handleTabUpdated(3, { status: 'complete' }, { id: 3, url: ${JSON.stringify(url)} })`);
    await tick();
    t.expect('also acted on when the page finishes loading', y.run('isLockdownActive()') && y.updated.length === 1);
  }
  {
    const z = await settled({ ...SAMPLE_POLICY, lockdownTriggers: TRIGGERS });
    z.run(`handleTabUpdated(4, { url: 'https://example.net/page' }, { id: 4, url: 'https://example.net/page' })`);
    await tick();
    t.expect('ordinary navigation: no lockdown, no redirect', !z.run('isLockdownActive()') && z.updated.length === 0 && z.removed.length === 0);
  }

  t.section('automatic lockdown uses lockdownMinutes');
  {
    const s = await settled({ ...SAMPLE_POLICY, lockdownMinutes: 10 });
    s.run('recordSpiralEvent(POINTS_HARD_CLOSE); recordSpiralEvent(POINTS_HARD_CLOSE); recordSpiralEvent(POINTS_HARD_CLOSE);');
    const left = s.run('lockdownExpiresAt - Date.now()');
    t.expect('ten minutes', left > 9 * MIN && left <= 10 * MIN);
    const d = await settled(SAMPLE_POLICY);
    d.run('recordSpiralEvent(POINTS_HARD_CLOSE); recordSpiralEvent(POINTS_HARD_CLOSE); recordSpiralEvent(POINTS_HARD_CLOSE);');
    t.expect('default thirty', d.run('lockdownExpiresAt - Date.now()') > 29 * MIN);
  }

  t.section('pause settings message');
  {
    const m = await settled({ ...SAMPLE_POLICY, lockdownMessage: 'Hello there' });
    t.expect('handler returns the message', m.run('MESSAGE_HANDLERS.getPauseSettings().message') === 'Hello there');
  }

  t.section('pause page');
  const HTML = fs.readFileSync(path.join(EXT, 'pause.html'), 'utf8');
  const JS = fs.readFileSync(path.join(EXT, 'pause.js'), 'utf8');
  const openPause = (reply) => {
    const dom = new JSDOM(HTML.replace(/<script src="[^"]+"><\/script>/g, ''), {
      url: 'chrome-extension://test/pause.html', runScripts: 'outside-only'
    });
    const w = dom.window;
    w.chrome = { runtime: { lastError: undefined, sendMessage: (msg, cb) => setTimeout(() => cb(reply), 0) } };
    w.eval(JS);
    return w;
  };
  {
    const w = openPause({ message: 'Line one\nLine <b>two</b>' });
    t.expect('message hidden until settings arrive', w.document.getElementById('message').textContent === '');
    await tick();
    const el = w.document.getElementById('message');
    t.expect('shows the configured message as text', el.textContent === 'Line one\nLine <b>two</b>' && !el.querySelector('b'));
    t.expect('breathing starts', w.document.getElementById('cue').textContent === 'Breathe in');
    t.expect('suggests getting up', /leave the room/.test(w.document.querySelector('.steps').textContent));
    w.close();
  }
  {
    const w = openPause({ message: '' });
    await tick();
    t.expect('default message when none is set', w.document.getElementById('message').textContent === 'Time for a pause.');
    w.close();
  }

  t.finish();
})();
