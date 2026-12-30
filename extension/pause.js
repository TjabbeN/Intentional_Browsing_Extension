// Pause page: shown when a lockdown trigger is opened. It shows the
// administrator's message, guides two minutes of slow breathing
// (in for 4 seconds, out for 6) and suggests getting up.
'use strict';

const DEFAULT_MESSAGE = 'Time for a pause.';
const INHALE_MS = 4000;
const EXHALE_MS = 6000;
const BREATHS = 12;

function showMessage(text) {
  const message = typeof text === 'string' && text.trim() ? text.trim() : DEFAULT_MESSAGE;
  document.getElementById('message').textContent = message;
}

function breathe() {
  const circle = document.getElementById('circle');
  const cue = document.getElementById('cue');
  let count = 0;

  const inhale = () => {
    if (count >= BREATHS) {
      circle.classList.remove('in');
      cue.textContent = 'Well done.';
      return;
    }
    count++;
    circle.style.transitionDuration = `${INHALE_MS}ms`;
    circle.classList.add('in');
    cue.textContent = 'Breathe in';
    setTimeout(exhale, INHALE_MS);
  };
  const exhale = () => {
    circle.style.transitionDuration = `${EXHALE_MS}ms`;
    circle.classList.remove('in');
    cue.textContent = 'Breathe out';
    setTimeout(inhale, EXHALE_MS);
  };
  inhale();
}

function start() {
  breathe();
  // The default text appears only if the settings don't arrive, so the
  // configured message never flashes past something else first.
  let shown = false;
  const show = (text) => {
    if (shown) return;
    shown = true;
    showMessage(text);
  };
  setTimeout(() => show(''), 1000);
  try {
    chrome.runtime.sendMessage({ action: 'getPauseSettings' }, (response) => {
      if (chrome.runtime.lastError) return show('');
      show(response && response.message);
    });
  } catch {
    show('');
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}
