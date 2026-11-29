// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The target's memory through an Airfrog connection.

import { Operation, SWD_SECURE_ACCESS, SWD_SECURE_STATE, Service, encodeSwdRead, encodeSwdWrite } from './deps.js';

/** The longest a request may take. */
const TIMEOUT_MS = 10000;

/** Whether accesses must be Non-secure: TARGET's swd has Secure state without Secure access. */
export function nonSecure(target) {
    return Boolean(target.swd & SWD_SECURE_STATE) && !(target.swd & SWD_SECURE_ACCESS);
}

/** Reads and writes target memory over `airfrog`, which holds the claim for a write. */
export class Access {
    constructor(airfrog) {
        this.airfrog = airfrog;
        this.claimed = false;
    }

    #flags() {
        return nonSecure(this.airfrog.getTarget()) ? 1 : 0;
    }

    /** @returns {Promise<Uint8Array>} length bytes from address, in accesses of width bytes */
    read(address, length, width) {
        return this.airfrog.targetCmd(Service.SWD_MEMORY, Operation.SWD_MEMORY_READ,
            encodeSwdRead({ address, length, width, flags: this.#flags() }), TIMEOUT_MS);
    }

    /** Claims the target at the first write, then writes data at address. */
    async write(address, data, width) {
        if (!this.claimed) {
            await this.airfrog.claim(TIMEOUT_MS);
            this.claimed = true;
        }
        await this.airfrog.targetCmd(Service.SWD_MEMORY, Operation.SWD_MEMORY_WRITE,
            encodeSwdWrite({ address, width, flags: this.#flags(), data }), TIMEOUT_MS);
    }
}
