// Resize the real editor viewport, including multiple editor groups and responsive chrome.
// The original content width/tolerance and total observation budget remain authoritative.
module.exports = async function resizeWebview(cdp, frame, wanted, height = 900, timeout = 15000) {
  const end = Date.now() + timeout;
  let previous;
  for (let attempt = 0; attempt < 6 && Date.now() < end; attempt++) {
    const outer = await cdp.evalWorkbench('innerWidth');
    const content = await frame.eval('innerWidth');
    if (Math.abs(content - wanted) <= 3) return content;
    let slope = previous && outer !== previous.outer
      ? (content - previous.content) / (outer - previous.outer) : 1;
    if (!(slope > 0 && slope <= 2)) slope = 1;
    const width = Math.max(300, Math.round(outer + (wanted - content) / slope));
    if (width === outer) break;
    previous = { outer, content };
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 0, mobile: false,
    }, cdp.workbench);
    await frame.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  }
  await frame.waitFor(`Math.abs(innerWidth - ${wanted}) <= 3`, Math.max(1, end - Date.now()),
    `real editor viewport at ${wanted}px`);
  return frame.eval('innerWidth');
};
