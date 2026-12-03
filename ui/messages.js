// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The texts the memory editor displays. Texts the Airfrog UI also displays
// are the client library's, in deps.js.

/** A count of bytes, with "byte" in the singular for one. */
const count = (n) => (n === 1 ? '1 byte' : `${n} bytes`);

export const EDITOR = {
    TITLE: 'Memory edit',
};

export const CONTROLS = {
    GO_TO: 'Go to',
    GO: 'Go',
    ROW_BYTES: 'Bytes per row',
    WIDTH: 'Access width',
    AUTOMATIC: 'Automatic',
    REFRESH: 'Refresh',
    LIVE: 'Live refresh',
    INTERVAL: 'Interval',
    WRITE: 'Write',
    WRITE_FLASH: 'Write flash',
    FLASH: 'Flash',
    PSRAM: 'PSRAM',
    DISCARD: 'Discard',
    SAVE: 'Save',
    CANCEL: 'Cancel',
    INTERVALS: [
        { ms: 250, text: '250 ms' },
        { ms: 500, text: '500 ms' },
        { ms: 1000, text: '1 s' },
        { ms: 2000, text: '2 s' },
        { ms: 5000, text: '5 s' },
    ],
};

export const BOOKMARKS = {
    TITLE: 'Bookmarks',
    NAME: 'Name',
    ADD: 'Add',
    REMOVE: 'Remove',
    CHOOSE: 'Bookmark',
    NONE: 'None',
    NAME_REQUIRED: 'A bookmark requires a name.',
};

export const LOG = {
    TITLE: 'Log',
    READ: (address, reason) => `Read of ${address}: ${reason}`,
    READ_RANGE: (from, to, reason) => `Read of ${from} to ${to}: ${reason}`,
    WRITE: (address, reason) => `Write of ${address}: ${reason}`,
};

export const STATUS = {
    CURSOR: (address) => address,
    /** Left of the Write buttons while bytes are modified. */
    MODIFIED: (bytes) => `${count(bytes)} modified`,
};

export const MESSAGES = {
    BAD_ADDRESS: 'Address must be up to 8 hex digits.',
    WRITING: 'Writing…',
    WROTE: (bytes, address) => `Wrote ${count(bytes)} at ${address}.`,
    WRITE_FAILED: (address, reason) => `Write failed at ${address}. ${reason}`,
    NOT_READ: (address) => `Memory at ${address} not read.`,
    WIDTH_NOT_READ: (width, from, to) => `Access width ${width} requires ${from} to ${to} to be read first.`,
    SAVED: (bytes, name) => `Saved ${count(bytes)} as ${name}.`,
    /** A read that failed for a reason other than a fault. */
    READ_FAILED: (reason) => `Read failed. ${reason}`,
    CS1_QUESTION: 'Flash or PSRAM at 0x11000000 (CS1)?',
    FLASH_NOT_WRITABLE: 'Flash isn\'t writable on this target.',
    FLASH_PROMPT: 'Writing flash resets the target into its bootloader, then resets it again to run the firmware.',
    FLASH_OTHER_EDITS: 'Modified bytes outside flash will be discarded.',
    ENTERING_BOOTLOADER: 'Entering bootloader…',
    NO_BOOTLOADER: 'Target didn\'t enter bootloader.',
    WRITING_FLASH: (sector, sectors) => `Writing flash, sector ${sector} of ${sectors}…`,
    RESETTING_TARGET: 'Resetting target…',
    PICOFLASH_MISSING: (url) => `picoflash library missing (${url}). Reload the page.`,
    PICOFLASH_TIMED_OUT: (url) => `picoflash library missing (${url}, timed out). Reload the page.`,
    INCOMPLETE: (size, address) => `The ${size} KB of flash at ${address} is blank or partly written. Select Write flash again.`,
};
