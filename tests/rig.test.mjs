// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The memory editor's UI, side-loaded on the rig Airfrog, in headless Chrome
// on the Mac that reaches it at 192.168.0.145, with the rig target's RAM
// checked through `airfrog target peek` on sb1. Run with the rig lock held.
// Builds the test repository first with
//   repository.py build /tmp/m14-rig-repo --port 18211 --memory-edit --z27 http://127.0.0.1:18212/
// and installs its packages/memory-edit-0.1.0.afx on the Airfrog.
//
// Usage: node tests/rig.test.mjs [SHOTS]

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.AIRFROG_SITE ?? path.join(HERE, '../../airfrog-site'));
const { Cdp } = await import(path.join(ROOT, 'tests/js/chrome/harness.mjs'));
const REPOSITORY_PY = path.resolve(ROOT, '../airfrog-v2/rust/airfrog-ext/test/repository.py');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = path.resolve(process.argv[2] ?? path.join(HERE, 'shots'));
const PAGE_PORT = 18781;
const REPO_PORT = 18211;
const IMAGES_PORT = 18212;
const REPO = `http://127.0.0.1:${REPO_PORT}`;
const UI = `http://localhost:${REPO_PORT}/ui/memory-edit/`;
const PAGE = `http://localhost:${PAGE_PORT}/tests/ui/browser/`;
const JS_VERSION = fs.readFileSync(path.join(ROOT, 'js/js-version'), 'utf8').trim();

let failures = 0;
const check = (ok, what) => {
    if (!ok) failures++;
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}\n`);
};

// images.airfrog.org's client library and setup module, from airfrog-site.
const images = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const library = `/js/v${JS_VERSION}/`;
    const file = p.startsWith(library) ? path.join(ROOT, 'js', p.slice(library.length))
        : /^\/firmware\/airfrog-[^/]+\/v[^/]+\/setup\.js$/.test(p) ? path.join(ROOT, 'build/setup/setup.js') : null;
    if (!file || p.includes('..') || !fs.existsSync(file)) {
        res.writeHead(404).end();
        return;
    }
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store' }).end(fs.readFileSync(file));
});
await new Promise(r => images.listen(IMAGES_PORT, '127.0.0.1', r));


const REPO_DIR = '/tmp/m14-rig-repo';
const RIG = 'http://192.168.0.145/';
const python = path.join(execFileSync(path.join(ROOT, 'ci/install-python.sh'), { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(), 'python3');
const repository = spawn(python, ['-I', REPOSITORY_PY, 'serve', REPO_DIR, '--port', String(REPO_PORT)], { stdio: 'ignore' });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-edit-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', '--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
const keep = (text) => { stderr += text; };
chrome.stderr.setEncoding('utf8').on('data', keep);
chrome.on('error', (e) => { stderr += e.message; });
let port = null;
for (let i = 0; i < 100 && !port; i++) {
    await new Promise(r => setTimeout(r, 100));
    try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n'); } catch (e) { /* not yet */ }
}
if (!port) {
    let exit = null;
    if (chrome.signalCode) exit = `killed by ${chrome.signalCode}`;
    // Without a pid, Chrome never ran and exitCode is spawn's error number
    else if (chrome.pid && chrome.exitCode !== null) exit = `exit code ${chrome.exitCode}`;
    throw new Error(['Chrome didn\'t start', stderr.trimEnd(), exit].filter(Boolean).join('\n'));
}
// The pipe is still read, so Chrome never blocks writing to it
chrome.stderr.off('data', keep);
const cdp = await Cdp.connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function shot(page, name) {
    await sleep(300);
    const { data } = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
}
async function inFrame(page, expression) {
    const { frameTree } = await page.call('Page.getFrameTree');
    const find = (t) => (t.frame.url.startsWith(UI) ? t.frame : (t.childFrames ?? []).map(find).find(Boolean));
    const frame = find(frameTree);
    if (!frame) return null;
    const { executionContextId } = await page.call('Page.createIsolatedWorld', { frameId: frame.id });
    const r = await page.call('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
}
async function frameUntil(page, expression, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = await inFrame(page, expression).catch(() => null);
        if (v) return v;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${expression}`);
        await sleep(150);
    }
}
const grid = `document.querySelector('.grid')`;
const row = (n) => `${grid}.children[${n}]`;
const hexOf = (n) => `[...${row(n)}.querySelector('.cells').children].map(c => c.textContent).join(' ')`;
const addrOf = (n) => `${row(n)}.querySelector('.addr').textContent`;
const keys = (text) => `[...${JSON.stringify(text)}].forEach(k => ${grid}.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))) || true`;
const button = (label) => `[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)})`;
const click = (label) => `(${button(label)}.click(), true)`;
const msg = `document.querySelector('.prompt + .msg').textContent`;
const setValue = (selector, value) => `(() => { const e = document.querySelector(${JSON.stringify(selector)});
    e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
// The editor's claim ends 10 s after its last Write, and the CLI's claim is BUSY until then.
const peek = async (a, n) => (await sleep(11000), execFileSync('ssh', ['sb1', `/tmp/m14-1/airfrog-v2/rust/target/release/airfrog -A 192.168.0.145 target peek -a ${a} -l ${n}`]).toString());

let ui = null;
try {
    ui = await cdp.open(RIG);
    await ui.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
    await ui.until(`[...document.querySelectorAll('nav button')].some(b => b.textContent === 'Memory edit')`, 20000);
    await ui.eval(`[...document.querySelectorAll('nav button')].find(b => b.textContent === 'Memory edit').click()`);
    await frameUntil(ui, `document.querySelector('.card .pill')?.textContent === 'Connected' && !${hexOf(0)}.includes('··')`);
    const first = await inFrame(ui, hexOf(0));
    check(first.startsWith('c5 58 47 b3'), `the first row is the rig's RAM (${first})`);
    const log = await inFrame(ui, `[...document.querySelectorAll('.log span')].map(l => l.textContent.trim()).join('|')`);
    check(log === 'Read of 0x1fffff80 to 0x1fffffff: Target memory at that address not readable.',
        `the unmapped rows above RAM are one log entry (${log})`);
    await shot(ui, 'rig-start');

    await inFrame(ui, setValue('input[name=goto]', '2007f000'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '2007f000' && ${hexOf(2)}.startsWith('00 00')`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('deadbeef'));
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    check(await inFrame(ui, msg) === 'Wrote 4 bytes at 0x2007f000.', `Write (${await inFrame(ui, msg)})`);
    const cli = await peek('0x2007f000', 4);
    check(cli.includes('de ad be ef'), `the CLI reads what the editor wrote (${cli.trim()})`);
    await shot(ui, 'rig-written');

    // Odd addresses and widths, then restore.
    await inFrame(ui, setValue('input[name=goto]', '2007f101'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '2007f100'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('112233'));
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    check((await peek('0x2007f100', 8)).includes('00 11 22 33'), 'three bytes at an odd address');

    // A fault: the rig's address space above 0x50000000 isn't all mapped.
    await inFrame(ui, setValue('input[name=goto]', 'e0000000'));
    await inFrame(ui, click('Go'));
    await sleep(2000);
    await shot(ui, 'rig-e0000000');
    const rows = await inFrame(ui, hexOf(2));
    check(!rows.includes('··'), `a read of the private peripheral bus completes (${rows})`);

    // Restore the RAM, with the editor.
    await inFrame(ui, setValue('input[name=goto]', '2007f000'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '2007f000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('00000000'));
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    await inFrame(ui, setValue('input[name=goto]', '2007f101'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '2007f100'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys('000000'));
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    const restored = (await peek('0x2007f000', 4)) + (await peek('0x2007f100', 8));
    check(!/[1-9a-f]/.test(restored.replace(/0x2007f[01]00/g, '').replace(/\|.*\|/g, '')), `RAM restored (${restored.replace(/\n/g, ' ')})`);

    // Live refresh against the rig's target, at each interval. The CLI on sb1 changes a RAM byte.
    // The editor's claim from its last Write ends first, so the CLI can write.
    await sleep(11000);
    const sb1 = (args) => execFileSync('ssh', ['sb1', `/tmp/m14-1/airfrog-v2/rust/target/release/airfrog -A 192.168.0.145 ${args}`]).toString();
    const sent = [];
    cdp.on((m) => {
        if (m.method !== 'Network.webSocketFrameSent' || m.params.response.opcode !== 2) return;
        const b = Buffer.from(m.params.response.payloadData, 'base64');
        // TARGET_CMD (0x22) after the 48-byte header: SWD_MEMORY (2) READ (1), then address and length.
        if (b.length >= 60 && b.readUInt16LE(0) === 0x22 && b.readUInt16LE(48) === 2 && b.readUInt16LE(50) === 1) {
            sent.push({ address: b.readUInt32LE(52), length: b.readUInt32LE(56) });
        }
    });
    await ui.call('Network.enable');
    await inFrame(ui, setValue('input[name=goto]', '2007f100'));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '2007f100'`);
    const onScreen = [0x2007f0e0, 0x2007f0e0 + 20 * 16];
    const live = `document.querySelector('input[name=live]')`;
    for (const [i, ms] of [250, 500, 1000, 2000, 5000].entries()) {
        await inFrame(ui, setValue('select[name=interval]', String(ms)));
        await sleep(1500);
        sent.length = 0;
        await sleep(1200);
        const idle = sent.length;
        await inFrame(ui, `(${live}.click(), true)`);
        const value = (0x21 + i).toString(16);
        const seen = inFrame(ui, `new Promise((resolve) => {
            const cell = ${row(3)}.querySelector('.cells').children[0];
            const done = (v) => { observer.disconnect(); resolve(v); };
            const observer = new MutationObserver(() => cell.classList.contains('changed') && done(cell.textContent));
            observer.observe(cell, { attributes: true, childList: true });
            setTimeout(() => done(null), ${2 * ms + 6000});
        })`);
        await sleep(300);
        sb1(`target poke -a 0x2007f110 --data ${value}`);
        const highlighted = await seen;
        const window_ = Math.max(4 * ms, 3000);
        sent.length = 0;
        await sleep(window_);
        const reads = [...sent];
        await inFrame(ui, `(${live}.click(), true)`);
        check(highlighted === value, `${ms} ms: the changed byte is highlighted with its new value (${highlighted})`);
        check(idle === 0, `${ms} ms: no reads while live refresh is off (${idle})`);
        check(reads.length >= Math.floor(window_ / ms) - 1 && reads.length >= 1
            && reads.every(r => r.address >= onScreen[0] && r.address + r.length <= onScreen[1]),
            `${ms} ms: ${reads.length} reads in ${window_} ms, all inside the rows on screen (${[...new Set(reads.map(r => r.address.toString(16) + '+' + r.length))]})`);
    }
    await shot(ui, 'rig-live');
    sb1('target poke -a 0x2007f110 --data 00');

    // A peripheral register: WATCHDOG SCRATCH0, 0x400D800C. Read it, write it through the editor, read it back, restore it.
    const REGISTER = '400d800c';
    const peekWord = async () => (await peek(`0x${REGISTER}`, 4)).match(/0x400d800c\s+((?:[0-9a-f]{2} ?){4})/)[1].trim().replace(/ /g, '');
    const original = await peekWord();
    await inFrame(ui, setValue('input[name=goto]', REGISTER));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '400d8000' && !${hexOf(2)}.includes('··')`);
    const shown = (await inFrame(ui, hexOf(2))).split(' ').slice(12, 16).join('');
    check(shown === original, `the editor shows the register as the CLI does (${shown} and ${original})`);
    const changedTo = (original === '5a5a5a5a') ? 'a5a5a5a5' : '5a5a5a5a';
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys(changedTo));
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    check(await inFrame(ui, msg) === `Wrote 4 bytes at 0x${REGISTER}.`, `the register is written (${await inFrame(ui, msg)})`);
    const after = await peekWord();
    check(after === changedTo, `the CLI reads the new value (${after})`);
    await shot(ui, 'rig-register');
    await inFrame(ui, setValue('input[name=goto]', REGISTER));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `${addrOf(2)} === '400d8000'`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys(original));
    await inFrame(ui, click('Write'));
    await frameUntil(ui, `${msg}.startsWith('Wrote')`);
    const restoredRegister = await peekWord();
    check(restoredRegister === original, `the original value is back (${restoredRegister})`);
} catch (e) {
    failures++;
    console.log(`FAIL ${e.stack ?? e}`);
    if (ui) {
        console.log(await ui.eval(`document.body.innerText.slice(0, 500)`).catch(() => ''));
        console.log(await inFrame(ui, `document.body.innerText.slice(0, 600)`).catch(x => `frame: ${x.message}`));
        await shot(ui, 'rig-failed').catch(() => {});
    }
} finally {
    chrome.kill();
    repository.kill();
    await sleep(500);
    images.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
