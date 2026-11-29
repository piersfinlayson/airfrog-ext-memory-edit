// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The hex editor's card, bookmarks and log.

import {
    MEMORY, Operation, PICOFLASH_PACKAGE, Service, TARGET_CARD, client, dom, loadPicoflash, mcuName,
} from './deps.js';
import { Access } from './access.js';
import { TimedOutError } from './download.js';
import { hex2, hex8, parseAddress } from './address.js';
import { loadBookmarks, saveBookmarks } from './bookmarks.js';
import { BOOKMARKS, CONTROLS, EDITOR, LOG, MESSAGES, STATUS } from './messages.js';
import { KNOWN, FAULT, Memory, TOP, WidthError, isCs1, isFlash } from './model.js';
import { writeFlash } from './flash.js';

const { button, card, check, h, message, prompt, setPill } = dom;

/** The rows on screen, and the rows read beyond them above and below. */
const VISIBLE_ROWS = 20;
const MARGIN_ROWS = 8;
const ROW_BYTES = [8, 16, 32];
const START_ADDRESS = 0x20000000;
/** How long after the view stops moving it is read. */
const READ_DELAY_MS = 80;

const address = (a) => `0x${hex8(a)}`;
const printable = (v) => (v >= 0x20 && v < 0x7f ? String.fromCharCode(v) : '.');

export class Editor {
    constructor() {
        this.airfrog = null;
        this.access = null;
        this.memory = null;
        this.target = null;
        this.rowBytes = 16;
        this.base = START_ADDRESS;
        this.cursor = { address: START_ADDRESS, nibble: 0, pane: 'hex' };
        this.anchor = null;
        this.reading = false;
        this.again = false;
        this.busy = false;
        this.timer = null;
        this.live = null;
        this.dragging = false;
        this.bookmarks = loadBookmarks();

        this.goto = h('input', { name: 'goto', autocomplete: 'off', spellcheck: false, value: hex8(START_ADDRESS),
            onkeydown: (e) => e.key === 'Enter' && this.go() });
        this.rowSelect = h('select', { name: 'row', onchange: () => this.setRowBytes(Number(this.rowSelect.value)) },
            ...ROW_BYTES.map(n => h('option', { value: n, selected: n === this.rowBytes }, String(n))));
        this.widthSelect = h('select', { name: 'width', onchange: () => this.scheduleRead() },
            h('option', { value: '' }, CONTROLS.AUTOMATIC), ...[1, 2, 4].map(n => h('option', { value: n }, String(n))));
        this.liveBox = check('live', CONTROLS.LIVE, null, { onchange: () => this.setLive() });
        this.interval = h('select', { name: 'interval', onchange: () => this.setLive() },
            ...CONTROLS.INTERVALS.map(i => h('option', { value: i.ms, selected: i.ms === 1000 }, i.text)));
        this.refreshButton = button(CONTROLS.REFRESH, () => this.refresh());
        this.goButton = button(CONTROLS.GO, () => this.go());
        const label = (text, control) => h('label', {}, h('span', {}, text), control);
        this.toolbar = h('div', { class: 'toolbar' },
            label(CONTROLS.GO_TO, h('span', { class: 'row' }, this.goto, this.goButton)),
            label(CONTROLS.ROW_BYTES, this.rowSelect), label(CONTROLS.WIDTH, this.widthSelect),
            this.refreshButton, this.liveBox.element, label(CONTROLS.INTERVAL, this.interval));

        this.grid = h('div', {
            class: 'grid', tabIndex: 0, role: 'application', 'aria-label': EDITOR.TITLE,
            onkeydown: (e) => this.key(e), onwheel: (e) => this.wheel(e),
            onpointerdown: (e) => this.pointer(e, true), onpointerover: (e) => this.pointer(e, false),
            onblur: () => this.render(), onfocus: () => this.render(),
        });
        addEventListener('pointerup', () => { this.dragging = false; });
        this.rowCells = [];
        this.buildRows();

        this.statusLine = h('div', { class: 'status' });
        this.msg = message();
        this.readMsg = message();
        this.confirm = prompt();
        this.question = h('div', { class: 'prompt', role: 'alertdialog', hidden: true });
        this.writeButton = button(CONTROLS.WRITE, () => this.write(), { class: 'primary' });
        this.flashButton = button(CONTROLS.WRITE_FLASH, () => this.askFlash(), { class: 'primary' });
        this.discardButton = button(CONTROLS.DISCARD, () => this.discard());
        this.saveButton = button(CONTROLS.SAVE, () => this.save());
        this.modifiedCount = h('span', { class: 'note', hidden: true });
        this.notice = h('p', { class: 'msg bad', role: 'status', hidden: true });
        this.card = card(EDITOR.TITLE, null, this.notice, this.toolbar, this.readMsg, this.grid, this.statusLine,
            h('div', { class: 'row actions' }, this.modifiedCount, this.writeButton, this.flashButton, this.discardButton, this.saveButton),
            this.confirm.element, this.question, this.msg);

        this.bookmarkSelect = h('select', { name: 'bookmark', onchange: () => this.goBookmark() });
        this.bookmarkName = h('input', { name: 'name', autocomplete: 'off',
            onkeydown: (e) => e.key === 'Enter' && this.addBookmark() });
        this.bookmarkMsg = message();
        this.bookmarkCard = card(BOOKMARKS.TITLE, null,
            h('div', { class: 'toolbar' },
                label(BOOKMARKS.CHOOSE, this.bookmarkSelect),
                button(BOOKMARKS.REMOVE, () => this.removeBookmark(), { class: 'danger' })),
            h('div', { class: 'toolbar' }, label(BOOKMARKS.NAME, this.bookmarkName),
                button(BOOKMARKS.ADD, () => this.addBookmark())),
            this.bookmarkMsg);
        this.renderBookmarks();

        this.logList = h('pre', { class: 'log' });
        this.logSummary = h('summary', {}, LOG.TITLE);
        this.logCard = h('details', { class: 'card' }, this.logSummary, this.logList);
        this.logs = [];
        this.renderLog();

        this.element = h('div', {}, this.card, this.bookmarkCard, this.logCard);
        this.buttons();
        this.render();
    }

    // The connection and the target

    /** Uses airfrog's connection, or none once it has closed. */
    setAirfrog(airfrog) {
        this.airfrog = airfrog;
        if (!airfrog) {
            this.access = null;
            this.memory = null;
            this.setLive(false);
            this.buttons();
            this.render();
            return;
        }
        this.access = new Access(airfrog);
        this.memory = new Memory(this.access, airfrog.getMaxTransfer());
        this.memory.onFault = (a, e, length) => this.logFault(a, length);
        this.update();
    }

    get readable() {
        return Boolean(this.airfrog && this.target?.supports(Service.SWD_MEMORY, Operation.SWD_MEMORY_READ));
    }

    /** The MCU, or null. */
    get mcu() {
        return this.target?.identified() ? mcuName(this.target.targetid) : null;
    }

    flash(a) {
        return isFlash(this.mcu, a);
    }

    cs1(a) {
        return isCs1(this.mcu, a);
    }

    /** Displays TARGET. Faults are read again. */
    update() {
        this.target = this.airfrog?.getTarget() ?? null;
        const t = this.target;
        setPill(this.card.pill, !this.airfrog ? null : t?.identified() ? TARGET_CARD.CONNECTED : TARGET_CARD.IDENTIFYING,
            t?.identified() ? 'ok' : 'warn');
        const unreadable = Boolean(this.airfrog) && Boolean(t?.identified()) && !this.readable;
        this.notice.hidden = !unreadable;
        this.notice.textContent = unreadable ? MEMORY.NOT_READABLE : '';
        this.memory?.clearFaults();
        this.buttons();
        this.render();
        if (this.readable && !this.busy) {
            this.scheduleRead();
        }
    }

    /** Enables each button when its action can run. */
    buttons() {
        const on = this.readable && !this.busy;
        const modified = this.memory?.modified ?? new Map();
        const inFlash = [...modified.keys()].filter(a => this.flash(a)).length;
        const inCs1 = [...modified.keys()].filter(a => this.cs1(a)).length;
        for (const control of [this.goto, this.goButton, this.rowSelect, this.widthSelect, this.refreshButton,
            this.interval, this.saveButton, this.bookmarkSelect, this.bookmarkName]) {
            control.disabled = !on;
        }
        this.liveBox.box.disabled = !on;
        this.writeButton.disabled = !on || modified.size - inFlash === 0;
        this.flashButton.disabled = !on || inFlash + inCs1 === 0;
        this.discardButton.disabled = !on || modified.size === 0;
        this.modifiedCount.hidden = modified.size === 0;
        this.modifiedCount.textContent = modified.size ? STATUS.MODIFIED(modified.size) : '';
    }

    // Rows and cells

    buildRows() {
        this.rowCells = [];
        const rows = [];
        for (let r = 0; r < VISIBLE_ROWS; r++) {
            const addr = h('span', { class: 'addr' });
            const cells = [];
            const texts = [];
            for (let i = 0; i < this.rowBytes; i++) {
                cells.push(h('span', { class: 'b', 'data-pane': 'hex' }));
                texts.push(h('span', { class: 'b', 'data-pane': 'ascii' }));
            }
            this.rowCells.push({ addr, cells, texts });
            rows.push(h('div', { class: 'mrow' }, addr, h('span', { class: 'cells' }, ...cells),
                h('span', { class: 'text' }, ...texts)));
        }
        this.grid.replaceChildren(...rows);
    }

    setRowBytes(n) {
        this.rowBytes = n;
        this.base = this.rowStart(this.cursor.address);
        this.buildRows();
        this.clampBase();
        this.render();
        this.scheduleRead();
    }

    rowStart(a) {
        return a - (a % this.rowBytes);
    }

    clampBase() {
        const max = this.rowStart(TOP - 1) - (VISIBLE_ROWS - 1) * this.rowBytes;
        this.base = Math.max(0, Math.min(this.rowStart(this.base), max));
    }

    /** The range the cursor's selection covers, or null. */
    selection() {
        if (this.anchor === null || this.anchor === this.cursor.address) {
            return null;
        }
        return { start: Math.min(this.anchor, this.cursor.address), end: Math.max(this.anchor, this.cursor.address) + 1 };
    }

    render() {
        const sel = this.selection();
        const focused = document.activeElement === this.grid;
        const memory = this.memory;
        for (let r = 0; r < VISIBLE_ROWS; r++) {
            const row = this.rowCells[r];
            const ra = this.base + r * this.rowBytes;
            const visible = ra < TOP;
            row.addr.textContent = visible ? hex8(ra) : '';
            for (let i = 0; i < this.rowBytes; i++) {
                const a = ra + i;
                const hexCell = row.cells[i];
                const textCell = row.texts[i];
                if (!visible || !memory) {
                    hexCell.textContent = textCell.textContent = visible ? '··' : '';
                    if (visible) {
                        textCell.textContent = '·';
                    }
                    hexCell.className = textCell.className = 'b unk';
                    hexCell.dataset.a = textCell.dataset.a = visible ? a : '';
                    continue;
                }
                const info = memory.byte(a);
                const modified = memory.modified.get(a);
                const value = modified ?? (info.state === KNOWN ? info.value : null);
                let text = '··';
                let char = '·';
                if (value !== null) {
                    text = hex2(value);
                    char = printable(value);
                } else if (info.state === FAULT) {
                    text = '??';
                    char = '?';
                }
                const cls = ['b'];
                if (modified !== undefined) {
                    cls.push('modified');
                    if (this.flash(a)) {
                        cls.push('flash');
                    }
                } else if (info.state === FAULT) {
                    cls.push('fault');
                } else if (info.state !== KNOWN) {
                    cls.push('unk');
                } else if (info.changed) {
                    cls.push('changed');
                }
                if (sel && a >= sel.start && a < sel.end) {
                    cls.push('sel');
                }
                hexCell.textContent = text;
                textCell.textContent = char;
                hexCell.dataset.a = textCell.dataset.a = a;
                hexCell.className = textCell.className = cls.join(' ');
                if (a === this.cursor.address) {
                    const pane = this.cursor.pane === 'hex' ? hexCell : textCell;
                    const other = pane === hexCell ? textCell : hexCell;
                    pane.classList.add('cursor');
                    other.classList.add('cursor', 'inactive');
                    if (!focused) {
                        pane.classList.add('inactive');
                    }
                }
            }
        }
        this.status();
    }

    status() {
        this.statusLine.textContent = STATUS.CURSOR(address(this.cursor.address));
    }

    // Reading

    /** The rows on screen and a margin. */
    loadRange() {
        return {
            start: Math.max(0, this.base - MARGIN_ROWS * this.rowBytes),
            end: Math.min(TOP, this.base + (VISIBLE_ROWS + MARGIN_ROWS) * this.rowBytes),
        };
    }

    get width() {
        return this.widthSelect.value ? Number(this.widthSelect.value) : null;
    }

    scheduleRead() {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.read(this.loadRange()), READ_DELAY_MS);
    }

    /**
     * Reads start to end, one read at a time. A change to the view while it runs reads again. A live tick
     * while a read runs is dropped.
     */
    async read({ start, end }, { live = false } = {}) {
        if (!this.memory || !this.readable || this.busy) {
            return;
        }
        if (this.reading) {
            this.again ||= !live;
            return;
        }
        this.reading = true;
        try {
            await this.memory.read(start, end, this.width);
            this.readMsg.say('');
        } catch (e) {
            // Airfrog sends TARGET after a change, which reads again.
            if (e.code !== 'NOT_OFFERED') {
                this.readMsg.say(MESSAGES.READ_FAILED(e.message), 'bad');
                this.log(LOG.READ(address(start), e.message));
            }
        } finally {
            this.reading = false;
            this.render();
            if (this.again) {
                this.again = false;
                this.scheduleRead();
            }
        }
    }

    /** Reads the rows on screen and the margin, faults included. */
    refresh() {
        const { start, end } = this.loadRange();
        this.memory?.clearFaults(start, end);
        this.read({ start, end });
    }

    /** Live refresh reads only the rows on screen. */
    setLive(on = this.liveBox.box.checked) {
        clearInterval(this.live);
        this.live = null;
        if (on && this.readable) {
            this.live = setInterval(() => {
                this.read({ start: this.base, end: Math.min(TOP, this.base + VISIBLE_ROWS * this.rowBytes) },
                    { live: true });
            }, Number(this.interval.value));
        }
    }

    // Moving

    go() {
        const a = parseAddress(this.goto.value);
        if (a === null) {
            this.msg.say(MESSAGES.BAD_ADDRESS, 'bad');
            return;
        }
        this.msg.say('');
        this.memory?.clearFaults(a - (a % 4), a - (a % 4) + 4);
        this.moveTo(a, { top: true });
    }

    /** Puts the cursor at a and the view where it shows. */
    moveTo(a, { top = false, extend = false } = {}) {
        a = Math.max(0, Math.min(TOP - 1, a));
        if (extend) {
            this.anchor ??= this.cursor.address;
        } else {
            this.anchor = null;
        }
        this.cursor.address = a;
        this.cursor.nibble = 0;
        const last = this.base + VISIBLE_ROWS * this.rowBytes;
        if (top) {
            this.base = this.rowStart(a) - 2 * this.rowBytes;
        } else if (a < this.base) {
            this.base = this.rowStart(a);
        } else if (a >= last) {
            this.base = this.rowStart(a) - (VISIBLE_ROWS - 1) * this.rowBytes;
        }
        this.clampBase();
        this.goto.value = hex8(a);
        this.render();
        this.scheduleRead();
    }

    wheel(e) {
        e.preventDefault();
        this.base += Math.sign(e.deltaY) * 3 * this.rowBytes;
        this.clampBase();
        this.render();
        this.scheduleRead();
    }

    pointer(e, down) {
        const cell = e.target.closest?.('.b');
        if (!cell || !cell.dataset.a || (!down && !this.dragging)) {
            return;
        }
        if (down) {
            e.preventDefault();
            this.grid.focus();
            this.dragging = true;
        }
        const a = Number(cell.dataset.a);
        this.cursor.pane = cell.dataset.pane;
        if (down && !e.shiftKey) {
            this.anchor = a;
        } else {
            this.anchor ??= this.cursor.address;
        }
        this.cursor.address = a;
        this.cursor.nibble = 0;
        this.render();
    }

    key(e) {
        if (e.ctrlKey || e.metaKey || e.altKey || !this.memory) {
            return;
        }
        const row = this.rowBytes;
        const moves = {
            ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row,
            PageUp: -VISIBLE_ROWS * row, PageDown: VISIBLE_ROWS * row,
        };
        const c = this.cursor;
        if (e.key in moves) {
            e.preventDefault();
            this.moveTo(c.address + moves[e.key], { extend: e.shiftKey });
        } else if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            const start = this.rowStart(c.address);
            this.moveTo(e.key === 'Home' ? start : start + row - 1, { extend: e.shiftKey });
        } else if (e.key === 'Tab') {
            e.preventDefault();
            c.pane = c.pane === 'hex' ? 'ascii' : 'hex';
            c.nibble = 0;
            this.render();
        } else if (e.key === 'Escape') {
            this.anchor = null;
            this.grid.blur();
            this.render();
        } else if (c.pane === 'hex' && /^[0-9a-f]$/i.test(e.key)) {
            e.preventDefault();
            this.typeNibble(parseInt(e.key, 16));
        } else if (c.pane === 'ascii' && e.key.length === 1 && e.key >= ' ' && e.key <= '~') {
            e.preventDefault();
            this.memory.modify(c.address, e.key.charCodeAt(0));
            this.edited();
            this.moveTo(c.address + 1);
        }
    }

    /** A hex digit overwrites the byte's high nibble then its low nibble. */
    typeNibble(digit) {
        const c = this.cursor;
        const info = this.memory.byte(c.address);
        const current = this.memory.modified.get(c.address) ?? (info.state === KNOWN ? info.value : 0);
        this.memory.modify(c.address, c.nibble === 0 ? (digit << 4) | (current & 0x0f) : (current & 0xf0) | digit);
        this.edited();
        if (c.nibble === 0) {
            c.nibble = 1;
            this.render();
        } else {
            this.moveTo(c.address + 1);
        }
    }

    edited() {
        this.msg.say('');
        this.confirm.element.hidden = true;
        this.question.hidden = true;
        this.buttons();
        this.render();
    }

    // Writing

    discard() {
        this.memory.discard();
        this.confirm.element.hidden = true;
        this.msg.say('');
        this.buttons();
        this.render();
    }

    /** Runs fn with the buttons disabled and live refresh paused. */
    async exclusive(fn) {
        this.busy = true;
        this.buttons();
        try {
            return await fn();
        } finally {
            this.busy = false;
            this.buttons();
            this.render();
        }
    }

    async write() {
        const edits = this.memory.modifiedWhere(a => this.flash(a), false);
        const first = Math.min(...edits.keys());
        this.confirm.element.hidden = true;
        this.question.hidden = true;
        this.msg.say(MESSAGES.WRITING);
        await this.exclusive(async () => {
            try {
                await this.memory.writeModified(a => this.flash(a), this.width);
                this.msg.say(MESSAGES.WROTE(edits.size, address(first)), 'ok');
            } catch (e) {
                this.writeFailed(e);
            }
        });
        this.scheduleRead();
    }

    writeFailed(e) {
        if (e instanceof WidthError) {
            const from = e.address - (e.address % this.width);
            this.msg.say(MESSAGES.WIDTH_NOT_READ(this.width, address(from), address(from + this.width - 1)), 'bad');
            return;
        }
        const reason = e.code === 'MEMORY_FAULT' ? MEMORY.NOT_WRITABLE_AT : e.message;
        this.msg.say(MESSAGES.WRITE_FAILED(address(e.address ?? 0), reason), 'bad');
        this.log(LOG.WRITE(address(e.address ?? 0), reason));
    }

    askFlash() {
        if (!this.flashable()) {
            this.msg.say(MESSAGES.FLASH_NOT_WRITABLE, 'bad');
            return;
        }
        this.msg.say('');
        if ([...this.memory.modified.keys()].some(a => this.cs1(a))) {
            this.askCs1();
        } else {
            this.confirmFlash(false);
        }
    }

    /** Asks whether the modified bytes on chip select 1 are flash or PSRAM. The answer is for this Write flash only. */
    askCs1() {
        const done = (flash) => () => {
            this.question.hidden = true;
            // Edits on CS1 alone, as PSRAM, are plain writes: Write does them.
            if (!flash && ![...this.memory.modified.keys()].some(a => this.flash(a))) {
                this.write();
            } else {
                this.confirmFlash(flash);
            }
        };
        const cancel = button(CONTROLS.CANCEL, () => { this.question.hidden = true; }, { class: 'cancel' });
        this.question.replaceChildren(h('div', {}, MESSAGES.CS1_QUESTION),
            h('div', { class: 'row' }, button(CONTROLS.FLASH, done(true), { class: 'primary' }),
                button(CONTROLS.PSRAM, done(false), { class: 'primary' }), cancel));
        this.question.hidden = false;
        cancel.focus();
    }

    /** Confirms writing the modified bytes in flash, and those on chip select 1 when cs1IsFlash. */
    confirmFlash(cs1IsFlash) {
        const edits = this.memory.modifiedWhere(a => this.flash(a) || (cs1IsFlash && this.cs1(a)), true);
        const others = this.memory.modified.size > edits.size;
        this.confirm.ask(others ? `${MESSAGES.FLASH_PROMPT} ${MESSAGES.FLASH_OTHER_EDITS}` : MESSAGES.FLASH_PROMPT,
            CONTROLS.WRITE_FLASH, () => this.writeFlash(edits));
    }

    /** Whether flash can be written: the MCU is an RP2040 or RP2350 and its pin map has a boot pin. The editor knows no flash on another MCU. */
    flashable() {
        return this.mcu !== null && ['RP2040', 'RP2350'].includes(this.mcu)
            && Boolean(this.target.supports(Service.RESET, Operation.RESET_RESET_BOOT));
    }

    async writeFlash(edits) {
        for (const a of [...this.memory.modified.keys()]) {
            if (!edits.has(a)) {
                this.memory.modified.delete(a);
            }
        }
        this.setLive(false);
        await this.exclusive(async () => {
            try {
                let picoflash;
                try {
                    picoflash = await loadPicoflash();
                } catch (e) {
                    throw new Error(e instanceof TimedOutError ? MESSAGES.PICOFLASH_TIMED_OUT(PICOFLASH_PACKAGE)
                        : MESSAGES.PICOFLASH_MISSING(PICOFLASH_PACKAGE));
                }
                await writeFlash({ airfrog: this.airfrog, edits, picoflash, client, say: (t, tone) => this.msg.say(t, tone) });
                this.memory.discard();
            } catch (e) {
                this.msg.say(e.message, 'bad');
                this.log(LOG.WRITE(address(e.address ?? [...edits.keys()][0]), e.message));
            }
        });
        this.setLive();
        this.scheduleRead();
    }

    // Save

    async save() {
        const sel = this.selection();
        let { start, end } = sel ?? this.loadRange();
        this.confirm.element.hidden = true;
        await this.exclusive(async () => {
            if (sel) {
                try {
                    await this.memory.read(start, end, this.width);
                } catch (e) {
                    this.msg.say(MESSAGES.READ_FAILED(e.message), 'bad');
                    return;
                }
            }
            const data = this.memory.bytes(start, end);
            if (typeof data === 'number') {
                this.msg.say(MESSAGES.NOT_READ(address(data)), 'bad');
                return;
            }
            const name = `${hex8(start)}-${hex8(end - 1)}.bin`;
            const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
            const link = h('a', { href: url, download: name });
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            this.msg.say(MESSAGES.SAVED(data.length, name), 'ok');
        });
    }

    // Bookmarks

    renderBookmarks() {
        this.bookmarkSelect.replaceChildren(h('option', { value: '' }, this.bookmarks.length ? '' : BOOKMARKS.NONE),
            ...this.bookmarks.map((b, i) => h('option', { value: i }, `${b.name} (${hex8(b.address)})`)));
    }

    goBookmark() {
        const b = this.bookmarks[Number(this.bookmarkSelect.value)];
        if (b) {
            this.goto.value = hex8(b.address);
            this.go();
        }
    }

    addBookmark() {
        const name = this.bookmarkName.value.trim();
        if (!name) {
            this.bookmarkMsg.say(BOOKMARKS.NAME_REQUIRED, 'bad');
            return;
        }
        this.bookmarkMsg.say('');
        this.bookmarks.push({ name, address: this.cursor.address });
        saveBookmarks(this.bookmarks);
        this.bookmarkName.value = '';
        this.renderBookmarks();
    }

    removeBookmark() {
        const i = Number(this.bookmarkSelect.value);
        if (this.bookmarkSelect.value !== '' && this.bookmarks[i]) {
            this.bookmarks.splice(i, 1);
            saveBookmarks(this.bookmarks);
            this.renderBookmarks();
        }
    }

    // Log

    /** Logs a unit that faulted. A unit beside the one before it extends that entry. */
    logFault(a, length) {
        const run = this.faultRun;
        if (run && run.end === a && this.logs[0] === run.text) {
            run.end = a + length;
            run.text = LOG.READ_RANGE(address(run.start), address(run.end - 1), MEMORY.NOT_READABLE_AT);
            this.logs[0] = run.text;
            this.renderLog();
            return;
        }
        this.faultRun = { start: a, end: a + length, text: LOG.READ(address(a), MEMORY.NOT_READABLE_AT) };
        this.log(this.faultRun.text);
    }

    log(text) {
        this.logs.unshift(text);
        this.renderLog();
    }

    renderLog() {
        this.logCard.hidden = this.logs.length === 0;
        this.logList.replaceChildren(...this.logs.map(t => h('span', { class: 'bad' }, `${t}\n`)));
    }
}
