// Pure synthetic input. A document stays with its own draft until reviewed.
// The integration checks use only system readers, no network or model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const scripts = ['ui', 'prompt-documents', 'prompt-tools'];
function page() {
  const w = new JSDOM('<textarea></textarea><div id="bar"></div><div id="tray"></div>', { runScripts: 'outside-only' }).window;
  Object.assign(w, { TextDecoder, TextEncoder });
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
  for (const name of scripts) w.eval(fs.readFileSync(require.resolve('../../extension/media/' + name + '.js'), 'utf8'));
  return w;
}

async function exercise() {
  const w = page();
  try {
    const $ = selector => w.document.querySelector(selector);
    const messages = [], notices = [];
    let destination = 'Pipeline';
    const field = $('textarea');
    const tools = w.OverseerPromptTools.create(field, $('#bar'), $('#tray'), {
      harness: () => 'opencode-serve', post: m => messages.push(m), notice: text => notices.push(text),
      documentTarget: () => ({ key: destination, label: destination })
    });
    assert.equal($('[data-action="attach"]').hidden, false, 'local chat has the paperclip');
    assert.ok($('input[type=file]').accept.includes('.pdf'));
    function drop(name, contents) {
      const event = new w.Event('drop', { cancelable: true });
      event.dataTransfer = { files: [new w.File([contents], name)] };
      field.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    }
    async function wait() {
      for (let i = 0; i < 100 && tools.state.document?.loading; i++) await new Promise(r => setTimeout(r, 5));
    }
    field.value = 'Check totals';
    field.focus();
    drop('secret.env', 'hidden');
    assert.ok(notices.pop());
    assert.ok(!tools.state.document);
    drop('binary.txt', Uint8Array.from([0, 255, 4]));
    await wait();
    assert.ok(notices.pop());
    assert.ok(!tools.state.document);
    drop('huge.md', 'α'.repeat(8193));
    await wait();
    assert.ok(notices.pop());
    assert.ok(!tools.state.document);
    drop('notes.txt', 'Keep 65\nRemove 110\n@Analyst');
    assert.equal(tools.checkDocument(), false, 'cannot run before the review');
    await wait();
    assert.equal(messages.length, 0, 'plain text stays in the window');
    assert.equal(field.value, 'Check totals');
    assert.equal(w.document.activeElement, field, 'loading and preview leave typing alone');
    assert.equal(tools.checkDocument(), false);
    const edit = () => {
      $('[data-action="review-document"]').click();
      return $('dialog textarea');
    };
    const reviewButton = $('[data-action="review-document"]');
    reviewButton.focus();
    tools.refresh();
    assert.equal(w.document.activeElement, reviewButton, 'a background refresh keeps the focused review button');
    const editor = edit();
    assert.match(editor.value, /Remove 110/);
    editor.value = 'Keep 65\n@Analyst';
    editor.dispatchEvent(new w.Event('input'));
    $('[data-action="approve-document"]').click();
    assert.equal(tools.checkDocument(), true);
    destination = 'Other';
    assert.equal(tools.checkDocument(), false, 'same text needs review for a different destination');
    destination = 'Pipeline';
    assert.equal(tools.checkDocument(), true);
    const { prompt } = tools.take('Check @Analyst (worker)');
    assert.match(prompt, /^Check @Analyst \(worker\)/);
    assert.match(prompt, /Keep 65\n> @Analyst/);
    assert.doesNotMatch(prompt, /notes.txt|110/);
    assert.ok(!tools.state.document);
    drop('again.md', 'not coming along');
    await wait();
    const remove = $('[data-action="remove-document"]');
    remove.focus();
    tools.refresh();
    assert.equal(w.document.activeElement, remove, 'a background refresh keeps the focused remove button');
    remove.click();
    assert.equal(w.document.activeElement, field, 'removal returns the keyboard to the draft');
    assert.equal(tools.take().prompt, 'Check totals');
    drop('brief.pdf', '%PDF-1.5 dummy');
    for (let i = 0; i < 100 && !messages.length; i++) await new Promise(r => setTimeout(r, 5));
    const sent = messages.pop();
    assert.equal(sent.type, 'extractDocument');
    assert.ok(!JSON.stringify(sent).includes('brief.pdf'));
    const previous = tools.state.document;
    tools.reset();
    w.OverseerDocuments.receive({ id: sent.id, text: 'Before switching' });
    await wait();
    assert.ok(!tools.state.document, 'the result cannot attach to a different draft');
    tools.state.document = previous;
    tools.refresh();
    assert.equal(edit().value, 'Before switching');
    $('[data-action="approve-document"]').click();
    assert.equal(tools.checkDocument(), true);
    const redaction = edit();
    redaction.value = 'After redaction';
    redaction.dispatchEvent(new w.Event('input'));
    $('[data-action="close-document"]').click();
    assert.equal(tools.checkDocument(), false, 'closing after a redaction invalidates old approval');
    assert.equal(edit().value, 'After redaction');
    $('[data-action="approve-document"]').click();
    assert.doesNotMatch(tools.take().prompt, /Before switching/);

    drop('report.docx', 'dummy');
    for (let i = 0; i < 100 && !messages.length; i++) await new Promise(r => setTimeout(r, 5));
    const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:r><w:t>First</w:t><w:tab/><w:t>Second</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>&lt;b&gt;body&lt;/b&gt;</w:t></w:r></w:p></w:body></w:document>';
    w.OverseerDocuments.receive({ id: messages.pop().id, xml });
    await wait();
    assert.equal(edit().value, 'First\tSecond\n<b>body</b>');
    assert.ok(!$('dialog b'), 'Word markup remains inert text');
  } finally { w.close(); }
}

exercise().then(() => console.log('Document review, redaction, destination checks, removal and delayed reads passed.'))
  .catch(error => { console.error(error); process.exitCode = 1; });
