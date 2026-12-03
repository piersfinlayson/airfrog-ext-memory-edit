// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Tests ui/messages.js. Usage: node --test tests/messages.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { BOOKMARKS, EDITOR, LOG, MESSAGES, STATUS } from '../ui/messages.js';

test('a count of one is "1 byte"', () => {
    assert.equal(MESSAGES.WROTE(1, '0x20000000'), 'Wrote 1 byte at 0x20000000.');
    assert.equal(MESSAGES.WROTE(4, '0x20000000'), 'Wrote 4 bytes at 0x20000000.');
    assert.equal(MESSAGES.SAVED(1, 'a.bin'), 'Saved 1 byte as a.bin.');
    assert.equal(MESSAGES.SAVED(16, 'a.bin'), 'Saved 16 bytes as a.bin.');
    assert.equal(STATUS.MODIFIED(1), '1 byte modified');
    assert.equal(STATUS.MODIFIED(3), '3 bytes modified');
});

test('the texts of the review', () => {
    assert.equal(BOOKMARKS.NAME_REQUIRED, 'A bookmark requires a name.');
    assert.equal(MESSAGES.BAD_ADDRESS, 'Address must be up to 8 hex digits.');
    assert.equal(MESSAGES.WIDTH_NOT_READ(4, '0x20001040', '0x20001043'), 'Access width 4 requires 0x20001040 to 0x20001043 to be read first.');
    assert.equal(MESSAGES.NO_BOOTLOADER, 'Target didn\'t enter bootloader.');
    assert.equal(MESSAGES.PICOFLASH_MISSING('https://picoflash.org/releases/v0.2.0/pkg/'), 'picoflash library missing (https://picoflash.org/releases/v0.2.0/pkg/). Reload the page.');
    assert.equal(MESSAGES.PICOFLASH_TIMED_OUT('https://picoflash.org/releases/v0.2.0/pkg/'), 'picoflash library missing (https://picoflash.org/releases/v0.2.0/pkg/, timed out). Reload the page.');
    assert.equal(MESSAGES.INCOMPLETE(4, '0x10041000'), 'The 4 KB of flash at 0x10041000 is blank or partly written. Select Write flash again.');
    assert.equal(LOG.TITLE, 'Log');
});

test('the removed texts are gone', () => {
    assert.equal(EDITOR.WRITE_NOTE, undefined);
    for (const name of ['NOTHING_TO_WRITE', 'NOTHING_TO_WRITE_FLASH', 'DISCARDED', 'WROTE_FLASH']) {
        assert.equal(MESSAGES[name], undefined, name);
    }
    for (const name of ['SELECTED', 'STAGED', 'STAGED_FLASH']) {
        assert.equal(STATUS[name], undefined, name);
    }
    assert.equal(LOG.EMPTY, undefined);
});

test('the agreed texts are unchanged', () => {
    assert.equal(MESSAGES.FLASH_PROMPT, 'Writing flash resets the target into its bootloader, then resets it again to run the firmware.');
    assert.equal(MESSAGES.FLASH_NOT_WRITABLE, 'Flash isn\'t writable on this target.');
    assert.equal(MESSAGES.CS1_QUESTION, 'Flash or PSRAM at 0x11000000 (CS1)?');
});

test('the confirmation\'s last sentence', () => {
    assert.equal(MESSAGES.FLASH_OTHER_EDITS, 'Modified bytes outside flash will be discarded.');
});
