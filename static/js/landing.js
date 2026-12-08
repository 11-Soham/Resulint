/** Landing page: typewriter headline. Respects reduced motion. */

import { prefersReducedMotion } from "./utils.js";

const target = document.querySelector("[data-typewriter]");
const phrases = [
  "Your resume, linted.",
  "Your bullets, audited.",
  "Your gaps, named.",
  "Your claims, checked.",
  "Your fixes, queued.",
];

if (target && !prefersReducedMotion()) {
  let phraseIndex = 0;
  let charIndex = phrases[0].length;
  let deleting = false;

  const step = () => {
    const phrase = phrases[phraseIndex];

    if (!deleting) {
      charIndex += 1;
      target.textContent = phrase.slice(0, charIndex);
      if (charIndex >= phrase.length) {
        deleting = true;
        setTimeout(step, 1900);
      } else {
        setTimeout(step, 52);
      }
      return;
    }

    charIndex -= 1;
    target.textContent = phrase.slice(0, charIndex);
    if (charIndex <= 0) {
      deleting = false;
      phraseIndex = (phraseIndex + 1) % phrases.length;
      setTimeout(step, 320);
    } else {
      setTimeout(step, 26);
    }
  };

  setTimeout(() => {
    deleting = true;
    step();
  }, 2400);
}
