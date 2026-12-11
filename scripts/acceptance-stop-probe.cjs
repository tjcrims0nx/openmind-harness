'use strict';

// Install before submitting the cancellation request. This runs in the real
// renderer and clicks the real control as part of observing streamed DOM output.
function armStopProbe() {
  if (window.__omhStopProbe) throw new Error('Stop probe already installed');
  const probe = { clicked: false, completedBeforeClick: false };
  window.__omhStopProbe = probe;
  const check = () => {
    const replies = document.querySelectorAll('.message.assistant');
    if (replies.length !== 2 || !replies[1].textContent.trim()) return;
    const stop = Array.from(document.querySelectorAll('.composer button[type=button]'))
      .find(button => button.textContent.trim() === 'Stop' && !button.disabled && button.getClientRects().length);
    if (stop) {
      probe.clicked = true;
      observer.disconnect();
      stop.click();
    } else if (document.querySelector('.notice')?.textContent.startsWith('Response from ')) {
      probe.completedBeforeClick = true;
      observer.disconnect();
    }
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, { childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['disabled'] });
}
module.exports = {armStopProbe};
