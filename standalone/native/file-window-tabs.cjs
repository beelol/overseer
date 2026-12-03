// Patchset file-window-tabs (the owner approved this fourth patchset for File window tabs).
// `workbench.editor.showTabs` stays "none" for the whole app, so the main window keeps its three
// pieces without a tab row, and so do the Agent chat pop-outs and the plain windows the slot guard
// opens (all of them VSCodium auxiliary editor windows). Only Overseer's File window shows
// VSCodium's own tab strip: close button, Command-W, middle-click and the unsaved-text prompt stay
// stock.
//
// VSCodium has no per-window tab setting, so the build makes one anchored edit to the pinned
// workbench: each auxiliary editor window watches one attribute on its own document root, and
// while it is "multiple" that window's editor part shows tabs (the part's own enforcePartOptions,
// the same mechanism its compact mode uses). The native coordinator sets the attribute only on the
// window it binds as the File window. The build refuses a pin whose anchor is missing or repeated.
'use strict';
const crypto = require('crypto');

const PATCHSET = 'file-window-tabs';
const FILE = 'out/vs/workbench/workbench.desktop.main.js';
const CHECKSUM_KEY = 'vs/workbench/workbench.desktop.main.js';
const ROLE = 'tool:files';
const ATTRIBUTE = 'data-overseer-tabs';
// The auxiliary editor window's creation: its part takes its options, is registered, then created
// in its `.part.editor` element (minified names vary by pin; the shape is checked exactly once).
const ANCHOR = /([\w$]+)\.updateOptions\(\{compact:[\w$]+\}\),([\w$]+)\.add\(this\.editorPartsView\.registerPart\(\1\)\),\1\.create\(([\w$]+)\);/g;
const PART_API = 'enforcePartOptions(e){return this.enforcedPartOptions.push(e)';

/** The code added after the anchor: `part` shows tabs while its window's root carries the attribute. */
function watcher(part, store, element) {
  return `((part,store,element)=>{const root=element.ownerDocument.documentElement;let held;` +
    `const apply=()=>{const want=root.getAttribute("${ATTRIBUTE}")==="multiple";` +
    `if(want&&!held)held=part.enforcePartOptions({showTabs:"multiple"});else if(!want&&held){held.dispose();held=void 0}};` +
    `const watch=new MutationObserver(apply);watch.observe(root,{attributes:!0,attributeFilter:["${ATTRIBUTE}"]});apply();` +
    `store.add({dispose(){watch.disconnect();held?.dispose();held=void 0}})})(${part},${store},${element});`;
}

/** The pinned workbench with the one edit; refuses upstream drift instead of guessing. */
function patch(source) {
  if (source.includes(ATTRIBUTE)) throw new Error('The pinned workbench already carries the File window tabs edit.');
  if (!source.includes(PART_API)) throw new Error('The pinned workbench changed its editor part options. Review the file-window-tabs patchset before packaging.');
  const found = [...source.matchAll(ANCHOR)];
  if (found.length !== 1) throw new Error(`The pinned workbench has ${found.length} auxiliary editor window anchors, not one. Review the file-window-tabs patchset before packaging.`);
  const [anchor, part, store] = found[0], element = found[0][3];
  return source.replace(anchor, () => anchor + watcher(part, store, element));
}

/** VSCodium's integrity checksum for a file (product.json `checksums`): base64 SHA-256, no padding. */
const checksum = text => crypto.createHash('sha256').update(text).digest('base64').replace(/=+$/, '');

/** Script the coordinator runs in the File window's own document. */
const MARK = `document.documentElement.setAttribute(${JSON.stringify(ATTRIBUTE)},"multiple"),true`;

/** Tabs in `win` when it is the File window; every other window is left as it is. */
function mark(win, role) {
  if (role !== ROLE) return false;
  win.webContents?.executeJavaScript?.(MARK).catch(() => {});
  return true;
}

module.exports = { PATCHSET, FILE, CHECKSUM_KEY, ROLE, ATTRIBUTE, patch, checksum, mark };
