// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests ui/flash.js against fakes of Airfrog and picoflash's package.
// Usage: node --test tests/flash.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { patch, sectorsOf, writeFlash } from '../ui/flash.js';
import { MESSAGES } from '../ui/messages.js';

const client = { Service: { RESET: 1, PICOBOOT_RP2350_SWD: 3, PICOBOOT_RP2040_SWD: 7 }, Operation: { RESET_RESET: 1 } };
const SECTOR = 4096;

function fakes({ bootloader = true, failAt = null, busy = false } = {}) {
    const log = [];
    const flash = new Map();
    const read = (a, n) => Uint8Array.from({ length: n }, (_, i) => flash.get(a + i) ?? 0xff);
    const connection = {
        async flashErase(a, n) { log.push(['erase', a, n]); for (let i = 0; i < n; i++) flash.delete(a + i); },
        async flashWrite(a, d) {
            log.push(['write', a, d.length]);
            if (failAt === a) throw new Error('write failed');
            d.forEach((b, i) => flash.set(a + i, b));
        },
        async reboot(ms) { log.push(['reboot', ms]); },
    };
    const picoboot = {
        async connect() { log.push(['connect']); },
        async disconnect() { log.push(['disconnect']); },
        getConnection: () => connection,
        getTarget: () => ({ flashSectorSize: () => SECTOR }),
        async flashRead(a, n) { log.push(['read', a, n]); return read(a, n); },
    };
    const airfrog = {
        async resetBoot() { log.push(['resetBoot']); },
        async waitForTarget(ms, cond) {
            return bootloader && cond({ identified: () => true, offers: s => s === 3 }) ? {} : null;
        },
        async claim() {
            log.push(['claim']);
            if (busy) throw Object.assign(new Error('Target in use by extension "watchdog". Try again later.'), { code: 'BUSY' });
        },
        async targetCmd(service, operation) { log.push(['reset-back', service, operation]); return new Uint8Array(0); },
        release() { log.push(['release']); },
        isClosed: () => false,
    };
    const picoflash = { Picoboot: { fromTransport: () => picoboot }, AirfrogTarget: class {} };
    const said = [];
    return { log, flash, said, ctx: { airfrog, picoflash, client, say: (t, tone) => said.push([t, tone]) } };
}

test('sectorsOf lists each sector once, in order', () => {
    assert.deepEqual(sectorsOf([0x10001001, 0x10000fff, 0x10001ffe], SECTOR), [0x10000000, 0x10001000]);
});

test('patch applies the edits inside the sector', () => {
    const out = patch(new Uint8Array(4), 0x100, new Map([[0x101, 7], [0x200, 9]]));
    assert.deepEqual([...out], [0, 7, 0, 0]);
});

test('Write flash claims, resets into the bootloader, reads, erases and programs each sector, then resets', async () => {
    const { log, flash, said, ctx } = fakes();
    for (let i = 0; i < SECTOR; i++) flash.set(0x10000000 + i, i & 0xff);
    const edits = new Map([[0x10000010, 0xaa], [0x10001005, 0xbb]]);
    await writeFlash({ ...ctx, edits });
    assert.deepEqual(log.map(l => l[0]), ['claim', 'resetBoot', 'connect',
        'read', 'erase', 'write', 'read', 'erase', 'write', 'reboot', 'disconnect', 'release']);
    assert.deepEqual(log.filter(l => l[0] === 'erase'), [['erase', 0x10000000, SECTOR], ['erase', 0x10001000, SECTOR]]);
    assert.deepEqual(log.filter(l => l[0] === 'read'), [['read', 0x10000000, SECTOR], ['read', 0x10001000, SECTOR]]);
    assert.ok(!log.some(l => l[0] === 'reset-back'));
    assert.equal(flash.get(0x10000010), 0xaa);
    assert.equal(flash.get(0x1000000f), 0x0f);
    assert.equal(flash.get(0x10001005), 0xbb);
    assert.equal(flash.get(0x10001006), 0xff);
    assert.equal(said.at(-1)[1], 'ok');
    assert.equal(said.at(-1)[0], MESSAGES.WROTE(2, '0x10000010'));
});

test('a claim another client or extension holds fails with the library\'s text before the target is reset', async () => {
    const { log, ctx } = fakes({ busy: true });
    await assert.rejects(writeFlash({ ...ctx, edits: new Map([[0x10000000, 1]]) }),
        { message: 'Target in use by extension "watchdog". Try again later.' });
    assert.deepEqual(log.map(l => l[0]), ['claim']);
});

test('a bootloader that doesn\'t appear fails before anything is written and resets the target back', async () => {
    const { log, ctx } = fakes({ bootloader: false });
    await assert.rejects(writeFlash({ ...ctx, edits: new Map([[0x10000000, 1]]) }), { message: MESSAGES.NO_BOOTLOADER });
    assert.ok(!log.some(l => l[0] === 'erase'));
    assert.deepEqual(log.slice(-2).map(l => l[0]), ['reset-back', 'release']);
});

test('a failure after the erase says the sector is incomplete, resets the target back and releases the claim', async () => {
    const { log, ctx } = fakes({ failAt: 0x10000000 });
    await assert.rejects(writeFlash({ ...ctx, edits: new Map([[0x10000000, 1]]) }),
        { message: `write failed ${MESSAGES.INCOMPLETE(4, '0x10000000')}` });
    assert.deepEqual(log.slice(-3).map(l => l[0]), ['disconnect', 'reset-back', 'release']);
    assert.deepEqual(log.find(l => l[0] === 'reset-back'), ['reset-back', 1, 1]);
    assert.ok(!log.some(l => l[0] === 'reboot'));
});
