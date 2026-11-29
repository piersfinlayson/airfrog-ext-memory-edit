// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Write flash through the memory editor on the rig's Fire 24 F, an RP2350
// running One ROM. Needs the rig lock, the extension side-loaded (see
// rig.test.mjs) and a backup of the Fire's whole flash at
// ~/temp/m14-1/fire24f-before.bin, which the test compares with the flash it
// reads back. It writes only unused sectors and one used ROM data sector.
//
// Usage: node tests/rig-flash.test.mjs [SHOTS]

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
let ui = null;

const sb1 = (args) => execFileSync('ssh', ['sb1', `/tmp/m14-1/airfrog-v2/rust/target/release/airfrog -A 192.168.0.145 ${args}`]).toString();
const BACKUP = path.join(os.homedir(), 'temp/m14-1/fire24f-before.bin');
const expected = Buffer.from(fs.readFileSync(BACKUP));
const FLASH = 0x10000000;
const SECTOR = 4096;
/** Reads flash from the rig with the CLI, after the editor's claim has ended. */
async function readFlash(address, length) {
    await sleep(11000);
    sb1(`target peek -a 0x${address.toString(16)} -l ${length} -o /tmp/m14-1/read.bin`);
    return execFileSync('ssh', ['sb1', 'cat /tmp/m14-1/read.bin'], { maxBuffer: 1 << 26 });
}
const frames = [];
cdp.on((m) => {
    if (m.method !== 'Network.webSocketFrameSent' || m.params.response.opcode !== 2) return;
    const b = Buffer.from(m.params.response.payloadData, 'base64');
    if (b.length < 52 || b.readUInt16LE(0) !== 0x22) return;
    const service = b.readUInt16LE(48);
    const op = b.readUInt16LE(50);
    const f = { service, op };
    if (service === 3 && op === 1) f.cmd = b.readUInt8(64);
    if (service === 3 && op === 1 && b.readUInt8(64) !== 0x0a) f.address = b.readUInt32LE(64 + 8);
    frames.push(f);
});
const flashOps = () => frames.filter(f => f.service === 3 && f.op === 1).map(f => `${f.cmd.toString(16)}${f.address !== undefined ? ':' + f.address.toString(16) : ''}`);
const running = () => ui.eval(`document.body.innerText.includes('One ROM: Running')`);
const modifyAt = async (addr, hex) => {
    await inFrame(ui, setValue('input[name=goto]', addr.toString(16)));
    await inFrame(ui, click('Go'));
    await frameUntil(ui, `parseInt(${addrOf(2)}, 16) <= ${addr} && ${addr} < parseInt(${addrOf(2)}, 16) + 16`);
    await inFrame(ui, `${grid}.focus(), true`);
    await inFrame(ui, keys(hex));
    for (let i = 0; i < hex.length / 2; i++) expected[addr - FLASH + i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
};
const PROMPT = 'Writing flash resets the target into its bootloader, then resets it again to run the firmware.';
const flashNow = async (others) => {
    frames.length = 0;
    await inFrame(ui, click('Write flash'));
    const text = await inFrame(ui, `document.querySelectorAll('.prompt')[0].textContent`);
    check(text.startsWith(others ? `${PROMPT} Modified bytes outside flash will be discarded.` : PROMPT) && (others || !text.includes('Modified bytes')),
        `the confirmation (${text.replace(/Write flashCancel$/, '')})`);
    await inFrame(ui, `([...document.querySelectorAll('.prompt')[0].querySelectorAll('button')].find(b => b.textContent === 'Write flash').click(), true)`);
    await frameUntil(ui, `${msg}.startsWith('Wrote') || document.querySelector('.prompt + .msg').className.includes('bad')`, 120000);
};
const verify = async (from, to, what) => {
    const a = Math.max(from - SECTOR, 0);
    const n = to + 2 * SECTOR - a;
    const got = await readFlash(FLASH + a, n);
    const want = expected.subarray(a, a + n);
    check(got.equals(want), `${what}: flash 0x${(FLASH + a).toString(16)} + ${n} read back equals the backup plus the edits`);
};
const comesBack = async (what) => {
    for (let i = 0; i < 120 && !(await running()); i++) await sleep(500);
    check(await running(), `${what}: One ROM runs again (header: One ROM: Running)`);
    if (!(await running())) throw new Error('the target did not come back');
};

try {
    ui = await cdp.open(RIG);
    await ui.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
    await ui.call('Network.enable');
    await ui.until(`[...document.querySelectorAll('nav button')].some(b => b.textContent === 'Memory edit')`, 20000);
    await ui.eval(`[...document.querySelectorAll('nav button')].find(b => b.textContent === 'Memory edit').click()`);
    await frameUntil(ui, `document.querySelector('.card .pill')?.textContent === 'Connected'`);
    check(await running(), 'One ROM runs before the test');

    // 1. An edit in one sector, in an unused sector
    await modifyAt(0x10041010, 'a1b2c3d4');
    await flashNow(false);
    check(await inFrame(ui, msg) === 'Wrote 4 bytes at 0x10041010.', `result (${await inFrame(ui, msg)})`);
    const ops1 = flashOps();
    check(ops1.join() === '6:0,84:10041000,3:10041000,5:10041000,a', `the sector is read, erased and programmed (PICOBOOT EXIT_XIP 0x06 first), then the target is rebooted (${ops1})`);
    const resetBoot = frames.find(f => f.service === 1);
    check(resetBoot?.op === 2 && frames.indexOf(resetBoot) < frames.findIndex(f => f.service === 3), 'the target was reset into its bootloader (RESET_BOOT) before any PICOBOOT command');
    await shot(ui, 'rig-flash-1');
    await comesBack('one sector');
    await verify(0x41000, 0x42000, 'one sector');

    // 2. An edit spanning two sectors
    await modifyAt(0x10042ffe, 'e1e2e3e4');
    await flashNow(false);
    check(await inFrame(ui, msg) === 'Wrote 4 bytes at 0x10042ffe.', `result (${await inFrame(ui, msg)})`);
    check(flashOps().join() === '6:0,84:10042000,3:10042000,5:10042000,6:0,84:10043000,3:10043000,5:10043000,a', `two sectors, each read, erased and programmed (${flashOps()})`);
    await comesBack('two sectors');
    await verify(0x42000, 0x44000, 'two sectors');

    // 3. An edit not aligned to a word, with another modified byte in RAM that is discarded
    await modifyAt(0x10044001, '010203');
    await modifyAt(0x2007f100, '99');
    await flashNow(true);
    check(await inFrame(ui, msg) === 'Wrote 3 bytes at 0x10044001.', `result (${await inFrame(ui, msg)})`);
    await comesBack('unaligned');
    await verify(0x44000, 0x45000, 'unaligned edit');
    const ram = (await readFlash(0x2007f100, 4)).toString('hex');
    check(ram === '00000000', `the RAM edit was discarded and never written (${ram})`);

    // 4. Edits in two separate sectors, one in a used sector
    await modifyAt(0x10045010, 'f1');
    await modifyAt(0x1002e100, 'f2');
    await flashNow(false);
    check(flashOps().join() === '6:0,84:1002e000,3:1002e000,5:1002e000,6:0,84:10045000,3:10045000,5:10045000,a', `two separate sectors (${flashOps()})`);
    await comesBack('two separate sectors');
    await verify(0x2e000, 0x2f000, 'used sector');
    await verify(0x45000, 0x46000, 'unused sector');

    // 5. Cancel
    const original = expected[0x48000];
    await modifyAt(0x10048000, 'aa');
    frames.length = 0;
    await inFrame(ui, click('Write flash'));
    await inFrame(ui, `([...document.querySelectorAll('.prompt')[0].querySelectorAll('button')].find(b => b.textContent === 'Cancel').click(), true)`);
    await sleep(1500);
    check(frames.filter(f => f.service === 1 || f.service === 3).length === 0, 'Cancel sends no reset and no flash command');
    await inFrame(ui, click('Discard'));
    expected[0x48000] = original;
    check(await running(), 'One ROM still runs after Cancel');

    await inFrame(ui, `(document.querySelector('details').open = true, true)`);
    // The only entry allowed is the editor's first read, of the unmapped rows above RAM at 0x20000000.
    const entries = await inFrame(ui, `[...document.querySelectorAll('.log span')].map(l => l.textContent.trim())`);
    check(entries.every(e => e.startsWith('Read of 0x1fffff') && e.endsWith('Target memory at that address not readable.')),
        `no Write failed and no failed read in flash (${entries.length} entries: ${[...new Set(entries)]})`);
    await shot(ui, 'rig-flash-done');
    // Everything the test changed and nothing else
    const all = await readFlash(FLASH, 0x200000);
    check(all.equals(expected), 'the whole flash equals the backup plus the edits');
    fs.writeFileSync(path.join(os.homedir(), 'temp/m14-1/fire24f-after-edits.bin'), all);
} catch (e) {
    failures++;
    console.log(`FAIL ${e.stack ?? e}`);
    if (ui) {
        console.log('MSG', await inFrame(ui, msg).catch(x => x.message));
        console.log('FRAMES', JSON.stringify(frames.slice(-8)));
        await shot(ui, 'rig-flash-failed').catch(() => {});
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
