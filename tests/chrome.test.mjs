// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The memory editor's UI in Airfrog's full user interface in headless Chrome,
// against airfrog-site's fake Airfrog. The test packages the extension with
// its UI at a local address and serves the UI and the package's image. A
// local HTTPS server stands in for meta.piers.rocks and images.airfrog.org
// with the released client library and airfrog-site's setup module, and for
// picoflash.org with the released picoflash package. A version that isn't
// released is served from airfrog-site or the picoflash checkout.
//
// Checks the tab, the card, reading, Go to, editing in both panes, selection,
// Write, Write flash, Discard, Save, faults, live refresh, bookmarks, the log
// and the states without SWD, in light and dark mode with a full-page
// screenshot of each state.
//
// Usage: node tests/chrome.test.mjs [SHOTS], with airfrog-site's Node.js,
// after airfrog-site's ci/build-setup.sh and ci/test-deps.sh. Full-page
// screenshots go to SHOTS, tests/shots by default.
//   AIRFROG_SITE  airfrog-site (default: airfrog-site beside this repository)
//   AIRFROG_EXT   airfrog-ext (default: airfrog-ext on the PATH)
//   PICOFLASH     picoflash, with pkg/airfrog-transport.js (default: picoflash
//                 beside ac8, as ../../picoflash)
//   CHROME        Chrome's path (default: macOS's)

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..');
const ROOT = path.resolve(process.env.AIRFROG_SITE ?? path.join(PROJECT, '../airfrog-site'));
const { Cdp, releasedFile } = await import(path.join(ROOT, 'tests/js/chrome/harness.mjs'));
const AIRFROG_EXT = process.env.AIRFROG_EXT ?? 'airfrog-ext';
const PICOFLASH = path.resolve(process.env.PICOFLASH ?? path.join(PROJECT, '../../picoflash'));
if (!fs.existsSync(path.join(PICOFLASH, 'pkg/airfrog-transport.js'))) {
    process.stdout.write(`FAIL ${PICOFLASH}/pkg/airfrog-transport.js not found. Set PICOFLASH to a picoflash checkout `
        + 'that contains it.\n');
    process.exit(1);
}
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = path.resolve(process.argv[2] ?? path.join(HERE, 'shots'));
const PAGE_PORT = 18781;
const UI_PORT = 18211;
const HTTPS_PORT = 18212;
const UI = `http://localhost:${UI_PORT}/ui/memory-edit/`;
const IMAGE = `http://localhost:${UI_PORT}/model-0.bin`;
// An empty extensions manifest on a local address, so the Airfrog UI loads a local UI.
const EXTENSIONS = `http://127.0.0.1:${UI_PORT}/extensions/manifest.json`;
const EMPTY = JSON.stringify({ type: 'extensions', version: 1, extensions: {} });
const PAGE_ORIGIN = `http://localhost:${PAGE_PORT}`;
const PAGE = `${PAGE_ORIGIN}/tests/ui/browser/`;
// The address of picoflash's package in deps.js.
const PICOFLASH_PACKAGE = new URL(fs.readFileSync(path.join(PROJECT, 'ui/deps.js'), 'utf8')
    .match(/^export const PICOFLASH_PACKAGE = '([^']*)'/m)[1]);

let failures = 0;
const check = (ok, what) => {
    if (!ok) failures++;
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}\n`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-edit-test-'));

// The package, with the UI at UI.
const meta = JSON.parse(fs.readFileSync(path.join(PROJECT, 'extension-meta.json'), 'utf8'));
fs.mkdirSync(path.join(tmp, 'ext'));
fs.writeFileSync(path.join(tmp, 'ext/extension-meta.json'), JSON.stringify({ ...meta, ui: UI }, null, 2));
execFileSync(AIRFROG_EXT, ['package'], { cwd: path.join(tmp, 'ext'), stdio: ['ignore', 'ignore', 'inherit'] });
const afx = path.join(tmp, 'ext', `${meta.name}-${meta.version}.afx`);
const entry = execFileSync('unzip', ['-Z1', afx]).toString().split('\n').find(n => /^images\/model-0-/.test(n));
const image = execFileSync('unzip', ['-p', afx, entry], { maxBuffer: 1 << 24 });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
function send(res, file) {
    if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404, { 'Access-Control-Allow-Origin': '*' }).end();
        return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }).end(fs.readFileSync(file));
}

// The UI, the image and the extensions manifest, signed by serve.mjs with
// the test key.
const uiServer = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const body = p === '/model-0.bin' ? image : p === '/extensions/manifest.json' ? EMPTY
        : p === '/extensions/manifest.json.minisig'
            ? Buffer.from(await (await fetch(`${PAGE_ORIGIN}/sign`, { method: 'POST', body: EMPTY })).arrayBuffer())
            : null;
    if (body) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' }).end(body);
        return;
    }
    const rel = p.startsWith('/ui/memory-edit/') && !p.includes('..')
        ? p.slice('/ui/memory-edit/'.length) || 'index.html' : null;
    send(res, rel && path.join(PROJECT, 'ui', rel));
});
await new Promise(r => uiServer.listen(UI_PORT, '127.0.0.1', r));

// meta.piers.rocks's Airfrog manifest, images.airfrog.org's client library
// and setup module, and picoflash's package.
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test',
    '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
const sites = https.createServer({ key: fs.readFileSync(path.join(tmp, 'key.pem')),
    cert: fs.readFileSync(path.join(tmp, 'cert.pem')) }, (req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    const p = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
    if (host === 'meta.piers.rocks' && p === '/airfrog/manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
            .end(JSON.stringify({ js_library: 'https://images.airfrog.org/js/' }));
        return;
    }
    const file = p.includes('..') ? null
        : host === PICOFLASH_PACKAGE.hostname && p.startsWith(PICOFLASH_PACKAGE.pathname)
            ? releasedFile(host, p, PICOFLASH) ?? path.join(PICOFLASH, 'pkg', p.slice(PICOFLASH_PACKAGE.pathname.length))
            : host !== 'images.airfrog.org' ? null
                : /^\/js\/v[^/]+\//.test(p) ? releasedFile(host, p) ?? path.join(ROOT, 'js', p.replace(/^\/js\/v[^/]+\//, ''))
                    : /^\/firmware\/airfrog-[^/]+\/v[^/]+\/setup\.js$/.test(p) ? path.join(ROOT, 'build/setup/setup.js')
                        : null;
    send(res, file);
});
await new Promise(r => sites.listen(HTTPS_PORT, '127.0.0.1', r));

const server = spawn(process.execPath, [path.join(ROOT, 'tests/ui/browser/serve.mjs'), String(PAGE_PORT)],
    { stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
    if (await fetch(PAGE).then(r => r.ok, () => false)) break;
    await new Promise(r => setTimeout(r, 100));
}
const profile = path.join(tmp, 'chrome');
const chrome = spawn(CHROME, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
    '--host-resolver-rules=' + ['meta.piers.rocks', 'images.airfrog.org', PICOFLASH_PACKAGE.hostname]
        .map(h => `MAP ${h} 127.0.0.1:${HTTPS_PORT}`).join(),
    'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
const keep = (text) => { stderr += text; };
chrome.stderr.setEncoding('utf8').on('data', keep);
chrome.on('error', (e) => { stderr += e.message; });
const started = Date.now();
let port = null;
while (!port && Date.now() - started < 30000) {
    await new Promise(r => setTimeout(r, 100));
    try {
        port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
    } catch (e) {
        // Not written yet
    }
}
if (!port) {
    let exit = null;
    if (chrome.signalCode) exit = `killed by ${chrome.signalCode}`;
    // Without a pid, Chrome never ran and exitCode is spawn's error number
    else if (chrome.pid && chrome.exitCode !== null) exit = `exit code ${chrome.exitCode}`;
    throw new Error(['Chrome didn\'t start', stderr.trimEnd(), exit].filter(Boolean).join('\n'));
}
process.stdout.write(`Chrome started in ${((Date.now() - started) / 1000).toFixed(1)} s\n`);
// The pipe is still read, so Chrome never blocks writing to it
chrome.stderr.off('data', keep);
const cdp = await Cdp.connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
fs.mkdirSync(SHOTS, { recursive: true });
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-edit-downloads-'));
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tabs = `[...document.querySelectorAll('nav button')].filter(b => !b.hidden).map(b => b.textContent).join()`;

/** Saves a full-page screenshot. */
async function shot(page, name) {
    await sleep(300);
    const { data } = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
}

/** Evaluates expression in the editor's frame. */
async function inFrame(page, expression) {
    const { frameTree } = await page.call('Page.getFrameTree');
    const find = (t) => (t.frame.url.startsWith(UI) ? t.frame : (t.childFrames ?? []).map(find).find(Boolean));
    const frame = find(frameTree);
    if (!frame) {
        return null;
    }
    const { executionContextId } = await page.call('Page.createIsolatedWorld', { frameId: frame.id });
    // Runs as a user action. Chrome doesn't focus an element in a cross-origin frame otherwise.
    const r = await page.call('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true,
        awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
}

async function frameUntil(page, expression, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = await inFrame(page, expression).catch(() => null);
        if (v) return v;
        if (Date.now() > deadline) throw new Error(`timed out waiting in the frame for ${expression}`);
        await sleep(100);
    }
}

async function scheme(page, value) {
    await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
}

// The page's helpers, in the frame.
const grid = `document.querySelector('.grid')`;
const row = (n) => `${grid}.children[${n}]`;
const hexOf = (n) => `[...${row(n)}.querySelector('.cells').children].map(c => c.textContent).join(' ')`;
const addrOf = (n) => `${row(n)}.querySelector('.addr').textContent`;
const key = (k, shift = false) => `(${grid}.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, shiftKey: ${shift}, bubbles: true, cancelable: true })), true)`;
const keys = (text) => `[...${JSON.stringify(text)}].forEach(k => ${grid}.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))) || true`;
const button = (label) => `[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)})`;
const click = (label) => `(${button(label)}.click(), true)`;
const status = `document.querySelector('.status').textContent`;
const modifiedCount = `(e => e.hidden ? '' : e.textContent)(document.querySelector('.actions .note'))`;
const msg = `document.querySelector('.prompt + .msg').textContent`;
const setValue = (selector, value) => `(() => { const e = document.querySelector(${JSON.stringify(selector)});
    e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
const reads = (page) => page.eval(`(window.fake.memoryLog ?? []).filter(m => m.op === 1).length`);
const writes = (page) => page.eval(`JSON.stringify((window.fake.memoryLog ?? []).filter(m => m.op === 2))`);

let ui = null;

/** Opens the full user interface with the editor installed, on its tab, once it has read memory. */
async function open(target = 'running') {
    const params = new URLSearchParams({ extensions: EXTENSIONS, target, installed: IMAGE });
    const page = await cdp.open(`${PAGE}?${params}#extensions`);
    ui = page;
    await page.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
    await scheme(page, 'light');
    await page.until(`(c => c && !c.hidden && !c.inert)(document.querySelector('.content'))
        && document.querySelector('nav button')?.textContent === 'Memory edit'`, 15000);
    await page.eval(`[...document.querySelectorAll('nav button')].find(b => b.textContent === 'Memory edit').click()`);
    await frameUntil(page, `document.querySelector('.card .pill')?.textContent === 'Connected'
        && ${hexOf(0)}.startsWith('00 01 02')`, 15000);
    return page;
}

try {
    await open();
    check(await ui.eval(tabs) === 'Memory edit,Target,Network,System,Advanced,Extensions',
        `the Memory edit tab is left of Target (${await ui.eval(tabs)})`);

    // Reading
    const first = await inFrame(ui, `[document.querySelector('.card h2').textContent, ${addrOf(0)}, ${addrOf(1)}, ${hexOf(1)},
        ${row(1)}.querySelector('.text').textContent, ${status}]`);
    check(first.join('#') === 'Memory edit#20000000#20000010#10 11 12 13 14 15 16 17 18 19 1a 1b 1c 1d 1e 1f'
        + '#................#0x20000000', `the first rows (${first.join('#')})`);
    const frameHeight = `document.querySelector('iframe[title="Memory edit"]').getBoundingClientRect().height`;
    await sleep(300);
    check(await ui.eval(frameHeight) === await inFrame(ui, `Math.ceil(document.documentElement.getBoundingClientRect().height)`),
        'the frame is as high as its page');
    const rows = await ui.eval(`(window.fake.memoryLog ?? []).map(m => m.op + ':' + m.address.toString(16) + ':' + m.length + ':' + m.width)`);
    check(rows.length > 0 && rows.every(r => r.startsWith('1:') && r.endsWith(':4')), `reads use width 4 (${rows})`);
    check(!(await inFrame(ui, `document.body.innerText`)).includes('halt or synchronise'), 'the editor has no note about the target running');
    check(await inFrame(ui, `document.querySelector('details').hidden`) && await inFrame(ui, `document.querySelector('.actions').firstChild.className === 'note' && document.querySelector('.actions').firstChild.hidden`),
        'the log isn\'t displayed before a failure and the modified count is hidden, left of the buttons');
    await shot(ui, 'start-light');
    await scheme(ui, 'dark');
    await sleep(200);
    await shot(ui, 'start-dark');
    await scheme(ui, 'light');

    // Go to
    await inFrame(ui, setValue('input[name=goto]', '20001000'));
    await inFrame(ui, `(document.querySelector('input[name=goto]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })), true)`);
    await frameUntil(ui, `${addrOf(2)} === '20001000' && ${hexOf(2)}.startsWith('00 01 02')`);
    check(await inFrame(ui, status) === '0x20001000', 'Go to puts the cursor at the address');
    await inFrame(ui, setValue('input[name=goto]', 'xyz'));
    await inFrame(ui, click('Go'));
    check(await inFrame(ui, msg) === 'Address must be up to 8 hex digits.', 'Go to rejects a bad address');
    await inFrame(ui, setValue('input[name=goto]', '20001000'));
    await inFrame(ui, click('Go'));

    // Editing in the hex pane
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('4'));
    check(await inFrame(ui, `${hexOf(2)}.startsWith('40 01')`) && await inFrame(ui, `${row(2)}.querySelector('.cells').children[0].className`) === 'b modified cursor',
        'a digit overwrites the high nibble and the byte is modified');
    await inFrame(ui, keys('1'));
    check(await inFrame(ui, `${hexOf(2)}.startsWith('41 01')`) && await inFrame(ui, status) === '0x20001001' && await inFrame(ui, modifiedCount) === '1 byte modified',
        `the second digit overwrites the low nibble, the cursor moves on and one byte is counted as modified (${await inFrame(ui, status)})`);
    await inFrame(ui, key('Tab'));
    await inFrame(ui, keys('Z'));
    check(await inFrame(ui, `${hexOf(2)}.startsWith('41 5a')`), 'a character in the ASCII pane writes its byte');
    await inFrame(ui, key('Tab'));
    await inFrame(ui, key('ArrowDown'));
    await inFrame(ui, keys('deadbeef'));
    await shot(ui, 'modified');
    check(await inFrame(ui, `[${button('Write')}.disabled, ${button('Write flash')}.disabled, ${button('Discard')}.disabled]`).then(a => a.join()) === 'false,true,false',
        'Write and Discard are enabled, Write flash isn\'t');

    // Write
    check(await ui.eval(`window.fake.claimHolder === null`), 'the target isn\'t claimed before the first Write');
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    const written = (await writes(ui)).replace(/.*/, (j) => JSON.parse(j).map(w => `${w.address.toString(16)}:${w.width}:${w.length}`).join());
    check(written === '20001000:2:2,20001012:2:4', `modified bytes are written in the widest accesses that fit (${written})`);
    check(await ui.eval(`window.fake.claimHolder !== null`), 'the first Write claims the target');
    check(await inFrame(ui, msg) === 'Wrote 6 bytes at 0x20001000.', `Write says how many bytes (${await inFrame(ui, msg)})`);
    await frameUntil(ui, `${hexOf(2)}.startsWith('41 5a 02')`);
    check(await inFrame(ui, `${hexOf(2)}.startsWith('41 5a 02')`) && await inFrame(ui, `${hexOf(3)}.startsWith('10 11 de ad be ef 16')`),
        'the bytes read back as written');
    check(await inFrame(ui, modifiedCount) === '', 'no edits are modified after Write');
    await shot(ui, 'written');

    // Discard
    await inFrame(ui, keys('99'));
    check(await inFrame(ui, modifiedCount) === '1 byte modified', 'a new edit is counted as modified');
    await shot(ui, 'one-byte-modified');
    await inFrame(ui, click('Discard'));
    check(await inFrame(ui, msg) === '' && await inFrame(ui, modifiedCount) === '', 'Discard clears the highlights and says nothing');

    // Selection and Save
    await inFrame(ui, setValue('input[name=goto]', '20001000'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '20001000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    for (let i = 0; i < 3; i++) await inFrame(ui, key('ArrowRight', true));
    check(await inFrame(ui, `document.querySelectorAll('.cells .sel').length`) === 4 && await inFrame(ui, status) === '0x20001003', `Shift with an arrow selects 4 bytes and the status line shows only the cursor (${await inFrame(ui, status)})`);
    await shot(ui, 'selected');
    await inFrame(ui, click('Save'));
    await frameUntil(ui, `${msg}.startsWith('Saved')`);
    for (let i = 0; i < 50 && !fs.existsSync(path.join(downloads, '20001000-20001003.bin')); i++) await sleep(100);
    const saved = fs.existsSync(path.join(downloads, '20001000-20001003.bin'))
        ? [...fs.readFileSync(path.join(downloads, '20001000-20001003.bin'))].join() : null;
    check(saved === '65,90,2,3', `Save downloads the selected range as 20001000-20001003.bin (${saved})`);
    await inFrame(ui, key('Escape'));

    // Faults and the log
    await ui.eval(`window.fake.memoryFaults = [0x20001010, 0x20001014], true`);
    await inFrame(ui, click('Refresh'));
    await frameUntil(ui, `${hexOf(3)}.includes('??')`);
    check(await inFrame(ui, hexOf(3)) === '?? ?? ?? ?? ?? ?? ?? ?? 18 19 1a 1b 1c 1d 1e 1f', 'a fault shows ?? for its bytes only');
    check(await inFrame(ui, `document.querySelector('.log span').textContent.trim()`) === 'Read of 0x20001010 to 0x20001017: Target memory at that address not readable.',
        'the log lists adjacent faults as one entry');
    check(await inFrame(ui, `document.querySelector('details summary').textContent`) === 'Log' && await inFrame(ui, `document.querySelector('details').hidden`) === false, 'the log is displayed after the first failure, with its header and no count');
    await inFrame(ui, click('Refresh'));
    await frameUntil(ui, `document.querySelectorAll('.log span').length === 2`);
    check((await inFrame(ui, `document.querySelectorAll('.log span').length`)) === 2, 'Refresh reads a fault again, so the log has a second entry');
    await inFrame(ui, `(document.querySelector('details').open = true, true)`);
    await shot(ui, 'fault');
    const logCount = () => inFrame(ui, `document.querySelectorAll('.log span').length`);
    const readsFault = () => ui.eval(`window.fake.memoryLog.some(m => m.op === 1 && m.address < 0x20001018 && m.address + m.length > 0x20001010)`);
    // A change of access width leaves a stored fault alone.
    await ui.eval(`window.fake.memoryLog = [], true`);
    await inFrame(ui, setValue('select[name=width]', '1'));
    await sleep(700);
    check(!(await readsFault()) && await logCount() === 2 && await ui.eval(`window.fake.memoryLog.length > 0`),
        'a change of access width reads again without reading a fault');
    await inFrame(ui, setValue('select[name=width]', ''));
    await sleep(500);
    // So does Write.
    await inFrame(ui, setValue('input[name=goto]', '20001020'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(0)} === '20001000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('55'));
    await ui.eval(`window.fake.memoryLog = [], true`);
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    await sleep(700);
    check(!(await readsFault()) && await logCount() === 2 && await ui.eval(`window.fake.memoryLog.some(m => m.op === 1)`),
        'Write reads back without reading a fault');
    // A TARGET message reads it again.
    await ui.eval(`window.fake.setTarget({ ...window.fake.target }), true`);
    await frameUntil(ui, `document.querySelectorAll('.log span').length === 3`);
    check(await inFrame(ui, `document.querySelector('.log span').textContent.trim()`) === 'Read of 0x20001010 to 0x20001017: Target memory at that address not readable.',
        'a TARGET message reads a fault again');
    // So does Go to, for the address it lands on.
    await inFrame(ui, setValue('input[name=goto]', '20001010'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `document.querySelectorAll('.log span').length === 4`);
    check(await inFrame(ui, `document.querySelector('.log span').textContent.trim()`) === 'Read of 0x20001010: Target memory at that address not readable.',
        'Go to reads the fault it lands on again');
    await ui.eval(`window.fake.memoryFaults = [], true`);
    await inFrame(ui, click('Refresh'));
    await frameUntil(ui, `!${hexOf(3)}.includes('??')`);

    // Live refresh is off until it is turned on.
    await ui.eval(`window.fake.memoryLog = [], true`);
    await sleep(1600);
    check(await reads(ui) === 0 && !(await inFrame(ui, `document.querySelector('input[name=live]').checked`)), 'live refresh is off by default');
    await ui.eval(`window.fake.memoryFaults = [0x20001040], true`);
    await inFrame(ui, click('Refresh'));
    await frameUntil(ui, `document.querySelectorAll('.log span').length === 5`);
    await sleep(800);
    await ui.eval(`window.fake.memoryLog = [], window.fake.memory.set(0x20001020, 0xee), true`);
    await inFrame(ui, `(document.querySelector('input[name=live]').click(), true)`);
    await frameUntil(ui, `${row(3)}.querySelector('.cells').children[0].classList.contains('changed')`, 5000);
    check(await inFrame(ui, `document.querySelector('select[name=interval]').value`) === '1000', 'live refresh defaults to 1 s');
    await sleep(2500);
    const liveReads = JSON.parse(await ui.eval(`JSON.stringify(window.fake.memoryLog)`));
    check(liveReads.length >= 2 && liveReads.every(m => m.op === 1 && m.address >= 0x20000ff0 && m.address + m.length <= 0x20001130),
        `live refresh reads only the rows on screen (${liveReads.map(m => m.address.toString(16) + '+' + m.length)})`);
    check(!liveReads.some(m => m.address < 0x20001044 && m.address + m.length > 0x20001040) && await logCount() === 5,
        'live refresh doesn\'t read a fault again');
    await shot(ui, 'live');
    await inFrame(ui, `(document.querySelector('input[name=live]').click(), true)`);
    await sleep(300);
    const stopped = await reads(ui);
    await sleep(1500);
    check(await reads(ui) === stopped, 'turning live refresh off stops the reads');
    await ui.eval(`window.fake.memoryFaults = [], true`);
    await inFrame(ui, click('Refresh'));
    await sleep(500);

    // NON_SECURE follows TARGET's swd bits: Secure state without Secure access sets it.
    const flags = (op) => ui.eval(`JSON.stringify([...new Set(window.fake.memoryLog.filter(m => m.op === ${op}).map(m => m.flags))])`);
    await ui.eval(`window.fake.setTarget({ ...window.fake.target, swd: 0x1f }), window.fake.memoryLog = [], true`);
    await sleep(500);
    await inFrame(ui, click('Refresh'));
    await sleep(500);
    check(await flags(1) === '[1]', `reads set NON_SECURE with Secure state and no Secure access (${await flags(1)})`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('11'));
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    check(await flags(2) === '[1]', `writes set NON_SECURE too (${await flags(2)})`);
    await ui.eval(`window.fake.setTarget({ ...window.fake.target, swd: 0x3f }), window.fake.memoryLog = [], true`);
    await sleep(500);
    await inFrame(ui, click('Refresh'));
    await sleep(500);
    check(await flags(1) === '[0]', `reads clear it with Secure access (${await flags(1)})`);

    // Bookmarks
    await inFrame(ui, setValue('input[name=goto]', '20001020'));
    await inFrame(ui, click('Go'));
    await inFrame(ui, setValue('input[name=name]', 'RAM'));
    await inFrame(ui, click('Add'));
    check((await inFrame(ui, `document.querySelector('select[name=bookmark]').textContent`)).includes('RAM (20001020)'), 'a bookmark is added');
    await inFrame(ui, setValue('input[name=goto]', '30000000'));
    await inFrame(ui, click('Go'));
    await inFrame(ui, setValue('select[name=bookmark]', '0'));
    await frameUntil(ui, `${addrOf(2)} === '20001020'`);
    check(await inFrame(ui, status) === '0x20001020', `choosing a bookmark goes to it (${await inFrame(ui, status)})`);
    await shot(ui, 'bookmarks');

    // Row width and access width
    await inFrame(ui, setValue('select[name=row]', '8'));
    check(await inFrame(ui, `${row(0)}.querySelector('.cells').children.length`) === 8, 'rows of 8 bytes');
    await inFrame(ui, setValue('select[name=row]', '32'));
    check(await inFrame(ui, `${row(0)}.querySelector('.cells').children.length`) === 32, 'rows of 32 bytes');
    await shot(ui, 'row-32');
    await inFrame(ui, setValue('select[name=row]', '16'));
    await inFrame(ui, setValue('select[name=width]', '1'));
    await ui.eval(`window.fake.memoryLog = [], true`);
    await inFrame(ui, click('Refresh'));
    await sleep(500);
    check(await ui.eval(`window.fake.memoryLog.length > 0 && window.fake.memoryLog.every(m => m.width === 1)`), 'a fixed access width is used for reads');
    await inFrame(ui, setValue('select[name=width]', ''));

    // Write flash
    await inFrame(ui, setValue('input[name=goto]', '10000000'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '10000000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('a5'));
    check((await inFrame(ui, `${row(2)}.querySelector('.cells').children[0].className`)).startsWith('b modified flash'),
        'a flash edit is drawn in the flash colour');
    await shot(ui, 'modified-flash');
    await inFrame(ui, setValue('input[name=goto]', '20001000'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '20001000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('77'));
    check(await inFrame(ui, modifiedCount) === '2 bytes modified' && await inFrame(ui, status) === '0x20001001', `two modified bytes are counted and the status line is the cursor only (${await inFrame(ui, modifiedCount)}, ${await inFrame(ui, status)})`);
    await inFrame(ui, click('Write flash'));
    check((await inFrame(ui, `document.querySelector('.prompt').textContent`)).startsWith('Writing flash resets the target into its bootloader, then resets it again to run the firmware. Modified bytes outside flash will be discarded.'),
        `the prompt (${await inFrame(ui, `document.querySelector('.prompt').textContent`)})`);
    await shot(ui, 'flash-prompt');
    await inFrame(ui, `([...document.querySelectorAll('.prompt button')].find(b => b.textContent === 'Cancel').click(), true)`);
    check(await inFrame(ui, `document.querySelector('.prompt').hidden`) && (await ui.eval(`(window.fake.flashLog ?? []).length`)) === 0, 'Cancel writes nothing');
    await ui.eval(`window.fake.memoryLog = [], true`);
    await inFrame(ui, click('Write flash'));
    await inFrame(ui, `([...document.querySelectorAll('.prompt button')].find(b => b.textContent === 'Write flash').click(), true)`);
    await frameUntil(ui, `${msg}.startsWith('Wrote')`, 20000);
    const flashLog = await ui.eval(`JSON.stringify(window.fake.flashLog.map(f => [f.id, f.address.toString(16), f.size, f.data ? [...f.data.slice(0, 1)] : null]))`);
    check(flashLog.startsWith('[[132,"10000000",4096,null],[3,"10000000",4096,null],[5,"10000000",4096,[165]],[10,'),
        `the sector is read, erased and programmed, then the target is reset (${flashLog})`);
    check(await ui.eval(`window.fake.flashLog.map(f => f.id).join()`) === '132,3,5,10', 'nothing else is sent to flash');
    check(!(await ui.eval(`window.fake.memoryLog.some(m => m.op === 2)`)), 'the edit outside flash is discarded and never sent');
    check(await inFrame(ui, msg) === 'Wrote 1 byte at 0x10000000.', `the result (${await inFrame(ui, msg)})`);
    check(await inFrame(ui, modifiedCount) === '', 'the other modified bytes were discarded');
    await shot(ui, 'flash-written');

    // The RP2350's second chip select: flash or PSRAM, asked at Write flash
    const modifyAt = async (addr, digits) => {
        await inFrame(ui, setValue('input[name=goto]', addr));
        await inFrame(ui, click('Go'));
        await frameUntil(ui, `${addrOf(2)} === ${JSON.stringify((parseInt(addr, 16) & ~0xf).toString(16))}`);
        await inFrame(ui, `${grid}.focus(), true`);
        await inFrame(ui, keys(digits));
    };
    const question = `document.querySelectorAll('.prompt')[1]`;
    const reset = () => ui.eval(`window.fake.memoryLog = [], window.fake.flashLog = [], true`);
    const flashAddresses = () => ui.eval(`JSON.stringify(window.fake.flashLog.filter(f => f.id === 3 || f.id === 5).map(f => f.id + ':' + f.address.toString(16)))`);
    const cs1Class = () => inFrame(ui, `${row(2)}.querySelector('.cells').children[0].className`);
    const Q = 'Flash or PSRAM at 0x11000000 (CS1)?';
    await inFrame(ui, click('Discard'));
    await modifyAt('11000000', 'a5');
    check((await cs1Class()).startsWith('b modified') && !(await cs1Class()).includes('flash'), `an edit on CS1 is highlighted as a plain modified edit (${await cs1Class()})`);
    check(await inFrame(ui, `[${button('Write')}.disabled, ${button('Write flash')}.disabled].join()`) === 'false,false', 'with only CS1 edits both Write and Write flash are enabled');
    // Cancel writes nothing.
    await reset();
    await inFrame(ui, click('Write flash'));
    check(await inFrame(ui, `${question}.hidden === false && ${question}.firstChild.textContent`) === Q
        && await inFrame(ui, `[...${question}.querySelectorAll('button')].map(b => b.textContent).join()`) === 'Flash,PSRAM,Cancel', 'Write flash asks about CS1 with Flash, PSRAM and Cancel');
    await shot(ui, 'cs1-question');
    await inFrame(ui, `([...${question}.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click(), true)`);
    check(await inFrame(ui, `${question}.hidden`) && (await ui.eval(`window.fake.flashLog.length + window.fake.memoryLog.filter(m => m.op === 2).length`)) === 0
        && await inFrame(ui, modifiedCount) === '1 byte modified', 'Cancel writes nothing and keeps the edit modified');
    // Write sends it as a plain write and doesn't ask.
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    check(JSON.parse(await writes(ui)).map(w => w.address.toString(16)).join() === '11000000' && await inFrame(ui, `${question}.hidden`) && (await ui.eval(`window.fake.flashLog.length`)) === 0,
        'Write sends a CS1 edit as a plain write without asking');
    // PSRAM with only CS1 edits is a plain write, as Write does: no reset and no confirmation.
    await modifyAt('11000000', 'a5');
    await ui.eval(`window.fake.resetLog = [], window.fake.memoryLog = [], window.fake.flashLog = [], true`);
    await inFrame(ui, click('Write flash'));
    await inFrame(ui, `([...${question}.querySelectorAll('button')].find(b => b.textContent === 'PSRAM').click(), true)`);
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    check(await inFrame(ui, msg) === 'Wrote 1 byte at 0x11000000.' && JSON.parse(await writes(ui)).map(w => `${w.address.toString(16)}:${w.length}`).join() === '11000000:1'
        && await inFrame(ui, `document.querySelectorAll('.prompt')[0].hidden`) && await ui.eval(`window.fake.resetLog.length + window.fake.flashLog.length`) === 0
        && await inFrame(ui, modifiedCount) === '', 'PSRAM with only CS1 edits writes them as plain writes, with no confirmation, no reset and no flash command');
    // The same with a RAM edit modified too: it is written as well, as Write would.
    await modifyAt('11000000', 'a6');
    await modifyAt('20001000', '66');
    await ui.eval(`window.fake.resetLog = [], window.fake.memoryLog = [], true`);
    await inFrame(ui, click('Write flash'));
    await inFrame(ui, `([...${question}.querySelectorAll('button')].find(b => b.textContent === 'PSRAM').click(), true)`);
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    check(JSON.parse(await writes(ui)).map(w => w.address.toString(16)).join() === '11000000,20001000' && await ui.eval(`window.fake.resetLog.length`) === 0,
        'PSRAM with only CS1 and RAM edits writes both as plain writes');
    // Flash: the CS1 edit is written as a flash edit, the RAM edit is discarded.
    await modifyAt('10000000', 'a5');
    await modifyAt('11000000', 'b6');
    await modifyAt('20001000', '77');
    await reset();
    await inFrame(ui, click('Write flash'));
    await inFrame(ui, `([...${question}.querySelectorAll('button')].find(b => b.textContent === 'Flash').click(), true)`);
    check((await inFrame(ui, `document.querySelectorAll('.prompt')[0].textContent`)).startsWith('Writing flash resets the target into its bootloader, then resets it again to run the firmware. Modified bytes outside flash will be discarded.'),
        'after Flash the confirmation says the RAM edit is discarded');
    await inFrame(ui, `([...document.querySelectorAll('.prompt')[0].querySelectorAll('button')].find(b => b.textContent === 'Write flash').click(), true)`);
    await frameUntil(ui, `${msg}.startsWith('Wrote')`, 20000);
    check(await flashAddresses() === '["3:10000000","5:10000000","3:11000000","5:11000000"]', `Flash writes both sectors (${await flashAddresses()})`);
    check(!(await ui.eval(`window.fake.memoryLog.some(m => m.op === 2)`)) && await inFrame(ui, modifiedCount) === '', 'the RAM edit was never sent and nothing is modified');
    // PSRAM: the CS1 edit is discarded with the other edits that aren't flash.
    await modifyAt('10000000', 'a5');
    await modifyAt('11000000', 'b6');
    await reset();
    await inFrame(ui, click('Write flash'));
    await inFrame(ui, `([...${question}.querySelectorAll('button')].find(b => b.textContent === 'PSRAM').click(), true)`);
    check((await inFrame(ui, `document.querySelectorAll('.prompt')[0].textContent`)).includes('Modified bytes outside flash will be discarded.'), 'after PSRAM the confirmation says the CS1 edit is discarded');
    await inFrame(ui, `([...document.querySelectorAll('.prompt')[0].querySelectorAll('button')].find(b => b.textContent === 'Write flash').click(), true)`);
    await frameUntil(ui, `${msg}.startsWith('Wrote')`, 20000);
    check(await flashAddresses() === '["3:10000000","5:10000000"]' && !(await ui.eval(`window.fake.memoryLog.some(m => m.op === 2)`))
        && await inFrame(ui, modifiedCount) === '', `PSRAM writes only the flash sector and discards the CS1 edit (${await flashAddresses()})`);
    // The answer applies to one Write flash: the next asks again.
    await modifyAt('11000000', 'c7');
    await inFrame(ui, click('Write flash'));
    check(await inFrame(ui, `${question}.hidden`) === false, 'the next Write flash asks again');
    await inFrame(ui, `([...${question}.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click(), true)`);
    await inFrame(ui, click('Discard'));
    await shot(ui, 'cs1-done');

    // A bookmark requires a name.
    await inFrame(ui, setValue('input[name=name]', ''));
    await inFrame(ui, click('Add'));
    check(await inFrame(ui, `[...document.querySelectorAll('.card')].find(c => c.querySelector('h2')?.textContent === 'Bookmarks').querySelector('.msg').textContent`) === 'A bookmark requires a name.', 'a bookmark requires a name');
    // A fixed width needs the bytes around the edit. They fault here, after the edit is modified.
    await modifyAt('20001041', '11');
    await ui.eval(`window.fake.memoryFaults = [0x20001040], true`);
    await inFrame(ui, click('Refresh'));
    await frameUntil(ui, `${hexOf(2)}.startsWith('?? 11 ?? ??')`);
    await inFrame(ui, setValue('select[name=width]', '4'));
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Access width 4')`);
    check(await inFrame(ui, msg) === 'Access width 4 requires 0x20001040 to 0x20001043 to be read first.', `${await inFrame(ui, msg)}`);
    await inFrame(ui, setValue('select[name=width]', ''));
    await inFrame(ui, click('Discard'));
    await ui.eval(`window.fake.memoryFaults = [], true`);
    await inFrame(ui, click('Refresh'));
    await sleep(500);

    // On an MCU other than the RP2040 and RP2350 the editor knows no flash: every address is a plain write.
    await ui.eval(`window.fake.setTarget({ ...window.fake.target, targetid: 0x00410041 }), true`);
    await sleep(500);
    await modifyAt('10000000', '5a');
    check((await cs1Class()).startsWith('b modified') && !(await cs1Class()).includes('flash') && await inFrame(ui, `${button('Write flash')}.disabled`) && await inFrame(ui, `${button('Write')}.disabled`) === false,
        'on another MCU a modified edit at 0x10000000 is a plain edit and Write flash is disabled');
    await ui.eval(`window.fake.memoryLog = [], true`);
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    check(JSON.parse(await writes(ui)).map(w => w.address.toString(16)).join() === '10000000', 'on another MCU Write sends the edit as a plain write');
    await ui.eval(`window.fake.setTarget({ ...window.fake.target, targetid: 0x00040927 }), true`);
    await sleep(500);

    // Flash on a board without a boot pin
    await ui.eval(`window.fake.setTarget({ ...window.fake.target, services: [[1, 1], [1, 3], [2, 0], [6, 0]] }), true`);
    await sleep(300);
    await inFrame(ui, setValue('input[name=goto]', '10000000'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '10000000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('a5'));
    await inFrame(ui, click('Write flash'));
    check(await inFrame(ui, msg) === 'Flash isn\'t writable on this target.' && await inFrame(ui, `document.querySelector('.prompt').hidden`),
        `Write flash without a boot pin (${await inFrame(ui, msg)})`);
    await shot(ui, 'flash-not-writable');

    // A target without SWD_MEMORY
    await ui.eval(`window.fake.setTarget({ ...window.fake.target, services: [[1, 0], [6, 0]] }), true`);
    await frameUntil(ui, `document.querySelector('p.msg.bad') && !document.querySelector('p.msg.bad').hidden`);
    const dead = await inFrame(ui, `[document.querySelector('p.msg.bad').textContent, ${button('Write')}.disabled, ${button('Refresh')}.disabled]`);
    check(dead.join('#') === 'Target memory not readable over SWD.#true#true', `no SWD_MEMORY (${dead})`);
    await shot(ui, 'no-swd');

    // An RP2040 doesn't ask: 0x11000000 isn't flash or chip select 1 there.
    await open('pico');
    const q = `document.querySelectorAll('.prompt')[1]`;
    await inFrame(ui, setValue('input[name=goto]', '11000000'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '11000000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('a5'));
    check(await inFrame(ui, `${button('Write flash')}.disabled`), 'on an RP2040 an edit at 0x11000000 isn\'t flash, so Write flash is disabled');
    await inFrame(ui, setValue('input[name=goto]', '10000000'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '10000000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('a5'));
    await inFrame(ui, click('Write flash'));
    check(await inFrame(ui, `${q}.hidden`) && (await inFrame(ui, `document.querySelectorAll('.prompt')[0].textContent`)).includes('Modified bytes outside flash will be discarded.'),
        'on an RP2040 Write flash doesn\'t ask and discards the edit at 0x11000000 as another edit');
} catch (e) {
    failures++;
    console.log(`FAIL ${e.stack ?? e}`);
    if (ui) {
        console.log('FAKE', await ui.eval(`JSON.stringify({ n: (window.fake.flashLog ?? []).map(f => f.id).join(), t: window.fake.target.state, sv: window.fake.target.services.length })`));
        console.log('LOG', await inFrame(ui, `[...document.querySelectorAll('.log span')].map(l => l.textContent.trim()).join('|') + ' ' + document.querySelector('.prompt + .msg').className`).catch(x => x.message));
        console.log('DBG', await inFrame(ui, `[document.querySelector('input[name=live]').checked, document.querySelector('.toolbar + .msg').textContent, ${hexOf(4)}].join('|')`).catch(x => x.message), await ui.eval(`JSON.stringify(window.fake.memoryLog.slice(-4))`));
        console.log('MSG', await inFrame(ui, msg).catch(x => `frame: ${x.message}`));
        console.log(await ui.eval(`document.body.innerText.slice(0, 600)`).catch(() => ''));
    }
} finally {
    chrome.kill();
    await sleep(500);
    server.kill();
    for (const s of [uiServer, sites]) {
        s.close();
        s.closeAllConnections?.();
    }
    fs.rmSync(downloads, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
