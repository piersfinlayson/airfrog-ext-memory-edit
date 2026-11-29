// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The memory editor's UI, in the Airfrog UI's memory edit tab.

import { Airfrog, addStyle } from './deps.js';
import { Editor } from './editor.js';
import { EDITOR } from './messages.js';

addStyle();
document.title = EDITOR.TITLE;
const editor = new Editor();
document.body.replaceChildren(editor.element);
try {
    const airfrog = await Airfrog.connectExtension();
    airfrog.addEventListener('target', () => editor.update());
    airfrog.addEventListener('close', (e) => {
        editor.setAirfrog(null);
        editor.msg.say(e.detail.message, 'bad');
    });
    editor.setAirfrog(airfrog);
} catch (e) {
    editor.msg.say(e.message, 'bad');
}
