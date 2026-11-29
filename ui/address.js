// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Addresses as the editor displays and reads them.

import { TOP } from './model.js';

/** An address as 8 hex digits. */
export function hex8(address) {
    return address.toString(16).padStart(8, '0');
}

/** A byte as 2 hex digits. */
export function hex2(value) {
    return value.toString(16).padStart(2, '0');
}

/**
 * An address typed as hex digits, with or without 0x.
 * @returns {number|null} the address, or null when text isn't one
 */
export function parseAddress(text) {
    const m = /^(?:0x)?([0-9a-f]{1,8})$/i.exec(text.trim());
    const address = m ? parseInt(m[1], 16) : NaN;
    return address < TOP ? address : null;
}
