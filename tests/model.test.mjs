// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests ui/model.js against a fake target. Usage: node --test tests/model.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
    FAULT, KNOWN, Memory, WidthError, isCs1, isFlash, planWrites, widestWidth,
} from '../ui/model.js';

/** A target whose bytes read as the low byte of their address. Each of `faults` is the start of 4 bytes that fault. */
function target({ faults = [], maxTransfer = 4096 } = {}) {
    const t = {
        memory: new Map(), reads: [], writes: [],
        faulty: (a, n) => faults.some(f => a < f + 4 && a + n > f),
        async read(address, length, width) {
            t.reads.push([address, length, width]);
            if (t.faulty(address, length)) {
                throw Object.assign(new Error('fault'), { code: 'MEMORY_FAULT' });
            }
            return Uint8Array.from({ length }, (_, i) => t.memory.get(address + i) ?? ((address + i) & 0xff));
        },
        async write(address, data, width) {
            t.writes.push([address, [...data], width]);
            if (t.faulty(address, data.length)) {
                throw Object.assign(new Error('fault'), { code: 'MEMORY_FAULT' });
            }
            data.forEach((b, i) => t.memory.set(address + i, b));
        },
    };
    return { t, mem: new Memory(t, maxTransfer) };
}

test('widestWidth is the widest that fits', () => {
    assert.equal(widestWidth(0x20000000, 4), 4);
    assert.equal(widestWidth(0x20000002, 4), 2);
    assert.equal(widestWidth(0x20000001, 4), 1);
    assert.equal(widestWidth(0x20000000, 6), 2);
});

test('flash is the RP2040 or RP2350 range', () => {
    assert.ok(isFlash('RP2040', 0x10000000) && isFlash('RP2040', 0x10FFFFFF));
    assert.ok(!isFlash('RP2040', 0x11000000));
    assert.ok(isFlash('RP2350', 0x10FFFFFF) && !isFlash('RP2350', 0x11000000) && !isFlash('RP2350', 0x11FFFFFF));
    assert.ok(!isFlash('RP2350', 0x0FFFFFFF) && !isFlash('RP2350', 0x20000000));
    assert.ok(!isFlash(null, 0x10000000) && !isFlash('STM32F103', 0x10000000));
});

test('the RP2350\'s second chip select is its own range', () => {
    assert.ok(isCs1('RP2350', 0x11000000) && isCs1('RP2350', 0x11FFFFFF));
    assert.ok(!isCs1('RP2350', 0x10FFFFFF) && !isCs1('RP2350', 0x12000000));
    assert.ok(!isCs1('RP2040', 0x11000000) && !isCs1(null, 0x11000000));
});

test('a read splits at max_transfer and rounds out to whole accesses', async () => {
    const { t, mem } = target({ maxTransfer: 64 });
    await mem.read(0x20000011, 0x20000091);
    assert.deepEqual(t.reads, [[0x20000010, 64, 4], [0x20000050, 64, 4], [0x20000090, 4, 4]]);
    assert.deepEqual(mem.byte(0x20000011), { value: 0x11, state: KNOWN, changed: false });
});

test('a changed byte is marked until the next read', async () => {
    const { t, mem } = target();
    await mem.read(0x20000000, 0x20000020);
    t.memory.set(0x20000003, 0x99);
    await mem.read(0x20000000, 0x20000020);
    assert.equal(mem.byte(0x20000003).changed, true);
    assert.equal(mem.byte(0x20000004).changed, false);
    await mem.read(0x20000000, 0x20000020);
    assert.equal(mem.byte(0x20000003).changed, false);
});

test('a fault splits the range so only the faulting unit is unreadable', async () => {
    const { t, mem } = target({ faults: [0x20000008] });
    const faults = [];
    mem.onFault = (a, e, n) => faults.push([a, n]);
    await mem.read(0x20000000, 0x20000020);
    assert.equal(mem.byte(0x20000007).state, KNOWN);
    for (let a = 0x20000008; a < 0x2000000c; a++) {
        assert.equal(mem.byte(a).state, FAULT);
    }
    assert.equal(mem.byte(0x2000000c).state, KNOWN);
    assert.equal(mem.byte(0x2000001f).state, KNOWN);
    assert.deepEqual(faults, [[0x20000008, 4]]);

    // A stored fault isn't read again.
    t.reads.length = 0;
    await mem.read(0x20000000, 0x20000020);
    assert.ok(t.reads.every(([a, n]) => a + n <= 0x20000008 || a >= 0x2000000c), JSON.stringify(t.reads));
    assert.equal(faults.length, 1);

    // Until the faults are cleared.
    mem.clearFaults();
    t.reads.length = 0;
    await mem.read(0x20000000, 0x20000020);
    assert.equal(faults.length, 2);
});

test('another error from a read is thrown', async () => {
    const { t, mem } = target();
    t.read = async () => { throw Object.assign(new Error('no'), { code: 'TRANSFER_FAILED' }); };
    await assert.rejects(mem.read(0, 32), { code: 'TRANSFER_FAILED' });
});

test('writes use the widest width that fits, in runs', () => {
    const modified = new Map([[0x20000001, 1], [0x20000002, 2], [0x20000003, 3], [0x20000004, 4], [0x20000005, 5],
        [0x20000006, 6], [0x20000007, 7], [0x20000008, 8], [0x30000000, 9]]);
    const plan = planWrites(modified, null, 4096, () => null);
    assert.deepEqual(plan.map(p => [p.address, p.width, [...p.data]]), [
        [0x20000001, 1, [1]],
        [0x20000002, 2, [2, 3]],
        [0x20000004, 4, [4, 5, 6, 7]],
        [0x20000008, 1, [8]],
        [0x30000000, 1, [9]],
    ]);
});

test('a run is split at max_transfer in whole accesses', () => {
    const modified = new Map(Array.from({ length: 20 }, (_, i) => [0x20000000 + i, i]));
    const plan = planWrites(modified, null, 8, () => null);
    assert.deepEqual(plan.map(p => [p.address, p.width, p.data.length]),
        [[0x20000000, 4, 8], [0x20000008, 4, 8], [0x20000010, 4, 4]]);
});

test('a fixed width widens a run with the bytes read', () => {
    const modified = new Map([[0x20000001, 0xaa]]);
    const plan = planWrites(modified, 4, 4096, a => a & 0xff);
    assert.deepEqual(plan.map(p => [p.address, p.width, [...p.data]]), [[0x20000000, 4, [0, 0xaa, 2, 3]]]);
    assert.throws(() => planWrites(modified, 4, 4096, () => null), WidthError);
});

test('a fixed width merges runs that share an access', () => {
    const modified = new Map([[0x20000000, 0x11], [0x20000003, 0x44]]);
    const plan = planWrites(modified, 4, 4096, a => a & 0xff);
    assert.deepEqual(plan.map(p => [p.address, p.width, [...p.data]]), [[0x20000000, 4, [0x11, 1, 2, 0x44]]]);
    const apart = planWrites(new Map([[0x20000000, 1], [0x20000008, 2]]), 4, 4096, () => 0);
    assert.deepEqual(apart.map(p => p.address), [0x20000000, 0x20000008]);
});

test('writeModified writes outside flash and leaves flash modified', async () => {
    const { t, mem } = target();
    mem.modify(0x20000000, 1);
    mem.modify(0x20000001, 2);
    mem.modify(0x10000000, 3);
    const seen = [];
    await mem.writeModified(a => a >= 0x10000000 && a < 0x11000000, null, (d, n) => seen.push([d, n]));
    assert.deepEqual(t.writes, [[0x20000000, [1, 2], 2]]);
    assert.deepEqual([...mem.modified], [[0x10000000, 3]]);
    assert.deepEqual(seen, [[2, 2]]);
});

test('a failed write keeps its bytes modified and reports its address', async () => {
    const { t, mem } = target({ faults: [0x20000010] });
    mem.modify(0x20000000, 1);
    mem.modify(0x20000010, 2);
    await assert.rejects(mem.writeModified(() => false, null), e => e.code === 'MEMORY_FAULT' && e.address === 0x20000010);
    assert.deepEqual([...mem.modified], [[0x20000010, 2]]);
    assert.equal(t.memory.get(0x20000000), 1);
});

test('bytes returns the bytes read, or the first byte not read', async () => {
    const { mem } = target({ faults: [0x20000008] });
    await mem.read(0x20000000, 0x20000020);
    assert.deepEqual([...mem.bytes(0x20000000, 0x20000004)], [0, 1, 2, 3]);
    assert.equal(mem.bytes(0x20000004, 0x2000000a), 0x20000008);
    assert.equal(mem.bytes(0x30000000, 0x30000004), 0x30000000);
});
