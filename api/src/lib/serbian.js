'use strict';

// Serbian is written in both Cyrillic and Latin, with a one-to-one mapping. Speech needs it:
// sr-RS speech to text returns Cyrillic (the app and its users write Latin), and the sr-RS
// neural voices mispronounce Latin text badly ("Koliko sam potrošio…" came back from speech
// to text as nonsense, the same sentence in Cyrillic at 96% confidence).

const TO_LATIN = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'đ', е: 'e', ж: 'ž', з: 'z', и: 'i', ј: 'j', к: 'k', л: 'l',
  љ: 'lj', м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ћ: 'ć', у: 'u', ф: 'f',
  х: 'h', ц: 'c', ч: 'č', џ: 'dž', ш: 'š',
};
const TO_CYRILLIC = Object.fromEntries(Object.entries(TO_LATIN).map(([c, l]) => [l, c]));

function matchCase(source, out) {
  if (source === source.toLowerCase()) return out;
  if (source === source.toUpperCase() && source.length > 1) return out.toUpperCase();
  return out.charAt(0).toUpperCase() + out.slice(1);
}

function toLatin(text) {
  // Word by word, so an all-caps word keeps all-caps digraphs: ЊЕГОШ -> NJEGOŠ, Његош -> Njegoš.
  return String(text).replace(/[Ѐ-џ]+/g, (word) => {
    const upper = word.length > 1 && word === word.toUpperCase();
    return [...word].map((ch) => {
      const out = TO_LATIN[ch.toLowerCase()];
      if (!out) return ch;
      if (ch === ch.toLowerCase()) return out;
      return upper ? out.toUpperCase() : out.charAt(0).toUpperCase() + out.slice(1);
    }).join('');
  });
}

/** Latin Serbian to Cyrillic. Digraphs lj, nj, dž become one letter. Other characters stay. */
function toCyrillic(text) {
  return String(text).replace(/dž|lj|nj|[a-zčćđšž]/gi, (m) => {
    const out = TO_CYRILLIC[m.toLowerCase()];
    return out ? matchCase(m, out) : m;
  });
}

module.exports = { toLatin, toCyrillic };
