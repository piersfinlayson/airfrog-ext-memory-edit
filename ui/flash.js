// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Write flash: modified bytes in an RP2040's or RP2350's flash, written sector
// by sector through the target's bootloader.

import { hex8 } from './address.js';
import { MESSAGES } from './messages.js';

/** How long the target has to appear in its bootloader after a reset. */
export const BOOTLOADER_WAIT_MS = 15000;
/** The delay before the target resets itself to run its firmware. */
export const REBOOT_DELAY_MS = 10;
/** The most data in one program request. */
export const STEP = 4096;

/**
 * The start of each sector the edits are in, in order.
 * @param {Iterable<number>} addresses
 * @param {number} sector - the sector size
 */
export function sectorsOf(addresses, sector) {
    return [...new Set([...addresses].map(a => a - (a % sector)))].sort((a, b) => a - b);
}

/** Applies the edits in the sector at `start` to its bytes. */
export function patch(data, start, edits) {
    const out = Uint8Array.from(data);
    for (const [a, v] of edits) {
        if (a >= start && a < start + out.length) {
            out[a - start] = v;
        }
    }
    return out;
}

/**
 * Writes the edits to flash: resets the target into its bootloader, reads,
 * erases and programs each sector that has an edit, then resets the target.
 * @param {object} ctx
 * @param {import('./deps.js').Airfrog} ctx.airfrog
 * @param {Map<number, number>} ctx.edits - address to byte, all in flash
 * @param {{Picoboot: object, AirfrogTarget: object}} ctx.picoflash - picoflash's package
 * @param {object} ctx.client - the client library, for picoflash's transport
 * @param {function(string, string=)} ctx.say - displays progress
 * @throws {Error} whose message is for the user
 */
export async function writeFlash({ airfrog, edits, picoflash, client, say }) {
    const there = (t) => t.identified() && [client.Service.PICOBOOT_RP2350_SWD, client.Service.PICOBOOT_RP2040_SWD]
        .some(s => t.offers(s));
    say(MESSAGES.ENTERING_BOOTLOADER);
    // The claim is held until every sector is written, so no other client takes the target meanwhile.
    await airfrog.claim(BOOTLOADER_WAIT_MS);
    let inBootloader = false;
    let erased = false;
    let erasedAt = 0;
    let sector = 0;
    let picoboot = null;
    try {
        await airfrog.resetBoot();
        inBootloader = true;
        if (!await airfrog.waitForTarget(BOOTLOADER_WAIT_MS, there)) {
            throw new Error(MESSAGES.NO_BOOTLOADER);
        }
        picoboot = picoflash.Picoboot.fromTransport(new picoflash.AirfrogTarget(airfrog, client));
        await picoboot.connect();
        const connection = picoboot.getConnection();
        sector = picoboot.getTarget().flashSectorSize();
        const sectors = sectorsOf(edits.keys(), sector);
        for (const [i, start] of sectors.entries()) {
            say(MESSAGES.WRITING_FLASH(i + 1, sectors.length));
            const data = patch(await picoboot.flashRead(start, sector), start, edits);
            erased = true;
            erasedAt = start;
            await connection.flashErase(start, sector);
            for (let at = 0; at < data.length; at += STEP) {
                await connection.flashWrite(start + at, data.subarray(at, at + STEP));
            }
            erased = false;
        }
        say(MESSAGES.RESETTING_TARGET);
        await connection.reboot(REBOOT_DELAY_MS);
        inBootloader = false;
    } catch (e) {
        throw new Error(erased ? `${e.message} ${MESSAGES.INCOMPLETE(sector / 1024, `0x${hex8(erasedAt)}`)}` : e.message, { cause: e });
    } finally {
        await picoboot?.disconnect().catch(() => {});
        if (inBootloader) {
            // A failure leaves the target in its bootloader, so reset it to run its firmware again.
            await airfrog.targetCmd(client.Service.RESET, client.Operation.RESET_RESET, new Uint8Array(0),
                BOOTLOADER_WAIT_MS).catch(() => {});
        }
        airfrog.release();
    }
    const first = Math.min(...edits.keys());
    say(MESSAGES.WROTE(edits.size, `0x${hex8(first)}`), 'ok');
}
