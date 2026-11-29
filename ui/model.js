// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The target's memory as the editor holds it: the bytes read, the faults,
// the modified bytes and the requests that write them.

export const TOP = 2 ** 32;
/** The unit the cache holds bytes in. A multiple of every row width. */
export const BLOCK = 32;

export const UNKNOWN = 0;
export const KNOWN = 1;
export const FAULT = 2;

export const FLASH_START = 0x10000000;
export const FLASH_END = 0x11000000;
export const CS1_END = 0x12000000;

/** Whether address is flash on mcu, an MCU name from the client library. */
export function isFlash(mcu, address) {
    return (mcu === 'RP2040' || mcu === 'RP2350') && address >= FLASH_START && address < FLASH_END;
}

/** Whether address is on an RP2350's second chip select, which holds flash or PSRAM. */
export function isCs1(mcu, address) {
    return mcu === 'RP2350' && address >= FLASH_END && address < CS1_END;
}

/** The widest access, 4, 2 or 1 bytes, that fits address and length. */
export function widestWidth(address, length) {
    return [4, 2, 1].find(w => address % w === 0 && length % w === 0) ?? 1;
}

/**
 * A fixed width the data doesn't fit. `address` is the first byte that
 * isn't known.
 */
export class WidthError extends Error {
    constructor(address) {
        super('width');
        this.address = address;
    }
}

/**
 * The requests that write modified bytes: runs of consecutive addresses, each
 * split into accesses of the widest width that fits, in requests of at most
 * maxTransfer bytes. With a fixed width each run is widened to whole accesses
 * with bytes from known().
 * @param {Map<number, number>} modified - address to byte
 * @param {number|null} width - 1, 2 or 4, or null for the widest that fits
 * @param {number} maxTransfer
 * @param {function(number): (number|null)} known - a byte read, or null
 * @returns {Array<{address: number, width: number, data: Uint8Array}>}
 * @throws {WidthError}
 */
export function planWrites(modified, width, maxTransfer, known) {
    const addresses = [...modified.keys()].sort((a, b) => a - b);
    const runs = [];
    for (const a of addresses) {
        const run = runs.at(-1);
        if (run && run.end === a) {
            run.end += 1;
        } else {
            runs.push({ start: a, end: a + 1 });
        }
    }
    const byteAt = (a) => {
        if (modified.has(a)) {
            return modified.get(a);
        }
        const v = known(a);
        if (v === null) {
            throw new WidthError(a);
        }
        return v;
    };
    // With a fixed width a run grows to whole accesses. Runs that then touch are one run, so no access repeats.
    const widened = [];
    for (const { start, end } of runs) {
        const from = width ? start - (start % width) : start;
        const to = width ? end + ((width - (end % width)) % width) : end;
        const last = widened.at(-1);
        if (last && from <= last.end) {
            last.end = Math.max(last.end, to);
        } else {
            widened.push({ start: from, end: to });
        }
    }
    const out = [];
    for (const { start, end } of widened) {
        const bytes = Uint8Array.from({ length: end - start }, (_, i) => byteAt(start + i));
        let at = 0;
        while (at < bytes.length) {
            const a = start + at;
            const left = bytes.length - at;
            const w = width ?? (a % 4 === 0 && left >= 4 ? 4 : a % 2 === 0 && left >= 2 ? 2 : 1);
            const limit = Math.floor(maxTransfer / w) * w;
            let n = w;
            // Extend while the next access has the same width.
            while (at + n < bytes.length && n + w <= limit) {
                const b = a + n;
                const next = width ?? (b % 4 === 0 && bytes.length - at - n >= 4 ? 4
                    : b % 2 === 0 && bytes.length - at - n >= 2 ? 2 : 1);
                if (next !== w) {
                    break;
                }
                n += w;
            }
            out.push({ address: a, width: w, data: bytes.slice(at, at + n) });
            at += n;
        }
    }
    return out;
}

/** The target's memory. */
export class Memory {
    /**
     * @param {{read: function(number, number, number): Promise<Uint8Array>,
     *          write: function(number, Uint8Array, number): Promise<void>}} access
     * @param {number} maxTransfer
     */
    constructor(access, maxTransfer) {
        this.access = access;
        this.maxTransfer = maxTransfer;
        this.blocks = new Map();
        /** Modified bytes, address to byte */
        this.modified = new Map();
        /** Called with the address, error and length of each unit that faults */
        this.onFault = () => {};
    }

    #block(address, create = false) {
        const base = address - (address % BLOCK);
        let b = this.blocks.get(base);
        if (!b && create) {
            b = { data: new Uint8Array(BLOCK), state: new Uint8Array(BLOCK), changed: new Uint8Array(BLOCK) };
            this.blocks.set(base, b);
        }
        return b;
    }

    /** The byte at address: its value, state and whether the last read changed it. */
    byte(address) {
        const b = this.#block(address);
        const i = address % BLOCK;
        return b ? { value: b.data[i], state: b.state[i], changed: Boolean(b.changed[i]) }
            : { value: 0, state: UNKNOWN, changed: false };
    }

    /** A byte read, or null. */
    known(address) {
        const v = this.byte(address);
        return v.state === KNOWN ? v.value : null;
    }

    /** Forgets the faults in start to end, or every fault. */
    clearFaults(start = 0, end = TOP) {
        for (const [base, b] of this.blocks) {
            if (base + BLOCK <= start || base >= end) {
                continue;
            }
            for (let i = 0; i < BLOCK; i++) {
                if (b.state[i] === FAULT && base + i >= start && base + i < end) {
                    b.state[i] = UNKNOWN;
                }
            }
        }
    }

    #store(address, data) {
        for (let i = 0; i < data.length; i++) {
            const b = this.#block(address + i, true);
            const j = (address + i) % BLOCK;
            b.changed[j] = b.state[j] === KNOWN && b.data[j] !== data[i] ? 1 : 0;
            b.data[j] = data[i];
            b.state[j] = KNOWN;
        }
    }

    #markFault(address, length) {
        for (let i = 0; i < length; i++) {
            const b = this.#block(address + i, true);
            const j = (address + i) % BLOCK;
            b.state[j] = FAULT;
            b.changed[j] = 0;
        }
    }

    async #try(address, length, width) {
        try {
            this.#store(address, await this.access.read(address, length, width));
        } catch (e) {
            if (e.code !== 'MEMORY_FAULT') {
                throw e;
            }
            if (length <= width) {
                this.#markFault(address, length);
                this.onFault(address, e, length);
                return;
            }
            const half = Math.floor(length / width / 2) * width;
            await this.#try(address, half, width);
            await this.#try(address + half, length - half, width);
        }
    }

    /**
     * Reads start to end, rounded out to whole accesses. A byte that faulted before
     * isn't read again. A range that faults is split in halves down to the
     * width, so only the bytes that fault are marked.
     * @param {number} start
     * @param {number} end - exclusive
     * @param {number|null} width - 1, 2 or 4, or null for 4
     */
    async read(start, end, width = null) {
        const w = width ?? 4;
        const from = Math.max(0, start - (start % w));
        const to = Math.min(TOP, Math.ceil(end / w) * w);
        let a = from;
        while (a < to) {
            if (this.byte(a).state === FAULT) {
                a += w;
                continue;
            }
            let b = a;
            while (b < to && this.byte(b).state !== FAULT && b - a < Math.floor(this.maxTransfer / w) * w) {
                b += w;
            }
            await this.#try(a, b - a, w);
            a = b;
        }
    }

    /** modifies the byte at address. */
    modify(address, value) {
        this.modified.set(address, value);
    }

    discard() {
        this.modified.clear();
    }

    /** The modified bytes at addresses where flash(address) is `inFlash`. */
    modifiedWhere(flash, inFlash) {
        return new Map([...this.modified].filter(([a]) => flash(a) === inFlash));
    }

    /**
     * Writes the modified bytes where flash(address) is false, in the order of
     * planWrites(). Each request's bytes are no longer modified once it has
     * succeeded.
     * @param {function(number): boolean} flash
     * @param {number|null} width
     * @param {function(number, number)} [progress] - bytes written, bytes to write
     * @returns {Promise<void>} rejects with the first failure, with `address`
     *          set to its request's address
     */
    async writeModified(flash, width, progress = () => {}) {
        const edits = this.modifiedWhere(flash, false);
        const plan = planWrites(edits, width, this.maxTransfer, a => this.known(a));
        const total = plan.reduce((n, p) => n + p.data.length, 0);
        let done = 0;
        for (const p of plan) {
            try {
                await this.access.write(p.address, p.data, p.width);
            } catch (e) {
                e.address = p.address;
                throw e;
            }
            for (let i = 0; i < p.data.length; i++) {
                this.modified.delete(p.address + i);
            }
            done += p.data.length;
            progress(done, total);
        }
    }

    /**
     * The bytes of start to end as read.
     * @returns {Uint8Array|number} the bytes, or the address of the first byte not read
     */
    bytes(start, end) {
        const out = new Uint8Array(end - start);
        for (let a = start; a < end; a++) {
            const v = this.known(a);
            if (v === null) {
                return a;
            }
            out[a - start] = v;
        }
        return out;
    }
}
