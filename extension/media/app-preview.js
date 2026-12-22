// Only a static image enters the chat. No frame, navigation, clipboard or project scripts.
(function () {
  const { el, iconButton } = window.OverseerUI;
  const intro = 'Use a server already running in this agent’s folder. Overseer will only read the page you choose.';

  function artwork(html) {
    const tags = 'html head body style header main footer nav section article aside div span h1 h2 h3 h4 h5 h6 p br hr blockquote ul ol li dl dt dd table thead tbody tfoot tr th td caption b strong em i small pre code button input label select option textarea a figure figcaption time';
    const clean = window.DOMPurify.sanitize(html, {
      RETURN_DOM: true, WHOLE_DOCUMENT: true, ALLOWED_TAGS: tags.split(' '),
      ALLOWED_ATTR: 'id class style dir lang type placeholder checked selected disabled colspan rowspan'.split(' '),
      ALLOW_ARIA_ATTR: false, ALLOW_DATA_ATTR: false,
    });
    // Do not request external assets, even stylesheets referenced by an inline stylesheet.
    const external = /@import|url\s*\(|image-set\s*\(|\\/i;
    for (const style of clean.querySelectorAll('style')) {
      if (external.test(style.textContent)) style.remove();
    }
    for (const node of clean.querySelectorAll('[style]')) {
      if (external.test(node.getAttribute('style'))) node.removeAttribute('style');
    }
    const summary = clean.querySelector('body')?.textContent?.trim();
    if (!summary) return null;
    const inert = clean.ownerDocument.createElement('style');
    inert.textContent = 'html {background: Canvas; color: CanvasText} *, *::before, *::after {animation: none !important; transition: none !important}';
    clean.querySelector('head').prepend(inert);
    const content = new XMLSerializer().serializeToString(clean);
    // SVG loaded as an image is inert. Use a fixed pixel height to bound the preview.
    return {
      alt: summary.replace(/\s+/g, ' ').slice(0, 180),
      source(width) {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="960">' +
          '<foreignObject width="100%" height="100%">' + content + '</foreignObject></svg>';
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      },
    };
  }

  function create(chat) {
    const button = iconButton('browser', 'Preview app', { action: 'preview-app', pressed: false });
    button.hidden = true;
    chat.reviewBtn.before(button);
    const panel = el('section', 'app-preview');
    panel.setAttribute('aria-label', 'App preview');
    panel.hidden = true;
    chat.scroll.after(panel);
    const row = el('div', 'app-preview-row');
    const action = label => {
      const button = el('button', 'btn sm', label);
      button.type = 'button'; row.append(button);
      return button;
    };
    const port = el('input', 'app-preview-port'), route = el('input', 'app-preview-route');
    port.setAttribute('aria-label', 'Server port'); port.inputMode = 'numeric'; port.maxLength = 5; port.placeholder = 'Port';
    route.setAttribute('aria-label', 'Page path'); route.value = '/'; route.maxLength = 256;
    row.append(port, route);
    const load = action('Preview'), change = action('Change page'), open = action('Open in browser'), feedback = action('Write feedback');
    feedback.title = 'Add a feedback heading to the current draft. Review it before sending.';
    const close = iconButton('close', 'Close preview');
    row.append(close);
    const status = el('div', 'app-preview-status', intro);
    status.setAttribute('role', 'status');
    status.tabIndex = -1;
    const viewport = el('div', 'app-preview-page');
    const image = el('img');
    image.draggable = false;
    image.oncontextmenu = event => event.preventDefault();
    viewport.append(image);
    panel.append(row, status, viewport);

    let requestId = 0, target, ticket, pending, position;
    function controls() {
      port.hidden = route.hidden = !!ticket;
      change.hidden = open.hidden = feedback.hidden = !ticket;
      port.disabled = route.disabled = change.disabled = load.disabled = open.disabled = !!pending;
      load.textContent = ticket ? 'Refresh' : 'Preview';
      feedback.disabled = !chat.canSend || !!chat.asking || !!chat.replyTo || chat.draftGuard?.hidden === false;
    }
    function clearPage() {
      requestId++;
      pending = ticket = undefined;
      viewport.hidden = true;
      image.removeAttribute('src'); image.alt = '';
      status.textContent = intro;
      controls();
    }
    function hide() {
      clearPage();
      panel.hidden = true; chat.scroll.hidden = false;
      button.setAttribute('aria-pressed', 'false');
      chat.root.classList.remove('in-preview');
      if (position) {
        if (position.stick) chat.toBottom();
        else chat.scroll.scrollTop = position.top;
        position = undefined;
      }
    }
    function toggle() {
      if (!panel.hidden) { hide(); button.focus(); return; }
      clearPage();
      position = { stick: chat.stick, top: chat.scroll.scrollTop };
      panel.hidden = false; chat.scroll.hidden = true;
      chat.root.classList.add('in-preview');
      button.setAttribute('aria-pressed', 'true');
      port.focus();
    }
    function request(action) {
      if (pending || panel.hidden || !target) return;
      if (action === 'load' && !/^\d{4,5}$/.test(port.value)) {
        status.textContent = 'Enter the port your server is listening on.'; port.focus(); return;
      }
      pending = action;
      status.textContent = action === 'load' ? 'Checking this agent’s server…' : 'Waiting for confirmation…';
      // Disabling the focused input drops keyboard events, including Escape, on the page body.
      if (panel.contains(document.activeElement)) status.focus({ preventScroll: true });
      controls();
      const destination = action === 'load' ? { port: Number(port.value), route: route.value || '/' } : { ticket };
      chat.post({ type: 'appPreview', requestId: ++requestId, workspaceId: target, action, ...destination });
    }
    function receive(message) {
      if (message.runId !== chat.runId || message.requestId !== requestId || !pending || panel.hidden) return;
      const loading = pending === 'load';
      pending = undefined;
      if (message.error) {
        if (loading) clearPage();
        status.textContent = message.error;
      } else if (!loading) status.textContent = message.status;
      else {
        ticket = message.ticket;
        change.title = 'Port ' + port.value + ' · ' + (route.value || '/');
        let page;
        try { page = artwork(message.html); } catch { /* Opening in a browser remains available. */ }
        viewport.hidden = !page;
        if (page) {
          image.alt = page.alt;
          image.src = page.source(Math.max(320, Math.min(1600, viewport.clientWidth)));
          viewport.scrollTop = 0;
        }
        status.textContent = page ? 'Page snapshot · Scripts and linked assets are off. Refresh after changes.'
          : 'No static content to show. Open the app in your browser if it needs JavaScript.';
      }
      controls();
      // A reply may arrive after the owner has gone back to typing.
      if (document.activeElement === status) {
        const next = loading ? (message.error ? port : load) : open;
        next.focus({ preventScroll: true });
      }
    }
    button.onclick = close.onclick = toggle;
    load.onclick = () => request('load');
    open.onclick = () => request('open');
    change.onclick = () => { clearPage(); port.focus(); };
    panel.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); toggle(); }
      if (event.key === 'Enter' && [route, port].includes(event.target)) { event.preventDefault(); request('load'); }
    };
    feedback.onclick = () => {
      const field = chat.prompt;
      const prefix = field.value.trim() ? '\n\n' : '';
      const end = field.value.length;
      field.setRangeText(prefix + 'Preview feedback: ', end, end, 'end');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.focus();
    };
    function update(message) {
      const next = message?.trusted && !message.archived && !message.run.parent_run_id && message.workspace?.id;
      if (next !== target) { hide(); target = next; port.value = ''; route.value = '/'; }
      button.hidden = !target;
      if (!panel.hidden) controls();
    }
    return { update, receive, hide, toggle };
  }
  window.OverseerAppPreview = { create };
})();
