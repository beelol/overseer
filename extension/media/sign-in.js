// The sign-in window's page: draws the step the extension sends (sign-in-text.js) and sends back
// the owner's choices. A pasted code goes to the extension once and is cleared here.
(function () {
  const api = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const el = (tag, props = {}, children = []) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
  const ACTIONS = { subscription: { type: 'choose', console: false }, console: { type: 'choose', console: true },
    browser: { type: 'choose', device: false }, device: { type: 'choose', device: true }, again: { type: 'again' }, close: { type: 'close' }, switch: { type: 'switch' }, openPage: { type: 'openPage' } };

  function codeField(field) {
    const form = $('sign-in-code');
    form.hidden = !field;
    form.replaceChildren();
    if (!field) return;

    const input = el('input', { id: 'sign-in-code-input', type: 'password', autocomplete: 'off', spellcheck: false });
    input.setAttribute('aria-label', field.label);
    input.placeholder = field.label;
    form.append(input, el('button', { className: 'btn primary', type: 'submit', textContent: field.submit }));
    input.focus();
  }

  function draw(view) {
    document.body.dataset.state = view.state;
    $('sign-in-title').textContent = view.title;
    $('sign-in-lines').replaceChildren(...view.lines.map(line => el('p', { textContent: line })));
    codeField(view.field);

    const buttons = view.actions.map(action => {
      const button = el('button', { className: `btn${action.primary ? ' primary' : ''}`, type: 'button', textContent: action.label });
      button.dataset.action = action.id;
      return button;
    });
    $('sign-in-actions').replaceChildren(...buttons);
    $('sign-in-actions').hidden = !buttons.length;
  }

  $('sign-in-actions').addEventListener('click', event => {
    const message = ACTIONS[event.target.closest('button')?.dataset.action];
    if (message) api.postMessage(message);
  });
  $('sign-in-code').addEventListener('submit', event => {
    event.preventDefault();
    const input = $('sign-in-code-input');
    const code = input.value.trim();
    if (!code) return;
    input.value = '';
    api.postMessage({ type: 'code', code });
  });
  window.addEventListener('message', event => { if (event.data?.type === 'signIn') draw(event.data.view); });
  api.postMessage({ type: 'ready' });
})();
