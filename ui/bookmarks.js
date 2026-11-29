// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Named addresses stored in the browser.

const KEY = 'memory-edit-bookmarks';

/** @returns {Array<{name: string, address: number}>} */
export function loadBookmarks() {
    try {
        const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
        return Array.isArray(list)
            ? list.filter(b => typeof b?.name === 'string' && Number.isInteger(b.address))
            : [];
    } catch {
        return [];
    }
}

/** Stores the list. Without browser storage it lasts until the page closes. */
export function saveBookmarks(list) {
    try {
        localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
        // The list stays in the page.
    }
}
